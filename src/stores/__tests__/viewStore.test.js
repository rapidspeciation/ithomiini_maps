import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useViewStore } from '../viewStore'
import { useDatasetStore } from '../datasetStore'
import { useFilterStore } from '../filterStore'
import { useSDMStore } from '../sdm'
import { groupRecordsBySite } from '../../utils/sites'
import { rowsToCsv } from '../../utils/tableExport'

describe('useViewStore', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('shares and restores plain clusters without changing taxonomic colours', async () => {
    window.history.replaceState({}, '', '/')
    const store = useViewStore()
    expect(store.clusterSettings.compositionRings).toBe(true)
    store.clusterSettings.compositionRings = false
    await nextTick()
    expect(new URLSearchParams(window.location.search).get('cluster_style')).toBe('plain')
    store.clusterSettings.compositionRings = true
    store.restoreVisualizationFromURL()
    expect(store.clusterSettings.compositionRings).toBe(false)
    expect(store.colorBy).toBe('species')
    window.history.replaceState({}, '', '/')
  })

  it('starts in points visualization mode', () => {
    const store = useViewStore()

    expect(store.visualizationMode).toBe('points')
  })

  it('starts with clustering disabled', () => {
    const store = useViewStore()

    expect(store.clusteringEnabled).toBe(false)
  })

  it('exposes the export settings structure', () => {
    const store = useViewStore()

    expect(store.exportSettings).toMatchObject({
      enabled: false,
      aspectRatio: 'two-column',
      customWidth: 1920,
      customHeight: 1080,
      showCoordinates: true,
      journalLight: true,
      showNeatline: true,
      includeNorthArrow: false,
      includeSuitability: true,
      includeSiteLabels: false,
      includeLegend: true,
      includeScaleBar: true,
      includeAttribution: true,
      uiScale: 1,
      format: 'png',
      dpi: 300,
    })
  })

  it('moves figure settings saved by the old layout to the journal defaults, once', () => {
    localStorage.setItem('app-persist-enabled', 'true')
    localStorage.setItem('app-export-settings', JSON.stringify({ aspectRatio: 'one-column', showNeatline: true, showCoordinates: false, includeNorthArrow: true, uiScale: 1.2 }))
    expect(useViewStore().exportSettings).toMatchObject({ aspectRatio: 'one-column', showCoordinates: true, includeNorthArrow: false, journalLight: true, uiScale: 1.2 })
    const saved = { ...useViewStore().exportSettings, showCoordinates: false }
    localStorage.setItem('app-export-settings', JSON.stringify(saved))
    setActivePinia(createPinia())
    expect(useViewStore().exportSettings.showCoordinates).toBe(false)
  })

  it('draws figure markers in proportion to the paper, opaque over a prediction, and leaves the map style alone', () => {
    const store = useViewStore()
    const { pointSize, fillOpacity } = store.mapStyle
    store.markerScale = 0.5
    expect(store.markerStyle).toEqual(store.mapStyle)
    store.exportSettings.enabled = true
    expect(store.markerStyle).toMatchObject({ pointSize: pointSize / 2, fillOpacity })
    const sdm = useSDMStore()
    sdm.metadata = { n_species: 1, species: [{ species: 'Mechanitis polymnia' }] }
    sdm.enabled = true
    sdm.selectedSpecies = ['Mechanitis polymnia']
    expect(store.markerStyle).toMatchObject({ fillOpacity: 1, borderOpacity: 1 })
    expect(store.mapStyle).toMatchObject({ pointSize, fillOpacity })
  })

  it('defaults colorBy to species', () => {
    const store = useViewStore()

    expect(store.colorBy).toBe('species')
  })

  it('keeps a populated species legend until a subspecies is available', async () => {
    const store = useViewStore()
    const dataset = useDatasetStore()
    const name = 'Cithaerias aurora'
    const row = { source: 'Sanger Institute', scientific_name: name, subspecies: name }
    dataset.allFeatures = [row]
    useFilterStore().filters.species = [name]
    await nextTick()
    expect(store.colorBy).toBe('species')
    dataset.allFeatures = [row, { ...row, subspecies: 'aurora' }]
    await nextTick()
    expect(store.colorBy).toBe('subspecies')
  })

  it('colours by subspecies for one species or a subspecies filter until a level is chosen', async () => {
    const store = useViewStore()
    const filters = useFilterStore()
    filters.filters.species = ['Ithomia salapia']
    await nextTick()
    expect(store.colorBy).toBe('subspecies')
    filters.filters.species = ['Ithomia salapia', 'Mechanitis polymnia']
    await nextTick()
    expect(store.colorBy).toBe('species')
    filters.filters.subspecies = ['derasa']
    await nextTick()
    expect(store.colorBy).toBe('subspecies')

    store.setColorBy('species')
    filters.filters.species = ['Ithomia salapia']
    await nextTick()
    expect(store.colorBy).toBe('species')

    filters.filters.species = []
    filters.filters.subspecies = []
    await nextTick()
    store.resetVisualizationState()
    expect(store.colorByChosen).toBe(false)
    filters.filters.species = ['Ithomia salapia']
    await nextTick()
    expect(store.colorBy).toBe('subspecies')
  })

  it('round-trips style, color_by, bbox and export through syncURLState', async () => {
    const query = '?sp=Tithorea+harmonia&sex=female&sites=1&style=terrain&color_by=species&bbox=-78.1%2C-1.3%2C-76.9%2C-0.4&export=1'
    window.history.replaceState({}, '', `/${query}`)
    const store = useViewStore()
    const filters = useFilterStore()
    filters.restoreFiltersFromURL()
    store.restoreVisualizationFromURL()
    expect(store.basemap).toBe('terrain')
    expect(store.colorBy).toBe('species')
    store.syncURLState()
    const params = new URLSearchParams(window.location.search)
    expect(params.get('style')).toBe('terrain')
    expect(params.get('color_by')).toBe('species')
    expect(params.get('bbox')).toBe('-78.1,-1.3,-76.9,-0.4')
    expect(params.get('export')).toBe('1')
    expect(params.get('sp')).toBe('Tithorea harmonia')
    expect(params.get('sex')).toBe('female')
    expect(params.get('sites')).toBe('1')

    // A second store reading the synchronized link restores the same state.
    setActivePinia(createPinia())
    const again = useViewStore()
    useFilterStore().restoreFiltersFromURL()
    again.restoreVisualizationFromURL()
    expect(again.basemap).toBe('terrain')
    expect(again.colorBy).toBe('species')
    window.history.replaceState({}, '', '/')
  })

  it('drops unknown style and color_by values instead of guessing', () => {
    window.history.replaceState({}, '', '/?style=watercolor&color_by=wingspan')
    const store = useViewStore()
    store.restoreVisualizationFromURL()
    expect(store.basemap).toBe(null)
    expect(store.colorByChosen).toBe(false)
    store.syncURLState()
    const params = new URLSearchParams(window.location.search)
    expect(params.has('style')).toBe(false)
    expect(params.has('color_by')).toBe(false)
    window.history.replaceState({}, '', '/')
  })

  it('export=1 fixes the picture settings, uses the light basemap and never stores them', async () => {
    localStorage.setItem('app-persist-enabled', 'true')
    localStorage.setItem('app-export-settings', JSON.stringify({ aspectRatio: '16:9', dpi: 300, includeLegend: false }))
    window.history.replaceState({}, '', '/?export=1')
    const store = useViewStore()
    expect(store.exportMode).toBe(true)
    expect(store.basemap).toBe('light')
    expect(store.exportSettings).toMatchObject({ enabled: true, aspectRatio: '4:3', dpi: 100, format: 'png', uiScale: 1,
      includeLegend: true, includeScaleBar: true, includeAttribution: true })
    store.exportSettings.dpi = 120
    await nextTick()
    expect(JSON.parse(localStorage.getItem('app-export-settings'))).toMatchObject({ aspectRatio: '16:9', dpi: 300 })
    window.history.replaceState({}, '', '/')
  })

  it('a color_by from the link applies to the visit only; a colour picked later is stored', async () => {
    localStorage.setItem('app-persist-enabled', 'true')
    window.history.replaceState({}, '', '/?color_by=genus')
    const store = useViewStore()
    store.restoreVisualizationFromURL()
    await nextTick()
    expect(store.colorBy).toBe('genus')
    expect(localStorage.getItem('map-color-by')).toBe(null)
    store.setColorBy('species')
    await nextTick()
    expect(JSON.parse(localStorage.getItem('map-color-by'))).toBe('species')
    window.history.replaceState({}, '', '/')
  })

  it('export=1 never stores a colour level', async () => {
    localStorage.setItem('app-persist-enabled', 'true')
    window.history.replaceState({}, '', '/?export=1')
    const store = useViewStore()
    store.setColorBy('species')
    await nextTick()
    expect(localStorage.getItem('map-color-by')).toBe(null)
    window.history.replaceState({}, '', '/')
  })

  it('defaults siteGridKm to 1, persists, syncs URL param, bumps styleVersion, and resets cleanly', async () => {
    localStorage.setItem('app-persist-enabled', 'true')
    window.history.replaceState({}, '', '/')
    const store = useViewStore()
    expect(store.siteGridKm).toBe(1)
    const initialVersion = store.styleVersion

    store.siteGridKm = 2.5
    await nextTick()
    expect(store.styleVersion).toBeGreaterThan(initialVersion)
    expect(JSON.parse(localStorage.getItem('map-site-grid-km'))).toBe(2.5)
    expect(new URLSearchParams(window.location.search).get('grid')).toBe('2.5')

    store.siteGridKm = 0
    await nextTick()
    expect(new URLSearchParams(window.location.search).get('grid')).toBe('exact')

    // Restore from URL overrides in-memory state; invalid values are ignored.
    window.history.replaceState({}, '', '/?grid=10')
    store.restoreVisualizationFromURL()
    expect(store.siteGridKm).toBe(10)

    window.history.replaceState({}, '', '/?grid=bogus')
    store.restoreVisualizationFromURL()
    expect(store.siteGridKm).toBe(10)

    // Resetting visualization state returns to 1 km default and omits default from URL.
    store.resetVisualizationState()
    await nextTick()
    expect(store.siteGridKm).toBe(1)
    expect(new URLSearchParams(window.location.search).has('grid')).toBe(false)
    window.history.replaceState({}, '', '/')
  })

  it('persists, syncs, restores, and resets heatmap style, metric, palette, and hexSize URL params', async () => {
    localStorage.setItem('app-persist-enabled', 'true')
    window.history.replaceState({}, '', '/')
    const store = useViewStore()
    expect(store.heatmapSettings).toMatchObject({
      style: 'kde',
      metric: 'individuals',
      palette: 'auto',
      radius: 28,
      hexSize: 50,
    })

    store.visualizationMode = 'heatmap'
    store.heatmapSettings.style = 'hex'
    store.heatmapSettings.metric = 'species'
    store.heatmapSettings.palette = 'viridis'
    store.heatmapSettings.hexSize = 25
    await nextTick()

    const params = new URLSearchParams(window.location.search)
    expect(params.get('viz')).toBe('heatmap')
    expect(params.get('heat_style')).toBe('hex')
    expect(params.get('heat_metric')).toBe('species')
    expect(params.get('heat_palette')).toBe('viridis')
    expect(params.get('heat_hex')).toBe('25')
    expect(JSON.parse(localStorage.getItem('app-heatmap-settings'))).toMatchObject({
      style: 'hex', metric: 'species', palette: 'viridis', hexSize: 25,
    })

    // Restore from URL and ignore bogus values
    window.history.replaceState({}, '', '/?viz=heatmap&heat_style=kde&heat_metric=individuals&heat_palette=auto&heat_hex=999')
    store.restoreVisualizationFromURL()
    expect(store.heatmapSettings.style).toBe('kde')
    expect(store.heatmapSettings.metric).toBe('individuals')
    expect(store.heatmapSettings.palette).toBe('auto')
    expect(store.heatmapSettings.hexSize).toBe(25)

    store.resetVisualizationState()
    await nextTick()
    expect(store.heatmapSettings).toMatchObject({ style: 'kde', metric: 'individuals', palette: 'auto', hexSize: 50 })
    window.history.replaceState({}, '', '/')
  })

  it('never alters raw CSV/GeoJSON coordinates or SDM store state when siteGridKm changes', async () => {
    window.history.replaceState({}, '', '/')
    const dataset = useDatasetStore()
    const filters = useFilterStore()
    const view = useViewStore()
    const sdm = useSDMStore()

    // Two distinct GPS points ~110 m apart inside one cell (collapse under 1 km / 2.5 km / 10 km grids)
    const rawRows = [
      { id: 'CAM001', source: 'Sanger Institute', scientific_name: 'Mechanitis polymnia', subspecies: 'polymnia', country: 'Ecuador', lat: -1.001123, lng: -77.605123 },
      { id: 'CAM002', source: 'Sanger Institute', scientific_name: 'Mechanitis polymnia', subspecies: 'polymnia', country: 'Ecuador', lat: -1.001123, lng: -77.606123 },
    ]
    dataset.allFeatures = rawRows
    expect(sdm.showFullExtent).toBe(false)
    sdm.enabled = true
    sdm.selectedSpecies = ['Mechanitis polymnia']
    sdm.opacity = 0.7
    await nextTick()

    const snapshotCsv = () => {
      const headers = ['id', 'lat', 'lng'].map(col => ({ label: col, value: row => row[col] }))
      return rowsToCsv(headers, filters.filteredGeoJSON.features.map(f => f.properties), { newline: '\n' })
    }
    const baselineGeo = JSON.stringify(filters.filteredGeoJSON)
    const baselineCsv = snapshotCsv()

    for (const gridKm of [0, 1, 2.5, 10]) {
      view.siteGridKm = gridKm
      await nextTick()

      // Visualization site grouping changes as expected (2 sites at Exact, 1 at >=1 km)
      const grouped = groupRecordsBySite(filters.filteredGeoJSON.features, { gridKm: view.siteGridKm })
      expect(grouped.size).toBe(gridKm === 0 ? 2 : 1)

      // Raw filteredGeoJSON (GeoJSON export source) and CSV rows are bit-for-bit unchanged
      expect(JSON.stringify(filters.filteredGeoJSON)).toBe(baselineGeo)
      expect(snapshotCsv()).toBe(baselineCsv)

      // SDM state is completely independent and untouched
      expect(sdm.enabled).toBe(true)
      expect(sdm.selectedSpecies).toEqual(['Mechanitis polymnia'])
      expect(sdm.opacity).toBe(0.7)
      expect(sdm.showFullExtent).toBe(false)
    }
    window.history.replaceState({}, '', '/')
  })

  it('reproduces shared links for omitted viz/grid/heat_* params WITHOUT overwriting recipient localStorage', async () => {
    localStorage.setItem('app-persist-enabled', 'true')
    localStorage.setItem('app-visualization-mode', JSON.stringify('heatmap'))
    localStorage.setItem('map-site-grid-km', JSON.stringify(10))
    const savedHeat = {
      style: 'hex', metric: 'species', palette: 'viridis', radius: 40, intensity: 2.2, opacity: 0.4, hexSize: 25, showSitesOnZoom: false,
    }
    localStorage.setItem('app-heatmap-settings', JSON.stringify(savedHeat))

    // (a) Recipient with saved heatmap + 10 km grid opens a shared 1 km points link (with or without explicit viz=points)
    window.history.replaceState({}, '', '/?style=light&grid=1')
    const store = useViewStore()
    store.restoreVisualizationFromURL()
    await nextTick()
    expect(store.visualizationMode).toBe('points')
    expect(store.siteGridKm).toBe(1)
    // Recipient's saved localStorage preferences remain untouched!
    expect(JSON.parse(localStorage.getItem('app-visualization-mode'))).toBe('heatmap')
    expect(JSON.parse(localStorage.getItem('map-site-grid-km'))).toBe(10)
    expect(JSON.parse(localStorage.getItem('app-heatmap-settings'))).toMatchObject(savedHeat)

    // (b) Non-default KDE slider link round-trips radius, intensity, opacity, showSitesOnZoom without overwriting localStorage
    window.history.replaceState(
      {},
      '',
      '/?viz=heatmap&heat_style=kde&heat_metric=species&heat_palette=viridis&heat_radius=42&heat_intensity=2.4&heat_opacity=35&heat_sites=0'
    )
    store.restoreVisualizationFromURL()
    await nextTick()
    expect(store.visualizationMode).toBe('heatmap')
    expect(store.heatmapSettings).toMatchObject({
      style: 'kde',
      metric: 'species',
      palette: 'viridis',
      radius: 42,
      intensity: 2.4,
      opacity: 0.35,
      showSitesOnZoom: false,
    })
    // Still untouched in localStorage!
    expect(JSON.parse(localStorage.getItem('app-heatmap-settings'))).toMatchObject(savedHeat)

    // Syncing URL preserves every non-default KDE slider
    store.syncURLState()
    const synced = new URLSearchParams(window.location.search)
    expect(synced.get('viz')).toBe('heatmap')
    expect(synced.get('heat_radius')).toBe('42')
    expect(synced.get('heat_intensity')).toBe('2.4')
    expect(synced.get('heat_opacity')).toBe('35')
    expect(synced.get('heat_sites')).toBe('0')

    // Active user edit AFTER restore DOES persist cleanly to localStorage
    store.siteGridKm = 2.5
    await nextTick()
    expect(JSON.parse(localStorage.getItem('map-site-grid-km'))).toBe(2.5)
    window.history.replaceState({}, '', '/')
  })
})

