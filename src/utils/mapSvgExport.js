import { figureChrome, figureColors, figureFrame, figureMillimetres, isFigure, showsLegend } from './figureChrome'
import { useDataStore } from '../stores/data'
import { useLegendStore } from '../stores/legend'
import { useHostPlantStore } from '../stores/hostPlants'
import { useSDMStore } from '../stores/sdm'
import { usePlanningStore } from '../stores/planning'
import { withMapExport } from './mapExportQueue'
import { imageExportDimensions } from './mapImageExport'
import { figureShapeHalf } from './figurePies'
import { buildHybridSvg } from './mapSvgBuilder'
import { parseCssColor } from './svgHelpers'
import {
  resolveMergedPieSegments,
  resolveUnmergedPieSegments,
} from './siteQuantization'
import {
  groupRecordsBySite,
  markerSizeFactor,
  MERGED_SIZE_CAP,
  summarizeSites,
} from './sites'
import { readClusterLeaves } from './clusterLeaves'
import { clusterCircleRadius, combineSiteSegments } from './clusterComposition'
import { generateSpeciesBorderColors } from './colors'
import { OTHER_COLOR } from './colorPlan'
import { LOCALITY_PALETTES } from './localityArrows'
import { MAP_STYLES } from './mapStyles'
import { DYNAMIC_COLORS } from './constants'
import { generateHexBins, generateRangePolygons } from './rangePolygons'
import { buildHexGrid, interpolateHexColor as interpolateRampColor } from './hexGrid'
import { resolveHeatmapRamp, resolveHexRamp } from './heatmap'
import {
  BORDER_SCALE_STOPS,
  HEX_RAMP,
  iconBorderWidth,
  interpolateZoom,
  markerZoom,
  POINT_CIRCLE_SCALE_STOPS,
  resolveSiteMarkerStyle,
} from '../composables/useDataLayer'
import { siteLabelsShown } from '../composables/useLocalityLayer'

const MAX_CANVAS_DIM = 4096
const MAX_RASTER_PIXELS = 16_777_216
const TILE_EXTENT = 8192
const SITE_ICON_RADIUS = 16
const HOST_PLANT_COLORS = ['#16a34a', '#f59e0b', '#06b6d4', '#ef4444', '#8b5cf6']
const HEX_STOPS = [0, 0.2, 0.4, 0.6, 0.8, 1]

// Non-basemap layers hidden via 0-opacity during basemap capture.
// Transient interactive layers (`points-hover`, `points-highlight`, `points-glow`,
// `cluster-extent-dynamic*`, `collection-locality-highlight`, `bbox-selection-*`)
// are intentionally excluded from the publication SVG; `cluster-points-layer`
// (member dots of an expanded cluster) is exported as vector circles when visible.
const NON_BASEMAP_LAYER_IDS = new Set([
  'points-layer',
  'points-halo',
  'points-hover',
  'points-highlight',
  'points-glow',
  'clusters',
  'cluster-count',
  'cluster-composition-rings',
  'cluster-points-layer',
  'cluster-extent-dynamic',
  'cluster-extent-dynamic-outline',
  'heatmap-layer',
  'heatmap-sites-layer',
  'heatmap-hex-fill',
  'heatmap-hex-outline',
  'heatmap-hex-hover',
  'range-fill',
  'range-outline',
  'range-points',
  'country-boundaries-fill',
  'country-boundaries-casing',
  'country-boundaries-line',
  'collection-locality-labels',
  'collection-locality-callouts',
  'collection-locality-highlight',
  'bbox-selection-fill',
  'bbox-selection-outline',
])

const LAYER_OPACITY_PROPS = {
  symbol: ['icon-opacity', 'text-opacity'],
  circle: ['circle-opacity', 'circle-stroke-opacity'],
  fill: ['fill-opacity'],
  line: ['line-opacity'],
  heatmap: ['heatmap-opacity'],
  raster: ['raster-opacity'],
  background: ['background-opacity'],
  'fill-extrusion': ['fill-extrusion-opacity'],
}

// Layer types without a generic opacity paint property (e.g. Stamen Terrain hillshade).
const VISIBILITY_HIDE_TYPES = new Set(['hillshade', 'color-relief', 'sky'])

export function isOverlayLayerId(id) {
  if (!id) return false
  return NON_BASEMAP_LAYER_IDS.has(id) ||
    id.startsWith('sdm-layer') ||
    id.startsWith('host-plant-layer')
}

function isDarkBasemapStyle(styleKey) {
  return MAP_STYLES[styleKey]?.theme === 'night' || styleKey === 'satellite'
}

function waitAnimationFrame() {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
    else setTimeout(resolve, 16)
  })
}

function waitForRenderedFrame(map, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let sawRender = false
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      map.off('render', onRender)
      map.off('idle', onIdle)
      if (error) reject(error)
      else resolve()
    }
    const onRender = () => { sawRender = true }
    const onIdle = () => {
      if (sawRender) {
        finish()
      } else {
        map.once('render', () => finish())
        map.triggerRepaint()
      }
    }
    const timer = setTimeout(() => {
      finish(new Error('The map did not finish rendering for Hybrid SVG export. Wait for tiles to finish loading and retry.'))
    }, timeoutMs)
    map.on('render', onRender)
    map.on('idle', onIdle)
    map.triggerRepaint()
  })
}

function readPngDimensions(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) return null
  try {
    const raw = atob(dataUrl.slice('data:image/png;base64,'.length, 'data:image/png;base64,'.length + 64))
    if (raw.length < 24) return null
    const bytes = Uint8Array.from(raw, ch => ch.charCodeAt(0))
    // PNG magic header: 89 50 4E 47 0D 0A 1A 0A
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null
    const width = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0
    const height = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0
    return { width, height }
  } catch {
    return null
  }
}

async function verifyTransparentDataUrl(dataUrl) {
  const image = await new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not decode captured heatmap PNG.'))
    img.src = dataUrl
  })
  const sampleW = Math.min(image.width, 128)
  const sampleH = Math.min(image.height, 128)
  const probe = document.createElement('canvas')
  probe.width = sampleW
  probe.height = sampleH
  const ctx = probe.getContext('2d')
  if (!ctx) return { hasTransparentPixels: true, minAlpha: 0 }
  ctx.clearRect(0, 0, sampleW, sampleH)
  ctx.drawImage(image, 0, 0, sampleW, sampleH)
  const data = ctx.getImageData(0, 0, sampleW, sampleH).data
  let minAlpha = 255
  let transparentCount = 0
  for (let i = 3; i < data.length; i += 4) {
    const a = data[i]
    if (a < minAlpha) minAlpha = a
    if (a === 0) transparentCount++
  }
  return { hasTransparentPixels: transparentCount > 0, minAlpha }
}

/**
 * Reconstruct MapLibre's 8192-unit tile-rounded image corners (`image_source.ts:238-252`)
 * so even heavily overzoomed SDM rasters align <= 1.0 px against WebGL rendering.
 */
export function roundSdmGeoCornersToTileGrid(geoCorners) {
  if (!Array.isArray(geoCorners) || geoCorners.length !== 4) return geoCorners
  const merc = geoCorners.map(([lng, lat]) => {
    const x = (180 + lng) / 360
    const sinLat = Math.sin((lat * Math.PI) / 180)
    const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)
    return { x, y }
  })
  const minX = Math.min(...merc.map(p => p.x))
  const maxX = Math.max(...merc.map(p => p.x))
  const minY = Math.min(...merc.map(p => p.y))
  const maxY = Math.max(...merc.map(p => p.y))
  const dMax = Math.max(maxX - minX, maxY - minY)
  if (!Number.isFinite(dMax) || dMax <= 0) return geoCorners
  const zoom = Math.max(0, Math.floor(-Math.log(dMax) / Math.LN2))
  const tilesAtZoom = Math.pow(2, zoom)
  const tileX = Math.floor(((minX + maxX) / 2) * tilesAtZoom)
  const tileY = Math.floor(((minY + maxY) / 2) * tilesAtZoom)

  return merc.map(({ x, y }) => {
    const tx = Math.round((x * tilesAtZoom - tileX) * TILE_EXTENT)
    const ty = Math.round((y * tilesAtZoom - tileY) * TILE_EXTENT)
    const mx = (tx / TILE_EXTENT + tileX) / tilesAtZoom
    const my = (ty / TILE_EXTENT + tileY) / tilesAtZoom
    const lng = mx * 360 - 180
    const lat = (360 / Math.PI) * Math.atan(Math.exp(((180 - my * 360) * Math.PI) / 180)) - 90
    return [lng, lat]
  })
}

function getViewportLngRange(map, width, height) {
  const corners = [
    map.unproject([0, 0]),
    map.unproject([width, 0]),
    map.unproject([width, height]),
    map.unproject([0, height]),
  ]
  const lngs = corners.map(c => c.lng).filter(Number.isFinite)
  if (!lngs.length) return { minLng: -180, maxLng: 180 }
  return {
    minLng: Math.min(...lngs),
    maxLng: Math.max(...lngs),
  }
}

