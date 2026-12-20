import { describe, it, expect } from 'vitest'
import { figureChrome, fitScaleBar } from '../figureChrome'

function makeMockMap({ width = 374, height = 249, scaleWidth = 190, scaleLabel = '1000 km', creditHeight = 14, densityHeight = 0, bounds = [-85, -20, -45, 10] } = {}) {
  const [west, south, east, north] = bounds
  const container = {
    clientWidth: width,
    clientHeight: height,
    querySelector(selector) {
      if (selector === '.maplibregl-ctrl-scale') {
        return { style: { width: `${scaleWidth}px` }, textContent: scaleLabel }
      }
      if (selector === '.maplibregl-ctrl-attrib') {
        return creditHeight ? { offsetHeight: creditHeight } : null
      }
      if (selector === '.density-legend') {
        return densityHeight ? { offsetHeight: densityHeight } : null
      }
      return null
    },
  }
  return {
    getContainer: () => container,
    getBearing: () => 0,
    getBounds: () => ({
      getWest: () => west,
      getEast: () => east,
      getSouth: () => south,
      getNorth: () => north,
    }),
    project: ([lng, lat]) => ({
      x: ((lng - west) / (east - west)) * width,
      y: ((north - lat) / (north - south)) * height,
    }),
  }
}

describe('figureChrome cross-slice & mobile geometry', () => {
  it('subdivides wide scale bars with exact metric parity on narrow mobile frames', () => {
    const halved = fitScaleBar(190, '1000 km', 135)
    expect(halved.length).toBeCloseTo(95, 2)
    expect(halved.label).toBe('500 km')

    const thirdStep = fitScaleBar(180, '300 km', 130)
    expect(thirdStep.length).toBeCloseTo(120, 2)
    expect(thirdStep.label).toBe('200 km')

    const toMeters = fitScaleBar(180, '1 km', 100)
    expect(toMeters.length).toBeCloseTo(90, 2)
    expect(toMeters.label).toBe('500 m')

    const desktopOk = fitScaleBar(160, '500 km', 280)
    expect(desktopOk).toEqual({ length: 160, label: '500 km' })
  })

  it('keeps scale bar inside a 374px mobile export frame without clipping or dominating the width', () => {
    const map = makeMockMap({ width: 374, height: 249, scaleWidth: 196, scaleLabel: '2000 km', creditHeight: 14 })
    const groups = figureChrome(map, {
      enabled: true,
      showNeatline: true,
      includeScaleBar: true,
      includeAttribution: true,
      includeNorthArrow: true,
      showCoordinates: true,
      panelBadge: 'A',
      title: 'Mechanitis polymnia',
      uiScale: 1,
    }, false)

    const scaleGroup = groups.find(g => g.id === 'scale-bar')
    expect(scaleGroup).toBeTruthy()
    const barRect = scaleGroup.marks[1].attrs
    expect(barRect.width).toBeLessThanOrEqual(374 * 0.36 + 1)
    expect(barRect.x).toBeGreaterThan(0)
    expect(barRect.x + barRect.width).toBeLessThan(374)
    expect(scaleGroup.marks[4].text).toBe('1000 km')
  })

  it('keeps right-edge graticule labels clear of the density colorbar in Heatmap/Hex export mode', () => {
    const map = makeMockMap({ width: 640, height: 426, scaleWidth: 140, scaleLabel: '500 km', creditHeight: 16, densityHeight: 62 })
    const groups = figureChrome(map, {
      enabled: true,
      showNeatline: true,
      showCoordinates: true,
      includeLegend: true,
      includeScaleBar: true,
      includeAttribution: true,
      includeNorthArrow: true,
      uiScale: 1,
    }, false)

    const grat = groups.find(g => g.id === 'graticule')
    expect(grat).toBeTruthy()
    const rightLabels = grat.marks.filter(m => m.tag === 'text' && m.attrs['text-anchor'] === 'end')
    const densityTopY = 426 - (76 + 62 + 10)
    for (const label of rightLabels) {
      expect(label.attrs.y).toBeLessThan(densityTopY + 4)
    }
  })

  it('uses opposite-edge fallback or skips graticule labels colliding with rendered map data while preserving ticks and print-legible typography', () => {
    const map = makeMockMap({ width: 640, height: 426, scaleWidth: 140, scaleLabel: '500 km', creditHeight: 16, bounds: [-85, -20, -45, 10] })
    // Mock rendered data features colliding at both top and bottom near 70°W (x = 240)
    map.getLayer = (id) => (id === 'heatmap-hex-fill' ? { id } : null)
    map.queryRenderedFeatures = (bbox) => {
      const [[x0, y0], [x1, y1]] = bbox
      if (x0 <= 255 && x1 >= 225 && (y0 <= 40 || y1 >= 386)) {
        return [{ layer: { id: 'heatmap-hex-fill' } }]
      }
      return []
    }
    const groups = figureChrome(map, {
      enabled: true,
      showNeatline: true,
      showCoordinates: true,
      includeScaleBar: true,
      includeAttribution: true,
      includeNorthArrow: true,
      title: 'Ithomiini density',
      uiScale: 1,
    }, false)

    const grat = groups.find(g => g.id === 'graticule')
    const texts = grat.marks.filter(m => m.tag === 'text')
    // 70°W collides on both top and bottom -> label skipped, tick retained
    expect(texts.some(t => t.text === '70°W')).toBe(false)
    expect(grat.marks.filter(m => m.tag === 'polyline').length).toBeGreaterThanOrEqual(4)
    // Print-legible font sizes (>= 12.5 units in desktop preview -> >= 6.09 pt at 180 mm @ 300 DPI)
    for (const t of texts) {
      expect(Number(t.attrs['font-size'])).toBeGreaterThanOrEqual(12.5)
    }
    const scale = groups.find(g => g.id === 'scale-bar')
    const scaleTexts = scale.marks.filter(m => m.tag === 'text')
    expect(Number(scaleTexts[0].attrs['font-size'])).toBeGreaterThanOrEqual(12.5)
    const north = groups.find(g => g.id === 'north-arrow')
    const northText = north.marks.find(m => m.tag === 'text')
    expect(Number(northText.attrs['font-size'])).toBeGreaterThanOrEqual(12.5)
  })

  it('shifts publication title horizontally clear of top-center pie/data markers without overlapping badge or north arrow', () => {
    const map = makeMockMap({ width: 1048, height: 699, scaleWidth: 160, scaleLabel: '500 km', creditHeight: 16, bounds: [-85, -10, -60, 6] })
    // Simulate a top-center pie marker at (497, 15), r=12 (like export_publication_pies)
    const pie = { x: 497, y: 15, r: 12 }
    map.getLayer = (id) => (id === 'points-layer' ? { id } : null)
    map.queryRenderedFeatures = (bbox) => {
      const [[x0, y0], [x1, y1]] = bbox
      if (pie.x + pie.r >= x0 && pie.x - pie.r <= x1 && pie.y + pie.r >= y0 && pie.y - pie.r <= y1) {
        return [{ layer: { id: 'points-layer' } }]
      }
      return []
    }
    const groups = figureChrome(map, {
      enabled: true,
      showNeatline: true,
      showCoordinates: true,
      includeScaleBar: true,
      includeAttribution: true,
      includeNorthArrow: true,
      panelBadge: 'A',
      title: 'Mechanitis polymnia',
      uiScale: 1,
    }, false)

    const titleGroup = groups.find(g => g.id === 'figure-title')
    expect(titleGroup).toBeTruthy()
    const bg = titleGroup.marks.find(m => m.tag === 'rect').attrs
    // Title box must NOT overlap the top-center pie marker
    const overlapsPie = pie.x + pie.r >= bg.x && pie.x - pie.r <= bg.x + bg.width && pie.y + pie.r >= bg.y && pie.y - pie.r <= bg.y + bg.height
    expect(overlapsPie).toBe(false)
    // Title stays safely inside the corridor between panel badge (right <= 42) and north arrow (left >= 996)
    expect(bg.x).toBeGreaterThanOrEqual(44)
    expect(bg.x + bg.width).toBeLessThanOrEqual(994)
  })
})
