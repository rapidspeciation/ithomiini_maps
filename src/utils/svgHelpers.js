const NAMED_COLORS = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  yellow: '#ffff00',
  orange: '#ffa500',
  purple: '#800080',
  cyan: '#00ffff',
  magenta: '#ff00ff',
}

/** Round a coordinate or dimension to 2 decimal places, normalizing -0 and non-finite inputs. */
export function round2(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  const rounded = Math.round(num * 100) / 100
  return Object.is(rounded, -0) ? 0 : rounded
}

/** Round an opacity or scale factor to 3 decimal places. */
export function round3(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  const rounded = Math.round(num * 1000) / 1000
  return Object.is(rounded, -0) ? 0 : rounded
}

/** Round affine matrix rotation/scale coefficients to 8 decimal places to prevent drift over large extents. */
export function round8(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  const rounded = Number(num.toFixed(8))
  return Object.is(rounded, -0) ? 0 : rounded
}

/** Escape text or attribute values for standalone XML/SVG serialization. */
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function toHexByte(value) {
  return clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0')
}

function parseRgbChannel(token) {
  const trimmed = token.trim()
  if (trimmed.endsWith('%')) {
    return (parseFloat(trimmed.slice(0, -1)) / 100) * 255
  }
  return parseFloat(trimmed)
}

function parseAlpha(token) {
  if (token == null) return 1
  const trimmed = token.trim()
  if (!trimmed) return 1
  if (trimmed.endsWith('%')) {
    return clamp(parseFloat(trimmed.slice(0, -1)) / 100, 0, 1)
  }
  const num = parseFloat(trimmed)
  return Number.isFinite(num) ? clamp(num, 0, 1) : 1
}

/**
 * Normalize any CSS color string (#rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(),
 * CSS4 rgb(r g b / a), transparent, named colors) into Illustrator/Inkscape-safe
 * `#rrggbb` hex + numeric opacity in [0, 1].
 */
export function parseCssColor(value, fallback = '#000000') {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw || raw.startsWith('var(')) {
    return raw === fallback ? { hex: '#000000', opacity: 1 } : parseCssColor(fallback, '#000000')
  }
  const lower = raw.toLowerCase()
  if (lower === 'transparent' || lower === 'none') {
    return { hex: '#000000', opacity: 0 }
  }
  if (NAMED_COLORS[lower]) {
    return { hex: NAMED_COLORS[lower], opacity: 1 }
  }
  if (lower.startsWith('#')) {
    const hexBody = lower.slice(1)
    if (/^[0-9a-f]{3}$/.test(hexBody)) {
      const r = hexBody[0] + hexBody[0]
      const g = hexBody[1] + hexBody[1]
      const b = hexBody[2] + hexBody[2]
      return { hex: `#${r}${g}${b}`, opacity: 1 }
    }
    if (/^[0-9a-f]{4}$/.test(hexBody)) {
      const r = hexBody[0] + hexBody[0]
      const g = hexBody[1] + hexBody[1]
      const b = hexBody[2] + hexBody[2]
      const a = parseInt(hexBody[3] + hexBody[3], 16) / 255
      return { hex: `#${r}${g}${b}`, opacity: round3(a) }
    }
    if (/^[0-9a-f]{6}$/.test(hexBody)) {
      return { hex: `#${hexBody}`, opacity: 1 }
    }
    if (/^[0-9a-f]{8}$/.test(hexBody)) {
      const a = parseInt(hexBody.slice(6, 8), 16) / 255
      return { hex: `#${hexBody.slice(0, 6)}`, opacity: round3(a) }
    }
  }
  const rgbMatch = lower.match(/^rgba?\(([^)]+)\)$/)
  if (rgbMatch) {
    const inner = rgbMatch[1].trim()
    let channels = []
    let alphaToken = null
    if (inner.includes(',')) {
      const parts = inner.split(',').map(part => part.trim())
      channels = parts.slice(0, 3)
      alphaToken = parts[3] ?? null
    } else {
      const [rgbPart, slashAlpha] = inner.split('/')
      channels = rgbPart.trim().split(/\s+/).filter(Boolean)
      alphaToken = slashAlpha ?? null
    }
    if (channels.length >= 3) {
      const r = parseRgbChannel(channels[0])
      const g = parseRgbChannel(channels[1])
      const b = parseRgbChannel(channels[2])
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return {
          hex: `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`,
          opacity: round3(parseAlpha(alphaToken)),
        }
      }
    }
  }
  return fallback !== value ? parseCssColor(fallback, '#000000') : { hex: '#000000', opacity: 1 }
}

/**
 * MapLibre draws `circle-stroke-width` outward from `circle-radius` ([R, R + sw]),
 * whereas SVG centers stroke on `r` ([r - sw/2, r + sw/2]). Use this radius for
 * exact stroke parity on MapLibre circle layers.
 */
