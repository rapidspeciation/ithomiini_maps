/**
 * Image proxy utility — 4-tier image source system for Google Drive images
 * (Cloudflare R2 -> wsrv.nl -> Google CDN lh3 -> Drive thumbnail), with wsrv.nl
 * caching/resizing support for other HTTP image URLs (iNaturalist, GBIF, IIIF, etc.).
 *
 * Tiers for Google Drive / Sanger specimen images (in priority order):
 *   0. Cloudflare R2   — pre-encoded WebP (/v1/thumb/<id>.webp <=400px, /v1/roi/<id>.webp >400px)
 *                        with /v1/health.webp circuit breaker, 8s probe timeout, periodic recovery
 *                        re-probe, and per-photo 404 isolation
 *   1. wsrv.nl proxy   — cached, WebP compressed
 *   2. Google CDN (lh3) — direct, highest quality
 *   3. Drive thumbnail  — direct, lower quality fallback
 *
 * Non-Drive images (iNaturalist, IIIF/herbarium, Zenodo, Harvard, host plants, etc.)
 * never route to R2; they use wsrv.nl in auto/r2/wsrv mode and fall back to their direct URL.
 * Images shipped with the atlas (relative paths such as images/mimicry/x.webp) load from the app base.
 */
import { ref } from 'vue'
import { isOffline, online } from './connectivity'

export const DEFAULT_R2_MEDIA_BASE = 'https://wings-media.ithomiini-ikiam.com'

function normalizeR2Base(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  try {
    const u = new URL(trimmed)
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

export function resolveDefaultR2Config(env = import.meta.env) {
  const isTest = Boolean(env?.MODE === 'test' || env?.VITEST)
  if (isTest) {
    return { base: '', hasThumbs: false }
  }
  const hasExplicitBase = Boolean(
    env
    && Object.prototype.hasOwnProperty.call(env, 'VITE_R2_MEDIA_BASE')
    && env.VITE_R2_MEDIA_BASE !== undefined
  )
  const rawBase = hasExplicitBase ? env.VITE_R2_MEDIA_BASE : DEFAULT_R2_MEDIA_BASE
  const base = normalizeR2Base(rawBase)

  const hasExplicitThumbs = Boolean(
    env
    && Object.prototype.hasOwnProperty.call(env, 'VITE_R2_HAS_THUMBS')
    && env.VITE_R2_HAS_THUMBS !== undefined
    && String(env.VITE_R2_HAS_THUMBS).trim() !== ''
  )
  const hasThumbs = hasExplicitThumbs
    ? String(env.VITE_R2_HAS_THUMBS).trim() === '1'
    : Boolean(base)
  return { base, hasThumbs }
}

const initialR2 = resolveDefaultR2Config()
const r2Base = ref(initialR2.base)
const r2HasThumbs = ref(initialR2.hasThumbs)

// ═══════════════════════════════════════════════════════════════════════════
// LOCAL STORAGE HELPERS (no Pinia — safe at module init time)
// ═══════════════════════════════════════════════════════════════════════════

function readLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    if (raw !== null) return JSON.parse(raw)
  } catch { /* ignore */ }
  return fallback
}

function writeLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* ignore */ }
}

// ═══════════════════════════════════════════════════════════════════════════
// REACTIVE STATE
// ═══════════════════════════════════════════════════════════════════════════

// Migrate old boolean toggle -> new mode system
function readInitialMode() {
  const mode = readLocal('proxy-mode', null)
  if (mode) return mode

  // Migration: old key was 'wsrv-proxy-enabled' (boolean)
  const oldVal = readLocal('wsrv-proxy-enabled', null)
  if (oldVal === false) return 'lh3'
  return 'auto'
}

/** Mode: 'auto' | 'r2' | 'wsrv' | 'lh3' | 'thumbnail' | 'off' */
const proxyMode = ref(readInitialMode())

/** Per-tier reachability: 'ok' | 'blocked' | 'unknown' */
const tierStatus = ref({
  r2: 'unknown',
  wsrv: 'unknown',
  lh3: 'unknown',
  thumbnail: 'unknown',
})

// Set true ONLY when the startup wsrv probe fails, so a single unknown-state failure
// (e.g. an oversized external photo failing before startup probe finishes) does not
// bypass wsrv globally for unrelated Drive photos.
let wsrvProbedBlocked = false

