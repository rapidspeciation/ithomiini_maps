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
  it.each(['table', 'map'])('uses a disclosure group with aria-pressed and restores focus on selection (%s)', async (variant) => {
    const { host, store } = mountMenu(variant)
    const trigger = host.querySelector('.theme-menu-trigger')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-controls')).toBeTruthy()
    expect(trigger.textContent).toContain('Emerald')

    trigger.click()
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    const panel = host.querySelector(`#${trigger.getAttribute('aria-controls')}`)
    expect(panel).toBeTruthy()
    expect(panel.getAttribute('role')).toBe('group')
    expect(host.querySelector('[role="menu"], [role="menuitemradio"]')).toBeNull()

    const options = [...host.querySelectorAll('.theme-menu-option')]
    expect(options.length).toBeGreaterThanOrEqual(5)
    expect(options.find(btn => btn.textContent.trim() === 'Emerald').getAttribute('aria-pressed')).toBe('true')

    const oceanBtn = options.find(btn => btn.textContent.trim() === 'Ocean')
    oceanBtn.focus()
    oceanBtn.click()
    await nextTick()

    expect(store.currentTheme).toBe('ocean')
    expect(trigger.textContent).toContain('Ocean')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
  })

  it('closes on Escape (even when focus is outside root) and returns focus to trigger', async () => {
    const { host } = mountMenu('table')
    const trigger = host.querySelector('.theme-menu-trigger')
    trigger.click()
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()

    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
  })

  it('closes on focusout and outside click without stealing focus from the external target', async () => {
    const { host } = mountMenu('map')
    const outsideBtn = document.createElement('button')
    outsideBtn.type = 'button'
    outsideBtn.textContent = 'Outside'
    host.append(outsideBtn)

    const trigger = host.querySelector('.theme-menu-trigger')
    trigger.click()
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // Moving focus to an external button closes the panel without pulling focus back
    outsideBtn.focus()
    host.querySelector('.theme-menu-root').dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: outsideBtn })
    )
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(outsideBtn)

    // Reopen and verify outside pointer click closes without stealing focus
    trigger.click()
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    // VueUse's onClickOutside clears its same-tick click guard on the next macrotask
    await new Promise(resolve => setTimeout(resolve, 0))
    outsideBtn.focus()
    outsideBtn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    outsideBtn.click()
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(outsideBtn)
  })

  it('shows system-theme reset button when a manual mode was chosen', async () => {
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
