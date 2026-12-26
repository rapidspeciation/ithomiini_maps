// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { createApp, h } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import HostPlantsLink from '../HostPlantsLink.vue'
import { useOfflinePacksStore } from '../../stores/offlinePacksStore'
import { buildGuideModel, shownHosts } from '../../utils/hostPlantGuide/guideModel'
import { DEFAULT_TIERS } from '../../utils/hostPlantTiers'

const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(done => setTimeout(done, 0)) }
const sample = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../__tests__/fixtures/hostPlantCore.sample.json'), 'utf8'))
const model = buildGuideModel(sample)
const hostsOf = (name, tiers) => shownHosts(model.butterflies.find(b => b.name === name), { tiers }).length
/** Only the records of one butterfly that are of one kind. */
const only = (name, key) => ({ ...sample, associations: sample.associations
  .filter(a => sample.butterflies[a.b].name === name && sample.evidence_tiers[a.t].key === key) })
const outside = vi.fn()
let app
async function mount(props, open, read = async () => sample) {
  app?.unmount()
  const pinia = createPinia()
  setActivePinia(pinia)
  useOfflinePacksStore().readHostPlantCore = vi.fn(read)
  app = createApp({ render: () => h('div', { onClick: outside }, [h(HostPlantsLink, props)]) }).use(pinia)
  if (open) app.provide('openHostPlants', open)
  const host = document.body.appendChild(document.createElement('div'))
  app.mount(host)
  await settle()
  return host.querySelector('button')
}
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

it('opens the host plants of its butterfly on every click, and nothing behind it', async () => {
  const open = vi.fn()
  const button = await mount({ butterfly: 'Mechanitis polymnia' }, open)
  expect(button.textContent).toContain(`Host plants (${hostsOf('Mechanitis polymnia', DEFAULT_TIERS)})`)
  button.click()
  button.click()
  expect(open.mock.calls).toEqual([['Mechanitis polymnia'], ['Mechanitis polymnia']])
  expect(outside).not.toHaveBeenCalled()
})

it('counts the evidence that is off at first only when a butterfly has no other', async () => {
  const core = only('Mechanitis menapis', 'captive_experimental')
  expect(core.associations.length).toBeGreaterThan(0)
  const button = await mount({ butterfly: 'Mechanitis menapis' }, vi.fn(), async () => core)
  expect(button.textContent).toContain(`Host plants (${shownHosts(buildGuideModel(core).butterflies[0], { tiers: ['captive_experimental'] }).length})`)
})

it('names the butterfly when only the icon is shown', async () => {
  const button = await mount({ butterfly: 'Pagyris euryanassa', iconOnly: true }, vi.fn())
  expect(button.textContent.trim()).toBe('')
  expect(button.getAttribute('aria-label')).toBe('4 host plants of Pagyris euryanassa')
})

it('is hidden without host records, without the view, and when the counts cannot be read', async () => {
  expect(await mount({ butterfly: 'Greta morgane' }, vi.fn())).toBeNull()
  expect(await mount({ butterfly: 'Mechanitis polymnia' }, null)).toBeNull()
  expect(await mount({ butterfly: 'Mechanitis polymnia' }, vi.fn(), async () => { throw new Error('offline') })).toBeNull()
})