const wsrvFailedUrls = new Set()
const wsrvOversizedHosts = new Set([
  // GBIF media CDN image observed at 8736 x 11648 px; wsrv rejects it before resizing.
  'd2jcv3kl45hlgi.cloudfront.net',
])

// Per-photo failed-tier set (non-reactive): an unsynced 404 on R2 falls back for
// THIS fileId alone (conservatively across thumb/roi variants for that fileId)
// without blocking R2 for sibling photos.
const failedTiersByFileId = new Map()

// Mid-session R2 circuit breaker & recovery: distinguishes unsynced 404 batches from a real R2 outage.
const R2_CIRCUIT_THRESHOLD = 8
const R2_PROBE_DEBOUNCE_MS = 30_000
const R2_PROBE_TIMEOUT_MS = 8_000
const R2_RECOVERY_REPROBE_MS = 120_000
let r2ConsecutiveFailures = 0
let r2LastProbeAt = 0
let r2ProbeInFlight = false
let r2ProbeTimeoutId = null

// ═══════════════════════════════════════════════════════════════════════════
// PUBLIC STATE API
// ═══════════════════════════════════════════════════════════════════════════

export function isR2Enabled() {
  return Boolean(r2Base.value)
}

export function effectiveProxyMode() {
  return proxyMode.value === 'r2' && !isR2Enabled() ? 'auto' : proxyMode.value
}

export function setR2ConfigForTest({ base = '', hasThumbs = false } = {}) {
  r2Base.value = normalizeR2Base(base)
  r2HasThumbs.value = Boolean(hasThumbs)
}

export function resetProxyStateForTest() {
  if (r2ProbeTimeoutId) {
    clearTimeout(r2ProbeTimeoutId)
    r2ProbeTimeoutId = null
  }
  proxyMode.value = 'auto'
  tierStatus.value = { r2: 'unknown', wsrv: 'unknown', lh3: 'unknown', thumbnail: 'unknown' }
  wsrvProbedBlocked = false
  wsrvFailedUrls.clear()
  failedTiersByFileId.clear()
  r2ConsecutiveFailures = 0
  r2LastProbeAt = 0
  r2ProbeInFlight = false
}

/** Expose reactive state for UI binding */
export function getProxyState() {
  return { mode: proxyMode, tierStatus }
}

/** Set the proxy mode and persist */
export function setProxyMode(mode) {
  proxyMode.value = mode
  writeLocal('proxy-mode', mode)
}

// ═══════════════════════════════════════════════════════════════════════════
// STARTUP PROBES & R2 HEALTH CIRCUIT BREAKER
// ═══════════════════════════════════════════════════════════════════════════

function buildR2HealthUrl() {
  return `${r2Base.value}/v1/health.webp`
}

function probeR2Health(bustCache = false) {
  if (!isR2Enabled() || typeof Image === 'undefined' || isOffline()) return Promise.resolve()
  if (r2ProbeInFlight) return Promise.resolve()
  r2ProbeInFlight = true
  r2LastProbeAt = Date.now()
  return new Promise(resolve => {
    let settled = false
    const img = new Image()
    img.referrerPolicy = 'no-referrer'

    const finish = (ok) => {
      if (settled) return
      settled = true
      if (r2ProbeTimeoutId) {
        clearTimeout(r2ProbeTimeoutId)
        r2ProbeTimeoutId = null
      }
      img.onload = null
      img.onerror = null
      r2ProbeInFlight = false
      if (ok) {
        const wasBlocked = tierStatus.value.r2 === 'blocked'
        r2ConsecutiveFailures = 0
        tierStatus.value.r2 = 'ok'
        if (wasBlocked) {
          for (const set of failedTiersByFileId.values()) {
            set.delete('r2')
          }
        }
      } else {
        tierStatus.value.r2 = 'blocked'
      }
      resolve()
    }

    r2ProbeTimeoutId = setTimeout(() => {
      img.src = ''
      finish(false)
    }, R2_PROBE_TIMEOUT_MS)

    img.onload = () => finish(true)
    img.onerror = () => finish(false)
    const base = buildR2HealthUrl()
    img.src = bustCache ? `${base}?t=${Date.now()}` : base
  })
}

function maybeScheduleR2RecoveryProbe() {
  if (
    isR2Enabled()
    && tierStatus.value.r2 === 'blocked'
    && !r2ProbeInFlight
    && (Date.now() - r2LastProbeAt >= R2_RECOVERY_REPROBE_MS)
  ) {
    probeR2Health(true)
  }
}

