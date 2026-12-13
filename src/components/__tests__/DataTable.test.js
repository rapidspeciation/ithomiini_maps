// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import DataTable from '../DataTable.vue'
import { useDatasetStore } from '../../stores/datasetStore'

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