function worldOffsetsForLngSpan(minLng, maxLng, viewRange, renderWorldCopies) {
  if (!renderWorldCopies) return [0]
  const kMin = Math.max(-5, Math.floor((viewRange.minLng - maxLng - 20) / 360))
  const kMax = Math.min(5, Math.ceil((viewRange.maxLng - minLng + 20) / 360))
  const offsets = []
  for (let k = kMin; k <= kMax; k++) offsets.push(k)
  return offsets.length ? offsets : [0]
}

function pointIntersectsViewport(pt, width, height, margin = 48) {
  return Number.isFinite(pt.x) && Number.isFinite(pt.y) &&
    pt.x >= -margin && pt.x <= width + margin &&
    pt.y >= -margin && pt.y <= height + margin
}

function bboxIntersectsViewport(points, width, height, margin = 48) {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const pt of points) {
    if (pt[0] < minX) minX = pt[0]
    if (pt[0] > maxX) maxX = pt[0]
    if (pt[1] < minY) minY = pt[1]
    if (pt[1] > maxY) maxY = pt[1]
  }
  return maxX >= -margin && minX <= width + margin && maxY >= -margin && minY <= height + margin
}

function computeSiteIconSize(style, zoom, sizeFactor) {
  const base = (style.pointSize || 10) * 0.9
  const bw = style.borderWidth || 0
  const stops = POINT_CIRCLE_SCALE_STOPS.map(([zStop, scale]) => {
    const border = bw * interpolateZoom(BORDER_SCALE_STOPS, zStop) / 2
    return [zStop, (base * scale * sizeFactor + border) / SITE_ICON_RADIUS]
  })
  return interpolateZoom(stops, markerZoom(style, zoom))
}

function computePointsHaloRadius(style, zoom, sizeFactor) {
  const base = (style.pointSize || 10) * 0.9
  const extra = (style.borderWidth || 0) / 2 + 0.75 * (style.markerScale ?? 1)
  const stops = POINT_CIRCLE_SCALE_STOPS.map(([zStop, scale]) => [zStop, base * scale * sizeFactor + extra])
  return interpolateZoom(stops, markerZoom(style, zoom))
}

function interpolateHexColor(density) {
  const d = Math.max(0, Math.min(1, Number(density) || 0))
  for (let i = 1; i < HEX_STOPS.length; i++) {
    if (d <= HEX_STOPS[i]) {
      const t = (d - HEX_STOPS[i - 1]) / (HEX_STOPS[i] - HEX_STOPS[i - 1])
      const c0 = parseCssColor(HEX_RAMP[i - 1]).hex
      const c1 = parseCssColor(HEX_RAMP[i]).hex
      const r = Math.round(parseInt(c0.slice(1, 3), 16) + (parseInt(c1.slice(1, 3), 16) - parseInt(c0.slice(1, 3), 16)) * t)
      const g = Math.round(parseInt(c0.slice(3, 5), 16) + (parseInt(c1.slice(3, 5), 16) - parseInt(c0.slice(3, 5), 16)) * t)
      const b = Math.round(parseInt(c0.slice(5, 7), 16) + (parseInt(c1.slice(5, 7), 16) - parseInt(c0.slice(5, 7), 16)) * t)
      return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
    }
  }
  return HEX_RAMP[HEX_RAMP.length - 1]
}

/** Pixel ratio that captures the basemap at the figure's print resolution. */
export function computePixelRatio(map, settings, widthCss, heightCss) {
  let requestedRatio
  if (settings?.enabled) {
    const { width: outW, height: outH } = imageExportDimensions(settings)
    requestedRatio = Math.max(outW / widthCss, outH / heightCss)
  } else {
    requestedRatio = Math.max(1, (Number(settings?.dpi) || 200) / 100)
  }
  const uncappedRatio = Math.max(1, Math.min(settings?.enabled ? 8 : 4, requestedRatio))
  const gl = map.painter?.context?.gl || null
  let maxRenderbuffer = MAX_CANVAS_DIM
  if (gl && typeof gl.getParameter === 'function') {
    try {
      const param = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)
      if (Number.isFinite(param) && param > 0) maxRenderbuffer = param
    } catch { /* fallback to 4096 */ }
  }
  const maxDim = Math.min(MAX_CANVAS_DIM, maxRenderbuffer)
  const dimCapRatio = maxDim / Math.max(widthCss, heightCss)
  const pixelCapRatio = Math.sqrt(MAX_RASTER_PIXELS / (widthCss * heightCss))
  const pixelRatio = Math.max(1, Math.min(uncappedRatio, dimCapRatio, pixelCapRatio))
  const clampedByCanvasCap = pixelRatio < uncappedRatio - 1e-3
  return { pixelRatio, requestedRatio, uncappedRatio, clampedByCanvasCap }
}

function isElementVisible(element) {
  if (!element || typeof window === 'undefined') return false
  const style = window.getComputedStyle(element)
  return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0
}

function relativeRect(rect, originRect) {
  return {
    x: rect.left - originRect.left,
    y: rect.top - originRect.top,
    width: rect.width,
    height: rect.height,
  }
}

function measureTextLines(el, originRect) {
  const textNodes = [...el.childNodes].filter(
    node => node.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 0
  )
  if (!textNodes.length) {
    const text = el.textContent.trim()
    return text ? [{ text, box: relativeRect(el.getBoundingClientRect(), originRect) }] : []
  }
  const lines = new Map()
  for (const node of textNodes) {
    for (const word of node.textContent.matchAll(/\S+/g)) {
      const range = document.createRange()
      range.setStart(node, word.index)
      range.setEnd(node, word.index + word[0].length)
      const r = range.getBoundingClientRect()
      if (r.width <= 0 && r.height <= 0) continue
      const yKey = Math.round(r.top)
      if (!lines.has(yKey)) {
        lines.set(yKey, {
          text: '',
          box: { x: r.left - originRect.left, y: r.top - originRect.top, width: 0, height: r.height },
        })
      }
      const line = lines.get(yKey)
      line.text += (line.text ? ' ' : '') + word[0]
      line.box.width = Math.max(line.box.width, r.right - originRect.left - line.box.x)
    }
  }
  if (lines.size) return [...lines.values()]
  const fallbackText = textNodes.map(n => n.textContent.trim()).join(' ').trim()
  return fallbackText ? [{ text: fallbackText, box: relativeRect(el.getBoundingClientRect(), originRect) }] : []
}

