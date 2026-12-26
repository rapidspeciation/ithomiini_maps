// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import DataTable from '../DataTable.vue'
import { useDatasetStore } from '../../stores/datasetStore'
import { useHostPlantStore } from '../../stores/hostPlants'
import { resetProxyStateForTest, setR2ConfigForTest } from '../../utils/imageProxy'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setR2ConfigForTest({ base: '', hasThumbs: false })
  resetProxyStateForTest()
})

it('keeps higher ranks in records but leaves them out of the species table and count', async () => {
  const host = document.createElement('div')
  const pinia = createPinia()
  const app = createApp(DataTable).use(pinia).provide('openImageGallery', () => {})
  const base = { source: 'Sanger Institute', lat: 1, lng: 2, genus: 'Epityches' }
  useDatasetStore(pinia).allFeatures = [
    { ...base, id: '1', scientific_name: 'Epityches sp.', taxon_rank: 'GENUS' },
    { ...base, id: '2', subspecies: 'dromica', subspecies_original: 'dromica', scientific_name: 'Epityches eupompe', taxon_rank: 'SPECIES' },
    { ...base, id: '3', scientific_name: 'Epityches eupompe', taxon_rank: 'SUBSPECIES' },
  ]
  app.mount(host)
  try {
    expect(host.querySelector('.record-count strong').textContent).toBe('3')
    expect(host.querySelector('tbody').textContent).toContain('dromica')
    expect(host.querySelector('tbody').textContent).not.toContain('was:')
    const recordHeaders = [...host.querySelectorAll('thead th')].map(th => th.textContent.trim())
    expect(recordHeaders).toContain('Sequencing / Record type')
    expect(recordHeaders).toContain('Coordinate check')
    expect(recordHeaders).toContain('Name updated')
    host.querySelectorAll('.view-mode-toggle button')[1].click()
    await nextTick()
    expect(host.querySelector('.record-count strong').textContent).toBe('1')
    expect(host.querySelector('tbody').textContent).toContain('Epityches eupompe')
    expect(host.querySelector('tbody').textContent).not.toContain('Epityches sp.')
    const speciesHeaders = [...host.querySelectorAll('thead th')].map(th => th.textContent.trim())
    expect(speciesHeaders).toContain('GoaT data basis')
  } finally {
    app.unmount()
  }
})

