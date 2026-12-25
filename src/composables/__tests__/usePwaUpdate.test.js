// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive } from 'vue'

let pwa
beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
  pwa = await import('../usePwaUpdate')
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('registerAfterStartup', () => {
  const startup = () => reactive({ loading: true, sourceLoading: new Set() })

  it('waits for the first records and for the sources of a link', async () => {
    const dataset = startup()
    const register = vi.fn()
    pwa.registerAfterStartup(dataset, { register })
    dataset.sourceLoading.add('iNaturalist')
    dataset.loading = false
    await nextTick()
    expect(register).not.toHaveBeenCalled()
    dataset.sourceLoading.clear()
    await nextTick()
    expect(register).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60000)
    expect(register).toHaveBeenCalledTimes(1)
  })

  it('does not wait longer than its patience', () => {
    const register = vi.fn()
    pwa.registerAfterStartup(startup(), { register })
    vi.advanceTimersByTime(9999)
    expect(register).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(register).toHaveBeenCalledTimes(1)
  })
})

it('offers a reload when a part of an older version is gone, but not offline', () => {
  const { updateReady } = pwa.usePwaUpdate()
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  window.dispatchEvent(new Event('vite:preloadError'))
  expect(updateReady.value).toBe(false)
  onLine.mockReturnValue(true)
  window.dispatchEvent(new Event('vite:preloadError'))
  expect(updateReady.value).toBe(true)
})

describe('checkShell', () => {
  function browser({ active, kept }) {
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistration: async () => ({ active }) } })
    vi.stubGlobal('caches', { match: async () => kept })
  }
  it.each([
    ['ready with a worker and its files', { active: {}, kept: {} }, 'ready'],
    ['unavailable when the browser dropped the files', { active: {}, kept: undefined }, 'unavailable'],
    ['still preparing while the worker installs', { active: null, kept: {} }, 'preparing'],
  ])('is %s', async (_, state, expected) => {
    browser(state)
    pwa.shellStatus.value = 'preparing'
    await pwa.checkShell()
    expect(pwa.shellStatus.value).toBe(expected)
  })
  it('stays unavailable without a secure page', async () => {
    vi.stubGlobal('isSecureContext', false)
    pwa.shellStatus.value = 'unavailable'
    await pwa.checkShell()
    expect(pwa.shellStatus.value).toBe('unavailable')
  })
})

describe('sw.js', () => {
  /** Runs one build's worker over shared caches, as a browser would. */
  function worker(build, stores, network) {
    const on = {}
    const key = request => new URL(request.url || request, 'https://atlas.test/maps/').href
    const caches = {
      keys: async () => [...stores.keys()],
      delete: async name => stores.delete(name),
      open: async name => {
        if (!stores.has(name)) stores.set(name, new Map())
        const files = stores.get(name)
        return {
          match: async request => files.get(key(request))?.clone(),
          put: async (request, response) => { files.set(key(request), response) },
          keys: async () => [...files.keys()].map(url => ({ url })),
          delete: async request => files.delete(key(request)),
        }
      },
    }
    const source = readFileSync('public/sw.js', 'utf8').replace("'__CRITICAL_SHELL_ASSETS__'", JSON.stringify(['./', `./assets/chunk-${build}.js`]))
      .replace('__BUILD_HASH__', build)
    const self = { addEventListener: (name, run) => { on[name] = run }, clients: { claim: async () => {} }, location: { href: 'https://atlas.test/maps/sw.js', origin: 'https://atlas.test' } }
    class Request { constructor(url, init) { Object.assign(this, { url, ...init }) } }
    new Function('self', 'caches', 'fetch', 'Request', source)(self, caches, network, Request)
    const run = async (name, event = {}) => {
      let result
      on[name]({ ...event, waitUntil: promise => { result = promise }, respondWith: promise => { result = promise } })
      return result
    }
    return { run, get: path => run('fetch', { request: { url: `https://atlas.test/maps/${path}`, method: 'GET', headers: new Headers(), mode: 'cors' } }) }
  }

  it('keeps the last build in charge for open tabs, and reuses the hashed files the page has loaded', async () => {
    vi.useRealTimers()
    const stores = new Map()
    const shells = () => [...stores.keys()].filter(name => name.startsWith('wings-atlas-shell-'))
    const network = vi.fn(async request => new Response(`file ${request.url}`))
    const install = async build => { const sw = worker(build, stores, network); await sw.run('install'); return sw }
    await (await install('a')).run('activate')
    expect(network.mock.calls.map(([request]) => [request.url, request.cache])).toEqual([['./', 'reload'], ['./assets/chunk-a.js', 'default']])
    await install('b') // waits, and is replaced before any tab runs it
    const c = await install('c')
    await c.run('activate')
    expect(shells()).toEqual(['wings-atlas-shell-a', 'wings-atlas-shell-c'])
    network.mockClear()
    expect(await (await c.get('assets/chunk-a.js')).text()).toBe('file ./assets/chunk-a.js')
    expect(network).not.toHaveBeenCalled()
    await new Promise(resolve => setTimeout(resolve, 2))
    await (await install('d')).run('activate')
    expect(shells()).toEqual(['wings-atlas-shell-c', 'wings-atlas-shell-d'])
  })
})