function snapshotChrome(container, canvasRect, settings, { mode, isDark, hexMaxCount, bearing, heatmapSettings = null }) {
  const widthCss = canvasRect.width
  const chrome = {}

  // Title strip (?export=1)
  const titleEl = container.querySelector('.export-title-strip')
  if (titleEl && isElementVisible(titleEl)) {
    const style = window.getComputedStyle(titleEl)
    chrome.title = {
      text: titleEl.textContent.trim(),
      box: relativeRect(titleEl.getBoundingClientRect(), canvasRect),
      background: style.backgroundColor,
      color: style.color,
      fontSize: parseFloat(style.fontSize) || 20,
      fontWeight: style.fontWeight || '700',
      fontFamily: style.fontFamily,
    }
  }

  // Main legend
  const showLegend = settings?.enabled ? showsLegend(settings) : true
  const legendEl = showLegend ? container.querySelector('.legend-container') : null
  if (legendEl && isElementVisible(legendEl)) {
    const rect = legendEl.getBoundingClientRect()
    const renderedScale = legendEl.offsetWidth ? rect.width / legendEl.offsetWidth : 1
    const legendStyle = window.getComputedStyle(legendEl)
    const contentEl = legendEl.querySelector('.legend-content') || legendEl
    const contentBox = relativeRect(contentEl.getBoundingClientRect(), canvasRect)
    const rows = []
    const rowNodes = legendEl.querySelectorAll('.legend-title, .legend-group-header, .legend-item, .legend-more, .legend-size')
    for (const el of rowNodes) {
      if (!isElementVisible(el)) continue
      const rowBox = relativeRect(el.getBoundingClientRect(), canvasRect)
      if (rowBox.y + rowBox.height <= contentBox.y ||
          rowBox.y >= contentBox.y + contentBox.height ||
          rowBox.x + rowBox.width <= contentBox.x ||
          rowBox.x >= contentBox.x + contentBox.width) {
        continue
      }
      let type = 'item'
      let textEl = el.querySelector('.legend-label') || el
      if (el.classList.contains('legend-title')) {
        type = 'title'
        textEl = el.querySelector('.legend-title-text, .level-option.active') || el.querySelector('span') || el
      } else if (el.classList.contains('legend-group-header')) {
        type = 'header'
        textEl = el.querySelector('.species-name') || el
      } else if (el.classList.contains('legend-more')) {
        type = 'more'
        textEl = el
      }
      const textStyle = window.getComputedStyle(textEl)
      const transform = value => (textStyle.textTransform === 'uppercase' ? value.toUpperCase() : value)
      const lines = measureTextLines(textEl, canvasRect).map(line => ({ ...line, text: transform(line.text) }))
      const label = lines.map(line => line.text).join(' ').trim()

      const shapeSvg = el.querySelector('.legend-shape')
      const shapeMark = shapeSvg?.querySelector('circle, rect, polygon')
      const moreDot = el.querySelector('.more-dot')
      const sizeMark = el.querySelector('.legend-size-mark')
      const collapsedSwatch = el.querySelector('.collapsed-swatch')
      const speciesIndicator = el.querySelector('.species-indicator')

      let shapeBox = null
      let shapeType = 'circle'
      let shapeColor = null
      let shapeStroke = null
      let shapeStrokeWidth = 0

      if (shapeSvg && isElementVisible(shapeSvg)) {
        shapeBox = relativeRect(shapeSvg.getBoundingClientRect(), canvasRect)
        const tag = shapeMark?.tagName?.toLowerCase()
        shapeType = tag === 'rect'
          ? 'square'
          : tag === 'polygon'
            ? (shapeMark.getAttribute('points')?.startsWith('16,4 29') ? 'triangle' : 'rhombus')
            : 'circle'
        shapeColor = shapeMark?.getAttribute('fill') || '#6b7280'
        shapeStroke = shapeMark?.getAttribute('stroke') || null
        const rawSw = parseFloat(shapeMark?.getAttribute('stroke-width') || '0')
        shapeStrokeWidth = rawSw * (Math.min(shapeBox.width, shapeBox.height) / 32)
      } else if (sizeMark && isElementVisible(sizeMark)) {
        shapeBox = relativeRect(sizeMark.getBoundingClientRect(), canvasRect)
        shapeType = 'ring'
        shapeStroke = sizeMark.querySelector('circle').getAttribute('stroke')
        shapeStrokeWidth = parseFloat(sizeMark.querySelector('circle').getAttribute('stroke-width')) * renderedScale
      } else if (moreDot && isElementVisible(moreDot)) {
        const dotStyle = window.getComputedStyle(moreDot)
        shapeBox = relativeRect(moreDot.getBoundingClientRect(), canvasRect)
        shapeType = 'dot'
        shapeColor = dotStyle.backgroundColor || OTHER_COLOR
      } else if (collapsedSwatch && isElementVisible(collapsedSwatch)) {
        const swStyle = window.getComputedStyle(collapsedSwatch)
        shapeBox = relativeRect(collapsedSwatch.getBoundingClientRect(), canvasRect)
        shapeType = 'dot'
        shapeColor = swStyle.backgroundColor || OTHER_COLOR
      } else if (speciesIndicator && isElementVisible(speciesIndicator)) {
        const indStyle = window.getComputedStyle(speciesIndicator)
        shapeBox = relativeRect(speciesIndicator.getBoundingClientRect(), canvasRect)
        shapeType = parseFloat(indStyle.borderRadius) >= 4 ? 'dot' : 'square'
        shapeColor = 'transparent'
        shapeStroke = indStyle.borderColor || '#6b7280'
        shapeStrokeWidth = (parseFloat(indStyle.borderWidth) || 2) * renderedScale
      }

      const countEl = el.querySelector('.legend-count, .more-count, .subspecies-count')
      const countVisible = countEl && isElementVisible(countEl)
      const countStyle = countVisible ? window.getComputedStyle(countEl) : null
      const rowStyle = window.getComputedStyle(el)

      rows.push({
        type,
        label,
        box: relativeRect(el.getBoundingClientRect(), canvasRect),
        textBox: relativeRect(textEl.getBoundingClientRect(), canvasRect),
        lines,
        color: textStyle.color,
        fontSize: (parseFloat(textStyle.fontSize) || 12) * renderedScale,
        fontWeight: textStyle.fontWeight,
        fontStyle: textStyle.fontStyle,
        fontFamily: textStyle.fontFamily,
        dividerColor: type === 'title' ? rowStyle.borderBottomColor : type === 'more' ? rowStyle.borderTopColor : null,
        dividerWidth: (type === 'title' ? parseFloat(rowStyle.borderBottomWidth) || 0 : type === 'more' ? parseFloat(rowStyle.borderTopWidth) || 0 : 0) * renderedScale,
        count: countVisible ? countEl.textContent.trim() : null,
        countBox: countVisible ? relativeRect(countEl.getBoundingClientRect(), canvasRect) : null,
        countColor: countStyle?.color || null,
        countFontSize: countStyle ? (parseFloat(countStyle.fontSize) || 11) * renderedScale : null,
        shapeBox,
        shapeType,
        shapeColor,
        shapeStroke,
        shapeStrokeWidth,
      })
    }

    chrome.legend = {
      visible: true,
      box: relativeRect(rect, canvasRect),
      contentBox,
      background: legendStyle.backgroundColor,
      border: legendStyle.borderColor,
      borderWidth: (parseFloat(legendStyle.borderTopWidth) || 1) * renderedScale,
      borderRadius: (parseFloat(legendStyle.borderTopLeftRadius) || 8) * renderedScale,
      rows,
    }
  }

  // Density legend (heatmap or hexbin)
  const densityEl = showLegend ? container.querySelector('.density-legend') : null
  if (densityEl && isElementVisible(densityEl)) {
    const style = window.getComputedStyle(densityEl)
    const titleNode = densityEl.querySelector('strong')
    const rampNode = densityEl.querySelector('.density-ramp')
    const swatchNode = densityEl.querySelector('.density-swatch')
    const singleNode = densityEl.querySelector('.density-single')
    const scaleSpans = [...densityEl.querySelectorAll('.density-scale span')]
    const isHeatmapHex = mode === 'heatmap' && heatmapSettings?.style === 'hex'
    const isRangeHex = mode === 'ranges'
    const isHex = isHeatmapHex || isRangeHex
    const activeHexRamp = isHeatmapHex ? resolveHexRamp(heatmapSettings?.palette, isDark) : HEX_RAMP
    const gradientStops = isHex
      ? activeHexRamp
      : resolveHeatmapRamp(heatmapSettings?.palette, isDark).slice(1)
    const scaleLabels = scaleSpans.map((span, idx) => {
      const s = window.getComputedStyle(span)
      return {
        text: span.textContent.trim(),
        box: relativeRect(span.getBoundingClientRect(), canvasRect),
        color: s.color,
        fontSize: parseFloat(s.fontSize) || 10,
        align: idx === scaleSpans.length - 1 && scaleSpans.length > 1
          ? 'end'
          : (idx > 0 && idx < scaleSpans.length - 1 ? 'middle' : 'start'),
      }
    })
    if (singleNode && isElementVisible(singleNode) && !scaleLabels.length) {
      const singleLines = measureTextLines(singleNode, canvasRect)
      const s = window.getComputedStyle(singleNode)
      for (const line of singleLines) {
        scaleLabels.push({
          text: line.text,
          box: line.box,
          color: s.color,
          fontSize: parseFloat(s.fontSize) || 11,
          align: 'start',
        })
      }
    }
    chrome.densityLegend = {
      visible: true,
      box: relativeRect(densityEl.getBoundingClientRect(), canvasRect),
      background: style.backgroundColor,
      border: style.borderColor,
      borderWidth: parseFloat(style.borderTopWidth) || 1,
      borderRadius: parseFloat(style.borderTopLeftRadius) || 6,
      color: style.color,
      fontFamily: style.fontFamily,
      title: titleNode?.textContent?.trim() || '',
      titleBox: titleNode ? relativeRect(titleNode.getBoundingClientRect(), canvasRect) : null,
      titleFontSize: titleNode ? parseFloat(window.getComputedStyle(titleNode).fontSize) || 11 : 11,
      rampBox: rampNode && isElementVisible(rampNode) ? relativeRect(rampNode.getBoundingClientRect(), canvasRect) : null,
      rampOpacity: rampNode ? parseFloat(window.getComputedStyle(rampNode).opacity || '1') : (swatchNode ? parseFloat(window.getComputedStyle(swatchNode).opacity || '1') : 1),
      gradientStops: rampNode && isElementVisible(rampNode) ? gradientStops : null,
      singleSwatchBox: swatchNode && isElementVisible(swatchNode) ? relativeRect(swatchNode.getBoundingClientRect(), canvasRect) : null,
      singleColor: swatchNode && isElementVisible(swatchNode) ? (isHex && hexMaxCount <= 1 ? activeHexRamp[activeHexRamp.length - 1] : window.getComputedStyle(swatchNode).backgroundColor) : null,
      scaleLabels,
    }
  }

  // Scale bar
  const showScaleBar = !settings?.enabled
  const scaleEl = showScaleBar ? container.querySelector('.maplibregl-ctrl-scale') : null
  if (scaleEl && isElementVisible(scaleEl)) {
    chrome.scaleBar = {
      text: scaleEl.textContent.trim(),
      box: relativeRect(scaleEl.getBoundingClientRect(), canvasRect),
      dark: isDark,
    }
  }

  // Attribution
  const showAttribution = settings?.includeAttribution !== false && !isFigure(settings)
  const attribEl = showAttribution ? container.querySelector('.maplibregl-ctrl-attrib') : null
  if (attribEl && isElementVisible(attribEl)) {
    const inner = attribEl.querySelector('.maplibregl-ctrl-attrib-inner') || attribEl
    const style = window.getComputedStyle(attribEl)
    const innerStyle = window.getComputedStyle(inner)
    const text = inner.textContent.replace(/\s+/g, ' ').trim()
    if (text) {
      chrome.attribution = {
        text,
        box: relativeRect(attribEl.getBoundingClientRect(), canvasRect),
        textBox: relativeRect(inner.getBoundingClientRect(), canvasRect),
        background: style.backgroundColor,
        color: innerStyle.color || style.color,
        fontSize: parseFloat(innerStyle.fontSize || style.fontSize) || 10,
        fontFamily: innerStyle.fontFamily || style.fontFamily,
      }
    }
  }

  // North arrow (only when map bearing is non-zero)
  if (!settings?.enabled && Math.abs(bearing || 0) > 0.01) {
    const topOffset = chrome.title ? chrome.title.box.y + chrome.title.box.height + 34 : 38
    chrome.northArrow = {
      visible: true,
      cx: Math.max(30, widthCss - 30),
      cy: topOffset,
      radius: 16,
      bearing,
      background: isDark ? 'rgba(20, 24, 34, 0.88)' : 'rgba(255, 255, 255, 0.9)',
      borderColor: isDark ? '#94a3b8' : '#334155',
      color: isDark ? '#f1f5f9' : '#1f2937',
      accentColor: '#dc2626',
    }
  }

  return chrome
}

