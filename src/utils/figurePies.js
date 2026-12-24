import { COMBINED_GROUP, OTHER_COLOR } from './colorPlan'
import { foldMinorSegments, markerSizeFactor, MERGED_SIZE_CAP } from './sites'
import { shapeSvgPath } from './svgHelpers'

/**
 * The markers of an exported figure, in page points (1/72 inch of the printed page). The preview, PNG,
 * Hybrid SVG, R package and marker-size legend all draw this one list, so no two of them can differ, and a
 * figure is the same whatever the screen it was made on.
 */

/** The outline is one line, dark on a light map and white on a dark one. */
export const FIGURE_STROKE_PT = 0.5
/** Free space between the outer edges of any two markers. */
export const FIGURE_GAP_PT = 0.8
/** The smallest marker prints at least 2.4 mm wide (a 3.4 pt radius). */
export const MIN_FIGURE_RADIUS_PT = 3.45
/** Rows of the marker-size legend; the last one is where markers stop growing. */
export const MARKER_SIZE_TIERS = [10, 100, 1000, 2700]

/** Outer radius of a marker, outline included: one size rule and one cap for single and merged sites. */
export const figureRadiusPt = (records, basePt = MIN_FIGURE_RADIUS_PT, sizeByRecords = true) =>
  basePt * (sizeByRecords ? markerSizeFactor(records, MERGED_SIZE_CAP) : 1)

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** Short stable name for a set of sites (FNV-1a). */
function hashKeys(keys) {
  let hash = 0x811c9dc5
  for (const key of keys) {
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193)
    hash = Math.imul(hash ^ 124, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

/** Longitudes on one side of the antimeridian: next to `center`, or on the short way round the sites. */
function unwrapper(sites, center) {
  if (Number.isFinite(center)) return lng => lng + 360 * Math.round((center - lng) / 360)
  const lngs = [...new Set(sites.map(site => site.coordinates[0]))].sort((a, b) => a - b)
  let start = lngs[0]
  let widest = lngs[0] + 360 - lngs.at(-1)
  for (let i = 1; i < lngs.length; i++) {
    if (lngs[i] - lngs[i - 1] > widest) { widest = lngs[i] - lngs[i - 1]; start = lngs[i] }
  }
  return lng => (lng < start ? lng + 360 : lng)
}
const wrapLng = lng => ((lng + 180) % 360 + 360) % 360 - 180

function join(a, b, radiusOf) {
  const sites = a.sites + b.sites
  const counts = new Map(a.counts)
  for (const [key, count] of b.counts) counts.set(key, (counts.get(key) || 0) + count)
  const records = a.records + b.records
  return {
    key: a.key < b.key ? a.key : b.key,
    x: (a.x * a.sites + b.x * b.sites) / sites,
    y: (a.y * a.sites + b.y * b.sites) / sites,
    sites, records, counts, r: radiusOf(records), siteKeys: [...a.siteKeys, ...b.siteKeys],
  }
}

/**
 * Merge sites until no two markers are closer than `gapPt` at their outer edges: always the closest pair
 * first, ties by site key, so the order of the input does not matter. A merged marker sits at the mean of its
 * sites and sums their records per colour group.
 *
 * `sites` are site summaries ({ key, coordinates, segments: [{ key, count }] }), `project` and `unproject`
 * turn [lng, lat] into page points and back, `radiusPt` is the radius of a one-record marker, or a function
 * of the number of records.
 * Returns [{ id, siteKeys, lng, lat, x, y, records, counts, rPt }].
 */
export function buildFigurePies(sites, { project, unproject, radiusPt = MIN_FIGURE_RADIUS_PT, gapPt = FIGURE_GAP_PT, centerLng = null }) {
  if (!sites.length) return []
  const radiusOf = typeof radiusPt === 'function' ? radiusPt : records => figureRadiusPt(records, radiusPt)
  const unwrap = unwrapper(sites, centerLng)
  const coordinates = new Map()
  const singles = [...sites].sort((a, b) => byText(a.key, b.key)).map(site => {
    coordinates.set(site.key, site.coordinates)
    const { x, y } = project([unwrap(site.coordinates[0]), site.coordinates[1]])
    const counts = new Map(site.segments.map(segment => [segment.key, segment.count]))
    const records = site.segments.reduce((sum, segment) => sum + segment.count, 0)
    return { key: site.key, x, y, sites: 1, records, counts, r: radiusOf(records), siteKeys: [site.key] }
  })

  // Tens of thousands of sites share a page a few hundred points wide. Those in one square smaller than a
  // marker always end up together, so they join first; squares are fixed to the ground, not to the frame.
  const origin = project([unwrap(0), 0])
  const side = radiusOf(1) * 0.75
  const squares = new Map()
  for (const node of singles) {
    const square = `${Math.floor((node.x - origin.x) / side)},${Math.floor((node.y - origin.y) / side)}`
    const members = squares.get(square)
    if (members) members.push(node)
    else squares.set(square, [node])
  }
  const active = new Set([...squares.values()].map(members => {
    if (members.length === 1) return members[0]
    const total = members.reduce((sum, node) => ({ x: sum.x + node.x, y: sum.y + node.y }), { x: 0, y: 0 })
    const counts = new Map()
    let records = 0
    for (const node of members) {
      records += node.records
      for (const [key, count] of node.counts) counts.set(key, (counts.get(key) || 0) + count)
    }
    return { key: members[0].key, x: total.x / members.length, y: total.y / members.length, sites: members.length,
      records, counts, r: radiusOf(records), siteKeys: members.map(node => node.key) }
  }))

  // Neighbours come from a grid whose cells are as wide as the farthest two markers can conflict.
  const reach = 2 * radiusOf(Math.max(singles.reduce((sum, node) => sum + node.records, 0), 1)) + gapPt
  const cells = new Map()
  const cellOf = node => [Math.floor(node.x / reach), Math.floor(node.y / reach)]
  const place = node => {
    const name = cellOf(node).join()
    if (!cells.has(name)) cells.set(name, new Set())
    cells.get(name).add(node)
  }
  const gapOf = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r
  const closest = node => {
    node.near = null
    node.gap = gapPt
    const [cx, cy] = cellOf(node)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const other of cells.get(`${cx + dx},${cy + dy}`) || []) {
          if (other === node) continue
          const gap = gapOf(node, other)
          if (gap < node.gap || (gap === node.gap && node.near && other.key < node.near.key)) {
            node.near = other
            node.gap = gap
          }
        }
      }
    }
  }
  active.forEach(place)
  active.forEach(closest)
  for (;;) {
    let next = null
    for (const node of active) {
      if (node.near && (!next || node.gap < next.gap || (node.gap === next.gap && node.key < next.key))) next = node
    }
    if (!next) break
    const pair = [next, next.near].sort((a, b) => byText(a.key, b.key))
    for (const node of pair) {
      active.delete(node)
      cells.get(cellOf(node).join()).delete(node)
    }
    const merged = join(pair[0], pair[1], radiusOf)
    active.add(merged)
    place(merged)
    closest(merged)
    for (const node of active) {
      if (node === merged) continue
      if (pair.includes(node.near)) closest(node)
      else {
        const gap = gapOf(node, merged)
        if (gap < node.gap || (gap === node.gap && node.near && merged.key < node.near.key)) {
          node.near = merged
          node.gap = gap
        }
      }
    }
  }

  return [...active].sort((a, b) => byText(a.key, b.key)).map(({ x, y, r, records, counts, siteKeys: members }) => {
    const siteKeys = [...members].sort(byText)
    const center = siteKeys.length > 1 ? unproject([x, y]) : null
    const [lng, lat] = center ? [wrapLng(center.lng), center.lat] : coordinates.get(siteKeys[0])
    return { id: `${siteKeys[0]}~${siteKeys.length}~${hashKeys(siteKeys)}`, siteKeys, lng, lat, x, y, records,
      counts: Object.fromEntries(counts), rPt: r }
  })
}

