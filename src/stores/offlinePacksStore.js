import { defineStore } from 'pinia'
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { readGzipJson, readGzipPayload } from '../utils/gzipPayload'
import { fetchLocal, isOffline, online } from '../utils/connectivity'
import { log } from '../utils/logger'
import { checkShell, shellStatus } from '../composables/usePwaUpdate'
import { useDatasetStore } from './datasetStore'

export const PACKS_CACHE = 'wings-atlas-packs-v1'
export const STORAGE_KEY = 'wings-atlas-offline-packs-v1'
const BASE = import.meta.env.BASE_URL || '/'
const RETRIES = 3
const REGION_ORDER = ['area_cells_tropical_andes', 'area_cells_ecuador']
const VERIFIED_SHA_HEADER = 'x-raw-sha256'
const VERIFIED_BYTES_HEADER = 'x-download-bytes'

const isQuotaError = error =>
  error?.name === 'QuotaExceededError' || error?.code === 22 || /quota/i.test(`${error?.name || ''} ${error?.message || ''}`)
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
})

/** An error whose message is meant for the visitor. */
class PackError extends Error {}

/** Rejects a file that is not exactly the one the catalog describes. Sizes and hashes are of the unpacked bytes. */
export async function verifyFile(file, buffer) {
  const raw = await readGzipPayload(buffer)
  if (/\.wbin(\.gz)?$/.test(file.url) && String.fromCharCode(...raw.subarray(0, 4)) !== 'WBIN') {
    throw new Error(`${file.url} is not a record file`)
  }
  if (/\.himg$/.test(file.url) && String.fromCharCode(...raw.subarray(0, 4)) !== 'HIMG') {
    throw new Error(`${file.url} is not a photo file`)
  }
  if (file.raw_bytes !== undefined && raw.length !== file.raw_bytes) throw new Error(`Incomplete ${file.url}`)
  if (!file.raw_sha256 || !globalThis.crypto?.subtle) return
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  if (hex !== file.raw_sha256) throw new Error(`${file.url} does not match its checksum`)
}

/**
 * The photos of a .himg file: "HIMG", the header's length (uint32, little-endian), a JSON header, then the images.
 * Each entry's offset counts from the end of the header. The images stay in the browser's own storage; a photo is cut
 * out and given a URL when it is first shown.
 */
export async function openThumbBundle(blob) {
  const start = new Uint8Array(await blob.slice(0, 8).arrayBuffer())
  if (start.length < 8 || String.fromCharCode(...start.subarray(0, 4)) !== 'HIMG') throw new Error('Not a photo file')
  const dataStart = 8 + new DataView(start.buffer).getUint32(4, true)
  const { entries } = JSON.parse(await blob.slice(8, dataStart).text())
  const urls = new Map()
  let open = true
  return {
    entries,
    /** The photo's object URL, or null when the plant has none here. */
    url(slug) {
      const entry = open && Object.hasOwn(entries, slug) ? entries[slug] : null
      if (!entry) return null
      if (!urls.has(slug)) {
        const from = dataStart + entry.offset
        urls.set(slug, URL.createObjectURL(blob.slice(from, from + entry.length, 'image/webp')))
      }
      return urls.get(slug)
    },
    close() {
      open = false
      for (const url of urls.values()) URL.revokeObjectURL(url)
      urls.clear()
    },
  }
}

/**
 * The offline packs of offline_packs.json that are on this device. A pack's files are recorded as they were when it was
 * installed, so after a weekly deploy its old files keep working until every new one is here.
 */
