// @vitest-environment happy-dom
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync, strToU8 } from 'fflate'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAreaSummaryStore } from '../areaSummary'
import { useDatasetStore } from '../datasetStore'
import { coverageSuffix, coverageText } from '../recordFiles'
import { shellStatus } from '../../composables/usePwaUpdate'
import { PACKS_CACHE, STORAGE_KEY, openThumbBundle, useOfflinePacksStore, verifyFile } from '../offlinePacksStore'

const INAT = 'iNaturalist'
const GBIF = 'GBIF (Museums & other)'
const DORE = 'Dore et al. (2022)'
const NAMES = { Ithomiini: 'Mechanitis polymnia', Heliconiini: 'Heliconius melpomene', Haeterini: 'Cithaerias aurora' }

// --- files ---
const rowsOf = (tribe, source, country, count, tag = '') => Array.from({ length: count }, (_, i) => ({
  id: `${tag}${tribe}-${source}-${country}-${i}`, scientific_name: NAMES[tribe], tribe, source, country, lat: -1 - i / 10, lng: -78 }))
/** Many record files in one run of the Python encoder. */
function encodeAll(sets) {
  const code = 'import json, sys, base64; sys.path.insert(0, "."); from scripts.wbin_codec import encode_wbin_gz; '
    + 'print(json.dumps({name: base64.b64encode(encode_wbin_gz(rows)).decode() for name, rows in json.load(sys.stdin).items()}))'
  const out = JSON.parse(execFileSync('python3', ['-c', code], { input: JSON.stringify(sets), maxBuffer: 1e8 }))
  return Object.fromEntries(Object.entries(out).map(([name, text]) => [name, new Uint8Array(Buffer.from(text, 'base64'))]))
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const buffer = bytes => bytes.slice().buffer

const everywhere = (tribe, source) => [...rowsOf(tribe, source, 'Ecuador', 2), ...rowsOf(tribe, source, 'Peru', 3), ...rowsOf(tribe, source, 'Brazil', 4)]
const CHUNKS = Object.keys(NAMES).flatMap(tribe => [INAT, GBIF].map(source => ({ tribe, source, rows: everywhere(tribe, source) })))
const DORE_ROWS = everywhere('Ithomiini', DORE)
const ALL = [...CHUNKS.flatMap(chunk => chunk.rows), ...DORE_ROWS]
const inCountries = (...countries) => ALL.filter(row => countries.includes(row.country))
const chunkId = ({ tribe, source }) => `${tribe.toLowerCase()}_${source === INAT ? 'inaturalist' : 'gbif_other'}`
const ECUADOR_B = [...inCountries('Ecuador'), ...rowsOf('Haeterini', INAT, 'Ecuador', 5, 'new-')]
const encoded = encodeAll({
  ...Object.fromEntries(CHUNKS.map(chunk => [chunkId(chunk), chunk.rows])),
  dore: DORE_ROWS, ecuador: inCountries('Ecuador'), andes: inCountries('Ecuador', 'Peru'),
  ecuadorB: ECUADOR_B,
})
const CELLS = {
  ecuador: { N00_W077: { taxa: ['a'], rows: [[0, 0.02, -76.26, null, '11']] } },
  andes: { N00_W077: { taxa: ['a'], rows: [[0, 0.02, -76.26, null, '11']] }, S01_W077: { taxa: ['b'], rows: [[0, -0.02, -76.26, 5, '13']] } },
}
const zip = value => gzipSync(strToU8(JSON.stringify(value)))

let server // path -> bytes, or an Error
function file(url, bytes, extra) {
  const raw = gunzipSync(bytes)
  server[url] = bytes
  return { url, download_bytes: bytes.length, raw_bytes: raw.length, raw_sha256: sha256(raw), ...extra }
}
function regionFile(id, bytes, countries, rows = inCountries(...countries), url = `data/packs/${id}.a.wbin.gz`) {
  const counts = new Map()
  for (const { tribe, source } of rows) {
    const key = `${tribe}|${source}`
    counts.set(key, { tribe, source, count: (counts.get(key)?.count || 0) + 1 })
  }
  return file(url, bytes, { id, kind: 'regional-occurrences', countries, record_count: rows.length, record_counts: [...counts.values()] })
}

function makeCatalog() {
  const chunks = Object.fromEntries(CHUNKS.map(chunk => [chunkId(chunk), file(`data/occurrences/${chunkId(chunk)}.a.wbin.gz`, encoded[chunkId(chunk)],
    { id: chunkId(chunk), kind: 'occurrences', tribe: chunk.tribe, source: chunk.source, record_count: chunk.rows.length })]))
  const dore = file('data/occurrences/dore.a.wbin.gz', encoded.dore,
    { id: 'dore', kind: 'occurrences', tribe: 'Ithomiini', source: DORE, record_count: DORE_ROWS.length })
  const pack = (id, tier, files) => ({ id, tier, title: id, files, download_bytes: files.reduce((sum, entry) => sum + entry.download_bytes, 0) })
  const clade = tribe => [chunks[`${tribe}_inaturalist`], chunks[`${tribe}_gbif_other`]]
  return { version: 1, packs: [
    { ...pack('lite-field', 'included', [dore]), included: true },
    pack('region-ecuador', 'regional', [regionFile('region_ecuador', encoded.ecuador, ['Ecuador']),
      file('data/packs/area_cells_ecuador.a.json.gz', zip(CELLS.ecuador), { id: 'area_cells_ecuador', kind: 'area-cells' })]),
    pack('region-tropical-andes', 'regional', [regionFile('region_tropical_andes', encoded.andes, ['Ecuador', 'Peru']),
      file('data/packs/area_cells_tropical_andes.a.json.gz', zip(CELLS.andes), { id: 'area_cells_tropical_andes', kind: 'area-cells' })]),
    pack('clade-ithomiini', 'clade', [...clade('ithomiini'), dore]),
    pack('clade-haeterini', 'clade', clade('haeterini')),
    pack('full-atlas', 'full', [...Object.values(chunks), dore]),
  ] }
}
const MANIFEST = {
  version: 2, tribes: Object.keys(NAMES),
  chunks: CHUNKS.map(chunk => ({ id: chunkId(chunk), tribe: chunk.tribe, source: chunk.source, count: chunk.rows.length,
    path: `occurrences/${chunkId(chunk)}.a.wbin.gz` })),
  sources: { [INAT]: {}, [GBIF]: {}, [DORE]: { file: 'map_points_dore.json', compact_path: 'occurrences/dore.a.wbin.gz', records: DORE_ROWS.length } },
}

// --- a browser ---
const absolute = url => new URL(url, location.href).href
class FakeCache {
  entries = new Map()
  async match(url) { return this.entries.get(absolute(url))?.clone() }
  async put(url, response) {
    this.onPut?.(url)
    this.entries.set(absolute(url), response)
  }
  async delete(url) { return this.entries.delete(absolute(url)) }
  async keys() { return [...this.entries.keys()].map(url => ({ url })) }
}
let cache, asked, dataset, packs, onLine

function connect(connected) {
  onLine = connected
  window.dispatchEvent(new Event(connected ? 'online' : 'offline'))
}
/** The page after a reload: new stores, the same device. */
function reload() {
  setActivePinia(createPinia())
  dataset = useDatasetStore()
  dataset.manifest = structuredClone(MANIFEST)
  packs = useOfflinePacksStore()
}
const cached = () => [...cache.entries.keys()].map(url => url.replace(absolute('/'), '')).sort()
const urlsOf = id => packs.packs.find(pack => pack.id === id).files.map(entry => entry.url).sort()
const dataAsked = () => asked.filter(url => !url.endsWith('offline_packs.json'))

beforeEach(async () => {
  localStorage.clear()
  server = {}
  asked = []
  onLine = true
  cache = new FakeCache()
  server['data/offline_packs.json'] = strToU8(JSON.stringify(makeCatalog()))
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine)
  vi.stubGlobal('caches', {
    open: async name => { expect(name).toBe(PACKS_CACHE); return cache },
    match: async url => cache.match(url),
  })
  vi.stubGlobal('fetch', vi.fn(async url => {
    const path = url.replace(/^\//, '')
    asked.push(path)
    const body = server[path]
    if (!onLine) throw new TypeError('Failed to fetch')
    if (body instanceof Error) throw body
    return body ? new Response(buffer(body)) : new Response('', { status: 404 })
  }))
  connect(true)
  reload()
  await packs.loadCatalog()
  asked = []
})
afterEach(() => {
  connect(true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('downloading a pack', () => {
  it('stores every file, remembers the pack after a reload and reports its status', async () => {
    const ecuador = packs.packs.find(pack => pack.id === 'region-ecuador')
    expect(packs.statusOf(ecuador)).toBe('available')
    expect(packs.bytesToGet(ecuador)).toBe(ecuador.download_bytes)
    const done = packs.install('region-ecuador')
    expect(packs.statusOf(ecuador)).toBe('downloading')
    expect(await done).toBe(true)
    expect(cached()).toEqual(urlsOf('region-ecuador'))
    expect(packs.statusOf(ecuador)).toBe('installed')
    expect(packs.downloading).toBe(false)
    reload()
    expect(dataset.installedPackDescriptors.map(entry => entry.id)).toEqual(['region_ecuador', 'area_cells_ecuador'])
    expect(dataset.installedPackDescriptors[0]).toEqual(ecuador.files[0])
  })

  it('goes on after a lost connection without asking again for the files it has', async () => {
    const [records, cells] = packs.packs.find(pack => pack.id === 'region-ecuador').files
    const bytes = server[cells.url]
    delete server[cells.url]
    expect(await packs.install('region-ecuador')).toBe(false)
    expect(cached()).toEqual([records.url])
    expect(packs.errors['region-ecuador']).toBeTruthy()
    expect(dataset.installedPackDescriptors).toEqual([])

    reload()
    await packs.loadCatalog()
    await packs.refreshCached()
    const ecuador = packs.packs.find(pack => pack.id === 'region-ecuador')
    expect(packs.statusOf(ecuador)).toBe('incomplete')
    expect(packs.bytesToGet(ecuador)).toBe(cells.download_bytes)
    server[cells.url] = bytes
    asked = []
    expect(await packs.install('region-ecuador')).toBe(true)
    expect(dataAsked()).toEqual([cells.url])
    expect(packs.statusOf(ecuador)).toBe('installed')
  })

  it('tries a dropped file again by itself', async () => {
    vi.useFakeTimers()
    const { url } = packs.packs.find(pack => pack.id === 'region-ecuador').files[0]
    const bytes = server[url]
    server[url] = new TypeError('Failed to fetch')
    const done = packs.install('region-ecuador')
    await vi.advanceTimersByTimeAsync(400)
    server[url] = bytes
    await vi.advanceTimersByTimeAsync(5000)
    expect(await done).toBe(true)
    expect(asked.filter(path => path === url).length).toBeGreaterThan(1)
  })

  it('stops when cancelled and keeps nothing half written', async () => {
    const done = packs.install('region-ecuador')
    packs.cancel('region-ecuador')
    expect(await done).toBe(false)
    expect(cached()).toEqual([])
    expect(packs.errors['region-ecuador']).toBeUndefined()
  })

  it('keeps the finished files when the browser runs out of storage', async () => {
    const [records, cells] = packs.packs.find(pack => pack.id === 'region-ecuador').files
    cache.onPut = url => { if (url.endsWith(cells.url)) throw new DOMException('Full', 'QuotaExceededError') }
    expect(await packs.install('region-ecuador')).toBe(false)
    expect(packs.errors['region-ecuador']).toMatch(/storage/)
    expect(cached()).toEqual([records.url])
    expect(packs.installed['region-ecuador']).toBeUndefined()
    cache.onPut = null
    asked = []
    expect(await packs.install('region-ecuador')).toBe(true)
    expect(dataAsked()).toEqual([cells.url])
  })
})

describe('checking a file', () => {
  it('accepts the gzipped file and the one the server unpacked, and nothing else', async () => {
    const [records, cells] = packs.packs.find(pack => pack.id === 'region-ecuador').files
    const raw = gunzipSync(encoded.ecuador)
    await expect(verifyFile(records, buffer(encoded.ecuador))).resolves.toBeUndefined()
    await expect(verifyFile(records, buffer(raw))).resolves.toBeUndefined()
    await expect(verifyFile(records, buffer(raw.slice(0, -1)))).rejects.toThrow('Incomplete')
    const changed = raw.slice()
    changed[changed.length - 1] ^= 1
    await expect(verifyFile(records, buffer(changed))).rejects.toThrow('checksum')
    await expect(verifyFile(records, buffer(strToU8('<!doctype html>')))).rejects.toThrow('not a record file')
    await expect(verifyFile(cells, buffer(zip(CELLS.andes)))).rejects.toThrow()
  })

  it('never stores a file with the wrong content', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { url } = packs.packs.find(pack => pack.id === 'region-ecuador').files[0]
    server[url] = encoded.andes
    let result
    packs.install('region-ecuador').then(value => { result = value })
    // Unpacking and hashing take real time between the pauses.
    while (result === undefined) {
      await vi.advanceTimersByTimeAsync(1000)
      await new Promise(resolve => setImmediate(resolve))
    }
    expect(result).toBe(false)
    expect(asked.filter(path => path === url)).toHaveLength(4)
    expect(cached()).toEqual([])
  })
})

describe('a new version of the data', () => {
  const newUrl = 'data/packs/region_ecuador.b.wbin.gz'
  function deploy() {
    const catalog = makeCatalog()
    const ecuador = catalog.packs.find(pack => pack.id === 'region-ecuador')
    ecuador.files[0] = regionFile('region_ecuador', encoded.ecuadorB, ['Ecuador'], ECUADOR_B, newUrl)
    delete server['data/packs/region_ecuador.a.wbin.gz']
    server['data/offline_packs.json'] = strToU8(JSON.stringify(catalog))
    return ecuador
  }
  const count = async () => {
    await dataset.loadSelection([INAT], ['Haeterini'])
    return dataset.recordCount
  }

  it('keeps the installed version working offline until the new one is complete, then drops it', async () => {
    await packs.install('region-ecuador')
    const old = cached()
    deploy()
    const bytes = server[newUrl]
    server[newUrl] = undefined
    await packs.loadCatalog({ fresh: true })
    expect(packs.statusOf(packs.packs.find(pack => pack.id === 'region-ecuador'))).toBe('update')
    expect(await packs.install('region-ecuador')).toBe(false)
    expect(cached()).toEqual(old)

    connect(false)
    reload()
    // The app itself is of version B: it asks for a chunk this device never had.
    dataset.manifest.chunks.forEach(chunk => { chunk.path = chunk.path.replace('.a.', '.b.') })
    asked = []
    expect(await count()).toBe(2)
    expect(dataset.chunkError).toBe('')
    expect(asked).toEqual([])

    connect(true)
    await packs.loadCatalog()
    server[newUrl] = bytes
    expect(await packs.install('region-ecuador')).toBe(true)
    expect(cached()).toEqual(urlsOf('region-ecuador'))
    expect(cached()).toContain(newUrl)
    connect(false)
    reload()
    expect(await count()).toBe(7)
  })

  it('reads the list again when the files it names are gone', async () => {
    deploy()
    expect(await packs.install('region-ecuador')).toBe(true)
    expect(cached()).toContain(newUrl)
  })
})

describe('records without a connection', () => {
  const TRIBES = Object.keys(NAMES)
  /** Offline after a reload with some packs installed: the records shown, and what was asked from the network. */
  async function offlineWith(ids, sources = [INAT, GBIF, DORE], tribes = []) {
    for (const id of ids) expect(await packs.install(id)).toBe(true)
    connect(false)
    reload()
    asked = []
    await dataset.loadSelection(sources, tribes)
    expect(asked).toEqual([])
    const shown = dataset.allFeatures.map(row => row.id)
    expect(new Set(shown).size).toBe(shown.length)
    return dataset.allFeatures
  }
  const count = (rows, tribe, source) => rows.filter(row => row.tribe === tribe && row.source === source).length

  it.each([['region-ecuador', 2, 'region_ecuador'], ['region-tropical-andes', 5, 'region_tropical_andes']])(
    'shows all three tribes and Doré from %s', async (id, each, region) => {
      const rows = await offlineWith([id])
      for (const tribe of TRIBES) for (const source of [INAT, GBIF]) expect(count(rows, tribe, source)).toBe(each)
      expect(count(rows, 'Ithomiini', DORE)).toBe(each)
      expect(dataset.chunkError).toBe('')
      expect(dataset.regionalCoverage.map(part => part.region)).toEqual([region])
      expect(dataset.regionalCoverage[0].sources.toSorted()).toEqual([DORE, GBIF, INAT].toSorted())
      expect(coverageText(dataset.regionalCoverage)).toBe(`GBIF, iNaturalist, Doré: ${region === 'region_ecuador' ? 'Ecuador' : 'Tropical Andes'} only (offline pack)`)
    })

  it('takes each tribe and source from one place: full chunk, then Tropical Andes, then Ecuador', async () => {
    const rows = await offlineWith(['region-ecuador', 'region-tropical-andes', 'clade-ithomiini'])
    for (const source of [INAT, GBIF, DORE]) expect(count(rows, 'Ithomiini', source)).toBe(9)
    for (const tribe of ['Heliconiini', 'Haeterini']) expect(count(rows, tribe, INAT)).toBe(5)
    expect(dataset.regionalCoverage).toMatchObject([{ region: 'region_tropical_andes', countries: ['Ecuador', 'Peru'], sources: [INAT, GBIF] }])
  })

  it('names only the tribes limited to Ecuador when Ithomiini is here in full', async () => {
    await offlineWith(['region-ecuador', 'clade-ithomiini'])
    const [entry] = dataset.regionalCoverage
    expect(entry.pairs).toHaveLength(4)
    expect(entry.pairs.map(pair => pair.tribe)).not.toContain('Ithomiini')
    expect(coverageText(dataset.regionalCoverage)).toBe('Heliconiini & Haeterini (GBIF, iNaturalist): Ecuador only (offline pack)')
    expect(coverageSuffix(dataset.regionalCoverage)).toBe('_ecuador_offline')
    // With only a limited tribe chosen, the source says it all.
    await dataset.loadSelection([INAT], ['Haeterini'])
    expect(coverageText(dataset.regionalCoverage)).toBe('iNaturalist: Ecuador only (offline pack)')
    await dataset.loadSelection([INAT], ['Ithomiini'])
    expect(coverageText(dataset.regionalCoverage)).toBe('')
    expect(coverageSuffix(dataset.regionalCoverage)).toBe('')
  })

  it('shows a tribe pack in full, and says which tribes are missing without asking the network', async () => {
    const rows = await offlineWith(['clade-haeterini'], [INAT], ['Haeterini'])
    expect(rows).toHaveLength(9)
    expect(dataset.regionalCoverage).toEqual([])
    await dataset.loadSelection([INAT], [])
    expect(asked).toEqual([])
    expect(dataset.chunkError).toContain('iNaturalist (Ithomiini, Heliconiini)')
    expect(dataset.chunkError).toContain('Not on this device')
    // The missing tribes come by themselves with the connection.
    connect(true)
    await vi.waitFor(() => expect(dataset.recordCount).toBe(27))
    expect(dataset.chunkError).toBe('')
  })

  it('replaces the records of a region with the complete ones once online', async () => {
    await offlineWith(['region-ecuador'], [INAT])
    expect(dataset.recordCount).toBe(6)
    connect(true)
    await dataset.loadFullRecords()
    expect(dataset.recordCount).toBe(27)
    expect(dataset.regionalCoverage).toEqual([])
  })
})

describe('deleting a pack', () => {
  it('keeps the files another pack needs', async () => {
    await packs.install('full-atlas')
    asked = []
    await packs.install('clade-ithomiini')
    expect(dataAsked()).toEqual([])
    await packs.remove('full-atlas')
    expect(cached()).toEqual(urlsOf('clade-ithomiini'))
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)).packs).toHaveProperty(['clade-ithomiini'])
    expect(packs.statusOf(packs.packs.find(pack => pack.id === 'full-atlas'))).toBe('available')
    await packs.remove('clade-ithomiini')
    expect(cached()).toEqual([])
    expect(dataset.installedPackDescriptors).toEqual([])
  })

  it('keeps the whole atlas when only a tribe of it goes', async () => {
    await packs.install('clade-ithomiini')
    await packs.install('full-atlas')
    await packs.remove('clade-ithomiini')
    expect(cached()).toEqual(urlsOf('full-atlas'))
  })
})

