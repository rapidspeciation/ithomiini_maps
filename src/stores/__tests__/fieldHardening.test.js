// @vitest-environment happy-dom
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync, gzipSync, strToU8 } from 'fflate'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'
import { useHostPlantThumbs } from '../../composables/useHostPlantThumbs'
import { PACKS_CACHE, useOfflinePacksStore } from '../offlinePacksStore'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const buffer = bytes => bytes.slice().buffer

function encodeTinyWbinGz(id = 'r1') {
  const rows = [
    { id, scientific_name: 'Ithomia agnosia', tribe: 'Ithomiini', source: 'iNaturalist', country: 'Ecuador', lat: -0.5, lng: -78.1 },
  ]
  const code = 'import json, sys, base64; sys.path.insert(0, "."); from scripts.wbin_codec import encode_wbin_gz; '
    + 'print(base64.b64encode(encode_wbin_gz(json.load(sys.stdin))).decode())'
  const b64 = execFileSync('python3', ['-c', code], { input: JSON.stringify(rows), encoding: 'utf8' }).trim()
  return new Uint8Array(Buffer.from(b64, 'base64'))
}

/** A host-plant photo file: "HIMG", the header's length, the JSON header, the images. It is not gzipped. */
function encodeTinyHimg(image) {
  const header = strToU8(JSON.stringify({ version: 1, entries: { species_a: { offset: 0, length: image.length, creator: 'Ana' } } }))
  const out = new Uint8Array(8 + header.length + image.length)
  out.set(strToU8('HIMG'))
  new DataView(out.buffer).setUint32(4, header.length, true)
  out.set(header, 8)
  out.set(image, 8 + header.length)
  return out
}

const CORE_URL = 'data/packs/hostplant_guide_core.0123456789ab.json.gz'
const HIMG_URL = 'data/packs/hostplant_thumbs.ba9876543210.himg'
const WBIN_URL = 'data/packs/region_ecuador.a.wbin.gz'

const absolute = url => new URL(url, location.href).href
class FakeCache {
  entries = new Map()
  async match(url) { return this.entries.get(absolute(url))?.clone() }
  async put(url, response) { this.entries.set(absolute(url), response) }
  async delete(url) { return this.entries.delete(absolute(url)) }
  async keys() { return [...this.entries.keys()].map(url => ({ url })) }
}

