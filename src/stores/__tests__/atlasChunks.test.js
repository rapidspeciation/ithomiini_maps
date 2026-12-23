import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useDatasetStore } from '../datasetStore'
import { useFilterStore } from '../filterStore'
import { useSDMStore } from '../sdm'
import metadata from '../../../public/data/sdm/sdm_metadata.json'

const names = { Heliconiini: 'Heliconius melpomene', Haeterini: 'Cithaerias aurora' }
const dore = 'Dore et al. (2022)'
let dataset, filters

beforeEach(() => {
  setActivePinia(createPinia())
  dataset = useDatasetStore()
  filters = useFilterStore()
  dataset.manifest = {
    version: 2, tribes: ['Ithomiini', ...Object.keys(names)],
    sources: { iNaturalist: {}, [dore]: { file: 'dore.json', records: 1 } },
    chunks: Object.keys(names).map(tribe => ({
      id: tribe, tribe, source: 'iNaturalist', path: tribe + '.json', count: 1,
    })),
  }
  vi.stubGlobal('fetch', vi.fn(async url => {
    const tribe = Object.keys(names).find(t => url.includes(t)) || 'Ithomiini'
    return { ok: true, json: async () => [{
      tribe, scientific_name: names[tribe] || 'Mechanitis polymnia', lat: 0, lng: -80,
    }] }
  }))
})
afterEach(() => vi.unstubAllGlobals())

it('loads only requested tribes and releases deselected rows and search options', async () => {
  filters.filters.source = ['iNaturalist', dore]
  for (const tribe of Object.keys(names)) {
    filters.filters.tribe = [tribe]
    await filters.loadSourcesForFilters()
    expect(dataset.recordCount).toBe(1)
    expect(filters.uniqueSpecies).toEqual([names[tribe]])
    expect(filters.filteredGeoJSON.features[0].properties.tribe).toBe(tribe)
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining(tribe + '.json'), expect.anything())
  }
  expect(fetch).toHaveBeenCalledTimes(2)
  filters.filters.source = []
  await filters.loadSourcesForFilters()
  expect(dataset.recordCount).toBe(0)
})