export function outwardStrokeRadius(circleRadius, strokeWidth) {
  return (Number(circleRadius) || 0) + (Number(strokeWidth) || 0) / 2
}

/**
 * SVG path for non-circle (and circle) marker shapes matching `src/utils/shapes.js`
 * (`drawShape`) geometry around `(cx, cy)` with `halfSize = innerSize / 2`.
 */
export function shapeSvgPath(shape, cx, cy, halfSize) {
  const r = Math.max(0, Number(halfSize) || 0)
  const x = Number(cx) || 0
  const y = Number(cy) || 0
  switch (shape) {
    case 'square': {
      const x0 = round2(x - r)
      const y0 = round2(y - r)
      const x1 = round2(x + r)
      const y1 = round2(y + r)
      return `M${x0} ${y0}H${x1}V${y1}H${x0}Z`
    }
    case 'triangle': {
      // Matches shapes.js: h = innerSize * 0.866 = (2 * r) * 0.866
      const halfH = r * 0.866
      const top = round2(y - halfH)
      const bottom = round2(y + halfH)
      const left = round2(x - r)
      const right = round2(x + r)
      return `M${round2(x)} ${top}L${right} ${bottom}L${left} ${bottom}Z`
    }
    case 'rhombus':
    case 'diamond': {
      return `M${round2(x)} ${round2(y - r)}L${round2(x + r)} ${round2(y)}L${round2(x)} ${round2(y + r)}L${round2(x - r)} ${round2(y)}Z`
    }
    case 'circle':
    default: {
      const rr = round2(r)
      const xLeft = round2(x - r)
      const xRight = round2(x + r)
      const yy = round2(y)
      return `M${xLeft} ${yy}A${rr} ${rr} 0 1 0 ${xRight} ${yy}A${rr} ${rr} 0 1 0 ${xLeft} ${yy}Z`
    }
  }
}

/**
 * Closed SVG pie wedge path around `(cx, cy)` of radius `r`, clockwise from
 * `startAngle` to `endAngle` (Canvas 2D radians: 0 = 3 o'clock, -PI/2 = 12 o'clock).
 */
export function pieWedgePath(cx, cy, radius, startAngle, endAngle) {
  const r = Math.max(0, Number(radius) || 0)
  const sweep = endAngle - startAngle
  if (sweep <= 0 || r <= 0) return ''
  if (sweep >= Math.PI * 2 - 1e-6) {
    return shapeSvgPath('circle', cx, cy, r)
  }
  const x1 = round2(cx + r * Math.cos(startAngle))
  const y1 = round2(cy + r * Math.sin(startAngle))
  const x2 = round2(cx + r * Math.cos(endAngle))
  const y2 = round2(cy + r * Math.sin(endAngle))
  const largeArc = sweep > Math.PI ? 1 : 0
  const rr = round2(r)
  return `M${round2(cx)} ${round2(cy)}L${x1} ${y1}A${rr} ${rr} 0 ${largeArc} 1 ${x2} ${y2}Z`
}

/**
 * Open SVG arc path around `(cx, cy)` of radius `r`, clockwise from
 * `startAngle` to `endAngle` (used for cluster composition rings).
 */
export function arcPath(cx, cy, radius, startAngle, endAngle) {
  const r = Math.max(0, Number(radius) || 0)
  const sweep = endAngle - startAngle
  if (sweep <= 0 || r <= 0) return ''
  const rr = round2(r)
  if (sweep >= Math.PI * 2 - 1e-6) {
    const x1 = round2(cx + r * Math.cos(startAngle))
    const y1 = round2(cy + r * Math.sin(startAngle))
    const xMid = round2(cx + r * Math.cos(startAngle + Math.PI))
    const yMid = round2(cy + r * Math.sin(startAngle + Math.PI))
    return `M${x1} ${y1}A${rr} ${rr} 0 1 1 ${xMid} ${yMid}A${rr} ${rr} 0 1 1 ${x1} ${y1}`
  }
  const x1 = round2(cx + r * Math.cos(startAngle))
  const y1 = round2(cy + r * Math.sin(startAngle))
  const x2 = round2(cx + r * Math.cos(endAngle))
  const y2 = round2(cy + r * Math.sin(endAngle))
  const largeArc = sweep > Math.PI ? 1 : 0
  return `M${x1} ${y1}A${rr} ${rr} 0 ${largeArc} 1 ${x2} ${y2}`
}

