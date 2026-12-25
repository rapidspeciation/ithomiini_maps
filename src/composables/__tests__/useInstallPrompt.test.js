import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const IPHONE_CHROME = IPHONE.replace('Version/18.1', 'CriOS/131.0.0.0')
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'

let app, listeners
// The composable listens on the window for good, so each test's copy is taken off it afterwards.
beforeEach(() => {
  listeners = []
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((...args) => { listeners.push(args); add(...args) })
})
afterEach(() => {
  app?.unmount()
  app = null
  for (const args of listeners) window.removeEventListener(...args)
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** The composable and its button as a page of this browser would start them. */
async function open({ userAgent = CHROME, standalone = false } = {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: standalone && query.includes('standalone') }))
  vi.resetModules()
  const { useInstallPrompt, detectIosSafari } = await import('../useInstallPrompt')
  const { default: InstallButton } = await import('../../components/InstallButton.vue')
  const host = document.body.appendChild(document.createElement('div'))
  app = createApp(InstallButton)
  app.mount(host)
  return { ...useInstallPrompt(), detectIosSafari, button: () => host.querySelector('button') }
}

async function offerInstall(outcome = 'accepted') {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: vi.fn(async () => {}), userChoice: Promise.resolve({ outcome }) })
  window.dispatchEvent(event)
  await nextTick()
  return event
}

describe('install button', () => {
  it('is hidden where the browser cannot install the app', async () => {
    const page = await open()
    expect(page.canInstall.value).toBe(false)
    expect(page.button()).toBeNull()
    expect(await page.install()).toBe('unavailable')
  })

  it('is hidden in the installed app, also when the browser offers again', async () => {
    const page = await open({ standalone: true })
    await offerInstall()
    expect(page.isStandalone.value).toBe(true)
    expect(page.button()).toBeNull()
  })

  it('appears with beforeinstallprompt, keeps the browser banner away and asks only on a press', async () => {
    const page = await open()
    const event = await offerInstall('dismissed')
    expect(event.defaultPrevented).toBe(true)
    expect(page.button().textContent).toContain('Install')
    expect(event.prompt).not.toHaveBeenCalled()
    page.button().click()
    await nextTick()
    expect(event.prompt).toHaveBeenCalledTimes(1)
    // The event works once: the button waits for the browser's next offer.
    expect(page.button()).toBeNull()
    await offerInstall()
    expect(page.button()).not.toBeNull()
  })

  it('returns what the visitor chose', async () => {
    const page = await open()
    await offerInstall('dismissed')
    expect(await page.install()).toBe('dismissed')
    await offerInstall('accepted')
    expect(await page.install()).toBe('accepted')
  })

  it('goes away once the app is installed', async () => {
    const page = await open()
    await offerInstall()
    window.dispatchEvent(new Event('appinstalled'))
    await nextTick()
    expect(page.canPromptNative.value).toBe(false)
    expect(page.isStandalone.value).toBe(true)
    expect(page.button()).toBeNull()
  })

  it('opens the steps for the Home Screen in Safari on an iPhone', async () => {
    const page = await open({ userAgent: IPHONE })
    expect(page.isIosSafari.value).toBe(true)
    expect(page.button()).not.toBeNull()
    expect(page.showIosSheet.value).toBe(false)
    page.button().click()
    expect(page.showIosSheet.value).toBe(true)
    window.dispatchEvent(new Event('appinstalled'))
    expect(page.showIosSheet.value).toBe(false)
  })

  it('knows iPads that present themselves as a Mac, and leaves out other browsers', async () => {
    const { detectIosSafari } = await open()
    expect(detectIosSafari({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true)
    expect(detectIosSafari({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false)
    expect(detectIosSafari({ userAgent: IPHONE_CHROME })).toBe(false)
    expect(detectIosSafari({ userAgent: CHROME })).toBe(false)
  })
})
