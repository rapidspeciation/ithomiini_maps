import { test, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: 'light', locale: 'en-US' })
test.skip(({ isMobile }) => isMobile, 'Hybrid SVG export alignment tests run on desktop viewport.')

const SYNTHETIC_LIGHT_STYLE = (extraLayers = [], extraSources = {}, bgColor = '#d8e0e8') => ({
  version: 8,
  glyphs: 'https://tiles.basemaps.cartocdn.com/v/20261118-01/fonts/{fontstack}/{range}.pbf',
  sources: {
    credits: {
      type: 'geojson',
      attribution: 'Test Hybrid Basemap',
      data: { type: 'FeatureCollection', features: [] },
    },
    ...extraSources,
  },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': bgColor } },
    { id: 'credits', source: 'credits', type: 'fill' },
    ...extraLayers,
  ],
})

const SYNTHETIC_DARK_STYLE = {
  version: 8,
  glyphs: 'https://tiles.basemaps.cartocdn.com/v/20261118-01/fonts/{fontstack}/{range}.pbf',
  sources: {
    credits: {
      type: 'geojson',
      attribution: 'Test Dark Basemap',
      data: { type: 'FeatureCollection', features: [] },
    },
  },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#111827' } },
    { id: 'credits', source: 'credits', type: 'fill' },
  ],
}

async function bootAppWithStyle(page, lightStyle = SYNTHETIC_LIGHT_STYLE(), darkStyle = SYNTHETIC_DARK_STYLE) {
  await page.route('https://basemaps.cartocdn.com/gl/positron-gl-style/style.json', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(lightStyle) })
  )
  await page.route('https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(darkStyle) })
  )
  await page.goto('./?style=light')
  await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__?._instance?.setupState?.mapRef)
  await page.waitForFunction(() => {
    const store = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('data')
    return store && !store.loading && store.allFeatures.length > 0
  })
  await page.evaluate(() => {
    const app = document.querySelector('#app').__vue_app__
    window.testApp = app._instance.setupState
    window.testStores = Object.fromEntries(app.config.globalProperties.$pinia._s)
  })
  await page.waitForFunction(() => window.testApp.mapRef.loaded() && !window.testApp.mapRef.isMoving())
}

async function waitMapSettled(page, extraMs = 150) {
  await page.waitForTimeout(extraMs)
  await page.waitForFunction(() => window.testApp.mapRef.loaded() && !window.testApp.mapRef.isMoving())
  await page.evaluate(async () => {
    await window.testApp.mapEngineRef?.waitForVisualReady?.()
  })
}

function makeFixtureRecord(id, lng, lat, species, subspecies, locality = 'Test Site') {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lng, lat] },
    properties: {
      id,
      scientific_name: species,
      genus: species.split(' ')[0],
      species: species.split(' ')[1] || 'sp',
      subspecies,
      family: 'Nymphalidae',
      tribe: 'Ithomiini',
      mimicry_ring: 'Tiger',
      sequencing_status: 'Sequenced',
      source: 'Sanger Institute',
      country: 'Ecuador',
      collection_location: locality,
      lat,
      lng,
      sex: 'female',
    },
  }
}

function assertIllustratorSafeSvg(svg) {
  expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
  expect(svg).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"')
  expect(svg).not.toContain('rgba(')
  expect(svg).not.toContain('rgb(')
  expect(svg).not.toContain('var(--')
  expect(svg).not.toContain('<foreignObject')
  expect(svg).not.toContain('paint-order')
  expect(svg).not.toContain('dominant-baseline')
  const imageTags = [...svg.matchAll(/<image\b[^>]*>/g)].map(m => m[0])
  expect(imageTags.length).toBeGreaterThanOrEqual(1)
  for (const tag of imageTags) {
    expect(tag).toContain('xlink:href="data:image/png;base64,')
    expect(tag).not.toMatch(/\shref=/)
  }
}

test('1. Basemap cleanliness and zero label pop-in at matched pixelRatio', async ({ page }) => {
  test.setTimeout(90000)
  // Place a basemap text label right next to (colliding with) our occurrence marker
  // and another basemap label far away. With 0-opacity hiding, the colliding basemap
  // label stays suppressed (no pop-in!) while the overlay pixels vanish cleanly.
  const styleWithBasemapLabels = SYNTHETIC_LIGHT_STYLE(
    [
      {
        id: 'basemap-places',
        type: 'symbol',
        source: 'basemap-places-src',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Open Sans Bold'],
          'text-size': 16,
          'text-allow-overlap': false,
          'text-ignore-placement': false,
        },
        paint: { 'text-color': '#cc0000' },
      },
    ],
    {
      'basemap-places-src': {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: [
            { type: 'Feature', geometry: { type: 'Point', coordinates: [-77.0, -1.0] }, properties: { name: 'COLLIDING TOWN' } },
            { type: 'Feature', geometry: { type: 'Point', coordinates: [-75.2, -1.0] }, properties: { name: 'CLEAR TOWN' } },
          ],
        },
      },
    }
  )

  await bootAppWithStyle(page, styleWithBasemapLabels)

  const metrics = await page.evaluate(async () => {
    const store = window.testStores.data
    const map = window.testApp.mapRef
    const rec = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-77.0, -1.0] },
      properties: {
        id: 'm1',
        scientific_name: 'Tithorea harmonia',
        genus: 'Tithorea',
        species: 'harmonia',
        subspecies: 'harmonia',
        sequencing_status: 'Sequenced',
        source: 'Sanger Institute',
        country: 'Ecuador',
        collection_location: 'Test',
        lat: -1.0,
        lng: -77.0,
      },
    }
    store.allFeatures = [rec.properties]
    store.visualizationMode = 'points'
    store.mapStyle.pointSize = 18
    store.mapStyle.borderWidth = 2
    store.exportSettings.enabled = false
    store.exportSettings.dpi = 100 * window.devicePixelRatio
    // Wait past the 50 ms addDataLayer debounce + fitBoundsToData trigger, then lock camera
    await new Promise(r => setTimeout(r, 150))
    map.jumpTo({ center: [-76.1, -1.0], zoom: 7.5, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 300))
    await window.testApp.mapEngineRef.waitForVisualReady()

    // Capture live reference frame at pixelRatio = 1
    const liveDataUrl = map.getCanvas().toDataURL('image/png')
    const markerPt = map.project([-77.0, -1.0])
    const clearPt = map.project([-75.2, -1.0])

    const { svg, stats } = await window.testApp.exportHybridSvg()
    const match = svg.match(/<g id="basemap"[^>]*>\s*<image[^>]*xlink:href="(data:image\/png;base64,[^"]+)"/)
    const basemapDataUrl = match?.[1] || ''

    const loadImgData = async (url) => {
      const img = new Image()
      img.src = url
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      return ctx.getImageData(0, 0, img.width, img.height)
    }

    const live = await loadImgData(liveDataUrl)
    const base = await loadImgData(basemapDataUrl)
    const scaleX = base.width / stats.width
    const scaleY = base.height / stats.height

    // Check 1: around markerPt, basemap must be pure #d8e0e8 (no leaked marker AND no popped-in red COLLIDING TOWN!)
    let nonBgAtMarker = 0
    const mx = Math.round(markerPt.x * scaleX)
    const my = Math.round(markerPt.y * scaleY)
    const rad = Math.round(28 * scaleX)
    for (let y = my - rad; y <= my + rad; y++) {
      for (let x = mx - rad; x <= mx + rad; x++) {
        if (x < 0 || y < 0 || x >= base.width || y >= base.height) continue
        const i = (y * base.width + x) * 4
        const diff = Math.abs(base.data[i] - 0xd8) + Math.abs(base.data[i + 1] - 0xe0) + Math.abs(base.data[i + 2] - 0xe8)
        if (diff > 6) nonBgAtMarker++
      }
    }

    // Check 2: around clearPt (away from overlay), basemap must match live canvas identically (CLEAR TOWN intact!)
    let diffAtClear = 0
    let redPixelsAtClear = 0
    const cx = Math.round(clearPt.x * scaleX)
    const cy = Math.round(clearPt.y * scaleY)
    const cw = Math.round(60 * scaleX)
    const ch = Math.round(25 * scaleY)
    for (let y = cy - ch; y <= cy + ch; y++) {
      for (let x = cx - cw; x <= cx + cw; x++) {
        if (x < 0 || y < 0 || x >= base.width || y >= base.height) continue
        const i = (y * base.width + x) * 4
        if (Math.abs(base.data[i] - live.data[i]) + Math.abs(base.data[i + 1] - live.data[i + 1]) + Math.abs(base.data[i + 2] - live.data[i + 2]) > 6) {
          diffAtClear++
        }
        if (base.data[i] > 170 && base.data[i + 1] < 80 && base.data[i + 2] < 80) redPixelsAtClear++
      }
    }

    return {
      svg,
      stats,
      nonBgAtMarker,
      diffAtClear,
      redPixelsAtClear,
    }
  })

  assertIllustratorSafeSvg(metrics.svg)
  expect(metrics.nonBgAtMarker).toBe(0)
  expect(metrics.diffAtClear).toBe(0)
  expect(metrics.redPixelsAtClear).toBeGreaterThan(20)
})

