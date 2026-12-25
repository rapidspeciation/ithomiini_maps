"""Wings Atlas compact binary columnar format (`.wbin` v1): lossless encoder and decoder, standard library only.

`decode_wbin(encode_rows(rows)) == rows` holds exactly: same row order, same key order in every row, absent keys kept
apart from explicit nulls, and bit-identical floats. `src/utils/wbinDecode.js` reads the same bytes in the browser.

Layout (little endian; every block below starts on a 4-byte boundary):
  header, 32 bytes   magic "WBIN", version u16, flags u16, rows u32, columns u16, reserved u16, table offset u32,
                     data start u32, first 8 bytes of the SHA-256 of everything after the header
  column table       per column: name length u16, encoding u8, value type u8, offset u32 (from data start), length u32, name
  column payloads    see the ENC_* encodings

Row codes are the same everywhere: 0 = key absent from the row, 1 = explicit null, 2 and up = a value.
Columns whose name starts with "_" are the format's own:
  _keys              the row's key list, in its original order (a few distinct lists cover every row)
  _lat_exact, ...    float64 overrides of the few coordinates that 1e-6 degree steps cannot reproduce
  _orig_idx          original position of each stored row, only when the rows were sorted for compression
"""
from __future__ import annotations

import hashlib
import json
import re
import struct
import sys
import zlib
from array import array
from collections import Counter
from datetime import date, timedelta

MAGIC = b"WBIN"
VERSION = 1
HEADER = struct.Struct("<4sHHIHHII8s")
ENTRY = struct.Struct("<HBBII")

ENC_DICT_U8 = 1          # string list, u8[rows]
ENC_DICT_U16 = 2         # string list, u16[rows]
ENC_DICT_U32 = 3         # string list, u32[rows]
ENC_INT32_VARINT = 5     # scale u32, byte length u32, zigzag varint deltas of round(value * scale); no absent or null
ENC_UTF8_ARENA = 7       # codes u8[rows], string list of the values in row order
ENC_SPARSE_DICT_U16 = 8  # k u32, index bytes u32, default code u32, row index deltas, string list, codes u16[k]
ENC_SPARSE_UTF8 = 9      # k u32, index bytes u32, default code u32, row index deltas, codes u8[k], string list
ENC_PREFIX_STR = 10      # template table, tags u8[rows], numbers, ids and literals (see _encode_prefix)
ENC_DATE_PACKED = 11     # tags u8[rows], counts, days i32[], minutes i32[], string list of literals
ENC_SPARSE_F64 = 12      # k u32, index bytes u32, row index deltas, f64[k]
ENC_U32_VARINT = 13      # byte length u32, zigzag varint deltas of unsigned integers

VTYPE_STR = 0
VTYPE_JSON = 1
VTYPE_NUM = 2

ABSENT_CODE, NULL_CODE, FIRST_VALUE = 0, 1, 2

# ENC_PREFIX_STR row tags: 0 absent, 1 null, 2 literal, 3 and up = template index + 3
TAG_LITERAL, FIRST_TEMPLATE = 2, 3
PFX_FROM_ID, PFX_U32, PFX_U64, PFX_HEX16, PFX_STR = 2, 3, 4, 5, 6

# ENC_DATE_PACKED row tags: 0 absent, 1 null
DATE_DAYS, DATE_MINUTES, DATE_LITERAL = 2, 3, 4

COORD_SCALE = 1_000_000
COORDINATES = ("lat", "lng")
PREFIXED = {"id", "observation_url", "image_url", "ventral_image_url"}
EPOCH = date(1970, 1, 1)

