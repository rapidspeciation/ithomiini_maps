// Shared screen-space geometry for the live preview, Hybrid SVG and grid in R.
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

const DATA_COLLISION_LAYERS = [
  'points-layer',
  'clusters',
  'cluster-composition-rings',
  'heatmap-hex-fill',
  'heatmap-sites-layer',
  'range-fill',
  'range-points',
]

function rectsOverlap(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

function countRenderedDataHits(map, rect, pad = 2) {
  if (typeof map?.queryRenderedFeatures !== 'function') return 0
  try {
    const layers = typeof map.getLayer === 'function'
      ? DATA_COLLISION_LAYERS.filter(id => map.getLayer(id))
      : DATA_COLLISION_LAYERS
    if (!layers.length) return 0
    const hits = map.queryRenderedFeatures(
      [[rect.x - pad, rect.y - pad], [rect.x + rect.width + pad, rect.y + rect.height + pad]],
      { layers }
    )
    return Array.isArray(hits) ? hits.length : 0
  } catch {
    return 0
  }
}

function hitsRenderedData(map, rect, pad = 2) {
  return countRenderedDataHits(map, rect, pad) > 0
}

export function graticule(map, width, height) {
  const bounds = map.getBounds()
  const west = bounds.getWest(), east = bounds.getEast()
  const south = Math.max(-85.051129, bounds.getSouth()), north = Math.min(85.051129, bounds.getNorth())
  const spacingX = width < 500 ? 115 : 110
  const spacingY = height < 350 ? 90 : 85
  const target = Math.max((east - west) * spacingX / width, (north - south) * spacingY / height)
  if (!Number.isFinite(target) || target <= 0) return []
  const unit = 10 ** Math.floor(Math.log10(target))
  const step = [1, 2, 5, 10].find(n => n * unit >= target) * unit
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

export function scaleBarGroup(x, y, length, label, s, dark) {
  const ink = dark ? '#f8fafc' : '#1e293b'
  const paper = dark ? '#0f172a' : '#ffffff'
  // 12.5px CSS at desktop preview -> >= 6.09 pt at 180 mm (1048-unit SVG viewBox, >= 25.4 px @ 300 DPI).
  const fontSize = Math.max(8.5, 12.5 * s)
  const barH = Math.max(3, 4.2 * s)
  const padX = Math.max(3, 4 * s)
  const topPad = fontSize + 5 * s
  const type = { fill: ink, 'font-size': fontSize, 'font-family': 'Arial, sans-serif', y: y - 4 * s }
  return { id: 'scale-bar', marks: [
    { tag: 'rect', attrs: { x: x - padX, y: y - topPad, width: length + 2 * padX, height: topPad + barH + 4 * s, fill: paper, rx: 4, 'fill-opacity': dark ? 0.82 : 0.88 } },
    { tag: 'rect', attrs: { x, y, width: length, height: barH, fill: '#ffffff', stroke: '#000000', 'stroke-width': 0.75 * s } },
    { tag: 'rect', attrs: { x, y, width: length / 2, height: barH, fill: '#000000' } },
    { tag: 'text', text: '0', attrs: { ...type, x, 'text-anchor': 'start' } },
    { tag: 'text', text: label, attrs: { ...type, x: x + length, 'text-anchor': 'end' } },
  ] }
}

function measureChildRect(container, selector) {
  const el = container?.querySelector?.(selector)
  if (!el) return null
  if (typeof container.getBoundingClientRect === 'function' && typeof el.getBoundingClientRect === 'function') {
    const cr = container.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) {
      return { x: r.left - cr.left, y: r.top - cr.top, width: r.width, height: r.height }
    }
  }
  return null
}

export function figureChrome(map, settings, dark) {
  const container = map.getContainer()
  const { clientWidth: width, clientHeight: height } = container
  if (!settings.enabled || !width || !height) return []
  const s = (Number(settings.uiScale) || 1) * Math.min(1, width / 620)
  const ink = dark ? '#f8fafc' : '#1e293b'
  const paper = dark ? '#0f172a' : '#ffffff'
  const groups = []
  let marks
  function group(id) {
    marks = []
    groups.push({ id, marks })
  }
  function rect(x, y, w, h, fill, attrs = {}) {
    marks.push({ tag: 'rect', attrs: { x, y, width: w, height: h, fill, ...attrs } })
  }
  function text(label, x, y, size, anchor = 'middle', attrs = {}) {
    marks.push({ tag: 'text', text: label, attrs: {
      x, y, fill: ink, 'text-anchor': anchor, 'font-size': size * s, 'font-family': 'Arial, sans-serif', ...attrs,
    } })
  }
  function path(points, fill, stroke, weight) {
    marks.push({ tag: fill === 'none' ? 'polyline' : 'polygon', attrs: {
      points: points.map(p => p.map(v => +v.toFixed(2)).join(',')).join(' '), fill, stroke, 'stroke-width': weight,
    } })
  }

  const title = settings.title?.trim() || ''
  const size = title ? Math.min(15, (width / s - 125) / (title.length * 0.65)) : 0
  const titleWidth = title ? Math.min(width - 108 * s, (title.length * size * 0.65 + 24) * s) : 0
  const titleY = 6 * s
  const titleH = 26 * s
  const hasNorthArrow = Boolean(settings.includeNorthArrow || Math.abs(map.getBearing()) > 0.01)

  // Place title near top-center, shifting horizontally within the unobstructed top corridor
  // whenever top-center overlaps rendered map features (pies, clusters, hexes).
  let titleX = (width - titleWidth) / 2
  if (title) {
    const minTitleX = settings.panelBadge ? 48 * s : 12 * s
    const maxTitleX = Math.max(minTitleX, (hasNorthArrow ? width - 58 * s : width - 12 * s) - titleWidth)
    const idealX = Math.min(maxTitleX, Math.max(minTitleX, (width - titleWidth) / 2))
    const step = Math.max(16, 20 * s)
    const candidates = [idealX]
    for (let offset = step; idealX - offset >= minTitleX || idealX + offset <= maxTitleX; offset += step) {
      if (idealX + offset <= maxTitleX) candidates.push(idealX + offset)
      if (idealX - offset >= minTitleX) candidates.push(idealX - offset)
    }
    if (!candidates.includes(maxTitleX)) candidates.push(maxTitleX)
    if (!candidates.includes(minTitleX)) candidates.push(minTitleX)

    const hitPad = 14 * s
    let bestX = idealX
    let bestHits = Infinity
    for (const cx of candidates) {
      const hits = countRenderedDataHits(map, { x: cx, y: titleY, width: titleWidth, height: titleH }, hitPad)
      if (hits === 0) {
        bestX = cx
        bestHits = 0
        break
      }
      if (hits < bestHits) {
        bestHits = hits
        bestX = cx
      }
    }
    titleX = bestX
  }

  const credit = settings.includeAttribution ? container.querySelector('.maplibregl-ctrl-attrib') : null
  const creditH = credit?.offsetHeight || 0
  const scale = container.querySelector('.maplibregl-ctrl-scale')
  const scalePadRight = width < 500 ? 10 : 14
  const maxScaleLen = Math.max(96, width * 0.36)
  const fittedScale = settings.includeScaleBar && scale?.textContent
    ? fitScaleBar(parseFloat(scale.style.width), scale.textContent.trim(), maxScaleLen)
    : null
  const scaleX = fittedScale ? Math.max(8 * s, width - fittedScale.length - scalePadRight) : 0
  const scaleMargin = creditH ? creditH + (width < 500 ? 5 : 10) : 7
  const scaleY = fittedScale ? height - scaleMargin - 8 * s : 0
  const scaleFont = Math.max(8.5, 12.5 * s)

  // Collect screen-space chrome obstacle rects so graticule labels never collide with chrome.
  const obstacles = []
  if (settings.panelBadge) {
    obstacles.push({ x: 8 * s, y: 8 * s, width: 34 * s, height: 34 * s })
  }
  if (title) {
    obstacles.push({ x: titleX - 6 * s, y: titleY - 2 * s, width: titleWidth + 12 * s, height: titleH + 6 * s })
  }
  if (hasNorthArrow) {
    obstacles.push({ x: width - 52 * s, y: 2 * s, width: 42 * s, height: 54 * s })
  }
  if (fittedScale) {
    obstacles.push({
      x: scaleX - 6 * s,
      y: scaleY - scaleFont - 8 * s,
      width: fittedScale.length + 12 * s,
      height: scaleFont + 16 * s,
    })
  }
  if (creditH > 0) {
    const creditRect = measureChildRect(container, '.maplibregl-ctrl-attrib')
    obstacles.push(creditRect || { x: width * 0.55, y: height - creditH - 8, width: width * 0.45, height: creditH + 8 })
  }
  if (settings.includeLegend !== false) {
    const legendRect = measureChildRect(container, '.legend-container')
    if (legendRect) obstacles.push(legendRect)
    const densityRect = measureChildRect(container, '.density-legend')
    if (densityRect) {
      obstacles.push(densityRect)
    } else {
      const densityEl = container.querySelector('.density-legend')
      if (densityEl && densityEl.offsetHeight > 0) {
        const bottomGap = width < 500 ? 48 : 72
        const dW = densityEl.offsetWidth || (width < 500 ? 136 : 176)
        obstacles.push({
          x: width - dW - 14,
          y: height - bottomGap - densityEl.offsetHeight - 6,
          width: dW + 14,
          height: densityEl.offsetHeight + 12,
        })
      }
    }
  }

  if (settings.showCoordinates) {
    group('graticule')
    // 12.5px CSS at desktop preview -> >= 6.09 pt at 180 mm (1048-unit SVG viewBox, >= 25.4 px @ 300 DPI).
    const labelFontSize = Math.max(8, 12.5 * s)
    const labelScale = labelFontSize / s
    const placedLabels = []
    const minHorizGap = labelFontSize * 4.2
    const minVertGap = labelFontSize * 2.1

    const labelBoxFor = (label, x, y, anchor) => {
      const w = label.length * labelFontSize * 0.62 + 6
      const h = labelFontSize + 3
      const rx = anchor === 'end' ? x - w + 3 : anchor === 'start' ? x - 3 : x - w / 2
      const ry = y - labelFontSize * 0.85
      return { x: rx, y: ry, width: w, height: h }
    }

    const canPlaceLabel = (edge, pos, box) => {
      if (box.x < 1.5 || box.y < 1.5 || box.x + box.width > width - 1.5 || box.y + box.height > height - 1.5) {
        return false
      }
      if (obstacles.some(obs => rectsOverlap(box, obs))) return false
      if (hitsRenderedData(map, box)) return false
      for (const prev of placedLabels) {
        if (prev.edge !== edge) continue
        const gap = edge === 'top' || edge === 'bottom' ? minHorizGap : minVertGap
        if (Math.abs(prev.pos - pos) < gap) return false
      }
      return true
    }

    const drawTickLabel = (edge, pos, label, x, y, anchor, box) => {
      placedLabels.push({ edge, pos })
      rect(box.x, box.y, box.width, box.height, paper, { rx: 2, 'fill-opacity': 0.84 })
      text(label, x, y, labelScale, anchor)
    }

    // Consistent axis preference across panels:
    // - Meridians (longitude) prefer top edge, falling back to bottom when blocked (skipping if both collide with chrome/data).
    // - Parallels (latitude) prefer right edge, falling back to left when blocked (skipping if both collide with chrome/data).
    const topY = Math.max(12, 16 * s)
    const bottomY = height - Math.max(5, 7 * s)

    for (const { points, longitude, label } of graticule(map, width, height)) {
      path(points, 'none', ink, 0.5)
      marks.at(-1).attrs['stroke-opacity'] = 0.18

      const candidates = []
      for (const [x, y] of points) {
        const top = y < 1
        const bottom = y > height - 1
        const left = x < 1
        const right = x > width - 1
        const horizontal = top || bottom
        const dx = horizontal ? 0 : (left ? 5 : -5) * s
        const dy = horizontal ? (top ? 5 : -5) * s : 0
        path([[x, y], [x + dx, y + dy]], 'none', ink, 1)

        if (longitude && horizontal) {
          candidates.push({
            edge: top ? 'top' : 'bottom',
            priority: top ? 0 : 1,
            pos: x,
            x,
            y: top ? topY : bottomY,
            anchor: 'middle',
          })
        } else if (!longitude && !horizontal) {
          const sideInset = Math.max(6, 7.5 * s)
          candidates.push({
            edge: right ? 'right' : 'left',
            priority: right ? 0 : 1,
            pos: y,
            x: left ? sideInset : width - sideInset,
            y: y + 3.5 * s,
            anchor: left ? 'start' : 'end',
          })
        }
      }

      candidates.sort((a, b) => a.priority - b.priority)
      for (const c of candidates) {
        const box = labelBoxFor(label, c.x, c.y, c.anchor)
        if (canPlaceLabel(c.edge, c.pos, box)) {
          drawTickLabel(c.edge, c.pos, label, c.x, c.y, c.anchor, box)
          break
        }
      }
    }
  }

  if (settings.panelBadge) {
    group('panel-badge')
    rect(10 * s, 10 * s, 30 * s, 30 * s, paper, { rx: 2 })
    text(settings.panelBadge, 25 * s, 31 * s, 16, 'middle', { 'font-weight': 700 })
  }
  if (title) {
    group('figure-title')
    rect(titleX, titleY, titleWidth, titleH, paper, { rx: 4, 'fill-opacity': 0.94 })
    text(title, titleX + titleWidth / 2, titleY + titleH / 2 + size * 0.35 * s, size, 'middle', {
      'font-weight': 600, 'font-style': /^[A-Z][a-z]+ [a-z]+( [a-z]+)?$/.test(title) ? 'italic' : 'normal',
    })
  }
  if (hasNorthArrow) {
    group('north-arrow')
    rect(width - 48 * s, 4 * s, 35 * s, 48 * s, paper, { rx: 4, 'fill-opacity': 0.86 })
    const theta = -map.getBearing() * Math.PI / 180
    const cx = width - 31 * s, cy = 32 * s
    const point = (x, y) => [cx + s * (x * Math.cos(theta) - y * Math.sin(theta)), cy + s * (x * Math.sin(theta) + y * Math.cos(theta))]
    path([point(0, -14), point(6, 10), point(0, 6), point(-6, 10)], paper, ink, s)
    path([point(0, -14), point(0, 6), point(-6, 10)], ink, ink, s)
    const [x, y] = point(0, -21)
    text('N', x, y + 4 * s, 12.5, 'middle', { 'font-weight': 700 })
  }
  if (fittedScale && Number.isFinite(fittedScale.length) && fittedScale.length > 0) {
    groups.push(scaleBarGroup(scaleX, scaleY, fittedScale.length, fittedScale.label, s, dark))
  }
  if (settings.showNeatline) {
    group('neatline')
    rect(0.5, 0.5, width - 1, height - 1, 'none', { stroke: dark ? '#475569' : '#1e293b', 'stroke-width': 1 })
  }
  return groups
}
