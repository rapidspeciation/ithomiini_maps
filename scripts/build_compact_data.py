"""Compile public/data into the compact files the site ships: .cache/compact_data, laid over dist/ by vite.config.js.

Writes content-hashed `.wbin.gz` record files, offline packs, offline basemaps, data_manifest.json and
offline_packs.json. public/ is only read. Standard library only, so it runs before any Python dependency is installed.

An unchanged input is a no-op: sizes and times are compared first, contents only where those differ.

Usage: python3 scripts/build_compact_data.py [--force] [--public-dir public] [--out-dir .cache/compact_data]
SKIP_COMPACT_DATA=1 skips the step (vite then ships the plain JSON files).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import sys
import time
import zlib
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.host_plants import build_hostplant_offline_pack as host_guide  # noqa: E402
from scripts.topojson_codec import build_topology  # noqa: E402
from scripts.wbin_codec import decode_wbin, encode_rows, gzip_bytes  # noqa: E402

FORMAT = "wbin-gz-v1"
STATE_FILE = ".build_state.json"
CODE = ("build_compact_data.py", "topojson_codec.py", "wbin_codec.py", "host_plants/build_hostplant_offline_pack.py",
        "host_plants/publish_audited_associations.py")

SANGER = "Sanger Institute"
DORE = "Dore et al. (2022)"
GBIF = "GBIF (Museums & other)"
INATURALIST = "iNaturalist"
SOURCE_STEMS = {GBIF: "gbif_other", INATURALIST: "inaturalist"}

# Each region's countries, and the west, south, east, north box of its host-plant cells.
REGIONS = {
    "ecuador": {
        "title": "Ecuador", "countries": ["Ecuador"], "bbox": (-82.0, -5.5, -74.5, 2.0)},
    "tropical_andes": {
        "title": "Tropical Andes", "countries": ["Colombia", "Ecuador", "Peru", "Bolivia", "Venezuela"],
        "bbox": (-82.0, -23.0, -59.0, 13.0)},
}

# The plain JSON files the app reads at startup, part of the always-installed lite pack.
LITE_FILES = (
    "data/map_points_images.json", "data/taxonomy_search_aliases.json", "data/taxonomy_synonyms.json",
    "data/mimicry_representatives.json", "data/gbif_citation.json", "data/goat_lepidoptera.json",
    "data/country_boundaries.json", "data/host_plants/host_plant_associations.json",
    "data/host_plants/host_plant_taxa.json", "data/host_plants/host_plant_layers_manifest.json",
    "data/host_plants/area_cells/index.json",
)

GRID_DEGREES = 0.5

# Same rules as is_species_level_row in process_data.py (which needs pandas); test/test_wbin_codec.py compares them.
PLACEHOLDER_GENERA = {"Unknown", "MISSING", "NOT_FOUND", "Genus1", "Genus2"}
PLACEHOLDER_SPECIES = {"species", "sp.", "(family)", "(tribe)"}
HIGHER_RANKS = {"GENUS", "SUBGENUS", "SUBTRIBE", "TRIBE", "SUBFAMILY", "FAMILY", "SUPERFAMILY", "ORDER", "CLASS",
                "PHYLUM", "KINGDOM"}


def _clean(value):
    text = "" if value is None else str(value).strip()
    return None if text in ("", "nan", "NA") else text


def is_species_level(row) -> bool:
    rank = (_clean(row.get("taxon_rank")) or "").upper()
    rank = "" if rank in ("NONE", "NULL", "UNKNOWN") else rank
    if rank in HIGHER_RANKS or (not rank and (_clean(row.get("curation_status")) or "").lower() == "higher_rank_only"):
        return False
    name = _clean(row.get("scientific_name"))
    if not name or name.lower() == "unknown species":
        return False
    parts = name.split()
    genus = _clean(row["genus"]) if "genus" in row else parts[0]
    species = _clean(row["species"]) if "species" in row else parts[1] if len(parts) > 1 else None
    if "genus" in row and genus in ("NOT_FOUND", "Unknown") and len(parts) == 2 and parts[1] == species:
        genus = parts[0]
    return bool(genus and genus not in PLACEHOLDER_GENERA and species and species not in PLACEHOLDER_SPECIES)


def _dump(value) -> bytes:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


def _read(path: Path):
    return json.loads(path.read_bytes())


# --- inputs and the no-op check ---------------------------------------------------------------------------------------

def _inputs(public: Path) -> list[Path]:
    data = public / "data"
    manifest = _read(data / "data_manifest.json")
    paths = [data / "data_manifest.json", public / "geo" / "countries.json", data / manifest["sources"][SANGER]["file"]]
    paths += [data / chunk["path"] for chunk in manifest["chunks"]]
    dore = data / manifest["sources"].get(DORE, {}).get("file", "map_points_dore.json")
    if dore.exists():
        paths.append(dore)
    paths += [public / name for name in LITE_FILES]
    paths += (data / "host_plants" / "area_cells").glob("*.json")
    paths += [data / "sdm" / "sdm_metadata.json", *(public / host_guide.FOLDER).glob("*.json"),
              *(public / host_guide.FOLDER / "thumbs").glob("*.webp")]
    return sorted(set(paths))


def _fingerprint(public: Path, previous: dict) -> tuple[str, dict]:
    files, digest = {}, hashlib.sha256()
    known = previous.get("inputs", {})
    named = [(path.relative_to(public).as_posix(), path) for path in _inputs(public)]
    named += [(f"scripts/{name}", ROOT / "scripts" / name) for name in CODE]
    for name, path in named:
        stat = path.stat()
        entry = known.get(name)
        if not entry or entry[:2] != [stat.st_size, stat.st_mtime_ns]:
            with path.open("rb") as handle:
                entry = [stat.st_size, stat.st_mtime_ns, hashlib.file_digest(handle, "sha256").hexdigest()]
        files[name] = entry
        digest.update(f"{name}\0{entry[2]}\n".encode())
    return digest.hexdigest(), files


def _load_state(out: Path) -> dict:
    try:
        return _read(out / STATE_FILE)
    except (OSError, ValueError):
        return {}


def _complete(out: Path, outputs: dict) -> bool:
    try:
        return bool(outputs) and all((out / name).stat().st_size == size for name, size in outputs.items())
    except OSError:
        return False


# --- writing ----------------------------------------------------------------------------------------------------------

def _write(out: Path, folder: str, stem: str, extension: str, raw: bytes) -> dict:
    """Write one gzip file named after its uncompressed content. `url` is relative to the site root."""
    sha = hashlib.sha256(raw).hexdigest()
    packed = gzip_bytes(raw)
    url = f"{folder}/{stem}.{sha[:12]}.{extension}.gz"
    path = out / url
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(packed)
    return {"url": url, "download_bytes": len(packed), "raw_bytes": len(raw), "raw_sha256": sha}


def _write_raw(out: Path, folder: str, stem: str, extension: str, raw: bytes) -> dict:
    """Like _write, without gzip: for images, which do not get smaller."""
    sha = hashlib.sha256(raw).hexdigest()
    url = f"{folder}/{stem}.{sha[:12]}.{extension}"
    (out / folder).mkdir(parents=True, exist_ok=True)
    (out / url).write_bytes(raw)
    return {"url": url, "download_bytes": len(raw), "raw_bytes": len(raw), "raw_sha256": sha}


def _encode_checked(rows: list[dict], order: str) -> bytes:
    raw = encode_rows(rows, order=order)
    decoded = decode_wbin(raw)
    # repr also compares key order, value types and the sign of zero.
    if len(decoded) != len(rows) or any(repr(a) != repr(b) for a, b in zip(decoded, rows)):
        raise RuntimeError("Compact records differ from their source")
    return raw


def _tally(rows, source: str) -> dict:
    """Per species totals for the lite field summary."""
    species = {}
    for row in rows:
        name = row["scientific_name"]
        entry = species.get(name)
        if entry is None:
            entry = species[name] = {
                "tribe": Counter(), "genus": Counter(), "species": Counter(), "subspecies": Counter(), "rings": Counter(),
                "rings_male": Counter(), "rings_female": Counter(),
                "countries": Counter(), "sequencing": Counter(), "cells": Counter(), "sources": Counter(),
                "level": False, "bbox": [math.inf, math.inf, -math.inf, -math.inf]}
        # Sex-dependent is not a ring: such a record carries one ring per sex.
        rings = ((("rings_male", "mimicry_ring_male"), ("rings_female", "mimicry_ring_female"))
                 if row.get("mimicry_ring") == "Sex-dependent" else (("rings", "mimicry_ring"),))
        for key, field in (("tribe", "tribe"), ("genus", "genus"), ("species", "species"), ("subspecies", "subspecies"),
                           *rings, ("countries", "country"), ("sequencing", "sequencing_status")):
            value = row.get(field)
            if value and value not in ("Unknown", "NA"):
                entry[key][value] += 1
        entry["sources"][source] += 1
        entry["level"] = entry["level"] or is_species_level(row)
        lat, lng = row["lat"], row["lng"]
        box = entry["bbox"]
        entry["bbox"] = [min(box[0], lng), min(box[1], lat), max(box[2], lng), max(box[3], lat)]
        entry["cells"][math.floor(lng / GRID_DEGREES), math.floor(lat / GRID_DEGREES)] += 1
    return species


def _merge_tallies(tallies) -> dict:
    merged = {}
    for tally in tallies:
        for name, entry in tally.items():
            total = merged.setdefault(name, entry)
            if total is entry:
                continue
            for key, value in entry.items():
                if isinstance(value, Counter):
                    total[key].update(value)
            total["level"] = total["level"] or entry["level"]
            a, b = total["bbox"], entry["bbox"]
            total["bbox"] = [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]
    return merged


def _compile_records(job) -> dict:
    """Runs in a worker process: one record file, its species totals and its part of every region."""
    paths, out, stem, source, order = job
    rows = [row for path in paths for row in _read(path)]
    result = {"file": _write(out, "data/occurrences", stem, "wbin", _encode_checked(rows, order)), "count": len(rows),
              "species_count": len({row["scientific_name"] for row in rows if is_species_level(row)}),
              "tally": _tally(rows, source), "regions": {}}
    if source != SANGER:
        for region, info in REGIONS.items():
            kept = [row for row in rows if row.get("country") in info["countries"]]
            if kept:
                result["regions"][region] = zlib.compress(encode_rows(kept), 1)
    return result


def _compile_region(job) -> dict:
    parts, out, region, sources = job
    rows, counts = [], []
    for part, (tribe, source) in zip(parts, sources):
        records = decode_wbin(zlib.decompress(part))
        rows += records
        counts.append({"tribe": tribe, "source": source, "count": len(records)})
    file = _write(out, "data/packs", f"region_{region}", "wbin", _encode_checked(rows, "taxon_morton"))
    return {**file, "record_count": len(rows), "record_counts": counts}


# --- host-plant cells and the species summary ---------------------------------------------------------------------------

def _cell_corner(name: str) -> tuple[int, int]:
    """West and south edge of a one-degree cell, from its name (see host_plants/build_area_cells.py)."""
    match = re.fullmatch(r"([NS])(\d{2})_([WE])(\d{3})", name)
    if not match:
        raise ValueError(f"Unexpected area cell name: {name}")
    return int(match[4]) * (-1 if match[3] == "W" else 1), int(match[2]) * (-1 if match[1] == "S" else 1)


def _region_cells(data: Path, bbox) -> dict:
    folder = data / "host_plants" / "area_cells"
    west, south, east, north = bbox
    cells = {}
    for name in sorted(_read(folder / "index.json")["cells"]):
        x, y = _cell_corner(name)
        if x < east and x + 1 > west and y < north and y + 1 > south:
            cells[name] = _read(folder / f"{name}.json")
    return cells


def _summary(species: dict, generated_at: str) -> dict:
    def counts(counter):
        return dict(sorted(counter.items(), key=lambda item: (-item[1], item[0])))

    rows = []
    for name, entry in sorted(species.items()):
        def main(key):
            return next(iter(counts(entry[key])), None)

        cells = [value for cell, count in sorted(entry["cells"].items()) for value in (*cell, count)]
        primary, male, female = (set(entry[key]) for key in ("rings", "rings_male", "rings_female"))
        by_sex = {"male": sorted(male - primary - female), "female": sorted(female - primary - male)}
        by_sex = {sex: rings for sex, rings in by_sex.items() if rings}
        rows.append({
            "scientific_name": name, "tribe": main("tribe"), "genus": main("genus"), "species": main("species"),
            "species_level": entry["level"], "subspecies": sorted(entry["subspecies"]),
            "mimicry_rings": sorted(primary | male | female), **({"mimicry_rings_by_sex": by_sex} if by_sex else {}),
            "countries": counts(entry["countries"]),
            "source_counts": counts(entry["sources"]), "sequencing": counts(entry["sequencing"]),
            "record_count": sum(entry["sources"].values()), "bbox": [round(value, 4) for value in entry["bbox"]],
            "cells": cells})
    return {"version": 1, "generated_at": generated_at, "grid_degrees": GRID_DEGREES,
            "cells_format": "flat [west / grid_degrees, south / grid_degrees, records] triples",
            "record_count": sum(row["record_count"] for row in rows), "species": rows}


# --- offline basemaps ---------------------------------------------------------------------------------------------------

COUNTRY_GROUPS = {
    "Mexico and Central America": ["MX", "GT", "BZ", "SV", "HN", "NI", "CR", "PA"],
    "Caribbean": ["CU", "JM", "HT", "DO", "PR", "BS", "TC", "KY", "VG", "VI", "AI", "AG", "KN", "MS", "DM", "LC", "VC",
                  "GD", "BB", "TT", "AW", "CW", "BL", "MF", "SX"],
    "Tropical Andean countries": ["VE", "CO", "EC", "PE", "BO"],
    "Guianas": ["GY", "SR", "GF"],
    "Brazil": ["BR"],
    "Southern Cone": ["AR", "CL", "PY", "UY", "FK"],
}

# Approximate mid-line of the Andes from north to south: longitude, latitude, half width in degrees. A drawing aid
# typed from general geography. It is not elevation data and must not be used to classify records.
ANDES_AXIS = (
    (-70.6, 9.2, 0.45), (-71.6, 8.3, 0.5), (-73.0, 7.0, 0.7), (-74.6, 5.3, 1.3), (-75.9, 3.2, 1.1), (-77.3, 1.2, 0.8),
    (-78.4, -0.6, 0.75), (-78.9, -2.6, 0.75), (-79.1, -4.8, 0.7), (-78.4, -7.2, 0.9), (-77.0, -9.8, 1.0),
    (-75.3, -12.2, 1.3), (-72.6, -14.4, 1.6), (-69.4, -16.6, 1.8), (-67.4, -19.5, 2.1), (-67.0, -23.0, 1.9),
    (-68.0, -27.0, 1.4), (-69.8, -31.0, 0.9), (-70.3, -35.0, 0.7), (-71.3, -39.0, 0.6), (-72.0, -43.5, 0.6),
    (-72.9, -48.0, 0.7), (-72.8, -51.0, 0.6),
)


def _polygon_feature(polygons, **properties):
    return {"type": "Feature", "properties": properties, "geometry": {"type": "MultiPolygon", "coordinates": polygons}}


def _area_and_centroid(ring):
    x0, y0 = ring[0]
    area = cx = cy = 0.0
    for (ax, ay), (bx, by) in zip(ring, ring[1:]):
        cross = (ax - x0) * (by - y0) - (bx - x0) * (ay - y0)
        area += cross
        cx += (ax + bx - 2 * x0) * cross
        cy += (ay + by - 2 * y0) * cross
    return abs(area) / 2, ((x0 + cx / (3 * area), y0 + cy / (3 * area)) if area else (x0, y0))


def _label_point(polygons):
    """Centroid of the largest polygon, moved to the middle of its widest stretch when it falls outside."""
    polygon = max(polygons, key=lambda item: _area_and_centroid(item[0])[0])
    x, y = _area_and_centroid(polygon[0])[1]
    crossings = sorted(ax + (y - ay) * (bx - ax) / (by - ay) for ring in polygon
                       for (ax, ay), (bx, by) in zip(ring, ring[1:]) if (ay > y) != (by > y))
    spans = list(zip(crossings[::2], crossings[1::2]))
    if spans and not any(a < x < b for a, b in spans):
        a, b = max(spans, key=lambda span: span[1] - span[0])
        x = (a + b) / 2
    return [round(x, 3), round(y, 3)]


def _andes_corridor():
    left, right = [], []
    for i, (x, y, half) in enumerate(ANDES_AXIS):
        (ax, ay, _), (bx, by, _) = ANDES_AXIS[max(0, i - 1)], ANDES_AXIS[min(len(ANDES_AXIS) - 1, i + 1)]
        length = math.hypot(bx - ax, by - ay)
        nx, ny = -(by - ay) / length * half, (bx - ax) / length * half
        left.append([round(x + nx, 3), round(y + ny, 3)])
        right.append([round(x - nx, 3), round(y - ny, 3)])
    ring = left + right[::-1]
    return [[ring + ring[:1]]]


def _graticule():
    """Every 5 degrees over the Neotropics, plus the equator and the tropics."""
    west, south, east, north = -120, -60, -30, 35
    lines = []

    def add(axis, value, step, label):
        ends = [[value, south], [value, north]] if axis == "lng" else [[west, value], [east, value]]
        lines.append({"type": "Feature", "properties": {"axis": axis, "value": value, "step": step, "label": label},
                      "geometry": {"type": "LineString", "coordinates": ends}})

    for lng in range(west, east + 1, 5):
        add("lng", lng, 5 if lng % 10 else 10, f"{abs(lng)}°W")
    for lat in range(south, north + 1, 5):
        add("lat", lat, 5 if lat % 10 else 10, f"{abs(lat)}°{'S' if lat < 0 else 'N'}" if lat else "Equator")
    add("lat", 23.436, 0, "Tropic of Cancer")
    add("lat", -23.436, 0, "Tropic of Capricorn")
    return lines


def _basemaps(public: Path) -> dict[str, dict]:
    americas = _read(public / "data" / "country_boundaries.json")
    world = _read(public / "geo" / "countries.json")
    credit = americas["metadata"]["source"]
    groups = {iso: group for group, members in COUNTRY_GROUPS.items() for iso in members}
    countries, labels = [], []
    for country in americas["countries"]:
        names = {"name": country["name"], "iso_a2": country["iso_a2"]}
        countries.append(_polygon_feature(country["polygons"], **names))
        labels.append({"type": "Feature", "properties": {
            **names, "area_deg2": round(sum(_area_and_centroid(p[0])[0] for p in country["polygons"]), 3)},
            "geometry": {"type": "Point", "coordinates": _label_point(country["polygons"])}})
    regions = [_polygon_feature([p for c in americas["countries"] if groups.get(c["iso_a2"]) == group for p in c["polygons"]],
                                name=group, kind="country_group") for group in COUNTRY_GROUPS]
    regions.append(_polygon_feature(_andes_corridor(), name="Andes", kind="schematic_corridor", approximate=True))
    maps = {
        "americas_offline": (credit, {"countries": countries}),
        "world_offline": (world["source"], {"countries": world["features"]}),
        "neotropics_relief": (credit, {
            "countries": [{**c, "properties": {**c["properties"], "group": groups.get(c["properties"]["iso_a2"])}}
                          for c in countries],
            "country_labels": labels, "regions": regions, "graticule": _graticule()}),
    }
    out = {}
    for name, (source, layers) in maps.items():
        out[name] = {**build_topology(layers, scale=0.001), "source": source}
    out["neotropics_relief"]["note"] = (
        "Country groups are political, and the Andes corridor is a hand-drawn approximation. No elevation data.")
    return out


# --- the build ----------------------------------------------------------------------------------------------------------

def _descriptor(kind: str, file: dict, **fields) -> dict:
    return {**fields, "kind": kind, "url": file["url"], "download_bytes": file["download_bytes"],
            "raw_bytes": file["raw_bytes"], "raw_sha256": file["raw_sha256"]}


def _pack(pack_id, tier, title, description, files, **fields) -> dict:
    return {"id": pack_id, "tier": tier, "title": title, "description": description, **fields,
            "record_count": sum(file.get("record_count") or 0 for file in files),
            "download_bytes": sum(file["download_bytes"] for file in files),
            "raw_bytes": sum(file["raw_bytes"] for file in files), "files": files}


def compile_data(public: Path, out: Path, workers: int) -> None:
    data = public / "data"
    manifest = _read(data / "data_manifest.json")
    groups = {}
    for chunk in manifest["chunks"]:
        groups.setdefault((chunk["tribe"], chunk["source"]), []).append(chunk)

    singles = {SANGER: "sanger"}
    if (data / manifest["sources"].get(DORE, {}).get("file", "map_points_dore.json")).exists() and DORE in manifest["sources"]:
        singles[DORE] = "dore"
    else:
        print("Doré layer not built (public/data/map_points_dore.json): left out of the compact files")
    keys = list(groups) + [(None, source) for source in singles]
    jobs = [([data / chunk["path"] for chunk in chunks], out, f"{tribe.lower()}_{SOURCE_STEMS[source]}", source, "taxon_morton")
            for (tribe, source), chunks in groups.items()]
    jobs += [([data / manifest["sources"][source]["file"]], out, stem, source, "original")
             for source, stem in singles.items()]
    with ProcessPoolExecutor(workers) as pool:
        # Largest first, so that the longest job does not start last.
        order = sorted(range(len(jobs)), key=lambda i: -sum(path.stat().st_size for path in jobs[i][0]))
        running = {i: pool.submit(_compile_records, jobs[i]) for i in order}
        records = {key: running[i].result() for i, key in enumerate(keys)}
        region_jobs = {}
        for region in REGIONS:
            parts = [(records[key]["regions"][region], (key[0] or "Ithomiini", key[1])) for key in keys
                     if region in records[key]["regions"]]
            region_jobs[region] = pool.submit(
                _compile_region, ([part for part, _ in parts], out, region, [pair for _, pair in parts]))
        regions = {region: job.result() for region, job in region_jobs.items()}

    # Record files: the manifest entry and the pack descriptor of each.
    described, chunks = {}, []
    for (tribe, source), parts in groups.items():
        result, stem = records[tribe, source], f"{tribe.lower()}_{SOURCE_STEMS[source]}"
        file = result["file"]
        if result["count"] != sum(chunk["count"] for chunk in parts):
            raise RuntimeError(f"{stem}: {result['count']} records, the manifest says otherwise")
        chunks.append({
            "id": stem, "tribe": tribe, "source": source, "path": file["url"].removeprefix("data/"), "format": FORMAT,
            "count": result["count"], "species_count": result["species_count"], "bytes": file["download_bytes"],
            "gzip_bytes": file["download_bytes"], "raw_bytes": file["raw_bytes"], "raw_sha256": file["raw_sha256"]})
        described[tribe, source] = _descriptor("occurrences", file, id=stem, tribe=tribe, source=source,
                                               record_count=result["count"])
    sources = {}
    for source, info in manifest["sources"].items():
        sources[source] = dict(info)
        if source in singles:
            result = records[None, source]
            file = result["file"]
            if result["count"] != info["records"]:
                raise RuntimeError(f"{source}: {result['count']} records, the manifest says {info['records']}")
            sources[source].update(
                compact_path=file["url"].removeprefix("data/"), compact_bytes=file["download_bytes"],
                raw_bytes=file["raw_bytes"], raw_sha256=file["raw_sha256"])
            described[source] = _descriptor(
                "occurrences", file, id=singles[source], tribe="Ithomiini" if source == DORE else None, source=source,
                record_count=result["count"])
        elif "chunks" in info:
            sources[source]["chunks"] = [chunk["id"] for chunk in chunks if chunk["source"] == source]

    # Region files.
    region_files = {}
    for region, info in REGIONS.items():
        slug = f"region_{region}"
        file = regions[region]
        cells = _region_cells(data, info["bbox"])
        cell_file = _write(out, "data/packs", f"area_cells_{region}", "json", _dump(cells))
        region_files[region] = [
            _descriptor("regional-occurrences", file, id=slug, tribe=None, source=None, countries=info["countries"],
                        record_count=file["record_count"], record_counts=file["record_counts"]),
            _descriptor("area-cells", cell_file, id=f"area_cells_{region}", countries=info["countries"],
                        cell_count=len(cells), bbox=list(info["bbox"]))]

    species = _merge_tallies(records[key]["tally"] for key in keys)
    summary = _summary(species, manifest["generated_at"])
    summary_file = _write(out, "data/packs", "lite_field_summary", "json", _dump(summary))
    basemaps = {name: _write(out, "geo", name, "topojson", _dump(topology))
                for name, topology in _basemaps(public).items()}

    guide = host_guide.build_core(public, summary["species"])
    guide_file = _write(out, "data/packs", "hostplant_guide_core", "json", _dump(guide))
    photos_file = _write_raw(out, "data/packs", "hostplant_thumbs", "himg", host_guide.pack_thumbs(public))

    def located(file, path):
        return {"path": path, "bytes": file["download_bytes"], "raw_bytes": file["raw_bytes"], "raw_sha256": file["raw_sha256"]}

    compact = {**manifest, "compact_format": FORMAT, "sources": sources, "chunks": chunks,
               # Like the chunk paths, relative to data/. The basemaps are relative to the site root.
               "lite_field_summary": located(summary_file, summary_file["url"].removeprefix("data/")),
               "host_plant_guide_pack": {
                   "id": "host-plants-guide", "record_count": guide["counts"]["associations"],
                   "photo_count": guide["counts"]["plant_thumbnails"],
                   "core": located(guide_file, guide_file["url"].removeprefix("data/")),
                   "thumbs": located(photos_file, photos_file["url"].removeprefix("data/"))},
               "basemaps": {name: located(file, file["url"]) for name, file in basemaps.items()}}
    (out / "data" / "data_manifest.json").write_bytes(_dump(compact))

    # Packs.
    basemap = {name: _descriptor("basemap", file, id=name) for name, file in basemaps.items()}
    startup = []
    for name in LITE_FILES:
        raw = (public / name).read_bytes()
        packer = zlib.compressobj(6, zlib.DEFLATED, 31)
        # Served by GitHub Pages with its own gzip, so the transfer size is close to this, not exactly this.
        startup.append({**_descriptor("json", {
            "url": name, "download_bytes": len(packer.compress(raw) + packer.flush()), "raw_bytes": len(raw),
            "raw_sha256": hashlib.sha256(raw).hexdigest()}, id=Path(name).stem if "area_cells" not in name else "area_cells_index"),
            "download_estimated": True})
    clades = {tribe: [described[key] for key in groups if key[0] == tribe] for tribe in manifest["tribes"]}
    if DORE in described:
        clades["Ithomiini"].append(described[DORE])
    packs = [
        _pack("lite-field", "included", "Lite field atlas",
              "Meier Group records, every species' summary, taxonomy, host plants and a basic map.",
              [described[SANGER], _descriptor("summary", summary_file, id="lite_field_summary",
                                              species_count=len(summary["species"])), *startup, basemap["americas_offline"], basemap["world_offline"]],
              included=True)]
    packs += [
        _pack(f"region-{region.replace('_', '-')}", "regional", info["title"],
              f"GBIF, iNaturalist and Doré records and host plants of {info['title']}.", region_files[region],
              countries=info["countries"])
        for region, info in REGIONS.items()]
    packs += [
        _pack(f"clade-{tribe.lower()}", "clade", tribe, f"Every GBIF, iNaturalist and Doré record of {tribe}."
              if tribe == "Ithomiini" else f"Every GBIF and iNaturalist record of {tribe}.", files, tribes=[tribe])
        for tribe, files in clades.items()]
    packs += [
        _pack("full-atlas", "full", "Full atlas", "Every record of the three tribes.",
              [file for files in clades.values() for file in files], tribes=manifest["tribes"]),
        _pack("basemap-neotropics", "basemap", "Offline Neotropics Basemap",
              "Country names and 5°/10° orientation grid for the offline map.",
              [basemap["neotropics_relief"]]),
        _pack("host-plants-guide", "hostplants", "Host-plant guide & photos",
              f"All {guide['counts']['associations']:,} audited host-plant records, synonym search, and "
              f"{guide['counts']['plant_thumbnails']} verified plant photos offline.",
              [_descriptor("hostplant-core", guide_file, id="hostplant_guide_core",
                           host_record_count=guide["counts"]["associations"]),
               _descriptor("hostplant-thumbs", photos_file, id="hostplant_thumbs",
                           photo_count=guide["counts"]["plant_thumbnails"])])]
    catalog = {"version": 1, "compact_format": FORMAT, "generated_at": manifest["generated_at"], "packs": packs}
    catalog["build_id"] = hashlib.sha256(_dump([catalog, compact])).hexdigest()[:16]
    (out / "data" / "offline_packs.json").write_bytes(_dump(catalog))


def build(public: Path, out: Path, *, force: bool = False, workers: int | None = None) -> bool:
    """Bring `out` up to date. Returns False when nothing had changed."""
    public, out = public.resolve(), out.resolve()
    previous = _load_state(out)
    fingerprint, inputs = _fingerprint(public, previous)
    state = {"fingerprint": fingerprint, "outputs": previous.get("outputs", {}), "inputs": inputs}
    if not force and previous.get("fingerprint") == fingerprint and _complete(out, state["outputs"]):
        if inputs != previous["inputs"]:
            (out / STATE_FILE).write_bytes(_dump(state))
        return False
    if out.exists() and any(out.iterdir()) and not (out / STATE_FILE).exists():
        raise SystemExit(f"{out} is not empty and was not made by this script")

    # Build beside the old files, then swap, so an interrupted run never leaves a mix of two versions.
    fresh, old = (out.with_name(f"{out.name}.{label}-{os.getpid()}") for label in ("new", "old"))
    fresh.mkdir(parents=True)
    try:
        compile_data(public, fresh, workers or min(4, os.cpu_count() or 1))
        state["outputs"] = {path.relative_to(fresh).as_posix(): path.stat().st_size
                            for path in sorted(fresh.rglob("*")) if path.is_file()}
        (fresh / STATE_FILE).write_bytes(_dump(state))
        if out.exists():
            out.rename(old)
        fresh.rename(out)
    finally:
        for folder in (fresh, old):
            if folder.exists() and out.exists():
                shutil.rmtree(folder)
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--public-dir", type=Path, default=ROOT / "public")
    parser.add_argument("--out-dir", type=Path, default=ROOT / ".cache" / "compact_data")
    parser.add_argument("--force", action="store_true", help="rebuild even when no input changed")
    args = parser.parse_args()
    if os.environ.get("SKIP_COMPACT_DATA") == "1":
        print("Compact data: skipped (SKIP_COMPACT_DATA=1)")
        return
    start = time.perf_counter()
    changed = build(args.public_dir, args.out_dir, force=args.force)
    print(f"Compact data: {'built' if changed else 'up to date'} in {time.perf_counter() - start:.1f} s ({args.out_dir})")


if __name__ == "__main__":
    main()
