import { figureChrome, isFigure } from '../figureChrome'
import { isSpeciesLevelRecord } from '../taxonRank'
import { DYNAMIC_COLORS } from '../constants'
import { generateHexBins, generateRangePolygons } from '../rangePolygons'
import { buildHexGrid, interpolateHexColor } from '../hexGrid'
import { resolveHeatmapRamp, resolveHexRamp } from '../heatmap'
import { HEX_RAMP } from '../../composables/useDataLayer'
import { foldMinorSegments } from '../sites'
import { materializeRow } from '../wbinDecode'

const GROUP_ATTRIBUTES = {
  species: 'scientific_name', subspecies: 'subspecies',
  genus: 'genus', mimicry: 'mimicry_ring'
}

/** MapLibre's project() includes its current center, zoom, bearing and pitch. */
export function screenGeometry(geometry, project) {
  if (geometry.type === 'Point') {
    const { x, y } = project(geometry.coordinates)
    return { type: 'Point', coordinates: [x, y] }
  }
  const projectRing = ring => ring.map(coordinates => {
    const { x, y } = project(coordinates)
    return [x, y]
  })
  if (geometry.type === 'Polygon') {
    return { type: 'Polygon', coordinates: geometry.coordinates.map(projectRing) }
  }
  if (geometry.type === 'MultiPolygon') {
    return { type: 'MultiPolygon', coordinates: geometry.coordinates.map(polygon => polygon.map(projectRing)) }
  }
  throw new Error(`Unsupported export geometry: ${geometry.type}`)
}

/** Record-level points (range mode) in their legend colour, grey when uncoloured. */
export function resolvePointFeatures(features, { attribute, palette, hiddenItems, project }) {
  const hidden = new Set(hiddenItems)
  return features.filter(feature => !hidden.has(feature.properties[attribute])).map(feature => {
    const category = feature.properties[attribute]
    const { x, y } = project(feature.geometry.coordinates)
    return {
      ...feature,
      properties: {
        ...materializeRow(feature.properties),
        display_color: palette[category] || '#6b7280',
        display_sort_key: 1,
        screen_x: x,
        screen_y: y
      }
    }
  })
}

/**
 * One marker per site, as drawn in the browser: a single colour or pie
 * segments, and a size factor from individuals. Merged markers (several
 * nearby sites) carry display_site_count > 1.
 * Large sites come first so small ones are painted on top.
 */
export function resolveSiteFeatures(sites, { project, shapeFor = () => 'circle', strokeFor = () => null }) {
  return sites.map(site => {
    const { x, y } = project(site.coordinates)
    // Minor slices join "Other", as on the browser markers.
    const segments = foldMinorSegments(site.segments)
    const species = [...new Set(site.records.filter(isSpeciesLevelRecord).map(record => record.properties.scientific_name))].sort()
    return {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: site.coordinates },
      properties: {
        collection_location: site.locality,
        country: site.country,
        individuals: site.individuals,
        record_count: site.recordCount,
        species_count: site.speciesCount,
        species: species.join('; '),
        display_color: segments.length === 1 ? segments[0].color : site.fill,
        display_segments: segments.length > 1
          ? segments.map(({ label, color, fraction }) => ({ label, color, fraction }))
          : null,
        display_label: segments.length === 1 ? segments[0].label : null,
        display_size_factor: site.sizeFactor,
        display_site_count: site.siteCount || 1,
        display_shape: segments.length > 1 || site.siteCount > 1 ? 'circle' : shapeFor(site),
        display_stroke_color: strokeFor(site),
        display_sort_key: -site.individuals,
        screen_x: x,
        screen_y: y
      }
    }
  }).sort((a, b) => a.properties.display_sort_key - b.properties.display_sort_key)
}

