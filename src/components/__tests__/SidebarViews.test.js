// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { createApp, h, nextTick, reactive } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import Sidebar from '../Sidebar.vue'
import { useDataStore } from '../../stores/data'

let app
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))) })
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it.each([false, true])('has a Plants button that opens the host plants and shows when they are open (phone menu: %s)', async compact => {
  const onSetView = vi.fn()
  const props = reactive({ currentView: 'map', compact, onSetView })
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp({ render: () => h(Sidebar, props) }).use(pinia)
  app.config.warnHandler = () => {}
  app.mount(document.body.appendChild(document.createElement('div')))
  await nextTick()
  const button = document.querySelector('button[aria-label="Host Plants"]')
  expect(button.textContent.trim()).toBe('Plants')
  expect(button.getAttribute('aria-pressed')).toBe('false')
  button.click()
  expect(onSetView).toHaveBeenCalledWith('hostplants')
  props.currentView = 'hostplants'
  await nextTick()
  expect(button.getAttribute('aria-pressed')).toBe('true')
})

it('hides the map count and filters only while the host plants are open', async () => {
  const props = reactive({ currentView: 'map' })
  const pinia = createPinia()
  setActivePinia(pinia)
  useDataStore().boundingBox = { west: -80, south: -5, east: -70, north: 5 }
  app = createApp({ render: () => h(Sidebar, props) }).use(pinia)
  app.config.warnHandler = () => {}
  app.mount(document.body.appendChild(document.createElement('div')))
  const shown = async view => {
    props.currentView = view
    await nextTick()
    return [...document.querySelectorAll('.record-count, .bbox-indicator, .filter-section:not(.remember-settings)')].filter(el => el.style.display !== 'none').length
  }
  for (const view of ['map', 'table', 'sequencing']) expect(await shown(view)).toBeGreaterThan(4)
  expect(await shown('hostplants')).toBe(0)
  for (const kept of ['.view-toggle', '.quick-actions', '.remember-settings', '.sidebar-footer']) expect(document.querySelector(kept)).not.toBeNull()
  expect(await shown('map')).toBeGreaterThan(4)
})

it('shows the Tribe filter only when a tribe is set from outside, and clears it there', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useDataStore()
  app = createApp({ render: () => h(Sidebar, { currentView: 'map' }) }).use(pinia)
  app.config.warnHandler = () => {}
  app.mount(document.body.appendChild(document.createElement('div')))
  const tribeTag = () => [...document.querySelectorAll('.custom-filter-tag')].find(tag => tag.textContent.includes('Other Meier Group taxa'))
  expect(document.querySelector('[role="group"][aria-label="Tribe"]')).toBeNull()
  expect(tribeTag()).toBeUndefined()
  store.filters.tribe = ['Other Sanger taxa']
  await nextTick()
  tribeTag().querySelector('.multiselect__tag-icon').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  await nextTick()
  expect(store.filters.tribe).toEqual([])
})