it('paginates with accessible nav, hides page info when empty, sorts species, and exports filtered CSV', async () => {
  const host = document.createElement('div')
  const pinia = createPinia()
  const app = createApp(DataTable).use(pinia).provide('openImageGallery', () => {})
  const base = { source: 'Sanger Institute', lat: 1, lng: 2, taxon_rank: 'SPECIES' }
  useDatasetStore(pinia).allFeatures = [
    ...Array.from({ length: 30 }, (_, i) => ({
      ...base,
      id: `A-${i}`,
      genus: 'Greta',
      scientific_name: 'Greta oto',
      subspecies: i === 0 ? 'oto, "type"' : '',
      country: 'Ecuador',
    })),
    { ...base, id: 'B-1', genus: 'Ithomia', scientific_name: 'Ithomia salapia', country: 'Peru' },
  ]
  app.mount(host)
  try {
    // Change page size to 25 and navigate to page 2
    const pageSizeSelect = host.querySelector('select[aria-label="Rows per page"]')
    pageSizeSelect.value = '25'
    pageSizeSelect.dispatchEvent(new Event('change'))
    await nextTick()
    expect(host.querySelectorAll('tbody tr')).toHaveLength(25)
    expect(host.querySelector('.page-info').textContent.trim()).toBe('Page 1 of 2')
    expect(host.querySelector('nav[aria-label="Pagination"]')).toBeTruthy()
    expect(host.querySelector('.page-number.active').getAttribute('aria-current')).toBe('page')

    host.querySelector('button[aria-label="Next page"]').click()
    await nextTick()
    expect(host.querySelector('.page-info').textContent.trim()).toBe('Page 2 of 2')
    expect(host.querySelectorAll('tbody tr')).toHaveLength(6)

    // Hide Country column and export Records CSV (checks hidden column omission & comma/quote escaping)
    const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    host.querySelector('.btn-columns').click()
    await nextTick()
    const countryCheckbox = [...host.querySelectorAll('.column-toggle')]
      .find(label => label.textContent.trim() === 'Country')
      .querySelector('input')
    countryCheckbox.checked = false
    countryCheckbox.dispatchEvent(new Event('change'))
    await nextTick()

    const dataset = useDatasetStore(pinia)
    dataset.loading = false
    dataset.failedChunks.set('part1', 'iNaturalist')
    await nextTick()
    const exportButton = host.querySelector('.table-toolbar__export')
    expect(exportButton.disabled).toBe(true)
    expect(exportButton.title).toMatch(/Retry/)
    exportButton.click()
    expect(download).not.toHaveBeenCalled()
    dataset.failedChunks.clear()
    await nextTick()
    expect(exportButton.disabled).toBe(false)
    exportButton.click()
    await nextTick()
    expect(download.mock.instances[0].download).toMatch(/^ithomiini_records_.*\.csv$/)
    const recordsCsv = await blob.mock.calls[0][0].text()
    expect(recordsCsv.split('\r\n')[0]).not.toContain('Country')
    expect(recordsCsv).toContain('"oto, ""type"""')

    // Filter with zero matches hides page info (no "Page 1 of 0") and recovers cleanly
    host.querySelector('[title="Toggle column filters"]').click()
    await nextTick()
    const speciesInput = host.querySelector('input[aria-label="Filter Species"]')
    speciesInput.value = 'NoSuchTaxon'
    speciesInput.dispatchEvent(new Event('input'))
    await nextTick()
    expect(host.querySelector('.record-count strong').textContent).toBe('0')
    expect(host.querySelector('.page-info')).toBeNull()

    speciesInput.value = ''
    speciesInput.dispatchEvent(new Event('input'))
    await nextTick()
    expect(host.querySelector('.page-info').textContent.trim()).toBe('Page 1 of 2')

    // Switch to Species tab, sort by Records count, filter to Greta, and verify Ithomia is absent in CSV
    host.querySelectorAll('.view-mode-toggle button')[1].click()
    await nextTick()
    const speciesNames = () => [...host.querySelectorAll('tbody td.cell-species em')].map(el => el.textContent)
    expect(speciesNames()).toEqual(['Greta oto', 'Ithomia salapia'])

    const recordsHeaderBtn = [...host.querySelectorAll('thead th')]
      .find(th => th.textContent.trim() === 'Records')
      .querySelector('button')
    recordsHeaderBtn.click()
    await nextTick()
    expect(speciesNames()).toEqual(['Ithomia salapia', 'Greta oto'])
    recordsHeaderBtn.click()
    await nextTick()
    expect(speciesNames()).toEqual(['Greta oto', 'Ithomia salapia'])

    const spFilter = host.querySelector('input[aria-label="Filter species"]')
    spFilter.value = 'Greta'
    spFilter.dispatchEvent(new Event('input'))
    await nextTick()
    expect(speciesNames()).toEqual(['Greta oto'])

    host.querySelector('.table-toolbar__export').click()
    await nextTick()
    expect(download.mock.instances[1].download).toMatch(/^ithomiini_species_goat_.*\.csv$/)
    const speciesCsv = await blob.mock.calls[1][0].text()
    expect(speciesCsv).toContain('Greta oto,30')
    expect(speciesCsv).not.toContain('Ithomia salapia')
  } finally {
    app.unmount()
  }
})