function resolveRangePointColor(feature, { colorMap, colorAttribute, speciesColorMap, collapsedSpeciesSet }) {
  const props = feature.properties || {}
  if (collapsedSpeciesSet.size > 0 && collapsedSpeciesSet.has(props.scientific_name)) {
    return speciesColorMap[props.scientific_name] || OTHER_COLOR
  }
  const key = props[colorAttribute]
  return colorMap[key] || OTHER_COLOR
}

function collectGeojsonSourceData(map, sourceId) {
  const source = map.getSource(sourceId)
  if (!source) return null
  if (typeof source.serialize === 'function') {
    const serialized = source.serialize()
    if (serialized?.data && typeof serialized.data === 'object' && Array.isArray(serialized.data.features)) {
      return serialized.data
    }
  }
  const raw = source._data?.geojson || source._data
  if (raw && typeof raw === 'object' && Array.isArray(raw.features)) return raw
  return null
}

function projectRingWithOffset(map, ring, offsetDeg) {
  return ring.map(coord => {
    const pt = map.project([coord[0] + offsetDeg, coord[1]])
    return [pt.x, pt.y]
  })
}

/** The country borders as drawn: projected lines with the layer's own colour, opacity and width; null when off. */
export function collectCountryBoundaries(map, width, height) {
  const geo = map.getLayer('country-boundaries-line') ? collectGeojsonSourceData(map, 'country-boundaries') : null
  if (!geo?.features?.length) return null
  const paint = (name, layer = 'line') => map.getPaintProperty(`country-boundaries-${layer}`, name)
  // A number, or ['interpolate', ['linear'], ['zoom'], z1, w1, ...].
  const rawWidth = paint('line-width')
  const lineWidth = Array.isArray(rawWidth)
    ? interpolateZoom(Array.from({ length: (rawWidth.length - 3) / 2 }, (_, i) => rawWidth.slice(3 + 2 * i, 5 + 2 * i)), map.getZoom())
    : rawWidth
  const viewLngRange = getViewportLngRange(map, width, height)
  const worldCopies = map.getRenderWorldCopies?.() ?? true
  const paths = []
  for (const { geometry } of geo.features) {
    const lines = { Polygon: g => g.coordinates, MultiPolygon: g => g.coordinates.flat(),
      LineString: g => [g.coordinates], MultiLineString: g => g.coordinates }[geometry?.type]?.(geometry) || []
    for (const line of lines) {
      if (!Array.isArray(line) || line.length < 2) continue
      const { minLng, maxLng } = ringLngRange([line])
      for (const k of worldOffsetsForLngSpan(minLng, maxLng, viewLngRange, worldCopies)) {
        const projected = projectRingWithOffset(map, line, 360 * k)
        if (bboxIntersectsViewport(projected, width, height, 8)) paths.push(projected)
      }
    }
  }
  if (!paths.length) return null
  const casing = map.getLayer('country-boundaries-casing')
    ? { color: paint('line-color', 'casing'), opacity: paint('line-opacity', 'casing'), width: paint('line-width', 'casing') } : null
  return { color: paint('line-color'), opacity: paint('line-opacity'), width: lineWidth, casing, paths }
}

function ringLngRange(rings) {
  let minLng = Infinity
  let maxLng = -Infinity
  for (const ring of rings) {
    for (const coord of ring) {
      if (coord[0] < minLng) minLng = coord[0]
      if (coord[0] > maxLng) maxLng = coord[0]
    }
  }
  return { minLng, maxLng }
}

/**
 * Capture and assemble a 1-click Hybrid Browser SVG from the live MapLibre map.
 * Keeps crisp high-DPI raster basemaps (<image xlink:href=...>) and exports all
 * discrete scientific overlays & map chrome as editable vector SVG primitives,
 * plus independent toggleable <image> layers for SDM & heatmap rasters.
 */
export function exportMapSvg(map, settings, options = {}) {
  if (!map) return Promise.reject(new Error('Open the map view before exporting Hybrid SVG.'))
  return withMapExport(map, () => exportMapSvgLocked(map, settings, options))
}

