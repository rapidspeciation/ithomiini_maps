/**
 * Composable for rendering SDM prediction rasters on the MapLibre map.
 * Uses sdmStore.selectedSpecies (independent from occurrence filter).
 *
 * - 1 species → single warm heatmap
 * - 2 species → dual overlay (warm + cool) for range comparison
 */
import { isOffline, online } from '../utils/connectivity'
import { watch, computed, ref } from 'vue'
import { useSDMStore } from '../stores/sdm'
import { removeLayerAndSource } from '../utils/mapHelpers'
import { log } from '../utils/logger'
import { SDM_ZONE, SUITABILITY_MIN, SUITABILITY_RAMPS, novelHatch, zoneColor } from '../utils/suitabilityRamp'

export * from '../utils/suitabilityRamp'

const SDM_LAYER_PREFIX = 'sdm-layer'
const SDM_SOURCE_PREFIX = 'sdm-source'
const SCIENTIFIC_LAYERS = new Set([
  'range-fill', 'range-outline', 'range-points', 'heatmap-layer',
  'cluster-extent-dynamic', 'cluster-extent-dynamic-outline',
  'cluster-points-layer', 'clusters', 'cluster-count',
  'points-halo', 'points-layer', 'points-hover', 'points-highlight',
])
// Borders and site labels are read over the raster, so it goes below them too.
const OVERLAY_PREFIXES = ['host-plant-layer', 'country-boundaries-', 'collection-locality-']

function firstScientificLayer(map) {
  return map.getStyle()?.layers?.find(layer =>
    SCIENTIFIC_LAYERS.has(layer.id) || OVERLAY_PREFIXES.some(prefix => layer.id.startsWith(prefix))
  )?.id
}

// Nodata in normalized buffers is -9999 (float32 GeoTIFFs use -9999; uint8
// GeoTIFFs store 0..254 -> suitability 0..1 with 255 / GDAL_NODATA as nodata).
const NODATA_SENTINEL = -9999
const UINT8_SCALE_MAX = 254.0
// Extension rasters flagged `ext_novelty_bit7`: bit 7 marks novel climate and the low bits hold 0..126.
const NOVELTY_BIT = 128
const NOVELTY_SCALE_MAX = 126.0

export function detectUint8Raster(values, sampleFormat, bitsPerSample) {
  if (values instanceof Uint8Array) return true
  const sf = Array.isArray(sampleFormat) ? sampleFormat[0] : sampleFormat
  const bps = Array.isArray(bitsPerSample) ? bitsPerSample[0] : bitsPerSample
  return bps === 8 && (sf === 1 || sf == null)
}

function resolveNoDataValue(isUint8, gdalNoData) {
  if (typeof gdalNoData === 'number' && Number.isFinite(gdalNoData)) return gdalNoData
  return isUint8 ? 255 : NODATA_SENTINEL
}

/**
 * Normalize and merge core + optional extension GeoTIFF sample buffers into a
 * Float32Array of suitability values in [0, 1] with -9999 for nodata, and a
 * parallel Uint8Array of SDM_ZONE codes.
 * For uint8 rasters, nodata (255 or GDAL_NODATA) is masked BEFORE scaling
 * valid values 0..254 by 1/254. Core pixels always win over extension pixels.
 * With `noveltyBit7` a uint8 extension holds suitability * 126, plus 128 where the
 * climate is novel; 127 is never written, so it is dropped as nodata. Without it
 * the extension uses the older 1/254 scale and has no novel zone.
 */
