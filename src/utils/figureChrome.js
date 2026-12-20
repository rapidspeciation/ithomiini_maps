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
  const target = Math.max((east - west) * 110 / width, (north - south) * 85 / height)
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

export function scaleBarGroup(x, y, length, label, s, dark) {
  const ink = dark ? '#f8fafc' : '#1e293b'
  const paper = dark ? '#0f172a' : '#ffffff'
  const type = { fill: ink, 'font-size': 11 * s, 'font-family': 'Arial, sans-serif', y: y - 4 * s }
  return { id: 'scale-bar', marks: [
    { tag: 'rect', attrs: { x: x - 4*s, y: y - 17*s, width: length + 8*s, height: 25*s, fill: paper, rx: 4, 'fill-opacity': dark ? 0.82 : 0.88 } },
    { tag: 'rect', attrs: { x, y, width: length, height: 4*s, fill: '#ffffff', stroke: '#000000', 'stroke-width': 0.75*s } },
    { tag: 'rect', attrs: { x, y, width: length/2, height: 4*s, fill: '#000000' } },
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
  const titleWidth = title ? Math.min(width - 100*s, (title.length * size * 0.65 + 24) * s) : 0
  if (settings.showCoordinates) {
    group('graticule')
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
        const underTitle = titleWidth && Math.abs(x - width / 2) < titleWidth / 2 + 18*s
        const labelEdge = underTitle ? !top && x > 260*s && x < width - 240 : top
        if (horizontal && x > 56 * s && x < width - 56 * s && labelEdge) {
          text(label, x, top ? 15 * s : height - 7 * s, 9.5)
        } else if (!horizontal && !left && y > 66 * s && y < height - 70) {
          text(label, x + dx * 1.5, y + 3 * s, 9.5, left ? 'start' : 'end')
        }
      }
    }
  }
  if (settings.panelBadge) {
    group('panel-badge')
    rect(10*s, 10*s, 30*s, 30*s, paper, { rx: 2 })
    text(settings.panelBadge, 25*s, 31*s, 16, 'middle', { 'font-weight': 700 })
  }
  if (title) {
    group('figure-title')
    rect((width - titleWidth) / 2, 10*s, titleWidth, 28*s, paper, { rx: 4, 'fill-opacity': 0.94 })
    text(title, width/2, (24 + size * 0.35)*s, size, 'middle', {
      'font-weight': 600, 'font-style': /^[A-Z][a-z]+ [a-z]+( [a-z]+)?$/.test(title) ? 'italic' : 'normal',
    })
  }
  if (settings.includeNorthArrow || Math.abs(map.getBearing()) > 0.01) {
    group('north-arrow')
    rect(width - 48*s, 4*s, 35*s, 48*s, paper, { rx: 4, 'fill-opacity': 0.86 })
    const theta = -map.getBearing() * Math.PI / 180
    const cx = width - 31*s, cy = 32*s
    const point = (x, y) => [cx + s*(x*Math.cos(theta) - y*Math.sin(theta)), cy + s*(x*Math.sin(theta) + y*Math.cos(theta))]
    path([point(0,-14), point(6,10), point(0,6), point(-6,10)], paper, ink, s)
    path([point(0,-14), point(0,6), point(-6,10)], ink, ink, s)
    const [x, y] = point(0,-21)
    text('N', x, y + 4*s, 11, 'middle', { 'font-weight': 700 })
  }
  const scale = container.querySelector('.maplibregl-ctrl-scale')
  if (settings.includeScaleBar && scale?.textContent) {
    const length = parseFloat(scale.style.width)
    const x = width - length - 14
    const credit = settings.includeAttribution ? container.querySelector('.maplibregl-ctrl-attrib') : null
    const margin = credit?.offsetHeight ? credit.offsetHeight + (width < 500 ? 5 : 10) : 7
    const y = height - margin - 8*s
    groups.push(scaleBarGroup(x, y, length, scale.textContent.trim(), s, dark))
  }
  if (settings.showNeatline) {
    group('neatline')
    rect(0.5, 0.5, width - 1, height - 1, 'none', { stroke: dark ? '#475569' : '#1e293b', 'stroke-width': 1 })
  }
  return groups
}
