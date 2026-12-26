// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { createApp, h, nextTick, reactive } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import Sidebar from '../Sidebar.vue'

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
