/**
 * Reader of the atlas's compact record files (`.wbin` v1, written by scripts/wbin_codec.py, which documents the
 * layout). `parseWbin` turns the bytes into typed arrays and can run in a worker. `WbinTable` serves them as records:
 * a `WbinRow` holds only its table and row number and reads each field when asked, so 280,000 records stay small.
 */
import { normalizeCountryName } from './clusterStats'

const ENC = { DICT_U8: 1, DICT_U16: 2, DICT_U32: 3, INT32_VARINT: 5, UTF8_ARENA: 7, SPARSE_DICT_U16: 8,
  SPARSE_UTF8: 9, PREFIX_STR: 10, DATE_PACKED: 11, SPARSE_F64: 12, U32_VARINT: 13 }
const VTYPE_STR = 0
// Row codes: 0 = key absent, 1 = null, 2 and up = a value.
const NULL_CODE = 1
const FIRST_VALUE = 2
const TAG_LITERAL = 2
const FIRST_TEMPLATE = 3
const PFX = { FROM_ID: 2, U32: 3, U64: 4, HEX16: 5, STR: 6 }
const DATE = { DAYS: 2, MINUTES: 3, LITERAL: 4 }

const utf8 = new TextDecoder()
const align = position => (position + 3) & ~3

// --- bytes to typed arrays --------------------------------------------------------------------------------------------

/** Reads blocks in file order. Every block starts on a 4-byte boundary, so typed arrays can point into the file. */
class Cursor {
  constructor(bytes, position, end) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    this.position = position
    this.end = end
  }

  take(length) {
    const start = this.position
    if (start + length > this.end) throw new Error('Truncated .wbin column')
    this.position = align(start + length)
    return start
  }

  u32() { return this.view.getUint32(this.take(4), true) }
  u8s(count) { const at = this.take(count); return this.bytes.subarray(at, at + count) }
  array(Type, count) { return new Type(this.bytes.buffer, this.bytes.byteOffset + this.take(count * Type.BYTES_PER_ELEMENT), count) }

  /** `count` varints stored in `length` bytes. */
  varints(count, length, Type = Uint32Array) {
    const { bytes } = this
    let at = this.take(length)
    const end = at + length
    const out = new Type(count)
    for (let i = 0; i < count; i++) {
      let value = 0
      let factor = 1
      let byte
      do {
        if (at >= end) throw new Error('Truncated .wbin column')
        byte = bytes[at++]
        value += (byte & 0x7f) * factor
        factor *= 128
      } while (byte & 0x80)
      out[i] = value
    }
    return out
  }

  /** Running totals of zigzag varint deltas. */
  deltas(count, length) {
    const out = this.varints(count, length, Float64Array)
    let total = 0
    for (let i = 0; i < count; i++) {
      const zigzag = out[i]
      total += zigzag % 2 ? -(zigzag + 1) / 2 : zigzag / 2
      out[i] = total
    }
    return out
  }

  sparseRows(count, length) {
    const out = this.varints(count, length)
    for (let i = 1; i < count; i++) out[i] += out[i - 1]
    return out
  }

  strings() {
    const count = this.u32()
    const offsets = this.array(Uint32Array, count + 1)
    return { offsets, bytes: this.u8s(offsets[count]) }
  }
}

/** Codes 0 and 1 stay; each value gets the next position in the string list. */
function numbered(tags) {
  const codes = new Uint32Array(tags.length)
  let next = FIRST_VALUE
  for (let i = 0; i < tags.length; i++) codes[i] = tags[i] === FIRST_VALUE ? next++ : tags[i]
  return codes
}

function parsePrefix(cursor, rowCount) {
  const count = cursor.u32()
  const tableBytes = cursor.u32()
  let at = cursor.take(tableBytes)
  const { bytes, view } = cursor
  const text = length => utf8.decode(bytes.subarray(at, (at += length)))
  const templates = []
  for (let i = 0; i < count; i++) {
    const mode = bytes[at]
    const before = view.getUint16(at + 1, true)
    const after = view.getUint16(at + 3, true)
    at += 5
    templates.push({ mode, prefix: text(before), suffix: text(after) })
  }
  const tags = cursor.u8s(rowCount)
  const [smallCount, bigCount, hexCount, bigBytes] = [cursor.u32(), cursor.u32(), cursor.u32(), cursor.u32()]
  const small = cursor.array(Uint32Array, smallCount)
  const big = cursor.varints(bigCount, bigBytes, Float64Array)
  const hex = cursor.u8s(hexCount * 16)
  const parts = cursor.strings()
  const literals = cursor.strings()
  // Each row's position in the list its part comes from.
  const slots = new Uint32Array(rowCount)
  const next = {}
  for (let i = 0; i < rowCount; i++) {
    if (tags[i] < TAG_LITERAL) continue
    const list = tags[i] === TAG_LITERAL ? 'literal' : templates[tags[i] - FIRST_TEMPLATE].mode
    next[list] ??= 0
    slots[i] = next[list]++
  }
  return { kind: 'prefix', templates, tags, slots, small, big, hex, parts, literals }
}