it('preserves expanded host-plant butterfly rows when switching to Evidence rows and back', async () => {
  const host = document.createElement('div')
  const pinia = createPinia()
  const app = createApp(DataTable).use(pinia).provide('openImageGallery', () => {})
  useDatasetStore(pinia).allFeatures = [
    { id: '1', source: 'Sanger Institute', lat: 1, lng: 2, genus: 'Greta', scientific_name: 'Greta oto', taxon_rank: 'SPECIES' },
  ]
  const hpStore = useHostPlantStore(pinia)
  vi.spyOn(hpStore, 'loadMetadata').mockResolvedValue()
  hpStore.associations = [
    {
      id: 'hp-1',
      butterfly_taxon: 'Greta oto',
      host_taxon_slug: 'cestrum-nocturnum',
      host_taxon_name: 'Cestrum nocturnum',
      host_taxon_rank: 'species',
      host_plant_family: 'Solanaceae',
      evidence_level: 'direct',
      host_id_level: 'species',
      confidence: 'high',
      source_citation: 'Beccaloni 2008',
    },
  ]
  hpStore.taxa = [
    { slug: 'cestrum-nocturnum', canonical_name: 'Cestrum nocturnum', family: 'Solanaceae', occurrence_count: 12 },
  ]
  app.mount(host)
  try {
    // Open Host Plants -> By butterfly and expand Greta oto
    host.querySelectorAll('.view-mode-toggle button')[2].click()
    await nextTick()
    expect(host.querySelector('.host-expanded-row')).toBeNull()
    host.querySelector('.row-expand-btn').click()
    await nextTick()
    expect(host.querySelector('.host-expanded-row')).toBeTruthy()

    // Switch to Evidence rows and back to By butterfly — row must remain expanded
    host.querySelectorAll('.sub-toggle button')[1].click()
    await nextTick()
    expect(host.querySelector('.evidence-table')).toBeTruthy()
    host.querySelectorAll('.sub-toggle button')[0].click()
    await nextTick()
    expect(host.querySelector('.host-expanded-row')).toBeTruthy()
  } finally {
    app.unmount()
  }
})

