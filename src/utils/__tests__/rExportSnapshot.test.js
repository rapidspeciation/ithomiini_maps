import { describe, expect, it } from 'vitest'
import { resolveFigureFeatures, resolveHeatmapHexFeatures, resolvePointFeatures, resolveRangeFeatures, resolveSiteFeatures, screenGeometry, snapshotDensityLegend, snapshotLegend } from '../rExport/snapshot'
import { generateRScript } from '../rExport/rScriptGenerator'

const feature = (properties, coordinates = [-70, -5]) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates }, properties
})
const project = ([lng, lat]) => ({ x: (lng + 80) * 10, y: (lat + 10) * 10 })

describe('R export snapshot', () => {
  const records = [
    feature({ scientific_name: 'A', subspecies: 'A a', sequencing_status: 'Sequenced', mimicry_ring: 'Tiger' }),
    feature({ scientific_name: 'B', subspecies: 'B b', sequencing_status: 'Unknown', mimicry_ring: 'Unknown' }, [-69, -4])
  ]

  it('uses the displayed attribute and legend palette, preserving projected point locations', () => {
    for (const [attribute, palette] of [
      ['scientific_name', { A: '#123456', B: '#6b7280' }],
      ['sequencing_status', { Sequenced: '#123456' }],
      ['mimicry_ring', { Tiger: '#123456' }]
    ]) {
      const out = resolvePointFeatures(records, { attribute, palette, hiddenItems: [], project })
      expect(out).toHaveLength(2)
      expect(out[0].properties.display_color).toBe('#123456')
      expect(out[1].properties.display_color).toBe('#6b7280')
      expect(out[0].properties.screen_x).toBe(100)
      expect(out[0].properties.screen_y).toBe(50)
    }
  })

  it('filters hidden categories before exporting the rendered point source', () => {
    const out = resolvePointFeatures(records, {
      attribute: 'scientific_name', palette: { A: '#123456', B: '#654321' },
      hiddenItems: ['B'], project
    })
    expect(out.map(f => f.properties.scientific_name)).toEqual(['A'])
  })

  it('exports one marker per site with pie slices, size and large sites first', () => {
    const site = (key, coordinates, individuals, segments, fill) => ({
      key, coordinates, individuals, recordCount: individuals, speciesCount: segments.length || 1,
      sizeFactor: 1 + individuals / 100, fill, locality: key, country: 'Ecuador', segments,
      records: [feature({ scientific_name: `Sp ${key}` }, coordinates)],
    })
    const out = resolveSiteFeatures([
      site('small', [-70, -5], 1, [{ key: 'value:a', label: 'a', color: '#111111', count: 1, fraction: 1 }], '#111111'),
      site('big', [-69, -4], 50, [
        { key: 'value:a', label: 'a', color: '#111111', count: 30, fraction: 0.6 },
        { key: 'other', label: 'Other', color: '#6b7280', count: 20, fraction: 0.4 },
      ], null),
    ], { project, shapeFor: () => 'triangle', strokeFor: () => '#ffffff' })
    expect(out.map(f => f.properties.collection_location)).toEqual(['big', 'small'])
    expect(out[0].properties).toMatchObject({
      individuals: 50, display_color: null, display_shape: 'circle', display_size_factor: 1.5,
      display_segments: [{ label: 'a', color: '#111111', fraction: 0.6 }, { label: 'Other', color: '#6b7280', fraction: 0.4 }],
      screen_x: 110, screen_y: 60,
    })
    expect(out[1].properties).toMatchObject({
      display_color: '#111111', display_segments: null, display_label: 'a', display_shape: 'triangle', species: 'Sp small',
    })
  })

  it('exports the markers of a figure exactly as the preview draws them', () => {
    const site = (individuals, locality) => ({ individuals, locality, country: 'Ecuador', records: [feature({ scientific_name: `Sp ${locality}` })] })
    const sites = { a: site(1, 'one'), b: site(8, 'two') }
    const slices = [{ key: 'x', label: 'X', color: '#111111', count: 6, fraction: 2 / 3 }, { key: 'y', label: 'Y', color: '#222222', count: 3, fraction: 1 / 3 }]
    const out = resolveFigureFeatures({ pt: 2, pies: [
      { id: 'a', siteKeys: ['a'], lng: -70, lat: 0, x: 5, y: 6, rPt: 3.5, records: 1, slices: [slices[0]], stroke: '#1e293b', shape: 'circle' },
      { id: 'a+b', siteKeys: ['a', 'b'], lng: -71, lat: 1, x: 50, y: 60, rPt: 4.5, records: 9, slices, stroke: '#1e293b', shape: 'circle' },
    ] }, key => sites[key])
    expect(out.map(({ properties }) => [properties.record_count, properties.display_radius, properties.screen_x, properties.screen_y]))
      .toEqual([[9, 9, 100, 120], [1, 7, 10, 12]])
    expect(out[0].properties).toMatchObject({ collection_location: 'two', individuals: 9, display_site_count: 2, species_count: 2, display_segments: slices.map(({ key, ...slice }) => slice) })
    expect(out[1].properties).toMatchObject({ display_segments: null, display_color: '#111111', display_label: 'X' })
    expect(generateRScript({ title: 't' })).toContain('p$display_radius')
  })

  it('preserves the exact polygon geometry and resolved range colors in screen coordinates', () => {
    const source = [
      feature({ scientific_name: 'A' }, [-70, -5]),
      feature({ scientific_name: 'A' }, [-69, -5]),
      feature({ scientific_name: 'A' }, [-70, -4])
    ]
    const polygons = resolveRangeFeatures({ type: 'FeatureCollection', features: source }, {
      method: 'hulls', groupBy: 'species', bufferKm: 0, minPoints: 3
    }, { A: '#123456' }, project)
    expect(polygons.features).toHaveLength(1)
    expect(polygons.features[0].properties.color).toBe('#0072B2')
    expect(polygons.features[0].geometry.type).toBe('Polygon')
    expect(polygons.features[0].screen_geometry.coordinates[0]).toContainEqual([100, 50])
    expect(screenGeometry({ type: 'Polygon', coordinates: [[[-70, -5], [-69, -5], [-69, -4], [-70, -5]]] }, project))
      .toEqual({ type: 'Polygon', coordinates: [[[100, 50], [110, 50], [110, 60], [100, 50]]] })
  })

  it('exports native editable vector hex polygons with resolved colors for Heatmap Hex Grid', () => {
    const source = [
      feature({ id: 'A1', scientific_name: 'Mechanitis polymnia' }, [-70, -5]),
      feature({ id: 'A2', scientific_name: 'Ithomia salapia' }, [-70, -5]),
      feature({ id: 'B1', scientific_name: 'Tithorea harmonia' }, [-65, -3]),
    ]
    const hexes = resolveHeatmapHexFeatures(
      { type: 'FeatureCollection', features: source },
      { hexSize: 50, metric: 'species', palette: 'viridis' },
      { isDark: false, project }
    )
    expect(hexes.features).toHaveLength(2)
    expect(hexes.features[0].geometry.type).toBe('Polygon')
    expect(hexes.features[0].properties.color).toMatch(/^#[0-9a-f]{6}$/)
    expect(hexes.features[0].screen_geometry.type).toBe('Polygon')
    expect(hexes.features[0].screen_geometry.coordinates[0]).toHaveLength(7)
  })

  it('records rendered font size after the legend preview transform', () => {
    const container = document.createElement('div')
    const legend = document.createElement('div')
    legend.className = 'legend-container'
    const title = document.createElement('div')
    title.className = 'legend-title'
    title.style.fontSize = '12px'
    title.innerHTML = '<span>Species</span>'
    legend.append(title)
    container.append(legend)
    document.body.append(container)
    container.getBoundingClientRect = () => ({ x: 0, y: 0, width: 500, height: 300 })
    Object.defineProperty(legend, 'offsetWidth', { value: 200 })
    legend.getClientRects = () => [{}]
    title.getClientRects = () => [{}]
    title.querySelector('span').getClientRects = () => [{}]
    title.getBoundingClientRect = () => ({ x: 0, y: 0, width: 100, height: 20 })
    title.querySelector('span').getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 20 })
    for (const scale of [0.5, 1.5]) {
      legend.getBoundingClientRect = () => ({ x: 0, y: 0, width: 200 * scale, height: 100 * scale })
      expect(snapshotLegend(container).rows[0].fontSize).toBe(12 * scale)
    }
    container.remove()
  })

  it('captures Other and Unknown legend dots, counts, and top dividers in snapshotLegend', () => {
    const container = document.createElement('div')
    const legend = document.createElement('div')
    legend.className = 'legend-container'
    legend.innerHTML = `
      <div class="legend-title"><span>Species</span></div>
      <div class="legend-item legend-more" style="border-top: 1px solid rgb(200, 200, 200);">
        <span class="more-dot" style="background-color: rgb(148, 163, 184);"></span>
        <span class="legend-label">Other · 142 species</span>
        <span class="more-count">840</span>
      </div>
      <div class="legend-item legend-more">
        <span class="more-dot" style="background-color: rgb(203, 213, 225);"></span>
        <span class="legend-label">Unknown species</span>
        <span class="more-count">12</span>
      </div>
    `
    container.append(legend)
    document.body.append(container)
    container.getBoundingClientRect = () => ({ x: 0, y: 0, width: 500, height: 300 })
    Object.defineProperty(legend, 'offsetWidth', { value: 200 })
    legend.getBoundingClientRect = () => ({ x: 10, y: 10, width: 200, height: 100 })
    for (const el of legend.querySelectorAll('*')) {
      el.getClientRects = () => [{}]
      el.getBoundingClientRect = () => ({ x: 15, y: 20, width: 80, height: 14 })
    }
    const snap = snapshotLegend(container)
    const moreRows = snap.rows.filter(r => r.type === 'more')
    expect(moreRows).toHaveLength(2)
    expect(moreRows[0]).toMatchObject({
      label: 'Other · 142 species',
      count: '840',
      shapeColor: 'rgb(148, 163, 184)',
      shapeType: 'dot',
    })
    expect(moreRows[0].dividerWidth).toBeGreaterThan(0)
    expect(moreRows[1]).toMatchObject({
      label: 'Unknown species',
      count: '12',
      shapeColor: 'rgb(203, 213, 225)',
      shapeType: 'dot',
    })
    container.remove()
  })

  it('snapshots heatmap/hex density colorbars (3-tick ramp and singleton) and emits R colorbar code gated by show_legend', () => {
    const container = document.createElement('div')
    const card = document.createElement('div')
    card.className = 'density-legend'
    card.innerHTML = `
      <strong>Individuals per 50 km hex</strong>
      <div class="density-ramp" style="opacity: 0.85;"></div>
      <div class="density-scale"><span>1</span><span>10</span><span>100</span></div>
    `
    container.append(card)
    document.body.append(container)
    container.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 500 })
    card.getBoundingClientRect = () => ({ x: 580, y: 390, width: 196, height: 64 })
    for (const el of [card, ...card.querySelectorAll('*')]) {
      el.getClientRects = () => [{}]
      el.getBoundingClientRect = () => ({ x: 590, y: 400, width: 170, height: 14 })
    }
    const snap = snapshotDensityLegend(container, {
      mode: 'heatmap',
      heatmapSettings: { style: 'hex', metric: 'individuals', palette: 'auto', hexSize: 50 },
      isDark: false,
      includeLegend: true,
    })
    expect(snap).toMatchObject({
      visible: true,
      title: 'Individuals per 50 km hex',
      hexSizeKm: 50,
    })
    expect(snap.scaleLabels.map(l => l.text)).toEqual(['1', '10', '100'])
    expect(snap.gradientStops.length).toBeGreaterThanOrEqual(3)

    const snapOff = snapshotDensityLegend(container, {
      mode: 'heatmap',
      heatmapSettings: { style: 'hex', metric: 'individuals', palette: 'auto', hexSize: 50 },
      isDark: false,
      includeLegend: false,
    })
    expect(snapOff.visible).toBe(false)

    const rScript = generateRScript(300)
    expect(rScript).toContain('paint_density_legend')
    expect(rScript).toContain('show_legend = TRUE')
    expect(rScript).toContain('if (!SETTINGS$show_legend || is.null(legend$density) || !isTRUE(legend$density$visible))')
    container.remove()
  })
})