/**
 * Probe all active tiers in parallel to determine reachability.
 * Uses /v1/health.webp for R2 and a known Google Drive file ID for Drive tiers.
 * @param {string} [testFileId] - A known-public Google Drive file ID
 */
export function checkAllTiers(testFileId) {
  if (typeof Image === 'undefined' || isOffline()) return Promise.resolve()
  const probes = []

  if (isR2Enabled()) {
    probes.push(probeR2Health(false))
  }

  if (testFileId) {
    for (const tier of ['wsrv', 'lh3', 'thumbnail']) {
      probes.push(new Promise(resolve => {
        const img = new Image()
        img.referrerPolicy = 'no-referrer'
        img.onload = () => {
          tierStatus.value[tier] = 'ok'
          if (tier === 'wsrv') wsrvProbedBlocked = false
          resolve()
        }
        img.onerror = () => {
          tierStatus.value[tier] = 'blocked'
          if (tier === 'wsrv') wsrvProbedBlocked = true
          resolve()
        }

        let src
        if (tier === 'wsrv') src = buildWsrvUrl(testFileId, 1) + '&t=' + Date.now()
        else if (tier === 'lh3') src = buildLh3Url(testFileId, 1)
        else src = buildThumbnailUrl(testFileId, 1)
        img.src = src
      }))
    }
  }

  return Promise.all(probes)
}

