// @vitest-environment happy-dom
// The files are written by scripts/wbin_codec.py, so these tests also check that Python and JavaScript agree.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'fflate'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, isReactive, nextTick, reactive, ref } from 'vue'
import ExportPanel from '../../components/ExportPanel.vue'
import { useDataLayer } from '../../composables/useDataLayer'
import { useDataStore } from '../../stores/data'
import { usePhotoLookup } from '../../stores/dataPhotoLookup'
import { useDatasetStore } from '../../stores/datasetStore'
import { useFilterStore } from '../../stores/filterStore'
import { normalizeCountryName } from '../clusterStats'
import { readGzipPayload } from '../gzipPayload'
import { sanitizeExportedRecords } from '../rExport'
import { resolvePointFeatures } from '../rExport/snapshot'
import { isSpeciesLevelRecord } from '../taxonRank'
import { decodeWbinPayload } from '../wbinClient'
import { decodeWbin, isWbinRow, materializeRawRow, materializeRow, parseWbin, toPlainRangesProps, WbinRow,
  wbinTransferables } from '../wbinDecode'

const SANGER = 'Sanger Institute'
const INAT = 'iNaturalist'
const DORE = 'Dore et al. (2022)'
const read = path => JSON.parse(readFileSync(`public/data/${path}`, 'utf8'))
const copy = value => JSON.parse(JSON.stringify(value))

/** `.wbin.gz` bytes of some records, from the Python encoder. */
function encode(rows, order = 'original') {
  const code = 'import json, sys; sys.path.insert(0, "."); from scripts.wbin_codec import encode_wbin_gz; '
    + 'sys.stdout.buffer.write(encode_wbin_gz(json.load(sys.stdin), order=sys.argv[1]))'
  const bytes = execFileSync('python3', ['-c', code, order], { input: JSON.stringify(rows), maxBuffer: 1e8 })
  return new Uint8Array(bytes)
}
const buffer = bytes => bytes.slice().buffer

/** What the app has always done to a record of a JSON file. */
function normalizeJson(rows, source) {
  return copy(rows).map(row => {
    if (row.country) row.country = normalizeCountryName(row.country)
    if (row.source !== source) row.source = source
    if (!row.subspecies || row.subspecies === 'Unknown' || row.subspecies === 'NA') row.subspecies = row.scientific_name || 'Unknown'
    return row
  })
}
const text = rows => rows.map(row => JSON.stringify(row))

const sangerRows = read('map_points_sanger.json')
const inatRows = read('occurrences/haeterini_inaturalist_001.json').slice(0, 400)
const oddRows = [
  { id: '1', scientific_name: 'Aeria elara', lat: -1.11556667, lng: 0.1 + 0.2, country: 'EC', subspecies: null, note: null },
  { id: '2', scientific_name: 'Aeria elara', lat: 1, lng: 2, country: '', subspecies: 'NA', observation_date: '0099-01-02' },
  { id: '3', scientific_name: 'Aeria olena', lat: 1, lng: 2, observation_date: '1899-12-31T23:59' },
  { subspecies: 'lyra', id: '9007199254740991', scientific_name: null, lat: 1, lng: 2, observation_date: '7-Apr-22' },
  { id: '5', scientific_name: '', lat: 1, lng: 2, country: null, name_correction: { to: 'b', from: 'a' } },
]
const sangerFile = encode(sangerRows)
const inatFile = encode(inatRows, 'taxon_morton')

afterEach(() => vi.unstubAllGlobals())

describe('readGzipPayload', () => {
  const raw = gunzipSync(sangerFile)
  // toEqual compares a million bytes one by one, in seconds.
  const isRaw = bytes => Buffer.compare(bytes, raw) === 0

  it('unpacks gzip data and passes on what the browser already unpacked', async () => {
    expect(isRaw(await readGzipPayload(buffer(sangerFile)))).toBe(true)
    expect(isRaw(await readGzipPayload(buffer(raw)))).toBe(true)
  })

  it('works without DecompressionStream', async () => {
    vi.stubGlobal('DecompressionStream', undefined)
    expect(isRaw(await readGzipPayload(sangerFile))).toBe(true)
  })

  it('refuses a partial download', async () => {
    await expect(readGzipPayload(sangerFile.slice(0, -5000))).rejects.toThrow()
    vi.stubGlobal('DecompressionStream', undefined)
    await expect(readGzipPayload(sangerFile.slice(0, -5000))).rejects.toThrow()
  })
})