RE_UINT = re.compile(r"0|[1-9][0-9]*")
RE_DORE = re.compile(r"DORE_(0|[1-9][0-9]*)")
RE_YMD = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})")
RE_YMD_HM = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})")
RE_INAT_PHOTO = re.compile(r"(https://inaturalist-open-data\.s3\.amazonaws\.com/photos/)(0|[1-9][0-9]*)(/[A-Za-z0-9_.]+)")
RE_INAT_OBS = re.compile(r"(https://www\.inaturalist\.org/observations/)(0|[1-9][0-9]*)")
RE_GDRIVE = re.compile(r"(https://wsrv\.nl/\?url=https://drive\.google\.com/uc\?id=)([^&]+)(&w=400&output=webp)")
RE_SNIB = re.compile(r"(http://www\.snib\.mx/snibgeoportal/Ejemplar\.php\?id=)([0-9a-f]{32})")
GBIF_OCCURRENCE = "https://www.gbif.org/occurrence/"


class WbinError(ValueError):
    """The bytes are not a complete, supported .wbin file."""


class _Absent:
    __slots__ = ()

    def __repr__(self):
        return "ABSENT"


ABSENT = _Absent()


# --- blocks -----------------------------------------------------------------------------------------------------------

def _pad(data: bytes) -> bytes:
    return data + b"\0" * (-len(data) & 3)


def _ints(typecode: str, values) -> bytes:
    """Little-endian fixed-width integers or floats."""
    out = array(typecode, values)
    if sys.byteorder == "big":
        out.byteswap()
    return out.tobytes()


def _read_ints(typecode: str, blob, start: int, count: int) -> array:
    out = array(typecode)
    end = start + count * out.itemsize
    if end > len(blob):
        raise WbinError("Truncated .wbin block")
    out.frombytes(blob[start:end])
    if sys.byteorder == "big":
        out.byteswap()
    return out


def _varints(values) -> bytes:
    buf = bytearray()
    for value in values:
        while value >= 0x80:
            buf.append((value & 0x7F) | 0x80)
            value >>= 7
        buf.append(value)
    return bytes(buf)


def _read_varints(blob, pos: int, count: int) -> list[int]:
    out = []
    for _ in range(count):
        value = shift = 0
        while True:
            byte = blob[pos]
            pos += 1
            value |= (byte & 0x7F) << shift
            if byte < 0x80:
                break
            shift += 7
        out.append(value)
    return out


def _deltas(values) -> bytes:
    """Zigzag varint deltas."""
    previous, out = 0, []
    for value in values:
        delta = value - previous
        out.append(delta << 1 if delta >= 0 else (-delta << 1) - 1)
        previous = value
    return _varints(out)


def _read_deltas(blob, pos: int, count: int) -> list[int]:
    total, out = 0, []
    for zigzag in _read_varints(blob, pos, count):
        total += (zigzag >> 1) ^ -(zigzag & 1)
        out.append(total)
    return out


def _string_list(strings) -> bytes:
    """count u32, offsets u32[count + 1], UTF-8 bytes, padding."""
    encoded = [text.encode("utf-8") for text in strings]
    offsets = [0]
    for item in encoded:
        offsets.append(offsets[-1] + len(item))
    return _pad(struct.pack("<I", len(encoded)) + _ints("I", offsets) + b"".join(encoded))


def _read_string_list(blob, pos: int) -> tuple[list[str], int]:
    count, = struct.unpack_from("<I", blob, pos)
    offsets = _read_ints("I", blob, pos + 4, count + 1)
    base = pos + 4 * (count + 2)
    end = base + offsets[-1]
    if end > len(blob):
        raise WbinError("Truncated .wbin string list")
    strings = [str(blob[base + a:base + b], "utf-8") for a, b in zip(offsets, offsets[1:])]
    return strings, end + (-end & 3)


def _sparse_index(rows) -> bytes:
    previous, gaps = 0, []
    for row in rows:
        gaps.append(row - previous)
        previous = row
    return _varints(gaps)


def _read_sparse_index(blob, pos: int, count: int) -> list[int]:
    total, out = 0, []
    for gap in _read_varints(blob, pos, count):
        total += gap
        out.append(total)
    return out


# --- values -----------------------------------------------------------------------------------------------------------

def _value_type(values) -> int:
    kinds = {type(value) for value in values if value is not ABSENT and value is not None}
    if kinds <= {str}:
        return VTYPE_STR
    return VTYPE_NUM if kinds <= {int, float} else VTYPE_JSON