/** The markers of a figure, as its preview and SVG draw them: `display_radius` is the outer radius in pixels. */
export function resolveFigureFeatures({ pies, pt }, siteFor) {
  return pies.map(pie => {
    const sites = pie.siteKeys.map(siteFor)
    const records = sites.flatMap(site => site.records)
    const busiest = [...sites].sort((a, b) => b.individuals - a.individuals)[0]
    const species = [...new Set(records.filter(isSpeciesLevelRecord).map(record => record.properties.scientific_name))].sort()
    return {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [pie.lng, pie.lat] },
      properties: {
        collection_location: busiest.locality,
        country: busiest.country,
        individuals: sites.reduce((sum, site) => sum + site.individuals, 0),
        record_count: pie.records,
        species_count: species.length,
        species: species.join('; '),
        display_color: pie.slices[0].color,
        display_segments: pie.slices.length > 1
          ? pie.slices.map(({ label, color, count, fraction }) => ({ label, color, count, fraction })) : null,
        display_label: pie.slices.length === 1 ? pie.slices[0].label : null,
        display_radius: pie.rPt * pt,
        display_site_count: sites.length,
        display_shape: pie.shape,
        display_stroke_color: pie.stroke,
        display_sort_key: -pie.records,
        screen_x: pie.x * pt,
        screen_y: pie.y * pt,
      },
    }
  }).sort((a, b) => a.properties.display_sort_key - b.properties.display_sort_key)
}

export function resolveHeatmapHexFeatures(geojson, heatmapSettings = {}, { isDark = false, project }) {
  const source = buildHexGrid(geojson, {
    hexSizeKm: heatmapSettings.hexSize || 50,
    metric: heatmapSettings.metric || 'individuals',
  })
  const ramp = resolveHexRamp(heatmapSettings.palette, isDark)
  return {
    type: 'FeatureCollection',
    features: source.features.map(feature => ({
      ...feature,
      properties: {
        ...feature.properties,
        color: interpolateHexColor(feature.properties?.density, ramp),
      },
      screen_geometry: screenGeometry(feature.geometry, project),
    })),
  }
}

export function resolveRangeFeatures(geojson, settings, _palette, project) {
  let source
  if (settings.method === 'hexbin') {
    source = generateHexBins(geojson, settings)
  } else if (settings.method === 'hulls') {
    const attribute = GROUP_ATTRIBUTES[settings.groupBy] || 'scientific_name'
    const names = [...new Set(geojson.features.map(f => f.properties[attribute])
      .filter(value => value && value !== 'Unknown' && value !== 'NA'))].sort()
    const colors = Object.fromEntries(names.map((name, index) => [name, DYNAMIC_COLORS[index % DYNAMIC_COLORS.length]]))
    source = generateRangePolygons(geojson, settings, colors)
    // The hull geometry cache is independent of palette; resolve its color here.
    source = { ...source, features: source.features.map(feature => ({
      ...feature,
      properties: { ...feature.properties, color: colors[feature.properties.group_name] || '#6b7280' }
    })) }
  } else {
    throw new Error(`Unsupported range method: ${settings.method}`)
  }
  return {
    type: 'FeatureCollection',
    features: source.features.map(feature => ({
      ...feature,
      properties: { ...feature.properties },
      screen_geometry: screenGeometry(feature.geometry, project)
    }))
  }
}

const visible = element => {
  const style = window.getComputedStyle(element)
  return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0
}