describe('compact records', () => {
  const cases = [['the Sanger file', sangerRows, sangerFile, SANGER], ['sorted chunks', inatRows, inatFile, INAT],
    ['odd values', oddRows, encode(oddRows), INAT], ['odd values, sorted', oddRows, encode(oddRows, 'taxon_morton'), INAT]]

  it.each(cases)('gives back %s exactly, raw and normalized', (_, rows, file, source) => {
    const table = decodeWbin(gunzipSync(file), { source })
    const records = table.rows()
    expect(records).toHaveLength(rows.length)
    // As JSON text: same keys, in the same order, none added.
    expect(text(rows.map((_, i) => materializeRawRow(table, i)))).toEqual(text(rows))
    const expected = normalizeJson(rows, source)
    expect(text(records.map(materializeRow))).toEqual(text(expected))
    for (const key of new Set(rows.flatMap(Object.keys))) {
      expect(records.map(record => record[key])).toEqual(expected.map(row => row[key]))
    }
  })

  it('keeps coordinates finer than a millionth of a degree', () => {
    const record = decodeWbin(gunzipSync(sangerFile)).rows().find(row => row.id === 'CAM042412')
    expect(record.lat).toBe(-1.11556667)
  })

  it('tells an absent key from an explicit null', () => {
    const table = decodeWbin(gunzipSync(encode(oddRows)))
    expect(table.rows().map(row => row.note)).toEqual([null, undefined, undefined, undefined, undefined])
    expect('note' in materializeRow(table.rows()[1])).toBe(false)
  })

  it('hides its table and row number, and cannot be changed or made reactive', () => {
    const [record] = decodeWbin(gunzipSync(sangerFile)).rows()
    expect(Object.keys(record)).toEqual([])
    expect({ ...record }).toEqual({})
    expect(Object.getOwnPropertyDescriptor(record, '_t').enumerable).toBe(false)
    expect(Object.getOwnPropertyDescriptor(record, '_i').enumerable).toBe(false)
    expect(() => { record.country = 'Peru' }).toThrow(TypeError)
    expect(isReactive(reactive({ record }).record)).toBe(false)
    expect(JSON.parse(JSON.stringify(record))).toEqual(materializeRow(record))
    expect([isWbinRow(record), isWbinRow({ id: '1' }), isWbinRow(null)]).toEqual([true, false, false])
  })

  it('leaves plain records alone', () => {
    const row = { id: '1' }
    expect(materializeRow(row)).toBe(row)
    expect(toPlainRangesProps(row)).toBe(row)
  })

  it('classifies species-level records as the JSON records do', () => {
    const records = decodeWbin(gunzipSync(sangerFile), { source: SANGER }).rows()
    expect(records.map(isSpeciesLevelRecord)).toEqual(normalizeJson(sangerRows, SANGER).map(isSpeciesLevelRecord))
  })

  it('refuses other data', () => {
    expect(() => decodeWbin(new TextEncoder().encode('<!doctype html><html lang="en"></html>'))).toThrow('Not a .wbin file')
    expect(() => decodeWbin(gunzipSync(sangerFile).slice(0, -5000))).toThrow('Truncated')
  })

  it('finds the same fallback photo for every name', () => {
    const lookup = rows => {
      const photos = usePhotoLookup(ref(rows), ref(read('map_points_images.json')))
      photos.rebuildPhotoLookups()
      return { species: photos.photoLookup.value, rings: photos.mimicryPhotoLookup.value }
    }
    const expected = lookup(normalizeJson(sangerRows, SANGER))
    expect(Object.keys(expected.species).length).toBeGreaterThan(1000)
    expect(lookup(decodeWbin(gunzipSync(sangerFile), { source: SANGER }).rows())).toEqual(expected)
  })
})

