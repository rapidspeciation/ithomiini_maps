import { ref } from 'vue'
import { removeLayerAndSource } from '../utils/mapHelpers'
import { MAP_STYLES } from '../utils/mapStyles'
import { log } from '../utils/logger'
import { isOffline } from '../utils/connectivity'
import { loadOfflineCountries } from '../utils/offlineBasemap'

// Built by scripts/build_country_borders.mjs from Natural Earth, and served with the app.
const BOUNDARIES_URL = `${import.meta.env?.BASE_URL || '/'}geo/countries.json`

// Styles with light/white land where borders need to be dark
const DARK_BORDER_STYLES = new Set([
  'stadia-toner' // White land despite being a "night" theme
])

function getBorderStyle(styleKey) {
  const config = MAP_STYLES[styleKey]
  const needsDarkBorders = DARK_BORDER_STYLES.has(styleKey) ||
    (config && config.theme === 'day')
  const isToner = styleKey === 'stadia-toner'

  return {
    color: needsDarkBorders ? '#000000' : '#ffffff',
    widthMultiplier: isToner ? 2 : 1
  }
}

/**
 * Lines two countries share. A figure draws only these: the outer edge of the country polygons is a coarse
 * coastline that would run beside the basemap's own.
 */
export function sharedBorders({ features }) {
  const rings = features.flatMap(({ geometry }) =>
    geometry?.type === 'Polygon' ? geometry.coordinates : geometry?.type === 'MultiPolygon' ? geometry.coordinates.flat() : [])
  const segmentKey = (a, b) => [a, b].map(String).sort().join('|')
  const uses = new Map()
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const key = segmentKey(ring[i - 1], ring[i])
      uses.set(key, (uses.get(key) || 0) + 1)
    }
  }
  const lines = []
  for (const ring of rings) {
    let line = null
    for (let i = 1; i < ring.length; i++) {
      const key = segmentKey(ring[i - 1], ring[i])
      if (!(uses.get(key) > 1)) { line = null; continue }
      uses.delete(key) // each shared segment is drawn once
      if (line) line.push(ring[i])
      else lines.push(line = [ring[i - 1], ring[i]])
    }
  }
  return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } }] }
}

/** `figureWidth()`: line width in px for the export figure, or null while exploring. */
export function useCountryBoundaries(map, currentStyle, { figureWidth = () => null } = {}) {
  const showBoundaries = ref(false)
  const boundariesFailed = ref(false)
  let sharedData = null
  let boundariesData = null
  let updateRun = 0

  const loadBoundaries = async () => {
    if (boundariesData) return boundariesData

    if (!isOffline()) {
      try {
        const response = await fetch(BOUNDARIES_URL)
        if (!response.ok) {
          // The server answered, so the file is missing: say so instead of quietly drawing coarser borders.
          boundariesFailed.value = true
          log.map.error('Failed to load country boundaries:', new Error(`HTTP ${response.status}`))
          return null
        }
        boundariesData = await response.json()
        boundariesFailed.value = false
        return boundariesData
      } catch (error) {
        log.map.warn('Country boundaries not fetched, using the offline ones:', error)
      }
    }
    try {
      // Coarser, so not kept: the next request tries the full file again.
      const data = await loadOfflineCountries()
      boundariesFailed.value = false
      return data
    } catch (error) {
      boundariesFailed.value = true
      log.map.error('Failed to load country boundaries:', error)
      return null
    }
  }

  const removeBoundariesLayers = () => {
    removeLayerAndSource(map.value, 'country-boundaries-fill')
    removeLayerAndSource(map.value, 'country-boundaries-casing')
    removeLayerAndSource(map.value, 'country-boundaries-line', 'country-boundaries')
  }

  const addBoundariesLayer = async () => {
    const run = ++updateRun
    if (!map.value?.getStyle()) return

    // If toggling off, just remove
    if (!showBoundaries.value) {
      removeBoundariesLayers()
      return
    }

    // Load data BEFORE removing old layers to avoid a gap if load is slow
    const data = await loadBoundaries()
    if (!data || !showBoundaries.value || run !== updateRun || !map.value?.getStyle()) return

    // Atomic remove + add: no gap where borders are missing
    removeBoundariesLayers()

    const borderStyle = getBorderStyle(currentStyle.value)
    const width = figureWidth()
    const shared = width ? (data === boundariesData ? (sharedData ??= sharedBorders(data)) : sharedBorders(data)) : null
    const beforeLayer = ['points-halo', 'points-layer'].find(id => map.value.getLayer(id))

    try {
      map.value.addSource('country-boundaries', {
        type: 'geojson',
        data: width ? shared : data,
        // Printed at several times the screen resolution, simplified lines look angular.
        ...(width && { tolerance: 0.05 })
      })

      map.value.addLayer({
        id: 'country-boundaries-fill',
        type: 'fill',
        source: 'country-boundaries',
        paint: { 'fill-color': 'transparent', 'fill-opacity': 0 }
      }, beforeLayer)

      // A figure's light lines get a dark edge, or they fade into the brightest suitability.
      const cased = width && borderStyle.color === '#ffffff'
      if (cased) {
        map.value.addLayer({
          id: 'country-boundaries-casing',
          type: 'line',
          source: 'country-boundaries',
          paint: { 'line-color': '#0b0f17', 'line-width': width * 2.6, 'line-opacity': 0.55 }
        }, beforeLayer)
      }

      map.value.addLayer({
        id: 'country-boundaries-line',
        type: 'line',
        source: 'country-boundaries',
        paint: {
          'line-color': borderStyle.color,
          'line-width': width ?? [
            'interpolate', ['linear'], ['zoom'],
            2, 0.5 * borderStyle.widthMultiplier,
            6, 1 * borderStyle.widthMultiplier,
            10, 1.5 * borderStyle.widthMultiplier
          ],
          'line-opacity': cased ? 1 : width ? 0.7 : 0.5
        }
      }, beforeLayer)
    } catch (err) {
      log.map.error('Error adding boundary layers:', err)
    }
  }

  const toggleBoundaries = () => {
    showBoundaries.value = !showBoundaries.value
    addBoundariesLayer()
  }

  return {
    showBoundaries,
    boundariesFailed,
    toggleBoundaries,
    addBoundariesLayer
  }
}
