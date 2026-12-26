// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { createApp } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import OfflinePacksModal from '../OfflinePacksModal.vue'
import { useOfflinePacksStore } from '../../stores/offlinePacksStore'

// The host-plant pack as build_compact_data.py writes it.
const PACK = {
  id: 'host-plants-guide', tier: 'hostplants', name: 'Host-plant guide & photos', description: 'Host plants of 193 butterflies.',
  record_count: 0, download_bytes: 10146340, installed_bytes: 11799923, includes: [],
  files: [
    { id: 'hostplant_guide_core', kind: 'hostplant-core', url: 'data/packs/core.json.gz', bytes: 272180, host_record_count: 2546 },
    { id: 'hostplant_thumbs', kind: 'hostplant-thumbs', url: 'data/packs/thumbs.himg', bytes: 9874160, photo_count: 481 },
  ],
}
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(done => setTimeout(done, 0)) }
let app
beforeEach(() => {
  vi.stubGlobal('caches', { open: async () => ({ match: async () => undefined, keys: async () => [] }) })
  vi.stubGlobal('fetch', vi.fn(async url => ({
    ok: String(url).includes('offline_packs.json'), status: 200, json: async () => ({ version: 1, packs: [PACK] }),
  })))
})
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('offers the host-plant pack in its own group, with what it holds', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useOfflinePacksStore()
  store.install = vi.fn(async () => {})
  app = createApp(OfflinePacksModal).use(pinia)
  app.mount(document.body.appendChild(document.createElement('div')))
  await settle()
  const pack = document.querySelector('.tier-hostplants')
  expect(pack).not.toBeNull()
  expect(document.body.textContent).toContain('Host plants')
  expect(pack.textContent).toContain('2,546 host records')
  expect(pack.textContent).toContain('481 photos')
  expect(pack.textContent).not.toMatch(/\b0 records/)
  const download = [...pack.querySelectorAll('button')].find(button => /download/i.test(`${button.textContent} ${button.getAttribute('aria-label')}`))
  download.click()
  await settle()
  expect(store.install).toHaveBeenCalledWith('host-plants-guide')
})