describe('decoding in a worker', () => {
  /** Runs src/workers/wbinWorker.js on this thread, passing messages through structuredClone as a real worker does. */
  function stubWorker({ blocked = false } = {}) {
    const made = []
    vi.stubGlobal('Worker', class {
      constructor() {
        made.push(this)
        this.terminate = vi.fn()
        if (blocked) { setTimeout(() => this.onerror({ message: 'blocked' })); return }
        vi.stubGlobal('self', { postMessage: (data, transfer) => {
          const message = structuredClone(data, { transfer })
          setTimeout(() => this.onmessage({ data: message }))
        } })
        const scope = globalThis.self
        vi.resetModules()
        import('../../workers/wbinWorker').then(() => { this.handler = scope.onmessage })
      }
      postMessage(data, transfer) { this.handler({ data: structuredClone(data, { transfer }) }) }
    })
    return made
  }

  it('gives the same records and reports a damaged file', async () => {
    vi.resetModules()
    const made = stubWorker()
    const { decodeWbinPayload: decode } = await import('../wbinClient')
    const payload = buffer(inatFile)
    const table = await decode(payload, { source: INAT })
    expect(payload.byteLength, 'handed over, not copied').toBe(0)
    expect(text(table.rows())).toEqual(text(normalizeJson(inatRows, INAT)))
    await expect(decode(new TextEncoder().encode('x'.repeat(40)).buffer)).rejects.toThrow('Not a .wbin file')
    expect(made).toHaveLength(1)
  })

  it('decodes on this thread when the worker cannot start', async () => {
    vi.resetModules()
    stubWorker({ blocked: true })
    const { decodeWbinPayload: decode } = await import('../wbinClient')
    expect((await decode(buffer(inatFile))).rowCount).toBe(inatRows.length)
    vi.stubGlobal('Worker', undefined)
    expect((await decodeWbinPayload(buffer(inatFile))).rowCount).toBe(inatRows.length)
  })

  it('decodes one file at a time, and starts a new thread after an unreadable message', async () => {
    vi.resetModules()
    const made = []
    vi.stubGlobal('Worker', class {
      constructor() {
        made.push(this)
        this.sent = []
        this.terminate = vi.fn()
        setTimeout(() => this.onmessage({ data: { ready: true } }))
      }
      postMessage(data) { this.sent.push(data) }
    })
    const { decodeWbinPayload: decode } = await import('../wbinClient')
    const first = decode(buffer(inatFile))
    const second = decode(buffer(inatFile))
    const failed = expect(first).rejects.toThrow('unreadable message')
    await vi.waitFor(() => expect(made[0]?.sent).toHaveLength(1))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(made[0].sent, 'the second file waits for the first').toHaveLength(1)
    made[0].onmessageerror()
    await failed
    expect(made[0].terminate).toHaveBeenCalled()
    await vi.waitFor(() => expect(made[1]?.sent).toHaveLength(1))
    made[1].onmessage({ data: { id: made[1].sent[0].id, parsed: parseWbin(gunzipSync(inatFile)) } })
    expect((await second).rowCount).toBe(inatRows.length)
  })

  it('hands over each buffer once', () => {
    const buffers = wbinTransferables(parseWbin(gunzipSync(inatFile)))
    expect(new Set(buffers).size).toBe(buffers.length)
    expect(buffers.every(item => item instanceof ArrayBuffer)).toBe(true)
  })
})