it('switches host plants between deduplicated and all source records, in the table and the CSV', async () => {
  const host = document.createElement('div')
  const pinia = createPinia()
  const app = createApp(DataTable).use(pinia).provide('openImageGallery', () => {})
  const specimen = { source: 'Sanger Institute', lat: 1, lng: 2, genus: 'Greta', taxon_rank: 'SPECIES' }
  useDatasetStore(pinia).allFeatures = [
    { ...specimen, id: '1', scientific_name: 'Greta oto' },
    { ...specimen, id: '2', scientific_name: 'Greta morgane' },
  ]
  useDatasetStore(pinia).loading = false
  const hpStore = useHostPlantStore(pinia)
  vi.spyOn(hpStore, 'loadMetadata').mockResolvedValue()
  const record = {
    butterfly_taxon: 'Greta oto',
    host_taxon_name: 'Cestrum nocturnum',
    host_taxon_rank: 'species',
    host_id_level: 'species',
    host_plant_family: 'Solanaceae',
    evidence_detail: 'Larvae found.',
  }
  hpStore.associations = [
    { ...record, id: 'a', evidence_level: 'literature', citation_for_ui: 'Beccaloni 2008', doi_or_url: 'https://example.org/a' },
    { ...record, id: 'b', evidence_level: 'direct', citation_for_ui: 'Young 1979', doi_or_url: 'https://example.org/b' },
    { ...record, id: 'c', evidence_level: 'literature', host_taxon_name: 'Cestrum', host_taxon_rank: 'genus', host_id_level: 'genus', citation_for_ui: 'Lamas 1985' },
  ]
  const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  app.mount(host)
  const count = () => host.querySelector('.record-count').textContent.trim().replace(/\s+/g, ' ')
  const press = async (label) => {
    [...host.querySelectorAll('.view-mode-toggle button')].find(button => button.textContent === label).click()
    await nextTick()
  }
  const exportCsv = async () => {
    host.querySelector('.table-toolbar__export').click()
    const text = await blob.mock.calls.at(-1)[0].text()
    return { name: download.mock.instances.at(-1).download, lines: text.split('\r\n') }
  }
  const pills = () => [...host.querySelectorAll('.host-butterfly-row .confidence-pill')].map(pill => pill.textContent)
  const drawer = () => [...host.querySelectorAll('.host-confidence-block')].map(block => String(block.querySelectorAll('.host-chip').length))
  try {
    await press('Host Plants')
    const toggle = [...host.querySelectorAll('.host-records-toggle button')]
    expect(toggle.map(button => button.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
    expect(count()).toBe('1 butterfly')
    host.querySelector('.row-expand-btn').click()
    await nextTick()
    expect(pills()).toEqual(['1', '0', '0'])
    expect(drawer()).toEqual(pills())
    expect(host.querySelector('.host-consolidation').textContent)
      .toBe('Consolidated from 3 source records (1 additional record for listed hosts, 1 overlapping genus-only record)')
    let csv = await exportCsv()
    expect(csv.name).toMatch(/^ithomiini_host_plants_by_butterfly_\d/)
    expect(csv.lines[0]).toMatch(/,Records$/)
    expect(csv.lines[1]).toMatch(/^Greta oto,Cestrum nocturnum,1,0,0,.*,3$/)

    await press('All source records')
    expect(count()).toBe('1 butterfly')
    expect(pills()).toEqual(['1', '1', '0'])
    expect(drawer()).toEqual(pills())
    expect(host.querySelectorAll('.host-expanded-panel .host-chip.overlapping')).toHaveLength(1)
    expect(host.querySelector('.host-consolidation').textContent)
      .toBe('2 host names from 3 source records (see Evidence rows for individual citations). Dashed: already covered by a more precise host of this butterfly.')
    expect((await exportCsv()).name).toMatch(/_by_butterfly_all_records_/)

    await press('Evidence rows')
    expect(count()).toBe('3 source records')
    expect(host.querySelectorAll('.evidence-table tbody tr')).toHaveLength(3)
    expect(host.querySelector('.merged-records')).toBeNull()
    csv = await exportCsv()
    expect(csv.name).toMatch(/_host_plants_source_records_/)
    expect(csv.lines).toHaveLength(4)
    expect(csv.lines[0]).not.toContain('Records,')
    expect(csv.lines[0].split(',')).toContain('GBIF places in map area (genus: map points)')
    expect(host.querySelector('.evidence-table th[title*="GBIF"][title*="40° S"]').title)
      .toBe('Places with GBIF records of the plant inside the map area (40° S to 25° N); for genus-only rows, thinned map points.')
    expect(csv.lines[0]).toMatch(/,Notes$/)

    await press('Deduplicated')
    expect(count()).toBe('1 host plant')
    expect(host.querySelector('.merged-records').textContent).toBe('2 records')
    expect([...host.querySelectorAll('.evidence-table .source-link')].map(a => a.getAttribute('href')))
      .toEqual(['https://example.org/b', 'https://example.org/a'])
    expect(host.querySelector('.evidence-table .tier-badge').textContent.trim()).toBe('Primary literature (verified)')
    csv = await exportCsv()
    expect(csv.name).toMatch(/_host_plants_evidence_/)
    expect(csv.lines).toHaveLength(2)
    expect(csv.lines[0]).toMatch(/,Notes,Records$/)
    expect(csv.lines[1]).toContain('Young 1979; Beccaloni 2008')
    expect(csv.lines[1]).toMatch(/,2$/)

    hpStore.associations = [...hpStore.associations, { ...record, id: 'd', butterfly_taxon: 'Greta morgane', evidence_level: 'direct' }]
    await nextTick()
    expect(count()).toBe('2 butterfly–host pairs')
  } finally {
    app.unmount()
  }
})

it('falls back sequentially from R2 -> wsrv -> lh3 in RecordsTable without skipping lh3', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })))
  setR2ConfigForTest({ base: 'https://wings-media.ithomiini-ikiam.com', hasThumbs: true })
  const host = document.createElement('div')
  const pinia = createPinia()
  const app = createApp(DataTable).use(pinia).provide('openImageGallery', () => {})
  useDatasetStore(pinia).allFeatures = [
    {
      id: 'CAM042388',
      source: 'Sanger Institute',
      lat: -2.19,
      lng: -78.15,
      genus: 'Hypomenitis',
      scientific_name: 'Hypomenitis libethris',
      taxon_rank: 'SPECIES',
      image_url: 'https://wsrv.nl/?url=https://drive.google.com/uc?id=TABLE_FILE_1&w=400&output=webp',
    },
  ]
  app.mount(host)
  try {
    await nextTick()
    const img = () => host.querySelector('.photo-wrapper img')
    expect(img().getAttribute('src')).toBe('https://wings-media.ithomiini-ikiam.com/v1/thumb/TABLE_FILE_1.webp')

    // R2 fails -> wsrv
    img().dispatchEvent(new Event('error'))
    await nextTick()
    expect(img().getAttribute('src')).toContain('https://wsrv.nl/')

    // wsrv fails -> lh3 (must NOT be skipped!)
    img().dispatchEvent(new Event('error'))
    await nextTick()
    expect(img().getAttribute('src')).toBe('https://lh3.googleusercontent.com/d/TABLE_FILE_1=w120')

    // lh3 succeeds -> image remains visible
    img().dispatchEvent(new Event('load'))
    await nextTick()
    expect(img()).not.toBeNull()
  } finally {
    app.unmount()
  }
})