async function exportMapSvgLocked(map, settings = {}, options = {}) {
  const {
    waitForVisualReady,
    getLocalityLabels,
    styleKey,
    hexMaxCount = 0,
  } = options

  const store = useDataStore()
  const legendStore = useLegendStore()
  const hostPlantStore = useHostPlantStore()
  const sdmStore = useSDMStore()
  const planning = usePlanningStore()

  const container = map.getContainer()
  if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) {
    throw new Error('Open the map view before exporting Hybrid SVG.')
  }

  if (Math.abs(map.getPitch()) > 0.01) {
    throw new Error('Reset map tilt (pitch) to 0° before exporting Hybrid SVG.')
  }

  if (typeof waitForVisualReady === 'function') {
    await waitForVisualReady()
  }

  const canvas = map.getCanvas()
  const canvasRect = canvas.getBoundingClientRect()
  const widthCss = canvasRect.width
  const heightCss = canvasRect.height
  if (widthCss <= 0 || heightCss <= 0) {
    throw new Error('Map canvas has no visible size for Hybrid SVG export.')
  }

  // Stable style generation tracking (never compare map.getStyle() object identity!)
  const initialStyleRef = map.style
  let styleChanged = false
  const onStyleLoad = () => { styleChanged = true }
  map.on('style.load', onStyleLoad)

  const originalPixelRatio = map.getPixelRatio()
  const attributionEl = container.querySelector('.maplibregl-ctrl-attrib')
  const attributionWasOpen = attributionEl?.hasAttribute('open') ?? false
  const warnings = []
  const tileErrors = []
  const onTileError = (event) => {
    const message = event?.error?.message || event?.message || 'Tile load error'
    tileErrors.push(message)
  }

  const savedPaint = []
  const savedLayout = []
  let pauseIncremented = false

  const saveAndSetPaint = (layerId, prop, value) => {
    const transitionProp = `${prop}-transition`
    savedPaint.push({
      layerId,
      prop,
      value: map.getPaintProperty(layerId, prop),
      transitionProp,
      transitionValue: map.getPaintProperty(layerId, transitionProp),
    })
    map.setPaintProperty(layerId, transitionProp, { duration: 0, delay: 0 })
    map.setPaintProperty(layerId, prop, value)
  }

  const saveAndSetVisibility = (layerId, visibility) => {
    savedLayout.push({
      layerId,
      value: map.getLayoutProperty(layerId, 'visibility'),
    })
    map.setLayoutProperty(layerId, 'visibility', visibility)
  }

  const isSameStyle = () => !styleChanged && map.style === initialStyleRef

  try {
    const activeStyleKey = styleKey || store.basemap || 'light'
    const isDark = isDarkBasemapStyle(activeStyleKey)
    const mode = store.visualizationMode
    const zoom = map.getZoom()
    const bearing = map.getBearing()
    const renderWorldCopies = typeof map.getRenderWorldCopies === 'function' ? map.getRenderWorldCopies() : true
    const viewLngRange = getViewportLngRange(map, widthCss, heightCss)
    const liveStyle = map.getStyle()
    if (!liveStyle || !Array.isArray(liveStyle.layers)) {
      throw new Error('The map style is still loading. Wait a moment and try exporting again.')
    }

    const layerOrder = liveStyle.layers.map(layer => layer.id)
    const layerById = new Map(liveStyle.layers.map(layer => [layer.id, layer]))
    const displayedGeo = store.displayGeoJSON
    const filteredGeo = store.filteredGeoJSON
    const style = store.markerStyle
    const colorMap = store.activeColorMap
    const colorAttr = store.colorByAttribute
    const plan = store.colorPlan

    const stabilitySignature = () => {
      const center = map.getCenter()
      const currentOverlayIds = (map.getStyle()?.layers || [])
        .map(layer => layer.id)
        .filter(isOverlayLayerId)
        .sort()
      return JSON.stringify({
        styleChanged,
        sameStyle: map.style === initialStyleRef,
        overlayLayers: currentOverlayIds,
        lng: Math.round(center.lng * 1e6),
        lat: Math.round(center.lat * 1e6),
        zoom: Math.round(map.getZoom() * 1e4),
        bearing: Math.round(map.getBearing() * 1e3),
        pitch: Math.round(map.getPitch() * 1e3),
        width: container.clientWidth,
        height: container.clientHeight,
        filters: store.filters,
        mode: store.visualizationMode,
        heatmapSettings: store.heatmapSettings,
        colorBy: store.colorBy,
        basemap: store.basemap,
        mapStyle: store.markerStyle,
        figure: store.figureContext,
        siteGridKm: store.siteGridKm,
        hidden: legendStore.hiddenItems,
        legendScale: legendStore.scale,
        legendPos: legendStore.position,
        sdm: { enabled: sdmStore.enabled, selected: sdmStore.selectedSpecies, opacity: sdmStore.opacity, showFullExtent: sdmStore.showFullExtent },
        hostPlants: { enabled: hostPlantStore.enabled, selected: hostPlantStore.selectedTaxonSlugs, opacity: hostPlantStore.opacity },
      })
    }
    const initialSignature = stabilitySignature()
    const assertStable = () => {
      if (stabilitySignature() !== initialSignature || store.displayGeoJSON !== displayedGeo || store.filteredGeoJSON !== filteredGeo) {
        throw new Error('The map view or filters changed while exporting Hybrid SVG. Keep the view still and retry.')
      }
    }

    // 1. Snapshot visible records & site summaries
    const hiddenSet = new Set(legendStore.hiddenItems || [])
    const visibleRecords = (displayedGeo?.features || []).filter(
      feature => !hiddenSet.has(feature.properties?.[colorAttr])
    )
    const { sites } = summarizeSites(groupRecordsBySite(visibleRecords, { gridKm: store.siteGridKm }), {
      plan,
      sizeByIndividuals: store.sizeByIndividuals,
    })
    const sitesByKey = new Map(sites.map(site => [site.key, site]))

    // 2. Collect Occurrence Markers & Points Halo (points & cluster unclustered modes)
    const occurrenceMarkers = []
    const pointsHalo = []
    const hasPointsLayer = Boolean(map.getLayer('points-layer'))
    const hasPointsHalo = Boolean(map.getLayer('points-halo'))
    const shapesEnabled = legendStore.shapeSettings.enabled
    const speciesBordersEnabled = legendStore.speciesStyling.borderColor && store.colorBy === 'subspecies'
    const speciesBorderColors = speciesBordersEnabled
      ? generateSpeciesBorderColors(Object.keys(store.speciesSubspeciesMap).sort(), legendStore.speciesBorderColors)
      : legendStore.speciesBorderColors
    const mergedColors = [...(plan?.colored || []).map(group => group.color), OTHER_COLOR]
    const groupCount = mergedColors.length

    if (hasPointsLayer && store.figurePies) {
      // A figure draws the shared markers of the preview, at the same places, sizes and shares.
      const { pies, pt: perPoint, strokePt } = store.figurePies
      for (const pie of pies) {
        const radius = pie.rPt * perPoint
        const strokeWidth = strokePt * perPoint
        for (const k of worldOffsetsForLngSpan(pie.lng, pie.lng, viewLngRange, renderWorldCopies)) {
          const point = map.project([pie.lng + 360 * k, pie.lat])
          if (!pointIntersectsViewport(point, widthCss, heightCss, radius)) continue
          occurrenceMarkers.push({
            kind: pie.slices.length > 1 ? 'pie' : 'point',
            shape: pie.shape,
            x: point.x,
            y: point.y,
            radius: radius - strokeWidth / 2,
            halfSize: figureShapeHalf(pie.shape, radius - strokeWidth / 2),
            strokeWidth,
            fillColor: pie.slices[0].color,
            segments: pie.slices,
            strokeColor: pie.stroke,
            individuals: pie.records,
            sortKey: -pie.records,
          })
        }
      }
    } else if (hasPointsLayer) {
      const rendered = map.queryRenderedFeatures({ layers: ['points-layer'] })
      const seenKeys = new Set()
      for (const feature of rendered) {
        const props = feature.properties || {}
        const isMerged = Boolean(props.cluster)
        const canonicalKey = isMerged ? `m:${props.cluster_id}` : `s:${props.site_key}`
        if (seenKeys.has(canonicalKey)) continue
        seenKeys.add(canonicalKey)

        const coords = isMerged
          ? feature.geometry?.coordinates
          : (sitesByKey.get(props.site_key)?.coordinates || feature.geometry?.coordinates)
        if (!Array.isArray(coords) || coords.length < 2) continue

        const offsets = worldOffsetsForLngSpan(coords[0], coords[0], viewLngRange, renderWorldCopies)
        const bw = iconBorderWidth(style)

        if (isMerged) {
          const individuals = Number(props.individuals ?? props.point_count) || 1
          const sizeFactor = store.sizeByIndividuals === false
            ? 1
            : markerSizeFactor(individuals, MERGED_SIZE_CAP)
          const iconSize = computeSiteIconSize(style, zoom, sizeFactor)
          const counts = Array.from({ length: groupCount }, (_, idx) => Number(props[`g${idx}`]) || 0)
          const segments = resolveMergedPieSegments(counts, mergedColors)
          const radius = (15.5 - bw / 2) * iconSize
          const strokeWidth = bw * iconSize
          const innerStrokeWidth = Math.max(1, bw * 0.6) * iconSize
          const innerRadius = (15.5 - bw - Math.max(1, bw * 0.6) * 1.8) * iconSize
          const haloRadius = hasPointsHalo ? computePointsHaloRadius(style, zoom, sizeFactor) : 0

          for (const k of offsets) {
            const pt = map.project([coords[0] + 360 * k, coords[1]])
            if (!pointIntersectsViewport(pt, widthCss, heightCss, radius + 12)) continue
            occurrenceMarkers.push({
              kind: segments.length > 1 ? 'pie' : 'point',
              shape: 'circle',
              merged: true,
              x: pt.x,
              y: pt.y,
              radius,
              strokeWidth,
              innerRadius,
              innerStrokeWidth,
              fillColor: segments[0]?.color || OTHER_COLOR,
              segments,
              strokeColor: style.borderColor,
              fillOpacity: style.fillOpacity,
              strokeOpacity: style.borderOpacity,
              individuals,
              sortKey: -individuals,
            })
            if (hasPointsHalo && haloRadius > 0) {
              pointsHalo.push({
                x: pt.x,
                y: pt.y,
                radius: haloRadius,
                strokeWidth: 1.5 * (style.markerScale ?? 1),
                strokeColor: 'rgba(17, 24, 39, 0.8)',
              })
            }
          }
        } else {
          const site = sitesByKey.get(props.site_key)
          if (!site) continue
          const { stroke, shape } = resolveSiteMarkerStyle(site, {
            shapesEnabled,
            speciesBordersEnabled,
            speciesBorderColors,
            getGroupShape: sp => legendStore.getGroupShape(sp),
            defaultBorderColor: style.borderColor,
          })
          const segments = resolveUnmergedPieSegments(site.segments)
          const sizeFactor = site.sizeFactor || 1
          const iconSize = computeSiteIconSize(style, zoom, sizeFactor)
          const isShaped = shape !== 'circle' && segments.length === 1
          const radius = (15.5 - bw / 2) * iconSize
          const halfSize = (15 - bw) * iconSize
          const strokeWidth = bw * iconSize
          const haloRadius = hasPointsHalo ? computePointsHaloRadius(style, zoom, sizeFactor) : 0

          for (const k of offsets) {
            const pt = map.project([coords[0] + 360 * k, coords[1]])
            if (!pointIntersectsViewport(pt, widthCss, heightCss, Math.max(radius, halfSize) + 12)) continue
            occurrenceMarkers.push({
              kind: segments.length > 1 ? 'pie' : 'point',
              shape: isShaped ? shape : 'circle',
              merged: false,
              x: pt.x,
              y: pt.y,
              radius,
              halfSize,
              strokeWidth,
              fillColor: segments[0]?.color || OTHER_COLOR,
              segments,
              strokeColor: stroke,
              fillOpacity: style.fillOpacity,
              strokeOpacity: style.borderOpacity,
              individuals: site.individuals,
              sortKey: -site.individuals,
            })
            if (hasPointsHalo && haloRadius > 0) {
              pointsHalo.push({
                x: pt.x,
                y: pt.y,
                radius: haloRadius,
                strokeWidth: 1.5 * (style.markerScale ?? 1),
                strokeColor: 'rgba(17, 24, 39, 0.8)',
              })
            }
          }
        }
      }
    }

    // 3. Collect Clusters, Expanded Cluster Points & Composition Rings
    const clusterPoints = []
    if (map.getLayer('cluster-points-layer') && map.getLayoutProperty('cluster-points-layer', 'visibility') !== 'none') {
      const clusterPointsGeo = collectGeojsonSourceData(map, 'cluster-points-source')
      if (clusterPointsGeo?.features?.length) {
        const radius = interpolateZoom([[3, 3], [6, 4], [10, 6], [14, 8]], zoom)
        const rawFill = map.getPaintProperty('cluster-points-layer', 'circle-color')
        const rawFillOpacity = map.getPaintProperty('cluster-points-layer', 'circle-opacity')
        const rawStrokeWidth = map.getPaintProperty('cluster-points-layer', 'circle-stroke-width')
        const rawStrokeColor = map.getPaintProperty('cluster-points-layer', 'circle-stroke-color')
        const rawStrokeOpacity = map.getPaintProperty('cluster-points-layer', 'circle-stroke-opacity')
        const fillColor = typeof rawFill === 'string' ? rawFill : '#0072b2'
        const fillOpacity = typeof rawFillOpacity === 'number' ? rawFillOpacity : 0.8
        const strokeWidth = typeof rawStrokeWidth === 'number' ? rawStrokeWidth : 1.5
        const strokeColor = typeof rawStrokeColor === 'string' ? rawStrokeColor : '#ffffff'
        const strokeOpacity = typeof rawStrokeOpacity === 'number' ? rawStrokeOpacity : 0.9
        for (const feature of clusterPointsGeo.features) {
          const coords = feature.geometry?.coordinates
          if (!Array.isArray(coords) || coords.length < 2) continue
          const offsets = worldOffsetsForLngSpan(coords[0], coords[0], viewLngRange, renderWorldCopies)
          for (const k of offsets) {
            const pt = map.project([coords[0] + 360 * k, coords[1]])
            if (!pointIntersectsViewport(pt, widthCss, heightCss, radius + strokeWidth + 4)) continue
            clusterPoints.push({
              x: pt.x,
              y: pt.y,
              radius,
              fillColor,
              fillOpacity,
              strokeWidth,
              strokeColor,
              strokeOpacity,
            })
          }
        }
      }
    }

    const clusters = []
    const clusterCompositionRings = []
    if (map.getLayer('clusters')) {
      const pointSource = map.getSource('points-source')
      const renderedClusters = map.queryRenderedFeatures({ layers: ['clusters'] })
      const uniqueClusters = [...new Map(
        renderedClusters
          .filter(feature => Number.isInteger(feature.properties?.cluster_id) && feature.properties?.point_count > 0)
          .map(feature => [feature.properties.cluster_id, feature])
      ).values()]
      const wantRings = store.clusterSettings.compositionRings !== false && Boolean(map.getLayer('cluster-composition-rings'))

      for (const feature of uniqueClusters) {
        const coords = feature.geometry?.coordinates
        if (!Array.isArray(coords) || coords.length < 2) continue
        const individuals = Number(feature.properties.individuals ?? feature.properties.point_count) || 0
        const radius = clusterCircleRadius(individuals)
        let ringSegments = null
        if (wantRings && pointSource) {
          try {
            const leaves = await readClusterLeaves(pointSource, feature.properties.cluster_id, feature.properties.point_count)
            if (leaves.length === feature.properties.point_count) {
              ringSegments = combineSiteSegments(leaves.map(leaf => sitesByKey.get(leaf.properties?.site_key))).segments
            }
          } catch {
            ringSegments = null
          }
        }
        const offsets = worldOffsetsForLngSpan(coords[0], coords[0], viewLngRange, renderWorldCopies)
        for (const k of offsets) {
          const pt = map.project([coords[0] + 360 * k, coords[1]])
          if (!pointIntersectsViewport(pt, widthCss, heightCss, radius + 12)) continue
          clusters.push({
            clusterId: feature.properties.cluster_id,
            x: pt.x,
            y: pt.y,
            radius,
            individuals,
            countText: String(individuals),
            fillColor: '#34404b',
            fillOpacity: 0.9,
            darkStrokeWidth: isDark ? 1.5 : 0,
            darkStrokeColor: 'rgba(255, 255, 255, 0.75)',
            outlineColor: '#ffffff',
            outlineOpacity: 0.9,
            outlineWidth: 2,
            textColor: '#ffffff',
            fontSize: 13,
          })
          if (ringSegments?.length) {
            clusterCompositionRings.push({
              clusterId: feature.properties.cluster_id,
              x: pt.x,
              y: pt.y,
              radius,
              strokeWidth: 5,
              segments: ringSegments,
            })
          }
        }
      }
    }

    // 4. Collect Range Polygons / Hexbins, Heatmap Hex Grid & ALL Visible Range Points
    let ranges = null
    const rangePoints = []
    const isHeatmapHex = mode === 'heatmap' && store.heatmapSettings?.style === 'hex'
    if (isHeatmapHex) {
      const heatSettings = store.heatmapSettings
      let hexGeo = collectGeojsonSourceData(map, 'heatmap-hex-source')
      if (!hexGeo && visibleRecords.length) {
        hexGeo = buildHexGrid(
          { type: 'FeatureCollection', features: visibleRecords },
          { hexSizeKm: heatSettings.hexSize, metric: heatSettings.metric }
        )
      }
      if (hexGeo?.features?.length) {
        const hexRamp = resolveHexRamp(heatSettings.palette, isDark)
        const strokeColor = isDark ? '#ffffff' : '#0f172a'
        const strokeOpacity = isDark ? 0.22 : 0.18
        const projectedHexFeatures = []
        for (const feature of hexGeo.features) {
          const geom = feature.geometry
          if (!geom || geom.type !== 'Polygon') continue
          const fillColor = interpolateRampColor(feature.properties?.density, hexRamp)
          const { minLng, maxLng } = ringLngRange(geom.coordinates)
          const offsets = worldOffsetsForLngSpan(minLng, maxLng, viewLngRange, renderWorldCopies)
          for (const k of offsets) {
            const projectedRings = geom.coordinates.map(ring => projectRingWithOffset(map, ring, 360 * k))
            if (!bboxIntersectsViewport(projectedRings.flat(), widthCss, heightCss, 12)) continue
            projectedHexFeatures.push({
              geometryType: 'Polygon',
              coordinates: projectedRings,
              fillColor,
              fillOpacity: heatSettings.opacity,
              strokeColor,
              strokeWidth: 0.6,
              strokeOpacity,
            })
          }
        }
        if (projectedHexFeatures.length) {
          ranges = { features: projectedHexFeatures }
        }
      }
    } else if (mode === 'ranges') {
      const rangeSettings = store.rangeSettings
      const isHex = rangeSettings.method === 'hexbin'
      let rangeGeo = collectGeojsonSourceData(map, 'range-source')
      if (!rangeGeo && displayedGeo?.features?.length) {
        if (isHex) {
          rangeGeo = generateHexBins(displayedGeo, rangeSettings)
        } else {
          const GROUP_ATTR = { species: 'scientific_name', subspecies: 'subspecies', genus: 'genus', mimicry: 'mimicry_ring' }
          const rangeAttr = GROUP_ATTR[rangeSettings.groupBy] || 'scientific_name'
          const uniqueGroups = [...new Set(
            displayedGeo.features.map(f => f.properties[rangeAttr]).filter(v => v && v !== 'Unknown' && v !== 'NA')
          )].sort()
          const rangeColorMap = Object.fromEntries(uniqueGroups.map((name, i) => [name, DYNAMIC_COLORS[i % DYNAMIC_COLORS.length]]))
          rangeGeo = generateRangePolygons(displayedGeo, rangeSettings, rangeColorMap)
        }
      }

      if (rangeGeo?.features?.length) {
        const strokeWidth = isHex ? 0.5 : interpolateZoom([[3, 0.3], [8, 0.8], [14, 1.5]], zoom)
        const strokeOpacity = isHex ? 0.15 : Math.min(0.6, rangeSettings.opacity * 0.7)
        const projectedRangeFeatures = []
        for (const feature of rangeGeo.features) {
          const geom = feature.geometry
          if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) continue
          const fillColor = isHex
            ? interpolateHexColor(feature.properties?.density)
            : (feature.properties?.color || '#6b7280')
          const strokeColor = isHex ? '#000000' : fillColor
          const allRings = geom.type === 'Polygon' ? geom.coordinates : geom.coordinates.flat()
          const { minLng, maxLng } = ringLngRange(allRings)
          const offsets = worldOffsetsForLngSpan(minLng, maxLng, viewLngRange, renderWorldCopies)
          for (const k of offsets) {
            const offsetDeg = 360 * k
            if (geom.type === 'Polygon') {
              const projectedRings = geom.coordinates.map(ring => projectRingWithOffset(map, ring, offsetDeg))
              if (!bboxIntersectsViewport(projectedRings.flat(), widthCss, heightCss, 12)) continue
              projectedRangeFeatures.push({
                geometryType: 'Polygon',
                coordinates: projectedRings,
                fillColor,
                fillOpacity: rangeSettings.opacity,
                strokeColor,
                strokeWidth,
                strokeOpacity,
              })
            } else {
              const projectedPolys = geom.coordinates.map(poly => poly.map(ring => projectRingWithOffset(map, ring, offsetDeg)))
              if (!bboxIntersectsViewport(projectedPolys.flat(2), widthCss, heightCss, 12)) continue
              projectedRangeFeatures.push({
                geometryType: 'MultiPolygon',
                coordinates: projectedPolys,
                fillColor,
                fillOpacity: rangeSettings.opacity,
                strokeColor,
                strokeWidth,
                strokeOpacity,
              })
            }
          }
        }
        if (projectedRangeFeatures.length) {
          ranges = { features: projectedRangeFeatures }
        }
      }

      if (rangeSettings.showPoints && map.getLayer('range-points')) {
        const radius = isHex
          ? interpolateZoom([[3, 1], [6, 2], [10, 3], [14, 5]], zoom)
          : interpolateZoom([[3, 1.5], [6, 2.5], [10, 4], [14, 6]], zoom)
        const fillOpacity = isHex ? 0.4 : 0.5
        const strokeWidth = isHex ? 0 : 0.5
        const strokeOpacity = isHex ? 0 : 0.3
        const collapsedSpeciesSet = new Set(store.colorBy === 'subspecies' ? (legendStore.collapsedSpecies || []) : [])
        // Preserve ALL visible records in exact paint order (cull offscreen only; never deduplicate!)
        for (const feature of visibleRecords) {
          const coords = feature.geometry?.coordinates
          if (!Array.isArray(coords) || coords.length < 2) continue
          const fillColor = resolveRangePointColor(feature, {
            colorMap,
            colorAttribute: colorAttr,
            speciesColorMap: store.speciesColorMap || {},
            collapsedSpeciesSet,
          })
          const offsets = worldOffsetsForLngSpan(coords[0], coords[0], viewLngRange, renderWorldCopies)
          for (const k of offsets) {
            const pt = map.project([coords[0] + 360 * k, coords[1]])
            if (!pointIntersectsViewport(pt, widthCss, heightCss, radius + strokeWidth + 4)) continue
            rangePoints.push({
              x: pt.x,
              y: pt.y,
              radius,
              fillColor,
              fillOpacity,
              strokeColor: '#ffffff',
              strokeWidth,
              strokeOpacity,
            })
          }
        }
      }
    }

    // 5. Collect Country Boundaries
    const countryBoundaries = collectCountryBoundaries(map, widthCss, heightCss)

    // 6. Collect Host Plants
    const hostPlants = []
    const hostLayerId = layerOrder.find(id => id.startsWith('host-plant-layer'))
    if (hostLayerId && map.getLayer(hostLayerId)) {
      const hostGeo = collectGeojsonSourceData(map, 'host-plant-source')
      const taxa = hostPlantStore.activeTaxa.filter(taxon => taxon.occurrence_count > 0)
      const palette = Object.fromEntries(taxa.map((taxon, index) => [taxon.slug, HOST_PLANT_COLORS[index % HOST_PLANT_COLORS.length]]))
      const iconSize = interpolateZoom([[2, 0.18], [8, 0.34], [12, 0.5]], zoom)
      const halfSize = 13 * iconSize
      const strokeWidth = 2 * iconSize
      const opacity = hostPlantStore.opacity ?? 1
      const features = hostGeo?.features || hostPlantStore.getOccurrenceCollectionForTaxa(taxa.map(t => t.slug)).features || []
      for (const feature of features) {
        const coords = feature.geometry?.coordinates
        if (!Array.isArray(coords) || coords.length < 2) continue
        const color = palette[feature.properties?.host_taxon_slug] || HOST_PLANT_COLORS[0]
        const offsets = worldOffsetsForLngSpan(coords[0], coords[0], viewLngRange, renderWorldCopies)
        for (const k of offsets) {
          const pt = map.project([coords[0] + 360 * k, coords[1]])
          if (!pointIntersectsViewport(pt, widthCss, heightCss, halfSize + strokeWidth + 4)) continue
          hostPlants.push({
            x: pt.x,
            y: pt.y,
            halfSize,
            color,
            strokeColor: '#ffffff',
            strokeWidth,
            opacity,
          })
        }
      }
    }

    // 7. Collect Placed Locality Labels & Leader Arrows
    const localityLabels = []
    if ((map.getLayer('collection-locality-labels') || map.getLayer('collection-locality-callouts')) &&
        siteLabelsShown(settings, planning.localitySettings) &&
        typeof getLocalityLabels === 'function') {
      const placed = getLocalityLabels() || []
      for (const item of placed) {
        if (!Number.isFinite(item.anchorLng) || !Number.isFinite(item.anchorLat)) continue
        const palette = LOCALITY_PALETTES[item.arrowTheme] || LOCALITY_PALETTES[isDark ? 'dark' : 'light']
        const inkHex = `#${palette.ink.map(c => c.toString(16).padStart(2, '0')).join('')}`
        const outlineHex = `#${palette.outline.map(c => c.toString(16).padStart(2, '0')).join('')}`
        const offsets = worldOffsetsForLngSpan(item.anchorLng, item.anchorLng, viewLngRange, renderWorldCopies)
        for (const k of offsets) {
          const pt = map.project([item.anchorLng + 360 * k, item.anchorLat])
          if (!pointIntersectsViewport(pt, widthCss, heightCss, 200)) continue
          localityLabels.push({
            label: item.label,
            anchorX: pt.x,
            anchorY: pt.y,
            textOffset: item.textOffset || [0, 0],
            arrowLength: item.arrowLength || 0,
            arrowRadius: item.arrowRadius || 0,
            arrowRotation: item.arrowRotation || 0,
            selected: Boolean(item.selected),
            fontSize: item.fontSize || 12,
            textColor: palette.text,
            haloColor: palette.halo,
            arrowInkColor: inkHex,
            arrowOutlineColor: outlineHex,
          })
        }
      }
    }

    // 8. Collect SDM Image Layers (using exact MapLibre 8192-unit tile-rounded corners + wrapped worlds)
    const sdmLayers = []
    const sdmLayerIds = layerOrder.filter(id => id.startsWith('sdm-layer'))
    for (let i = 0; i < sdmLayerIds.length; i++) {
      const layerId = sdmLayerIds[i]
      const layerDef = layerById.get(layerId)
      const sourceDef = layerDef ? liveStyle.sources?.[layerDef.source] : null
      if (sourceDef?.type !== 'image' || !sourceDef.url?.startsWith('data:image/png;base64,') || sourceDef.coordinates?.length !== 4) {
        continue
      }
      const roundedCorners = roundSdmGeoCornersToTileGrid(sourceDef.coordinates)
      const lngs = roundedCorners.map(c => c[0])
      const offsets = worldOffsetsForLngSpan(Math.min(...lngs), Math.max(...lngs), viewLngRange, renderWorldCopies)
      const placements = []
      for (const k of offsets) {
        const projected = roundedCorners.map(([lng, lat]) => {
          const pt = map.project([lng + 360 * k, lat])
          return [pt.x, pt.y]
        })
        if (!bboxIntersectsViewport(projected, widthCss, heightCss, 4)) continue
        placements.push(projected)
      }
      if (placements.length) {
        const rawOpacity = map.getPaintProperty(layerId, 'raster-opacity')
        const slotMatch = layerId.match(/^sdm-layer-(\d+)$/)
        const slotIndex = slotMatch ? Number(slotMatch[1]) : i
        const activeSdmSpecies = typeof sdmStore.hasSDMForSpecies === 'function'
          ? (sdmStore.selectedSpecies || []).filter(sp => sdmStore.hasSDMForSpecies(sp))
          : (sdmStore.selectedSpecies || [])
        sdmLayers.push({
          id: layerId,
          speciesName: activeSdmSpecies[slotIndex] || sdmStore.selectedSpecies?.[slotIndex] || null,
          opacity: typeof rawOpacity === 'number' ? rawOpacity : (sdmStore.opacity ?? 1),
          dataUrl: sourceDef.url,
          placements,
        })
      }
    }

    // 9. Expand attribution if requested and snapshot DOM chrome BEFORE mutating map paint
    if (settings?.includeAttribution && attributionEl && !attributionWasOpen) {
      attributionEl.setAttribute('open', '')
      await waitAnimationFrame()
    }
    const chrome = snapshotChrome(container, canvasRect, settings, {
      mode,
      isDark,
      hexMaxCount,
      bearing,
      heatmapSettings: store.heatmapSettings,
    })

    if (settings.enabled) {
      chrome.figure = figureChrome(map, settings, isDark, { ...store.figureContext, pies: store.figurePies?.pies })
    }

    // 10. Pause derived-overlay refreshes & hide all non-basemap overlays via 0-opacity (0 ms transition)
    map.__wingsExportPaused = (map.__wingsExportPaused || 0) + 1
    pauseIncremented = true
    map.on('error', onTileError)

    const overlayLayers = liveStyle.layers.filter(layer => isOverlayLayerId(layer.id))
    const basemapLayers = liveStyle.layers.filter(layer => !isOverlayLayerId(layer.id))

    for (const layer of overlayLayers) {
      if (!map.getLayer(layer.id)) continue
      const opacityProps = LAYER_OPACITY_PROPS[layer.type]
      if (opacityProps) {
        for (const prop of opacityProps) {
          saveAndSetPaint(layer.id, prop, 0)
        }
      } else {
        saveAndSetVisibility(layer.id, 'none')
      }
    }

    const frame = figureFrame(container, settings)
    const { pixelRatio, clampedByCanvasCap } = computePixelRatio(map, settings, frame.paperWidth, frame.paperHeight)
    map.setPixelRatio(pixelRatio)
    await waitForRenderedFrame(map)

    let basemapDataUrl
    try {
      basemapDataUrl = canvas.toDataURL('image/png')
    } catch (error) {
      if (error?.name === 'SecurityError') {
        throw new Error('The active basemap tiles blocked canvas export (CORS SecurityError). Switch to a CORS-enabled basemap and retry.')
      }
      throw error
    }

    const basemapWidth = canvas.width
    const basemapHeight = canvas.height
    const pngMeta = readPngDimensions(basemapDataUrl)
    if (!pngMeta || pngMeta.width <= 0 || pngMeta.height <= 0 || pngMeta.width !== basemapWidth || pngMeta.height !== basemapHeight) {
      throw new Error('Captured basemap PNG is invalid or empty. Wait for tiles to finish loading and retry.')
    }

    // 11. Optional transparent heatmap capture pass (Smooth KDE only; Hex Grid exports as native vector polygons)
    let heatmap = null
    if (mode === 'heatmap' && !isHeatmapHex && map.getLayer('heatmap-layer')) {
      for (const layer of basemapLayers) {
        if (!map.getLayer(layer.id)) continue
        if (VISIBILITY_HIDE_TYPES.has(layer.type)) {
          saveAndSetVisibility(layer.id, 'none')
        } else {
          const opacityProps = LAYER_OPACITY_PROPS[layer.type]
          if (opacityProps) {
            for (const prop of opacityProps) {
              saveAndSetPaint(layer.id, prop, 0)
            }
          } else {
            saveAndSetVisibility(layer.id, 'none')
          }
        }
      }
      const savedHeatOpacity = savedPaint.find(entry => entry.layerId === 'heatmap-layer' && entry.prop === 'heatmap-opacity')?.value
      const heatOpacity = savedHeatOpacity !== undefined ? savedHeatOpacity : (store.heatmapSettings?.opacity ?? 0.8)
      map.setPaintProperty('heatmap-layer', 'heatmap-opacity-transition', { duration: 0, delay: 0 })
      map.setPaintProperty('heatmap-layer', 'heatmap-opacity', heatOpacity)
      await waitForRenderedFrame(map)

      const heatmapDataUrl = canvas.toDataURL('image/png')
      const heatPng = readPngDimensions(heatmapDataUrl)
      if (!heatPng || heatPng.width !== canvas.width || heatPng.height !== canvas.height) {
        throw new Error('Captured heatmap PNG is invalid or empty.')
      }
      const transparency = await verifyTransparentDataUrl(heatmapDataUrl)
      if (!transparency.hasTransparentPixels && transparency.minAlpha === 255 && basemapLayers.length > 0) {
        throw new Error('Could not isolate a transparent heatmap overlay from the basemap (basemap pixels leaked into the heatmap capture).')
      }
      heatmap = {
        dataUrl: heatmapDataUrl,
        opacity: 1, // heatmap-opacity is already baked into the captured WebGL alpha channel
      }
    }

    assertStable()

    if (tileErrors.length > 0) {
      warnings.push(`${tileErrors.length} basemap tile error(s) occurred during high-DPI capture.`)
    }
    if (clampedByCanvasCap) {
      warnings.push(`Basemap raster was capped to ${basemapWidth}×${basemapHeight} px by WebGL canvas limits.`)
    }

    const effectiveScale = basemapWidth / widthCss
    const scene = {
      width: widthCss,
      height: heightCss,
      paper: isFigure(settings) ? { ...frame, color: figureColors(isDark).paper } : null,
      output: settings.enabled ? imageExportDimensions(settings) : null,
      printSize: settings.enabled ? figureMillimetres(settings) : null,
      bearing,
      basemapDataUrl,
      layerOrder,
      sdmLayers,
      heatmap,
      ranges,
      rangePoints,
      clusterPoints,
      clusters,
      clusterCompositionRings,
      countryBoundaries,
      localityLabels,
      pointsHalo,
      occurrenceMarkers,
      hostPlants,
      chrome,
    }

    const svg = buildHybridSvg(scene)
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const stats = {
      width: widthCss,
      height: heightCss,
      basemapWidth,
      basemapHeight,
      requestedPixelRatio: pixelRatio,
      effectiveScale,
      clampedByCanvasCap,
      occurrenceMarkerCount: occurrenceMarkers.length,
      clusterCount: clusters.length,
      rangePointCount: rangePoints.length,
      localityLabelCount: localityLabels.length,
      sdmLayerCount: sdmLayers.length,
      hasHeatmapOverlay: Boolean(heatmap),
      warnings,
    }

    return { blob, svg, width: scene.output?.width ?? widthCss, height: scene.output?.height ?? heightCss, stats }
  } finally {
    // 1. Restore mutated layer paint/layout properties ONLY if the same style is still mounted
    if (isSameStyle()) {
      for (let i = savedPaint.length - 1; i >= 0; i--) {
        const entry = savedPaint[i]
        try {
          if (map.getLayer(entry.layerId)) {
            map.setPaintProperty(entry.layerId, entry.transitionProp, { duration: 0, delay: 0 })
            map.setPaintProperty(entry.layerId, entry.prop, entry.value)
            map.setPaintProperty(entry.layerId, entry.transitionProp, entry.transitionValue)
          }
        } catch { /* ignore if layer disappeared */ }
      }
      for (let i = savedLayout.length - 1; i >= 0; i--) {
        const entry = savedLayout[i]
        try {
          if (map.getLayer(entry.layerId)) {
            map.setLayoutProperty(entry.layerId, 'visibility', entry.value ?? 'visible')
          }
        } catch { /* ignore if layer disappeared */ }
      }
    }

    // 2. Always restore global capture state even if the style was replaced
    try {
      if (attributionEl && !attributionWasOpen) attributionEl.removeAttribute('open')
    } catch { /* ignore */ }
    try {
      map.off('error', onTileError)
      map.off('style.load', onStyleLoad)
    } catch { /* ignore */ }
    try {
      map.setPixelRatio(originalPixelRatio)
    } catch { /* ignore */ }
    if (pauseIncremented) {
      map.__wingsExportPaused = Math.max(0, (map.__wingsExportPaused || 1) - 1)
    }

    // 3. Trigger repaint & settle without ever masking an earlier error
    try {
      await waitForRenderedFrame(map, 5000)
    } catch { /* never mask earlier error */ }
  }
}

/** Trigger a browser download of an exported Hybrid SVG Blob. */
export function downloadSvgBlob(blob, width, height) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = `wings_atlas_hybrid_${Math.round(width)}x${Math.round(height)}.svg`
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
