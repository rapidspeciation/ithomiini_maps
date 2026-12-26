/* Wings Atlas service worker. vite.config.js fills in the two placeholders after the build.
 *
 * wings-atlas-shell-<build>  the app, its startup data and the basic offline map; one per build, replaced as a whole.
 *                            The build before it stays for tabs that still run it.
 * wings-atlas-packs-v1       the offline packs the visitor downloaded (src/stores/offlinePacksStore.js). Never deleted here.
 */
const SHELL_PREFIX = 'wings-atlas-shell-'
const SHELL_CACHE = `${SHELL_PREFIX}__BUILD_HASH__`
const PACKS_CACHE = 'wings-atlas-packs-v1'
const CRITICAL_SHELL_ASSETS = '__CRITICAL_SHELL_ASSETS__'
const BATCH = 8

// Names that carry a content hash never change meaning, so any cached copy is right.
const HASHED = /\/assets\/[^/]+$|\.[0-9a-f]{12}\.(?:(?:wbin|topojson|json)\.gz|himg)$/
const MANIFESTS = /\/data\/(data_manifest|offline_packs)\.json$/
const ACTIVATED = './__activated__' // when a build took over, kept in its own cache
const ANY_QUERY = { ignoreSearch: true, ignoreVary: true }

function validResponse(url, response) {
  if (!response?.ok || response.type === 'opaque') return false
  const contentType = response.headers?.get?.('content-type') || ''
  if (contentType.includes('text/html')) return url === './' || url.endsWith('.html')
  return true
}

async function precache(cache, url, resuming) {
  // Reuse only immutable hashed assets on resume so unhashed HTML/JSON can never mix builds.
  if (resuming && HASHED.test(url)) {
    const existing = await cache.match(url)
    if (existing && validResponse(url, existing)) return
  }
  // The page has just loaded most hashed files: take them from the browser's cache, not from the network again.
  const response = await fetch(new Request(url, { cache: HASHED.test(url) ? 'default' : 'reload' }))
  if (!validResponse(url, response)) throw new Error(`${url} returned ${response.status}`)
  // A navigation cannot be answered with a redirected response.
  await cache.put(url, response.redirected ? new Response(response.body, { headers: response.headers }) : response)
}

const otherShells = async () => (await caches.keys()).filter(name => name.startsWith(SHELL_PREFIX) && name !== SHELL_CACHE)

// All or nothing: a broken deploy must not replace a shell that works.
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const resuming = (await caches.keys()).includes(SHELL_CACHE)
    const cache = await caches.open(SHELL_CACHE)
    const complete = Boolean(await cache.match(ACTIVATED))
    try {
      for (let i = 0; i < CRITICAL_SHELL_ASSETS.length; i += BATCH) {
        await Promise.all(CRITICAL_SHELL_ASSETS.slice(i, i + BATCH).map(url => precache(cache, url, resuming)))
      }
    } catch (error) {
      if (!complete) await caches.delete(SHELL_CACHE).catch(() => {})
      throw error
    }
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await (await caches.open(SHELL_CACHE)).put(ACTIVATED, new Response(String(Date.now())))
    // Open tabs may still run the last build in charge. One that only waited never had a tab, so it has no time.
    const others = await Promise.all((await otherShells()).map(async name => {
      const mark = await (await caches.open(name)).match(ACTIVATED)
      return { name, time: mark ? Number(await mark.text()) : 0 }
    }))
    others.sort((a, b) => b.time - a.time)
    await Promise.all(others.slice(1).map(({ name }) => caches.delete(name)))
    // Keep only immutable hashed assets (and the activation timestamp) in the previous shell so old tabs can load
    // lazy chunks without ever serving stale unversioned JSON files to offline caches.match() lookups.
    if (others[0]) {
      const prev = await caches.open(others[0].name)
      const keys = await prev.keys()
      await Promise.all(keys.filter(req => !HASHED.test(new URL(req.url).pathname) && !new URL(req.url).pathname.endsWith('/__activated__'))
        .map(req => prev.delete(req)))
    }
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
  // The page asks this way to replace a damaged copy, so no kept copy may answer while the network can.
  if (request.cache === 'reload') {
    const fresh = await fetch(request).catch(() => null)
    if (fresh?.ok) return fresh
  }
  const packed = await (await caches.open(PACKS_CACHE)).match(request, ANY_QUERY)
  const kept = packed || (await fromShell(request))
  if (kept) return kept
  for (const name of await otherShells()) {
    const old = await (await caches.open(name)).match(request, ANY_QUERY)
    if (old) return old
  }
  return fetch(request)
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