describe('host plants of an area', () => {
  const metadata = {
    'data/host_plants/area_cells/index.json': { cells: { N00_W077: 1, S01_W077: 1 } },
    'data/host_plants/host_plant_layers_manifest.json': { taxa: ['a', 'b'].map(slug => ({ slug, canonical_name: `Solanum ${slug}`, rank: 'species' })) },
    'data/host_plants/host_plant_associations.json': { associations: [{ butterfly_taxon: 'Mechanitis polymnia', host_taxon_slug: 'a', host_id_level: 'species', evidence_level: 'direct' }] },
  }
  async function openOffline(id) {
    if (id) await packs.install(id)
    // The app shell keeps these three.
    for (const [url, value] of Object.entries(metadata)) await cache.put(`/${url}`, new Response(JSON.stringify(value)))
    connect(false)
    reload()
    asked = []
    const area = useAreaSummaryStore()
    area.butterfly = 'any'
    area.open({ lat: 0.01, lng: -76.26 })
    await vi.waitFor(() => expect(['ready', 'offline', 'error']).toContain(area.plantsState))
    expect(asked).toEqual([])
    return area
  }

  it('come from the installed region without a request', async () => {
    const area = await openOffline('region-tropical-andes')
    expect(area.plantsState).toBe('ready')
    expect(area.plants.plants.map(({ name }) => name)).toEqual(['Solanum a'])
    expect([...(await packs.readAreaCells(['N00_W077', 'S01_W077', 'N50_E000'])).keys()]).toEqual(['N00_W077', 'S01_W077'])
  })

  it('are not claimed when a part of the area is in no installed region', async () => {
    expect((await openOffline('region-ecuador')).plantsState).toBe('offline')
  })

  it('say they need a pack when none is installed', async () => {
    expect((await openOffline(null)).plantsState).toBe('offline')
  })
})