describe('field low-memory & cache-integrity hardening', () => {
  let cache, server, packs, wbinBytes, andesBytes, jsonGzBytes, coreBytes, himgBytes

  beforeEach(async () => {
    localStorage.clear()
    cache = new FakeCache()
    wbinBytes = encodeTinyWbinGz('ec1')
    andesBytes = encodeTinyWbinGz('an1')
    jsonGzBytes = gzipSync(strToU8(JSON.stringify({ N00_W077: { taxa: ['a'], rows: [] } })))
    coreBytes = gzipSync(strToU8(JSON.stringify({ schema_version: '2.0.0', plants: ['Datura stramonium'] })))
    himgBytes = encodeTinyHimg(new Uint8Array([1, 2, 3, 4, 5]))
    const coreRaw = gunzipSync(coreBytes)
    const wbinRaw = gunzipSync(wbinBytes)
    const andesRaw = gunzipSync(andesBytes)
    const jsonRaw = gunzipSync(jsonGzBytes)

    const catalog = {
      version: 1,
      packs: [
        {
          id: 'region-ecuador',
          tier: 'regional',
          title: 'Ecuador',
          download_bytes: wbinBytes.length + jsonGzBytes.length,
          files: [
            {
              id: 'region_ecuador',
              kind: 'regional-occurrences',
              url: 'data/packs/region_ecuador.a.wbin.gz',
              download_bytes: wbinBytes.length,
              raw_bytes: wbinRaw.length,
              raw_sha256: sha256(wbinRaw),
              countries: ['Ecuador'],
              record_count: 1,
              record_counts: [{ tribe: 'Ithomiini', source: 'iNaturalist', count: 1 }],
            },
            {
              id: 'area_cells_ecuador',
              kind: 'area-cells',
              url: 'data/packs/area_cells_ecuador.a.json.gz',
              download_bytes: jsonGzBytes.length,
              raw_bytes: jsonRaw.length,
              raw_sha256: sha256(jsonRaw),
            },
          ],
        },
        {
          id: 'region-tropical-andes',
          tier: 'regional',
          title: 'Tropical Andes',
          download_bytes: andesBytes.length,
          files: [
            {
              id: 'region_tropical_andes',
              kind: 'regional-occurrences',
              url: 'data/packs/region_tropical_andes.a.wbin.gz',
              download_bytes: andesBytes.length,
              raw_bytes: andesRaw.length,
              raw_sha256: sha256(andesRaw),
              countries: ['Ecuador', 'Peru'],
              record_count: 1,
              record_counts: [{ tribe: 'Ithomiini', source: 'iNaturalist', count: 1 }],
            },
          ],
        },
        {
          id: 'host-plants-guide',
          tier: 'guide',
          title: 'Host plants',
          download_bytes: coreBytes.length + himgBytes.length,
          files: [
            { id: 'hostplant_guide_core', kind: 'hostplant-core', url: CORE_URL, download_bytes: coreBytes.length, raw_bytes: coreRaw.length, raw_sha256: sha256(coreRaw) },
            { id: 'hostplant_thumbs', kind: 'hostplant-thumbs', url: HIMG_URL, download_bytes: himgBytes.length, raw_bytes: himgBytes.length, raw_sha256: sha256(himgBytes) },
          ],
        },
      ],
    }

    server = {
      'data/offline_packs.json': strToU8(JSON.stringify(catalog)),
      'data/packs/region_ecuador.a.wbin.gz': wbinBytes,
      'data/packs/area_cells_ecuador.a.json.gz': jsonGzBytes,
      'data/packs/region_tropical_andes.a.wbin.gz': andesBytes,
      [CORE_URL]: coreBytes,
      [HIMG_URL]: himgBytes,
    }

    vi.stubGlobal('caches', {
      open: async name => { expect(name).toBe(PACKS_CACHE); return cache },
      match: async url => cache.match(url),
    })
    vi.stubGlobal('fetch', vi.fn(async url => {
      const path = String(url).replace(/^\//, '')
      const body = server[path]
      return body ? new Response(buffer(body)) : new Response('', { status: 404 })
    }))

    setActivePinia(createPinia())
    packs = useOfflinePacksStore()
    await packs.loadCatalog()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('detects and heals an untagged corrupted cached .wbin.gz entry during pack install', async () => {
    const targetUrl = '/data/packs/region_ecuador.a.wbin.gz'
    await cache.put(targetUrl, new Response(new Uint8Array([0x1f, 0x8b, 0, 0, 0]), { status: 200 }))
    await packs.refreshCached()

    expect(await packs.install('region-ecuador')).toBe(true)
    const repaired = await cache.match(targetUrl)
    expect((await repaired.arrayBuffer()).byteLength).toBe(wbinBytes.length)
    expect(repaired.headers.get('x-raw-sha256')).toBeTruthy()
  })

  const stored = async url => new Uint8Array(await (await cache.match(`/${url}`)).arrayBuffer())
  const asked = () => fetch.mock.calls.map(([url, init]) => [String(url).replace(/^\//, ''), init?.cache])

  const DAMAGE = {
    'cut short': bytes => bytes.slice(0, -3),
    'changed in one byte': bytes => { const out = bytes.slice(); out[out.length - 9] ^= 1; return out },
    'replaced by a page': () => strToU8('<!doctype html><title>404</title>'),
    'emptied': () => new Uint8Array(0),
  }
  const FILES = [['region-ecuador', WBIN_URL], ['host-plants-guide', HIMG_URL], ['host-plants-guide', CORE_URL]]
  const CASES = FILES.flatMap(([id, url]) => Object.keys(DAMAGE).flatMap(damage => [true, false].map(tagged => ({ id, url, damage, tagged }))))

  it.each(CASES)('fetches $url again when its copy is $damage (tagged: $tagged), and only that file', async ({ id, url, damage, tagged }) => {
    expect(await packs.install(id)).toBe(true)
    const good = await stored(url)
    const { headers } = await cache.match(`/${url}`)
    expect([headers.get('x-raw-sha256'), headers.get('x-download-bytes')]).toEqual([
      packs.packs.find(pack => pack.id === id).files.find(file => file.url === url).raw_sha256, String(good.length)])

    await cache.put(`/${url}`, new Response(DAMAGE[damage](good), tagged ? { headers } : {}))
    fetch.mockClear()
    expect(await packs.install(id)).toBe(true)
    expect(asked()).toEqual([[url, 'reload']])
    expect(await stored(url)).toEqual(good)
    expect((await cache.match(`/${url}`)).headers.get('x-raw-sha256')).toBe(headers.get('x-raw-sha256'))
  })

  it('keeps sound files stored before the tags existed, without downloading them again', async () => {
    await cache.put(`/${CORE_URL}`, new Response(buffer(coreBytes)))
    await cache.put(`/${HIMG_URL}`, new Response(buffer(himgBytes)))
    fetch.mockClear()
    expect(await packs.install('host-plants-guide')).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
    expect(packs.statusOf(packs.packs.find(pack => pack.id === 'host-plants-guide'))).toBe('installed')
  })

  it('shows the photos of a repaired .himg in a guide that is already open', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    expect(await packs.install('host-plants-guide')).toBe(true)
    await cache.put(`/${HIMG_URL}`, new Response('damaged'))
    const photo = { slug: 'species_a', thumb: true }
    const scope = effectScope()
    const thumbs = scope.run(() => useHostPlantThumbs())
    await vi.waitFor(async () => { await nextTick(); expect(await packs.readHostPlantThumbBundle()).toBe(null) })
    expect(thumbs.saved(photo)).toBe(false)

    expect(await packs.install('host-plants-guide')).toBe(true)
    await vi.waitFor(() => expect(thumbs.saved(photo)).toBe(true))
    expect(thumbs.src(photo)).toBe('blob:photo')
    scope.stop()
  })

  it('leaves nothing behind when the host-plant pack is deleted while its photos download', async () => {
    const reply = globalThis.fetch
    let started
    const photosAsked = new Promise(resolve => { started = resolve })
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (!String(url).endsWith('.himg')) return reply(url, init)
      started()
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
    }))
    const installing = packs.install('host-plants-guide')
    await photosAsked
    expect([...cache.entries.keys()]).toEqual([absolute(`/${CORE_URL}`)])
    await packs.remove('host-plants-guide')
    expect(await installing).toBe(false)
    expect([...cache.entries.keys()]).toEqual([])
    expect([packs.installed, packs.partial, packs.jobs]).toEqual([{}, {}, {}])
    expect(packs.errors['host-plants-guide']).toBeUndefined()
  })

  it.each([CORE_URL, HIMG_URL])('waits for the write in progress when the host-plant pack is deleted while %s is stored', async url => {
    let release, started
    const writing = new Promise(resolve => { started = resolve })
    const put = cache.put.bind(cache)
    cache.put = async (key, response) => {
      if (key === `/${url}`) await new Promise(resolve => { release = resolve; started() })
      return put(key, response)
    }
    const installing = packs.install('host-plants-guide')
    await writing
    let settled = false
    const removing = packs.remove('host-plants-guide').then(() => { settled = true })
    await new Promise(resolve => setTimeout(resolve)) // a delete that does not wait would finish here
    expect(settled).toBe(false)
    release()
    await Promise.all([removing, installing])
    expect([...cache.entries.keys()]).toEqual([])
    expect([packs.installed, packs.partial, packs.jobs]).toEqual([{}, {}, {}])
  })

  it('removes installed pack A immediately while pack B is held mid-download', async () => {
    expect(await packs.install('region-ecuador')).toBe(true)

    let releaseB, startedB
    const askedB = new Promise(resolve => { startedB = resolve })
    const origFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      const path = String(url).replace(/^\//, '')
      if (path.includes('region_tropical_andes')) {
        await new Promise((resolve, reject) => {
          releaseB = resolve
          startedB()
          init?.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true })
        })
      }
      return origFetch(url, init)
    }))

    const installingB = packs.install('region-tropical-andes')
    await askedB

    // Removing pack A must finish right away without blocking behind pack B.
    await packs.remove('region-ecuador')
    expect(packs.installed['region-ecuador']).toBeUndefined()
    expect([...cache.entries.keys()].some(u => u.includes('region_ecuador'))).toBe(false)

    releaseB()
    expect(await installingB).toBe(true)
    expect(packs.installed['region-tropical-andes']).toBeTruthy()
  })

  /** Makes the named localStorage methods throw. A spy on Storage.prototype does not reach happy-dom's localStorage. */
  function blockStorage(...names) {
    const real = localStorage
    const blocked = Object.fromEntries(names.map(name => [name, vi.fn(() => { throw new DOMException('Blocked', 'QuotaExceededError') })]))
    vi.stubGlobal('localStorage', { getItem: key => real.getItem(key), setItem: (key, value) => real.setItem(key, value), ...blocked })
    return blocked
  }

  it.each(['region-ecuador', 'host-plants-guide'])('still sweeps CacheStorage on remove(%s) even if localStorage throws QuotaExceededError', async id => {
    expect(await packs.install(id)).toBe(true)
    expect([...cache.entries.keys()].length).toBe(2)

    const { setItem } = blockStorage('setItem')
    await expect(packs.remove(id)).resolves.toBeUndefined()
    expect(setItem).toHaveBeenCalled()
    expect([...cache.entries.keys()]).toEqual([])
  })

  it('deletes only the chosen pack when localStorage can be neither read nor written', async () => {
    expect(await packs.install('region-ecuador')).toBe(true)
    expect(await packs.install('host-plants-guide')).toBe(true)
    const guide = packs.installed['host-plants-guide']

    const { getItem } = blockStorage('getItem', 'setItem')
    await packs.remove('region-ecuador')
    expect(getItem).toHaveBeenCalled()
    expect([...cache.entries.keys()].sort()).toEqual([CORE_URL, HIMG_URL].map(url => absolute(`/${url}`)).sort())
    expect(packs.installed).toEqual({ 'host-plants-guide': guide })
    expect(packs.statusOf(packs.packs.find(pack => pack.id === 'host-plants-guide'))).toBe('installed')
  })

  it.each([true, false])('opens the guide from a sound copy when the installed records are damaged, and offers Resume (online: %s)', async onLine => {
    server['data/data_manifest.json'] = strToU8(JSON.stringify({ host_plant_guide_pack: { core: { path: CORE_URL.replace('data/', '') } } }))
    const pack = packs.packs.find(({ id }) => id === 'host-plants-guide')
    expect(await packs.install(pack.id)).toBe(true)
    await cache.put(`/${CORE_URL}`, new Response(DAMAGE['cut short'](coreBytes)))
    // The app's own offline copy holds the same files as the server.
    const shell = async url => (await cache.match(url)) || new Response(buffer(server[url.slice(1)]))
    vi.stubGlobal('caches', { open: async () => cache, match: shell })
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(onLine)
    fetch.mockClear()

    expect(await packs.readHostPlantCore()).toEqual({ schema_version: '2.0.0', plants: ['Datura stramonium'] })
    expect(fetch).toHaveBeenCalledTimes(onLine ? 2 : 0)
    expect(await cache.match(`/${CORE_URL}`)).toBeUndefined()
    expect(packs.statusOf(pack)).toBe('incomplete')
  })
})

