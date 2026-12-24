import { onUnmounted, watch } from 'vue'
import { useAreaSummaryStore } from '../stores/areaSummary'
import { generateCirclePolygon, getThemeAccentColor, removeLayerAndSource } from '../utils/mapHelpers'

const SOURCE = 'area-summary'
const OUTSIDE = 'area-summary-outside'
const EDGE = 'area-summary-edge'
const LABELS = 'collection-locality-labels' // the names of field sites, in useLocalityLayer.js
const SHEET_SHARE = 0.62 // of the map's height, as in AreaSummary.vue

/**
 * The largest circle in a `width` by `height` map that keeps `gap` pixels from its edges and from the `boxes`
 * ({ x, y, width, height }) over it; the middle of the map wins a tie. Returns { x, y, r }, or null when the
 * controls leave no room for a circle of `smallest` pixels.
 */
export function freeCircle(width, height, boxes, { gap = 10, smallest = 90 } = {}) {
  const STEP = 6
  const clear = (x, y, r) => boxes.every(box =>
    Math.hypot(x - Math.max(box.x, Math.min(x, box.x + box.width)), y - Math.max(box.y, Math.min(y, box.y + box.height))) >= r + gap)
  const places = (from, to, middle) => {
    const all = [middle]
    for (let at = from; at < to; at += STEP) all.push(at)
    return [...all, to].sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))
  }
  for (let r = Math.floor(Math.min(width, height) / 2 - gap); r >= smallest; r -= 3) {
    const ys = places(gap + r, height - gap - r, height / 2)
    for (const x of places(gap + r, width - gap - r, width / 2)) for (const y of ys) if (clear(x, y, r)) return { x, y, r }
  }
  return null
}

/**
 * The Area summary on the map: its circle, everything outside it faded, and the choice of a new centre by clicking.
 * `visible()` is false while the map is a figure; `phone()` says that the summary covers the lower part of the map.
 * `controlBoxes()` are the controls over the map that the circle stays clear of, in map pixels.
 */
export function useAreaCircle(map, { isDarkBasemap, visible, phone, controlBoxes = () => [] }) {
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

  // Data layers are added again when the filters or the basemap change; the fade belongs over them, but under the
  // names of the field sites, so that a name across the edge reads as one.
  function keepOnTop() {
    if (!area.centre || !visible()) return
    try {
      if (!map.value.getLayer(EDGE)) return draw()
      const order = map.value.getLayersOrder()
      const names = order.indexOf(LABELS)
      const markers = Math.max(...['cluster-count', 'points-layer', 'range-points'].map(id => order.indexOf(id)))
      const before = names > markers ? LABELS : undefined
      const top = before ? order.indexOf(before) : order.length
      if (order[top - 1] === EDGE && order[top - 2] === OUTSIDE) return
      map.value.moveLayer(OUTSIDE, before)
      map.value.moveLayer(EDGE, before)
    } catch { /* The new style is still loading; it announces itself again. */ }
  }

  /** Room around the circle, in pixels of the map. */
  function paddingNow() {
    const { clientWidth: width, clientHeight: height } = map.value.getContainer()
    // On a phone the summary covers the lower part, and the menu the top.
    if (phone()) return { top: 76, bottom: Math.round(height * SHEET_SHARE) + 12, left: 16, right: 16 }
    const free = freeCircle(width, height, controlBoxes())
    if (!free) return { top: 32, bottom: 32, left: 32, right: 32 }
    const { x, y, r } = free
    return { top: y - r, bottom: height - y - r, left: x - r, right: width - x - r }
  }

  let fitted = null // the room the circle was last given, until the visitor touches the map
  function fit() {
    if (!map.value || !area.centre) return
    const ring = generateCirclePolygon(area.centre.lng, area.centre.lat, area.radius, 4)
    fitted = paddingNow()
    map.value.fitBounds([[ring[3][0], ring[2][1]], [ring[1][0], ring[0][1]]], { padding: fitted, duration: 350 })
  }
  // The legend grows when its records arrive or the filters change; the circle then makes room for it.
  function refit() {
    if (!fitted || !area.centre || !visible()) return
    const now = paddingNow()
    if (Object.keys(now).some(side => Math.abs(now[side] - fitted[side]) > 6)) fit()
  }

  // ── Choosing the centre: one click, taken before the map can open a marker's card. A drag still moves the map. ──
  let pressedAt = null
  const onPress = event => { pressedAt = [event.clientX, event.clientY]; fitted = null }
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
    watched.on('idle', refit)
    watched.on('movestart', event => { if (event.originalEvent) fitted = null })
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