/**
 * Slices of a figure marker at their exact shares, in legend order from 12 o'clock: up to four groups of at
 * least 10%, and the smaller ones combined at the end.
 */
export function figureSlices(counts, groups) {
  const named = new Map(groups.map(group => [group.key, group]))
  const order = new Map(groups.map((group, index) => [group.key, index]))
  const segments = Object.entries(counts).filter(([, count]) => count > 0)
    .sort((a, b) => (order.get(a[0]) ?? Infinity) - (order.get(b[0]) ?? Infinity))
    .map(([key, count]) => ({ key, label: named.get(key)?.label ?? 'Other', color: named.get(key)?.color ?? OTHER_COLOR, count }))
  return segments.length > 1 ? foldMinorSegments(segments, { remainder: COMBINED_GROUP })
    : segments.map(segment => ({ ...segment, fraction: 1 }))
}

/** The markers whose drawing reaches into the frame, in points. */
export const pagePies = (pies, { width, height }) =>
  pies.filter(({ x, y, rPt }) => x > -rPt && y > -rPt && x < width + rPt && y < height + rPt)

/** Circles for the marker-size legend: none larger than the largest marker on the page. */
export function markerSizeTiers(pies, radiusOf) {
  const largest = Math.max(0, ...pies.map(pie => pie.records))
  return MARKER_SIZE_TIERS.filter(records => records <= largest).map(records => ({
    records, rPt: radiusOf(records), label: records === MARKER_SIZE_TIERS.at(-1) ? `${records.toLocaleString('en')}+` : records.toLocaleString('en'),
  }))
}

/** Half the width of a species shape that stays inside the circle its marker reserves. */
export const figureShapeHalf = (shape, radius) => (shape === 'square' ? radius * Math.SQRT1_2 : radius)

/** One marker as ImageData; `rPx` is its outer radius in CSS pixels, outline included. */
export function drawFigurePie(slices, { rPx, stroke, strokePx, shape = 'circle', pixelRatio = 4 }) {
  const size = Math.ceil(2 * rPx + 2) * pixelRatio
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')
  const center = size / 2
  const radius = (rPx - strokePx / 2) * pixelRatio
  if (shape !== 'circle') {
    const path = new Path2D(shapeSvgPath(shape, center, center, figureShapeHalf(shape, radius)))
    Object.assign(context, { fillStyle: slices[0].color, strokeStyle: stroke, lineWidth: strokePx * pixelRatio, lineJoin: 'round' })
    context.fill(path)
    context.stroke(path)
    return context.getImageData(0, 0, size, size)
  }
  let angle = -Math.PI / 2
  for (const { color, fraction } of slices) {
    const next = angle + 2 * Math.PI * fraction
    context.beginPath()
    if (slices.length > 1) context.moveTo(center, center)
    context.arc(center, center, radius, angle, next)
    context.closePath()
    context.fillStyle = color
    context.fill()
    angle = next
  }
  context.beginPath()
  context.arc(center, center, radius, 0, 2 * Math.PI)
  context.strokeStyle = stroke
  context.lineWidth = strokePx * pixelRatio
  context.stroke()
  return context.getImageData(0, 0, size, size)
}