test('2. Exact pixel-alignment and IoU across shapes, 70/20/10 pie, halo, bearing, clusters+rings, ranges+points, host plants, locality labels, overzoomed SDM, wrapped world, and chrome', async ({ page }) => {
  test.setTimeout(120000)
  await bootAppWithStyle(page)

  // Install deterministic measurement helper inside browser context (normalized to CSS pixels)
  await page.evaluate(() => {
    window.__measureAlignment = async ({ svg, liveDataUrl, width, height, bgHex = [0xd8, 0xe0, 0xe8] }) => {
      const decodeToCanvas = async (src, w, h) => {
        const img = new Image()
        img.src = src
        await img.decode()
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        const ctx = c.getContext('2d')
        ctx.drawImage(img, 0, 0, w, h)
        return ctx.getImageData(0, 0, w, h)
      }

      const dpr = window.devicePixelRatio || 1
      const w = Math.round(width * dpr)
      const h = Math.round(height * dpr)
      const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
      const svgUrl = URL.createObjectURL(svgBlob)
      try {
        const live = await decodeToCanvas(liveDataUrl, w, h)
        const rendered = await decodeToCanvas(svgUrl, w, h)
        return { live, rendered, w, h, dpr, bgHex }
      } finally {
        URL.revokeObjectURL(svgUrl)
      }
    }

    window.__windowMetrics = (pair, cxCss, cyCss, halfWCss, halfHCss = halfWCss, threshold = 25) => {
      const { live, rendered, w, h, dpr, bgHex } = pair
      const cx = cxCss * dpr
      const cy = cyCss * dpr
      const halfW = halfWCss * dpr
      const halfH = halfHCss * dpr
      const x0 = Math.max(0, Math.floor(cx - halfW))
      const x1 = Math.min(w - 1, Math.ceil(cx + halfW))
      const y0 = Math.max(0, Math.floor(cy - halfH))
      const y1 = Math.min(h - 1, Math.ceil(cy + halfH))

      const isFg = (buf, x, y) => {
        const i = (y * w + x) * 4
        return (Math.abs(buf.data[i] - bgHex[0]) + Math.abs(buf.data[i + 1] - bgHex[1]) + Math.abs(buf.data[i + 2] - bgHex[2])) > threshold
      }

      let liveCount = 0, liveSumX = 0, liveSumY = 0
      let svgCount = 0, svgSumX = 0, svgSumY = 0
      let inter = 0, union = 0
      let liveMinX = Infinity, liveMaxX = -Infinity, liveMinY = Infinity, liveMaxY = -Infinity
      let svgMinX = Infinity, svgMaxX = -Infinity, svgMinY = Infinity, svgMaxY = -Infinity

      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const a = isFg(live, x, y)
          const b = isFg(rendered, x, y)
          if (a) {
            liveCount++; liveSumX += x; liveSumY += y
            if (x < liveMinX) liveMinX = x
            if (x > liveMaxX) liveMaxX = x
            if (y < liveMinY) liveMinY = y
            if (y > liveMaxY) liveMaxY = y
          }
          if (b) {
            svgCount++; svgSumX += x; svgSumY += y
            if (x < svgMinX) svgMinX = x
            if (x > svgMaxX) svgMaxX = x
            if (y < svgMinY) svgMinY = y
            if (y > svgMaxY) svgMaxY = y
          }
          if (a && b) inter++
          if (a || b) union++
        }
      }
      const liveCx = liveCount ? (liveSumX / liveCount) / dpr : NaN
      const liveCy = liveCount ? (liveSumY / liveCount) / dpr : NaN
      const svgCx = svgCount ? (svgSumX / svgCount) / dpr : NaN
      const svgCy = svgCount ? (svgSumY / svgCount) / dpr : NaN
      return {
        liveCount,
        svgCount,
        dx: Number((svgCx - liveCx).toFixed(3)),
        dy: Number((svgCy - liveCy).toFixed(3)),
        maxErr: Number(Math.max(Math.abs(svgCx - liveCx), Math.abs(svgCy - liveCy)).toFixed(3)),
        iou: union ? Number((inter / union).toFixed(4)) : 0,
        bboxErr: Number((Math.max(
          Math.abs(svgMinX - liveMinX),
          Math.abs(svgMaxX - liveMaxX),
          Math.abs(svgMinY - liveMinY),
          Math.abs(svgMaxY - liveMaxY)
        ) / dpr).toFixed(3)),
      }
    }
  })

  // --- 2A. Shapes (circle, square, triangle, rhombus), 70/20/10 pie, light-basemap halo, fractional zoom, bearing 0° & 25° ---
  const fixture2A = [
    makeFixtureRecord('s1', -78.0, -0.5, 'Species Alpha', 'alpha', 'Site Alpha'),
    makeFixtureRecord('s2', -77.0, -0.5, 'Species Beta', 'beta', 'Site Beta'),
    makeFixtureRecord('s3', -76.0, -0.5, 'Species Gamma', 'gamma', 'Site Gamma'),
    makeFixtureRecord('s4', -75.0, -0.5, 'Species Delta', 'delta', 'Site Delta'),
    // 70/20/10 pie at (-76.5, -1.6): 7 Alpha + 2 Beta + 1 Gamma
    ...Array.from({ length: 7 }, (_, i) => makeFixtureRecord(`pA${i}`, -76.5, -1.6, 'Species Alpha', 'alpha', 'Pie Site')),
    ...Array.from({ length: 2 }, (_, i) => makeFixtureRecord(`pB${i}`, -76.5, -1.6, 'Species Beta', 'beta', 'Pie Site')),
    makeFixtureRecord('pC0', -76.5, -1.6, 'Species Gamma', 'gamma', 'Pie Site'),
  ]

  const report2A = await page.evaluate(async (records) => {
    const store = window.testStores.data
    const legendStore = window.testStores.legend
    const planning = window.testStores.planning
    const map = window.testApp.mapRef

    planning.localitySettings.enabled = false
    store.allFeatures = records.map(r => r.properties)
    store.colorBy = 'species'
    store.visualizationMode = 'points'
    store.sizeByIndividuals = false
    store.mapStyle.pointSize = 20
    store.mapStyle.borderWidth = 2
    store.mapStyle.fillOpacity = 1
    store.mapStyle.borderOpacity = 1
    store.exportSettings.enabled = false
    store.exportSettings.dpi = 100 * window.devicePixelRatio
    store.exportSettings.includeLegend = false
    store.exportSettings.includeScaleBar = false
    store.exportSettings.includeAttribution = false
    legendStore.shapeSettings.enabled = true
    legendStore.setGroupShape('Species Alpha', 'circle')
    legendStore.setGroupShape('Species Beta', 'square')
    legendStore.setGroupShape('Species Gamma', 'triangle')
    legendStore.setGroupShape('Species Delta', 'rhombus')
    legendStore.setSpeciesBorderColor('Species Beta', '#dc2626')
    await new Promise(r => setTimeout(r, 150))

    const runAtBearing = async (bearing) => {
      map.jumpTo({ center: [-76.5, -1.05], zoom: 7.35, bearing, pitch: 0 })
      await new Promise(r => setTimeout(r, 250))
      await window.testApp.mapEngineRef.waitForVisualReady()
      const liveDataUrl = map.getCanvas().toDataURL('image/png')
      const { svg, width, height, stats } = await window.testApp.exportHybridSvg()
      const pair = await window.__measureAlignment({ svg, liveDataUrl, width, height })
      const targets = [
        ['circle', [-78.0, -0.5]],
        ['square', [-77.0, -0.5]],
        ['triangle', [-76.0, -0.5]],
        ['rhombus', [-75.0, -0.5]],
        ['pie_70_20_10', [-76.5, -1.6]],
      ]
      const results = {}
      for (const [name, lngLat] of targets) {
        const pt = map.project(lngLat)
        results[name] = window.__windowMetrics(pair, pt.x, pt.y, 32)
      }

      // Per-color wedge verification on the 70/20/10 pie chart (Species Alpha #0072B2, Beta #E69F00, Gamma #009E73)
      const piePt = map.project([-76.5, -1.6])
      const wedgeColors = {
        wedge70_blue: [0x00, 0x72, 0xb2],
        wedge20_orange: [0xe6, 0x9f, 0x00],
        wedge10_green: [0x00, 0x9e, 0x73],
      }
      const pieWedges = {}
      const { live, rendered, w, h, dpr } = pair
      const pcx = piePt.x * dpr
      const pcy = piePt.y * dpr
      const ppad = 28 * dpr
      for (const [wName, rgb] of Object.entries(wedgeColors)) {
        let lc = 0, lsx = 0, lsy = 0, sc = 0, ssx = 0, ssy = 0, inter = 0, union = 0
        const matchColor = (buf, x, y) => {
          const i = (y * w + x) * 4
          return Math.abs(buf.data[i] - rgb[0]) < 45 &&
            Math.abs(buf.data[i + 1] - rgb[1]) < 45 &&
            Math.abs(buf.data[i + 2] - rgb[2]) < 45
        }
        for (let y = Math.max(0, Math.floor(pcy - ppad)); y <= Math.min(h - 1, Math.ceil(pcy + ppad)); y++) {
          for (let x = Math.max(0, Math.floor(pcx - ppad)); x <= Math.min(w - 1, Math.ceil(pcx + ppad)); x++) {
            const a = matchColor(live, x, y)
            const b = matchColor(rendered, x, y)
            if (a) { lc++; lsx += x; lsy += y }
            if (b) { sc++; ssx += x; ssy += y }
            if (a && b) inter++
            if (a || b) union++
          }
        }
        const dx = (ssx / sc - lsx / lc) / dpr
        const dy = (ssy / sc - lsy / lc) / dpr
        pieWedges[wName] = {
          liveCount: lc,
          svgCount: sc,
          dx: Number(dx.toFixed(3)),
          dy: Number(dy.toFixed(3)),
          maxErr: Number(Math.max(Math.abs(dx), Math.abs(dy)).toFixed(3)),
          iou: union ? Number((inter / union).toFixed(4)) : 0,
        }
      }

      return { results, pieWedges, svg, stats }
    }

    const zero = await runAtBearing(0)
    const rotated = await runAtBearing(25)
    return { zero, rotated }
  }, fixture2A)

  assertIllustratorSafeSvg(report2A.zero.svg)
  assertIllustratorSafeSvg(report2A.rotated.svg)
  expect(report2A.zero.svg).not.toContain('id="north-arrow"')
  expect(report2A.rotated.svg).toContain('id="north-arrow"')
  expect(report2A.zero.svg).toContain('id="points-halo"')

  for (const [label, m] of Object.entries(report2A.zero.results)) {
    expect(m.maxErr, `bearing=0 ${label} maxErr=${m.maxErr}`).toBeLessThanOrEqual(0.5)
    expect(m.iou, `bearing=0 ${label} iou=${m.iou}`).toBeGreaterThanOrEqual(0.88)
  }
  for (const [label, m] of Object.entries(report2A.rotated.results)) {
    expect(m.maxErr, `bearing=25 ${label} maxErr=${m.maxErr}`).toBeLessThanOrEqual(0.5)
    expect(m.iou, `bearing=25 ${label} iou=${m.iou}`).toBeGreaterThanOrEqual(0.88)
  }
  for (const [wName, wm] of Object.entries(report2A.zero.pieWedges)) {
    expect(wm.liveCount, `${wName} live pixels`).toBeGreaterThan(50)
    expect(wm.maxErr, `${wName} maxErr=${wm.maxErr}`).toBeLessThanOrEqual(0.5)
    expect(wm.iou, `${wName} iou=${wm.iou}`).toBeGreaterThanOrEqual(0.85)
  }

  // --- 2B. Cluster mode (bubble + outline + count + composition ring ABOVE count) ---
  const clusterRecords = [
    ...Array.from({ length: 14 }, (_, i) => makeFixtureRecord(`cA${i}`, -76.5 + (i % 3) * 0.01, -1.0, 'Species Alpha', 'alpha', 'Cluster A')),
    ...Array.from({ length: 10 }, (_, i) => makeFixtureRecord(`cB${i}`, -76.48 + (i % 3) * 0.01, -1.01, 'Species Beta', 'beta', 'Cluster B')),
  ]
  const report2B = await page.evaluate(async (records) => {
    const store = window.testStores.data
    const map = window.testApp.mapRef
    store.allFeatures = records.map(r => r.properties)
    store.visualizationMode = 'clusters'
    store.clusterSettings.compositionRings = true
    await new Promise(r => setTimeout(r, 150))
    map.jumpTo({ center: [-76.5, -1.0], zoom: 6.5, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 350))
    await window.testApp.mapEngineRef.waitForVisualReady()
    const liveDataUrl = map.getCanvas().toDataURL('image/png')
    const { svg, width, height, stats } = await window.testApp.exportHybridSvg()
    const pair = await window.__measureAlignment({ svg, liveDataUrl, width, height })
    const clusterFeatures = map.queryRenderedFeatures({ layers: ['clusters'] })
    const pt = map.project(clusterFeatures[0].geometry.coordinates)
    const metrics = window.__windowMetrics(pair, pt.x, pt.y, 32)
    const idxClusters = svg.indexOf('id="clusters"')
    const idxCounts = svg.indexOf('id="cluster-counts"')
    const idxRings = svg.indexOf('id="cluster-composition-rings"')
    return { metrics, idxClusters, idxCounts, idxRings, svg, stats }
  }, clusterRecords)

  assertIllustratorSafeSvg(report2B.svg)
  expect(report2B.idxClusters).toBeGreaterThan(0)
  expect(report2B.idxCounts).toBeGreaterThan(report2B.idxClusters)
  expect(report2B.idxRings).toBeGreaterThan(report2B.idxCounts)
  expect(report2B.metrics.maxErr).toBeLessThanOrEqual(0.5)
  expect(report2B.metrics.iou).toBeGreaterThanOrEqual(0.88)

  // --- 2C. Ranges mode (hull polygon + overlapping translucent range points) ---
  const rangeRecords = [
    makeFixtureRecord('r1', -77.5, -0.5, 'Species Alpha', 'alpha', 'R1'),
    makeFixtureRecord('r2', -75.5, -0.5, 'Species Alpha', 'alpha', 'R2'),
    makeFixtureRecord('r3', -76.5, -2.0, 'Species Alpha', 'alpha', 'R3'),
    // Duplicate coordinate to verify NO rounded-pixel deduplication!
    makeFixtureRecord('r4', -76.5, -2.0, 'Species Alpha', 'alpha', 'R3'),
  ]
  const report2C = await page.evaluate(async (records) => {
    const store = window.testStores.data
    const map = window.testApp.mapRef
    store.allFeatures = records.map(r => r.properties)
    store.visualizationMode = 'ranges'
    store.rangeSettings.method = 'hulls'
    store.rangeSettings.groupBy = 'species'
    store.rangeSettings.bufferKm = 15
    store.rangeSettings.minPoints = 3
    store.rangeSettings.opacity = 0.4
    store.rangeSettings.showPoints = true
    await new Promise(r => setTimeout(r, 150))
    map.jumpTo({ center: [-76.5, -1.2], zoom: 7.0, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 300))
    await window.testApp.mapEngineRef.waitForVisualReady()
    const liveDataUrl = map.getCanvas().toDataURL('image/png')
    const { svg, width, height, stats } = await window.testApp.exportHybridSvg()
    const pair = await window.__measureAlignment({ svg, liveDataUrl, width, height })
    const pt = map.project([-76.5, -1.2])
    const hullMetrics = window.__windowMetrics(pair, pt.x, pt.y, 180, 140, 12)
    const parser = new DOMParser()
    const doc = parser.parseFromString(svg, 'image/svg+xml')
    const rangePointCircles = doc.querySelectorAll('#range-points circle').length
    return { hullMetrics, rangePointCircles, stats, svg }
  }, rangeRecords)

  assertIllustratorSafeSvg(report2C.svg)
  // 4 records × (fill circle + outward stroke circle) = 8 circles (duplicate coordinate preserved!)
  expect(report2C.stats.rangePointCount).toBe(4)
  expect(report2C.rangePointCircles).toBe(8)
  expect(report2C.hullMetrics.bboxErr).toBeLessThanOrEqual(1.0)
  expect(report2C.hullMetrics.maxErr).toBeLessThanOrEqual(1.0)

  // --- 2D + 2E + 2F + 2G + 2H: Host plant, Locality label, Overzoomed SDM, Wrapped world, Chrome in preview mode ---
  const reportRest = await page.evaluate(async () => {
    const store = window.testStores.data
    const legendStore = window.testStores.legend
    const planning = window.testStores.planning
    const map = window.testApp.mapRef

    // 2E: Locality label + leader arrow on a single site
    const locRec = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-76.5, -1.0] },
      properties: {
        id: 'loc1',
        scientific_name: 'Tithorea harmonia',
        genus: 'Tithorea',
        species: 'harmonia',
        subspecies: 'harmonia',
        sequencing_status: 'Sequenced',
        source: 'Sanger Institute',
        country: 'Ecuador',
        collection_location: 'Anangu Station',
        lat: -1.0,
        lng: -76.5,
      },
    }
    store.allFeatures = [locRec.properties]
    store.visualizationMode = 'points'
    legendStore.shapeSettings.enabled = false
    store.mapStyle.pointSize = 12
    planning.localitySettings.enabled = true
    planning.localitySettings.mode = 'records'
    planning.localitySettings.minRecords = 1
    await new Promise(r => setTimeout(r, 150))
    map.jumpTo({ center: [-76.5, -1.0], zoom: 7.5, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 350))
    await window.testApp.mapEngineRef.waitForVisualReady()
    const locLive = map.getCanvas().toDataURL('image/png')
    const locExport = await window.testApp.exportHybridSvg()
    const locPair = await window.__measureAlignment({
      svg: locExport.svg, liveDataUrl: locLive, width: locExport.width, height: locExport.height,
    })
    const locDetails = window.testApp.mapEngineRef.getLocalityLabels()
    const locAnchor = map.project([-76.5, -1.0])
    const locMarkerMetrics = window.__windowMetrics(locPair, locAnchor.x, locAnchor.y, 18)
    const locBox = locDetails[0]?.box
    const locTextMetrics = locBox
      ? window.__windowMetrics(locPair, locBox.x + locBox.width / 2, locBox.y + locBox.height / 2, locBox.width / 2 + 8, locBox.height / 2 + 8)
      : null
    planning.localitySettings.enabled = false

    // 2D: Host-plant triangle overlay
    const hostStore = window.testStores.hostPlants
    const hpGeo = {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-76.2, -1.0] },
        properties: { host_taxon_slug: 'solanum-test' },
      }],
    }
    const triCanvas = document.createElement('canvas')
    triCanvas.width = 64
    triCanvas.height = 64
    const tctx = triCanvas.getContext('2d')
    tctx.fillStyle = '#16a34a'
    tctx.strokeStyle = '#ffffff'
    tctx.lineWidth = 4
    tctx.lineCap = 'round'
    tctx.lineJoin = 'round'
    const inner = 52
    const hh = inner * 0.866
    tctx.beginPath()
    tctx.moveTo(32, 32 - hh / 2)
    tctx.lineTo(32 + inner / 2, 32 + hh / 2)
    tctx.lineTo(32 - inner / 2, 32 + hh / 2)
    tctx.closePath()
    tctx.fill()
    tctx.stroke()
    if (!map.hasImage('test-hp-tri')) {
      map.addImage('test-hp-tri', tctx.getImageData(0, 0, 64, 64), { pixelRatio: 2 })
    }
    map.addSource('host-plant-source', { type: 'geojson', data: hpGeo })
    map.addLayer({
      id: 'host-plant-layer',
      type: 'symbol',
      source: 'host-plant-source',
      layout: {
        'icon-image': 'test-hp-tri',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.18, 8, 0.34, 12, 0.5],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-opacity': 1 },
    })
    hostStore.opacity = 1
    map.jumpTo({ center: [-76.2, -1.0], zoom: 12.0, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 250))
    await window.testApp.mapEngineRef.waitForVisualReady()
    const hpLive = map.getCanvas().toDataURL('image/png')
    const hpExport = await window.testApp.exportHybridSvg()
    const hpPair = await window.__measureAlignment({
      svg: hpExport.svg, liveDataUrl: hpLive, width: hpExport.width, height: hpExport.height,
    })
    const hpPt = map.project([-76.2, -1.0])
    const hostPlantMetrics = window.__windowMetrics(hpPair, hpPt.x, hpPt.y, 14)
    map.removeLayer('host-plant-layer')
    map.removeSource('host-plant-source')

    // 2F: Overzoomed SDM overlay (wide continental raster viewed at z = 11 on NW corner at bearing 0° AND far SE corner at bearing 25°!)
    const sdmCanvas = document.createElement('canvas')
    sdmCanvas.width = 64
    sdmCanvas.height = 64
    const sctx = sdmCanvas.getContext('2d')
    sctx.fillStyle = '#e68c00'
    sctx.fillRect(0, 0, 64, 64)
    const sdmUrl = sdmCanvas.toDataURL('image/png')
    const sdmCoords = [[-82, 12], [-50, 12], [-50, -18], [-82, -18]]
    map.addSource('sdm-source-0', { type: 'image', url: sdmUrl, coordinates: sdmCoords })
    map.addLayer({ id: 'sdm-layer-0', type: 'raster', source: 'sdm-source-0', paint: { 'raster-opacity': 0.7, 'raster-fade-duration': 0 } }, 'points-layer')
    map.jumpTo({ center: [-82.0, 12.0], zoom: 11.0, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 300))
    await window.testApp.mapEngineRef.waitForVisualReady()
    const sdmLive = map.getCanvas().toDataURL('image/png')
    const sdmExport = await window.testApp.exportHybridSvg()
    const sdmPair = await window.__measureAlignment({
      svg: sdmExport.svg, liveDataUrl: sdmLive, width: sdmExport.width, height: sdmExport.height,
    })
    const nwPt = map.project([-82.0, 12.0])
    const sdmCornerMetrics = window.__windowMetrics(sdmPair, nwPt.x + 40, nwPt.y + 40, 60, 60, 12)

    // Far/opposite SE corner under bearing=25° at z=11 (~95,000 CSS px from NW origin — tests 8-decimal matrix precision!)
    map.jumpTo({ center: [-50.0, -18.0], zoom: 11.0, bearing: 25, pitch: 0 })
    await new Promise(r => setTimeout(r, 300))
    await window.testApp.mapEngineRef.waitForVisualReady()
    const sdmRotLive = map.getCanvas().toDataURL('image/png')
    const sdmRotExport = await window.testApp.exportHybridSvg()
    const sdmRotPair = await window.__measureAlignment({
      svg: sdmRotExport.svg, liveDataUrl: sdmRotLive, width: sdmRotExport.width, height: sdmRotExport.height,
    })
    const sePt = map.project([-50.0, -18.0])
    const sdmRotatedFarCornerMetrics = window.__windowMetrics(sdmRotPair, sePt.x, sePt.y, 80, 80, 12)
    map.removeLayer('sdm-layer-0')
    map.removeSource('sdm-source-0')

    // 2G: Wrapped-world zoomed-out viewport (world width 512 px at zoom 0, center 180° away -> copies at x≈214 & x≈726!)
    map.setMinZoom(0)
    map.jumpTo({ center: [103.5, -1.0], zoom: 0.0, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 250))
    await window.testApp.mapEngineRef.waitForVisualReady()
    const wrapLive = map.getCanvas().toDataURL('image/png')
    const wrapExport = await window.testApp.exportHybridSvg()
    const wrapPair = await window.__measureAlignment({
      svg: wrapExport.svg, liveDataUrl: wrapLive, width: wrapExport.width, height: wrapExport.height,
    })
    const wrapPtLeft = map.project([-76.5, -1.0])
    const wrapPtRight = map.project([-76.5 + 360, -1.0])
    const wrapLeftMetrics = window.__windowMetrics(wrapPair, wrapPtLeft.x, wrapPtLeft.y, 18)
    const wrapRightMetrics = window.__windowMetrics(wrapPair, wrapPtRight.x, wrapPtRight.y, 18)
    map.setMinZoom(2)

    // 2H: Export preview mode + Chrome boxes (legend, scale-bar, attribution)
    store.exportSettings.enabled = true
    store.exportSettings.aspectRatio = '4:3'
    store.exportSettings.includeLegend = true
    store.exportSettings.includeScaleBar = true
    store.exportSettings.includeAttribution = true
    store.exportSettings.dpi = 100
    map.jumpTo({ center: [-76.5, -1.0], zoom: 7.0, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 350))
    await window.testApp.mapEngineRef.waitForVisualReady()
    const chromeExport = await window.testApp.exportHybridSvg()
    const canvasRect = map.getCanvas().getBoundingClientRect()
    const doc = new DOMParser().parseFromString(chromeExport.svg, 'image/svg+xml')
    const paper = document.querySelector('.figure-paper').getBoundingClientRect()
    const parseRect = (id) => {
      const r = doc.querySelector(`#${id} rect`)
      if (!r) return null
      return {
        x: Number(r.getAttribute('x')),
        y: Number(r.getAttribute('y')),
        width: Number(r.getAttribute('width')),
        height: Number(r.getAttribute('height')),
      }
    }
    const domRect = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return {
        x: r.left - canvasRect.left,
        y: r.top - canvasRect.top,
        width: r.width,
        height: r.height,
      }
    }
    const boxDiff = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.width - b.width), Math.abs(a.height - b.height))
    const chromeDiffs = {
      legend: boxDiff(parseRect('legend'), domRect('.legend-container')),
      scaleBar: boxDiff(parseRect('scale-bar'), domRect('.figure-overlay #scale-bar rect')),
    }
    // The credit is plain text in the paper margin, below the map in both the preview and the SVG.
    const [svgCredit, liveCredit] = [doc, document.querySelector('.figure-overlay')].map(root => {
      const text = root.querySelector('#attribution text')
      return { x: Number(text.getAttribute('x')), y: Number(text.getAttribute('y')), label: text.textContent }
    })
    const figurePaper = {
      viewBox: doc.documentElement.getAttribute('viewBox').split(' ').map(Number),
      paper: [0, 0, paper.width, paper.height],
      shift: doc.querySelector('#figure').getAttribute('transform').match(/[\d.]+/g).map(Number),
      offset: [canvasRect.left - paper.left, canvasRect.top - paper.top],
      svgCredit, liveCredit, mapHeight: canvasRect.height,
    }
    store.exportSettings.enabled = false

    return {
      figurePaper,
      locCount: locDetails.length,
      locMarkerMetrics,
      locTextMetrics,
      locSvg: locExport.svg,
      hostPlantMetrics,
      hpSvg: hpExport.svg,
      sdmCornerMetrics,
      sdmRotatedFarCornerMetrics,
      sdmSvg: sdmExport.svg,
      sdmRotSvg: sdmRotExport.svg,
      wrapMarkerCount: wrapExport.stats.occurrenceMarkerCount,
      wrapLeftMetrics,
      wrapRightMetrics,
      chromeDiffs,
      chromeSvg: chromeExport.svg,
    }
  })

  assertIllustratorSafeSvg(reportRest.locSvg)
  assertIllustratorSafeSvg(reportRest.hpSvg)
  assertIllustratorSafeSvg(reportRest.sdmSvg)
  assertIllustratorSafeSvg(reportRest.sdmRotSvg)
  assertIllustratorSafeSvg(reportRest.chromeSvg)
  expect(reportRest.locCount).toBeGreaterThanOrEqual(1)
  expect(reportRest.locSvg).toContain('id="locality-labels"')
  expect(reportRest.locMarkerMetrics.maxErr).toBeLessThanOrEqual(0.5)
  expect(reportRest.locTextMetrics).not.toBeNull()
  expect(reportRest.locTextMetrics.maxErr).toBeLessThanOrEqual(0.5)
  expect(reportRest.hpSvg).toContain('id="host-plants"')
  expect(reportRest.hostPlantMetrics.maxErr).toBeLessThanOrEqual(0.5)
  expect(reportRest.sdmCornerMetrics.bboxErr).toBeLessThanOrEqual(1.0)
  expect(reportRest.sdmRotatedFarCornerMetrics.bboxErr).toBeLessThanOrEqual(1.0)
  expect(reportRest.sdmRotatedFarCornerMetrics.maxErr).toBeLessThanOrEqual(1.0)
  expect(reportRest.wrapMarkerCount).toBeGreaterThanOrEqual(2)
  expect(reportRest.wrapLeftMetrics.maxErr).toBeLessThanOrEqual(0.5)
  expect(reportRest.wrapRightMetrics.maxErr).toBeLessThanOrEqual(0.5)
  expect(reportRest.chromeDiffs.legend).toBeLessThanOrEqual(0.5)
  expect(reportRest.chromeDiffs.scaleBar).toBeLessThanOrEqual(0.5)
  const { viewBox, paper, shift, offset, svgCredit, liveCredit, mapHeight } = reportRest.figurePaper
  viewBox.forEach((value, i) => expect(value).toBeCloseTo(paper[i], 0))
  shift.forEach((value, i) => expect(value).toBeCloseTo(offset[i], 0))
  expect(svgCredit).toEqual(liveCredit)
  expect(svgCredit.y).toBeGreaterThan(mapHeight)

  // Print measured metrics cleanly for VERIFICATION.md capture
  console.log('HYBRID_SVG_METRICS=' + JSON.stringify({
    bearing0: report2A.zero.results,
    pieWedges: report2A.zero.pieWedges,
    bearing25: report2A.rotated.results,
    cluster: report2B.metrics,
    rangeHull: report2C.hullMetrics,
    hostPlant: reportRest.hostPlantMetrics,
    localityMarker: reportRest.locMarkerMetrics,
    localityText: reportRest.locTextMetrics,
    sdmOverzoomCorner: reportRest.sdmCornerMetrics,
    sdmRotatedFarCorner: reportRest.sdmRotatedFarCornerMetrics,
    wrappedWorldCopies: reportRest.wrapMarkerCount,
    wrappedLeft: reportRest.wrapLeftMetrics,
    wrappedRight: reportRest.wrapRightMetrics,
    chromeDiffs: reportRest.chromeDiffs,
  }))
})

