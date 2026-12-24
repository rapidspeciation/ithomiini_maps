// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import PlantPopup from '../PlantPopup.vue'

const mounted = []
afterEach(() => { for (const { app, host } of mounted.splice(0)) { app.unmount(); host.remove() } })

function mount(props) {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(PlantPopup, props).use(createPinia())
  app.mount(host)
  mounted.push({ app, host })
  return host
}
const text = element => element?.textContent.replace(/\s+/g, ' ').trim()

const popup = (taxon, species) => mount({
  coordinates: { lat: -1, lng: -78 }, occurrence: { gbifID: '1', species }, taxon,
})

it('names the genus first and says the clicked species may not be a host of the chosen butterfly', async () => {
  const host = popup({ rank: 'genus', canonical_name: 'Solanum', occurrence_mode: 'points_of_named_species' }, 'Solanum torvum')
  await nextTick()
  expect(text(host.querySelector('.host-name'))).toBe('Solanum')
  expect(text(host.querySelector('.genus-only-badge'))).toBe('Genus only')
  expect(text(host.querySelector('.genus-record'))).toBe('This record: Solanum torvum')
  expect(text(host.querySelector('.genus-note'))).toBe('The source names only the genus. This map shows Solanum species recorded as hosts of any butterfly in the atlas, so this species may not be a host of the butterfly you selected.')
})

it('says that a whole-genus map shows the whole genus', async () => {
  const host = popup({ rank: 'genus', canonical_name: 'Echites', occurrence_mode: 'chunked_refs' }, 'Echites umbellatus')
  await nextTick()
  expect(text(host.querySelector('.genus-note'))).toBe('The source names only the genus. This map shows records from the whole genus.')
})

it('leaves a species popup as it was', async () => {
  const host = popup({ rank: 'species', canonical_name: 'Solanum torvum', occurrence_mode: 'chunked_refs' }, 'Solanum torvum')
  await nextTick()
  expect(text(host.querySelector('.taxonomy-display'))).toBe('Solanum torvum')
  expect(text(host.querySelector('.taxonomy-section .section-label'))).toBe('Host species')
  expect(host.querySelector('.genus-only-badge, .genus-record, .genus-note')).toBeNull()
})
