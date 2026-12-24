import { scaleBarGroup } from './figureChrome'
import {
  alphabeticBaselineY,
  arcPath,
  escapeXml,
  formatAttrs,
  multiPolygonPath,
  outwardStrokeRadius,
  parseCssColor,
  pieWedgePath,
  polygonPath,
  polylinePath,
  round2,
  round3,
  round8,
  shapeSvgPath,
  stackedHaloText,
} from './svgHelpers'

const DEFAULT_UI_FONT = 'Arial, Helvetica, sans-serif'
const LOCALITY_FONT = "'Open Sans', Arial, Helvetica, sans-serif"

function normalizeFontFamily(family, fallback = DEFAULT_UI_FONT) {
  if (!family || typeof family !== 'string') return fallback
  const cleaned = family
    .replace(/var\([^)]*\)/g, '')
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
    .filter(part => !/^(-apple-system|blinkmacsystemfont|system-ui|ui-sans-serif)$/i.test(part))
  if (!cleaned.length) return fallback
  const joined = cleaned.join(', ')
  return /sans-serif|serif|monospace/i.test(joined) ? joined : `${joined}, ${fallback}`
}

function renderSdmOverlay(sdmLayers) {
  if (!Array.isArray(sdmLayers) || sdmLayers.length === 0) return ''
  const items = []
  for (const layer of sdmLayers) {
    if (!layer?.dataUrl || !Array.isArray(layer.placements) || layer.placements.length === 0) continue
    const opacity = round3(layer.opacity ?? 1)
    if (opacity <= 0) continue
    const layerItems = []
    for (const corners of layer.placements) {
      if (!Array.isArray(corners) || corners.length !== 4) continue
      const [tl, tr, _br, bl] = corners
      const dx = tr[0] - tl[0]
      const dy = tr[1] - tl[1]
      const hx = bl[0] - tl[0]
      const hy = bl[1] - tl[1]
      const w = Math.hypot(dx, dy)
      const h = Math.hypot(hx, hy)
      if (w <= 0 || h <= 0) continue
      const axisAligned = Math.abs(dy) < 1e-4 && Math.abs(hx) < 1e-4 && dx > 0 && hy > 0
      const attrs = axisAligned
        ? {
            x: round2(tl[0]),
            y: round2(tl[1]),
            width: round2(w),
            height: round2(h),
            preserveAspectRatio: 'none',
            opacity: opacity < 1 ? opacity : undefined,
            'xlink:href': layer.dataUrl,
          }
        : {
            x: 0,
            y: 0,
            width: round2(w),
            height: round2(h),
            preserveAspectRatio: 'none',
            transform: `matrix(${round8(dx / w)} ${round8(dy / w)} ${round8(hx / h)} ${round8(hy / h)} ${round2(tl[0])} ${round2(tl[1])})`,
            opacity: opacity < 1 ? opacity : undefined,
            'xlink:href': layer.dataUrl,
          }
      layerItems.push(`<image${formatAttrs(attrs)}/>`)
    }
    if (layerItems.length) {
      items.push(`<g${formatAttrs({ id: layer.id || undefined, 'data-species': layer.speciesName || undefined })}>${layerItems.join('')}</g>`)
    }
  }
  if (!items.length) return ''
  return `<g id="sdm-overlay" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderHeatmapOverlay(heatmap, width, height) {
  if (!heatmap?.dataUrl) return ''
  const opacity = round3(heatmap.opacity ?? 1)
  if (opacity <= 0) return ''
  return `<g id="heatmap-overlay" clip-path="url(#map-viewport)"><image${formatAttrs({
    x: 0,
    y: 0,
    width: round2(width),
    height: round2(height),
    preserveAspectRatio: 'none',
    opacity: opacity < 1 ? opacity : undefined,
    'xlink:href': heatmap.dataUrl,
  })}/></g>`
}

function renderRangeHulls(ranges) {
  if (!Array.isArray(ranges?.features) || ranges.features.length === 0) return ''
  const fillPaths = []
  const strokePaths = []
  for (const item of ranges.features) {
    const d = item.geometryType === 'MultiPolygon'
      ? multiPolygonPath(item.coordinates)
      : polygonPath(item.coordinates)
    if (!d) continue
    const fill = parseCssColor(item.fillColor || '#6b7280')
    const fillOpacity = round3(fill.opacity * (item.fillOpacity ?? 1))
    if (fillOpacity > 0) {
      fillPaths.push(`<path${formatAttrs({
        d,
        fill: fill.hex,
        'fill-opacity': fillOpacity < 1 ? fillOpacity : undefined,
        'fill-rule': 'evenodd',
        stroke: 'none',
      })}/>`)
    }
    const strokeWidth = round2(item.strokeWidth ?? 0)
    const stroke = parseCssColor(item.strokeColor || item.fillColor || '#000000')
    const strokeOpacity = round3(stroke.opacity * (item.strokeOpacity ?? 0))
    if (strokeWidth > 0 && strokeOpacity > 0) {
      strokePaths.push(`<path${formatAttrs({
        d,
        fill: 'none',
        stroke: stroke.hex,
        'stroke-width': strokeWidth,
        'stroke-opacity': strokeOpacity < 1 ? strokeOpacity : undefined,
        'stroke-linejoin': 'round',
      })}/>`)
    }
  }
  if (!fillPaths.length && !strokePaths.length) return ''
  return `<g id="range-hulls" clip-path="url(#map-viewport)">${fillPaths.join('')}${strokePaths.join('')}</g>`
}

function renderRangePoints(rangePoints) {
  if (!Array.isArray(rangePoints) || rangePoints.length === 0) return ''
  const items = []
  for (const pt of rangePoints) {
    const r = Number(pt.radius) || 0
    if (r <= 0) continue
    const cx = round2(pt.x)
    const cy = round2(pt.y)
    const fill = parseCssColor(pt.fillColor || '#6b7280')
    const fillOpacity = round3(fill.opacity * (pt.fillOpacity ?? 1))
    if (fillOpacity > 0) {
      items.push(`<circle${formatAttrs({
        cx,
        cy,
        r: round2(r),
        fill: fill.hex,
        'fill-opacity': fillOpacity < 1 ? fillOpacity : undefined,
        stroke: 'none',
      })}/>`)
    }
    const sw = Number(pt.strokeWidth) || 0
    const stroke = parseCssColor(pt.strokeColor || '#ffffff')
    const strokeOpacity = round3(stroke.opacity * (pt.strokeOpacity ?? 0))
    if (sw > 0 && strokeOpacity > 0) {
      items.push(`<circle${formatAttrs({
        cx,
        cy,
        r: round2(outwardStrokeRadius(r, sw)),
        fill: 'none',
        stroke: stroke.hex,
        'stroke-width': round2(sw),
        'stroke-opacity': strokeOpacity < 1 ? strokeOpacity : undefined,
      })}/>`)
    }
  }
  if (!items.length) return ''
  return `<g id="range-points" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderClusterPoints(clusterPoints) {
  if (!Array.isArray(clusterPoints) || clusterPoints.length === 0) return ''
  const items = []
  for (const pt of clusterPoints) {
    const r = Number(pt.radius) || 0
    if (r <= 0) continue
    const cx = round2(pt.x)
    const cy = round2(pt.y)
    const fill = parseCssColor(pt.fillColor || '#0072b2')
    const fillOpacity = round3(fill.opacity * (pt.fillOpacity ?? 0.8))
    if (fillOpacity > 0) {
      items.push(`<circle${formatAttrs({
        cx,
        cy,
        r: round2(r),
        fill: fill.hex,
        'fill-opacity': fillOpacity < 1 ? fillOpacity : undefined,
        stroke: 'none',
      })}/>`)
    }
    const sw = Number(pt.strokeWidth) || 0
    const stroke = parseCssColor(pt.strokeColor || '#ffffff')
    const strokeOpacity = round3(stroke.opacity * (pt.strokeOpacity ?? 0.9))
    if (sw > 0 && strokeOpacity > 0) {
      items.push(`<circle${formatAttrs({
        cx,
        cy,
        r: round2(outwardStrokeRadius(r, sw)),
        fill: 'none',
        stroke: stroke.hex,
        'stroke-width': round2(sw),
        'stroke-opacity': strokeOpacity < 1 ? strokeOpacity : undefined,
      })}/>`)
    }
  }
  if (!items.length) return ''
  return `<g id="cluster-points" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderClusters(clusters) {
  if (!Array.isArray(clusters) || clusters.length === 0) return ''
  const items = []
  for (const cluster of clusters) {
    const r = Number(cluster.radius) || 12
    const cx = round2(cluster.x)
    const cy = round2(cluster.y)
    const fill = parseCssColor(cluster.fillColor || '#34404b')
    const fillOpacity = round3(fill.opacity * (cluster.fillOpacity ?? 0.9))
    const parts = [
      `<circle${formatAttrs({
        cx,
        cy,
        r: round2(r),
        fill: fill.hex,
        'fill-opacity': fillOpacity < 1 ? fillOpacity : undefined,
        stroke: 'none',
      })}/>`,
    ]
    const sw = Number(cluster.darkStrokeWidth) || 0
    if (sw > 0) {
      const stroke = parseCssColor(cluster.darkStrokeColor || 'rgba(255, 255, 255, 0.75)')
      if (stroke.opacity > 0) {
        parts.push(`<circle${formatAttrs({
          cx,
          cy,
          r: round2(outwardStrokeRadius(r, sw)),
          fill: 'none',
          stroke: stroke.hex,
          'stroke-width': round2(sw),
          'stroke-opacity': stroke.opacity < 1 ? stroke.opacity : undefined,
        })}/>`)
      }
    }
    items.push(parts.join(''))
  }
  return `<g id="clusters" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderClusterCounts(clusters) {
  if (!Array.isArray(clusters) || clusters.length === 0) return ''
  const items = []
  for (const cluster of clusters) {
    const r = Number(cluster.radius) || 12
    const cx = round2(cluster.x)
    const cy = round2(cluster.y)
    const outlineR = round2(Math.max(1, r - 1))
    const outlineColor = parseCssColor(cluster.outlineColor || '#ffffff')
    const outlineOpacity = round3(outlineColor.opacity * (cluster.outlineOpacity ?? 0.9))
    const textColor = parseCssColor(cluster.textColor || '#ffffff')
    const fontSize = Number(cluster.fontSize) || 13
    const parts = [
      `<circle${formatAttrs({
        cx,
        cy,
        r: outlineR,
        fill: 'none',
        stroke: outlineColor.hex,
        'stroke-width': round2(cluster.outlineWidth ?? 2),
        'stroke-opacity': outlineOpacity < 1 ? outlineOpacity : undefined,
      })}/>`,
      `<text${formatAttrs({
        x: cx,
        y: alphabeticBaselineY(cy, fontSize, 0.36),
        'font-family': LOCALITY_FONT,
        'font-size': round2(fontSize),
        'font-weight': '700',
        'text-anchor': 'middle',
        fill: textColor.hex,
        'fill-opacity': textColor.opacity < 1 ? textColor.opacity : undefined,
      })}>${escapeXml(cluster.countText ?? cluster.individuals ?? '')}</text>`,
    ]
    items.push(`<g${formatAttrs({ 'data-cluster-id': cluster.clusterId })}>${parts.join('')}</g>`)
  }
  return `<g id="cluster-counts" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderClusterCompositionRings(rings) {
  if (!Array.isArray(rings) || rings.length === 0) return ''
  const items = []
  for (const ring of rings) {
    if (!Array.isArray(ring.segments) || ring.segments.length === 0) continue
    const r = Math.max(1, (Number(ring.radius) || 12) - 1)
    const sw = Number(ring.strokeWidth) || 5
    const cx = Number(ring.x) || 0
    const cy = Number(ring.y) || 0
    const parts = []
    if (ring.segments.length === 1 && (ring.segments[0].fraction ?? 1) >= 0.9999) {
      const segColor = parseCssColor(ring.segments[0].color)
      parts.push(`<circle${formatAttrs({
        cx: round2(cx),
        cy: round2(cy),
        r: round2(r),
        fill: 'none',
        stroke: segColor.hex,
        'stroke-width': round2(sw),
        'stroke-opacity': segColor.opacity < 1 ? segColor.opacity : undefined,
      })}/>`)
    } else {
      let angle = -Math.PI / 2
      for (const segment of ring.segments) {
        const fraction = Number(segment.fraction) || 0
        if (fraction <= 0) continue
        const next = angle + Math.PI * 2 * fraction
        const d = arcPath(cx, cy, r, angle, next)
        if (d) {
          const segColor = parseCssColor(segment.color)
          parts.push(`<path${formatAttrs({
            d,
            fill: 'none',
            stroke: segColor.hex,
            'stroke-width': round2(sw),
            'stroke-opacity': segColor.opacity < 1 ? segColor.opacity : undefined,
            'stroke-linecap': 'butt',
          })}/>`)
        }
        angle = next
      }
    }
    if (parts.length) {
      items.push(`<g${formatAttrs({ 'data-cluster-id': ring.clusterId })}>${parts.join('')}</g>`)
    }
  }
  if (!items.length) return ''
  return `<g id="cluster-composition-rings" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderCountryBoundaries(boundaries) {
  if (!Array.isArray(boundaries?.paths) || boundaries.paths.length === 0) return ''
  const items = []
  for (const line of [boundaries.casing, boundaries].filter(Boolean)) {
    const stroke = parseCssColor(line.color || '#000000')
    const strokeOpacity = round3(stroke.opacity * (line.opacity ?? 0.5))
    const strokeWidth = round2(line.width ?? 1)
    if (strokeWidth <= 0 || strokeOpacity <= 0) continue
    for (const points of boundaries.paths) {
      const d = polylinePath(points)
      if (!d) continue
      items.push(`<path${formatAttrs({
        d,
        fill: 'none',
        stroke: stroke.hex,
        'stroke-width': strokeWidth,
        'stroke-opacity': strokeOpacity < 1 ? strokeOpacity : undefined,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
      })}/>`)
    }
  }
  if (!items.length) return ''
  return `<g id="country-boundaries" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderLocalityLabels(labels) {
  if (!Array.isArray(labels) || labels.length === 0) return ''
  const items = []
  for (const item of labels) {
    const ax = Number(item.anchorX)
    const ay = Number(item.anchorY)
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue
    const textColor = parseCssColor(item.textColor || '#1d2b28')
    const haloColor = parseCssColor(item.haloColor || 'rgba(255, 255, 255, 0.92)')
    const outlineColor = parseCssColor(item.arrowOutlineColor || '#ffffff')
    const inkColor = parseCssColor(item.arrowInkColor || textColor.hex)
    const parts = []

    const arrowLen = Number(item.arrowLength) || 0
    const arrowRadius = Number(item.arrowRadius) || 0
    const arrowRot = Number(item.arrowRotation) || 0
    if (arrowLen > arrowRadius + 5) {
      const r = round2(arrowRadius)
      const shaftStart = round2(arrowRadius + 5)
      const shaftEnd = round2(arrowLen)
      const tipOuter = `0,${r} -3,${round2(arrowRadius + 6)} 3,${round2(arrowRadius + 6)}`
      const tipInner = `0,${round2(arrowRadius + 0.5)} -2.5,${round2(arrowRadius + 5.5)} 2.5,${round2(arrowRadius + 5.5)}`
      const inkShaftWidth = item.selected ? 1.25 : 1
      parts.push(
        `<g${formatAttrs({ transform: `translate(${round2(ax)} ${round2(ay)}) rotate(${round2(arrowRot)})` })}>` +
        `<line${formatAttrs({ x1: 0, y1: shaftStart, x2: 0, y2: shaftEnd, stroke: outlineColor.hex, 'stroke-width': 2, 'stroke-linecap': 'butt' })}/>` +
        `<polygon${formatAttrs({ points: tipOuter, fill: outlineColor.hex, stroke: 'none' })}/>` +
        `<line${formatAttrs({ x1: 0, y1: shaftStart, x2: 0, y2: shaftEnd, stroke: inkColor.hex, 'stroke-width': inkShaftWidth, 'stroke-linecap': 'butt' })}/>` +
        `<polygon${formatAttrs({ points: tipInner, fill: inkColor.hex, stroke: 'none' })}/>` +
        `</g>`
      )
    }

    const fontSize = Number(item.fontSize) || 12
    const offset = Array.isArray(item.textOffset) ? item.textOffset : [0, 0]
    const cx = ax + (Number(offset[0]) || 0) * fontSize
    const cy = ay + (Number(offset[1]) || 0) * fontSize
    const textSvg = stackedHaloText({
      x: cx,
      y: cy,
      lines: String(item.label || '').split('\n'),
      lineHeight: fontSize * 1.2, // 14.4 px for 12 px (MapLibre v8 spec default)
      fontSize,
      fontFamily: LOCALITY_FONT,
      fontWeight: '700',
      textAnchor: 'middle',
      fill: textColor.hex,
      fillOpacity: textColor.opacity,
      haloColor: haloColor.hex,
      haloOpacity: haloColor.opacity,
      haloWidth: 3,
      baselineRatio: 0.35,
    })
    if (textSvg) parts.push(textSvg)
    if (parts.length) {
      items.push(`<g>${parts.join('')}</g>`)
    }
  }
  if (!items.length) return ''
  return `<g id="locality-labels" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderPointsHalo(halos) {
  if (!Array.isArray(halos) || halos.length === 0) return ''
  const items = []
  for (const halo of halos) {
    const r = Number(halo.radius) || 0
    const sw = Number(halo.strokeWidth) || 1.5
    if (r <= 0 || sw <= 0) continue
    const stroke = parseCssColor(halo.strokeColor || 'rgba(17, 24, 39, 0.8)')
    const opacity = round3(stroke.opacity * (halo.strokeOpacity ?? 1))
    if (opacity <= 0) continue
    items.push(`<circle${formatAttrs({
      cx: round2(halo.x),
      cy: round2(halo.y),
      r: round2(outwardStrokeRadius(r, sw)),
      fill: 'none',
      stroke: stroke.hex,
      'stroke-width': round2(sw),
      'stroke-opacity': opacity < 1 ? opacity : undefined,
    })}/>`)
  }
  if (!items.length) return ''
  return `<g id="points-halo" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderOccurrenceMarkers(markers) {
  if (!Array.isArray(markers) || markers.length === 0) return ''
  // Preserve exact MapLibre symbol-sort-key = -individuals (large sites first/bottom, small sites top)
  const ordered = [...markers].sort((a, b) => (a.sortKey ?? -(a.individuals ?? 0)) - (b.sortKey ?? -(b.individuals ?? 0)))
  const items = []
  for (const marker of ordered) {
    const cx = Number(marker.x)
    const cy = Number(marker.y)
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
    const fillOpacity = round3(marker.fillOpacity ?? 1)
    const strokeOpacity = round3(marker.strokeOpacity ?? 1)
    const strokeColor = parseCssColor(marker.strokeColor || '#ffffff')
    const finalStrokeOpacity = round3(strokeColor.opacity * strokeOpacity)
    const strokeWidth = round2(marker.strokeWidth ?? 0)
    const segments = Array.isArray(marker.segments) ? marker.segments : []
    const isPie = marker.kind === 'pie' || segments.length > 1
    const parts = []

    if (isPie) {
      const r = Number(marker.radius) || 0
      if (r <= 0) continue
      if (fillOpacity > 0) {
        let angle = -Math.PI / 2
        for (const segment of segments) {
          const frac = Number(segment.fraction) || 0
          if (frac <= 0) continue
          const next = angle + Math.PI * 2 * frac
          const segColor = parseCssColor(segment.color)
          const segOpacity = round3(segColor.opacity * fillOpacity)
          if (segOpacity > 0) {
            const d = pieWedgePath(cx, cy, r, angle, next)
            if (d) {
              parts.push(`<path${formatAttrs({
                d,
                fill: segColor.hex,
                'fill-opacity': segOpacity < 1 ? segOpacity : undefined,
                stroke: 'none',
              })}/>`)
            }
          }
          angle = next
        }
      }
      if (strokeWidth > 0 && finalStrokeOpacity > 0) {
        parts.push(`<circle${formatAttrs({
          cx: round2(cx),
          cy: round2(cy),
          r: round2(r),
          fill: 'none',
          stroke: strokeColor.hex,
          'stroke-width': strokeWidth,
          'stroke-opacity': finalStrokeOpacity < 1 ? finalStrokeOpacity : undefined,
        })}/>`)
      }
      if (marker.merged && marker.innerRadius > 0 && marker.innerStrokeWidth > 0 && finalStrokeOpacity > 0) {
        parts.push(`<circle${formatAttrs({
          cx: round2(cx),
          cy: round2(cy),
          r: round2(marker.innerRadius),
          fill: 'none',
          stroke: strokeColor.hex,
          'stroke-width': round2(marker.innerStrokeWidth),
          'stroke-opacity': finalStrokeOpacity < 1 ? finalStrokeOpacity : undefined,
        })}/>`)
      }
    } else {
      const shape = marker.shape || 'circle'
      const fillParsed = parseCssColor(marker.fillColor || segments[0]?.color || '#6b7280')
      const finalFillOpacity = round3(fillParsed.opacity * fillOpacity)
      if (shape === 'circle') {
        const r = Number(marker.radius) || 0
        if (r <= 0) continue
        if (finalFillOpacity > 0) {
          parts.push(`<circle${formatAttrs({
            cx: round2(cx),
            cy: round2(cy),
            r: round2(r),
            fill: fillParsed.hex,
            'fill-opacity': finalFillOpacity < 1 ? finalFillOpacity : undefined,
            stroke: 'none',
          })}/>`)
        }
        if (strokeWidth > 0 && finalStrokeOpacity > 0) {
          parts.push(`<circle${formatAttrs({
            cx: round2(cx),
            cy: round2(cy),
            r: round2(r),
            fill: 'none',
            stroke: strokeColor.hex,
            'stroke-width': strokeWidth,
            'stroke-opacity': finalStrokeOpacity < 1 ? finalStrokeOpacity : undefined,
          })}/>`)
        }
        if (marker.merged && marker.innerRadius > 0 && marker.innerStrokeWidth > 0 && finalStrokeOpacity > 0) {
          parts.push(`<circle${formatAttrs({
            cx: round2(cx),
            cy: round2(cy),
            r: round2(marker.innerRadius),
            fill: 'none',
            stroke: strokeColor.hex,
            'stroke-width': round2(marker.innerStrokeWidth),
            'stroke-opacity': finalStrokeOpacity < 1 ? finalStrokeOpacity : undefined,
          })}/>`)
        }
      } else {
        const half = Number(marker.halfSize ?? marker.radius) || 0
        if (half <= 0) continue
        const d = shapeSvgPath(shape, cx, cy, half)
        if (finalFillOpacity > 0) {
          parts.push(`<path${formatAttrs({
            d,
            fill: fillParsed.hex,
            'fill-opacity': finalFillOpacity < 1 ? finalFillOpacity : undefined,
            stroke: 'none',
          })}/>`)
        }
        if (strokeWidth > 0 && finalStrokeOpacity > 0) {
          parts.push(`<path${formatAttrs({
            d,
            fill: 'none',
            stroke: strokeColor.hex,
            'stroke-width': strokeWidth,
            'stroke-opacity': finalStrokeOpacity < 1 ? finalStrokeOpacity : undefined,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
          })}/>`)
        }
      }
    }

    if (parts.length) {
      items.push(`<g${formatAttrs({ 'data-kind': isPie ? 'pie' : 'point' })}>${parts.join('')}</g>`)
    }
  }
  if (!items.length) return ''
  return `<g id="occurrence-markers" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderHostPlants(hostPlants) {
  if (!Array.isArray(hostPlants) || hostPlants.length === 0) return ''
  const items = []
  for (const pt of hostPlants) {
    const half = Number(pt.halfSize) || 0
    if (half <= 0) continue
    const d = shapeSvgPath('triangle', pt.x, pt.y, half)
    const fill = parseCssColor(pt.color || '#16a34a')
    const opacity = round3(pt.opacity ?? 1)
    const fillOpacity = round3(fill.opacity * opacity)
    const stroke = parseCssColor(pt.strokeColor || '#ffffff')
    const strokeOpacity = round3(stroke.opacity * opacity)
    const sw = round2(pt.strokeWidth ?? 0)
    const parts = []
    if (fillOpacity > 0) {
      parts.push(`<path${formatAttrs({
        d,
        fill: fill.hex,
        'fill-opacity': fillOpacity < 1 ? fillOpacity : undefined,
        stroke: 'none',
      })}/>`)
    }
    if (sw > 0 && strokeOpacity > 0) {
      parts.push(`<path${formatAttrs({
        d,
        fill: 'none',
        stroke: stroke.hex,
        'stroke-width': sw,
        'stroke-opacity': strokeOpacity < 1 ? strokeOpacity : undefined,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      })}/>`)
    }
    if (parts.length) items.push(parts.join(''))
  }
  if (!items.length) return ''
  return `<g id="host-plants" clip-path="url(#map-viewport)">${items.join('')}</g>`
}

function renderLegendSwatch(row) {
  const box = row.shapeBox
  if (!box || box.width <= 0 || box.height <= 0) return ''
  const fill = parseCssColor(row.shapeColor || '#6b7280')
  const hasStroke = Boolean(row.shapeStroke) && (row.shapeStrokeWidth ?? 0) > 0
  const stroke = hasStroke ? parseCssColor(row.shapeStroke) : null
  const sw = hasStroke ? round2(row.shapeStrokeWidth) : 0
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  const scale = Math.min(box.width, box.height) / 32

  switch (row.shapeType) {
    case 'square': {
      // Matches ShapeIcon.vue rect x="5" y="5" width="22" height="22" in 32x32 viewBox
      return `<rect${formatAttrs({
        x: round2(box.x + 5 * scale),
        y: round2(box.y + 5 * scale),
        width: round2(22 * scale),
        height: round2(22 * scale),
        fill: fill.hex,
        'fill-opacity': fill.opacity < 1 ? fill.opacity : undefined,
        stroke: stroke ? stroke.hex : 'none',
        'stroke-width': stroke ? sw : undefined,
        'stroke-opacity': stroke && stroke.opacity < 1 ? stroke.opacity : undefined,
      })}/>`
    }
    case 'triangle': {
      // Matches ShapeIcon.vue polygon points="16,4 29,27 3,27" in 32x32 viewBox
      const pts = [
        `${round2(box.x + 16 * scale)},${round2(box.y + 4 * scale)}`,
        `${round2(box.x + 29 * scale)},${round2(box.y + 27 * scale)}`,
        `${round2(box.x + 3 * scale)},${round2(box.y + 27 * scale)}`,
      ].join(' ')
      return `<polygon${formatAttrs({
        points: pts,
        fill: fill.hex,
        'fill-opacity': fill.opacity < 1 ? fill.opacity : undefined,
        stroke: stroke ? stroke.hex : 'none',
        'stroke-width': stroke ? sw : undefined,
        'stroke-opacity': stroke && stroke.opacity < 1 ? stroke.opacity : undefined,
        'stroke-linejoin': stroke ? 'round' : undefined,
      })}/>`
    }
    case 'rhombus':
    case 'diamond': {
      // Matches ShapeIcon.vue polygon points="16,4 28,16 16,28 4,16" in 32x32 viewBox
      const pts = [
        `${round2(box.x + 16 * scale)},${round2(box.y + 4 * scale)}`,
        `${round2(box.x + 28 * scale)},${round2(box.y + 16 * scale)}`,
        `${round2(box.x + 16 * scale)},${round2(box.y + 28 * scale)}`,
        `${round2(box.x + 4 * scale)},${round2(box.y + 16 * scale)}`,
      ].join(' ')
      return `<polygon${formatAttrs({
        points: pts,
        fill: fill.hex,
        'fill-opacity': fill.opacity < 1 ? fill.opacity : undefined,
        stroke: stroke ? stroke.hex : 'none',
        'stroke-width': stroke ? sw : undefined,
        'stroke-opacity': stroke && stroke.opacity < 1 ? stroke.opacity : undefined,
        'stroke-linejoin': stroke ? 'round' : undefined,
      })}/>`
    }
    case 'ring':
      // An open circle as wide as its box, outline included (marker-size legend).
      return `<circle${formatAttrs({
        cx: round2(cx),
        cy: round2(cy),
        r: round2(box.width / 2 - sw / 2),
        fill: 'none',
        stroke: stroke ? stroke.hex : 'none',
        'stroke-width': sw,
      })}/>`
    case 'dot': {
      const r = Math.min(box.width, box.height) / 2
      return `<circle${formatAttrs({
        cx: round2(cx),
        cy: round2(cy),
        r: round2(r),
        fill: fill.hex,
        'fill-opacity': fill.opacity < 1 ? fill.opacity : undefined,
        stroke: stroke ? stroke.hex : 'none',
        'stroke-width': stroke ? sw : undefined,
      })}/>`
    }
    case 'circle':
    default: {
      // Matches ShapeIcon.vue circle cx="16" cy="16" r="12" in 32x32 viewBox
      return `<circle${formatAttrs({
        cx: round2(cx),
        cy: round2(cy),
        r: round2(12 * scale),
        fill: fill.hex,
        'fill-opacity': fill.opacity < 1 ? fill.opacity : undefined,
        stroke: stroke ? stroke.hex : 'none',
        'stroke-width': stroke ? sw : undefined,
        'stroke-opacity': stroke && stroke.opacity < 1 ? stroke.opacity : undefined,
      })}/>`
    }
  }
}

function renderTitle(title) {
  if (!title?.text || !title.box) return ''
  const { box } = title
  const bg = parseCssColor(title.background || 'rgba(255, 255, 255, 0.9)')
  const color = parseCssColor(title.color || '#1f2933')
  const fontSize = Number(title.fontSize) || 20
  const fontFamily = normalizeFontFamily(title.fontFamily)
  const parts = []
  if (bg.opacity > 0) {
    parts.push(`<rect${formatAttrs({
      x: round2(box.x),
      y: round2(box.y),
      width: round2(box.width),
      height: round2(box.height),
      fill: bg.hex,
      'fill-opacity': bg.opacity < 1 ? bg.opacity : undefined,
      stroke: 'none',
    })}/>`)
  }
  parts.push(`<text${formatAttrs({
    x: round2(box.x + box.width / 2),
    y: alphabeticBaselineY(box.y + box.height / 2, fontSize),
    'font-family': fontFamily,
    'font-size': round2(fontSize),
    'font-weight': title.fontWeight || '700',
    'text-anchor': 'middle',
    fill: color.hex,
    'fill-opacity': color.opacity < 1 ? color.opacity : undefined,
  })}>${escapeXml(title.text)}</text>`)
  return `<g id="title">${parts.join('')}</g>`
}

function boxIntersects(a, b) {
  if (!a || !b) return true
  return a.x + a.width > b.x && a.x < b.x + b.width && a.y + a.height > b.y && a.y < b.y + b.height
}

function renderLegend(legend) {
  if (!legend?.visible || !legend.box) return ''
  const { box, contentBox } = legend
  const hasContentClip = Boolean(contentBox && contentBox.width > 0 && contentBox.height > 0)
  const bg = parseCssColor(legend.background || 'rgba(255, 255, 255, 0.92)')
  const border = parseCssColor(legend.border || '#d1d5db')
  const radius = round2(legend.borderRadius ?? 8)
  const borderWidth = round2(legend.borderWidth ?? 1)
  const frameRect = `<rect${formatAttrs({
    x: round2(box.x),
    y: round2(box.y),
    width: round2(box.width),
    height: round2(box.height),
    rx: radius > 0 ? radius : undefined,
    ry: radius > 0 ? radius : undefined,
    fill: bg.hex,
    'fill-opacity': bg.opacity < 1 ? bg.opacity : undefined,
    stroke: borderWidth > 0 && border.opacity > 0 ? border.hex : 'none',
    'stroke-width': borderWidth > 0 && border.opacity > 0 ? borderWidth : undefined,
    'stroke-opacity': borderWidth > 0 && border.opacity > 0 && border.opacity < 1 ? border.opacity : undefined,
  })}/>`

  const rowParts = []
  for (const row of legend.rows || []) {
    if (hasContentClip && row.box && !boxIntersects(row.box, contentBox)) continue
    if (row.shapeBox) {
      rowParts.push(renderLegendSwatch(row))
    }
    const textColor = parseCssColor(row.color || '#1f2933')
    const fontSize = Number(row.fontSize) || 12
    const fontFamily = normalizeFontFamily(row.fontFamily)
    const fontStyle = row.fontStyle === 'italic' ? 'italic' : undefined
    const lines = Array.isArray(row.lines) && row.lines.length
      ? row.lines
      : (row.label && row.textBox ? [{ text: row.label, box: row.textBox }] : [])
    for (const line of lines) {
      if (!line.text || !line.box) continue
      rowParts.push(`<text${formatAttrs({
        x: round2(line.box.x),
        y: alphabeticBaselineY(line.box.y + line.box.height / 2, fontSize),
        'font-family': fontFamily,
        'font-size': round2(fontSize),
        'font-weight': row.fontWeight || '400',
        'font-style': fontStyle,
        'text-anchor': 'start',
        fill: textColor.hex,
        'fill-opacity': textColor.opacity < 1 ? textColor.opacity : undefined,
      })}>${escapeXml(line.text)}</text>`)
    }
    if (row.count != null && row.countBox) {
      const countColor = parseCssColor(row.countColor || '#6b7280')
      const countSize = Number(row.countFontSize) || Math.max(9, fontSize - 2)
      rowParts.push(`<text${formatAttrs({
        x: round2(row.countBox.x + row.countBox.width),
        y: alphabeticBaselineY(row.countBox.y + row.countBox.height / 2, countSize),
        'font-family': fontFamily,
        'font-size': round2(countSize),
        'font-variant-numeric': 'tabular-nums',
        'font-weight': '400',
        'text-anchor': 'end',
        fill: countColor.hex,
        'fill-opacity': countColor.opacity < 1 ? countColor.opacity : undefined,
      })}>${escapeXml(row.count)}</text>`)
    }
    if (row.dividerWidth > 0 && row.dividerColor && row.box) {
      const divColor = parseCssColor(row.dividerColor)
      if (divColor.opacity > 0) {
        const yLine = round2(row.type === 'title' ? row.box.y + row.box.height : row.box.y)
        rowParts.push(`<line${formatAttrs({
          x1: round2(row.box.x),
          y1: yLine,
          x2: round2(row.box.x + row.box.width),
          y2: yLine,
          stroke: divColor.hex,
          'stroke-width': round2(row.dividerWidth),
          'stroke-opacity': divColor.opacity < 1 ? divColor.opacity : undefined,
        })}/>`)
      }
    }
  }
  const rowsXml = hasContentClip
    ? `<g clip-path="url(#legend-content-clip)">${rowParts.join('')}</g>`
    : rowParts.join('')
  return `<g id="legend">${frameRect}${rowsXml}</g>`
}

function renderDensityLegend(density) {
  if (!density?.visible || !density.box) return ''
  const { box } = density
  const bg = parseCssColor(density.background || 'rgba(255, 255, 255, 0.92)')
  const border = parseCssColor(density.border || '#d1d5db')
  const radius = round2(density.borderRadius ?? 6)
  const borderWidth = round2(density.borderWidth ?? 1)
  const fontFamily = normalizeFontFamily(density.fontFamily)
  const parts = [
    `<rect${formatAttrs({
      x: round2(box.x),
      y: round2(box.y),
      width: round2(box.width),
      height: round2(box.height),
      rx: radius > 0 ? radius : undefined,
      ry: radius > 0 ? radius : undefined,
      fill: bg.hex,
      'fill-opacity': bg.opacity < 1 ? bg.opacity : undefined,
      stroke: borderWidth > 0 && border.opacity > 0 ? border.hex : 'none',
      'stroke-width': borderWidth > 0 && border.opacity > 0 ? borderWidth : undefined,
      'stroke-opacity': borderWidth > 0 && border.opacity > 0 && border.opacity < 1 ? border.opacity : undefined,
    })}/>`,
  ]
  if (density.title && density.titleBox) {
    const color = parseCssColor(density.color || '#1f2933')
    const fs = Number(density.titleFontSize) || 11
    parts.push(`<text${formatAttrs({
      x: round2(density.titleBox.x),
      y: alphabeticBaselineY(density.titleBox.y + density.titleBox.height / 2, fs),
      'font-family': fontFamily,
      'font-size': round2(fs),
      'font-weight': '700',
      'text-anchor': 'start',
      fill: color.hex,
      'fill-opacity': color.opacity < 1 ? color.opacity : undefined,
    })}>${escapeXml(density.title)}</text>`)
  }
  if (density.rampBox && Array.isArray(density.gradientStops) && density.gradientStops.length > 1) {
    const op = round3(density.rampOpacity ?? 1)
    parts.push(`<rect${formatAttrs({
      x: round2(density.rampBox.x),
      y: round2(density.rampBox.y),
      width: round2(density.rampBox.width),
      height: round2(density.rampBox.height),
      rx: 2,
      ry: 2,
      fill: 'url(#density-ramp)',
      'fill-opacity': op < 1 ? op : undefined,
      stroke: 'none',
    })}/>`)
  } else if (density.singleSwatchBox && density.singleColor) {
    const swatch = parseCssColor(density.singleColor)
    const op = round3(swatch.opacity * (density.rampOpacity ?? 1))
    parts.push(`<rect${formatAttrs({
      x: round2(density.singleSwatchBox.x),
      y: round2(density.singleSwatchBox.y),
      width: round2(density.singleSwatchBox.width),
      height: round2(density.singleSwatchBox.height),
      rx: 2,
      ry: 2,
      fill: swatch.hex,
      'fill-opacity': op < 1 ? op : undefined,
      stroke: 'none',
    })}/>`)
  }
  for (const label of density.scaleLabels || []) {
    if (!label.text || !label.box) continue
    const color = parseCssColor(label.color || density.color || '#4b5563')
    const fs = Number(label.fontSize) || 10
    const anchor = label.align === 'end' ? 'end' : label.align === 'middle' ? 'middle' : 'start'
    const tx = anchor === 'end'
      ? label.box.x + label.box.width
      : anchor === 'middle'
        ? label.box.x + label.box.width / 2
        : label.box.x
    parts.push(`<text${formatAttrs({
      x: round2(tx),
      y: alphabeticBaselineY(label.box.y + label.box.height / 2, fs),
      'font-family': fontFamily,
      'font-size': round2(fs),
      'font-weight': '400',
      'text-anchor': anchor,
      fill: color.hex,
      'fill-opacity': color.opacity < 1 ? color.opacity : undefined,
    })}>${escapeXml(label.text)}</text>`)
  }
  return `<g id="density-legend">${parts.join('')}</g>`
}

function renderFigureGroup({ id, marks, gradients = [] }) {
  const defs = gradients.map(gradient => `<linearGradient id="${gradient.id}">` +
    gradient.stops.map(stop => `<stop${formatAttrs({ offset: stop.offset, 'stop-color': parseCssColor(stop.color).hex })}/>`).join('') +
    '</linearGradient>').join('')
  const content = (defs && `<defs>${defs}</defs>`) + marks.map(({ tag, attrs, text }) =>
    `<${tag}${formatAttrs(attrs)}>${escapeXml(text ?? '')}</${tag}>`).join('')
  return `<g id="${id}">${content}</g>`
}

// Direct exports without a preview have a measured MapLibre ruler.
function renderScaleBar(scaleBar) {
  if (!scaleBar?.box || !scaleBar.text) return ''
  const { x, y, width, height } = scaleBar.box
  return renderFigureGroup(scaleBarGroup(x, y + height - 4, width, scaleBar.text, 1, scaleBar.dark))
}

function renderNorthArrow(northArrow) {
  if (!northArrow?.visible) return ''
  const cx = round2(northArrow.cx)
  const cy = round2(northArrow.cy)
  const r = Number(northArrow.radius) || 16
  const bearing = Number(northArrow.bearing) || 0
  const bg = parseCssColor(northArrow.background || 'rgba(255, 255, 255, 0.9)')
  const border = parseCssColor(northArrow.borderColor || '#334155')
  const ink = parseCssColor(northArrow.color || '#1f2937')
  const accent = parseCssColor(northArrow.accentColor || '#dc2626')
  return `<g id="north-arrow">` +
    `<circle${formatAttrs({
      cx,
      cy,
      r: round2(r),
      fill: bg.hex,
      'fill-opacity': bg.opacity < 1 ? bg.opacity : undefined,
      stroke: border.hex,
      'stroke-width': 1,
      'stroke-opacity': border.opacity < 1 ? border.opacity : undefined,
    })}/>` +
    `<g${formatAttrs({ transform: `translate(${cx} ${cy}) rotate(${round2(-bearing)})` })}>` +
      `<polygon${formatAttrs({ points: `0,${round2(-r * 0.72)} ${round2(r * 0.28)},${round2(r * 0.1)} 0,${round2(-r * 0.08)}`, fill: accent.hex, stroke: 'none' })}/>` +
      `<polygon${formatAttrs({ points: `0,${round2(-r * 0.72)} ${round2(-r * 0.28)},${round2(r * 0.1)} 0,${round2(-r * 0.08)}`, fill: ink.hex, stroke: 'none' })}/>` +
      `<polygon${formatAttrs({ points: `0,${round2(r * 0.65)} ${round2(r * 0.24)},${round2(r * 0.1)} 0,${round2(-r * 0.08)} ${round2(-r * 0.24)},${round2(r * 0.1)}`, fill: 'none', stroke: ink.hex, 'stroke-width': 1, 'stroke-linejoin': 'round' })}/>` +
    `</g>` +
    `<text${formatAttrs({
      x: cx,
      y: alphabeticBaselineY(cy - r - 7, 10),
      'font-family': DEFAULT_UI_FONT,
      'font-size': 10,
      'font-weight': '700',
      'text-anchor': 'middle',
      fill: ink.hex,
    })}>N</text>` +
  `</g>`
}

function renderAttribution(attribution) {
  if (!attribution?.box || !attribution.text) return ''
  const { box } = attribution
  const bg = parseCssColor(attribution.background || 'rgba(255, 255, 255, 0.75)')
  const color = parseCssColor(attribution.color || '#333333')
  const fontSize = Number(attribution.fontSize) || 10
  const fontFamily = normalizeFontFamily(attribution.fontFamily)
  const parts = []
  if (bg.opacity > 0) {
    parts.push(`<rect${formatAttrs({
      x: round2(box.x),
      y: round2(box.y),
      width: round2(box.width),
      height: round2(box.height),
      rx: 3,
      ry: 3,
      fill: bg.hex,
      'fill-opacity': bg.opacity < 1 ? bg.opacity : undefined,
      stroke: 'none',
    })}/>`)
  }
  const textX = attribution.textBox ? attribution.textBox.x : box.x + 5
  const textCy = attribution.textBox ? attribution.textBox.y + attribution.textBox.height / 2 : box.y + box.height / 2
  parts.push(`<text${formatAttrs({
    x: round2(textX),
    y: alphabeticBaselineY(textCy, fontSize),
    'font-family': fontFamily,
    'font-size': round2(fontSize),
    'font-weight': '400',
    'text-anchor': 'start',
    fill: color.hex,
    'fill-opacity': color.opacity < 1 ? color.opacity : undefined,
  })}>${escapeXml(attribution.text)}</text>`)
  return `<g id="attribution">${parts.join('')}</g>`
}

function resolveGroupKey(layerId) {
  if (!layerId) return null
  if (layerId.startsWith('sdm-layer')) return 'sdm-overlay'
  if (layerId === 'heatmap-layer') return 'heatmap-overlay'
  if (layerId === 'range-fill' || layerId === 'range-outline' || layerId === 'heatmap-hex-fill' || layerId === 'heatmap-hex-outline') return 'range-hulls'
  if (layerId === 'range-points') return 'range-points'
  if (layerId === 'cluster-points-layer') return 'cluster-points'
  if (layerId === 'clusters') return 'clusters'
  if (layerId === 'cluster-count') return 'cluster-counts'
  if (layerId === 'cluster-composition-rings') return 'cluster-composition-rings'
  if (layerId === 'country-boundaries-line') return 'country-boundaries'
  if (layerId === 'collection-locality-labels' || layerId === 'collection-locality-callouts') return 'locality-labels'
  if (layerId === 'points-halo') return 'points-halo'
  if (layerId === 'points-layer') return 'occurrence-markers'
  if (layerId.startsWith('host-plant-layer')) return 'host-plants'
  return null
}

const DEFAULT_LAYER_ORDER = [
  'sdm-layer-0',
  'heatmap-layer',
  'range-fill',
  'range-points',
  'cluster-points-layer',
  'clusters',
  'country-boundaries-line',
  'collection-locality-labels',
  'cluster-count',
  'cluster-composition-rings',
  'points-halo',
  'points-layer',
  'host-plant-layer',
]

/**
 * Pure deterministic Hybrid SVG assembler.
 * Takes a normalized `scene` snapshot (no DOM or MapLibre references) and
 * returns a standalone Illustrator/Inkscape-compatible SVG string.
 */
export function buildHybridSvg(scene) {
  const width = round2(scene?.width || 800)
  const height = round2(scene?.height || 600)
  const defs = [
    `<clipPath id="map-viewport"><rect x="0" y="0" width="${width}" height="${height}"/></clipPath>`,
  ]

  const legendContentBox = scene?.chrome?.legend?.visible ? scene.chrome.legend.contentBox : null
  if (legendContentBox && legendContentBox.width > 0 && legendContentBox.height > 0) {
    defs.push(
      `<clipPath id="legend-content-clip"><rect${formatAttrs({
        x: round2(legendContentBox.x),
        y: round2(legendContentBox.y),
        width: round2(legendContentBox.width),
        height: round2(legendContentBox.height),
      })}/></clipPath>`
    )
  }

  const densityStops = scene?.chrome?.densityLegend?.gradientStops
  if (Array.isArray(densityStops) && densityStops.length > 1) {
    const stopsXml = densityStops.map((stop, index) => {
      const parsed = parseCssColor(stop.color || stop)
      const offset = stop.offset != null
        ? stop.offset
        : `${round2((index / (densityStops.length - 1)) * 100)}%`
      return `<stop${formatAttrs({
        offset,
        'stop-color': parsed.hex,
        'stop-opacity': parsed.opacity < 1 ? parsed.opacity : undefined,
      })}/>`
    }).join('')
    defs.push(`<linearGradient id="density-ramp" x1="0%" y1="0%" x2="100%" y2="0%">${stopsXml}</linearGradient>`)
  }

  const groupRenderers = {
    'sdm-overlay': () => renderSdmOverlay(scene?.sdmLayers),
    'heatmap-overlay': () => renderHeatmapOverlay(scene?.heatmap, width, height),
    'range-hulls': () => renderRangeHulls(scene?.ranges),
    'range-points': () => renderRangePoints(scene?.rangePoints),
    'cluster-points': () => renderClusterPoints(scene?.clusterPoints),
    'clusters': () => renderClusters(scene?.clusters),
    'cluster-counts': () => renderClusterCounts(scene?.clusters),
    'cluster-composition-rings': () => renderClusterCompositionRings(scene?.clusterCompositionRings),
    'country-boundaries': () => renderCountryBoundaries(scene?.countryBoundaries),
    'locality-labels': () => renderLocalityLabels(scene?.localityLabels),
    'points-halo': () => renderPointsHalo(scene?.pointsHalo),
    'occurrence-markers': () => renderOccurrenceMarkers(scene?.occurrenceMarkers),
    'host-plants': () => renderHostPlants(scene?.hostPlants),
  }

  const orderInput = Array.isArray(scene?.layerOrder) && scene.layerOrder.length
    ? scene.layerOrder
    : DEFAULT_LAYER_ORDER

  const orderedGroups = []
  const emitted = new Set()
  for (const layerId of orderInput) {
    const key = resolveGroupKey(layerId)
    if (!key || emitted.has(key)) continue
    emitted.add(key)
    const rendered = groupRenderers[key]?.()
    if (rendered) orderedGroups.push(rendered)
  }
  // Emit any populated layers absent from layerOrder (defensive fallback)
  for (const [key, renderFn] of Object.entries(groupRenderers)) {
    if (emitted.has(key)) continue
    emitted.add(key)
    const rendered = renderFn()
    if (rendered) orderedGroups.push(rendered)
  }

  const basemapXml = scene?.basemapDataUrl
    ? `<g id="basemap" clip-path="url(#map-viewport)"><image${formatAttrs({
        x: 0,
        y: 0,
        width,
        height,
        preserveAspectRatio: 'none',
        'xlink:href': scene.basemapDataUrl,
      })}/></g>`
    : ''

  const figure = (scene?.chrome?.figure || []).map(renderFigureGroup)
  const chromeParts = [
    ...figure,
    renderTitle(scene?.chrome?.title),
    renderLegend(scene?.chrome?.legend),
    renderDensityLegend(scene?.chrome?.densityLegend),
    renderScaleBar(scene?.chrome?.scaleBar),
    renderNorthArrow(scene?.chrome?.northArrow),
    renderAttribution(scene?.chrome?.attribution),
  ].filter(Boolean)
  // A figure draws the map at its place on the paper; the viewBox is the paper, so the printed size stays exact.
  const { paper } = scene
  const chromeXml = chromeParts.length ? `<g id="map-chrome">${chromeParts.join('')}</g>` : ''

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg${formatAttrs({
      xmlns: 'http://www.w3.org/2000/svg',
      'xmlns:xlink': 'http://www.w3.org/1999/xlink',
      width: scene.printSize ? scene.printSize.width + 'mm' : scene.output?.width ?? width,
      height: scene.printSize ? scene.printSize.height + 'mm' : scene.output?.height ?? height,
      viewBox: paper ? `0 0 ${round2(paper.paperWidth)} ${round2(paper.paperHeight)}` : `0 0 ${width} ${height}`,
      'font-family': DEFAULT_UI_FONT,
    })}>`,
    `<defs>${defs.join('')}</defs>`,
    paper && `<rect id="paper" width="${round2(paper.paperWidth)}" height="${round2(paper.paperHeight)}" fill="${paper.color}"/>`,
    paper && `<g id="figure" transform="translate(${round2(paper.left)} ${round2(paper.top)})">`,
    basemapXml,
    ...orderedGroups,
    chromeXml,
    paper && '</g>',
    '</svg>',
  ].filter(Boolean).join('\n')
}