describe('compact records in the app', () => {
  const rows = [...sangerRows.slice(0, 40), ...sangerRows.filter(row => row.subspecies).slice(0, 40)]
  const compact = () => decodeWbin(gunzipSync(encode(rows)), { source: SANGER }).rows()
  const features = records => records.map(properties => (
    { type: 'Feature', geometry: { type: 'Point', coordinates: [properties.lng, properties.lat] }, properties }))
  let app

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
  })
  afterEach(() => { app?.unmount(); app = null })

  it('gives MapLibre plain points in ranges mode', () => {
    useDatasetStore().allFeatures = compact()
    const store = useDataStore()
    store.setColorBy('species')
    store.visualizationMode = 'ranges'
    const added = {}
    const map = new Proxy({ addSource: (id, source) => { added[id] = source } }, {
      get: (target, key) => (key === 'then' ? undefined : target[key] ?? vi.fn()) })
    useDataLayer(ref(map), {}).addDataLayer({ skipZoom: true })
    const points = added['points-source'].data.features
    expect(points).toHaveLength(rows.length)
    expect(points.some(point => point.properties instanceof WbinRow)).toBe(false)
    // structuredClone, like MapLibre's worker, drops prototype getters.
    const expected = normalizeJson(rows, SANGER)
    expect(structuredClone(points).map(point => point.properties.scientific_name)).toEqual(expected.map(row => row.scientific_name))
    for (const key of ['id', 'subspecies', 'genus', 'mimicry_ring', 'sequencing_status', 'source']) {
      expect(points.map(point => point.properties[key])).toEqual(expected.map(row => row[key]))
    }
  })

  it('writes the same R export records and ranges points', () => {
    const plain = features(normalizeJson(rows, SANGER))
    const records = features(compact())
    expect(text(sanitizeExportedRecords(records))).toEqual(text(sanitizeExportedRecords(plain)))
    const options = { attribute: 'scientific_name', palette: {}, hiddenItems: [], project: ([x, y]) => ({ x, y }) }
    expect(text(resolvePointFeatures(records, options))).toEqual(text(resolvePointFeatures(plain, options)))
  })

  it('writes the same GeoJSON file', async () => {
    const exported = async records => {
      const pinia = createPinia()
      app = createApp(ExportPanel, { initialTab: 'export' }).use(pinia)
      const host = document.createElement('div')
      app.mount(host)
      const dataset = useDatasetStore(pinia)
      dataset.loading = false
      dataset.allFeatures = records
      await nextTick()
      let blob
      vi.spyOn(URL, 'createObjectURL').mockImplementation(value => { blob = value; return 'blob:x' })
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      ;[...host.querySelectorAll('button')].find(button => /geojson/i.test(button.textContent)).click()
      const { features: written } = JSON.parse(await blob.text())
      app.unmount()
      app = null
      vi.restoreAllMocks()
      return JSON.stringify(written)
    }
    const expected = await exported(normalizeJson(rows, SANGER))
    expect(JSON.parse(expected)).toHaveLength(rows.length)
    expect(await exported(compact())).toBe(expected)
  })
})