export function checkWsrvForUrl(originalUrl) {
  if (!originalUrl) return Promise.resolve(false)
  const probeUrl = getThumbnailUrl(originalUrl)
  if (!probeUrl.includes('wsrv.nl')) {
    if (tierStatus.value.wsrv === 'blocked') tierStatus.value.wsrv = 'unknown'
    return Promise.resolve(false)
  }
  return new Promise(resolve => {
    const img = new Image()
    img.referrerPolicy = 'no-referrer'
    img.onload = () => {
      tierStatus.value.wsrv = 'ok'
      wsrvProbedBlocked = false
      wsrvFailedUrls.delete(unwrapWsrvUrl(probeUrl))
      resolve(true)
    }
    img.onerror = () => {
      wsrvFailedUrls.add(unwrapWsrvUrl(probeUrl))
      if (tierStatus.value.wsrv !== 'ok') tierStatus.value.wsrv = 'blocked'
      resolve(false)
    }
    img.src = `${probeUrl}&probe=${Date.now()}`
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// R2 ORIGIN CHECK & RUNTIME LOAD / FAILURE DETECTION
// ═══════════════════════════════════════════════════════════════════════════

const DEFAULT_R2_ORIGIN = new URL(DEFAULT_R2_MEDIA_BASE).origin
let cachedR2BaseForOrigins = null
let cachedAllowedR2Origins = new Set([DEFAULT_R2_ORIGIN])

function getAllowedR2Origins() {
  if (cachedR2BaseForOrigins === r2Base.value) return cachedAllowedR2Origins
  cachedR2BaseForOrigins = r2Base.value
  const origins = new Set([DEFAULT_R2_ORIGIN])
  if (r2Base.value) {
    try { origins.add(new URL(r2Base.value).origin) } catch { /* ignore */ }
  }
  cachedAllowedR2Origins = origins
  return origins
}

function matchR2Url(url) {
  if (!url || typeof url !== 'string') return null
  try {
    const parsed = new URL(url)
    if (!getAllowedR2Origins().has(parsed.origin)) return null
    const photoMatch = parsed.pathname.match(/^\/v1\/(roi|thumb)\/([a-zA-Z0-9_-]+)\.webp$/)
    if (photoMatch) return { kind: photoMatch[1], fileId: photoMatch[2] }
    if (parsed.pathname === '/v1/health.webp') return { kind: 'health', fileId: null }
    return null
  } catch {
    return null
  }
}

function detectTier(url) {
  if (!url) return null
  if (matchR2Url(url)) return 'r2'
  if (url.includes('wsrv.nl')) return 'wsrv'
  if (url.includes('lh3.google')) return 'lh3'
  if (url.includes('drive.google.com/thumbnail') || url.includes('drive.google')) return 'thumbnail'
  return null
}

function markPhotoTierFailed(fileId, tier) {
  if (!fileId || !tier) return
  let set = failedTiersByFileId.get(fileId)
  if (!set) {
    set = new Set()
    failedTiersByFileId.set(fileId, set)
  }
  set.add(tier)
}

function hasPhotoFailed(fileId, tier) {
  return Boolean(fileId && failedTiersByFileId.get(fileId)?.has(tier))
}

/**
 * Record a successful image load: resets the R2 consecutive-failure circuit breaker.
 */
export function notifyTierLoaded(url) {
  const tier = detectTier(url)
  if (!tier) return
  if (tier === 'r2') {
    r2ConsecutiveFailures = 0
    tierStatus.value.r2 = 'ok'
  } else if (tier === 'wsrv') {
    wsrvProbedBlocked = false
    tierStatus.value.wsrv = 'ok'
  } else if (tierStatus.value[tier] === 'unknown') {
    tierStatus.value[tier] = 'ok'
  }
}

/**
 * Called from explicit image error handlers when an image fails to load.
 * For R2: marks failed for THIS fileId only (never immediately blocks R2 globally)
 * and re-probes /v1/health.webp after >= 8 consecutive R2 failures (+30s debounce).
 * For wsrv: records per-URL / per-photo failure without globally bypassing wsrv for
 * unrelated Drive photos (only startup probe failure sets global wsrvProbedBlocked).
 * @param {string} url - The resolved URL that failed to load
 */
export function notifyTierFailed(url) {
  if (!url) return
  const tier = detectTier(url)
  if (!tier) return

  const fileId = extractGoogleDriveFileId(url)
  if (tier === 'r2') {
    markPhotoTierFailed(fileId, 'r2')
    r2ConsecutiveFailures += 1
    if (
      isR2Enabled()
      && r2ConsecutiveFailures >= R2_CIRCUIT_THRESHOLD
      && !r2ProbeInFlight
      && (Date.now() - r2LastProbeAt >= R2_PROBE_DEBOUNCE_MS)
    ) {
      probeR2Health(true)
    }
    return
  }

  if (tier === 'wsrv') {
    wsrvFailedUrls.add(unwrapWsrvUrl(url))
    markPhotoTierFailed(fileId, 'wsrv')
    if (tierStatus.value.wsrv !== 'ok') tierStatus.value.wsrv = 'blocked'
  } else if (tier === 'lh3') {
    markPhotoTierFailed(fileId, 'lh3')
    tierStatus.value.lh3 = 'blocked'
  } else if (tier === 'thumbnail') {
    markPhotoTierFailed(fileId, 'thumbnail')
    tierStatus.value.thumbnail = 'blocked'
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// INTERNAL HELPERS
// ═══════════════════════════════════════════════════════════════════════════

/** App-base URL of an image shipped with the atlas, or null for any absolute, `//` or `data:` URL. */
function localImageUrl(url) {
  if (!url || /^([a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return null
  return `${import.meta.env.BASE_URL || '/'}${url.replace(/^\/+/, '')}`
}

/**
 * Extract the inner URL from a wsrv.nl proxy URL.
 * Returns the original URL unchanged if it's not a wsrv.nl URL.
 */
function unwrapWsrvUrl(url) {
  if (!url || !url.includes('wsrv.nl')) return url
  try {
    const urlObj = new URL(url)
    return urlObj.searchParams.get('url') || url
  } catch {
    return url
  }
}

/**
 * Extract a Google Drive file ID from various URL patterns, including configured/known
 * R2 `/v1/(roi|thumb)/<id>.webp`, Drive uc/file/thumbnail, lh3, and wsrv-wrapped URLs.
 * Returns null for non-Drive / unrelated-host URLs.
 */
export function extractGoogleDriveFileId(url) {
  if (!url) return null

  // Unwrap wsrv.nl proxy URLs first
  const cleanUrl = unwrapWsrvUrl(url)

  // Configured or canonical R2 display/thumb WebP only (never unrelated origins)
  const r2Info = matchR2Url(cleanUrl)
  if (r2Info?.fileId) return r2Info.fileId

  try {
    const urlObj = new URL(cleanUrl)
    const host = urlObj.hostname

    if (host === 'drive.google.com') {
      const id = urlObj.searchParams.get('id')
      if (id) return id
      const match = urlObj.pathname.match(/\/file\/d\/([^/]+)/)
      if (match) return match[1]
    }

    if (host === 'drive.usercontent.google.com') {
      return urlObj.searchParams.get('id') || null
    }

    if (host === 'lh3.googleusercontent.com') {
      const match = urlObj.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/)
      if (match) return match[1]
    }
  } catch {
    const match = cleanUrl.match(/[?&]id=([a-zA-Z0-9_-]+)/)
    if (match) return match[1]
  }
  return null
}

// ── URL builders ─────────────────────────────────────────────────────────

function buildR2Url(fileId, width) {
  const variant = r2HasThumbs.value && width <= 400 ? 'thumb' : 'roi'
  return `${r2Base.value}/v1/${variant}/${fileId}.webp`
}

function buildWsrvUrl(fileId, width) {
  const inner = encodeURIComponent(`https://drive.google.com/uc?id=${fileId}`)
  return `https://wsrv.nl/?url=${inner}&w=${width}&q=85&output=webp`
}

function buildWsrvExternalUrl(originalUrl, width) {
  const cleanUrl = prepareExternalImageUrl(unwrapWsrvUrl(originalUrl), width)
  const inner = encodeURIComponent(cleanUrl)
  return `https://wsrv.nl/?url=${inner}&w=${width}&q=85&output=webp`
}

function shouldSkipWsrvExternalUrl(originalUrl) {
  try {
    return wsrvOversizedHosts.has(new URL(unwrapWsrvUrl(originalUrl)).hostname)
  } catch {
    return false
  }
}

function prepareExternalImageUrl(url, width) {
  return resizeIiifUrl(preferHttpsUrl(url), width)
}

function resizeIiifUrl(url, width) {
  if (!url) return url
  try {
    const parsed = new URL(url)
    const parts = parsed.pathname.split('/')
    const iiifIndex = parts.findIndex(part => part === 'iiif')
    if (iiifIndex < 0 || parts[iiifIndex + 1] !== '2') return url

    const defaultIndex = parts.lastIndexOf('default.jpg')
    if (defaultIndex < 0) return url

    const sizeIndex = defaultIndex - 2
    if (sizeIndex <= iiifIndex + 2) return url
    if (!['full', 'max'].includes(parts[sizeIndex])) return url

    const boundedWidth = Math.max(1, Math.round(Number(width) || 1600))
    parts[sizeIndex] = `${boundedWidth},`
    parsed.pathname = parts.join('/')
    return parsed.toString()
  } catch {
    return url
  }
}

function preferHttpsUrl(url) {
  if (!url || !url.startsWith('http://')) return url
  try {
    const parsed = new URL(url)
    const hostname = parsed.hostname
    const isIpv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)
    const isLocal = hostname === 'localhost' || hostname.endsWith('.local')
    if (isIpv4 || isLocal) return url
    parsed.protocol = 'https:'
    return parsed.toString()
  } catch {
    return url
  }
}

function buildLh3Url(fileId, width) {
  return `https://lh3.googleusercontent.com/d/${fileId}=w${width}`
}

function buildThumbnailUrl(fileId, width) {
  return `https://drive.google.com/thumbnail?id=${fileId}&sz=w${width}`
}

function uniqueUrls(urls) {
  const seen = new Set()
  return urls.filter(url => {
    if (!url || seen.has(url)) return false
    seen.add(url)
    return true
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// CORE RESOLUTION
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Resolve an image URL to the best available source.
 * - Google Drive images -> R2 Tier-0 (when enabled) -> wsrv -> lh3 -> thumbnail
 * - Non-Drive images -> wsrv.nl in auto/r2/wsrv mode, direct otherwise
 */
function resolveUrl(originalUrl, width) {
  if (!originalUrl) return ''
  const localUrl = localImageUrl(originalUrl)
  if (localUrl) return localUrl

  const fileId = extractGoogleDriveFileId(originalUrl) // unwraps wsrv.nl internally
  const cleanOriginalUrl = unwrapWsrvUrl(originalUrl)
  const wsrvFailedForUrl = wsrvFailedUrls.has(cleanOriginalUrl)

  const mode = effectiveProxyMode()

  if (mode === 'off') return resizeIiifUrl(cleanOriginalUrl, width)

  if (!fileId) {
    if ((mode === 'auto' || mode === 'r2') && shouldSkipWsrvExternalUrl(originalUrl)) {
      return prepareExternalImageUrl(cleanOriginalUrl, width)
    }
    if ((mode === 'auto' || mode === 'r2') && !wsrvFailedForUrl) {
      return buildWsrvExternalUrl(originalUrl, width)
    }
    if (mode === 'wsrv') return buildWsrvExternalUrl(originalUrl, width)
    return resizeIiifUrl(unwrapWsrvUrl(originalUrl), width)
  }

  if (mode === 'auto') {
    maybeScheduleR2RecoveryProbe()
    if (isR2Enabled() && tierStatus.value.r2 !== 'blocked' && !hasPhotoFailed(fileId, 'r2')) {
      return buildR2Url(fileId, width)
    }
    if (!wsrvProbedBlocked && !wsrvFailedForUrl && !hasPhotoFailed(fileId, 'wsrv')) {
      return buildWsrvUrl(fileId, width)
    }
    if (tierStatus.value.lh3 !== 'blocked' && !hasPhotoFailed(fileId, 'lh3')) {
      return buildLh3Url(fileId, width)
    }
    return buildThumbnailUrl(fileId, width)
  }

  // Manual modes
  if (mode === 'r2') {
    if (hasPhotoFailed(fileId, 'r2')) return buildWsrvUrl(fileId, width)
    return buildR2Url(fileId, width)
  }
  if (mode === 'wsrv') return buildWsrvUrl(fileId, width)
  if (mode === 'lh3') return buildLh3Url(fileId, width)
  if (mode === 'thumbnail') return buildThumbnailUrl(fileId, width)

  return unwrapWsrvUrl(originalUrl)
}

// ═══════════════════════════════════════════════════════════════════════════
// PUBLIC API — preserves all existing signatures
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Get optimized image URL (full size for gallery display)
 */
export function getProxiedUrl(originalUrl, options = {}) {
  return resolveUrl(originalUrl, options.width || 2000)
}

/**
 * Return the original/direct URL behind any selected proxy tier.
 * Used as a last-mile fallback when a cache/proxy request stalls.
 */
export function getDirectImageUrl(originalUrl) {
  return localImageUrl(originalUrl) ?? unwrapWsrvUrl(originalUrl)
}

/**
 * Return all useful URLs for an image, ordered from preferred to fallback.
 * The first candidate respects the current cache mode; later candidates are
 * fallback tiers used when the preferred candidate fails or stalls.
 */
export function getImageUrlCandidates(originalUrl, options = {}) {
  if (!originalUrl) return []
  const localUrl = localImageUrl(originalUrl)
  if (localUrl) return [localUrl]
  // Photos of other sites are online only. Read reactively, so they come back with the connection.
  if (!online.value) return []
  const width = options.width || 2000
  const primary = resolveUrl(originalUrl, width)
  const mode = effectiveProxyMode()
  const cleanOriginalUrl = unwrapWsrvUrl(originalUrl)
  const sizedOriginalUrl = resizeIiifUrl(cleanOriginalUrl, width)
  const httpsOriginalUrl = prepareExternalImageUrl(cleanOriginalUrl, width)
  const fileId = extractGoogleDriveFileId(originalUrl)

  if (mode === 'r2') {
    if (!fileId) {
      return uniqueUrls([primary, httpsOriginalUrl, sizedOriginalUrl])
    }
    return uniqueUrls([primary, buildWsrvUrl(fileId, width)])
  }

  if (mode !== 'auto') return primary ? [primary] : []

  if (!fileId) {
    return uniqueUrls([primary, httpsOriginalUrl, sizedOriginalUrl])
  }

  const wsrvFailedForUrl = wsrvFailedUrls.has(cleanOriginalUrl)
  const candidates = [primary]
  if (isR2Enabled() && tierStatus.value.r2 !== 'blocked' && !hasPhotoFailed(fileId, 'r2')) {
    candidates.push(buildR2Url(fileId, width))
  }
  if (!wsrvProbedBlocked && !wsrvFailedForUrl && !hasPhotoFailed(fileId, 'wsrv')) {
    candidates.push(buildWsrvUrl(fileId, width))
  }
  if (tierStatus.value.lh3 !== 'blocked' && !hasPhotoFailed(fileId, 'lh3')) {
    candidates.push(buildLh3Url(fileId, width))
  }
  if (tierStatus.value.thumbnail !== 'blocked' && !hasPhotoFailed(fileId, 'thumbnail')) {
    candidates.push(buildThumbnailUrl(fileId, width))
  }
  candidates.push(buildThumbnailUrl(fileId, width), cleanOriginalUrl)

  return uniqueUrls(candidates)
}

/**
 * Get thumbnail URL (medium size for previews, popups, mimicry cards)
 */
export function getThumbnailUrl(originalUrl, width = 400) {
  return resolveUrl(originalUrl, width)
}

/**
 * Get small thumbnail for table rows
 */
export function getTableThumbnailUrl(originalUrl) {
  return resolveUrl(originalUrl, 120)
}
