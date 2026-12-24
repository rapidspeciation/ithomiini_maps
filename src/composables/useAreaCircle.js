import { onUnmounted, watch } from 'vue'
import { useAreaSummaryStore } from '../stores/areaSummary'
import { generateCirclePolygon, getThemeAccentColor, removeLayerAndSource } from '../utils/mapHelpers'

const SOURCE = 'area-summary'
const OUTSIDE = 'area-summary-outside'
const EDGE = 'area-summary-edge'
const SHEET_SHARE = 0.62 // of the map's height, as in AreaSummary.vue

/**
 * The Area summary on the map: its circle, everything outside it faded, and the choice of a new centre by clicking.
 * `visible()` is false while the map is a figure; `phone()` says that the summary covers the lower part of the map.
 */
export function useAreaCircle(map, { isDarkBasemap, visible, phone }) {
  const area = useAreaSummaryStore()
  let watched = null
  let container = null

  function shapes() {
    const circle = generateCirclePolygon(area.centre.lng, area.centre.lat, area.radius, 256)
    const world = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]
    const feature = (type, coordinates) => ({ type: 'Feature', properties: {}, geometry: { type, coordinates } })
    return { type: 'FeatureCollection', features: [feature('Polygon', [world, circle]), feature('LineString', circle)] }
  }

  function draw() {
    if (!map.value) return
    if (!area.centre || !visible()) {
      removeLayerAndSource(map.value, OUTSIDE)
      removeLayerAndSource(map.value, EDGE, SOURCE)
      return
    }
    if (map.value.getSource(SOURCE)) map.value.getSource(SOURCE).setData(shapes())
    else map.value.addSource(SOURCE, { type: 'geojson', data: shapes(), tolerance: 0 })
    if (!map.value.getLayer(OUTSIDE)) {
      map.value.addLayer({ id: OUTSIDE, type: 'fill', source: SOURCE, filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': isDarkBasemap() ? '#0b0b14' : '#f4f5f7', 'fill-opacity': 0.62, 'fill-antialias': false } })
    }
    if (!map.value.getLayer(EDGE)) {
      map.value.addLayer({ id: EDGE, type: 'line', source: SOURCE, filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': getThemeAccentColor(), 'line-width': 2.5 } })
    }
  }

  // Data layers are added again when the filters or the basemap change; the fade belongs over them.
  function keepOnTop() {
    if (!area.centre || !visible()) return
    try {
      if (!map.value.getLayer(EDGE)) return draw()
      const order = map.value.getLayersOrder()
      if (order.at(-1) === EDGE && order.at(-2) === OUTSIDE) return
      map.value.moveLayer(OUTSIDE)
      map.value.moveLayer(EDGE)
    } catch { /* The new style is still loading; it announces itself again. */ }
  }

  function fit() {
    if (!map.value || !area.centre) return
    const ring = generateCirclePolygon(area.centre.lng, area.centre.lat, area.radius, 4)
    const { clientHeight } = map.value.getContainer()
    // On a phone the summary covers the lower part, and the menu the top.
    const padding = phone() ? { top: 76, bottom: Math.round(clientHeight * SHEET_SHARE) + 12, left: 16, right: 16 } : 32
    map.value.fitBounds([[ring[3][0], ring[2][1]], [ring[1][0], ring[0][1]]], { padding, duration: 350 })
  }

  // ── Choosing the centre: one click, taken before the map can open a marker's card. A drag still moves the map. ──
  let pressedAt = null
  const onPress = event => { pressedAt = [event.clientX, event.clientY] }
  function onPick(event) {
    if (!area.picking || !event.target.closest?.('.maplibregl-canvas-container')) return
    if (pressedAt && Math.hypot(event.clientX - pressedAt[0], event.clientY - pressedAt[1]) > 4) return
    event.stopPropagation()
    const box = container.getBoundingClientRect()
    area.open(map.value.unproject([event.clientX - box.left, event.clientY - box.top]))
  }
  const onKey = event => { if (event.key === 'Escape') area.picking = false }
  watch(() => area.picking, picking => document[picking ? 'addEventListener' : 'removeEventListener']('keydown', onKey))

  function attach() {
    watched = map.value
    container = map.value.getContainer()
    container.addEventListener('pointerdown', onPress, true)
    container.addEventListener('click', onPick, true)
    watched.on('styledata', keepOnTop)
    draw()
  }

  watch([() => area.centre, () => area.radius, visible], () => { if (watched) draw() })

  onUnmounted(() => {
    document.removeEventListener('keydown', onKey)
    container?.removeEventListener('pointerdown', onPress, true)
    container?.removeEventListener('click', onPick, true)
  })

  return { attach, fit }
}
