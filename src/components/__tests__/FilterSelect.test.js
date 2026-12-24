// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import FilterSelect from '../FilterSelect.vue'

const mounted = []
afterEach(() => { for (const { app, host } of mounted.splice(0)) { app.unmount(); host.remove() } })

function mount(props) {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(FilterSelect, props).use(createPinia())
  app.mount(host)
  mounted.push({ app, host })
  return host
}
const text = element => element?.textContent.replace(/\s+/g, ' ').trim()

it('marks a genus on its chip and in the list, and leaves a species unmarked', async () => {
  const genus = { value: 'genus_solanum', label: 'Solanum', tagBadge: 63970, tagRank: 'genus', badges: [{ key: 'genus', label: 'Genus only' }] }
  const species = { value: 'species_solanum_torvum', label: 'Solanum torvum', tagBadge: 2000, tagRank: null, badges: [] }
  const host = mount({ modelValue: [genus, species], options: [genus, species], multiple: true })
  await nextTick()
  const chips = [...host.querySelectorAll('.custom-filter-tag')]
    .map(chip => ['.tag-label', '.tag-rank', '.tag-count'].map(part => text(chip.querySelector(part))))
  expect(chips).toEqual([['Solanum', '· genus', '63,970'], ['Solanum torvum', undefined, '2,000']])
  host.querySelector('.multiselect').dispatchEvent(new Event('focus'))
  await nextTick()
  expect([...host.querySelectorAll('.option-badge-genus')].map(text)).toEqual(['Genus only'])
})