it('renders em-dash and exports blank subspecies for species-only rows like CAM070560 after loader sentinel', async () => {
  const host = document.createElement('div')
  const pinia = createPinia()
  const app = createApp(DataTable).use(pinia).provide('openImageGallery', () => {})
  const dataset = useDatasetStore(pinia)
  dataset.loading = false
  // CAM070560 has subspecies: null on disk; datasetStore loader sets UI sentinel subspecies = scientific_name
  dataset.allFeatures = [
    {
      id: 'CAM070560',
      source: 'Sanger Institute',
      lat: -1.0,
      lng: -77.6,
      genus: 'Godyris',
      scientific_name: 'Godyris dircenna',
      subspecies: 'Godyris dircenna',
      subspecies_original: 'dircenna',
      taxon_rank: 'SPECIES',
    },
    {
      id: 'CAM000001',
      source: 'Sanger Institute',
      lat: -1.0,
      lng: -77.6,
      genus: 'Mechanitis',
      scientific_name: 'Mechanitis polymnia',
      subspecies: 'casabranca',
      taxon_rank: 'SUBSPECIES',
    },
  ]
  const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  app.mount(host)
  try {
    await nextTick()
    const rows = [...host.querySelectorAll('tbody tr')]
    const camRow = rows.find(tr => tr.textContent.includes('CAM070560'))
    const sspCell = camRow.querySelector('td.cell-subspecies')
    expect(sspCell.textContent).toContain('—')
    expect(sspCell.textContent).not.toContain('Godyris dircenna')

    // Filtering Subspecies column by "Godyris" must NOT match the sentinel row
    host.querySelector('[title="Toggle column filters"]').click()
    await nextTick()
    const sspInput = host.querySelector('input[aria-label="Filter Subspecies"]')
    sspInput.value = 'Godyris'
    sspInput.dispatchEvent(new Event('input'))
    await nextTick()
    expect(host.querySelector('.record-count strong').textContent).toBe('0')

    sspInput.value = ''
    sspInput.dispatchEvent(new Event('input'))
    await nextTick()

    // Records CSV export emits empty string for CAM070560 subspecies
    host.querySelector('.table-toolbar__export').click()
    await nextTick()
    const csvLines = (await blob.mock.calls[0][0].text()).split('\r\n')
    const headers = csvLines[0].split(',')
    const sspIdx = headers.indexOf('Subspecies')
    const camLine = csvLines.find(line => line.includes('CAM070560'))
    expect(camLine.split(',')[sspIdx]).toBe('')
  } finally {
    app.unmount()
  }
})