export function snapshotLegend(container) {
  const element = document.querySelector('.legend-container')
  if (!element || !visible(element)) return { visible: false, rows: [] }
  const mapRect = container.getBoundingClientRect()
  const rect = element.getBoundingClientRect()
  const renderedScale = element.offsetWidth ? rect.width / element.offsetWidth : 1
  const relative = el => {
    const r = el.getBoundingClientRect()
    return { x: r.x - mapRect.x, y: r.y - mapRect.y, width: r.width, height: r.height }
  }
  const textLines = el => {
    const node = [...el.childNodes].find(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim())
    if (!node) return [{ text: el.textContent.trim(), box: relative(el) }]
    const lines = new Map()
    const words = [...node.textContent.matchAll(/\S+/g)]
    for (const word of words) {
      const range = document.createRange()
      range.setStart(node, word.index)
      range.setEnd(node, word.index + word[0].length)
      const r = range.getBoundingClientRect()
      const yKey = Math.round(r.y)
      if (!lines.has(yKey)) lines.set(yKey, { text: '', box: { x: r.x - mapRect.x, y: r.y - mapRect.y, width: 0, height: r.height } })
      const line = lines.get(yKey)
      line.text += (line.text ? ' ' : '') + word[0]
      line.box.width = Math.max(line.box.width, r.right - mapRect.x - line.box.x)
    }
    return lines.size ? [...lines.values()] : [{ text: el.textContent.trim(), box: relative(el) }]
  }
  const rows = []
  const selectors = '.legend-title, .legend-group-header, .legend-item, .legend-more, .legend-size'
  element.querySelectorAll(selectors).forEach(el => {
    if (!visible(el)) return
    let type = 'item'
    let textEl = el.querySelector('.legend-label') || el
    if (el.classList.contains('legend-title')) {
      type = 'title'
      // The live title may be the species/subspecies switch; draw its active level.
      textEl = el.querySelector('.legend-title-text, .level-option.active') || el.querySelector('span') || el
    } else if (el.classList.contains('legend-group-header')) {
      type = 'header'
      textEl = el.querySelector('.species-name') || el
    } else if (el.classList.contains('legend-more')) {
      type = 'more'
    }
    const rawLabel = textEl.textContent.trim()
    const style = window.getComputedStyle(textEl)
    const transform = value => style.textTransform === 'uppercase' ? value.toUpperCase() : value
    const shape = el.querySelector('.legend-shape')
    const shapeMark = shape?.querySelector('circle, rect, polygon')
    const moreDot = !shape ? el.querySelector('.more-dot') : null
    const sizeMark = el.querySelector('.legend-size-mark')
    const count = el.querySelector('.legend-count, .more-count, .subspecies-count')
    const countVisible = Boolean(count && visible(count))
    const countStyle = countVisible ? window.getComputedStyle(count) : null
    const rowStyle = window.getComputedStyle(el)
    const dotVisible = Boolean(moreDot && visible(moreDot))
    const dotStyle = dotVisible ? window.getComputedStyle(moreDot) : null
    rows.push({
      type, label: transform(rawLabel), count: countVisible ? count.textContent.trim() : null,
      box: relative(el), textBox: relative(textEl),
      lines: textLines(textEl).map(line => ({ ...line, text: transform(line.text) })),
      color: style.color, fontSize: parseFloat(style.fontSize) * renderedScale,
      fontWeight: style.fontWeight, fontStyle: style.fontStyle,
      dividerColor: type === 'title' ? rowStyle.borderBottomColor : (type === 'more' ? rowStyle.borderTopColor : null),
      dividerWidth: type === 'title'
        ? parseFloat(rowStyle.borderBottomWidth) * renderedScale
        : (type === 'more' ? parseFloat(rowStyle.borderTopWidth) * renderedScale : 0),
      countBox: countVisible ? relative(count) : null,
      countColor: countStyle?.color || null,
      countFontSize: countStyle ? parseFloat(countStyle.fontSize) * renderedScale : null,
      shapeBox: shape || sizeMark ? relative(shape || sizeMark) : (dotVisible ? relative(moreDot) : null),
      shapeType: shape
        ? (shapeMark?.tagName?.toLowerCase() === 'rect' ? 'square'
          : shapeMark?.tagName?.toLowerCase() === 'polygon'
            ? shapeMark.getAttribute('points')?.startsWith('16,4 29') ? 'triangle' : 'rhombus'
            : 'circle')
        : sizeMark ? 'ring' : (dotVisible ? 'dot' : 'circle'),
      shapeColor: shape ? (shapeMark?.getAttribute('fill') || null) : (dotStyle?.backgroundColor || null),
      shapeStroke: shape ? (shapeMark?.getAttribute('stroke') || null) : (sizeMark?.querySelector('circle').getAttribute('stroke') || null)
    })
  })
  const style = window.getComputedStyle(element)
  return {
    visible: true,
    box: { x: rect.x - mapRect.x, y: rect.y - mapRect.y, width: rect.width, height: rect.height },
    background: style.backgroundColor,
    border: style.borderColor,
    rows
  }
}