function parseDate(cursor, rowCount) {
  const tags = cursor.u8s(rowCount)
  const [dayCount, minuteCount] = [cursor.u32(), cursor.u32()]
  const lists = { [DATE.DAYS]: cursor.array(Int32Array, dayCount), [DATE.MINUTES]: cursor.array(Int32Array, minuteCount) }
  const next = { [DATE.DAYS]: 0, [DATE.MINUTES]: 0 }
  const values = new Int32Array(rowCount)
  let literal = 0
  for (let i = 0; i < rowCount; i++) {
    const tag = tags[i]
    if (tag === DATE.LITERAL) values[i] = literal++
    else if (tag >= DATE.DAYS) values[i] = lists[tag][next[tag]++]
  }
  return { kind: 'date', tags, values, literals: cursor.strings() }
}

function parseColumn(cursor, enc, rowCount) {
  switch (enc) {
    case ENC.DICT_U8: case ENC.DICT_U16: case ENC.DICT_U32: {
      const strings = cursor.strings()
      const codes = enc === ENC.DICT_U8 ? cursor.u8s(rowCount)
        : cursor.array(enc === ENC.DICT_U16 ? Uint16Array : Uint32Array, rowCount)
      return { kind: 'codes', codes, strings, repeated: true }
    }
    case ENC.UTF8_ARENA:
      return { kind: 'codes', codes: numbered(cursor.u8s(rowCount)), strings: cursor.strings(), repeated: false }
    case ENC.SPARSE_DICT_U16: case ENC.SPARSE_UTF8: {
      const [count, indexBytes, fallback] = [cursor.u32(), cursor.u32(), cursor.u32()]
      const rows = cursor.sparseRows(count, indexBytes)
      if (enc === ENC.SPARSE_UTF8) {
        return { kind: 'sparse', fallback, rows, codes: numbered(cursor.u8s(count)), strings: cursor.strings(), repeated: false }
      }
      const strings = cursor.strings()
      return { kind: 'sparse', fallback, rows, codes: cursor.array(Uint16Array, count), strings, repeated: true }
    }
    case ENC.INT32_VARINT: {
      const [scale, length] = [cursor.u32(), cursor.u32()]
      const values = cursor.deltas(rowCount, length)
      for (let i = 0; i < rowCount; i++) values[i] /= scale
      return { kind: 'numbers', values }
    }
    case ENC.U32_VARINT:
      return { kind: 'numbers', values: cursor.deltas(rowCount, cursor.u32()) }
    case ENC.SPARSE_F64: {
      const [count, indexBytes] = [cursor.u32(), cursor.u32()]
      const rows = cursor.sparseRows(count, indexBytes)
      const start = cursor.take(count * 8)
      const values = Float64Array.from({ length: count }, (_, i) => cursor.view.getFloat64(start + i * 8, true))
      return { kind: 'overrides', rows, values }
    }
    case ENC.DATE_PACKED: return parseDate(cursor, rowCount)
    case ENC.PREFIX_STR: return parsePrefix(cursor, rowCount)
    default: throw new Error(`Unknown .wbin column encoding: ${enc}`)
  }
}

/**
 * Split uncompressed `.wbin` bytes into plain objects and typed arrays, ready for `postMessage`.
 * @param {ArrayBuffer | Uint8Array} payload
 */
export function parseWbin(payload) {
  let bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload)
  if (bytes.byteOffset & 3) bytes = bytes.slice()
  if (bytes.length < 32 || utf8.decode(bytes.subarray(0, 4)) !== 'WBIN') throw new Error('Not a .wbin file')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint16(4, true)
  if (version !== 1) throw new Error(`Unsupported .wbin version: ${version}`)
  const rowCount = view.getUint32(8, true)
  const columnCount = view.getUint16(12, true)
  let entry = view.getUint32(16, true)
  const dataStart = view.getUint32(20, true)

  const columns = new Map()
  for (let i = 0; i < columnCount; i++) {
    if (entry + 12 > bytes.length) throw new Error('Truncated .wbin file')
    const nameLength = view.getUint16(entry, true)
    const start = dataStart + view.getUint32(entry + 4, true)
    const end = start + view.getUint32(entry + 8, true)
    if (end > bytes.length) throw new Error('Truncated .wbin file')
    const name = utf8.decode(bytes.subarray(entry + 12, entry + 12 + nameLength))
    columns.set(name, { ...parseColumn(new Cursor(bytes, start, end), bytes[entry + 2], rowCount), text: bytes[entry + 3] === VTYPE_STR })
    entry += 12 + nameLength
  }

  for (const [name, column] of columns) {
    const exact = columns.get(`_${name}_exact`)
    if (exact) exact.rows.forEach((row, i) => { column.values[row] = exact.values[i] })
  }
  // Stored rows are sorted for compression: `order[i]` is where original record i is stored.
  const positions = columns.get('_orig_idx')?.values
  let order = null
  if (positions) {
    order = new Uint32Array(rowCount)
    for (let i = 0; i < rowCount; i++) order[positions[i]] = i
  }
  const { codes, strings } = columns.get('_keys')
  for (const name of [...columns.keys()]) if (name.startsWith('_')) columns.delete(name)
  return { rowCount, order, keys: { codes, strings }, columns: [...columns] }
}