export const useOfflinePacksStore = defineStore('offlinePacks', () => {
  const dataset = useDatasetStore()

  const catalog = shallowRef(null)
  const catalogError = ref(false)
  const installed = shallowRef({}) // pack id -> { files, installedAt }
  const partial = shallowRef({}) // pack id -> urls of a download that has not finished
  const cachedUrls = shallowRef(new Set())
  const jobs = reactive({}) // pack id -> { loaded, total, waiting }
  const errors = reactive({}) // pack id -> message
  const estimate = shallowRef(null) // { usage, quota } as the browser reports it
  const controllers = new Map()
  const runs = new Map()
  let queue = Promise.resolve()

  const supported = typeof caches !== 'undefined'
  const packs = computed(() => catalog.value?.packs || [])
  const packById = id => packs.value.find(pack => pack.id === id)

  // --- what is on the device ---
  function syncDescriptors() {
    const byUrl = new Map()
    for (const { files } of Object.values(installed.value).sort((a, b) => b.installedAt - a.installedAt)) {
      for (const file of files) if (!byUrl.has(file.url)) byUrl.set(file.url, file)
    }
    dataset.installedPackDescriptors = [...byUrl.values()]
  }

  /** Returns false, and keeps what is already known, when the browser refuses to read its storage. */
  function readSaved() {
    let raw
    try { raw = localStorage.getItem(STORAGE_KEY) } catch { return false }
    let saved = null
    try { saved = JSON.parse(raw) } catch { /* not a saved record: start empty */ }
    installed.value = saved?.packs || {}
    partial.value = saved?.partial || {}
    syncDescriptors()
    return true
  }

  /** Changes one pack in the saved record, which another tab may have changed meanwhile. */
  function save(change) {
    if (!readSaved()) throw new Error('The saved list of packs cannot be read')
    const next = { packs: { ...installed.value }, partial: { ...partial.value } }
    change(next)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, ...next }))
    } catch (error) {
      throw isQuotaError(error) ? new PackError('The browser has no storage left for this pack.') : error
    }
    installed.value = next.packs
    partial.value = next.partial
    syncDescriptors()
  }

  async function refreshCached() {
    if (!supported) return
    const cache = await caches.open(PACKS_CACHE)
    const prefix = new URL(BASE, location.href).href
    cachedUrls.value = new Set((await cache.keys()).map(request => request.url.replace(prefix, '')))
  }

  /** Deletes cached files that no installed pack and no unfinished download needs. */
  async function sweep() {
    const cache = await caches.open(PACKS_CACHE)
    await refreshCached()
    const needed = new Set([
      ...Object.values(installed.value).flatMap(({ files }) => files.map(file => file.url)),
      ...Object.values(partial.value).flat(),
    ])
    await Promise.all([...cachedUrls.value].filter(url => !needed.has(url)).map(url => cache.delete(BASE + url)))
    await refreshCached()
  }

  async function refreshEstimate() {
    try { estimate.value = (await navigator.storage?.estimate?.()) || null } catch { estimate.value = null }
  }

  // --- catalog ---
  async function loadCatalog({ fresh = false } = {}) {
    try {
      const response = await fetch(`${BASE}data/offline_packs.json`, fresh && !isOffline() ? { cache: 'no-store' } : undefined)
      if (!response.ok) throw new Error(`offline_packs.json returned ${response.status}`)
      catalog.value = await response.json()
      catalogError.value = false
    } catch (error) {
      catalogError.value = !catalog.value
      log.data.warn('Offline packs not listed:', error)
    }
  }

  const missingFiles = files => files.filter(file => !cachedUrls.value.has(file.url))
  /** Bytes still to download for a pack; files shared with an installed pack are not counted. */
  const bytesToGet = pack => missingFiles(pack.files).reduce((sum, file) => sum + file.download_bytes, 0)

  /** The included pack: ready, preparing or unavailable, as the app's own offline copy. Others: downloading, installed, update, incomplete (some files are gone or a download stopped) or available. */
  function statusOf(pack) {
    if (pack.included) return shellStatus.value
    if (jobs[pack.id]) return 'downloading'
    const own = installed.value[pack.id]
    if (own) {
      if (missingFiles(own.files).length) return 'incomplete'
      const urls = new Set(own.files.map(file => file.url))
      return pack.files.every(file => urls.has(file.url)) ? 'installed' : 'update'
    }
    return partial.value[pack.id] ? 'incomplete' : 'available'
  }

  // --- downloads ---
  /**
   * Whether the stored copy is the file the catalog describes; a damaged one is deleted. The tags, written when a file
   * was stored, settle a stale or cut-short copy cheaply. They cannot vouch for the bytes, so those are always checked:
   * .gz files unpacked, .himg photo files as they are. Files stored before the tags existed are kept when they pass.
   */
  async function isCachedFileIntact(cache, file) {
    const hit = await cache.match(BASE + file.url)
    if (!hit) return false
    try {
      if (!hit.ok || hit.type === 'opaque') throw new Error(`${file.url} is not a stored file`)
      const tagSha = hit.headers.get(VERIFIED_SHA_HEADER)
      const tagBytes = hit.headers.get(VERIFIED_BYTES_HEADER)
      if (tagSha && file.raw_sha256 && tagSha !== file.raw_sha256) throw new Error(`${file.url} is another version`)
      const buffer = await hit.arrayBuffer()
      if (tagBytes && buffer.byteLength !== Number(tagBytes)) throw new Error(`Incomplete ${file.url}`)
      await verifyFile(file, buffer)
      return true
    } catch {
      await cache.delete(BASE + file.url).catch(() => {})
      return false
    }
  }

  async function fetchFile(file, signal, onProgress, { forceReload = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(BASE + file.url, { signal, ...((attempt || forceReload) && { cache: 'reload' }) })
        if (!response.ok) throw Object.assign(new Error(`${file.url} returned ${response.status}`), { status: response.status })
        const buffer = await readBody(response, onProgress)
        await verifyFile(file, buffer)
        const headers = {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(buffer.byteLength),
          [VERIFIED_BYTES_HEADER]: String(buffer.byteLength),
          ...(file.raw_sha256 ? { [VERIFIED_SHA_HEADER]: file.raw_sha256 } : {}),
        }
        return new Response(buffer, { headers })
      } catch (error) {
        // A missing file will not appear by asking again.
        if (signal.aborted || attempt >= RETRIES || [404, 410].includes(error.status)) throw error
        onProgress(0)
        await wait(500 * 2 ** attempt, signal)
      }
    }
  }

  async function readBody(response, onProgress) {
    const reader = response.body?.getReader?.()
    if (!reader) return response.arrayBuffer()
    const parts = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value)
      onProgress(size += value.length)
    }
    const merged = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
      merged.set(part, offset)
      offset += part.length
    }
    return merged.buffer
  }

  async function download(id, signal) {
    const pack = packById(id)
    if (!pack || pack.included) return
    const cache = await caches.open(PACKS_CACHE)
    // The files wanted are recorded first, so nothing sweeps them away and a stopped download can go on later.
    save(next => { next.partial[id] = pack.files.map(file => file.url) })

    // Verify any already-cached files so a truncated or corrupted entry is repaired instead of skipped.
    const wanted = []
    const repaired = new Set()
    for (const file of pack.files) {
      signal.throwIfAborted()
      const hadEntry = Boolean(await cache.match(BASE + file.url))
      if (hadEntry && await isCachedFileIntact(cache, file)) continue
      if (hadEntry) repaired.add(file.url)
      wanted.push(file)
    }
    await refreshCached()

    const job = jobs[id]
    job.total = wanted.reduce((sum, file) => sum + file.download_bytes, 0)
    await refreshEstimate()
    const { quota, usage } = estimate.value || {}
    const remaining = quota ? Math.max(0, quota - (usage || 0)) : null
    if (remaining !== null && Math.ceil(job.total * 1.1) > remaining) {
      throw new PackError('The browser has no room for this pack. Delete another pack first.')
    }

    let finished = 0
    for (const file of wanted) {
      if (await isCachedFileIntact(cache, file)) continue
      const response = await fetchFile(
        file,
        signal,
        bytes => { job.loaded = finished + Math.min(bytes, file.download_bytes) },
        { forceReload: repaired.has(file.url) },
      )
      signal.throwIfAborted()
      await cache.put(BASE + file.url, response)
      cachedUrls.value = new Set(cachedUrls.value).add(file.url)
      finished += file.download_bytes
      job.loaded = finished
    }

    // Every file is here and checked: the pack changes over in one step, then its old files go.
    save(next => {
      next.packs[id] = { files: pack.files, installedAt: Date.now() }
      delete next.partial[id]
    })
    // A repaired photo file keeps its name, so an open guide has to be told to read it again.
    if (wanted.some(file => file.kind === 'hostplant-thumbs')) {
      closeThumbBundle()
      hostPlantThumbsVersion.value++
    }
    await sweep()
  }

  function message(error) {
    if (error instanceof PackError) return error.message
    if (isQuotaError(error)) return 'The browser ran out of storage. The files already here are kept.'
    if (isOffline()) return 'The connection was lost. Resume when you are online.'
    return 'The download did not finish. Try again.'
  }

  /** Downloads, updates or repairs a pack. Packs are fetched one after another, so shared files are fetched once. */
  function install(id) {
    const pack = packById(id)
    if (!supported || !pack || pack.included || jobs[id]) return Promise.resolve(false)
    delete errors[id]
    jobs[id] = { loaded: 0, total: bytesToGet(pack), waiting: true }
    const controller = new AbortController()
    controllers.set(id, controller)
    // Best effort: the browser may refuse, and packs still work.
    if (!Object.keys(installed.value).length) navigator.storage?.persist?.().catch(() => {})
    const run = queue.catch(() => {}).then(async () => {
      try {
        controller.signal.throwIfAborted()
        jobs[id].waiting = false
        try {
          await download(id, controller.signal)
        } catch (error) {
          if (error.status !== 404) throw error
          await loadCatalog({ fresh: true }) // a new version of the site replaced the files
          await download(id, controller.signal)
        }
        return true
      } catch (error) {
        if (!controller.signal.aborted) {
          errors[id] = message(error)
          log.data.warn(`Offline pack ${id}:`, error)
        }
        return false
      } finally {
        controllers.delete(id)
        if (runs.get(id) === run) runs.delete(id)
        delete jobs[id]
        await Promise.all([refreshCached(), refreshEstimate()]).catch(() => {})
      }
    })
    runs.set(id, run)
    queue = run
    return run
  }

  const cancel = id => controllers.get(id)?.abort(new DOMException('Cancelled', 'AbortError'))

  async function remove(id) {
    cancel(id)
    delete errors[id]
    // Wait only for this pack's own in-flight download so deleting an installed pack A never blocks behind pack B.
    await (runs.get(id) ?? Promise.resolve()).catch(() => {})
    try {
      save(next => {
        delete next.packs[id]
        delete next.partial[id]
      })
    } catch {
      // Even if localStorage is full or blocked, still free CacheStorage so the visitor can reclaim space.
      const nextPacks = { ...installed.value }
      const nextPartial = { ...partial.value }
      delete nextPacks[id]
      delete nextPartial[id]
      installed.value = nextPacks
      partial.value = nextPartial
      syncDescriptors()
    }
    await sweep()
    await refreshEstimate()
  }

  // --- reading ---
  /** An installed file's bytes, straight from the cache: it works before the service worker is in charge too. */
  async function readFile(file) {
    const response = supported && await (await caches.open(PACKS_CACHE)).match(BASE + file.url)
    if (!response) throw new Error(`${file.url} is not on this device`)
    return response.arrayBuffer()
  }

  const bundles = new Map()
  function readBundle(file) {
    if (!bundles.has(file.url)) {
      bundles.set(file.url, readFile(file).then(readGzipJson).catch(error => { bundles.delete(file.url); throw error }))
    }
    return bundles.get(file.url)
  }

  /** Host-plant cells found in the installed regional packs: name -> cell. */
  async function readAreaCells(names) {
    const found = new Map()
    const files = REGION_ORDER.flatMap(id => dataset.installedPackDescriptors.filter(file => file.kind === 'area-cells' && file.id === id))
    for (const file of files) {
      const wanted = names.filter(name => !found.has(name))
      if (!wanted.length) break
      try {
        const bundle = await readBundle(file)
        for (const name of wanted) if (bundle[name]) found.set(name, bundle[name])
      } catch (error) {
        log.data.warn('Offline host plants:', error)
      }
    }
    return found
  }

  // --- the host-plant guide ---
  const installedFile = kind => dataset.installedPackDescriptors.find(file => file.kind === kind) || null

  let hostPlantCore = null
  /** The host-plant guide's records: the current file from this device or the network, else the installed pack's. */
  function readHostPlantCore() {
    hostPlantCore ??= loadHostPlantCore().catch(error => { hostPlantCore = null; throw error })
    return hostPlantCore
  }
  async function loadHostPlantCore() {
    let url = null
    try {
      let manifest = dataset.manifest
      if (!manifest?.host_plant_guide_pack) {
        const response = await fetchLocal(`${BASE}data/data_manifest.json`, { what: 'The host-plant guide' })
        if (!response.ok) throw new Error(`data_manifest.json returned ${response.status}`)
        manifest = await response.json()
      }
      url = `data/${manifest.host_plant_guide_pack.core.path}`
      const cached = await readFile({ url }).catch(() => null)
      if (cached) {
        try {
          return await readGzipJson(cached)
        } catch (error) {
          // Damaged: without this copy the pack offers Resume, and the app's own copy or the network answers below.
          log.data.warn('Offline host-plant guide:', error)
          await caches.open(PACKS_CACHE).then(cache => cache.delete(BASE + url)).catch(() => {})
          await refreshCached().catch(() => {})
        }
      }
      const response = await fetchLocal(BASE + url, { what: 'The host-plant guide' })
      if (!response.ok) throw new Error(`${url} returned ${response.status}`)
      return await readGzipJson(await response.arrayBuffer())
    } catch (error) {
      const installedCore = installedFile('hostplant-core')
      if (!installedCore || installedCore.url === url) throw error // that file was already tried
      return readGzipJson(await readFile(installedCore))
    }
  }

  let thumbBundle = null // { url, ready }
  const closeThumbBundle = () => {
    thumbBundle?.ready.then(bundle => bundle?.close(), () => {})
    thumbBundle = null
  }
  /** The installed pack's plant photos, or null without the pack. Their URLs end when the pack is removed or updated. */
  function readHostPlantThumbBundle() {
    const file = installedFile('hostplant-thumbs')
    if (!file || !supported) return Promise.resolve(null)
    if (thumbBundle?.url !== file.url) {
      closeThumbBundle()
      const ready = caches.open(PACKS_CACHE).then(cache => cache.match(BASE + file.url)).then(async response => {
        if (!response) throw new Error(`${file.url} is not on this device`)
        return openThumbBundle(await response.blob())
      }).catch(error => {
        if (thumbBundle?.ready === ready) thumbBundle = null
        log.data.warn('Offline plant photos:', error)
        return null
      })
      thumbBundle = { url: file.url, ready }
    }
    return thumbBundle.ready
  }
  const hostPlantThumbsVersion = ref(0) // goes up when the photo file is stored, also under the same name
  const hostPlantThumbsUrl = computed(() => installedFile('hostplant-thumbs')?.url || null)
  watch(hostPlantThumbsUrl, url => { if (thumbBundle && thumbBundle.url !== url) closeThumbBundle() }, { flush: 'sync' })

  const downloading = computed(() => Object.keys(jobs).length > 0)
  const progress = computed(() => {
    const all = Object.values(jobs)
    const total = all.reduce((sum, job) => sum + job.total, 0)
    return total ? Math.min(1, all.reduce((sum, job) => sum + job.loaded, 0) / total) : 0
  })
  const basemapUrl = computed(() => dataset.installedPackDescriptors.find(file => file.id === 'neotropics_relief')?.url || null)

  readSaved()
  refreshCached().catch(() => {})
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', event => {
      if (event.key !== STORAGE_KEY) return
      readSaved()
      refreshCached().catch(() => {})
    })
  }

  return {
    online, supported, catalog, catalogError, packs, installed, partial, cachedUrls, jobs, errors, estimate,
    downloading, progress, basemapUrl, shellStatus,
    checkShell, loadCatalog, refreshCached, refreshEstimate, bytesToGet, statusOf, install, cancel, remove, readFile, readAreaCells,
    readHostPlantCore, readHostPlantThumbBundle, hostPlantThumbsUrl, hostPlantThumbsVersion,
  }
})
