import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { selectedStatuses, replaceStatuses, statusFilters } from '../../utils/statusFilters'
import { useFilterStore, parseSourceParam, SOURCE_URL_KEYS } from '../filterStore'

const ALL = ['Sanger Institute', 'GBIF (UNAM)', 'GBIF (Other Institutions)', 'Dore et al. (2022)', 'iNaturalist']

describe('source URL parameter', () => {
  beforeAll(() => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 })))
  afterAll(() => vi.unstubAllGlobals())
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    window.history.replaceState({}, '', '/')
  })

  it('maps short keys to the source names', () => {
    expect(parseSourceParam('sanger,gbif_unam,gbif_other,dore,inaturalist')).toEqual(ALL)
    expect(Object.values(SOURCE_URL_KEYS)).toEqual(ALL)
  })

  it('keeps full names, mixes them with keys and drops repeats', () => {
    expect(parseSourceParam('Sanger Institute,GBIF (UNAM)')).toEqual(['Sanger Institute', 'GBIF (UNAM)'])
    expect(parseSourceParam('sanger,Sanger Institute,iNaturalist,INATURALIST')).toEqual(['Sanger Institute', 'iNaturalist'])
  })

  it('all is every source the data has', () => {
    expect(parseSourceParam('all', ['Sanger Institute', 'iNaturalist'])).toEqual(['Sanger Institute', 'iNaturalist'])
  })

  it('a link with + for spaces and short source keys restores the filters', () => {
    window.history.replaceState({}, '', '/?sp=Tithorea+harmonia,Oleria+onega&source=sanger,inaturalist&map_view=-77.69112,-0.95153,9.00')
    const store = useFilterStore()
    store.restoreFiltersFromURL()
    expect(store.filters.species).toEqual(['Tithorea harmonia', 'Oleria onega'])
    expect(store.filters.source).toEqual(['Sanger Institute', 'iNaturalist'])
  })

  it('restores mixed status links into independent sequencing and record type selections', () => {
    const stages = ['Sequenced', 'Manifest only', 'Tissue only', 'Unverified']
    const types = ['Published', 'Museum Specimen', 'Observation', 'GBIF Record']
    expect(statusFilters.map(filter => filter.options)).toEqual([stages, types])
    const params = new URLSearchParams({ source: 'dore', mim: 'Sex-dependent', status: [...stages, ...types].join(',') })
    window.history.replaceState({}, '', '/?' + params)
    const store = useFilterStore()
    store.restoreFiltersFromURL()
    const filters = store.filters
    expect(selectedStatuses(filters.status, 'sequencing')).toEqual(stages)
    expect(selectedStatuses(filters.status, 'recordType')).toEqual(types)
    filters.status = replaceStatuses(filters.status, 'sequencing', ['Sequenced'])
    expect(selectedStatuses(filters.status, 'recordType')).toEqual(types)
    filters.status = replaceStatuses(filters.status, 'recordType', [])
    expect(filters.status).toEqual(['Sequenced'])
    expect(filters.source).toEqual(['Dore et al. (2022)'])
    expect(filters.mimicry).toEqual(['Sex-dependent'])
  })

  it('keeps retired link values visible and removable without offering them as new stages', () => {
    const retired = ['Tissue at Sanger', 'Tissue Available', 'Preserved Specimen']
    const mixed = [...retired, 'Living Specimen', 'Published']
    expect(selectedStatuses(mixed, 'sequencing')).toEqual(retired)
    expect(replaceStatuses(mixed, 'sequencing', [])).toEqual(['Living Specimen', 'Published'])
    expect(replaceStatuses(mixed, 'recordType', [])).toEqual(retired)
    expect(statusFilters.flatMap(filter => filter.options)).not.toContain('Tissue Available')
    expect(selectedStatuses(['Unknown legacy value'], 'recordType')).toEqual(['Unknown legacy value'])
  })

  it('source=all selects every source in the manifest', () => {
    window.history.replaceState({}, '', '/?source=all')
    const store = useFilterStore()
    store.restoreFiltersFromURL()
    expect(store.filters.source).toEqual(ALL)
  })
})

describe('shared atlas scope', () => {
  beforeEach(() => setActivePinia(createPinia()))
  const detailed = 'Satyrini, Subtribe Euptychiina'
  it.each([[[]], [[detailed]], [['Haeterini', 'Heliconiini']], [['Other Sanger taxa']], [[detailed, 'Ithomiini']]])(
    'round trips an empty source selection and tribe list %j', tribe => {
      const store = useFilterStore()
      store.filters.source = []
      store.filters.tribe = tribe
      const params = new URLSearchParams()
      store.appendFilterURLParams(params)
      expect(params.get('source')).toBe('none')
      window.history.replaceState({}, '', '/?' + params)
      setActivePinia(createPinia())
      const restored = useFilterStore()
      restored.restoreFiltersFromURL()
      window.history.replaceState({}, '', '/')
      expect(restored.filters.source).toEqual([])
      expect(restored.filters.tribe).toEqual(tribe)
    })

  it('accepts Other Meier Group taxa URL alias and normalizes legacy Ticidam mimicry URLs to Ticida-M', () => {
    window.history.replaceState({}, '', '/?tribe=Other+Meier+Group+taxa&mim=Ticidam,Lerida')
    const store = useFilterStore()
    store.restoreFiltersFromURL()
    window.history.replaceState({}, '', '/')
    expect(store.filters.tribe).toEqual(['Other Sanger taxa'])
    expect(store.filters.mimicry).toEqual(['Ticida-M', 'Lerida'])
  })

  it('keeps ?status=Unverified backwards-compatible and normalizes display-label alias', () => {
    window.history.replaceState({}, '', '/?status=Unverified')
    let store = useFilterStore()
    store.restoreFiltersFromURL()
    expect(store.filters.status).toEqual(['Unverified'])

    setActivePinia(createPinia())
    window.history.replaceState({}, '', '/?status=No+tube+tissue+logged,Tissue+only')
    store = useFilterStore()
    store.restoreFiltersFromURL()
    window.history.replaceState({}, '', '/')
    expect(store.filters.status).toEqual(['Unverified', 'Tissue only'])
  })
})