export function mergeRasterBuffers(coreData, extData = null, { noveltyBit7 = false } = {}) {
  const len = coreData.values.length
  const values = new Float32Array(len)
  const zones = new Uint8Array(len)
  const cArr = coreData.values
  const cU8 = Boolean(coreData.isUint8)
  const cNd = resolveNoDataValue(cU8, coreData.noData)
  const hasCustomCNd = !cU8 && typeof coreData.noData === 'number' && Number.isFinite(coreData.noData)

  const eArr = extData ? extData.values : null
  const eU8 = Boolean(extData?.isUint8)
  const eNd = extData ? resolveNoDataValue(eU8, extData.noData) : NODATA_SENTINEL
  const hasCustomENd = Boolean(
    extData && !eU8 && typeof extData.noData === 'number' && Number.isFinite(extData.noData)
  )

  for (let i = 0; i < len; i++) {
    const cRaw = cArr[i]
    let validCore = false
    let val = NODATA_SENTINEL
    let zone = SDM_ZONE.NODATA

    if (cU8) {
      // Valid uint8 suitability spans 0..254 (scaled by 1/254); 255 is always reserved as nodata.
      if (cRaw !== cNd && cRaw !== 255) {
        val = cRaw / UINT8_SCALE_MAX
        validCore = true
      }
    } else if (!Number.isNaN(cRaw) && cRaw > -9990 && (!hasCustomCNd || cRaw !== cNd)) {
      val = cRaw
      validCore = true
    }

    if (!validCore && eArr) {
      const eRaw = eArr[i]
      if (eU8) {
        if (eRaw !== eNd && eRaw !== 255) {
          if (!noveltyBit7) {
            val = eRaw / UINT8_SCALE_MAX
            zone = SDM_ZONE.ANALOG
          } else if (eRaw !== 127) {
            val = (eRaw & 127) / NOVELTY_SCALE_MAX
            zone = eRaw >= NOVELTY_BIT ? SDM_ZONE.NOVEL : SDM_ZONE.ANALOG
          }
        }
      } else if (!Number.isNaN(eRaw) && eRaw > -9990 && (!hasCustomENd || eRaw !== eNd)) {
        val = eRaw
        zone = SDM_ZONE.ANALOG
      }
    }

    values[i] = val
    zones[i] = validCore ? SDM_ZONE.CORE : zone
  }

  return { values, zones }
}