it('uses the preview geometry and omits disabled controls from the R snapshot', async () => {
  const { snapshotControls } = await import('../rExport/snapshot')
  const container = document.createElement('div')
  container.className = 'print-dark'
  Object.defineProperties(container, { clientWidth: { value: 700 }, clientHeight: { value: 500 } })
  const map = { getContainer: () => container, getBearing: () => 0 }
  const snapshot = snapshotControls(container, map, { enabled: true, showNeatline: true, panelBadge: 'B', includeAttribution: false })
  expect(snapshot.figure.map(group => group.id)).toEqual(['neatline', 'panel-badge'])
  expect(snapshot.figure[0].marks[0].attrs.stroke).toBe('#f8fafc')
  expect(snapshot.attribution).toBeNull()
  expect(snapshot.scale).toBeNull()
})

it('draws marker rings and border edges as vectors in R, and drops the suitability key with its raster', async () => {
  const script = generateRScript(300)
  const points = script.slice(script.indexOf('paint_points <- function'))
  expect(points.indexOf('style$halo')).toBeGreaterThan(0)
  expect(script).toContain('list(borders$casing, borders)')
  expect(script).toMatch(/group\$id == "suitability-scale" && !SETTINGS\$show_sdm/)
})

it('maps exported tribe filters and sourceManifest keys to consistent display labels without mutating store objects', async () => {
  const { buildExportedManifestMetadata } = await import('../rExport')
  const rawManifest = {
    version: 2,
    sources: {
      'Sanger Institute': { records: 8736, default: true },
      'Dore et al. (2022)': { records: 19271, default: false },
      'GBIF (Museums & other)': { records: 128921, default: false },
    },
    chunks: [
      { id: 'ithomiini_gbif_other_001', source: 'GBIF (Museums & other)', count: 10 },
    ],
  }
  const rawFilters = {
    source: ['Sanger Institute', 'Dore et al. (2022)'],
    tribe: ['Other Sanger taxa', 'Heliconiini', 'Ithomiini'],
  }

  const out = buildExportedManifestMetadata({
    filters: rawFilters,
    sourceManifest: rawManifest,
    loadedSources: new Set(['Sanger Institute', 'Dore et al. (2022)']),
  })

  expect(out.filters.source).toEqual(['Meier Group', 'Doré et al. (2022)'])
  expect(out.filters.tribe).toEqual([
    'Other Meier Group taxa',
    'Heliconiini (s.l., incl. Argynnini)',
    'Ithomiini',
  ])
  expect(out.loadedSources).toEqual(['Meier Group', 'Doré et al. (2022)'])
  expect(Object.keys(out.sourceManifest.sources)).toEqual([
    'Meier Group',
    'Doré et al. (2022)',
    'GBIF (Museums & other)',
  ])
  // Every loadedSource label indexes directly into sourceManifest.sources
  for (const label of out.loadedSources) {
    expect(out.sourceManifest.sources[label]).toBeDefined()
  }
  // Original store manifest & filters are not mutated
  expect(rawManifest.sources['Sanger Institute']).toBeDefined()
  expect(rawFilters.tribe).toEqual(['Other Sanger taxa', 'Heliconiini', 'Ithomiini'])
})

it('sanitizes null-subspecies loader sentinels (e.g. CAM070560) and source labels in R record exports', async () => {
  const { sanitizeExportedRecords } = await import('../rExport')
  const out = sanitizeExportedRecords([
    feature({ id: 'CAM070560', source: 'Sanger Institute', scientific_name: 'Godyris dircenna', subspecies: 'Godyris dircenna' }),
    feature({ id: 'CAM000001', source: 'Sanger Institute', scientific_name: 'Mechanitis polymnia', subspecies: 'casabranca' }),
  ])
  expect(out[0].properties.source).toBe('Meier Group')
  expect(out[0].properties.subspecies).toBeNull()
  expect(out[1].properties.subspecies).toBe('casabranca')
})