it('preserves the Doré file and 332 models across Ithomiini, Heliconiini and Haeterini', async () => {
  const sdm = useSDMStore()
  sdm.metadata = metadata
  expect(sdm.nSpecies).toBe(332)
  expect(sdm.hasSDMForSpecies('Mechanitis polymnia')).toBe(true)
  expect(sdm.hasSDMForSpecies(names.Heliconiini)).toBe(true)
  expect(sdm.hasSDMForSpecies(names.Haeterini)).toBe(true)
  expect(sdm.hasSDMForSpecies('Dione vanillae')).toBe(true)
  expect(sdm.hasSDMForSpecies('Dione lucina')).toBe(false)
  filters.filters.source = [dore]
  filters.filters.tribe = ['Ithomiini']
  await filters.loadSourcesForFilters()
  expect(filters.uniqueSpecies).toEqual(['Mechanitis polymnia'])
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('ignores a stale response after deselection', async () => {
  let finish
  fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  filters.filters.source = ['iNaturalist']
  filters.filters.tribe = ['Haeterini']
  const first = filters.loadSourcesForFilters()
  filters.filters.tribe = ['Heliconiini']
  await filters.loadSourcesForFilters()
  finish({ ok: true, json: async () => [{}] })
  await first
  expect(filters.uniqueSpecies).toEqual([names.Heliconiini])
})

it('includes unassigned collection records in Other Meier Group taxa without relabelling them', () => {
  dataset.allFeatures = [
    { source: 'Sanger Institute', scientific_name: 'Unknown species', tribe: null },
    { source: 'Sanger Institute', scientific_name: 'Pieris brassicae', tribe: 'Pierini' },
    { source: 'Sanger Institute', scientific_name: 'Cithaerias aurora', tribe: 'Haeterini' },
  ]
  filters.filters.tribe = ['Other Meier Group taxa']
  expect(filters.filteredGeoJSON.features.map(row => row.properties.tribe)).toEqual([null, 'Pierini'])
  expect(filters.uniqueSpecies).toContain('Pieris brassicae')
  expect(filters.uniqueSpecies).not.toContain('Cithaerias aurora')
})

it('blocks exports for a missing part, retries just that part and discards obsolete failures', async () => {
  const source = 'iNaturalist'
  const [heli, haet] = dataset.manifest.chunks
  dataset.manifest.chunks = [...Array.from({ length: 6 }, (_, i) => ({
    ...heli, id: 'part' + i, path: 'Heliconiini' + i + '.json',
  })), haet]
  dataset.loading = false
  const fail = { ok: false, status: 404 }
  fetch.mockResolvedValueOnce(fail)
  await dataset.loadSelection([source], ['Heliconiini'])
  expect(dataset.failedChunks.get('part0')).toBe(source)
  expect(dataset.exportBlockReason).toMatch(/iNaturalist.*Retry/)
  expect(dataset.sourceProgress).toEqual({})
  expect(dataset.recordCount).toBe(0)
  expect(dataset.loadedSources.has(source)).toBe(false)
  await dataset.loadSelection([source], ['Heliconiini'])
  expect(fetch).toHaveBeenCalledTimes(7)
  expect(dataset.recordCount).toBe(6)
  expect(dataset.exportBlockReason).toBe('')

  await dataset.loadSelection([], [])
  fetch.mockResolvedValueOnce(fail)
  await dataset.loadSelection([source], ['Heliconiini'])
  expect(dataset.exportBlockReason).toMatch(/Retry/)
  let finish
  fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const retry = dataset.loadSelection([source], ['Heliconiini'])
  expect(dataset.exportBlockReason).toMatch(/Wait/)
  await dataset.loadSelection([source], ['Haeterini'])
  expect(dataset.exportBlockReason).toBe('')
  finish(fail)
  await retry
  expect(dataset.failedChunks.size).toBe(0)
  expect(dataset.exportBlockReason).toBe('')
  expect(dataset.allFeatures.map(x => x.tribe)).toEqual(['Haeterini'])
})

it('keeps indicators active until the rows are published together', async () => {
  let finish
  fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = dataset.loadSelection(['iNaturalist', dore], [])
  await vi.waitFor(() => expect(dataset.sourceProgress[dore]).toBe(1))
  expect(dataset.loadedSources.has(dore)).toBe(false)
  expect(dataset.sourceLoading.has(dore)).toBe(true)
  expect(dataset.recordCount).toBe(0)
  finish({ ok: true, json: async () => [{ tribe: 'Heliconiini' }] })
  await pending
  expect(dataset.loadedSources.has(dore)).toBe(true)
  expect(dataset.sourceLoading.size).toBe(0)
  expect(dataset.recordCount).toBe(3)
})

it('counts the active source and tribe scope, widens OR and hides inactive search rows', () => {
  const source = 'Sanger Institute'
  dataset.manifest.sources[source] = { default: true, records: 8736, by_tribe: { Haeterini: 181 } }
  dataset.manifest.sources.iNaturalist.records = 135342
  dataset.manifest.chunks[1].count = 6500
  dataset.allFeatures = [{ source, tribe: 'Haeterini', scientific_name: names.Haeterini, country: 'Peru' }]
  filters.filters.source = [source, 'iNaturalist']
  filters.filters.tribe = ['Haeterini']
  filters.filters.species = [names.Haeterini]
  expect(filters.scopeCount).toBe(6681)
  filters.filters.source = ['iNaturalist']
  expect(filters.scopeCount).toBe(6500)
  filters.filters.taxonomyCombinators.species = 'OR'
  expect(filters.scopeCount).toBe(135342)
  filters.filters.source = []
  expect(filters.scopeCount).toBe(0)
  expect(filters.uniqueSpecies).toEqual([])
  expect(filters.uniqueCountries).toEqual([])
  expect(filters.uniqueTribes).toEqual([])
  expect(filters.sourceRows).toEqual([])
})

it('narrows indexed species and genus links and widens an unknown union safely', async () => {
  dataset.manifest.taxa = Object.fromEntries(Object.entries(names).map(([tribe, name]) =>
    [tribe, { species: [name], genus: [name.split(' ')[0]] }]))
  window.history.replaceState({}, '', '/?source=inat&species=Heliconius+melpomene')
  filters.restoreFiltersFromURL()
  window.history.replaceState({}, '', '/')
  await filters.loadSourcesForFilters()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(filters.uniqueSpecies).toEqual([names.Heliconiini])
  filters.filters.species = []
  filters.filters.genus = ['Cithaerias']
  await filters.loadSourcesForFilters()
  expect(dataset.allFeatures.map(x => x.tribe)).toEqual(['Haeterini'])
  filters.filters.genus.push('Unknown')
  await filters.loadSourcesForFilters()
  expect(dataset.recordCount).toBe(2)
})

it('reports only pending GBIF transfers and clears the hint on deselection', async () => {
  Object.assign(dataset.manifest.chunks[0], { count: 103071, gzip_bytes: 8000000 })
  let finish
  fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = dataset.loadSelection(['iNaturalist'], [])
  expect(dataset.loadHint).toBe('Loading 103k GBIF records (~8 MB)')
  await dataset.loadSelection([], [])
  expect(dataset.loadHint).toBe('')
  finish({ ok: false, status: 404 })
  await pending
  expect(dataset.chunkError).toBe('')
})

it('clears both model slots and disables the overlay on full reset', async () => {
  const { useDataStore } = await import('../data')
  const store = useDataStore()
  const sdm = useSDMStore()
  sdm.selectedSpecies = ['Mechanitis polymnia', 'Ithomia salapia']
  sdm.enabled = true
  store.resetAllFilters()
  store.filters.tribe = ['Haeterini']
  expect(sdm.enabled).toBe(false)
  expect(sdm.selectedSpecies).toEqual([])
})