test('3. Failure paths, style replacement recovery, tile warning, and sequential SVG -> PNG -> R exports', async ({ page }) => {
  test.setTimeout(90000)
  await bootAppWithStyle(page)

  const outcome = await page.evaluate(async () => {
    const store = window.testStores.data
    const map = window.testApp.mapRef
    const rec = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-76.5, -1.0] },
      properties: {
        id: 'f1',
        scientific_name: 'Tithorea harmonia',
        genus: 'Tithorea',
        species: 'harmonia',
        subspecies: 'harmonia',
        sequencing_status: 'Sequenced',
        source: 'Sanger Institute',
        country: 'Ecuador',
        collection_location: 'Site F',
        lat: -1.0,
        lng: -76.5,
      },
    }
    store.allFeatures = [rec.properties]
    store.visualizationMode = 'points'
    store.exportSettings.enabled = false
    store.exportSettings.dpi = 100
    await new Promise(r => setTimeout(r, 150))
    map.jumpTo({ center: [-76.5, -1.0], zoom: 7, bearing: 0, pitch: 30 })
    await new Promise(r => setTimeout(r, 200))

    // 3A. Pitched view rejected
    let pitchErr = null
    try {
      await window.testApp.exportHybridSvg()
    } catch (e) {
      pitchErr = e.message
    }

    // Reset pitch to 0
    map.jumpTo({ center: [-76.5, -1.0], zoom: 7, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 200))
    await window.testApp.mapEngineRef.waitForVisualReady()

    // 3B. Simulated tile error surfaced in warnings (injected via canvas.toDataURL wrapper without production test hooks)
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL
    let warnResult
    {
      let fired = false
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        if (!fired && this === map.getCanvas()) {
          fired = true
          map.fire('error', { error: new Error('Simulated tile 503') })
        }
        return origToDataURL.apply(this, args)
      }
      try {
        warnResult = await window.testApp.exportHybridSvg()
      } finally {
        HTMLCanvasElement.prototype.toDataURL = origToDataURL
      }
    }

    // 3C. Forced post-mutation capture error restores pixelRatio, opacities, and pause flag
    const beforeRatio = map.getPixelRatio()
    let forcedErr = null
    {
      let thrown = false
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        if (!thrown && this === map.getCanvas()) {
          thrown = true
          throw new Error('Forced mid-capture error')
        }
        return origToDataURL.apply(this, args)
      }
      try {
        await window.testApp.exportHybridSvg()
      } catch (e) {
        forcedErr = e.message
      } finally {
        HTMLCanvasElement.prototype.toDataURL = origToDataURL
      }
    }
    const afterForced = {
      ratio: map.getPixelRatio(),
      paused: map.__wingsExportPaused || 0,
      pointsOpacity: map.getPaintProperty('points-layer', 'icon-opacity'),
    }

    // 3D. Async scientific layer added mid-capture is rejected by stability check
    let asyncLayerErr = null
    {
      let injected = false
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        const out = origToDataURL.apply(this, args)
        if (!injected && this === map.getCanvas()) {
          injected = true
          const c = document.createElement('canvas')
          c.width = 4; c.height = 4
          map.addSource('sdm-source-async-test', {
            type: 'image', url: c.toDataURL('image/png'),
            coordinates: [[-78, 0], [-75, 0], [-75, -2], [-78, -2]],
          })
          map.addLayer({ id: 'sdm-layer-0', type: 'raster', source: 'sdm-source-async-test' })
        }
        return out
      }
      try {
        await window.testApp.exportHybridSvg()
      } catch (e) {
        asyncLayerErr = e.message
      } finally {
        HTMLCanvasElement.prototype.toDataURL = origToDataURL
        if (map.getLayer('sdm-layer-0')) map.removeLayer('sdm-layer-0')
        if (map.getSource('sdm-source-async-test')) map.removeSource('sdm-source-async-test')
      }
    }

    // 3E. Real mid-capture style replacement (setStyle diff: false) restores global state and preserves replacement style & overlays
    let styleSwapErr = null
    {
      let swapped = false
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        const out = origToDataURL.apply(this, args)
        if (!swapped && this === map.getCanvas()) {
          swapped = true
          const engineSetup = window.testApp.mapEngineRef?.$?.setupState
          engineSetup.selectMapStyle('dark')
        }
        return out
      }
      try {
        await window.testApp.exportHybridSvg()
      } catch (e) {
        styleSwapErr = e.message
      } finally {
        HTMLCanvasElement.prototype.toDataURL = origToDataURL
      }
    }
    // Wait for replacement style ('dark') and its reconstructed data overlays to settle
    await new Promise((resolve) => {
      const check = () => {
        if (map.isStyleLoaded() && map.getLayer('points-layer') && map.getPaintProperty('background', 'background-color') === '#111827') {
          resolve()
        } else {
          setTimeout(check, 50)
        }
      }
      check()
    })
    await window.testApp.mapEngineRef.waitForVisualReady()
    const afterStyleSwap = {
      ratio: map.getPixelRatio(),
      paused: map.__wingsExportPaused || 0,
      bgColor: map.getPaintProperty('background', 'background-color'),
      hasPointsLayer: Boolean(map.getLayer('points-layer')),
      pointsOpacity: map.getPaintProperty('points-layer', 'icon-opacity'),
    }

    // 3F. Sequential SVG -> PNG exports via withMapExport
    const svgOut = await window.testApp.exportHybridSvg()
    const pngOut = await window.testApp.renderMapImage()

    return {
      pitchErr,
      warnings: warnResult.stats.warnings,
      forcedErr,
      beforeRatio,
      afterForced,
      asyncLayerErr,
      styleSwapErr,
      afterStyleSwap,
      svgLen: svgOut.svg.length,
      pngSize: pngOut.blob.size,
    }
  })

  expect(outcome.pitchErr).toContain('Reset map tilt (pitch) to 0°')
  expect(outcome.warnings.some(w => w.includes('tile error'))).toBe(true)
  expect(outcome.forcedErr).toContain('Forced mid-capture error')
  expect(outcome.afterForced.ratio).toBe(outcome.beforeRatio)
  expect(outcome.afterForced.paused).toBe(0)
  expect(outcome.afterForced.pointsOpacity).not.toBe(0)
  expect(outcome.asyncLayerErr).toContain('changed while exporting')
  expect(outcome.styleSwapErr).toContain('changed while exporting')
  expect(outcome.afterStyleSwap.ratio).toBe(outcome.beforeRatio)
  expect(outcome.afterStyleSwap.paused).toBe(0)
  expect(outcome.afterStyleSwap.bgColor).toBe('#111827')
  expect(outcome.afterStyleSwap.hasPointsLayer).toBe(true)
  expect(outcome.afterStyleSwap.pointsOpacity).not.toBe(0)
  expect(outcome.svgLen).toBeGreaterThan(500)
  expect(outcome.pngSize).toBeGreaterThan(1000)
})

