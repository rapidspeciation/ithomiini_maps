// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import DataTable from '../DataTable.vue'
import { useDatasetStore } from '../../stores/datasetStore'

afterEach(() => {
  vi.restoreAllMocks()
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

it('sorts species via shared useTableSort, paginates records, and exports filtered CSV', async () => {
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

    host.querySelector('button[aria-label="Next page"]').click()
    await nextTick()
    expect(host.querySelector('.page-info').textContent.trim()).toBe('Page 2 of 2')
    expect(host.querySelectorAll('tbody tr')).toHaveLength(6)

    // Switch to Species tab and sort by Records count descending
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

    // Export CSV via shared TableToolbar button
    const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv')
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    host.querySelector('.table-export-btn').click()
    await nextTick()
    expect(download.mock.instances[0].download).toMatch(/^ithomiini_species_goat_.*\.csv$/)
    expect(await blob.mock.calls[0][0].text()).toContain('Greta oto,30')
  } finally {
    app.unmount()
  }
})