describe('sw.js resume and incomplete-shell safety', () => {
  function loadWorker(build, assets, stores, network) {
    const on = {}
    const key = request => new URL(request.url || request, 'https://atlas.test/maps/').href
    const cachesApi = {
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
    const source = readFileSync('public/sw.js', 'utf8')
      .replace("'__CRITICAL_SHELL_ASSETS__'", JSON.stringify(assets))
      .replace('__BUILD_HASH__', build)
    const self = {
      addEventListener: (name, run) => { on[name] = run },
      clients: { claim: async () => {} },
      location: { href: 'https://atlas.test/maps/sw.js', origin: 'https://atlas.test' },
    }
    class FakeRequest { constructor(url, init) { Object.assign(this, { url, ...init }) } }
    new Function('self', 'caches', 'fetch', 'Request', source)(self, cachesApi, network, FakeRequest)
    return {
      run: async name => {
        let out
        on[name]({ waitUntil: p => { out = p } })
        return out
      },
      get: (path, init) => {
        let out
        const request = { url: `https://atlas.test/maps/${path}`, method: 'GET', headers: new Headers(), mode: 'cors', ...init }
        on.fetch({ request, respondWith: p => { out = p } })
        return out
      },
    }
  }

  it('re-fetches unhashed index.html on resume, reuses hashed assets, and deletes incomplete shells on failure', async () => {
    const stores = new Map()
    const cacheName = 'wings-atlas-shell-b1'
    const prefilled = new Map([
      ['https://atlas.test/maps/index.html', new Response('stale build html', { status: 200, headers: { 'content-type': 'text/html' } })],
      ['https://atlas.test/maps/assets/app-123.js', new Response('cached js', { status: 200, headers: { 'content-type': 'application/javascript' } })],
    ])
    stores.set(cacheName, prefilled)

    const fetched = []
    const network = vi.fn(async req => {
      fetched.push(req.url)
      if (req.url === './index.html') return new Response('fresh build html', { status: 200, headers: { 'content-type': 'text/html' } })
      return new Response('ok', { status: 200, headers: { 'content-type': 'application/javascript' } })
    })

    const sw = loadWorker('b1', ['./index.html', './assets/app-123.js'], stores, network)
    await sw.run('install')
    // Hashed asset reused without refetching; unhashed index.html re-fetched fresh!
    expect(fetched).toEqual(['./index.html'])
    expect(await stores.get(cacheName).get('https://atlas.test/maps/index.html').text()).toBe('fresh build html')

    // If a resumed incomplete shell fails during install, the partial cache must be deleted!
    const stores2 = new Map([['wings-atlas-shell-b2', new Map([['https://atlas.test/maps/assets/app-123.js', new Response('js')]])]])
    const failingNet = vi.fn(async () => new Response('err', { status: 503 }))
    const sw2 = loadWorker('b2', ['./index.html', './assets/app-123.js'], stores2, failingNet)
    await expect(sw2.run('install')).rejects.toThrow()
    expect(stores2.has('wings-atlas-shell-b2')).toBe(false)
  })

  const CORE = `./${CORE_URL}`
  const gz = (body = 'core') => new Response(body, { headers: { 'content-type': 'application/gzip' } })
  const page = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })
  const shell = entries => new Map([['wings-atlas-shell-b1', new Map(entries.map(([path, body]) => [`https://atlas.test/maps/${path}`, body]))]])

  it('reuses the hashed host-plant records on resume, but not a page stored under their name', async () => {
    const assets = [CORE, './data/data_manifest.json']
    const network = vi.fn(async () => gz('from the network'))
    await loadWorker('b1', assets, shell([[CORE_URL, gz()]]), network).run('install')
    expect(network.mock.calls.map(([request]) => request.url)).toEqual(['./data/data_manifest.json'])

    network.mockClear()
    const stores = shell([[CORE_URL, page()]])
    await loadWorker('b1', assets, stores, network).run('install')
    expect(network.mock.calls.map(([request]) => request.url).sort()).toEqual([CORE, './data/data_manifest.json'].sort())
    expect(await stores.get('wings-atlas-shell-b1').get(`https://atlas.test/maps/${CORE_URL}`).text()).toBe('from the network')
  })

  it('refuses a build whose host-plant records come back as a page, and keeps a shell that already took over', async () => {
    const stores = new Map()
    await expect(loadWorker('b1', [CORE], stores, async () => page()).run('install')).rejects.toThrow()
    expect([...stores.keys()]).toEqual([])
    const active = shell([['__activated__', new Response('1')], [CORE_URL, gz()]])
    await expect(loadWorker('b1', [CORE, './index.html'], active, async () => new Response('', { status: 503 })).run('install')).rejects.toThrow()
    expect(active.get('wings-atlas-shell-b1').size).toBe(2)
  })

  it('answers a repair from the network, and from a kept copy only when the network cannot', async () => {
    const stores = shell([[CORE_URL, gz('kept')]])
    let online = true
    const network = vi.fn(async () => { if (!online) throw new TypeError('offline'); return gz('fresh') })
    const sw = loadWorker('b1', [], stores, network)
    expect(await (await sw.get(CORE_URL)).text()).toBe('kept')
    expect(network).not.toHaveBeenCalled()
    expect(await (await sw.get(CORE_URL, { cache: 'reload' })).text()).toBe('fresh')
    online = false
    expect(await (await sw.get(CORE_URL, { cache: 'reload' })).text()).toBe('kept')
  })
})
