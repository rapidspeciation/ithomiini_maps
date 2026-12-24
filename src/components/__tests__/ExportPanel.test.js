// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import ExportPanel from '../ExportPanel.vue'

const { metadata } = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/data/host_plants/host_plant_layers_manifest.json'), 'utf8'))
const host = document.createElement('div')
let app

function mount(initialTab, manifestMetadata = metadata) {
  const fetch = vi.fn(async url => ({
    ok: true,
    json: async () => (String(url).endsWith('host_plant_layers_manifest.json')
      ? { metadata: manifestMetadata, taxa: [] }
      : { associations: [{ id: 'one' }] }),
  }))
  vi.stubGlobal('fetch', fetch)
  app = createApp(ExportPanel, { initialTab }).use(createPinia())
  app.mount(host)
  return fetch
}
const section = () => host.querySelector('.host-plant-citation-section')

afterEach(() => {
  app.unmount()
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
