import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fetchLocal } from '../connectivity'

function makeFakeCaches(initial = {}) {
  const stores = new Map()
  const keyOf = req => {
    const raw = typeof req === 'string' ? req : req.url
    try { return new URL(raw, 'https://atlas.test/ithomiini_maps/').pathname } catch { return raw }
  }
  const open = async name => {
    if (!stores.has(name)) stores.set(name, new Map())
    const map = stores.get(name)
    return {
      async match(req) { return map.get(keyOf(req)) || undefined },
      async put(req, res) { map.set(keyOf(req), res) },
      async delete(req) { return map.delete(keyOf(req)) },
      async keys() { return [...map.keys()].map(p => ({ url: `https://atlas.test${p}` })) },
    }
  }
  for (const [name, entries] of Object.entries(initial)) {
    const map = new Map()
    for (const [k, body] of Object.entries(entries)) {
      map.set(keyOf(k), new Response(body))
    }
    stores.set(name, map)
  }
  return {
    stores,
    open,
    async keys() { return [...stores.keys()] },
    async delete(name) { return stores.delete(name) },
    async match(req) {
      // Mirrors browser caches.match insertion-order lookup (oldest cache first).
      for (const map of stores.values()) {
        const hit = map.get(keyOf(req))
        if (hit) return hit
      }
      return undefined
    },
  }
}

describe('connectivity offline cache resolution & sw activate pruning', () => {
  const originalCaches = globalThis.caches
  const originalOnLine = Object.getOwnPropertyDescriptor(navigator, 'onLine')

  afterEach(() => {
    globalThis.caches = originalCaches
    if (originalOnLine) Object.defineProperty(navigator, 'onLine', originalOnLine)
    else delete navigator.onLine
    vi.restoreAllMocks()
  })

  it('fetchLocal prefers the most recently activated shell cache over an older retained shell', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    globalThis.caches = makeFakeCaches({
      'wings-atlas-shell-oldbuild': {
        './__activated__': '1000',
        '/ithomiini_maps/data/host_plants/host_plant_associations.json': JSON.stringify({ version: 'old' }),
      },
      'wings-atlas-shell-newbuild': {
        './__activated__': '2000',
        '/ithomiini_maps/data/host_plants/host_plant_associations.json': JSON.stringify({ version: 'new' }),
      },
    })

    const res = await fetchLocal('/ithomiini_maps/data/host_plants/host_plant_associations.json')
    expect(await res.json()).toEqual({ version: 'new' })
  })

  it('sw.js activate prunes mutable JSON/HTML from the retained previous shell while keeping hashed assets', async () => {
    const swSrc = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8')
      .replace('__BUILD_HASH__', 'newbuild1234')
      .replace("'__CRITICAL_SHELL_ASSETS__'", '[]')
    const fakeCaches = makeFakeCaches({
      'wings-atlas-shell-oldest0000': {
        './__activated__': '500',
        '/ithomiini_maps/assets/ancient-111.js': 'ancient',
      },
      'wings-atlas-shell-prev11111111': {
        './__activated__': '1000',
        '/ithomiini_maps/assets/OfflinePacksModal-abc123.js': 'lazy-chunk',
        '/ithomiini_maps/data/occurrences/sanger.abcdef012345.wbin.gz': 'hashed-data',
        '/ithomiini_maps/data/host_plants/host_plant_associations.json': JSON.stringify({ version: 'old' }),
        '/ithomiini_maps/data/data_manifest.json': JSON.stringify({ version: 'old' }),
        '/ithomiini_maps/index.html': 'old-html',
      },
      'wings-atlas-shell-newbuild1234': {
        '/ithomiini_maps/data/host_plants/host_plant_associations.json': JSON.stringify({ version: 'new' }),
      },
    })
    const listeners = {}
    const fakeSelf = {
      addEventListener(type, fn) { listeners[type] = fn },
      clients: { claim: vi.fn().mockResolvedValue(undefined) },
      skipWaiting: vi.fn(),
      location: { origin: 'https://atlas.test' },
    }
    const fn = new Function('self', 'caches', 'Response', 'Request', 'URL', swSrc)
    fn(fakeSelf, fakeCaches, Response, Request, URL)

    let pending
    listeners.activate({ waitUntil(p) { pending = p } })
    await pending

    // Oldest cache deleted completely.
    expect(fakeCaches.stores.has('wings-atlas-shell-oldest0000')).toBe(false)
    // Retained previous shell keeps hashed assets & __activated__, drops mutable unversioned files.
    const prev = fakeCaches.stores.get('wings-atlas-shell-prev11111111')
    expect(prev.has('/ithomiini_maps/assets/OfflinePacksModal-abc123.js')).toBe(true)
    expect(prev.has('/ithomiini_maps/data/occurrences/sanger.abcdef012345.wbin.gz')).toBe(true)
    expect(prev.has('/ithomiini_maps/__activated__')).toBe(true)
    expect(prev.has('/ithomiini_maps/data/host_plants/host_plant_associations.json')).toBe(false)
    expect(prev.has('/ithomiini_maps/data/data_manifest.json')).toBe(false)
    expect(prev.has('/ithomiini_maps/index.html')).toBe(false)

    // Even a plain insertion-order caches.match() now resolves the active shell's updated host associations!
    const matched = await fakeCaches.match('/ithomiini_maps/data/host_plants/host_plant_associations.json')
    expect(await matched.json()).toEqual({ version: 'new' })
  })
})