export function snapshotDensityLegend(container, {
  mode = 'points',
  isDark = false,
  hexMaxCount = 0,
  heatmapSettings = null,
  includeLegend = true,
} = {}) {
  if (!includeLegend || !container) return { visible: false }
  const densityEl = container.querySelector('.density-legend')
  if (!densityEl || !visible(densityEl)) return { visible: false }

  const mapRect = container.getBoundingClientRect()
  const relative = el => {
    const r = el.getBoundingClientRect()
    return { x: r.x - mapRect.x, y: r.y - mapRect.y, width: r.width, height: r.height }
  }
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
    ? [...activeHexRamp]
    : [...resolveHeatmapRamp(heatmapSettings?.palette, isDark).slice(1)]

  const scaleLabels = scaleSpans.map((span, idx) => {
    const s = window.getComputedStyle(span)
    return {
      text: span.textContent.trim(),
      box: relative(span),
      color: s.color,
      fontSize: parseFloat(s.fontSize) || 10,
      align: idx === scaleSpans.length - 1 && scaleSpans.length > 1
        ? 'end'
        : (idx > 0 && idx < scaleSpans.length - 1 ? 'middle' : 'start'),
    }
  })

  if (singleNode && visible(singleNode) && !scaleLabels.length) {
    const s = window.getComputedStyle(singleNode)
    const swatchBox = swatchNode && visible(swatchNode) ? relative(swatchNode) : null
    const singleBox = relative(singleNode)
    const textX = swatchBox ? swatchBox.x + swatchBox.width + 6 : singleBox.x
    scaleLabels.push({
      text: singleNode.textContent.trim(),
      box: { x: textX, y: singleBox.y, width: Math.max(0, singleBox.x + singleBox.width - textX), height: singleBox.height },
      color: s.color,
      fontSize: parseFloat(s.fontSize) || 11,
      align: 'start',
    })
  }

  return {
    visible: true,
    mode,
    metric: isHeatmapHex ? (heatmapSettings?.metric || 'individuals') : null,
    hexSizeKm: isHeatmapHex ? (heatmapSettings?.hexSize || 50) : null,
    box: relative(densityEl),
    background: style.backgroundColor,
    border: style.borderColor,
    borderWidth: parseFloat(style.borderTopWidth) || 1,
    borderRadius: parseFloat(style.borderTopLeftRadius) || 4,
    color: style.color,
    title: titleNode?.textContent?.trim() || '',
    titleBox: titleNode && visible(titleNode) ? relative(titleNode) : null,
    titleFontSize: titleNode ? parseFloat(window.getComputedStyle(titleNode).fontSize) || 11 : 11,
    rampBox: rampNode && visible(rampNode) ? relative(rampNode) : null,
    rampOpacity: rampNode ? parseFloat(window.getComputedStyle(rampNode).opacity || '1') : (swatchNode ? parseFloat(window.getComputedStyle(swatchNode).opacity || '1') : 1),
    gradientStops: rampNode && visible(rampNode) ? gradientStops : null,
    singleSwatchBox: swatchNode && visible(swatchNode) ? relative(swatchNode) : null,
    singleColor: swatchNode && visible(swatchNode)
      ? (isHex && hexMaxCount <= 1 ? activeHexRamp[activeHexRamp.length - 1] : window.getComputedStyle(swatchNode).backgroundColor)
      : null,
    scaleLabels,
  }
}

export function snapshotControls(container, liveMap, settings, context) {
  const map = container.getBoundingClientRect()
  const snapshot = selector => {
    const el = container.querySelector(selector)
    if (!el || !visible(el)) return null
    const rect = el.getBoundingClientRect()
    const style = window.getComputedStyle(el)
    return {
      text: el.textContent.trim(),
      box: { x: rect.x - map.x, y: rect.y - map.y, width: rect.width, height: rect.height },
      color: style.color,
      background: style.backgroundColor,
      borderColor: style.borderBottomColor,
      fontSize: parseFloat(style.fontSize)
    }
  }
  return {
    scale: settings?.enabled ? null : snapshot('.maplibregl-ctrl-scale'),
    attribution: settings?.includeAttribution === false || isFigure(settings) ? null : snapshot('.maplibregl-ctrl-attrib'),
    figure: settings?.enabled ? figureChrome(liveMap, settings, container.classList.contains('print-dark'), context) : [],
  }
}
