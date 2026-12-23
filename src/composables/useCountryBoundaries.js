import { ref } from 'vue'
import { removeLayerAndSource } from '../utils/mapHelpers'
import { MAP_STYLES } from '../utils/mapStyles'
import { log } from '../utils/logger'

const BOUNDARIES_URL = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson'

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
  let sharedData = null
  let boundariesData = null
  let updateRun = 0

  const loadBoundaries = async () => {
    if (boundariesData) return boundariesData

    try {
      const response = await fetch(BOUNDARIES_URL)
      boundariesData = await response.json()
      return boundariesData
    } catch (error) {
      log.map.error('Failed to load country boundaries:', error)
      return null
    }
  }

  const addBoundariesLayer = async () => {
    const run = ++updateRun
    if (!map.value?.getStyle()) return

    // If toggling off, just remove
    if (!showBoundaries.value) {
      removeLayerAndSource(map.value, 'country-boundaries-fill')
      removeLayerAndSource(map.value, 'country-boundaries-line', 'country-boundaries')
      return
    }

    // Load data BEFORE removing old layers to avoid a gap if load is slow
    const data = await loadBoundaries()
    if (!data || !showBoundaries.value || run !== updateRun || !map.value?.getStyle()) return

    // Atomic remove + add: no gap where borders are missing
    removeLayerAndSource(map.value, 'country-boundaries-fill')
    removeLayerAndSource(map.value, 'country-boundaries-line', 'country-boundaries')

    const borderStyle = getBorderStyle(currentStyle.value)
    const width = figureWidth()
    if (width) sharedData ??= sharedBorders(data)
    const beforeLayer = ['points-halo', 'points-layer'].find(id => map.value.getLayer(id))

    try {
      map.value.addSource('country-boundaries', {
        type: 'geojson',
        data: width ? sharedData : data
      })

      map.value.addLayer({
        id: 'country-boundaries-fill',
        type: 'fill',
        source: 'country-boundaries',
        paint: { 'fill-color': 'transparent', 'fill-opacity': 0 }
      }, beforeLayer)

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
          'line-opacity': width ? 0.7 : 0.5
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
    toggleBoundaries,
    addBoundariesLayer
  }
}
