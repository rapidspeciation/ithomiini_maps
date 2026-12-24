import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { selectedStatuses, replaceStatuses, statusFilters } from '../../utils/statusFilters'
import { displaySourceLabel, displayTribeLabel } from '../../utils/constants'
import { useFilterStore, parseSourceParam, SOURCE_URL_KEYS } from '../filterStore'

const ALL = ['Sanger Institute', 'Dore et al. (2022)', 'iNaturalist', 'GBIF (Museums & other)']

describe('source URL parameter', () => {
  beforeAll(() => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 })))
  afterAll(() => vi.unstubAllGlobals())
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    window.history.replaceState({}, '', '/')
  })

  it('maps current short keys and deduplicates legacy GBIF short keys onto the merged layer', () => {
    expect(Object.values(SOURCE_URL_KEYS)).toEqual(ALL)
    expect(parseSourceParam('sanger,dore,inaturalist,gbif_museums')).toEqual(ALL)
    expect(parseSourceParam('sanger,gbif_unam,gbif_other,dore,inaturalist')).toEqual([
      'Sanger Institute',
      'GBIF (Museums & other)',
      'Dore et al. (2022)',
      'iNaturalist',
    ])
    expect(parseSourceParam('gbif_unam')).toEqual(['GBIF (Museums & other)'])
    expect(parseSourceParam('gbif_other')).toEqual(['GBIF (Museums & other)'])
    expect(parseSourceParam('unam')).toEqual(['GBIF (Museums & other)'])
    expect(parseSourceParam('gbif')).toEqual(['GBIF (Museums & other)'])
    expect(parseSourceParam('sanger')).toEqual(['Sanger Institute'])
  })

  it('normalizes legacy full labels (single and mixed-source) before deduplicating', () => {
    expect(parseSourceParam('GBIF (UNAM)')).toEqual(['GBIF (Museums & other)'])
    expect(parseSourceParam('GBIF (Other Institutions)')).toEqual(['GBIF (Museums & other)'])
    expect(parseSourceParam('GBIF (UNAM),GBIF (Other Institutions)')).toEqual(['GBIF (Museums & other)'])
    expect(parseSourceParam('GBIF (UNAM),iNaturalist')).toEqual(['GBIF (Museums & other)', 'iNaturalist'])
    expect(parseSourceParam('Sanger Institute,GBIF (UNAM)')).toEqual(['Sanger Institute', 'GBIF (Museums & other)'])
    expect(parseSourceParam('sanger,Sanger Institute,Meier Group,iNaturalist,INATURALIST')).toEqual([
      'Sanger Institute',
      'iNaturalist',
    ])
  })

  it('restores encoded legacy single and mixed-source URLs via restoreFiltersFromURL()', () => {
    for (const [query, expected] of [
      ['?source=GBIF%20%28UNAM%29', ['GBIF (Museums & other)']],
      ['?source=GBIF%20%28Other%20Institutions%29', ['GBIF (Museums & other)']],
      ['?source=GBIF%20%28UNAM%29,iNaturalist', ['GBIF (Museums & other)', 'iNaturalist']],
      ['?source=gbif_unam', ['GBIF (Museums & other)']],
      ['?source=sanger', ['Sanger Institute']],
    ]) {
      setActivePinia(createPinia())
      window.history.replaceState({}, '', `/${query}`)
      const store = useFilterStore()
      store.restoreFiltersFromURL()
      expect(store.filters.source).toEqual(expected)
    }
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

describe('shared atlas scope & display labels', () => {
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

  it('accepts Other Meier Group taxa and Heliconiini s.l. URL aliases and normalizes Ticidam', () => {
    window.history.replaceState({}, '', '/?tribe=Other+Meier+Group+taxa&mim=Ticidam,Lerida')
    const store = useFilterStore()
    store.restoreFiltersFromURL()
    window.history.replaceState({}, '', '/')
    expect(store.filters.tribe).toEqual(['Other Sanger taxa'])
    expect(store.filters.mimicry).toEqual(['Ticida-M', 'Lerida'])

    expect(displayTribeLabel('Heliconiini')).toBe('Heliconiini (s.l., incl. Argynnini)')
    expect(displayTribeLabel('Other Sanger taxa')).toBe('Other Meier Group taxa')
    expect(displayTribeLabel('Ithomiini')).toBe('Ithomiini')
    expect(displaySourceLabel('Sanger Institute')).toBe('Meier Group')
    expect(displaySourceLabel('Dore et al. (2022)')).toBe('Doré et al. (2022)')
    expect(displaySourceLabel('iNaturalist')).toBe('iNaturalist')
    expect(displaySourceLabel('GBIF (Museums & other)')).toBe('GBIF (Museums & other)')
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
