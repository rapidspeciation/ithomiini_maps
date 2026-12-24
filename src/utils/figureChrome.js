// Shared geometry of the figure (paper margins, map frame and chrome) for the live preview, PNG, Hybrid SVG and grid in R.
import { SUITABILITY_MIN, SUITABILITY_RAMPS, colorbarStops, novelHatch, zoneKeyColors } from './suitabilityRamp'

function clipLine(a, b, width, height) {
  let start = 0
  let end = 1
  for (const [key, limit] of [['x', width], ['y', height]]) {
    const delta = b[key] - a[key]
    if (!delta) {
      if (a[key] < 0 || a[key] > limit) return null
      continue
    }
    const t0 = -a[key] / delta
    const t1 = (limit - a[key]) / delta
    start = Math.max(start, Math.min(t0, t1))
    end = Math.min(end, Math.max(t0, t1))
  }
  if (end <= start) return null
  return [start, end].map(t => [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t])
}

/** What is left of a line [a, b] outside some circles ({ x, y, r }), as shorter lines. */
export function cutLine([a, b], circles) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const length = Math.hypot(dx, dy)
  if (!length) return []
  const covered = circles.flatMap(({ x, y, r }) => {
    const along = ((x - a[0]) * dx + (y - a[1]) * dy) / length
    const half = r ** 2 - (((x - a[0]) * dy - (y - a[1]) * dx) / length) ** 2
    return half > 0 ? [[along - Math.sqrt(half), along + Math.sqrt(half)]] : []
  }).sort((p, q) => p[0] - q[0])
  const at = distance => [a[0] + dx * distance / length, a[1] + dy * distance / length]
  const left = []
  let from = 0
  for (const [start, end] of [...covered, [length, length]]) {
    if (Math.min(start, length) > from) left.push([at(from), at(Math.min(start, length))])
    from = Math.max(from, end)
  }
  return left
}

/** The figure's markers as circles in map pixels, wherever the camera is now. */
function markerCircles(map, pies, pt) {
  if (!pies?.length) return []
  const { lng: center } = map.getCenter()
  return pies.map(({ lng, lat, rPt }) => {
    const { x, y } = map.project([lng + 360 * Math.round((center - lng) / 360), lat])
    return { x, y, r: rPt * pt }
  })
}

// Physical sizes of the journal presets, in millimetres. One column is nearly square, so a full legend,
// the suitability scale and the scale bar fit beside the records at 6 pt or more.
export const journalSizes = {
  'one-column': { width: 85, height: 75 },
  // Two of these and a 4 mm gutter fill a two-column page.
  'half-page': { width: 88, height: 73 },
  'two-column': { width: 180, height: 120 },
}

/** Printed size of the figure in millimetres, or null when its size is set in pixels. */
export function figureMillimetres(settings) {
  if (settings.aspectRatio !== 'custom') return journalSizes[settings.aspectRatio] || null
  if (settings.customUnit !== 'mm') return null
  const [width, height] = [Number(settings.customWidthMm), Number(settings.customHeightMm)]
  return width > 0 && height > 0 ? { width, height } : null
}

/** The figure layout applies in the export preview; ?export=1 pictures keep their fixed frame. */
export const isFigure = settings => Boolean(settings?.enabled && !settings.scripted)

/** A figure of the prediction alone: no occurrences, so no legend for them either. */
export const hidesOccurrences = settings => isFigure(settings) && settings.includeOccurrences === false
export const showsLegend = settings => settings?.includeLegend !== false && !hidesOccurrences(settings)

export const figureColors = dark => (dark
  ? { ink: '#f8fafc', muted: '#cbd5e1', paper: '#12161f', outline: '#f8fafc' }
  // Markers have a darker outline than the text's ink: 3.4:1 on the darkest slice colour, #0072B2.
  : { ink: '#1e293b', muted: '#475569', paper: '#ffffff', outline: '#0f172a' })

const MIN_TEXT_PT = 6

/** Gap between the map edge and what sits in its corners, in whole pixels like the legend's own position. */
export const figureMargin = pt => Math.round(5 * pt)

/**
 * `pt` is one printed point in preview pixels. Journal presets have a physical width, so their text has
 * the same printed size on a laptop and a phone; pixel presets keep the text in proportion to the picture.
 */