test('4. Heatmap transparent pass zero hillshade bleed + real basemap smoke test', async ({ page }) => {
  test.setTimeout(120000)
  const consoleErrors = []
  page.on('pageerror', err => consoleErrors.push(err.message))

  // Part A: Deterministic local hillshade + background style proving zero hillshade bleed in heatmap pass!
  const hillshadeStyle = SYNTHETIC_LIGHT_STYLE(
    [
      {
        id: 'synthetic-hillshade-fill',
        type: 'fill',
        source: 'land-src',
        paint: { 'fill-color': '#cbd5e1', 'fill-opacity': 1 },
      },
      {
        id: 'synthetic-hillshade',
        type: 'hillshade',
        source: 'dem-src',
        paint: { 'hillshade-exaggeration': 0.5 },
      },
    ],
    {
      'land-src': {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: [{
            type: 'Feature',
            geometry: { type: 'Polygon', coordinates: [[[-90, -20], [-40, -20], [-40, 20], [-90, 20], [-90, -20]]] },
            properties: {},
          }],
        },
      },
      'dem-src': {
        type: 'raster-dem',
        tiles: ['https://example.invalid/{z}/{x}/{y}.png'],
        tileSize: 256,
      },
    }
  )
  await page.route('https://example.invalid/**', route => route.abort())
  await bootAppWithStyle(page, hillshadeStyle)

  const heatResult = await page.evaluate(async () => {
    const store = window.testStores.data
    const map = window.testApp.mapRef
    const recs = [
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-76.5, -1.0] }, properties: { id: 'h1', scientific_name: 'Tithorea harmonia', source: 'Sanger Institute', country: 'Ecuador', lat: -1.0, lng: -76.5 } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-76.4, -1.0] }, properties: { id: 'h2', scientific_name: 'Tithorea harmonia', source: 'Sanger Institute', country: 'Ecuador', lat: -1.0, lng: -76.4 } },
    ]
    store.allFeatures = recs.map(r => r.properties)
    store.visualizationMode = 'heatmap'
    store.exportSettings.enabled = false
    store.exportSettings.dpi = 100
    await new Promise(r => setTimeout(r, 150))
    map.jumpTo({ center: [-76.5, -1.0], zoom: 7.0, bearing: 0, pitch: 0 })
    await new Promise(r => setTimeout(r, 300))
    await window.testApp.mapEngineRef.waitForVisualReady()
    const { svg, stats } = await window.testApp.exportHybridSvg()
    const heatMatch = svg.match(/<g id="heatmap-overlay"[^>]*>\s*<image[^>]*xlink:href="(data:image\/png;base64,[^"]+)"/)
    const img = new Image()
    img.src = heatMatch[1]
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const cornerAlpha = ctx.getImageData(4, 4, 1, 1).data[3]
    const centerPt = map.project([-76.5, -1.0])
    const sx = img.width / stats.width
    const sy = img.height / stats.height
    const centerAlpha = ctx.getImageData(Math.round(centerPt.x * sx), Math.round(centerPt.y * sy), 1, 1).data[3]
    const hillshadeVisibilityAfter = map.getLayoutProperty('synthetic-hillshade', 'visibility')
    return { svg, stats, cornerAlpha, centerAlpha, hillshadeVisibilityAfter }
  })

  assertIllustratorSafeSvg(heatResult.svg)
  expect(heatResult.stats.hasHeatmapOverlay).toBe(true)
  expect(heatResult.cornerAlpha).toBe(0)
  expect(heatResult.centerAlpha).toBeGreaterThan(0)
  expect(heatResult.hillshadeVisibilityAfter).toBe('visible')

  // Part B: Real basemap smoke test on live tiles (light, dark, satellite, stadia-terrain)
  await page.unrouteAll()
  await page.goto('./?style=light&sp=Tithorea+harmonia')
  await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__?._instance?.setupState?.mapRef, null, { timeout: 30000 })
  await page.waitForFunction(() => {
    const store = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('data')
    return store && !store.loading && store.allFeatures.length > 0
  }, null, { timeout: 30000 })

  const liveSmoke = await page.evaluate(async () => {
    const app = document.querySelector('#app').__vue_app__
    const testApp = app._instance.setupState
    const store = app.config.globalProperties.$pinia._s.get('data')
    const map = testApp.mapRef
    map.jumpTo({ center: [-76.8, -0.7], zoom: 7, bearing: 0, pitch: 0 })
    store.exportSettings.enabled = false
    store.exportSettings.dpi = 150

    const measureBasemapStdDev = async (svg) => {
      const m = svg.match(/<g id="basemap"[^>]*>\s*<image[^>]*xlink:href="(data:image\/png;base64,[^"]+)"/)
      const img = new Image()
      img.src = m[1]
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const { data, width, height } = ctx.getImageData(0, 0, img.width, img.height)
      let sum = 0, sum2 = 0, n = 0
      for (let y = 0; y < height; y += 4) {
        for (let x = 0; x < width; x += 4) {
          const i = (y * width + x) * 4
          const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
          sum += l; sum2 += l * l; n++
        }
      }
      return Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2))
    }

    const stylesToTest = ['light', 'dark', 'satellite', 'stadia-terrain']
    const results = {}
    for (const styleKey of stylesToTest) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`style timeout for ${styleKey}`)), 20000)
        const done = () => { clearTimeout(timer); map.off('idle', done); resolve() }
        map.on('idle', done)
        const engineSetup = testApp.mapEngineRef?.$?.setupState
        if (engineSetup?.selectMapStyle) engineSetup.selectMapStyle(styleKey)
        else {
          clearTimeout(timer); map.off('idle', done); reject(new Error('selectMapStyle unavailable'))
        }
      })
      await testApp.mapEngineRef.waitForVisualReady()
      const { svg, stats } = await testApp.exportHybridSvg()
      const stdDev = await measureBasemapStdDev(svg)
      let heatmapCornerAlpha = null
      if (styleKey === 'stadia-terrain') {
        store.visualizationMode = 'heatmap'
        await new Promise(r => setTimeout(r, 300))
        await testApp.mapEngineRef.waitForVisualReady()
        const heatOut = await testApp.exportHybridSvg()
        const hm = heatOut.svg.match(/<g id="heatmap-overlay"[^>]*>\s*<image[^>]*xlink:href="(data:image\/png;base64,[^"]+)"/)
        if (!hm) throw new Error('Missing heatmap-overlay image on stadia-terrain')
        const img = new Image()
        img.src = hm[1]
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.width; c.height = img.height
        const ctx = c.getContext('2d')
        ctx.drawImage(img, 0, 0)
        heatmapCornerAlpha = ctx.getImageData(4, 4, 1, 1).data[3]
        store.visualizationMode = 'points'
      }
      results[styleKey] = {
        ok: true,
        basemapWidth: stats.basemapWidth,
        basemapHeight: stats.basemapHeight,
        effectiveScale: Number(stats.effectiveScale.toFixed(2)),
        stdDev: Number(stdDev.toFixed(2)),
        warnings: stats.warnings,
        heatmapCornerAlpha,
      }
    }
    return results
  })

  console.log('LIVE_BASEMAP_SMOKE=' + JSON.stringify(liveSmoke))
  for (const key of ['light', 'dark', 'satellite', 'stadia-terrain']) {
    expect(liveSmoke[key]?.ok, `${key} live basemap capture failed`).toBe(true)
    expect(liveSmoke[key].basemapWidth).toBeLessThanOrEqual(4096)
    expect(liveSmoke[key].basemapHeight).toBeLessThanOrEqual(4096)
    expect(liveSmoke[key].stdDev).toBeGreaterThan(8)
    expect(liveSmoke[key].warnings).toEqual([])
  }
  expect(liveSmoke['stadia-terrain'].heatmapCornerAlpha).toBe(0)
  expect(consoleErrors).toEqual([])
})

