// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkAllTiers,
  checkWsrvForUrl,
  DEFAULT_R2_MEDIA_BASE,
  effectiveProxyMode,
  extractGoogleDriveFileId,
  getProxyState,
  getProxiedUrl,
  getDirectImageUrl,
  getImageUrlCandidates,
  getThumbnailUrl,
  isR2Enabled,
  notifyTierFailed,
  notifyTierLoaded,
  resetProxyStateForTest,
  resolveDefaultR2Config,
  setProxyMode,
  setR2ConfigForTest,
} from '../imageProxy'
import { online } from '../connectivity'

describe('imageProxy', () => {
  beforeEach(() => {
    setR2ConfigForTest({ base: '', hasThumbs: false })
    resetProxyStateForTest()
  })

  it('proxies non-Drive images through wsrv in auto mode', () => {
    const url = 'http://54.72.131.62/iiif/2/TCD52005.jpg/full/full/0/default.jpg'
    const resolved = getThumbnailUrl(url)

    expect(resolved).toContain('https://wsrv.nl/')
    expect(resolved).toContain('w=400')
    expect(decodeURIComponent(new URL(resolved).searchParams.get('url')))
      .toBe('http://54.72.131.62/iiif/2/TCD52005.jpg/full/400,/0/default.jpg')
  })

  it.each(['auto', 'r2', 'wsrv', 'lh3', 'thumbnail', 'off'])('serves local atlas images from the app base in %s mode', mode => {
    setProxyMode(mode)
    const path = 'images/mimicry/hermathena.webp'
    const local = `${import.meta.env.BASE_URL || '/'}${path}`

    expect(getThumbnailUrl(path)).toBe(local)
    expect(getProxiedUrl(path)).toBe(local)
    expect(getDirectImageUrl(path)).toBe(local)
    expect(getImageUrlCandidates(path, { width: 400 })).toEqual([local])
  })

  it('keeps local atlas images while offline, when photos of other sites are left out', () => {
    online.value = false
    try {
      expect(getImageUrlCandidates('images/mimicry/hermathena.webp')).toHaveLength(1)
      expect(getImageUrlCandidates('https://example.org/a.jpg')).toEqual([])
    } finally { online.value = true }
  })

  it('does not treat absolute, protocol-relative or data URLs as local', () => {
    for (const url of ['https://example.org/a.jpg', 'HTTP://example.org/a.jpg', '//example.org/a.jpg', 'data:image/png;base64,AA==']) {
      expect(getDirectImageUrl(url)).toBe(url)
    }
    expect(getThumbnailUrl('https://example.org/a.jpg')).toContain('https://wsrv.nl/')
  })

  it('resizes IIIF URLs directly when cache is off', () => {
    setProxyMode('off')
    const url = 'http://54.72.131.62/iiif/2/TCD52005.jpg/full/full/0/default.jpg'

    expect(getProxiedUrl(url))
      .toBe('http://54.72.131.62/iiif/2/TCD52005.jpg/full/2000,/0/default.jpg')
    expect(getThumbnailUrl(url))
      .toBe('http://54.72.131.62/iiif/2/TCD52005.jpg/full/400,/0/default.jpg')
  })

  it('skips wsrv in auto mode for known oversized GBIF media hosts', () => {
    const url = 'https://d2jcv3kl45hlgi.cloudfront.net/1673d1acc62e9356a298ec4029744356.jpg'

    expect(getThumbnailUrl(url)).toBe(url)
    expect(getImageUrlCandidates(url, { width: 400 })).toEqual([url])
  })

  it('still allows manual wsrv mode for oversized GBIF media debugging', () => {
    setProxyMode('wsrv')
    const url = 'https://d2jcv3kl45hlgi.cloudfront.net/1673d1acc62e9356a298ec4029744356.jpg'

    expect(getThumbnailUrl(url)).toContain('https://wsrv.nl/')
  })

  it('falls back to the direct image once wsrv failed to load that image', () => {
    // A URL of its own: the list of images wsrv could not fetch is kept for the whole page session.
    const url = 'https://example.org/blocked-plant.jpg'
    notifyTierFailed(getProxiedUrl(url))

    expect(getProxiedUrl(url)).toBe(url)
    expect(getImageUrlCandidates(url, { width: 400 })[0]).toBe(url)
  })

  it('a global wsrv block alone does not bypass wsrv for other external images', () => {
    getProxyState().tierStatus.value.wsrv = 'blocked'
    const url = 'https://example.org/plant.jpg'

    expect(getProxiedUrl(url)).toContain('https://wsrv.nl/')
  })

  it('keeps Google Drive tier behavior for Drive images', () => {
    const url = 'https://drive.google.com/uc?id=abc123'

    expect(getThumbnailUrl(url)).toContain('https://wsrv.nl/')
    expect(decodeURIComponent(new URL(getThumbnailUrl(url)).searchParams.get('url')))
      .toBe('https://drive.google.com/uc?id=abc123')
  })

  it('returns original URLs when image cache is off', () => {
    setProxyMode('off')
    const plantUrl = 'https://example.org/plant.jpg'
    const driveUrl = 'https://drive.google.com/uc?id=abc123'

    expect(getProxiedUrl(plantUrl)).toBe(plantUrl)
    expect(getThumbnailUrl(driveUrl)).toBe(driveUrl)
  })

  it('exposes a direct fallback URL independent of the cache mode', () => {
    const plantUrl = 'https://example.org/plant.jpg'
    const wsrvUrl = getProxiedUrl(plantUrl)

    expect(getDirectImageUrl(wsrvUrl)).toBe(plantUrl)

    const driveUrl = 'https://drive.google.com/uc?id=abc123'
    expect(getDirectImageUrl(getProxiedUrl(driveUrl))).toBe(driveUrl)
  })

  it('returns ordered fallback candidates for Google Drive images', () => {
    const driveUrl = 'https://drive.google.com/uc?id=abc123'
    const candidates = getImageUrlCandidates(driveUrl, { width: 400 })

    expect(candidates[0]).toContain('https://wsrv.nl/')
    expect(candidates).toContain('https://lh3.googleusercontent.com/d/abc123=w400')
    expect(candidates).toContain('https://drive.google.com/thumbnail?id=abc123&sz=w400')
    expect(candidates).toContain(driveUrl)
  })

  it('returns direct external image fallback after wsrv in auto mode', () => {
    const plantUrl = 'https://example.org/plant.jpg'

    expect(getImageUrlCandidates(plantUrl, { width: 400 })).toEqual([
      getThumbnailUrl(plantUrl),
      plantUrl,
    ])
  })

  it('uses https variants for http external images before falling back to http', () => {
    const plantUrl = 'http://sweetgum.nybg.org/images3/1617/372/00687486.jpg'
    const candidates = getImageUrlCandidates(plantUrl, { width: 400 })

    expect(decodeURIComponent(new URL(candidates[0]).searchParams.get('url')))
      .toBe('https://sweetgum.nybg.org/images3/1617/372/00687486.jpg')
    expect(candidates).toContain('https://sweetgum.nybg.org/images3/1617/372/00687486.jpg')
    expect(candidates).toContain(plantUrl)
  })

  it('does not add fallback candidates in manual wsrv mode', () => {
    setProxyMode('wsrv')
    const plantUrl = 'https://example.org/plant.jpg'
    const candidates = getImageUrlCandidates(plantUrl, { width: 400 })

    expect(candidates).toEqual([getThumbnailUrl(plantUrl)])
    expect(candidates[0]).toContain('https://wsrv.nl/')
  })

  it('can re-check wsrv against a non-Drive image URL', async () => {
    const previousImage = global.Image
    class MockImage {
      set src(value) {
        this._src = value
        setTimeout(() => this.onload?.(), 0)
      }
      get src() { return this._src }
    }
    global.Image = MockImage
    getProxyState().tierStatus.value.wsrv = 'blocked'

    await checkWsrvForUrl('https://example.org/plant.jpg')

    expect(getProxyState().tierStatus.value.wsrv).toBe('ok')
    global.Image = previousImage
  })

  describe('Cloudflare R2 Tier-0', () => {
    const R2_BASE = 'https://wings-media.ithomiini-ikiam.com'

    it('defaults to wings-media R2 with thumbs in production/dev and disables in test or empty override', () => {
      expect(resolveDefaultR2Config({ MODE: 'production' })).toEqual({
        base: DEFAULT_R2_MEDIA_BASE,
        hasThumbs: true,
      })
      expect(resolveDefaultR2Config({ MODE: 'development' })).toEqual({
        base: DEFAULT_R2_MEDIA_BASE,
        hasThumbs: true,
      })
      expect(resolveDefaultR2Config({ MODE: 'production', VITE_R2_MEDIA_BASE: '' })).toEqual({
        base: '',
        hasThumbs: false,
      })
      expect(resolveDefaultR2Config({ MODE: 'production', VITE_R2_MEDIA_BASE: `${R2_BASE}/`, VITE_R2_HAS_THUMBS: '0' })).toEqual({
        base: R2_BASE,
        hasThumbs: false,
      })
      expect(resolveDefaultR2Config({ MODE: 'test', VITE_R2_MEDIA_BASE: R2_BASE })).toEqual({
        base: '',
        hasThumbs: false,
      })
    })

    it('serves /v1/thumb for <=400px and /v1/roi for full views when R2 is enabled', () => {
      setR2ConfigForTest({ base: R2_BASE, hasThumbs: true })
      const driveUrl = 'https://wsrv.nl/?url=https://drive.google.com/uc?id=FILE_ABC123&w=400&output=webp'

      expect(isR2Enabled()).toBe(true)
      expect(getThumbnailUrl(driveUrl, 400)).toBe(`${R2_BASE}/v1/thumb/FILE_ABC123.webp`)
      expect(getProxiedUrl(driveUrl, { width: 2000 })).toBe(`${R2_BASE}/v1/roi/FILE_ABC123.webp`)

      const candidates = getImageUrlCandidates(driveUrl, { width: 2000 })
      expect(candidates[0]).toBe(`${R2_BASE}/v1/roi/FILE_ABC123.webp`)
      expect(candidates[1]).toContain('https://wsrv.nl/')
      expect(candidates[2]).toBe('https://lh3.googleusercontent.com/d/FILE_ABC123=w2000')
      expect(candidates[3]).toBe('https://drive.google.com/thumbnail?id=FILE_ABC123&sz=w2000')
    })

    it('extracts Google Drive file IDs from R2 /v1/roi and /v1/thumb URLs', () => {
      expect(extractGoogleDriveFileId(`${R2_BASE}/v1/roi/1YOHCwH9SAh_mNxenT2HgnDYQ2QwfpNt5.webp`))
        .toBe('1YOHCwH9SAh_mNxenT2HgnDYQ2QwfpNt5')
      expect(extractGoogleDriveFileId(`${R2_BASE}/v1/thumb/abc-123_XYZ.webp?t=1`))
        .toBe('abc-123_XYZ')
      expect(extractGoogleDriveFileId('https://lh3.googleusercontent.com/d/abc123=w800'))
        .toBe('abc123')
      expect(extractGoogleDriveFileId('https://inaturalist-open-data.s3.amazonaws.com/photos/442585012/original.jpeg'))
        .toBeNull()
      // Unrelated host using /v1/thumb/... path must NEVER be treated as R2 or Google Drive
      expect(extractGoogleDriveFileId('https://example.org/v1/thumb/abc123.webp')).toBeNull()
      expect(extractGoogleDriveFileId('https://example.org/v1/roi/abc123.webp')).toBeNull()
    })

    it('isolates an unsynced R2 404 to that single photo without disabling R2 for siblings', () => {
      setR2ConfigForTest({ base: R2_BASE, hasThumbs: true })
      const missingUrl = 'https://drive.google.com/uc?id=UNSYNCED_1'
      const siblingUrl = 'https://drive.google.com/uc?id=SYNCED_2'

      notifyTierFailed(`${R2_BASE}/v1/roi/UNSYNCED_1.webp`)

      expect(getProxyState().tierStatus.value.r2).not.toBe('blocked')
      expect(getProxiedUrl(missingUrl)).toContain('https://wsrv.nl/')
      expect(getProxiedUrl(siblingUrl)).toBe(`${R2_BASE}/v1/roi/SYNCED_2.webp`)
      expect(getThumbnailUrl(siblingUrl)).toBe(`${R2_BASE}/v1/thumb/SYNCED_2.webp`)
    })

    it('triggers /v1/health.webp circuit breaker after 8 consecutive R2 failures and resets on load', async () => {
      const previousImage = global.Image
      const probedUrls = []
      class FailingHealthImage {
        set src(value) {
          this._src = value
          probedUrls.push(value)
          queueMicrotask(() => this.onerror?.())
        }
        get src() { return this._src }
      }
      global.Image = FailingHealthImage
      setR2ConfigForTest({ base: R2_BASE, hasThumbs: true })

      for (let i = 0; i < 7; i++) {
        notifyTierFailed(`${R2_BASE}/v1/roi/FAIL_${i}.webp`)
      }
      expect(probedUrls).toHaveLength(0)

      // A successful R2 load resets the consecutive failure counter
      notifyTierLoaded(`${R2_BASE}/v1/roi/OK_1.webp`)
      expect(getProxyState().tierStatus.value.r2).toBe('ok')
      for (let i = 0; i < 7; i++) {
        notifyTierFailed(`${R2_BASE}/v1/roi/FAIL_AFTER_${i}.webp`)
      }
      expect(probedUrls).toHaveLength(0)

      // 8th consecutive failure probes /v1/health.webp and blocks R2 when health fails
      notifyTierFailed(`${R2_BASE}/v1/roi/FAIL_AFTER_7.webp`)
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(probedUrls.some(u => u.startsWith(`${R2_BASE}/v1/health.webp`))).toBe(true)
      expect(getProxyState().tierStatus.value.r2).toBe('blocked')
      expect(getProxiedUrl('https://drive.google.com/uc?id=FRESH_9')).toContain('https://wsrv.nl/')

      global.Image = previousImage
    })

    it('never routes non-Drive host-plant, iNaturalist, or GBIF photos to R2', () => {
      setR2ConfigForTest({ base: R2_BASE, hasThumbs: true })
      const inatUrl = 'https://inaturalist-open-data.s3.amazonaws.com/photos/442585012/original.jpeg'
      const hostUrl = 'https://d2jcv3kl45hlgi.cloudfront.net/1673d1acc62e9356a298ec4029744356.jpg'

      expect(getProxiedUrl(inatUrl)).toContain('https://wsrv.nl/')
      expect(getProxiedUrl(inatUrl)).not.toContain(R2_BASE)
      expect(getProxiedUrl(hostUrl)).toBe(hostUrl)

      setProxyMode('r2')
      expect(getProxiedUrl(inatUrl)).toContain('https://wsrv.nl/')
      expect(getProxiedUrl(hostUrl)).toBe(hostUrl)
      expect(getImageUrlCandidates(inatUrl, { width: 400 })).toHaveLength(2)

      // Disabling R2 transparently maps saved manual r2 mode back to auto
      setR2ConfigForTest({ base: '', hasThumbs: false })
      expect(effectiveProxyMode()).toBe('auto')
    })

    it('probes /v1/health.webp in checkAllTiers when R2 is enabled', async () => {
      const previousImage = global.Image
      const probed = []
      class OkImage {
        set src(value) {
          this._src = value
          probed.push(value)
          setTimeout(() => this.onload?.(), 0)
        }
        get src() { return this._src }
      }
      global.Image = OkImage
      setR2ConfigForTest({ base: R2_BASE, hasThumbs: true })

      await checkAllTiers('TEST_DRIVE_ID')
      expect(probed).toContain(`${R2_BASE}/v1/health.webp`)
      expect(getProxyState().tierStatus.value.r2).toBe('ok')
      expect(getProxyState().tierStatus.value.wsrv).toBe('ok')

      global.Image = previousImage
    })

    it('keeps unknown-state wsrv failures per-URL without bypassing wsrv for unrelated Drive photos', () => {
      // One external photo failing on wsrv while tierStatus.wsrv is unknown must not disable wsrv for Drive
      notifyTierFailed('https://wsrv.nl/?url=https%3A%2F%2Fexample.org%2Fhuge.jpg&w=400&q=85&output=webp')
      const driveUrl = 'https://drive.google.com/uc?id=UNRELATED_DRIVE_1'
      expect(getProxiedUrl(driveUrl)).toContain('https://wsrv.nl/')
      expect(getImageUrlCandidates(driveUrl, { width: 400 })[0]).toContain('https://wsrv.nl/')
    })

    it('times out a hung R2 health probe after 8s and recovers via periodic re-probe after 120s', async () => {
      vi.useFakeTimers()
      const previousImage = global.Image
      let healthMode = 'hang'
      const probed = []
      class ControlledImage {
        set src(value) {
          this._src = value
          if (!value) return
          probed.push(value)
          if (healthMode === 'ok') {
            setTimeout(() => this.onload?.(), 10)
          }
          // when 'hang', never invokes onload or onerror
        }
        get src() { return this._src }
      }
      global.Image = ControlledImage
      setR2ConfigForTest({ base: R2_BASE, hasThumbs: true })

      try {
        const probePromise = checkAllTiers()
        await vi.advanceTimersByTimeAsync(8_100)
        await probePromise
        expect(getProxyState().tierStatus.value.r2).toBe('blocked')
        expect(getProxiedUrl('https://drive.google.com/uc?id=DURING_OUTAGE')).toContain('https://wsrv.nl/')

        // After 120s recovery window, next resolution triggers a background recovery probe
        healthMode = 'ok'
        notifyTierFailed(`${R2_BASE}/v1/roi/FAILED_DURING_OUTAGE.webp`)
        await vi.advanceTimersByTimeAsync(120_100)
        getProxiedUrl('https://drive.google.com/uc?id=TRIGGER_RECOVERY')
        await vi.advanceTimersByTimeAsync(50)

        expect(getProxyState().tierStatus.value.r2).toBe('ok')
        expect(getProxiedUrl('https://drive.google.com/uc?id=AFTER_RECOVERY')).toBe(`${R2_BASE}/v1/roi/AFTER_RECOVERY.webp`)
        // Recovery clears per-photo R2 outage marks so earlier failures return to R2
        expect(getProxiedUrl('https://drive.google.com/uc?id=FAILED_DURING_OUTAGE')).toBe(`${R2_BASE}/v1/roi/FAILED_DURING_OUTAGE.webp`)
        expect(probed.filter(u => u.includes('/v1/health.webp')).length).toBeGreaterThanOrEqual(2)
      } finally {
        global.Image = previousImage
        vi.useRealTimers()
      }
    })
  })
})
