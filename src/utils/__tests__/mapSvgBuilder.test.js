import { describe, expect, it } from 'vitest'
import { buildHybridSvg } from '../mapSvgBuilder'
import { isOverlayLayerId, roundSdmGeoCornersToTileGrid } from '../mapSvgExport'

const DUMMY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function parseSvgXml(svg) {
  const parser = new DOMParser()
  const doc = parser.parseFromString(svg, 'image/svg+xml')
  const error = doc.querySelector('parsererror')
  return { doc, error }
}

function assertIllustratorSafe(svg) {
  const { doc, error } = parseSvgXml(svg)
  expect(error, `XML parse error: ${error?.textContent}`).toBeNull()
  expect(svg).not.toContain('rgba(')
  expect(svg).not.toContain('rgb(')
  expect(svg).not.toContain('var(--')
  expect(svg).not.toContain('<foreignObject')
  expect(svg).not.toContain('paint-order')
  expect(svg).not.toContain('dominant-baseline')
  // Every <image> must use single-payload xlink:href (never duplicated href)
  const imageTags = [...svg.matchAll(/<image\b[^>]*>/g)].map(m => m[0])
  for (const tag of imageTags) {
    expect(tag).toContain('xlink:href="data:image/png;base64,')
    expect(tag).not.toMatch(/\shref=/)
  }
  return doc
}

