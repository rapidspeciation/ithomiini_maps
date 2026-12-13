// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import { useDataStore } from '../../stores/data'
import { useDatasetStore } from '../../stores/datasetStore'
import { searchWithView } from '../../utils/viewParam'
import SequencingTracker from '../SequencingTracker.vue'

it('preserves filters in tracker links and returns to the map', () => {
  expect(searchWithView('?source=dore', 'sequencing')).toBe('?source=dore&view=sequencing')
  expect(searchWithView('?source=dore&view=sequencing', 'map')).toBe('?source=dore')
})

it('shows all Sanger evidence only and links the exact positive specimen', async () => {
  const pinia = createPinia()
  const app = createApp(SequencingTracker).use(pinia)
  const confirmed = {
    id: 'CAM070466', source: 'Sanger Institute', scientific_name: 'Mechanitis messenoides',
    sequencing_tolid: 'ilMecMess1', sequencing_status: 'Sequenced',
    sequencing_url: 'https://tolqc.cog.sanger.ac.uk/meier/insects/Mechanitis_messenoides/',
  }
  useDatasetStore(pinia).allFeatures = [confirmed, { ...confirmed, source: 'Dore et al. (2022)' },
    { ...confirmed, id: 'CAM000002', sequencing_status: 'Manifest only' }]
  const store = useDataStore(pinia)
  store.basemap = 'watercolor'
  store.setColorBy('genus')
  store.filters.mimicry = ['Sex-dependent']
  const host = document.createElement('div')
  app.mount(host)
  try {
    expect([...host.querySelectorAll('.counts strong')].map(e => e.textContent)).toEqual(['1', '1', '0', '0'])
    const link = new URLSearchParams(host.querySelector('.counts a').getAttribute('href'))
    expect(Object.fromEntries(link)).toEqual({ status: 'Sequenced', style: 'watercolor', color_by: 'genus' })
    expect(host.querySelector('a[href^="?cam=CAM070466&"]')).toBeTruthy()
    expect(host.querySelector('table[aria-label="Confirmed specimens"] a[target]').href).toBe(confirmed.sequencing_url)
    const input = host.querySelector('input')
    input.value = 'CAM000002'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    expect(host.textContent).toContain('No matches')
  } finally {
    app.unmount()
  }
})