/** [west, south, east, north] of the suitability the map draws, or null when it draws none. Novel climate shows none. */
export function visibleExtent({ values, zones, width, height, bbox: [west, south, east, north] }) {
  let [left, right, top, bottom] = [width, -1, height, -1]
  for (let i = 0; i < values.length; i++) {
    if (!(values[i] >= SUITABILITY_MIN) || zones?.[i] === SDM_ZONE.NOVEL) continue
    const x = i % width
    const y = (i - x) / width
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  if (right < 0) return null
  const cellX = (east - west) / width
  const cellY = (north - south) / height
  return [west + left * cellX, north - (bottom + 1) * cellY, west + (right + 1) * cellX, north - top * cellY]
}

function hasCompatibleGrid(coreData, extData) {
  if (!extData) return false
  if (
    extData.width !== coreData.width ||
    extData.height !== coreData.height ||
    extData.values.length !== coreData.values.length
  ) {
    return false
  }
  const tol = 1e-4
  return (
    Math.abs(extData.bbox[0] - coreData.bbox[0]) < tol &&
    Math.abs(extData.bbox[1] - coreData.bbox[1]) < tol &&
    Math.abs(extData.bbox[2] - coreData.bbox[2]) < tol &&
    Math.abs(extData.bbox[3] - coreData.bbox[3]) < tol
  )
}

export function useSDMLayer(map) {
  const sdmStore = useSDMStore()
  const cursorValue = ref(null)
  const cursorPos = ref({ x: 0, y: 0 })
  const loadedRasters = new Map()
  const displayedSlots = [null, null]
  // Up to two visible species need four split TIFFs. Keep a little room for a
  // recent selection, but do not retain every raster a visitor has viewed.
  const tiffCache = new Map()
  const MAX_CACHED_TIFFS = 8
  let renderGeneration = 0

  const activeSpecies = computed(() => sdmStore.activeSpecies)

  function hasMapStyle(targetMap) {
    try { return !targetMap.getStyle || !!targetMap.getStyle() }
    catch { return false }
  }

  function removeAllLayers() {
    if (!map.value) return
    for (let i = 0; i < 2; i++) {
      try { removeLayerAndSource(map.value, `${SDM_LAYER_PREFIX}-${i}`, `${SDM_SOURCE_PREFIX}-${i}`) }
      catch { /* */ }
      displayedSlots[i] = null
    }
    loadedRasters.clear()
  }

  async function fetchTiffValues(url) {
    if (tiffCache.has(url)) {
      const cached = tiffCache.get(url)
      tiffCache.delete(url)
      tiffCache.set(url, cached)
      return cached
    }
    if (isOffline()) return null
    const pending = (async () => {
      const response = await fetch(url)
      if (!response.ok) return null
      const GeoTIFF = await import('geotiff')
      const arrayBuffer = await response.arrayBuffer()
      const tiff = await GeoTIFF.fromArrayBuffer(arrayBuffer)
      const image = await tiff.getImage()
      const data = await image.readRasters()
      const width = image.getWidth()
      const height = image.getHeight()
      const origin = image.getOrigin()
      const resolution = image.getResolution()
      const bbox = [
        origin[0],
        origin[1] + resolution[1] * height,
        origin[0] + resolution[0] * width,
        origin[1],
      ]
      const sampleFormat = image.getSampleFormat()
      const bitsPerSample = image.getBitsPerSample()
      const noData = image.getGDALNoData()
      const rawValues = data[0]
      const isUint8 = detectUint8Raster(rawValues, sampleFormat, bitsPerSample)
      return { values: rawValues, width, height, bbox, isUint8, noData }
    })()
    tiffCache.set(url, pending)
    while (tiffCache.size > MAX_CACHED_TIFFS) tiffCache.delete(tiffCache.keys().next().value)
    try { return await pending }
    catch (error) {
      if (tiffCache.get(url) === pending) tiffCache.delete(url)
      throw error
    }
  }

  async function prepareGeoTIFF(speciesName, ramp, showFullExtent, dark, hatch) {
    try {
      const basePath = import.meta.env.BASE_URL || '/'
      const safeName = speciesName.replace(/ /g, '_').toLowerCase()
      const coreUrl = `${basePath}data/sdm/species/${safeName}_ensemble_core.tif`
      const extUrl = `${basePath}data/sdm/species/${safeName}_ensemble_extension.tif`
      const fallbackUrl = `${basePath}data/sdm/species/${safeName}_ensemble.tif`

      // Try core/extension split first (new pipeline). Fall back to the
      // single full-ensemble raster if the split files aren't available
      // (legacy data, partial deploys).
      let coreData = await fetchTiffValues(coreUrl)
      let extData = coreData && showFullExtent ? await fetchTiffValues(extUrl) : null
      const usingSplit = !!coreData

      if (!usingSplit) {
        coreData = await fetchTiffValues(fallbackUrl)
        if (!coreData) { log.map.warn(`SDM: Could not load ${fallbackUrl}`); return }
      }

      const { width, height, bbox } = coreData
      if (extData && !hasCompatibleGrid(coreData, extData)) {
        log.map.warn(
          `SDM: Ignoring mismatched extension raster for ${speciesName} ` +
          `(core ${width}x${height} vs extension ${extData.width}x${extData.height})`
        )
        extData = null
      }
      // Merge core + extension into a normalized Float32Array suitability buffer.
      // Core wins where it has valid data; extension fills nodata pixels.
      const { values, zones } = mergeRasterBuffers(coreData, extData, { noveltyBit7: sdmStore.hasNoveltyFlag })

      // Reproject from equirectangular (EPSG:4326) to Web Mercator (EPSG:3857)
      // so the raster aligns with MapLibre's basemap. Without this, the canvas is
      // drawn as if each row is equal-height in lat — but Mercator stretches rows
      // more toward the poles. This causes a latitude-dependent shift.
      const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI / 180) / 2))
      const topMerc = mercY(bbox[3])
      const bottomMerc = mercY(bbox[1])
      const outHeight = height
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = outHeight
      const ctx = canvas.getContext('2d')
      const imageData = ctx.createImageData(width, outHeight)
      const dst = imageData.data

      const latStep = (bbox[3] - bbox[1]) / height
      for (let outY = 0; outY < outHeight; outY++) {
        // Convert output canvas row (Mercator Y) back to latitude, then to source row
        const frac = outY / outHeight
        const mercVal = topMerc - frac * (topMerc - bottomMerc)
        const lat = (Math.atan(Math.sinh(mercVal)) * 180) / Math.PI
        const srcY = Math.min(height - 1, Math.max(0, Math.floor((bbox[3] - lat) / latStep)))
        const srcRowOffset = srcY * width
        const dstRowOffset = outY * width

        for (let x = 0; x < width; x++) {
          const zone = zones[srcRowOffset + x]
          if (zone === SDM_ZONE.NODATA) continue
          // The hatch follows canvas rows, so its lines stay straight at every latitude.
          const [r, g, b, a] = zoneColor(ramp, values[srcRowOffset + x], zone, x, outY, dark, hatch ?? undefined)
          if (a === 0) continue
          const dstIdx = (dstRowOffset + x) * 4
          dst[dstIdx] = r
          dst[dstIdx + 1] = g
          dst[dstIdx + 2] = b
          dst[dstIdx + 3] = Math.round(a * 255)
        }
      }

      ctx.putImageData(imageData, 0, 0)
      const dataUrl = canvas.toDataURL('image/png')

      return { speciesName, values, zones, width, height, bbox, dataUrl }
    } catch (e) {
      log.map.error('SDM: Error loading GeoTIFF:', e)
    }
  }

  async function updateLayer() {
    const generation = ++renderGeneration
    const targetMap = map.value
    cursorValue.value = null
    const species = [...activeSpecies.value]
    if (!targetMap || !hasMapStyle(targetMap)) return

    const { showFullExtent, darkBasemap: dark } = sdmStore
    const pending = []
    // The hatch depends on how many species are drawn, so a raster showing one is redrawn when that changes.
    const hatchOf = index => (showFullExtent && sdmStore.hasNoveltyFlag ? novelHatch(index, species.length) : null)
    for (let index = 0; index < 2; index++) {
      const layerId = `${SDM_LAYER_PREFIX}-${index}`
      const sourceId = `${SDM_SOURCE_PREFIX}-${index}`
      const current = displayedSlots[index]
      try {
        if (species[index] && current?.speciesName === species[index] &&
            current.showFullExtent === showFullExtent && current.dark === dark && current.hatch === hatchOf(index) &&
            targetMap.getLayer(layerId) && targetMap.getSource(sourceId)) continue
      } catch { return } // A style swap can briefly remove MapLibre's style object.

      try { removeLayerAndSource(targetMap, layerId, sourceId) } catch { /* */ }
      if (current) loadedRasters.delete(current.speciesName)
      displayedSlots[index] = null
      if (species[index]) {
        pending.push({
          index,
          raster: prepareGeoTIFF(species[index], SUITABILITY_RAMPS[index], showFullExtent, dark, hatchOf(index))
        })
      }
    }
    if (pending.length === 0) { updateOpacity(); return }
    const rasters = await Promise.all(pending.map(item => item.raster))
    // A style change or selection can happen while the TIFF is in flight.
    if (generation !== renderGeneration || map.value !== targetMap || !hasMapStyle(targetMap)) return
    rasters.forEach((raster, pendingIndex) => {
      if (!raster) return
      const index = pending[pendingIndex].index
      const { speciesName, values, zones, width, height, bbox, dataUrl } = raster
      const sourceId = `${SDM_SOURCE_PREFIX}-${index}`
      const layerId = `${SDM_LAYER_PREFIX}-${index}`
      try {
        targetMap.addSource(sourceId, {
          type: 'image', url: dataUrl,
          coordinates: [[bbox[0], bbox[3]], [bbox[2], bbox[3]], [bbox[2], bbox[1]], [bbox[0], bbox[1]]]
        })
        const beforeLayer = firstScientificLayer(targetMap)
        targetMap.addLayer({
          id: layerId, type: 'raster', source: sourceId,
          paint: { 'raster-opacity': sdmStore.opacity, 'raster-fade-duration': 300 }
        }, beforeLayer)
        loadedRasters.set(speciesName, { values, zones, width, height, bbox })
        displayedSlots[index] = { speciesName, showFullExtent, dark, hatch: hatchOf(index) }
        log.map.info(`SDM: Loaded ${speciesName} (${width}x${height})`)
      } catch (error) {
        log.map.error('SDM: Error adding raster layer:', error)
      }
    })
  }

  function invalidatePending() {
    // The map style is about to be replaced. A pending decode must not add
    // its image source to the new style before that style's overlays are ready.
    renderGeneration++
    cursorValue.value = null
  }

  function updateOpacity() {
    if (!map.value || !hasMapStyle(map.value)) return
    for (let index = 0; index < 2; index++) {
      const layerId = `${SDM_LAYER_PREFIX}-${index}`
      try {
        if (map.value.getLayer(layerId))
          map.value.setPaintProperty(layerId, 'raster-opacity', sdmStore.opacity)
      } catch { return } // The style will be reconciled by onStyleIdle.
    }
  }

  function getSuitabilityAt(lng, lat) {
    const species = activeSpecies.value
    if (species.length === 0) return null

    const results = []
    for (const [speciesIndex, sp] of species.entries()) {
      const raster = loadedRasters.get(sp)
      if (!raster) continue

      const { values, zones, width, height, bbox } = raster
      const col = Math.floor((lng - bbox[0]) / (bbox[2] - bbox[0]) * width)
      const row = Math.floor((bbox[3] - lat) / (bbox[3] - bbox[1]) * height)

      if (col < 0 || col >= width || row < 0 || row >= height) continue

      const value = values[row * width + col]
      const zone = zones[row * width + col]
      // Novel climate is hatched whatever its value; elsewhere nothing is drawn below the display cut.
      if (zone === SDM_ZONE.NODATA || (zone !== SDM_ZONE.NOVEL && !(value >= SUITABILITY_MIN))) continue
      // Species without a value here are left out, so each result keeps the index of its own ramp.
      results.push({ species: sp, speciesIndex, value, zone })
    }

    return results.length > 0 ? results : null
  }

  /** Extents of the predictions on the map, one per species that has something drawn. */
  const getVisibleExtents = () => activeSpecies.value.map(species => loadedRasters.get(species))
    .filter(Boolean).map(visibleExtent).filter(Boolean)

  function onMouseMove(e) {
    if (activeSpecies.value.length === 0) { cursorValue.value = null; return }
    cursorValue.value = getSuitabilityAt(e.lngLat.lng, e.lngLat.lat)
    cursorPos.value = { x: e.point.x, y: e.point.y }
  }

  watch(activeSpecies, (species) => {
    updateLayer()
    if (map.value) {
      map.value.off('mousemove', onMouseMove)
      if (species.length > 0) map.value.on('mousemove', onMouseMove)
    }
    if (species.length === 0) cursorValue.value = null
  }, { deep: true })

  watch(() => sdmStore.opacity, updateOpacity)
  watch(() => sdmStore.showFullExtent, () => { if (activeSpecies.value.length > 0) updateLayer() })

  sdmStore.loadMetadata()
  watch(online, now => { if (now) sdmStore.loadMetadata() })

  return { removeAllLayers, updateLayer, invalidatePending, getSuitabilityAt, getVisibleExtents, cursorValue, cursorPos }
}