/** The distinct buffers behind a parsed file, to hand over to another thread without copying. */
export function wbinTransferables(value, found = new Set()) {
  if (ArrayBuffer.isView(value)) found.add(value.buffer)
  else if (value && typeof value === 'object') Object.values(value).forEach(item => wbinTransferables(item, found))
  return [...found]
}

// --- typed arrays to values -------------------------------------------------------------------------------------------

/** Strings decoded on first use. Repeated values are kept, so equal fields share one string. */
class Strings {
  constructor({ offsets, bytes }, { text = true, repeated = true, map = null } = {}) {
    Object.assign(this, { offsets, bytes, text, map, kept: repeated ? new Array(offsets.length - 1) : null })
  }

  at(index) {
    const kept = this.kept?.[index]
    if (kept !== undefined) return kept
    const string = utf8.decode(this.bytes.subarray(this.offsets[index], this.offsets[index + 1]))
    let value = this.text ? string : JSON.parse(string)
    if (this.map) value = this.map(value)
    if (this.kept) this.kept[index] = value
    return value
  }

  mapped(map) {
    return new Strings(this, { text: this.text, repeated: Boolean(this.kept), map })
  }
}

// `get(row)` of every column gives undefined for an absent key and null for an explicit null.
const blank = code => (code === NULL_CODE ? null : undefined)

class CodesColumn {
  constructor(codes, strings) { Object.assign(this, { codes, strings }) }
  get(row) {
    const code = this.codes[row]
    return code >= FIRST_VALUE ? this.strings.at(code - FIRST_VALUE) : blank(code)
  }
  mapped(map) { return new CodesColumn(this.codes, this.strings.mapped(map)) }
}

class SparseColumn {
  constructor({ fallback, rows, codes }, strings) { Object.assign(this, { fallback, rows, codes, strings }) }
  get(row) {
    const { rows } = this
    let low = 0
    let high = rows.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (rows[middle] < row) low = middle + 1
      else high = middle
    }
    const code = rows[low] === row ? this.codes[low] : this.fallback
    return code >= FIRST_VALUE ? this.strings.at(code - FIRST_VALUE) : blank(code)
  }
  mapped(map) { return new SparseColumn(this, this.strings.mapped(map)) }
}

class NumbersColumn {
  constructor(values) { this.values = values }
  get(row) { return this.values[row] }
}

const pad = (number, width) => String(number).padStart(width, '0')