/** Build a closed SVG subpath for one linear ring `[[x, y], ...]`. */
function ringPath(points) {
  if (!Array.isArray(points) || points.length < 3) return ''
  const coords = points.filter(pt => Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
  if (coords.length < 3) return ''
  const last = coords[coords.length - 1]
  const first = coords[0]
  const trimClosing = coords.length > 3 && Math.abs(last[0] - first[0]) < 1e-6 && Math.abs(last[1] - first[1]) < 1e-6
  const list = trimClosing ? coords.slice(0, -1) : coords
  let d = `M${round2(list[0][0])} ${round2(list[0][1])}`
  for (let i = 1; i < list.length; i++) {
    d += `L${round2(list[i][0])} ${round2(list[i][1])}`
  }
  return `${d}Z`
}

/** Build a single SVG `d` string for a Polygon (outer ring + holes, use with `fill-rule="evenodd"`). */
export function polygonPath(rings) {
  if (!Array.isArray(rings)) return ''
  return rings.map(ringPath).filter(Boolean).join('')
}

/** Build a single SVG `d` string for a MultiPolygon (array of Polygon ring arrays). */
export function multiPolygonPath(polygons) {
  if (!Array.isArray(polygons)) return ''
  return polygons.map(polygonPath).filter(Boolean).join('')
}

/** Build an open SVG polyline `d` string for `[[x, y], ...]`. */
export function polylinePath(points) {
  if (!Array.isArray(points) || points.length < 2) return ''
  const coords = points.filter(pt => Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
  if (coords.length < 2) return ''
  let d = `M${round2(coords[0][0])} ${round2(coords[0][1])}`
  for (let i = 1; i < coords.length; i++) {
    d += `L${round2(coords[i][0])} ${round2(coords[i][1])}`
  }
  return d
}

/** Serialize an XML attribute object into a space-prefixed attribute string. */
export function formatAttrs(attrs) {
  const parts = []
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === '') continue
    parts.push(`${key}="${escapeXml(value)}"`)
  }
  return parts.length ? ` ${parts.join(' ')}` : ''
}

/** Compute an explicit alphabetic baseline Y for text visually centered at `centerY`. */
export function alphabeticBaselineY(centerY, fontSize, baselineRatio = 0.35) {
  return round2((Number(centerY) || 0) + (Number(fontSize) || 12) * baselineRatio)
}

/**
 * Emit stacked halo `<text>` primitives with explicit alphabetic baseline Y per line.
 * Avoids `paint-order` and `dominant-baseline` for full Adobe Illustrator & Inkscape parity.
 * All halo lines are emitted before all foreground lines so multi-line halos never obscure text.
 */
export function stackedHaloText({
  x,
  y,
  lines,
  lineHeight,
  fontSize = 12,
  fontFamily = "'Open Sans', Arial, Helvetica, sans-serif",
  fontWeight = '700',
  fontStyle = 'normal',
  textAnchor = 'middle',
  fill = '#1d2b28',
  fillOpacity = 1,
  haloColor = '#ffffff',
  haloOpacity = 1,
  haloWidth = 3,
  baselineRatio = 0.35,
}) {
  const textLines = Array.isArray(lines)
    ? lines.map(line => String(line ?? '')).filter(line => line.length > 0)
    : String(lines ?? '').split('\n').filter(line => line.length > 0)
  if (!textLines.length) return ''

  const lh = Number.isFinite(lineHeight) ? lineHeight : fontSize * 1.2
  const fillParsed = parseCssColor(fill)
  const finalFillOpacity = round3(fillParsed.opacity * (fillOpacity ?? 1))
  const haloParsed = parseCssColor(haloColor)
  const finalHaloOpacity = round3(haloParsed.opacity * (haloOpacity ?? 1))

  const lineBaselines = textLines.map((text, index) => {
    const lineCenterY = y + (index - (textLines.length - 1) / 2) * lh
    return { text, baselineY: alphabeticBaselineY(lineCenterY, fontSize, baselineRatio) }
  })

  const sharedFontAttrs = {
    'font-family': fontFamily,
    'font-size': round2(fontSize),
    'font-weight': fontWeight,
    'font-style': fontStyle !== 'normal' ? fontStyle : undefined,
    'text-anchor': textAnchor,
  }

  const elements = []
  if (haloWidth > 0 && finalHaloOpacity > 0) {
    for (const { text, baselineY } of lineBaselines) {
      elements.push(`<text${formatAttrs({
        x: round2(x),
        y: baselineY,
        ...sharedFontAttrs,
        fill: 'none',
        stroke: haloParsed.hex,
        'stroke-width': round2(haloWidth),
        'stroke-opacity': finalHaloOpacity < 1 ? finalHaloOpacity : undefined,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
      })}>${escapeXml(text)}</text>`)
    }
  }
  for (const { text, baselineY } of lineBaselines) {
    elements.push(`<text${formatAttrs({
      x: round2(x),
      y: baselineY,
      ...sharedFontAttrs,
      fill: fillParsed.hex,
      'fill-opacity': finalFillOpacity < 1 ? finalFillOpacity : undefined,
      stroke: 'none',
    })}>${escapeXml(text)}</text>`)
  }
  return elements.join('')
}