describe('loading compact files', () => {
  const doreRows = inatRows.slice(0, 5).map((row, i) => ({ ...row, id: `DORE_${i}`, tribe: 'Ithomiini', source: DORE }))
  const chunk = (path, count = inatRows.length) => (
    { id: 'haeterini_inaturalist', tribe: 'Haeterini', source: INAT, path: `occurrences/${path}.wbin.gz`, count })
  const manifest = (path, sanger = 'sanger.new') => ({
    version: 2, tribes: ['Ithomiini', 'Haeterini'], chunks: [chunk(path)],
    sources: {
      [SANGER]: { default: true, file: 'map_points_sanger.json', compact_path: `occurrences/${sanger}.wbin.gz`, records: sangerRows.length },
      [DORE]: { file: 'map_points_dore.json', compact_path: 'occurrences/dore.a.wbin.gz', records: 5 },
      [INAT]: { records: inatRows.length, chunks: ['haeterini_inaturalist'] },
    },
  })
  let files, asked, dataset

  beforeEach(() => {
    setActivePinia(createPinia())
    dataset = useDatasetStore()
    asked = []
    files = { 'data/occurrences/new.wbin.gz': inatFile, 'data/occurrences/sanger.new.wbin.gz': sangerFile,
      'data/occurrences/dore.a.wbin.gz': encode(doreRows), 'data/data_manifest.json': manifest('new') }
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      const path = url.slice(url.indexOf('data/'))
      asked.push(options?.cache ? `${path} ${options.cache}` : path)
      const body = files[path]
      if (body instanceof Error) throw body
      return { ok: Boolean(body), status: body ? 200 : 404, json: async () => body, arrayBuffer: async () => buffer(body) }
    }))
  })

  it('starts with the compact Sanger file, in its original order', async () => {
    await dataset.loadMapData()
    expect(asked).toContain('data/occurrences/sanger.new.wbin.gz')
    expect(asked).not.toContain('data/map_points_sanger.json')
    expect(dataset.allFeatures.map(row => row.id)).toEqual(sangerRows.map(row => row.id))
    expect(isWbinRow(dataset.allFeatures[0])).toBe(true)
  })

  it('loads and filters compact chunks and the Doré file', async () => {
    dataset.manifest = manifest('new')
    const filters = useFilterStore()
    filters.filters.source = [INAT, DORE]
    filters.filters.tribe = ['Haeterini', 'Ithomiini']
    await filters.loadSourcesForFilters()
    expect(dataset.recordCount).toBe(inatRows.length + 5)
    filters.filters.tribe = ['Haeterini']
    await filters.loadSourcesForFilters()
    expect(filters.filteredGeoJSON.features).toHaveLength(inatRows.length)
    expect(dataset.regionalCoverage).toEqual([])
  })

  it('reads the manifest again when a deploy has renamed the files, once', async () => {
    dataset.manifest = manifest('old', 'sanger.old')
    await dataset.loadSelection([INAT], ['Haeterini'])
    expect(asked).toEqual(['data/occurrences/old.wbin.gz', 'data/data_manifest.json no-store', 'data/occurrences/new.wbin.gz'])
    expect(dataset.recordCount).toBe(inatRows.length)
    expect(dataset.chunkError).toBe('')
    expect(dataset.manifest.chunks[0].path).toBe('occurrences/new.wbin.gz')
  })

  it('reports a file that is missing from the current manifest too', async () => {
    dataset.manifest = manifest('old')
    files['data/data_manifest.json'] = manifest('old')
    await dataset.loadSelection([INAT], ['Haeterini'])
    expect(asked).toEqual(['data/occurrences/old.wbin.gz', 'data/data_manifest.json no-store'])
    expect(dataset.chunkError).toContain(INAT)
  })

  it('refuses a file with another number of records or another tribe', async () => {
    dataset.manifest = { ...manifest('new'), chunks: [chunk('new', 3)] }
    await dataset.loadSelection([INAT], ['Haeterini'])
    expect(dataset.recordCount).toBe(0)
    expect(dataset.chunkError).toContain(INAT)
    dataset.manifest = { ...manifest('new'), chunks: [{ ...chunk('new'), tribe: 'Ithomiini' }] }
    await dataset.loadSelection([INAT], ['Ithomiini'])
    expect(dataset.recordCount).toBe(0)
  })

  describe('offline', () => {
    const packRows = [...inatRows.slice(0, 7), ...doreRows.slice(0, 2)]
    const region = (id, count, countries) => ({ id, kind: 'regional-occurrences', url: `data/packs/${id}.wbin.gz`, countries,
      record_count: count + 2, record_counts: [{ tribe: 'Haeterini', source: INAT, count }, { tribe: 'Ithomiini', source: DORE, count: 2 }] })
    const ecuador = region('region_ecuador', 3, ['Ecuador'])
    const andes = region('region_tropical_andes', 7, ['Ecuador', 'Peru'])
    const full = { id: 'haeterini_inaturalist', kind: 'occurrences', tribe: 'Haeterini', source: INAT,
      url: 'data/occurrences/older.wbin.gz', record_count: 11 }

    beforeEach(() => {
      dataset.manifest = manifest('new')
      files['data/occurrences/new.wbin.gz'] = new TypeError('Failed to fetch')
      files['data/occurrences/dore.a.wbin.gz'] = new TypeError('Failed to fetch')
      files['data/packs/region_ecuador.wbin.gz'] = encode([...inatRows.slice(0, 3), ...doreRows.slice(0, 2)])
      files['data/packs/region_tropical_andes.wbin.gz'] = encode(packRows)
      files['data/occurrences/older.wbin.gz'] = encode(inatRows.slice(0, 11))
    })

    it('uses the larger of two installed regions, once, and says so', async () => {
      dataset.installedPackDescriptors = [ecuador, andes]
      await dataset.loadSelection([INAT, DORE], [])
      expect(dataset.recordCount).toBe(9)
      expect(dataset.regionalCoverage).toMatchObject([{ region: 'region_tropical_andes', countries: ['Ecuador', 'Peru'], sources: [INAT, DORE] }])
    })

    it('prefers an installed full chunk, even of an earlier version', async () => {
      dataset.installedPackDescriptors = [andes, full]
      await dataset.loadSelection([INAT], ['Haeterini'])
      expect(dataset.recordCount).toBe(11)
      expect(dataset.regionalCoverage).toEqual([])
    })

    it('fetches the full chunk again once it can', async () => {
      dataset.installedPackDescriptors = [ecuador]
      await dataset.loadSelection([INAT], ['Haeterini'])
      expect(dataset.recordCount).toBe(3)
      files['data/occurrences/new.wbin.gz'] = inatFile
      await dataset.loadSelection([INAT], [])
      expect(dataset.recordCount).toBe(inatRows.length)
      expect(dataset.regionalCoverage).toEqual([])
    })

    it('reports the failure when no pack is installed', async () => {
      await dataset.loadSelection([INAT], ['Haeterini'])
      expect(dataset.recordCount).toBe(0)
      expect(dataset.chunkError).toContain(INAT)
    })
  })
})