test('5. 1-click UI buttons and strict R Export non-regression with SHA-256 checksum verification', async ({ page }) => {
  test.setTimeout(90000)
  await bootAppWithStyle(page)

  // Filter to a compact species for fast deterministic export
  await page.evaluate(() => {
    window.testStores.data.filters.species = ['Mechanitis polymnia']
  })
  await waitMapSettled(page, 250)

  await page.getByRole('button', { name: 'Figure Export' }).click()
  await page.getByRole('button', { name: 'Hybrid SVG', exact: true }).click()
  const download = page.getByRole('button', { name: /Download Figure/ })
  const svgDownloadPromise = page.waitForEvent('download')
  await download.click()
  const svgDownload = await svgDownloadPromise
  expect(svgDownload.suggestedFilename()).toMatch(/^wings_atlas_hybrid_\d+x\d+\.svg$/)
  const svgChunks = []
  for await (const chunk of await svgDownload.createReadStream()) svgChunks.push(chunk)
  const downloadedSvg = Buffer.concat(svgChunks).toString('utf8')
  assertIllustratorSafeSvg(downloadedSvg)

  await page.getByRole('button', { name: 'Close figure export' }).click()
  await page.evaluate(() => { window.testApp.openExport() })
  await page.getByRole('button', { name: /Open Figure Export/ }).click()
  await page.getByRole('button', { name: 'R ZIP', exact: true }).click()
  const rDownloadPromise = page.waitForEvent('download')
  await download.click()
  const rDownload = await rDownloadPromise
  expect(rDownload.suggestedFilename()).toMatch(/\.zip$/)
  const zipChunks = []
  for await (const chunk of await rDownload.createReadStream()) zipChunks.push(chunk)
  const zipBytes = new Uint8Array(Buffer.concat(zipChunks))
  const unpacked = unzipSync(zipBytes)
  const entries = Object.keys(unpacked).sort()
  for (const required of [
    'generate_map.R',
    'basemap.png',
    'data.geojson',
    'records.geojson',
    'view_config.json',
    'legend.json',
    'README.txt',
    'checksums.json',
  ]) {
    expect(entries, `R export ZIP missing ${required}`).toContain(required)
  }

  const checksumsPayload = JSON.parse(Buffer.from(unpacked['checksums.json']).toString('utf8'))
  expect(checksumsPayload.algorithm).toBe('SHA-256')
  const checksumFiles = checksumsPayload.files || {}
  expect(Object.keys(checksumFiles).length).toBeGreaterThanOrEqual(7)
  for (const [filename, expectedHash] of Object.entries(checksumFiles)) {
    expect(unpacked[filename], `checksum entry missing file ${filename}`).toBeDefined()
    const actualHash = createHash('sha256').update(unpacked[filename]).digest('hex')
    expect(actualHash, `SHA-256 mismatch for ${filename}`).toBe(expectedHash)
  }
})
