/* Wings Atlas service worker. vite.config.js fills in the two placeholders after the build.
 *
 * wings-atlas-shell-<build>  the app, its startup data and the basic offline map; one per build, replaced as a whole.
 * wings-atlas-packs-v1       the offline packs the visitor downloaded (src/stores/offlinePacksStore.js). Never deleted here.
 */
const SHELL_PREFIX = 'wings-atlas-shell-'
const SHELL_CACHE = `${SHELL_PREFIX}__BUILD_HASH__`
const PACKS_CACHE = 'wings-atlas-packs-v1'
const CRITICAL_SHELL_ASSETS = '__CRITICAL_SHELL_ASSETS__'
const BATCH = 8

// Names that carry a content hash never change meaning, so any cached copy is right.
const HASHED = /\.[0-9a-f]{12}\.(wbin|topojson|json)\.gz$/
const MANIFESTS = /\/data\/(data_manifest|offline_packs)\.json$/
const ANY_QUERY = { ignoreSearch: true, ignoreVary: true }

async function precache(cache, url) {
  const response = await fetch(new Request(url, { cache: 'reload' }))
  if (!response.ok || response.type === 'opaque') throw new Error(`${url} returned ${response.status}`)
  // A navigation cannot be answered with a redirected response.
  await cache.put(url, response.redirected ? new Response(response.body, { headers: response.headers }) : response)
}

// All or nothing: a broken deploy must not replace a shell that works.
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE)
    try {
      for (let i = 0; i < CRITICAL_SHELL_ASSETS.length; i += BATCH) {
        await Promise.all(CRITICAL_SHELL_ASSETS.slice(i, i + BATCH).map(url => precache(cache, url)))
      }
    } catch (error) {
      await caches.delete(SHELL_CACHE)
      throw error
    }
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(name => name.startsWith(SHELL_PREFIX) && name !== SHELL_CACHE)
      .map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting()
})

const fromShell = async request => (await caches.open(SHELL_CACHE)).match(request, ANY_QUERY)

async function page(request, isApp) {
  // The page of this build, so it never runs ahead of its scripts and data.
  if (isApp) return (await fromShell('./index.html')) || fetch(request)
  try {
    return await fetch(request)
  } catch (error) {
    const shell = await fromShell('./index.html')
    if (shell) return shell
    throw error
  }
}

async function hashedFile(request) {
  const packed = await (await caches.open(PACKS_CACHE)).match(request, ANY_QUERY)
  return packed || (await fromShell(request)) || fetch(request)
}

async function freshManifest(request) {
  try {
    const response = await fetch(request)
    if (response.ok) return response
    return (await fromShell(request)) || response
  } catch (error) {
    const cached = await fromShell(request)
    if (cached) return cached
    throw error
  }
}

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET' || request.headers.has('range')) return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    const root = new URL('./', self.location.href).pathname
    return event.respondWith(page(request, url.pathname === root || url.pathname === `${root}index.html`))
  }
  if (HASHED.test(url.pathname)) return event.respondWith(hashedFile(request))
  if (MANIFESTS.test(url.pathname) && (request.cache === 'no-store' || url.searchParams.get('refresh') === '1')) {
    return event.respondWith(freshManifest(request))
  }
  event.respondWith(fromShell(request).then(cached => cached || fetch(request)))
})
