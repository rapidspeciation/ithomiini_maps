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

it('preserves the Doré file and 226 independent Ithomiini models', async () => {
  const sdm = useSDMStore()
  sdm.metadata = metadata
  expect(sdm.nSpecies).toBe(226)
  expect(sdm.hasSDMForSpecies(names.Heliconiini)).toBe(false)
  expect(sdm.hasSDMForSpecies('Mechanitis polymnia')).toBe(true)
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

it('includes unassigned collection records in Other Sanger taxa without relabelling them', () => {
  dataset.allFeatures = [
    { source: 'Sanger Institute', scientific_name: 'Unknown species', tribe: null },
    { source: 'Sanger Institute', scientific_name: 'Pieris brassicae', tribe: 'Pierini' },
    { source: 'Sanger Institute', scientific_name: 'Cithaerias aurora', tribe: 'Haeterini' },
  ]
  filters.filters.tribe = ['Other Sanger taxa']
  expect(filters.filteredGeoJSON.features.map(row => row.properties.tribe)).toEqual([null, 'Pierini'])
  expect(filters.uniqueSpecies).toContain('Pieris brassicae')
  expect(filters.uniqueSpecies).not.toContain('Cithaerias aurora')
})
