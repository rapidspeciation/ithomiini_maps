import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { useDatasetStore } from '../datasetStore'
import { useFilterStore } from '../filterStore'

const makeFeature = (overrides = {}) => ({
  id: 'CAM001',
  scientific_name: 'Mechanitis menophilus',
  subspecies: 'nevadensis',
  family: 'Nymphalidae',
  tribe: 'Ithomiini',
  genus: 'Mechanitis',
  mimicry_ring: 'Tiger',
  sequencing_status: 'Sequenced',
  source: 'Sanger Institute',
  country: 'Ecuador',
  sex: 'male',
  lat: -1,
  lng: -78,
  date: '2023-05-15',
  observation_date: '2023-05-15',
  ...overrides,
})

describe('useFilterStore', () => {
  // These tests exercise local filter state only. An incidental data request
  // should never reach a dev server that is not running during Vitest.
  beforeAll(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
  })

  afterAll(() => vi.unstubAllGlobals())

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('keeps sex-dependent observations separate from either possible ring', () => {
    const dataset = useDatasetStore()
    const store = useFilterStore()
    dataset.allFeatures = [
      makeFeature({ id: '1', sex: null, mimicry_ring: 'Sex-dependent', mimicry_ring_male: 'Tiger', mimicry_ring_female: 'Doto' }),
      makeFeature({ id: '2' }),
    ]
    expect(store.availableMimicryRings).toContain('Sex-dependent')
    store.filters.mimicry = ['Tiger', 'Doto']
    expect(store.filteredGeoJSON.features.map(f => f.properties.id)).toEqual(['2'])
    store.filters.mimicry = ['Sex-dependent']
    expect(store.filteredGeoJSON.features.map(f => f.properties.id)).toEqual(['1'])
  })

  it.each([
    ['Phyllis', ['erato']],
    ['Vanillae', ['vanillae']],
    ['Hermias', ['mechanitis', 'eueides']],
    ['Ticida-M', ['pteronymia']],
    ['Hermias,Phyllis', ['mechanitis', 'eueides', 'erato']],
  ])('restores, filters and writes back ?mim=%s', (mim, ids) => {
    useDatasetStore().allFeatures = [
      makeFeature({ id: 'mechanitis', mimicry_ring: 'Hermias' }),
      makeFeature({ id: 'eueides', tribe: 'Heliconiini', mimicry_ring: 'Hermias' }),
      makeFeature({ id: 'erato', tribe: 'Heliconiini', mimicry_ring: 'Phyllis' }),
      makeFeature({ id: 'vanillae', tribe: 'Heliconiini', mimicry_ring: 'Vanillae' }),
      makeFeature({ id: 'pteronymia', mimicry_ring: 'Ticida-M' }),
      makeFeature({ id: 'nattereri', tribe: 'Heliconiini', mimicry_ring: 'Sex-dependent', mimicry_ring_male: 'Eurimedia' }),
    ]
    const store = useFilterStore()
    window.history.replaceState({}, '', `/?mim=${mim}`)
    store.restoreFiltersFromURL()
    window.history.replaceState({}, '', '/')
    expect(store.filteredGeoJSON.features.map(f => f.properties.id)).toEqual(ids)
    const params = new URLSearchParams()
    store.appendFilterURLParams(params)
    expect(params.get('mim')).toBe(mim)
  })

  it('groups subspecies options under the selected species', () => {
    const dataset = useDatasetStore()
    const store = useFilterStore()
    dataset.allFeatures = [
      makeFeature({ scientific_name: 'Ithomia salapia', subspecies: 'travella' }),
      makeFeature({ scientific_name: 'Ithomia salapia', subspecies: 'derasa' }),
      makeFeature({ scientific_name: 'Mechanitis polymnia', subspecies: 'proceriformis' }),
      makeFeature({ scientific_name: 'Unselected species', subspecies: 'unrelated' }),
    ]
    store.filters.species = ['Mechanitis polymnia', 'Ithomia salapia']
    expect(store.subspeciesOptionGroups).toEqual([
      { label: 'Ithomia salapia', options: ['derasa', 'travella'] },
      { label: 'Mechanitis polymnia', options: ['proceriformis'] },
    ])
  })

  it('starts with the expected default filter state', () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()

    expect(datasetStore.loadedSources.size).toBe(0)
    expect(filterStore.filters).toMatchObject({
      family: [],
      tribe: [],
      genus: [],
      species: [],
      subspecies: [],
      mimicry: [],
      status: [],
      source: ['Sanger Institute'],
      sex: 'all',
      country: [],
      collectionLocation: [],
      camidSearch: '',
      dateStart: null,
      dateEnd: null,
      goatCoverage: 'all',
      goatDataSource: [],
      goatChromosomeMin: null,
      goatChromosomeMax: null,
    })
  })

  it('resetAllFilters resets everything', () => {
    const filterStore = useFilterStore()

    filterStore.filters.family = ['Nymphalidae']
    filterStore.filters.tribe = ['Ithomiini']
    filterStore.filters.genus = ['Mechanitis']
    filterStore.filters.species = ['Mechanitis menophilus']
    filterStore.filters.subspecies = ['nevadensis']
    filterStore.filters.mimicry = ['Tiger']
    filterStore.filters.status = ['Sequenced']
    filterStore.filters.source = ['GBIF (Museums & other)']
    filterStore.filters.sex = 'female'
    filterStore.filters.country = ['Ecuador']
    filterStore.filters.collectionLocation = ['Suchipakari']
    filterStore.filters.camidSearch = 'CAM001'
    filterStore.filters.dateStart = '2023-01-01'
    filterStore.filters.dateEnd = '2023-12-31'
    filterStore.filters.goatCoverage = 'in_goat'
    filterStore.filters.goatDataSource = ['direct']
    filterStore.filters.goatChromosomeMin = 10
    filterStore.filters.goatChromosomeMax = 20
    filterStore.boundingBox = { sw: { lng: -80, lat: -10 }, ne: { lng: -70, lat: 0 } }

    filterStore.resetAllFilters()

    expect(filterStore.filters).toMatchObject({
      family: [],
      tribe: [],
      genus: [],
      species: [],
      subspecies: [],
      mimicry: [],
      status: [],
      source: ['Sanger Institute'],
      sex: 'all',
      country: [],
      collectionLocation: [],
      camidSearch: '',
      dateStart: null,
      dateEnd: null,
      goatCoverage: 'all',
      goatDataSource: [],
      goatChromosomeMin: null,
      goatChromosomeMax: null,
    })
    expect(filterStore.boundingBox).toBeNull()
  })

  it('computes unique species and subspecies from mock data', () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()

    datasetStore.allFeatures = [
      makeFeature({ id: 'CAM001', scientific_name: 'Mechanitis menophilus', subspecies: 'nevadensis' }),
      makeFeature({ id: 'CAM002', scientific_name: 'Mechanitis menophilus', subspecies: 'Unknown' }),
      makeFeature({ id: 'CAM003', scientific_name: 'Mechanitis polymnia', subspecies: 'casabranca' }),
      makeFeature({ id: 'CAM004', scientific_name: 'Mechanitis polymnia', subspecies: 'NA' }),
    ]

    expect(filterStore.uniqueSpecies).toEqual([
      'Mechanitis menophilus',
      'Mechanitis polymnia',
    ])
    expect(filterStore.uniqueSubspecies).toEqual([
      'casabranca',
      'nevadensis',
    ])
  })

  it('offers exact collection locations from selected sources and retains selected names', () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()
    datasetStore.allFeatures = [
      makeFeature({ id: 'S1', collection_location: 'Mindo, Ecuador' }),
      makeFeature({ id: 'S2', collection_location: 'Suchipakari' }),
      makeFeature({ id: 'S3', collection_location: '  ' }),
      makeFeature({ id: 'S4', collection_location: 'Unknown' }),
      makeFeature({ id: 'G1', source: 'GBIF (Museums & other)', collection_location: 'Yasuní' }),
    ]

    expect(filterStore.uniqueCollectionLocations).toEqual(['Mindo, Ecuador', 'Suchipakari'])

    filterStore.filters.collectionLocation = ['Mindo, Ecuador']
    filterStore.filters.source = ['GBIF (Museums & other)']
    expect(filterStore.uniqueCollectionLocations).toEqual(['Mindo, Ecuador', 'Yasuní'])

    filterStore.filters.source = ['Sanger Institute', 'GBIF (Museums & other)']
    expect(filterStore.uniqueCollectionLocations).toEqual(['Mindo, Ecuador', 'Suchipakari', 'Yasuní'])
  })

  it('ORs collection locations and intersects them with source and taxonomy', () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()
    datasetStore.allFeatures = [
      makeFeature({ id: 'S1', scientific_name: 'Mechanitis polymnia', collection_location: 'Suchipakari' }),
      makeFeature({ id: 'S2', scientific_name: 'Mechanitis polymnia', collection_location: 'Ikiam' }),
      makeFeature({ id: 'S3', scientific_name: 'Mechanitis polymnia', collection_location: 'Mindo' }),
      makeFeature({ id: 'S4', scientific_name: 'Ithomia salapia', collection_location: 'Suchipakari' }),
      makeFeature({ id: 'G1', scientific_name: 'Mechanitis polymnia', source: 'GBIF (Museums & other)', collection_location: 'Suchipakari' }),
    ]
    filterStore.filters.species = ['Mechanitis polymnia']
    filterStore.filters.collectionLocation = ['Suchipakari', 'Ikiam']

    expect(filterStore.filteredGeoJSON.features.map(feature => feature.properties.id)).toEqual(['S1', 'S2'])
  })

  it('round-trips comma-containing collection locations in shared links and resets them', () => {
    const filterStore = useFilterStore()
    filterStore.filters.collectionLocation = ['Mindo, Ecuador', 'Suchipakari']
    const params = new URLSearchParams()
    filterStore.appendFilterURLParams(params)
    expect(JSON.parse(params.get('locality'))).toEqual(['Mindo, Ecuador', 'Suchipakari'])
    window.history.replaceState({}, '', `/?${params}`)

    setActivePinia(createPinia())
    const restored = useFilterStore()
    restored.restoreFiltersFromURL()
    expect(restored.filters.collectionLocation).toEqual(['Mindo, Ecuador', 'Suchipakari'])
    restored.resetAllFilters()
    expect(restored.filters.collectionLocation).toEqual([])
    window.history.replaceState({}, '', '/')
  })

  it('orders accepted species matches before synonym species matches', () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()

    datasetStore.allFeatures = [
      makeFeature({ scientific_name: 'Mechanitis polymnia', genus: 'Mechanitis' }),
      makeFeature({ scientific_name: 'Mechanitis lysimnia', genus: 'Mechanitis' }),
    ]
    datasetStore.taxonomySynonyms = [
      { synonym: 'Methona polymnia', accepted: 'Mechanitis lysimnia' },
      { synonym: 'Papilio polymnia', accepted: 'Mechanitis polymnia' },
    ]

    const matches = filterStore.filterSpeciesOptions(filterStore.speciesFilterOptions, 'polymn')

    expect(matches).toEqual([
      expect.objectContaining({ label: 'Mechanitis polymnia', value: 'Mechanitis polymnia' }),
      expect.objectContaining({
        label: 'Mechanitis lysimnia',
        value: 'Mechanitis lysimnia',
        synonymMeta: 'synonym: Methona polymnia',
      }),
    ])
  })

  it('does not show synonyms for an accepted species text match', () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()

    datasetStore.allFeatures = [
      makeFeature({ scientific_name: 'Mechanitis polymnia', genus: 'Mechanitis' }),
    ]
    datasetStore.taxonomySynonyms = [
      { synonym: 'Mechanitis angustifascia', accepted: 'Mechanitis polymnia' },
      { synonym: 'Mechanitis apicenotata', accepted: 'Mechanitis polymnia' },
    ]

    const matches = filterStore.filterSpeciesOptions(filterStore.speciesFilterOptions, 'poly')

    expect(matches).toEqual([
      expect.objectContaining({ label: 'Mechanitis polymnia', value: 'Mechanitis polymnia' }),
    ])
  })

  it('keeps verified yield separate from manifest, tissue and unverified records', () => {
    const dataset = useDatasetStore()
    const store = useFilterStore()
    const statuses = ['Manifest only', 'Sequenced', 'Tissue only', 'Unverified']
    dataset.allFeatures = statuses.map((sequencing_status, i) => makeFeature({ id: 'CAM' + i, sequencing_status }))
    expect(store.uniqueStatuses).toEqual(statuses)
    for (const status of statuses) {
      store.filters.status = [status]
      expect(store.filteredGeoJSON.features.map(f => f.properties.sequencing_status)).toEqual([status])
    }
  })

  it('filters GeoJSON with the active filter state', () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()

    datasetStore.allFeatures = [
      makeFeature({
        id: 'CAM001',
        scientific_name: 'Mechanitis menophilus',
        subspecies: 'nevadensis',
        mimicry_ring: 'Tiger',
        sequencing_status: 'Sequenced',
        sex: 'male',
        lat: -1.2,
        lng: -78.5,
      }),
      makeFeature({
        id: 'CAM002',
        scientific_name: 'Mechanitis menophilus',
        subspecies: 'nevadensis',
        mimicry_ring: 'Tiger',
        sequencing_status: 'Sequenced',
        sex: 'female',
        lat: -1.25,
        lng: -78.45,
      }),
    ]

    filterStore.filters.family = ['Nymphalidae']
    filterStore.filters.tribe = ['Ithomiini']
    filterStore.filters.genus = ['Mechanitis']
    filterStore.filters.species = ['Mechanitis menophilus']
    filterStore.filters.subspecies = ['nevadensis']
    filterStore.filters.mimicry = ['Tiger']
    filterStore.filters.status = ['Sequenced']
    filterStore.filters.country = ['Ecuador']
    filterStore.filters.sex = 'male'
    filterStore.filters.camidSearch = 'cam001'

    const geojson = filterStore.filteredGeoJSON

    expect(geojson).toMatchObject({ type: 'FeatureCollection' })
    expect(geojson.features).toHaveLength(1)
    expect(geojson.features[0].properties.id).toBe('CAM001')
    expect(geojson.features[0].geometry.coordinates).toEqual([-78.5, -1.2])
  })

  it('the date range drops records before the start, after the end and without a date, in every date format', () => {
    // Dates well inside or outside the range, so the result does not depend on the time zone.
    // Records on the first or last day: dateRange.test.js; GBIF range dates: gbifRangeDates.test.js.
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()
    datasetStore.allFeatures = [
      makeFeature({ id: 'BEFORE', observation_date: '05-Jan-22' }),
      makeFeature({ id: 'INSIDE-SANGER', observation_date: '15-Jan-22' }),
      makeFeature({ id: 'INSIDE-GBIF', observation_date: '2022-01-14' }),
      makeFeature({ id: 'INSIDE-INAT', observation_date: '2022-01-16T09:30' }),
      makeFeature({ id: 'AFTER-GBIF', observation_date: '2022-01-25' }),
      makeFeature({ id: 'AFTER-INAT', observation_date: '2022-02-01T12:00:00' }),
      // A record with no date cannot be shown as inside the chosen dates.
      makeFeature({ id: 'UNDATED', observation_date: null, date: null }),
    ]
    filterStore.filters.dateStart = '2022-01-10'
    filterStore.filters.dateEnd = '2022-01-20'

    expect(filterStore.filteredGeoJSON.features.map(f => f.properties.id))
      .toEqual(['INSIDE-SANGER', 'INSIDE-GBIF', 'INSIDE-INAT'])
  })

  it('the sex filter keeps only records of the chosen sex; "all" also keeps records without a sex', () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()
    datasetStore.allFeatures = [
      makeFeature({ id: 'CAM001', sex: 'male' }),
      makeFeature({ id: 'CAM002', sex: 'female' }),
      makeFeature({ id: 'CAM003', sex: null }),
    ]
    const ids = () => filterStore.filteredGeoJSON.features.map(f => f.properties.id)

    filterStore.filters.sex = 'male'
    expect(ids()).toEqual(['CAM001'])
    filterStore.filters.sex = 'female'
    expect(ids()).toEqual(['CAM002'])
    filterStore.filters.sex = 'all'
    expect(ids()).toEqual(['CAM001', 'CAM002', 'CAM003'])
  })

  const mixedTargets = () => [
    makeFeature({ id: 'P1', scientific_name: 'Mechanitis polymnia', subspecies: 'casabranca' }),
    makeFeature({ id: 'P2', scientific_name: 'Mechanitis polymnia', subspecies: 'Unknown' }),
    makeFeature({ id: 'L1', scientific_name: 'Mechanitis lysimnia', subspecies: 'solaria' }),
    makeFeature({ id: 'I1', scientific_name: 'Ithomia salapia', subspecies: 'travella' }),
    makeFeature({ id: 'I2', scientific_name: 'Ithomia salapia', subspecies: 'derasa' }),
    makeFeature({ id: 'I3', scientific_name: 'Ithomia salapia', subspecies: 'other' }),
    makeFeature({ id: 'X1', scientific_name: 'Mechanitis menapis', subspecies: 'travella' }),
  ]
  const filteredIds = store => store.filteredGeoJSON.features.map(feature => feature.properties.id)

  it('narrows only the species that own the selected subspecies', () => {
    const dataset = useDatasetStore()
    const store = useFilterStore()
    dataset.allFeatures = mixedTargets()
    store.filters.species = ['Mechanitis polymnia', 'Mechanitis lysimnia', 'Ithomia salapia']
    store.filters.subspecies = ['travella', 'derasa']

    expect(filteredIds(store)).toEqual(['P1', 'P2', 'L1', 'I1', 'I2'])
    expect(store.taxonTargets.map(target => target.label)).toEqual([
      'Mechanitis polymnia', 'Mechanitis lysimnia', 'Ithomia salapia derasa', 'Ithomia salapia travella',
    ])
  })

  it('applies subspecies globally when no species is selected', () => {
    const dataset = useDatasetStore()
    const store = useFilterStore()
    dataset.allFeatures = mixedTargets()
    store.filters.subspecies = ['travella']
    expect(filteredIds(store)).toEqual(['I1', 'X1'])
    expect(store.taxonTargets).toEqual([])
  })

  it('keeps the OR combinator as a global species-or-subspecies match', () => {
    const dataset = useDatasetStore()
    const store = useFilterStore()
    dataset.allFeatures = mixedTargets()
    store.filters.species = ['Mechanitis lysimnia']
    store.filters.subspecies = ['travella']
    store.filters.taxonomyCombinators = { ...store.filters.taxonomyCombinators, subspecies: 'OR' }
    expect(filteredIds(store)).toEqual(['L1', 'I1', 'X1'])
  })

  it('round-trips scoped selections through ordinary sp and ssp link parameters', () => {
    const dataset = useDatasetStore()
    const store = useFilterStore()
    store.filters.species = ['Mechanitis polymnia', 'Ithomia salapia']
    store.filters.subspecies = ['travella']
    const params = new URLSearchParams()
    store.appendFilterURLParams(params)
    expect(params.get('sp')).toBe('Mechanitis polymnia,Ithomia salapia')
    expect(params.get('ssp')).toBe('travella')
    window.history.replaceState({}, '', `/?${params}`)

    setActivePinia(createPinia())
    useDatasetStore().allFeatures = mixedTargets()
    const restored = useFilterStore()
    restored.restoreFiltersFromURL()
    expect(filteredIds(restored)).toEqual(['P1', 'P2', 'I1'])
    window.history.replaceState({}, '', '/')
    expect(dataset).toBeTruthy()
  })

  it('filters Doré provisional names and lineages without treating them as species counts', () => {
    const store = useFilterStore()
    useDatasetStore().allFeatures = [
      makeFeature({ id: '1', genus: 'Genus2', scientific_name: 'Genus2 annette', subspecies: 'championi' }),
      makeFeature({ id: '2', genus: 'Ithomia', scientific_name: 'Ithomia terraEAST', curation_status: 'higher_rank_only' }),
    ]
    expect(store.uniqueGenera).toContain('Genus2')
    expect(store.uniqueSpecies).toEqual(['Genus2 annette', 'Ithomia terraEAST'])
    store.filters.genus = ['Genus2']
    expect(store.subspeciesOptionGroups).toEqual([{ label: 'Genus2 annette', options: ['championi'] }])
    expect(store.filteredGeoJSON.features.map(f => f.properties.id)).toEqual(['1'])
  })

  it('keeps recorded names searchable without listing them as their own subspecies', () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()

    datasetStore.allFeatures = [
      makeFeature({
        id: 'SP1', scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe',
        subspecies: 'eupompe', taxon_rank: 'SPECIES',
      }),
      makeFeature({
        id: 'SP_LEGACY', scientific_name: 'Dircenna dero', genus: 'Dircenna', species: 'dero',
        subspecies: 'dero', taxon_rank: null,
      }),
      makeFeature({
        id: 'GEN1', scientific_name: 'Epityches sp.', genus: 'Epityches', species: 'sp.',
        subspecies: 'Epityches sp.', taxon_rank: 'GENUS',
      }),
      makeFeature({
        id: 'FAM1', scientific_name: 'Nymphalidae', genus: 'Unknown', species: '(family)',
        subspecies: 'Nymphalidae', taxon_rank: 'FAMILY', family: 'Nymphalidae', tribe: null,
      }),
      makeFeature({
        id: 'ORD1', scientific_name: 'Lepidoptera', genus: 'Unknown', species: 'sp.',
        subspecies: 'Lepidoptera', taxon_rank: 'ORDER', family: null, tribe: null,
      }),
      makeFeature({
        id: 'LEG_HR', scientific_name: "Epityches d'Almeida, 1938", genus: 'Epityches', species: "d'Almeida,",
        subspecies: "Epityches d'Almeida, 1938", curation_status: 'higher_rank_only',
      }),
      makeFeature({
        id: 'PH1', scientific_name: 'Riodinidae', genus: 'NOT_FOUND', species: 'sp.',
        subspecies: 'Riodinidae', family: 'Riodinidae', tribe: null,
      }),
      makeFeature({
        id: 'UNK1', scientific_name: 'Unknown species', genus: 'Unknown', species: 'species',
        subspecies: 'Unknown species', family: null, tribe: null,
      }),
    ]

    expect(filterStore.uniqueSpecies).toEqual(datasetStore.allFeatures.map(row => row.scientific_name).sort())
    expect(filterStore.uniqueSubspecies).toEqual(['dero', 'eupompe'])
    expect(filterStore.subspeciesOptionGroups).toEqual([
      { label: 'Dircenna dero', options: ['dero'] },
      { label: 'Epityches eupompe', options: ['eupompe'] },
    ])
    expect(filterStore.uniqueGenera).toEqual(['Dircenna', 'Epityches'])
    // Null family/tribe never leak into filter options
    expect(filterStore.uniqueFamilies).toEqual(['Nymphalidae', 'Riodinidae'])
    expect(filterStore.uniqueTribes).toEqual(['Ithomiini'])

    // All 8 observations remain displayed when no taxonomic filter is active
    expect(filterStore.filteredGeoJSON.features).toHaveLength(8)

    // Filtering by family or tribe handles null family/tribe rows cleanly without throwing
    filterStore.filters.family = ['Nymphalidae']
    expect(filterStore.filteredGeoJSON.features.map(f => f.properties.id)).toEqual([
      'SP1', 'SP_LEGACY', 'GEN1', 'FAM1', 'LEG_HR',
    ])
    filterStore.filters.tribe = ['Ithomiini']
    expect(filterStore.filteredGeoJSON.features.map(f => f.properties.id)).toEqual([
      'SP1', 'SP_LEGACY', 'GEN1', 'LEG_HR',
    ])
  })

  it('migrates matching legacy genus alongside renamed species on both immediate and delayed alias load', async () => {
    const datasetStore = useDatasetStore()
    const filterStore = useFilterStore()
    const aliases = [
      { old_name: 'Speyeria nokomis', current_name: 'Argynnis nokomis', canonical_species: 'Argynnis nokomis' },
      { old_name: 'Agraulis vanillae', current_name: 'Dione vanillae', canonical_species: 'Dione vanillae' },
    ]
    datasetStore.allFeatures = [
      makeFeature({ id: 'AN1', scientific_name: 'Argynnis nokomis', genus: 'Argynnis', species: 'nokomis', tribe: 'Heliconiini', source: 'GBIF (Museums & other)' }),
      makeFeature({ id: 'MP1', scientific_name: 'Mechanitis polymnia', genus: 'Mechanitis', species: 'polymnia', tribe: 'Ithomiini', source: 'Sanger Institute' }),
    ]

    // 1. Immediate alias load (aliases already populated before restoreFiltersFromURL)
    datasetStore.taxonomySearchAliases = aliases
    window.history.replaceState({}, '', '?source=all&genus=Speyeria&sp=Speyeria+nokomis')
    filterStore.restoreFiltersFromURL()
    expect(filterStore.filters.species).toEqual(['Argynnis nokomis'])
    expect(filterStore.filters.genus).toEqual(['Argynnis'])
    expect(filterStore.filteredGeoJSON.features.map(f => f.properties.id)).toEqual(['AN1'])

    // 2. Preserves unrelated genera and explicit OR semantics
    window.history.replaceState({}, '', '?source=all&genus=Speyeria,Mechanitis&sp=Speyeria+nokomis&tax_combo=AAOA')
    filterStore.restoreFiltersFromURL()
    expect(filterStore.filters.species).toEqual(['Argynnis nokomis'])
    expect(filterStore.filters.genus).toEqual(['Argynnis', 'Mechanitis'])
    expect(filterStore.filters.taxonomyCombinators.species).toBe('OR')

    // 3. Delayed alias load (restoreFiltersFromURL runs before aliases finish fetching)
    filterStore.resetAllFilters()
    datasetStore.taxonomySearchAliases = []
    window.history.replaceState({}, '', '?source=all&genus=Speyeria&sp=Speyeria+nokomis')
    filterStore.restoreFiltersFromURL()
    expect(filterStore.filters.genus).toEqual(['Speyeria'])
    expect(filterStore.filters.species).toEqual(['Speyeria nokomis'])

    datasetStore.taxonomySearchAliases = aliases
    await Promise.resolve()
    expect(filterStore.filters.species).toEqual(['Argynnis nokomis'])
    expect(filterStore.filters.genus).toEqual(['Argynnis'])
    expect(filterStore.filteredGeoJSON.features.map(f => f.properties.id)).toEqual(['AN1'])
  })
})
