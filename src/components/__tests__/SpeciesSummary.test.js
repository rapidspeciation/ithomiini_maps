// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it } from 'vitest'
import { createApp } from 'vue'
import SpeciesSummary from '../SpeciesSummary.vue'
import { useDataStore } from '../../stores/data'
import { useDatasetStore } from '../../stores/datasetStore'

let app
afterEach(() => app.unmount())

function summary(species, tribe, rings) {
  const pinia = createPinia()
  setActivePinia(pinia)
  useDatasetStore().allFeatures = rings.map((mimicry_ring, id) =>
    ({ id: `${id}`, scientific_name: species, tribe, source: 'Sanger Institute', mimicry_ring, lat: 0, lng: -77 }))
  useDataStore().filters.species = [species]
  const host = document.createElement('div')
  app = createApp(SpeciesSummary).use(pinia)
  app.mount(host)
  return [...host.querySelectorAll('p')].map(p => p.textContent.trim()).find(text => text.includes('mimicry'))
}

it.each([
  ['Heliconius erato', 'Heliconiini', ['Phyllis', 'Hydara', 'Phyllis', 'Unknown'], '2 mimicry rings'],
  ['Mechanitis polymnia', 'Ithomiini', ['Hermias'], '1 mimicry ring'],
  ['Heliconius nattereri', 'Heliconiini', ['Sex-dependent'], undefined],
])('counts the rings of %s without crediting one source', (species, tribe, rings, text) => {
  expect(summary(species, tribe, rings)).toBe(text)
})
