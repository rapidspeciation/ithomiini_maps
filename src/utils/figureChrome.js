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
      lines.push({ points, label: +Math.abs(deg).toFixed(6) + '°' + suffix })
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
  const fontSize = Math.max(8, 11 * s)
  const barH = Math.max(3, 4 * s)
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
  const size = title ? Math.min(14, (width / s - 125) / (title.length * 0.65)) : 0
  const titleWidth = title ? Math.min(width - 100 * s, (title.length * size * 0.65 + 24) * s) : 0
  const hasNorthArrow = Boolean(settings.includeNorthArrow || Math.abs(map.getBearing()) > 0.01)

  // Measure bottom-right overlays (attribution, scale bar, density colorbar) so right-edge
  // graticule labels and the scale bar never collide on desktop or mobile frames.
  const credit = settings.includeAttribution ? container.querySelector('.maplibregl-ctrl-attrib') : null
  const creditH = credit?.offsetHeight || 0
  const scale = container.querySelector('.maplibregl-ctrl-scale')
  const scalePadRight = width < 500 ? 10 : 14
  const maxScaleLen = Math.max(96, width * 0.36)
  const fittedScale = settings.includeScaleBar && scale?.textContent
    ? fitScaleBar(parseFloat(scale.style.width), scale.textContent.trim(), maxScaleLen)
    : null
  const scaleTopFromBottom = fittedScale
    ? (creditH ? creditH + (width < 500 ? 5 : 10) : 7) + 8 * s + Math.max(8, 11 * s) + 9 * s
    : (creditH ? creditH + 8 : 10)
  const densityEl = settings.includeLegend !== false ? container.querySelector('.density-legend') : null
  const densityBottomClear = densityEl && densityEl.offsetHeight > 0
    ? Math.max(scaleTopFromBottom, (width < 500 ? 52 : 76) + densityEl.offsetHeight + 10)
    : scaleTopFromBottom + 8

  if (settings.showCoordinates) {
    group('graticule')
    const labelFontSize = Math.max(7.5, 9.5 * s)
    const labelScale = labelFontSize / s
    const topLeftClear = settings.panelBadge ? 52 * s : 28 * s
    const topRightClear = hasNorthArrow ? 62 * s : 28 * s
    const bottomLeftClear = 210 * s
    const bottomRightClear = Math.max(140 * s, fittedScale ? fittedScale.length + scalePadRight + 24 : 90 * s)
    const rightTopClear = hasNorthArrow ? 62 * s : 22 * s
    const rightBottomClear = Math.min(height * 0.55, densityBottomClear)
    const placedTopX = []
    const placedBottomX = []
    const placedRightY = []
    const minHorizGap = labelFontSize * 4.4
    const minVertGap = labelFontSize * 2.2

    const drawTickLabel = (label, x, y, anchor) => {
      const w = label.length * labelFontSize * 0.62 + 6
      const h = labelFontSize + 3
      const rx = anchor === 'end' ? x - w + 3 : anchor === 'start' ? x - 3 : x - w / 2
      rect(rx, y - labelFontSize * 0.85, w, h, paper, { rx: 2, 'fill-opacity': 0.78 })
      text(label, x, y, labelScale, anchor)
    }

    for (const { points, label } of graticule(map, width, height)) {
      path(points, 'none', ink, 0.5)
      marks.at(-1).attrs['stroke-opacity'] = 0.18
      for (const [x, y] of points) {
        const top = y < 1
        const left = x < 1
        const horizontal = top || y > height - 1
        const dx = horizontal ? 0 : (left ? 5 : -5) * s
        const dy = horizontal ? (top ? 5 : -5) * s : 0
        path([[x, y], [x + dx, y + dy]], 'none', ink, 1)
        const halfLabelW = label.length * labelFontSize * 0.34 + 6
        const underTitle = titleWidth && Math.abs(x - width / 2) < titleWidth / 2 + halfLabelW + 6 * s
        if (horizontal) {
          if (top && !underTitle && x > topLeftClear + halfLabelW && x < width - topRightClear - halfLabelW) {
            if (placedTopX.every(px => Math.abs(px - x) >= minHorizGap)) {
              placedTopX.push(x)
              drawTickLabel(label, x, Math.max(11, 15 * s), 'middle')
            }
          } else if (!top && underTitle && x > bottomLeftClear && x < width - bottomRightClear) {
            if (placedBottomX.every(px => Math.abs(px - x) >= minHorizGap)) {
              placedBottomX.push(x)
              drawTickLabel(label, x, height - Math.max(5, 7 * s), 'middle')
            }
          }
        } else if (!left && y > rightTopClear && y < height - rightBottomClear) {
          if (placedRightY.every(py => Math.abs(py - y) >= minVertGap)) {
            placedRightY.push(y)
            drawTickLabel(label, x + dx * 1.5, y + 3 * s, 'end')
          }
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
    rect((width - titleWidth) / 2, 10 * s, titleWidth, 28 * s, paper, { rx: 4, 'fill-opacity': 0.94 })
    text(title, width / 2, (24 + size * 0.35) * s, size, 'middle', {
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
    text('N', x, y + 4 * s, 11, 'middle', { 'font-weight': 700 })
  }
  if (fittedScale && Number.isFinite(fittedScale.length) && fittedScale.length > 0) {
    const x = Math.max(8 * s, width - fittedScale.length - scalePadRight)
    const margin = creditH ? creditH + (width < 500 ? 5 : 10) : 7
    const y = height - margin - 8 * s
    groups.push(scaleBarGroup(x, y, fittedScale.length, fittedScale.label, s, dark))
  }
  if (settings.showNeatline) {
    group('neatline')
    rect(0.5, 0.5, width - 1, height - 1, 'none', { stroke: dark ? '#475569' : '#1e293b', 'stroke-width': 1 })
  }
  return groups
}