export function figureMetrics(settings, paperWidth) {
  const mm = figureMillimetres(settings)
  const pt = mm ? paperWidth / (mm.width / 25.4 * 72) : (12.5 / 7) * Math.min(1, paperWidth / 620)
  const scale = Number(settings.uiScale) || 1
  return { pt, text: size => Math.max(MIN_TEXT_PT, size * scale) * pt }
}

const NARROW = /[.,;:'|!()ijlt\s\u00b0]/
/** Width of a label in ems (Arial), good enough to reserve room without a canvas. */
export function textEm(text) {
  return [...String(text)].reduce((sum, ch) =>
    sum + (NARROW.test(ch) ? 0.32 : /[MW\u00a9]/.test(ch) ? 0.9 : /[A-Z]/.test(ch) ? 0.69 : 0.556), 0)
}

function wrapText(text, maxEm) {
  const lines = []
  for (const word of text.split(' ')) {
    const last = lines.at(-1)
    if (last !== undefined && textEm(`${last} ${word}`) <= maxEm) lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
  }
  return lines
}

function creditText(container) {
  const credit = container.querySelector('.maplibregl-ctrl-attrib-inner') || container.querySelector('.maplibregl-ctrl-attrib')
  return credit?.textContent.replace(/\s+/g, ' ').trim() || ''
}

/** What the margins must hold besides fixed-size text: the widest latitude label and the credit lines. */
export function measureInsetContent(map, settings, paperWidth) {
  const container = map.getContainer()
  const { pt, text } = figureMetrics(settings, paperWidth)
  const width = container.clientWidth
  const latitudes = settings.showCoordinates
    ? graticule(map, width, container.clientHeight, pt).filter(line => !line.longitude) : []
  // Whole steps, so panning between 5\u00b0S and 10\u00b0S does not resize the map.
  const em = Math.max(0, ...latitudes.map(line => textEm(line.label)))
  return {
    latitudeEm: em > 3.1 ? 4 : em > 2.3 ? 3.1 : 2.3,
    creditLines: Math.max(1, wrapText(creditText(container), width / text(6)).length),
  }
}

/**
 * The paper margin around the map, in whole preview pixels. Coordinates, credit, title and panel letter
 * live here, never over the data. Preview, PNG, SVG and R all use it.
 */
export function frameInsets(settings, paperWidth, { latitudeEm = 2.3, creditLines = 1 } = {}) {
  if (!isFigure(settings)) return { top: 0, right: 0, bottom: 0, left: 0 }
  const { pt, text } = figureMetrics(settings, paperWidth)
  const { showCoordinates: axes, includeAttribution: credit } = settings
  const heading = settings.title?.trim() || settings.panelBadge
  return {
    top: Math.round(heading ? text(8) + 6 * pt : axes ? 5 * pt : 0),
    right: Math.round(axes ? 6 * pt : 0),
    bottom: Math.round((axes ? 5.5 * pt + text(7) : 0) + (credit ? 2.5 * pt + creditLines * 1.15 * text(6) : 0)),
    left: Math.round(axes ? 6 * pt + latitudeEm * text(7) : 0),
  }
}

/** The map rectangle on its paper, measured from the preview. */
export function figureFrame(container, settings) {
  const { clientWidth: width, clientHeight: height } = container
  const paper = isFigure(settings) ? container.closest?.('.figure-paper') : null
  if (paper?.clientWidth) {
    return { width, height, left: container.offsetLeft, top: container.offsetTop,
      paperWidth: paper.clientWidth, paperHeight: paper.clientHeight }
  }
  const { top, right, bottom, left } = frameInsets(settings, width)
  return { width, height, left, top, paperWidth: width + left + right, paperHeight: height + top + bottom }
}

export function graticule(map, width, height, pt) {
  const bounds = map.getBounds()
  const west = bounds.getWest(), east = bounds.getEast()
  const south = Math.max(-85.051129, bounds.getSouth()), north = Math.min(85.051129, bounds.getNorth())
  const spacingX = pt ? 50 * pt : width < 500 ? 115 : 110
  const spacingY = pt ? 48 * pt : height < 350 ? 90 : 85
  const target = Math.max((east - west) * spacingX / width, (north - south) * spacingY / height)
  if (!Number.isFinite(target) || target <= 0) return []
  const unit = 10 ** Math.floor(Math.log10(target))
  let step = [1, 2, 5, 10].find(n => n * unit >= target) * unit
  if (pt) {
    // A small page can fall between two steps and show one or two degrees an axis: take a finer step that gives
    // three, as long as its labels do not crowd.
    const lines = (lo, hi, size) => Math.floor(hi / size + 1e-9) - Math.ceil(lo / size - 1e-9) + 1
    const fewest = size => Math.min(lines(west, east, size), lines(south, north, size))
    const roomy = size => width * size / (east - west) >= 27 * pt && height * size / (north - south) >= 18 * pt
    const finer = [5, 2, 1, 0.5, 0.2, 0.1].map(n => +(n * unit).toPrecision(6)).filter(size => size < step && roomy(size))
    if (fewest(step) < 3 && finer.length) step = finer.find(size => fewest(size) >= 3) ?? finer.at(-1)
  }
  const lines = []
  // In Web Mercator meridians and parallels project to straight lines,
  // including after camera rotation. Intersect them with the actual frame.
  for (const longitude of [true, false]) {
    const [lo, hi] = longitude ? [west, east] : [south, north]
    for (let i = Math.ceil(lo / step); i <= Math.floor(hi / step); i++) {
      const value = i * step
      const a = map.project(longitude ? [value, north] : [west, value])
      const b = map.project(longitude ? [value, south] : [east, value])
      const points = clipLine(a, b, width, height)
      if (!points) continue
      const deg = longitude ? ((value + 540) % 360) - 180 : value
      const suffix = !i ? '' : longitude ? (deg < 0 ? 'W' : 'E') : (deg < 0 ? 'S' : 'N')
      lines.push({ points, longitude, label: +Math.abs(deg).toFixed(6) + '°' + suffix })
    }
  }
  return lines
}

/**
 * Keep scale bars compact on narrow (mobile / 1-col) frames without distorting
 * geographic scale: subdivide both pixel length and metric distance together.
 */
export function fitScaleBar(length, label, maxLength) {
  if (!Number.isFinite(length) || length <= 0 || !(length > maxLength)) return { length, label }
  const match = /^(\d+(?:\.\d+)?)\s*(km|m)$/i.exec(String(label || '').trim())
  if (!match) return { length, label }
  let value = Number(match[1])
  let unit = match[2].toLowerCase()
  let px = length
  let guard = 0
  while (px > maxLength && px > 48 && guard++ < 6) {
    const exp = Math.floor(Math.log10(value))
    const lead = value / (10 ** exp)
    const divisor = Math.abs(lead - 3) < 0.01 ? 1.5 : 2
    value /= divisor
    px /= divisor
    if (unit === 'km' && value < 1) {
      value *= 1000
      unit = 'm'
    }
  }
  const formatted = Math.abs(value - Math.round(value)) < 1e-6
    ? String(Math.round(value))
    : String(+value.toFixed(1))
  return { length: +px.toFixed(2), label: `${formatted} ${unit}` }
}

function plate(x, y, width, height, dark, radius) {
  const { ink, paper } = figureColors(dark)
  return { tag: 'rect', attrs: { x, y, width, height, rx: radius, fill: paper, 'fill-opacity': 0.92,
    stroke: ink, 'stroke-opacity': 0.18, 'stroke-width': 0.75 } }
}

/** Half of a round distance, when it reads as a round number too. */
function halfLabel(label) {
  const [value] = label.split(/\s/)
  const half = Number(value) / 2
  return Number.isInteger(half) ? String(half) : null
}

export function scaleBarGroup(x, y, length, label, s, dark) {
  const { ink, paper } = figureColors(dark)
  const fontSize = 12.5 * s
  const barH = 4.2 * s
  const padX = 5 * s
  const topPad = fontSize + 5 * s
  const type = { fill: ink, 'font-size': fontSize, 'font-family': 'Arial, sans-serif', y: y - 4 * s }
  const middle = halfLabel(label)
  const middleFits = middle && length / 2 > (textEm(label) + textEm(middle) / 2 + 0.5) * fontSize
  return { id: 'scale-bar', marks: [
    plate(x - padX, y - topPad, length + 2 * padX, topPad + barH + 5 * s, dark, 3 * s),
    { tag: 'rect', attrs: { x, y, width: length, height: barH, fill: paper, stroke: ink, 'stroke-width': 0.9 * s } },
    { tag: 'rect', attrs: { x, y, width: length / 2, height: barH, fill: ink } },
    { tag: 'text', text: '0', attrs: { ...type, x, 'text-anchor': 'start' } },
    ...(middleFits ? [{ tag: 'text', text: middle, attrs: { ...type, x: x + length / 2, 'text-anchor': 'middle' } }] : []),
    { tag: 'text', text: label, attrs: { ...type, x: x + length, 'text-anchor': 'end' } },
  ] }
}

/** The box a group occupies: its first mark is its plate. */
export function groupBox(groups, id) {
  const attrs = groups.find(group => group.id === id)?.marks[0]?.attrs
  return attrs ? { x: attrs.x, y: attrs.y, width: attrs.width, height: attrs.height } : null
}

function childBox(container, selector) {
  const el = container.querySelector(selector)
  const rect = el?.getBoundingClientRect?.()
  if (!rect?.width || !rect.height) return null
  const origin = container.getBoundingClientRect()
  return { x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, height: rect.height }
}

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

export const CORNERS = ['bottom-left', 'top-right', 'top-left', 'bottom-right']

/**
 * The colorbar sits against the legend, as wide as it, so both read as one key. Without a legend, or
 * without room next to it, it takes the first corner that covers no other element.
 */
export function placeColorbar(size, { width, height, margin, gap, dock = null, blocked = [], corner = null }) {
  const free = box => box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height &&
    !blocked.some(other => overlaps(box, other))
  if (dock) {
    const w = Math.max(size.width, dock.width)
    const x = dock.x + dock.width / 2 > width / 2 ? dock.x + dock.width - w : dock.x
    const above = { x, y: dock.y - gap - size.height, width: w, height: size.height }
    const below = { ...above, y: dock.y + dock.height + gap }
    const inLowerHalf = dock.y + dock.height / 2 > height / 2
    const next = (inLowerHalf ? [above, below] : [below, above]).find(free)
    if (next) return next
  }
  const at = value => {
    const box = { ...size, x: value.endsWith('left') ? margin : width - margin - size.width,
      y: value.startsWith('top') ? margin : height - margin - size.height }
    // Above the scale bar, or below the north arrow, when one of them holds the corner.
    const other = [...blocked, ...(dock ? [dock] : [])].find(item => overlaps(box, item))
    if (other) box.y = value.startsWith('top') ? other.y + other.height + gap : other.y - gap - size.height
    return box
  }
  const boxes = [corner, ...CORNERS].filter(Boolean).map(at)
  return boxes.find(box => free(box) && !(dock && overlaps(box, dock))) || boxes[0]
}

/** Habitat suitability key: the map's own colours over land, one bar per species. */
function suitabilityGroup(suitability, { pt, text: figureText }, dark, place) {
  // The same text size as the legend it belongs to.
  const text = size => Math.max(MIN_TEXT_PT * pt, figureText(size) * (suitability.scale ?? 1))
  const { ink, muted } = figureColors(dark)
  const { species, opacity, showNames, fullExtent, novelty } = suitability
  const pad = 4 * pt
  const title = 'Habitat suitability'
  // By default the map leaves out predictions far from the records, so blank land is not always unsuitable.
  // Novel climate is hatched whatever its suitability, so a hatched cell may also be below the cut.
  const notes = !fullExtent ? [`Blank land: <${SUITABILITY_MIN} or`, 'outside model area']
    : novelty ? [`Blank land: <${SUITABILITY_MIN} (analog);`, 'all novel hatched'] : [`Blank land: <${SUITABILITY_MIN}`]
  // With the full Neotropics drawn, a swatch per zone: solid, muted and hatched, as on the map.
  const colors = zoneKeyColors(species.length, { dark, opacity })
  // Two species have a novel row each, by short name; the full names stand over their ramps.
  const short = species.map(name => name.replace(/^([A-Z])[a-z]+ /, '$1. '))
  const names = new Set(short).size === species.length ? short : species
  const zones = !fullExtent ? [] : [
    { label: 'Core (3\u00b0 range)', fills: colors.core },
    { label: novelty ? 'Outside 3\u00b0 (analog climate)' : 'Outside 3\u00b0 range', fills: colors.analog },
    ...(novelty ? species.map((_, i) => ({ fills: [colors.novel.tint], hatch: novelHatch(i, species.length),
      ...(species.length > 1 ? { label: 'Novel climate: ', name: names[i] } : { label: 'Novel climate (extrapolation)' }) })) : []),
  ]
  const lineH = text(6) * 1.2
  const swatch = { width: 1.6 * text(6), height: 0.85 * text(6), gap: 3 * pt }
  const barH = 5 * pt
  const inner = Math.max(textEm(title) * text(7) * 1.08, ...notes.map(note => textEm(note) * text(6)), 72 * pt,
    ...zones.map(({ label, name = '' }) => swatch.width + swatch.gap + textEm(label + name) * text(6)),
    ...(showNames ? species.map(name => textEm(name) * text(7)) : []))
  const zoneH = zones.length ? zones.length * lineH + 1.5 * pt : 0
  const rowH = barH + 2.5 * pt + (showNames ? text(7) + 2 * pt : 0)
  const height = pad * 2 + text(7) + 3 * pt + species.length * rowH + text(6) + zoneH + notes.length * lineH + 0.5 * pt
  const box = place({ width: inner + 2 * pad, height })
  const x = box.x + pad
  const barW = box.width - 2 * pad
  const marks = [plate(box.x, box.y, box.width, box.height, dark, 2 * pt)]
  const gradients = []
  const write = (label, tx, y, size, attrs = {}) => marks.push({ tag: 'text', text: label, attrs: {
    x: tx, y, fill: ink, 'text-anchor': 'start', 'font-size': size, 'font-family': 'Arial, sans-serif', ...attrs,
  } })
  let y = box.y + pad + text(7) * 0.8
  write(title, x, y, text(7), { 'font-weight': 600 })
  y += text(7) * 0.2 + 3 * pt
  species.forEach((name, i) => {
    if (showNames) {
      write(name, x, y + text(7) * 0.8, text(7), { 'font-style': 'italic' })
      y += text(7) + 2 * pt
    }
    const id = `suitability-ramp-${i + 1}`
    gradients.push({ id, stops: colorbarStops(SUITABILITY_RAMPS[i], { dark, opacity }) })
    marks.push({ tag: 'rect', attrs: { x, y, width: barW, height: barH, fill: `url(#${id})`, stroke: ink, 'stroke-width': 0.5 * pt } })
    y += barH + 2.5 * pt
  })
  y += text(6) * 0.8
  write('0', x, y, text(6))
  write('0.5', x + barW / 2, y, text(6), { 'text-anchor': 'middle' })
  write('1', x + barW, y, text(6), { 'text-anchor': 'end' })
  if (zones.length) {
    zones.forEach(({ label, name, fills, hatch }, i) => {
      const base = y + lineH * (i + 1) + 1.5 * pt
      const top = base - swatch.height + 0.05 * text(6)
      const w = swatch.width / fills.length
      fills.forEach((fill, k) => marks.push({ tag: 'rect', attrs: { x: x + k * w, y: top, width: w, height: swatch.height, fill } }))
      if (hatch) {
        const { width, height: h } = swatch
        for (let at = -h; at < width; at += h / 2) {
          const lines = [hatch !== '/' && clipLine({ x: at, y: 0 }, { x: at + h, y: h }, width, h),
            hatch !== '\\' && clipLine({ x: at, y: h }, { x: at + h, y: 0 }, width, h)]
          for (const line of lines) {
            if (line) marks.push({ tag: 'polyline', attrs: { points: line.map(([px, py]) => `${+(x + px).toFixed(2)},${+(top + py).toFixed(2)}`).join(' '),
              fill: 'none', stroke: colors.novel.line, 'stroke-width': 0.5 * pt } })
          }
        }
      }
      marks.push({ tag: 'rect', attrs: { x, y: top, width: swatch.width, height: swatch.height, fill: 'none', stroke: ink, 'stroke-width': 0.35 * pt } })
      const labelX = x + swatch.width + swatch.gap
      write(label.trim(), labelX, base, text(6))
      if (name) write(name, labelX + textEm(label) * text(6), base, text(6), { 'font-style': 'italic' })
    })
    y += zoneH
  }
  notes.forEach((note, i) => write(note, x, y + lineH * (i + 1) + 0.5 * pt, text(6), { fill: muted }))
  return { id: 'suitability-scale', marks, gradients }
}

/** ?export=1 pictures: a fixed frame with the scale bar and neatline inside the map. */
function scriptedChrome(map, settings, dark) {
  const container = map.getContainer()
  const { clientWidth: width, clientHeight: height } = container
  const s = (Number(settings.uiScale) || 1) * Math.min(1, width / 620)
  const groups = []
  const scale = settings.includeScaleBar ? container.querySelector('.maplibregl-ctrl-scale') : null
  if (scale?.textContent) {
    const bar = fitScaleBar(parseFloat(scale.style.width), scale.textContent.trim(), Math.max(96, width * 0.36))
    const creditH = settings.includeAttribution ? container.querySelector('.maplibregl-ctrl-attrib')?.offsetHeight || 0 : 0
    if (bar.length > 0) {
      groups.push(scaleBarGroup(Math.max(8 * s, width - bar.length - 14), height - (creditH ? creditH + 10 : 7) - 8 * s,
        bar.length, bar.label, s, dark))
    }
  }
  if (settings.showNeatline) {
    groups.push({ id: 'neatline', marks: [{ tag: 'rect', attrs: { x: 0.5, y: 0.5, width: width - 1, height: height - 1,
      fill: 'none', stroke: dark ? '#475569' : '#1e293b', 'stroke-width': 1 } }] })
  }
  return groups
}

/**
 * Everything drawn on the paper around and over the map, in map pixels (margins are negative or beyond the
 * map size). `suitability` describes the visible SDM layers: { species, opacity, showNames, corner, scale }.
 * `pies` are the figure's markers (store.figurePies): grid lines stop at their edges, so no line crosses a slice.
 */
export function figureChrome(map, settings, dark, { suitability = null, pies = null } = {}) {
  const container = map.getContainer()
  const { clientWidth: width, clientHeight: height } = container
  if (!settings.enabled || !width || !height) return []
  if (settings.scripted) return scriptedChrome(map, settings, dark)
  const frame = figureFrame(container, settings)
  const metrics = figureMetrics(settings, frame.paperWidth)
  const { pt, text } = metrics
  const { ink, muted } = figureColors(dark)
  const right = frame.paperWidth - frame.left - width
  const bottom = frame.paperHeight - frame.top - height
  const margin = figureMargin(pt)
  const groups = []
  let marks
  const group = id => { marks = []; groups.push({ id, marks }) }
  const write = (label, x, y, size, anchor = 'middle', attrs = {}) => marks.push({ tag: 'text', text: label, attrs: {
    x, y, fill: ink, 'text-anchor': anchor, 'font-size': size, 'font-family': 'Arial, sans-serif', ...attrs,
  } })
  const path = (points, fill, stroke, weight, attrs = {}) => marks.push({ tag: fill === 'none' ? 'polyline' : 'polygon', attrs: {
    points: points.map(p => p.map(v => +v.toFixed(2)).join(',')).join(' '), fill, stroke, 'stroke-width': weight, ...attrs,
  } })

  if (settings.showCoordinates) {
    group('graticule')
    const size = text(7)
    const labels = { bottom: [], left: [] }
    const circles = markerCircles(map, pies, pt)
    for (const { points, longitude, label } of graticule(map, width, height, pt)) {
      for (const part of cutLine(points, circles)) path(part, 'none', ink, 0.35 * pt, { 'stroke-opacity': 0.16 })
      for (const [x, y] of points) {
        if (longitude && y > height - 1) labels.bottom.push({ at: x, label, half: textEm(label) * size / 2 })
        else if (!longitude && x < 1) labels.left.push({ at: y, label, half: size / 2 })
      }
    }
    for (const [edge, all] of Object.entries(labels)) {
      const [lo, hi] = edge === 'bottom' ? [-frame.left, width + right] : [-frame.top, height + bottom]
      all.sort((a, b) => a.at - b.at)
      // Crowded labels lose every second, third... one, so the ones kept stay evenly spaced.
      const crowded = every => all.filter((_, i) => i % every === 0)
        .some((item, i, kept) => i && item.at - kept[i - 1].at < item.half + kept[i - 1].half + size * 0.6)
      let every = 1
      while (every < all.length && crowded(every)) every++
      all.forEach(({ at, label, half }, i) => {
        if (edge === 'bottom') path([[at, height], [at, height + 3 * pt]], 'none', ink, 0.6 * pt)
        else path([[-3 * pt, at], [0, at]], 'none', ink, 0.6 * pt)
        if (i % every || at - half < lo || at + half > hi) return
        if (edge === 'bottom') write(label, at, height + 5 * pt + size * 0.76, size)
        else write(label, -5 * pt, at + size * 0.36, size, 'end')
      })
    }
  }
  if (settings.showNeatline || settings.showCoordinates) {
    group('neatline')
    const weight = 0.75 * pt
    marks.push({ tag: 'rect', attrs: { x: weight / 2, y: weight / 2, width: width - weight, height: height - weight,
      fill: 'none', stroke: ink, 'stroke-width': weight } })
  }

  const credit = settings.includeAttribution ? creditText(container) : ''
  if (credit) {
    group('attribution')
    const size = text(6)
    const top = height + (settings.showCoordinates ? 5.5 * pt + text(7) : 0) + 1.5 * pt
    wrapText(credit, width / size).forEach((line, i) =>
      write(line, width - (settings.showCoordinates ? 0 : 2 * pt), top + size * (0.8 + 1.15 * i), size, 'end', { fill: muted }))
  }

  const letter = settings.panelBadge?.trim() || ''
  const title = settings.title?.trim() || ''
  const headingY = -5 * pt
  const headingX = settings.showCoordinates ? 0 : 2 * pt
  if (letter) {
    group('panel-badge')
    write(letter, headingX, headingY, text(8), 'start', { 'font-weight': 700 })
  }
  if (title) {
    group('figure-title')
    const x = headingX + (letter ? textEm(letter) * text(8) * 1.1 + 6 * pt : 0)
    const italic = /^[A-Z][a-z]+ [a-z]+( [a-z]+)?$/.test(title)
    // A long title shrinks to 6 pt, then ends in an ellipsis inside the paper.
    const room = width - x
    const size = Math.max(6 * pt, Math.min(text(8), room / (textEm(title) * 1.06)))
    let shown = title
    while (shown.length > 1 && textEm(`${shown}\u2026`) * size * 1.06 > room && textEm(title) * size * 1.06 > room + 1) shown = shown.slice(0, -1)
    write(shown === title ? title : `${shown.trimEnd()}\u2026`, x, headingY, size, 'start',
      { 'font-weight': 600, 'font-style': italic ? 'italic' : 'normal' })
  }

  if (settings.includeNorthArrow || Math.abs(map.getBearing()) > 0.01) {
    group('north-arrow')
    const u = text(7) / 7
    const turned = Math.abs(map.getBearing()) > 0.01
    const w = (turned ? 27 : 17) * u, h = 27 * u
    marks.push(plate(width - margin - w, margin, w, h, dark, 1.7 * u))
    const theta = -map.getBearing() * Math.PI / 180
    const cx = width - margin - w / 2, cy = margin + h / 2
    // N and dart are one unit, 20 pt tall, centred on the plate.
    const point = (x, y) => [cx + u * (x * Math.cos(theta) - y * Math.sin(theta)), cy + u * (x * Math.sin(theta) + y * Math.cos(theta))]
    const tip = -3.2, base = 10, notch = 7
    path([point(0, tip), point(4.6, base), point(0, notch), point(-4.6, base)], figureColors(dark).paper, ink, 0.6 * u)
    path([point(0, tip), point(0, notch), point(-4.6, base)], ink, ink, 0.6 * u)
    const [x, y] = point(0, -7.5)
    write('N', x, y + 2.5 * u, 7 * u, 'middle', { 'font-weight': 700 })
  }

  const ruler = settings.includeScaleBar ? container.querySelector('.maplibregl-ctrl-scale') : null
  if (ruler?.textContent) {
    const s = text(7) / 12.5
    const bar = fitScaleBar(parseFloat(ruler.style.width), ruler.textContent.trim(), width * 0.36)
    if (bar.length > 0) groups.push(scaleBarGroup(width - margin - 5 * s - bar.length, height - margin - 9.2 * s, bar.length, bar.label, s, dark))
  }

  if (suitability?.species.length && settings.includeSuitability !== false) {
    const legend = showsLegend(settings) ? childBox(container, '.legend-container') : null
    const blocked = [groupBox(groups, 'scale-bar'), groupBox(groups, 'north-arrow'),
      showsLegend(settings) ? childBox(container, '.density-legend') : null].filter(Boolean)
    groups.push(suitabilityGroup(suitability, metrics, dark, size => placeColorbar(size,
      { width, height, margin, gap: 3 * pt, dock: legend, blocked, corner: suitability.corner })))
  }
  return groups
}