def _to_text(value, vtype: int) -> str:
    # Key order inside nested objects is part of the record, so it is not sorted.
    return value if vtype == VTYPE_STR else json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def _from_text(text: str, vtype: int):
    return text if vtype == VTYPE_STR else json.loads(text)


def _code(value) -> int:
    return ABSENT_CODE if value is ABSENT else NULL_CODE if value is None else FIRST_VALUE


# --- column encoders --------------------------------------------------------------------------------------------------

def _encode_dict(values, vtype: int) -> tuple[int, bytes]:
    texts = [value if value is ABSENT or value is None else _to_text(value, vtype) for value in values]
    entries = [text for text, _ in Counter(t for t in texts if t is not ABSENT and t is not None).most_common()]
    lookup = {text: index + FIRST_VALUE for index, text in enumerate(entries)}
    codes = [_code(text) if text is ABSENT or text is None else lookup[text] for text in texts]
    top = len(entries) + FIRST_VALUE
    enc, typecode = ((ENC_DICT_U8, "B") if top <= 0x100 else
                     (ENC_DICT_U16, "H") if top <= 0x10000 else (ENC_DICT_U32, "I"))
    return enc, _string_list(entries) + _pad(_ints(typecode, codes))


def _encode_arena(values, vtype: int) -> tuple[int, bytes]:
    codes = bytes(_code(value) for value in values)
    return ENC_UTF8_ARENA, _pad(codes) + _string_list(
        [_to_text(v, vtype) for v in values if v is not ABSENT and v is not None])


