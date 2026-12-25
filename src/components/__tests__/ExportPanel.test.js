// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import ExportPanel from '../ExportPanel.vue'
import { useDatasetStore } from '../../stores/datasetStore'

const { metadata } = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/data/host_plants/host_plant_layers_manifest.json'), 'utf8'))
const host = document.createElement('div')
let app
let pinia

function mount(initialTab, manifestMetadata = metadata) {
  const fetch = vi.fn(async url => ({
    ok: true,
    json: async () => (String(url).endsWith('host_plant_layers_manifest.json')
      ? { metadata: manifestMetadata, taxa: [] }
      : { associations: [{ id: 'one' }] }),
  }))
  vi.stubGlobal('fetch', fetch)
  pinia = createPinia()
  app = createApp(ExportPanel, { initialTab }).use(pinia)
  app.mount(host)
  return fetch
}
const section = () => host.querySelector('.host-plant-citation-section')

afterEach(() => {
  app.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('cites the GBIF download of the host plant maps with its DOI and licence', async () => {
  mount('citation')
  await vi.waitFor(() => expect(section()).not.toBeNull())
  const links = [...section().querySelectorAll('a')].map(a => a.getAttribute('href'))
  expect(links).toEqual(['https://creativecommons.org/licenses/by-nc/4.0/', 'https://doi.org/10.15468/dl.vjs4np'])
  expect(section().textContent).toContain('doi:10.15468/dl.vjs4np')
  expect(section().textContent).toContain('CC BY-NC 4.0')
  expect(section().textContent).toContain('2026-12-23')
})

it('loads the host plant files only when the citation tab opens', async () => {
  const fetch = mount('export')
  await nextTick()
  expect(fetch).not.toHaveBeenCalled()
  const tab = [...host.querySelectorAll('.panel-tabs button')].find(b => b.textContent.trim() === 'Citation')
  tab.click()
  await vi.waitFor(() => expect(section()).not.toBeNull())
})

it('shows no host plant citation when the maps have no download DOI', async () => {
  const fetch = mount('citation', {})
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  await nextTick()
  expect(section()).toBeNull()
})

it('uses Meier Group in BibTeX, CSV, and GeoJSON exports (zero Sanger Institute leaks)', async () => {
  mount('citation')
  await nextTick()
  expect(host.textContent).toContain('{Meier Group}')
  expect(host.textContent).not.toContain('{Sanger Institute}')

  const dataset = useDatasetStore(pinia)
  dataset.loading = false
  dataset.allFeatures = [{
    id: 'CAM001',
    scientific_name: 'Mechanitis polymnia',
    genus: 'Mechanitis',
    species: 'polymnia',
    subspecies: 'polymnia',
    family: 'Nymphalidae',
    tribe: 'Ithomiini',
    source: 'Sanger Institute',
    country: 'Ecuador',
    lat: -1.0,
    lng: -77.6,
  }]

  const exportTab = [...host.querySelectorAll('.panel-tabs button')].find(b => b.textContent.trim() === 'Export Data')
  exportTab.click()
  await nextTick()

  const blobs = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    blobs.push(blob)
    return 'blob:test'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  const csvBtn = [...host.querySelectorAll('button')].find(b => b.textContent.includes('CSV'))
  const geoBtn = [...host.querySelectorAll('button')].find(b => b.textContent.includes('GeoJSON'))
  csvBtn.click()
  geoBtn.click()
  await nextTick()

  expect(blobs.length).toBe(2)
  const csvText = await blobs[0].text()
  expect(csvText).toContain('Meier Group')
  expect(csvText).not.toContain('Sanger Institute')

  const geoObj = JSON.parse(await blobs[1].text())
  expect(geoObj.features[0].properties.source).toBe('Meier Group')
})

it('exports blank/null subspecies for species-only rows like CAM070560 after loader normalization', async () => {
  mount('export')
  await nextTick()

  const dataset = useDatasetStore(pinia)
  dataset.loading = false
  // Simulate a real species-only row on disk (CAM070560: subspecies=null) after datasetStore UI sentinel
  const diskRow = {
    id: 'CAM070560',
    scientific_name: 'Godyris dircenna',
    genus: 'Godyris',
    species: 'dircenna',
    subspecies: null,
    subspecies_original: 'dircenna',
    family: 'Nymphalidae',
    tribe: 'Ithomiini',
    source: 'Sanger Institute',
    country: 'Ecuador',
    lat: -1.0,
    lng: -77.6,
  }
  // datasetStore loader sentinel sets subspecies = scientific_name for UI grouping
  diskRow.subspecies = diskRow.scientific_name
  dataset.allFeatures = [diskRow]
  await nextTick()

  const blobs = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    blobs.push(blob)
    return 'blob:test'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  const csvBtn = [...host.querySelectorAll('button')].find(b => b.textContent.includes('CSV'))
  const geoBtn = [...host.querySelectorAll('button')].find(b => b.textContent.includes('GeoJSON'))
  csvBtn.click()
  geoBtn.click()
  await nextTick()

  expect(blobs.length).toBe(2)
  const csvLines = (await blobs[0].text()).trim().split('\n')
  const headers = csvLines[0].split(',')
  const values = csvLines[1].split(',')
  const sspIdx = headers.indexOf('subspecies')
  expect(values[sspIdx]).toBe('')

  const geoObj = JSON.parse(await blobs[1].text())
  expect(geoObj.features[0].properties.subspecies).toBeNull()
})

it('names the region in the CSV and GeoJSON files when an offline pack limits the records', async () => {
  mount('export')
  await nextTick()
  const dataset = useDatasetStore(pinia)
  dataset.loading = false
  dataset.allFeatures = [{ id: 'A', scientific_name: 'Mechanitis polymnia', tribe: 'Ithomiini', source: 'Sanger Institute', country: 'Ecuador', lat: -1, lng: -77.6 }]
  dataset.regionalCoverage = [{ region: 'region_ecuador', countries: ['Ecuador'], sources: ['iNaturalist'], pairs: [{ tribe: 'Haeterini', source: 'iNaturalist' }], mixed_sources: [] }]
  await nextTick()
  expect(host.querySelector('.coverage-note').textContent).toContain('iNaturalist: Ecuador only (offline pack)')
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const names = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { names.push(this.download) })
  const save = label => [...host.querySelectorAll('button')].find(b => b.textContent.includes(label)).click()
  save('CSV')
  save('GeoJSON')
  expect(names).toEqual([expect.stringMatching(/_ecuador_offline\.csv$/), expect.stringMatching(/_ecuador_offline\.geojson$/)])
  dataset.regionalCoverage = []
  save('GeoJSON')
  expect(names[2]).toMatch(/_\d+\.geojson$/)
})

it('attributes the Heliconiini classification to Pérochon et al. beside Doré et al.', async () => {
  mount('citation')
  await nextTick()
  const perochon = host.querySelector('.perochon-citation-section')
  expect(host.querySelector('.dore-citation-section')).not.toBeNull()
  expect([...perochon.querySelectorAll('a')].map(a => a.getAttribute('href'))).toEqual([
    'https://creativecommons.org/licenses/by/4.0/', 'https://doi.org/10.1111/geb.70127', 'https://doi.org/10.5281/zenodo.17236958',
  ])
  const text = perochon.textContent.replace(/\s+/g, ' ')
  for (const part of ['Global Ecology and Biogeography 34(9): e70127', 'CC-BY-4.0', 'Chris Jiggins', 'Heliconius nattereri', 'Modified']) {
    expect(text).toContain(part)
  }
})

it('exports the rings of Heliconiini records in CSV and GeoJSON', async () => {
  mount('export')
  const dataset = useDatasetStore(pinia)
  dataset.loading = false
  const record = { genus: 'Heliconius', family: 'Nymphalidae', tribe: 'Heliconiini', source: 'Sanger Institute', lat: -1, lng: -77.6 }
  dataset.allFeatures = [
    { ...record, id: 'H1', scientific_name: 'Heliconius erato', mimicry_ring: 'Phyllis' },
    { ...record, id: 'H2', scientific_name: 'Heliconius hecale', mimicry_ring: 'Hermias' },
    { ...record, id: 'H3', scientific_name: 'Heliconius nattereri', mimicry_ring: 'Sex-dependent',
      mimicry_ring_male: 'Eurimedia', mimicry_ring_female: 'Unknown' },
  ]
  await nextTick()
  const blobs = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob); return 'blob:test' })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  for (const label of ['CSV', 'GeoJSON']) [...host.querySelectorAll('button')].find(b => b.textContent.includes(label)).click()

  const [headers, ...rows] = (await blobs[0].text()).trim().split('\n').map(line => line.split(','))
  const column = name => rows.map(row => row[headers.indexOf(name)])
  expect(column('mimicry_ring')).toEqual(['Phyllis', 'Hermias', 'Sex-dependent'])
  expect(column('mimicry_ring_male')).toEqual(['', '', 'Eurimedia'])
  const { features } = JSON.parse(await blobs[1].text())
  expect(features.map(f => f.properties.mimicry_ring)).toEqual(['Phyllis', 'Hermias', 'Sex-dependent'])
})