describe('the included pack', () => {
  afterEach(() => { shellStatus.value = 'unavailable' })
  it.each(['preparing', 'unavailable', 'ready'])('is %s with the app itself', state => {
    shellStatus.value = state
    expect(packs.statusOf(packs.packs.find(pack => pack.included))).toBe(state)
  })
})

describe('the host-plant photo file', () => {
  const himg = images => {
    let offset = 0
    const entries = Object.fromEntries(Object.entries(images).map(([slug, bytes]) => {
      const entry = [slug, { offset, length: bytes.length, creator: 'Ana' }]
      offset += bytes.length
      return entry
    }))
    const header = new TextEncoder().encode(JSON.stringify({ version: 1, entries }))
    const out = new Uint8Array(8 + header.length + offset)
    out.set(strToU8('HIMG'))
    new DataView(out.buffer).setUint32(4, header.length, true)
    out.set(header, 8)
    Object.values(images).reduce((at, bytes) => { out.set(bytes, at); return at + bytes.length }, 8 + header.length)
    return out
  }
  const PHOTOS = { species_a: new Uint8Array([1, 2, 3]), species_b: new Uint8Array([4, 5, 6, 7]) }
  const url = 'data/packs/hostplant_thumbs.aaaaaaaaaaaa.himg'
  const describeFile = bytes => ({ url, raw_bytes: bytes.length, raw_sha256: sha256(bytes) })
  afterEach(() => vi.restoreAllMocks())

  it('is accepted only with its own first bytes, size and checksum', async () => {
    const good = himg(PHOTOS)
    await expect(verifyFile(describeFile(good), buffer(good))).resolves.toBeUndefined()
    const other = good.slice(); other[0] = 88
    await expect(verifyFile(describeFile(other), buffer(other))).rejects.toThrow('not a photo file')
    await expect(verifyFile(describeFile(good), buffer(good.slice(0, -1)))).rejects.toThrow('Incomplete')
    const changed = good.slice(); changed[changed.length - 1] ^= 1
    await expect(verifyFile(describeFile(good), buffer(changed))).rejects.toThrow('checksum')
  })

  it('gives each plant its own bytes as WebP, once, and ends every URL when closed', async () => {
    const made = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => `blob:${made.push(blob)}`)
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const bundle = await openThumbBundle(new Blob([himg(PHOTOS)]))
    expect(bundle.entries.species_b.creator).toBe('Ana')
    expect([bundle.url('species_b'), bundle.url('species_b'), bundle.url('species_a')]).toEqual(['blob:1', 'blob:1', 'blob:2'])
    expect([...new Uint8Array(await made[0].arrayBuffer())]).toEqual([4, 5, 6, 7])
    expect(made[0].type).toBe('image/webp')
    expect([bundle.url('species_none'), bundle.url('constructor')]).toEqual([null, null])
    bundle.close()
    expect(revoked.mock.calls.flat()).toEqual(['blob:1', 'blob:2'])
    expect(bundle.url('species_a')).toBe(null)
  })

  it('is read from the installed pack and let go when the pack is removed', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    expect(await packs.readHostPlantThumbBundle()).toBe(null)
    const cache = await caches.open(PACKS_CACHE)
    await cache.put(`/${url}`, new Response(himg(PHOTOS)))
    const dataset = useDatasetStore()
    dataset.installedPackDescriptors = [{ kind: 'hostplant-thumbs', url }]
    const bundle = await packs.readHostPlantThumbBundle()
    expect(bundle.url('species_a')).toBe('blob:x')
    expect(await packs.readHostPlantThumbBundle()).toBe(bundle)
    dataset.installedPackDescriptors = []
    await Promise.resolve(); await Promise.resolve()
    expect(revoked).toHaveBeenCalledWith('blob:x')
    expect(await packs.readHostPlantThumbBundle()).toBe(null)
  })

  it('reads the guide records from the device, also when the site has moved on', async () => {
    const core = tag => zip({ schema_version: '2.0.0', tag })
    const cache = await caches.open(PACKS_CACHE)
    await cache.put('/data/packs/hostplant_guide_core.old.json.gz', new Response(core('installed')))
    const dataset = useDatasetStore()
    dataset.manifest = { host_plant_guide_pack: { core: { path: 'packs/hostplant_guide_core.new.json.gz' } } }
    dataset.installedPackDescriptors = [{ kind: 'hostplant-core', url: 'data/packs/hostplant_guide_core.old.json.gz' }]
    connect(false)
    expect((await packs.readHostPlantCore()).tag).toBe('installed')
  })
})