def _encode_sparse(values, vtype: int, default: int) -> tuple[int, bytes]:
    rows = [i for i, value in enumerate(values) if _code(value) != default]
    kept = [values[i] for i in rows]
    index = _sparse_index(rows)
    head = struct.pack("<III", len(rows), len(index), default) + _pad(index)
    texts = [_to_text(v, vtype) for v in kept if v is not ABSENT and v is not None]
    counts = Counter(texts)
    if len(counts) <= max(1, len(texts) // 2) and len(counts) + FIRST_VALUE <= 0x10000:
        entries = [text for text, _ in counts.most_common()]
        lookup = {text: i + FIRST_VALUE for i, text in enumerate(entries)}
        codes = [_code(v) if v is ABSENT or v is None else lookup[_to_text(v, vtype)] for v in kept]
        return ENC_SPARSE_DICT_U16, head + _string_list(entries) + _pad(_ints("H", codes))
    return ENC_SPARSE_UTF8, head + _pad(bytes(_code(v) for v in kept)) + _string_list(texts)


def _encode_generic(values) -> tuple[int, int, bytes]:
    vtype = _value_type(values)
    counts = Counter(_code(value) for value in values)
    total, filled = len(values), counts[FIRST_VALUE]
    default = NULL_CODE if counts[NULL_CODE] > counts[ABSENT_CODE] else ABSENT_CODE
    if total - counts[default] <= total * 0.03:
        enc, payload = _encode_sparse(values, vtype, default)
        return enc, vtype, payload
    distinct = len({_to_text(v, vtype) for v in values if v is not ABSENT and v is not None})
    enc, payload = (_encode_dict(values, vtype) if distinct <= 60_000 and distinct < max(64, int(filled * 0.65))
                    else _encode_arena(values, vtype))
    return enc, vtype, payload


def _same_float(a: float, b: float) -> bool:
    return struct.pack("<d", a) == struct.pack("<d", b)


def _encode_coordinate(values):
    """The fixed-point payload and its exact overrides, or None when a value is not a plain in-range float."""
    if not all(type(value) is float and abs(value) < 1000 for value in values):
        return None
    steps = [round(value * COORD_SCALE) for value in values]
    exact = [(i, value) for i, (value, step) in enumerate(zip(values, steps))
             if not _same_float(value, step / COORD_SCALE)]
    stream = _deltas(steps)
    index = _sparse_index([i for i, _ in exact])
    return (struct.pack("<II", COORD_SCALE, len(stream)) + _pad(stream),
            struct.pack("<II", len(exact), len(index)) + _pad(index) + _ints("d", [value for _, value in exact])
            if exact else None)


def _encode_date(values) -> bytes:
    tags, days, minutes, literals = bytearray(), [], [], []
    for value in values:
        if value is ABSENT or value is None:
            tags.append(_code(value))
            continue
        plain = RE_YMD.fullmatch(value)
        match = plain or RE_YMD_HM.fullmatch(value)
        try:
            year, month, day, *clock = map(int, match.groups()) if match else ()
            if clock and (clock[0] > 23 or clock[1] > 59):
                raise ValueError(value)
            offset = (date(year, month, day) - EPOCH).days
        except ValueError:
            tags.append(DATE_LITERAL)
            literals.append(value)
            continue
        if plain:
            tags.append(DATE_DAYS)
            days.append(offset)
        else:
            tags.append(DATE_MINUTES)
            minutes.append(offset * 1440 + clock[0] * 60 + clock[1])
    return (_pad(bytes(tags)) + struct.pack("<II", len(days), len(minutes)) + _ints("i", days) + _ints("i", minutes)
            + _string_list(literals))


def _factor(column: str, value: str, row_id):
    """(mode, prefix, suffix, part) of a string that follows a known pattern, else None."""
    def number(prefix, digits, suffix=""):
        n = int(digits)
        if n < 1 << 32:
            return PFX_U32, prefix, suffix, n
        return (PFX_U64, prefix, suffix, n) if n < 1 << 53 else None

    if column == "id":
        if RE_UINT.fullmatch(value):
            return number("", value)
        match = RE_DORE.fullmatch(value)
        return number("DORE_", match[1]) if match else None
    if column == "observation_url":
        if isinstance(row_id, str) and value == GBIF_OCCURRENCE + row_id:
            return PFX_FROM_ID, GBIF_OCCURRENCE, "", None
        match = RE_INAT_OBS.fullmatch(value)
        if match:
            return number(match[1], match[2])
        match = RE_SNIB.fullmatch(value)
        return (PFX_HEX16, match[1], "", bytes.fromhex(match[2])) if match else None
    match = RE_INAT_PHOTO.fullmatch(value)
    if match:
        return number(match[1], match[2], match[3])
    match = RE_GDRIVE.fullmatch(value)
    return (PFX_STR, match[1], match[3], match[2]) if match else None


def _encode_prefix(column: str, values, ids) -> bytes:
    """Template count u32, table bytes u32, templates (mode u8, prefix and suffix length u16, texts), tags u8[rows],
    counts of u32, u64 and hex16 parts and u64 byte length, then u32[], u64 varints, 16-byte ids, texts and literals."""
    templates, tags = {}, bytearray()
    parts = {PFX_FROM_ID: [], PFX_U32: [], PFX_U64: [], PFX_HEX16: [], PFX_STR: []}
    literals = []
    for value, row_id in zip(values, ids):
        if value is ABSENT or value is None:
            tags.append(_code(value))
            continue
        factored = _factor(column, value, row_id)
        if factored and (factored[:3] in templates or len(templates) < 256 - FIRST_TEMPLATE):
            tags.append(templates.setdefault(factored[:3], len(templates) + FIRST_TEMPLATE))
            parts[factored[0]].append(factored[3])
        else:
            tags.append(TAG_LITERAL)
            literals.append(value)
    table = bytearray()
    for mode, prefix, suffix in templates:
        before, after = prefix.encode("utf-8"), suffix.encode("utf-8")
        table += struct.pack("<BHH", mode, len(before), len(after)) + before + after
    big = _varints(parts[PFX_U64])
    return (struct.pack("<II", len(templates), len(table)) + _pad(bytes(table)) + _pad(bytes(tags))
            + struct.pack("<IIII", len(parts[PFX_U32]), len(parts[PFX_U64]), len(parts[PFX_HEX16]), len(big))
            + _ints("I", parts[PFX_U32]) + _pad(big) + b"".join(parts[PFX_HEX16])
            + _string_list(parts[PFX_STR]) + _string_list(literals))


# --- files ------------------------------------------------------------------------------------------------------------

def _morton(lat, lng) -> int:
    def spread(n):
        n = (n | (n << 8)) & 0x00FF00FF
        n = (n | (n << 4)) & 0x0F0F0F0F
        n = (n | (n << 2)) & 0x33333333
        return (n | (n << 1)) & 0x55555555

    x = min(65535, max(0, round(((lng or 0.0) + 180.0) * (65535.0 / 360.0))))
    y = min(65535, max(0, round(((lat or 0.0) + 90.0) * (65535.0 / 180.0))))
    return spread(x) | (spread(y) << 1)


def _sort_key(row):
    return (row.get("source") or "", row.get("tribe") or "", row.get("scientific_name") or "",
            row.get("subspecies") or "", _morton(row.get("lat"), row.get("lng")))


def encode_rows(rows: list[dict], *, order: str = "original") -> bytes:
    """Encode records as .wbin v1. `order="taxon_morton"` stores them sorted and keeps their original positions."""
    if order == "original":
        positions = None
    elif order == "taxon_morton":
        positions = sorted(range(len(rows)), key=lambda i: _sort_key(rows[i]))
        rows = [rows[i] for i in positions]
    else:
        raise ValueError(f"Unknown row order: {order}")

    shapes = [list(row) for row in rows]
    names = list(dict.fromkeys(name for shape in dict.fromkeys(map(tuple, shapes)) for name in shape))
    reserved = [name for name in names if not isinstance(name, str) or name.startswith("_")]
    if reserved:
        raise ValueError(f"Reserved or invalid column names: {reserved}")

    ids = [row.get("id") for row in rows]
    enc, payload = _encode_dict(shapes, VTYPE_JSON)
    columns = [("_keys", enc, VTYPE_JSON, payload)]
    if positions is not None:
        stream = _deltas(positions)
        columns.append(("_orig_idx", ENC_U32_VARINT, VTYPE_NUM, struct.pack("<I", len(stream)) + _pad(stream)))
    for name in names:
        values = [row.get(name, ABSENT) for row in rows]
        if name in COORDINATES:
            coded = _encode_coordinate(values)
            if coded:
                columns.append((name, ENC_INT32_VARINT, VTYPE_NUM, coded[0]))
                if coded[1]:
                    columns.append((f"_{name}_exact", ENC_SPARSE_F64, VTYPE_NUM, coded[1]))
                continue
        elif any(value is not ABSENT and value is not None for value in values) and _value_type(values) == VTYPE_STR:
            if name in PREFIXED:
                columns.append((name, ENC_PREFIX_STR, VTYPE_STR, _encode_prefix(name, values, ids)))
                continue
            if name == "observation_date":
                columns.append((name, ENC_DATE_PACKED, VTYPE_STR, _encode_date(values)))
                continue
        enc, vtype, payload = _encode_generic(values)
        columns.append((name, enc, vtype, payload))

    table, data = bytearray(), bytearray()
    for name, enc, vtype, payload in columns:
        payload = _pad(payload)
        encoded = name.encode("utf-8")
        table += ENTRY.pack(len(encoded), enc, vtype, len(data), len(payload)) + encoded
        data += payload
    body = _pad(bytes(table)) + bytes(data)
    start = HEADER.size + len(body) - len(data)
    return HEADER.pack(MAGIC, VERSION, 0, len(rows), len(columns), 0, HEADER.size, start,
                       hashlib.sha256(body).digest()[:8]) + body


def gzip_bytes(data: bytes) -> bytes:
    """Gzip level 9 without a timestamp or file name, so equal input gives equal bytes."""
    packer = zlib.compressobj(9, zlib.DEFLATED, 31)
    return packer.compress(data) + packer.flush()


def gunzip_if_needed(data: bytes) -> bytes:
    """The gunzipped payload, or `data` itself when a server or browser has already decompressed it."""
    if data[:2] != b"\x1f\x8b":
        return data
    unpacker = zlib.decompressobj(31)
    try:
        out = unpacker.decompress(data) + unpacker.flush()
    except zlib.error as error:
        raise WbinError(f"Invalid gzip data: {error}") from error
    if not unpacker.eof or unpacker.unused_data:
        raise WbinError("Truncated or trailing gzip data")
    return out


def encode_wbin_gz(rows: list[dict], *, order: str = "original") -> bytes:
    return gzip_bytes(encode_rows(rows, order=order))


# --- decoder ----------------------------------------------------------------------------------------------------------

def _decode_prefix(blob, pos: int, count: int, ids) -> list:
    template_count, table_bytes = struct.unpack_from("<II", blob, pos)
    pos += 8
    templates, at = [], pos
    for _ in range(template_count):
        mode, before, after = struct.unpack_from("<BHH", blob, at)
        at += 5
        templates.append((mode, str(blob[at:at + before], "utf-8"), str(blob[at + before:at + before + after], "utf-8")))
        at += before + after
    pos += table_bytes + (-table_bytes & 3)
    tags = blob[pos:pos + count]
    pos += count + (-count & 3)
    n_u32, n_u64, n_hex, big_bytes = struct.unpack_from("<IIII", blob, pos)
    pos += 16
    small = _read_ints("I", blob, pos, n_u32)
    pos += 4 * n_u32
    big = _read_varints(blob, pos, n_u64)
    pos += big_bytes + (-big_bytes & 3)
    hexes = [bytes(blob[pos + 16 * i:pos + 16 * i + 16]).hex() for i in range(n_hex)]
    pos += 16 * n_hex
    texts, pos = _read_string_list(blob, pos)
    literals, _ = _read_string_list(blob, pos)
    parts = {PFX_U32: iter(small), PFX_U64: iter(big), PFX_HEX16: iter(hexes), PFX_STR: iter(texts)}
    literals = iter(literals)
    out = []
    for row, tag in enumerate(tags):
        if tag < TAG_LITERAL:
            out.append(None if tag else ABSENT)
        elif tag == TAG_LITERAL:
            out.append(next(literals))
        else:
            mode, prefix, suffix = templates[tag - FIRST_TEMPLATE]
            out.append(f"{prefix}{ids[row] if mode == PFX_FROM_ID else next(parts[mode])}{suffix}")
    return out


def _decode_date(blob, pos: int, count: int) -> list:
    tags = blob[pos:pos + count]
    pos += count + (-count & 3)
    n_days, n_minutes = struct.unpack_from("<II", blob, pos)
    days = iter(_read_ints("i", blob, pos + 8, n_days))
    minutes = iter(_read_ints("i", blob, pos + 8 + 4 * n_days, n_minutes))
    literals = iter(_read_string_list(blob, pos + 8 + 4 * (n_days + n_minutes))[0])
    out = []
    for tag in tags:
        if tag == DATE_DAYS:
            out.append((EPOCH + timedelta(days=next(days))).isoformat())
        elif tag == DATE_MINUTES:
            day, minute = divmod(next(minutes), 1440)
            out.append(f"{(EPOCH + timedelta(days=day)).isoformat()}T{minute // 60:02d}:{minute % 60:02d}")
        elif tag == DATE_LITERAL:
            out.append(next(literals))
        else:
            out.append(None if tag else ABSENT)
    return out


def _decode_column(blob, enc: int, vtype: int, pos: int, count: int, ids) -> list:
    def pick(codes, entries):
        values = [ABSENT, None, *(_from_text(text, vtype) for text in entries)]
        return [values[code] for code in codes]

    if enc in (ENC_DICT_U8, ENC_DICT_U16, ENC_DICT_U32):
        entries, pos = _read_string_list(blob, pos)
        return pick(_read_ints({ENC_DICT_U8: "B", ENC_DICT_U16: "H", ENC_DICT_U32: "I"}[enc], blob, pos, count), entries)
    if enc == ENC_INT32_VARINT:
        scale, _ = struct.unpack_from("<II", blob, pos)
        return [step / scale for step in _read_deltas(blob, pos + 8, count)]
    if enc == ENC_U32_VARINT:
        return _read_deltas(blob, pos + 4, count)
    if enc == ENC_UTF8_ARENA:
        texts = iter(_read_string_list(blob, pos + count + (-count & 3))[0])
        return [_from_text(next(texts), vtype) if code == FIRST_VALUE else None if code else ABSENT
                for code in blob[pos:pos + count]]
    if enc in (ENC_SPARSE_DICT_U16, ENC_SPARSE_UTF8):
        k, index_bytes, default = struct.unpack_from("<III", blob, pos)
        rows = _read_sparse_index(blob, pos + 12, k)
        pos += 12 + index_bytes + (-index_bytes & 3)
        if enc == ENC_SPARSE_DICT_U16:
            entries, pos = _read_string_list(blob, pos)
            kept = pick(_read_ints("H", blob, pos, k), entries)
        else:
            texts = iter(_read_string_list(blob, pos + k + (-k & 3))[0])
            kept = [_from_text(next(texts), vtype) if code == FIRST_VALUE else None if code else ABSENT
                    for code in blob[pos:pos + k]]
        out = [None if default else ABSENT] * count
        for row, value in zip(rows, kept):
            out[row] = value
        return out
    if enc == ENC_SPARSE_F64:
        k, index_bytes = struct.unpack_from("<II", blob, pos)
        out = [ABSENT] * count
        values = _read_ints("d", blob, pos + 8 + index_bytes + (-index_bytes & 3), k)
        for row, value in zip(_read_sparse_index(blob, pos + 8, k), values):
            out[row] = value
        return out
    if enc == ENC_DATE_PACKED:
        return _decode_date(blob, pos, count)
    if enc == ENC_PREFIX_STR:
        return _decode_prefix(blob, pos, count, ids)
    raise WbinError(f"Unknown column encoding: {enc}")


def decode_wbin(data: bytes) -> list[dict]:
    """The records of a .wbin v1 file, exactly as they were encoded. Raises WbinError on damaged or partial data."""
    if len(data) < HEADER.size:
        raise WbinError("Not a .wbin file")
    magic, version, _, count, column_count, _, table, start, digest = HEADER.unpack_from(data)
    if magic != MAGIC:
        raise WbinError("Not a .wbin file")
    if version != VERSION:
        raise WbinError(f"Unsupported .wbin version: {version}")
    if hashlib.sha256(memoryview(data)[HEADER.size:]).digest()[:8] != digest:
        raise WbinError("Damaged or truncated .wbin file")
    schema = {}
    for _ in range(column_count):
        length, enc, vtype, offset, size = ENTRY.unpack_from(data, table)
        table += ENTRY.size
        schema[data[table:table + length].decode("utf-8")] = (enc, vtype, start + offset, size)
        table += length
    blob, columns = memoryview(data), {}

    def column(name):
        if name not in columns:
            enc, vtype, pos, _ = schema[name]
            ids = column("id") if enc == ENC_PREFIX_STR and name != "id" and "id" in schema else None
            columns[name] = _decode_column(blob, enc, vtype, pos, count, ids)
        return columns[name]

    for name in schema:
        values = column(name)
        if f"_{name}_exact" in schema:
            for row, exact in enumerate(column(f"_{name}_exact")):
                if exact is not ABSENT:
                    values[row] = exact
    rows = [{name: columns[name][row] for name in shape} for row, shape in enumerate(columns["_keys"])]
    if "_orig_idx" in columns:
        restored = [None] * count
        for row, position in zip(rows, columns["_orig_idx"]):
            restored[position] = row
        return restored
    return rows


def decode_wbin_gz(data: bytes) -> list[dict]:
    return decode_wbin(gunzip_if_needed(data))