describe('mapSvgBuilder', () => {
  it('assembles a valid Illustrator/Inkscape-safe Hybrid SVG across points, pies, halos, borders, host plants, SDM, locality labels, bearing, and chrome', () => {
    const svg = buildHybridSvg({
      width: 800,
      height: 600,
      bearing: 25,
      basemapDataUrl: DUMMY_PNG,
      layerOrder: [
        'sdm-layer-0',
        'country-boundaries-line',
        'points-halo',
        'collection-locality-labels',
        'points-layer',
        'host-plant-layer',
      ],
      sdmLayers: [
        {
          id: 'sdm-layer-0',
          speciesName: 'Tithorea harmonia',
          opacity: 0.7,
          dataUrl: DUMMY_PNG,
          placements: [[[100, 100], [300, 120], [280, 320], [80, 300]]],
        },
      ],
      countryBoundaries: {
        color: '#000000',
        opacity: 0.5,
        width: 1,
        casing: { color: '#0b0f17', opacity: 0.55, width: 2.6 },
        paths: [[[10, 10], [200, 150], [300, 200]]],
      },
      pointsHalo: [
        { x: 200, y: 200, radius: 14, strokeWidth: 1.5, strokeColor: 'rgba(17, 24, 39, 0.8)' },
      ],
      occurrenceMarkers: [
        {
          kind: 'point',
          shape: 'triangle',
          x: 150,
          y: 180,
          halfSize: 12,
          strokeWidth: 2,
          fillColor: '#0072B2',
          strokeColor: '#E69F00',
          fillOpacity: 0.9,
          strokeOpacity: 1,
          individuals: 2,
          sortKey: -2,
        },
        {
          kind: 'pie',
          shape: 'circle',
          merged: true,
          x: 200,
          y: 200,
          radius: 15,
          strokeWidth: 2,
          innerRadius: 10.5,
          innerStrokeWidth: 1.2,
          segments: [
            { color: '#0072B2', fraction: 17 / 24 },
            { color: '#E69F00', fraction: 5 / 24 },
            { color: '#009E73', fraction: 2 / 24 },
          ],
          strokeColor: '#ffffff',
          fillOpacity: 1,
          strokeOpacity: 1,
          individuals: 40,
          sortKey: -40,
        },
        {
          kind: 'point',
          shape: 'square',
          x: 260,
          y: 220,
          halfSize: 11,
          strokeWidth: 2,
          fillColor: '#CC79A7',
          strokeColor: '#111111',
          fillOpacity: 0,
          strokeOpacity: 0,
          individuals: 1,
          sortKey: -1,
        },
      ],
      localityLabels: [
        {
          label: 'Anangu Boca\ndel Rio',
          anchorX: 200,
          anchorY: 200,
          textOffset: [0, -3],
          arrowLength: 30,
          arrowRadius: 12,
          arrowRotation: 180,
          selected: false,
          fontSize: 12,
          textColor: '#1d2b28',
          haloColor: 'rgba(255, 255, 255, 0.92)',
          arrowInkColor: '#1d2b28',
          arrowOutlineColor: '#ffffff',
        },
      ],
      hostPlants: [
        { x: 320, y: 260, halfSize: 6.5, color: '#16a34a', strokeColor: '#ffffff', strokeWidth: 1, opacity: 0.85 },
      ],
      chrome: {
        title: {
          text: 'Tithorea harmonia · Ecuador',
          box: { x: 0, y: 0, width: 800, height: 31 },
          background: 'rgba(255, 255, 255, 0.9)',
          color: '#1f2933',
          fontSize: 20,
          fontWeight: '700',
        },
        legend: {
          visible: true,
          box: { x: 12, y: 400, width: 200, height: 140 },
          background: 'rgba(255, 255, 255, 0.92)',
          border: 'rgba(0, 0, 0, 0.15)',
          rows: [
            {
              type: 'title',
              label: 'SPECIES',
              box: { x: 20, y: 408, width: 184, height: 22 },
              textBox: { x: 20, y: 410, width: 80, height: 16 },
              color: '#1f2933',
              fontSize: 12,
              fontWeight: '700',
              fontStyle: 'normal',
              dividerColor: '#d1d5db',
              dividerWidth: 1,
            },
            {
              type: 'item',
              label: 'Tithorea harmonia',
              box: { x: 20, y: 436, width: 184, height: 20 },
              textBox: { x: 40, y: 438, width: 120, height: 16 },
              color: '#1f2933',
              fontSize: 12,
              fontWeight: '400',
              fontStyle: 'italic',
              count: '42',
              countBox: { x: 170, y: 439, width: 30, height: 14 },
              countColor: '#6b7280',
              countFontSize: 10,
              shapeBox: { x: 22, y: 440, width: 12, height: 12 },
              shapeType: 'triangle',
              shapeColor: '#0072B2',
              shapeStroke: '#E69F00',
              shapeStrokeWidth: 1.5,
            },
          ],
        },
        scaleBar: {
          text: '100 km',
          box: { x: 640, y: 540, width: 140, height: 20 },
          background: 'rgba(255, 255, 255, 0.75)',
          borderColor: '#333333',
          color: '#333333',
          fontSize: 11,
        },
        northArrow: {
          visible: true,
          cx: 770,
          cy: 65,
          radius: 16,
          bearing: 25,
        },
        attribution: {
          text: '© CARTO, © OpenStreetMap contributors',
          box: { x: 560, y: 572, width: 228, height: 18 },
          background: 'rgba(255, 255, 255, 0.75)',
          color: '#333333',
          fontSize: 10,
        },
      },
    })

    const doc = assertIllustratorSafe(svg)
    const rootGroups = [...doc.documentElement.children]
      .filter(el => el.tagName === 'g')
      .map(el => el.getAttribute('id'))
    expect(rootGroups).toEqual([
      'basemap',
      'sdm-overlay',
      'country-boundaries',
      'points-halo',
      'locality-labels',
      'occurrence-markers',
      'host-plants',
      'map-chrome',
    ])

    // Verify occurrence-markers sorted by symbol-sort-key (-individuals): pie (40) before triangle (2)
    const markerKinds = [...doc.querySelectorAll('#occurrence-markers > g')].map(el => el.getAttribute('data-kind'))
    expect(markerKinds).toEqual(['pie', 'point'])

    // The dark edge of a border goes under its line.
    expect([...doc.querySelectorAll('#country-boundaries path')].map(el => el.getAttribute('stroke-width'))).toEqual(['2.6', '1'])

    // Verify outward-stroke halo radius: 14 + 1.5/2 = 14.75
    const haloCircle = doc.querySelector('#points-halo circle')
    expect(Number(haloCircle.getAttribute('r'))).toBeCloseTo(14.75, 2)

    // Verify italicized binomial and right-aligned legend count
    expect(svg).toContain('font-style="italic"')
    expect(svg).toContain('text-anchor="end"')
    expect(doc.querySelector('#north-arrow')).not.toBeNull()
  })

  it('honors dynamic Z-order for clusters: locality labels between clusters and cluster-counts, composition rings on top', () => {
    const svg = buildHybridSvg({
      width: 600,
      height: 400,
      basemapDataUrl: DUMMY_PNG,
      layerOrder: [
        'clusters',
        'collection-locality-labels',
        'cluster-count',
        'cluster-composition-rings',
      ],
      clusters: [
        {
          clusterId: 7,
          x: 300,
          y: 200,
          radius: 20,
          individuals: 75,
          countText: '75',
          darkStrokeWidth: 1.5,
        },
      ],
      localityLabels: [
        {
          label: 'Yasuni',
          anchorX: 300,
          anchorY: 200,
          textOffset: [0, -2.5],
          arrowLength: 28,
          arrowRadius: 16,
          arrowRotation: 180,
          textColor: '#eef2f0',
          haloColor: 'rgba(16, 18, 28, 0.9)',
        },
      ],
      clusterCompositionRings: [
        {
          clusterId: 7,
          x: 300,
          y: 200,
          radius: 20,
          strokeWidth: 5,
          segments: [
            { color: '#0072B2', fraction: 0.6 },
            { color: '#E69F00', fraction: 0.4 },
          ],
        },
      ],
    })

    const doc = assertIllustratorSafe(svg)
    const rootGroups = [...doc.documentElement.children]
      .filter(el => el.tagName === 'g')
      .map(el => el.getAttribute('id'))
    expect(rootGroups).toEqual([
      'basemap',
      'clusters',
      'locality-labels',
      'cluster-counts',
      'cluster-composition-rings',
    ])

    // Dark-basemap cluster outer stroke uses outward radius 20 + 1.5/2 = 20.75
    const clusterCircles = [...doc.querySelectorAll('#clusters circle')]
    expect(clusterCircles.map(c => Number(c.getAttribute('r')))).toEqual([20, 20.75])
  })

  it('renders heatmap and ranges modes with density legend linearGradient and all overlapping range points', () => {
    const heatSvg = buildHybridSvg({
      width: 500,
      height: 400,
      basemapDataUrl: DUMMY_PNG,
      layerOrder: ['heatmap-layer'],
      heatmap: { dataUrl: DUMMY_PNG, opacity: 1 },
      chrome: {
        densityLegend: {
          visible: true,
          box: { x: 10, y: 340, width: 160, height: 48 },
          title: 'Record density',
          titleBox: { x: 18, y: 346, width: 100, height: 14 },
          rampBox: { x: 18, y: 364, width: 140, height: 8 },
          gradientStops: ['rgba(184, 221, 155, 0.45)', '#65b9ac', 'rgba(23, 63, 107, 0.82)'],
          scaleLabels: [
            { text: 'Lower', box: { x: 18, y: 374, width: 30, height: 10 }, align: 'start' },
            { text: 'Higher', box: { x: 128, y: 374, width: 30, height: 10 }, align: 'end' },
          ],
        },
      },
    })
    const heatDoc = assertIllustratorSafe(heatSvg)
    expect(heatDoc.querySelector('#heatmap-overlay image')).not.toBeNull()
    expect(heatDoc.querySelector('linearGradient#density-ramp')).not.toBeNull()

    const rangesSvg = buildHybridSvg({
      width: 500,
      height: 400,
      basemapDataUrl: DUMMY_PNG,
      layerOrder: ['range-fill', 'range-outline', 'range-points'],
      ranges: {
        features: [
          {
            geometryType: 'Polygon',
            coordinates: [[[100, 100], [200, 100], [200, 200], [100, 200], [100, 100]]],
            fillColor: '#0072B2',
            fillOpacity: 0.35,
            strokeColor: '#0072B2',
            strokeWidth: 0.8,
            strokeOpacity: 0.245,
          },
        ],
      },
      // Two overlapping translucent points at the exact same coordinate must BOTH be preserved
      rangePoints: [
        { x: 150, y: 150, radius: 4, fillColor: '#0072B2', fillOpacity: 0.5, strokeColor: '#ffffff', strokeWidth: 0.5, strokeOpacity: 0.3 },
        { x: 150, y: 150, radius: 4, fillColor: '#E69F00', fillOpacity: 0.5, strokeColor: '#ffffff', strokeWidth: 0.5, strokeOpacity: 0.3 },
      ],
    })
    const rangesDoc = assertIllustratorSafe(rangesSvg)
    expect(rangesDoc.querySelector('#range-hulls path').getAttribute('fill-rule')).toBe('evenodd')
    // 2 points × (fill circle + outward stroke circle) = 4 circles
    const ptCircles = [...rangesDoc.querySelectorAll('#range-points circle')]
    expect(ptCircles).toHaveLength(4)
    expect(Number(ptCircles[1].getAttribute('r'))).toBeCloseTo(4.25, 2)
  })

  it('emits 8-decimal affine matrix coefficients for rotated overzoomed SDM rasters (sub-pixel far-corner accuracy)', () => {
    const angle = (25 * Math.PI) / 180
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const extent = 95000
    const tl = [-40000, -30000]
    const tr = [tl[0] + extent * cos, tl[1] + extent * sin]
    const bl = [tl[0] - extent * sin, tl[1] + extent * cos]
    const br = [tl[0] + extent * cos - extent * sin, tl[1] + extent * sin + extent * cos]

    const svg = buildHybridSvg({
      width: 800,
      height: 600,
      bearing: 25,
      basemapDataUrl: DUMMY_PNG,
      layerOrder: ['sdm-layer-0'],
      sdmLayers: [{ id: 'sdm-layer-0', speciesName: 'Tithorea harmonia', opacity: 0.7, dataUrl: DUMMY_PNG, placements: [[tl, tr, br, bl]] }],
    })
    const doc = assertIllustratorSafe(svg)
    const img = doc.querySelector('#sdm-overlay image')
    const transform = img.getAttribute('transform')
    const match = transform.match(/^matrix\(([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)\)$/)
    expect(match).not.toBeNull()
    const [a, b, c, d, e, f] = match.slice(1).map(Number)
    const w = Number(img.getAttribute('width'))
    const h = Number(img.getAttribute('height'))
    const mappedBrX = a * w + c * h + e
    const mappedBrY = b * w + d * h + f
    expect(Math.abs(mappedBrX - br[0])).toBeLessThan(0.05)
    expect(Math.abs(mappedBrY - br[1])).toBeLessThan(0.05)
  })

  it('clips scrolled legend rows to legend-content-clip and omits completely offscreen rows', () => {
    const svg = buildHybridSvg({
      width: 600,
      height: 400,
      basemapDataUrl: DUMMY_PNG,
      layerOrder: [],
      chrome: {
        legend: {
          visible: true,
          box: { x: 10, y: 100, width: 180, height: 100 },
          contentBox: { x: 14, y: 104, width: 172, height: 92 },
          background: '#ffffff',
          border: '#d1d5db',
          rows: [
            {
              type: 'item',
              label: 'Visible species',
              box: { x: 18, y: 110, width: 160, height: 20 },
              textBox: { x: 34, y: 112, width: 120, height: 16 },
              color: '#1f2933',
              fontSize: 12,
            },
            {
              type: 'item',
              label: 'Scrolled off bottom',
              box: { x: 18, y: 220, width: 160, height: 20 },
              textBox: { x: 34, y: 222, width: 120, height: 16 },
              color: '#1f2933',
              fontSize: 12,
            },
          ],
        },
      },
    })
    const doc = assertIllustratorSafe(svg)
    expect(doc.querySelector('clipPath#legend-content-clip')).not.toBeNull()
    expect(doc.querySelector('#legend g[clip-path="url(#legend-content-clip)"]')).not.toBeNull()
    expect(svg).toContain('Visible species')
    expect(svg).not.toContain('Scrolled off bottom')
  })

  it('exports cluster-points-layer as vector circles in exact live Z-order below clusters', () => {
    const svg = buildHybridSvg({
      width: 600,
      height: 400,
      basemapDataUrl: DUMMY_PNG,
      layerOrder: ['cluster-points-layer', 'clusters', 'cluster-count'],
      clusterPoints: [
        { x: 250, y: 190, radius: 4, fillColor: '#0072b2', fillOpacity: 0.8, strokeWidth: 1.5, strokeColor: '#ffffff', strokeOpacity: 0.9 },
      ],
      clusters: [
        { clusterId: 1, x: 300, y: 200, radius: 16, individuals: 24, countText: '24' },
      ],
    })
    const doc = assertIllustratorSafe(svg)
    const ids = [...doc.documentElement.children].filter(el => el.tagName === 'g').map(el => el.getAttribute('id'))
    expect(ids).toEqual(['basemap', 'cluster-points', 'clusters', 'cluster-counts'])
    const circles = [...doc.querySelectorAll('#cluster-points circle')]
    expect(circles).toHaveLength(2)
    expect(Number(circles[0].getAttribute('r'))).toBeCloseTo(4, 2)
    expect(Number(circles[1].getAttribute('r'))).toBeCloseTo(4.75, 2)
  })

  it('rounds SDM corners cleanly on the MapLibre 8192-unit tile grid and classifies overlay IDs', () => {
    const corners = [[-82, 12], [-50, 12], [-50, -18], [-82, -18]]
    const rounded = roundSdmGeoCornersToTileGrid(corners)
    expect(rounded).toHaveLength(4)
    for (let i = 0; i < 4; i++) {
      expect(Math.abs(rounded[i][0] - corners[i][0])).toBeLessThan(0.05)
      expect(Math.abs(rounded[i][1] - corners[i][1])).toBeLessThan(0.05)
    }
    expect(isOverlayLayerId('points-layer')).toBe(true)
    expect(isOverlayLayerId('heatmap-hex-fill')).toBe(true)
    expect(isOverlayLayerId('heatmap-sites-layer')).toBe(true)
    expect(isOverlayLayerId('sdm-layer-0')).toBe(true)
    expect(isOverlayLayerId('host-plant-layer-solanum')).toBe(true)
    expect(isOverlayLayerId('water_name')).toBe(false)
    expect(isOverlayLayerId('hillshade')).toBe(false)
  })

  it('exports heatmap hex grid as native editable vector polygons with 3-tick density legend', () => {
    const svg = buildHybridSvg({
      width: 600,
      height: 400,
      basemapDataUrl: DUMMY_PNG,
      layerOrder: ['heatmap-hex-fill', 'heatmap-hex-outline'],
      ranges: {
        features: [
          {
            geometryType: 'Polygon',
            coordinates: [[[100, 100], [130, 100], [145, 126], [130, 152], [100, 152], [85, 126], [100, 100]]],
            fillColor: '#e31a1c',
            fillOpacity: 0.8,
            strokeColor: '#0f172a',
            strokeWidth: 0.6,
            strokeOpacity: 0.18,
          },
        ],
      },
      chrome: {
        densityLegend: {
          visible: true,
          box: { x: 410, y: 310, width: 176, height: 60 },
          background: '#ffffff',
          border: '#d1d5db',
          color: '#111827',
          title: 'Individuals per hex',
          titleBox: { x: 420, y: 318, width: 140, height: 14 },
          rampBox: { x: 420, y: 338, width: 156, height: 9 },
          rampOpacity: 0.8,
          gradientStops: ['#fed976', '#feb24c', '#fd8d3c', '#fc4e2a', '#e31a1c', '#800026'],
          scaleLabels: [
            { text: '1', box: { x: 420, y: 352, width: 10, height: 12 }, align: 'start' },
            { text: '10', box: { x: 490, y: 352, width: 16, height: 12 }, align: 'middle' },
            { text: '100', box: { x: 552, y: 352, width: 24, height: 12 }, align: 'end' },
          ],
        },
      },
    })
    const doc = assertIllustratorSafe(svg)
    expect(doc.querySelector('#range-hulls path')).not.toBeNull()
    expect(doc.querySelector('#heatmap-overlay')).toBeNull()
    expect(svg).toContain('text-anchor="middle"')
    expect(svg).toContain('>10</text>')
  })
})

it('exports projected ticks, split scale, escaped badge, north and neatline as separate layers', async () => {
  const { figureChrome } = await import('../figureChrome')
  const map = {
    getContainer: () => ({ clientWidth: 800, clientHeight: 600,
      querySelector: () => ({ style: { width: '128px' }, textContent: '500 km' }) }),
    getBearing: () => 0,
    getBounds: () => ({ getWest: () => -90, getEast: () => -50, getSouth: () => -15, getNorth: () => 15 }),
    project: ([lng, lat]) => ({ x: (lng + 90) * 20, y: (15 - lat) * 20 }),
  }
  const figure = figureChrome(map, {
    enabled: true, showNeatline: true, showCoordinates: true, panelBadge: '<A',
    includeNorthArrow: true, includeScaleBar: true, title: 'Mechanitis polymnia',
  }, false)
  const doc = assertIllustratorSafe(buildHybridSvg({
    width: 800, height: 600, output: { width: 2126, height: 1417 }, chrome: { figure },
  }))
  expect(doc.querySelector('svg').getAttribute('width')).toBe('2126')
  const print = assertIllustratorSafe(buildHybridSvg({ width: 800, height: 600, printSize: { width: 180, height: 120 } }))
  expect(print.querySelector('svg').getAttribute('width')).toBe('180mm')
  expect(doc.querySelector('#graticule').textContent).toContain('80°W')
  expect(doc.querySelector('#scale-bar').textContent).toBe('0250500 km')
  expect(doc.querySelector('#scale-bar rect:last-of-type').getAttribute('width')).toBe('64')
  expect(doc.querySelector('#panel-badge').textContent).toBe('<A')
  expect(doc.querySelector('#figure-title text').getAttribute('font-style')).toBe('italic')
  expect(doc.querySelector('#north-arrow text').textContent).toBe('N')
  expect(doc.querySelector('#neatline rect').getAttribute('stroke')).toBe('#1e293b')
})
