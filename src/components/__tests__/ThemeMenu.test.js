// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import ThemeMenu from '../ThemeMenu.vue'
import { useThemeStore } from '../../stores/theme'

const mounted = []
afterEach(() => {
  for (const { app, host } of mounted.splice(0)) {
    app.unmount()
    host.remove()
  }
})
beforeEach(() => {
  localStorage.clear()
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
})

function mountMenu(variant = 'table') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(() => h(ThemeMenu, { variant })).use(pinia)
  app.mount(host)
  mounted.push({ app, host })
  return { host, store: useThemeStore(pinia) }
}

describe('ThemeMenu', () => {
  it('opens preset menu, applies selected theme, and closes after selection', async () => {
    const { host, store } = mountMenu('table')
    const trigger = host.querySelector('.theme-menu-trigger')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('Emerald')
    expect(host.querySelector('.theme-menu-panel')).toBeNull()

    trigger.click()
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const options = [...host.querySelectorAll('[role="menuitemradio"]')]
    expect(options.length).toBeGreaterThanOrEqual(5)

    const oceanBtn = options.find(btn => btn.textContent.trim() === 'Ocean')
    expect(oceanBtn).toBeTruthy()
    oceanBtn.click()
    await nextTick()

    expect(store.currentTheme).toBe('ocean')
    expect(trigger.textContent).toContain('Ocean')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('shows system-theme reset button in map variant when a manual mode was chosen', async () => {
    const { host, store } = mountMenu('map')
    store.setMode('dark')
    host.querySelector('.theme-menu-trigger').click()
    await nextTick()

    const systemBtn = host.querySelector('[data-theme-system]')
    expect(systemBtn).toBeTruthy()
    systemBtn.click()
    await nextTick()
    expect(store.modePref).toBe('system')
  })
})