class DateColumn {
  constructor({ tags, values, literals }) {
    Object.assign(this, { tags, values, literals: new Strings(literals), days: new Map() })
  }
  day(number) {
    let text = this.days.get(number)
    if (text === undefined) {
      const date = new Date(number * 86400000)
      text = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1, 2)}-${pad(date.getUTCDate(), 2)}`
      this.days.set(number, text)
    }
    return text
  }
  get(row) {
    const tag = this.tags[row]
    const value = this.values[row]
    if (tag === DATE.DAYS) return this.day(value)
    if (tag === DATE.LITERAL) return this.literals.at(value)
    if (tag !== DATE.MINUTES) return blank(tag)
    const day = Math.floor(value / 1440)
    const minutes = value - day * 1440
    return `${this.day(day)}T${pad(Math.floor(minutes / 60), 2)}:${pad(minutes % 60, 2)}`
  }
}

class PrefixColumn {
  constructor(column, ids) {
    Object.assign(this, column, { ids,
      parts: new Strings(column.parts, { repeated: false }), literals: new Strings(column.literals, { repeated: false }) })
  }
  part(mode, row) {
    const slot = this.slots[row]
    if (mode === PFX.U32) return this.small[slot]
    if (mode === PFX.FROM_ID) return this.ids().get(row)
    if (mode === PFX.STR) return this.parts.at(slot)
    if (mode === PFX.U64) return this.big[slot]
    return Array.from(this.hex.subarray(slot * 16, slot * 16 + 16), byte => pad(byte.toString(16), 2)).join('')
  }
  get(row) {
    const tag = this.tags[row]
    if (tag === TAG_LITERAL) return this.literals.at(this.slots[row])
    if (tag < TAG_LITERAL) return blank(tag)
    const { mode, prefix, suffix } = this.templates[tag - FIRST_TEMPLATE]
    return prefix + this.part(mode, row) + suffix
  }
}

const constant = value => ({ get: () => value })

function openColumn(column, ids) {
  const strings = column.strings && new Strings(column.strings, column)
  if (column.kind === 'codes') return new CodesColumn(column.codes, strings)
  if (column.kind === 'sparse') return new SparseColumn(column, strings)
  if (column.kind === 'numbers') return new NumbersColumn(column.values)
  if (column.kind === 'date') return new DateColumn(column)
  return new PrefixColumn(column, ids)
}

/**
 * One record of a table. Its fields are read-only getters on the prototype, already normalized. It has no enumerable
 * properties of its own: use `materializeRow` before spreading, cloning or sending it anywhere.
 */
export class WbinRow {
  constructor(table, index) {
    Object.defineProperty(this, '_t', { value: table })
    Object.defineProperty(this, '_i', { value: index })
  }

  toJSON() { return materializeRow(this) }
}
// Vue must not wrap records in reactive proxies (what markRaw sets on plain ones).
Object.defineProperty(WbinRow.prototype, '__v_skip', { value: true })

function exposeField(name) {
  if (Object.hasOwn(WbinRow.prototype, name)) {
    if (Object.getOwnPropertyDescriptor(WbinRow.prototype, name).get) return
    throw new Error(`Reserved record field: ${name}`)
  }
  Object.defineProperty(WbinRow.prototype, name, {
    get() { return this._t.columns[name]?.get(this._i) },
  })
}

export const isWbinRow = value => value instanceof WbinRow

export class WbinTable {
  /**
   * @param {ReturnType<typeof parseWbin>} parsed
   * @param {{ source?: string }} [options] `source`: the data source every record belongs to, whatever the file says
   */
  constructor({ rowCount, order, keys, columns }, { source } = {}) {
    Object.assign(this, { rowCount, order, source })
    this.keys = new CodesColumn(keys.codes, new Strings(keys.strings, { text: false }))
    this.raw = Object.create(null)
    for (const [name, column] of columns) this.raw[name] = openColumn(column, () => this.raw.id)

    // The same clean-up normalizeLoadedItem applies to plain records, once per distinct value.
    this.columns = Object.assign(Object.create(null), this.raw)
    const { country, subspecies, scientific_name: names } = this.raw
    if (country?.mapped) this.columns.country = country.mapped(normalizeCountryName)
    if (source) this.columns.source = constant(source)
    this.columns.subspecies = {
      get: row => {
        const value = subspecies?.get(row)
        return !value || value === 'Unknown' || value === 'NA' ? names?.get(row) || 'Unknown' : value
      },
    }
    Object.keys(this.columns).forEach(exposeField)
  }

  /** Where original record `index` is stored. */
  stored(index) { return this.order ? this.order[index] : index }

  /** Every record, in the order of the source file. */
  rows() { return Array.from({ length: this.rowCount }, (_, index) => new WbinRow(this, this.stored(index))) }
}

/** Decode uncompressed `.wbin` bytes on this thread. */
export const decodeWbin = (payload, options) => new WbinTable(parseWbin(payload), options)

function readKeys(table, columns, row) {
  const out = {}
  for (const key of table.keys.get(row)) out[key] = columns[key].get(row)
  return out
}

/** The plain object a normalized JSON record would be: same keys in the same order, none added. Others pass through. */
export function materializeRow(row) {
  if (!isWbinRow(row)) return row
  const { _t: table, _i: index } = row
  const out = readKeys(table, table.columns, index)
  if (table.source && !('source' in out)) out.source = table.source
  if (!('subspecies' in out)) out.subspecies = row.subspecies
  return out
}

/** Record `index` of the source file exactly as the JSON had it, before any normalization. */
export function materializeRawRow(table, index) {
  return readKeys(table, table.raw, table.stored(index))
}

// What the range map's paint, labels and exports read from a point. MapLibre copies feature properties to its worker
// and refuses class instances.
const RANGE_FIELDS = ['id', 'scientific_name', 'genus', 'species', 'subspecies', 'tribe', 'mimicry_ring',
  'sequencing_status', 'source', 'country', 'collection_location']

export function toPlainRangesProps(row) {
  if (!isWbinRow(row)) return row
  const out = {}
  for (const key of RANGE_FIELDS) {
    const value = row[key]
    if (value !== undefined) out[key] = value
  }
  return out
}
