import { describe, it, expect } from 'vitest'
import { cutLine, figureChrome, figureColors, figureMetrics, fitScaleBar, frameInsets, hidesOccurrences, placeColorbar, showsLegend, textEm } from '../figureChrome'

function makeMockMap({ width = 374, height = 249, scaleWidth = 190, scaleLabel = '1000 km', creditHeight = 14, bounds = [-85, -20, -45, 10], paper = null, credit = '' } = {}) {
  const [west, south, east, north] = bounds
  const container = {
    clientWidth: width,
    clientHeight: height,
    querySelector(selector) {
      if (selector === '.maplibregl-ctrl-scale') {
        return { style: { width: `${scaleWidth}px` }, textContent: scaleLabel }
      }
      if (selector === '.maplibregl-ctrl-attrib') {
        return creditHeight ? { offsetHeight: creditHeight, textContent: credit } : null
      }
      return null
    },
    offsetLeft: paper?.left ?? 0,
    offsetTop: paper?.top ?? 0,
    closest: () => (paper ? { clientWidth: paper.width, clientHeight: paper.height } : null),
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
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
    expect(scaleGroup.marks.at(-1).text).toBe('1000 km')
  })

})

/** A figure on its paper, with the insets the preview would use. */
function figure(settings, paperWidth, context, dark = false) {
  const all = { enabled: true, aspectRatio: 'two-column', uiScale: 1, showCoordinates: true, showNeatline: true,
    includeScaleBar: true, includeAttribution: true, ...settings }
  const paperHeight = Math.round(paperWidth * ({ 'one-column': 75 / 85, 'half-page': 73 / 88 }[all.aspectRatio] ?? 120 / 180))
  const { left, right, top, bottom } = frameInsets(all, paperWidth)
  const size = { width: paperWidth - left - right, height: paperHeight - top - bottom }
  const map = makeMockMap({ ...size, scaleWidth: size.width * 0.27, scaleLabel: '1000\u00a0km',
    credit: '\u00a9 OpenStreetMap contributors \u00a9 CARTO', paper: { left, top, width: paperWidth, height: paperHeight } })
  const groups = figureChrome(map, all, dark, context)
  const group = id => groups.find(item => item.id === id)
  return { ...size, left, right, top, bottom, groups, group,
    texts: id => group(id).marks.filter(mark => mark.tag === 'text') }
}
const sdm = { suitability: { species: ['Mechanitis polymnia'], opacity: 0.6, showNames: false } }

describe('figure paper', () => {
  it('writes coordinates only below and left of the map, inside the paper', () => {
    const { width, height, left, bottom, texts, group } = figure({}, 970)
    const labels = texts('graticule')
    const longitudes = labels.filter(({ text }) => /[WE]$/.test(text))
    const latitudes = labels.filter(({ text }) => /[NS]$|^0\u00b0$/.test(text))
    expect(longitudes.length).toBeGreaterThan(2)
    expect(latitudes.length).toBeGreaterThan(1)
    expect(longitudes.length + latitudes.length).toBe(labels.length)
    for (const { attrs } of longitudes) {
      expect(attrs.y - attrs['font-size']).toBeGreaterThan(height)
      expect(attrs.y).toBeLessThan(height + bottom)
    }
    for (const { attrs, text } of latitudes) {
      expect(attrs.x).toBeLessThan(0)
      expect(attrs['text-anchor']).toBe('end')
      expect(attrs.x - text.length * 0.6 * attrs['font-size']).toBeGreaterThan(-left)
    }
    // Labels have no boxes; ticks point outwards.
    expect(group('graticule').marks.some(({ tag }) => tag === 'rect')).toBe(false)
    expect(group('neatline').marks[0].attrs.width).toBeLessThanOrEqual(width)
  })

  it('gives each axis of a compact figure at least three ticks', () => {
    for (const aspectRatio of ['one-column', 'half-page']) {
      const labels = figure({ aspectRatio }, 700).texts('graticule').map(({ text }) => text)
      expect(labels.filter(text => /[WE]$/.test(text)).length, aspectRatio).toBeGreaterThanOrEqual(3)
      expect(labels.filter(text => /[NS]$|^0\u00b0$/.test(text)).length, aspectRatio).toBeGreaterThanOrEqual(3)
    }
  })

  it('keeps the credit, title and panel letter off the map, with a top margin only when used', () => {
    const plain = figure({}, 970)
    const titled = figure({ title: 'Mechanitis polymnia', panelBadge: 'A' }, 970)
    expect(titled.top).toBeGreaterThan(plain.top)
    for (const id of ['figure-title', 'panel-badge']) expect(titled.texts(id)[0].attrs.y).toBeLessThan(0)
    expect(titled.texts('figure-title')[0].attrs['font-style']).toBe('italic')
    const credit = plain.texts('attribution')[0].attrs
    expect(credit.y - credit['font-size']).toBeGreaterThan(plain.height)
    expect(credit.y).toBeLessThan(plain.height + plain.bottom)
    expect(credit['text-anchor']).toBe('end')
    expect(frameInsets({ enabled: true, aspectRatio: 'two-column' }, 970)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 })
  })

  it('leaves scripted ?export=1 pictures without margins', () => {
    expect(frameInsets({ enabled: true, scripted: true, showCoordinates: true, includeAttribution: true }, 760))
      .toEqual({ top: 0, right: 0, bottom: 0, left: 0 })
  })

  it('prints the same point sizes at 85 and 180 mm, on a laptop and on a phone', () => {
    const printed = (aspectRatio, mm, paperWidth, uiScale = 1) => {
      const { texts } = figure({ aspectRatio, uiScale }, paperWidth, sdm)
      const points = id => Number(texts(id)[0].attrs['font-size']) / paperWidth * mm / 25.4 * 72
      return ['graticule', 'attribution', 'scale-bar', 'suitability-scale'].map(points)
    }
    for (const sizes of [printed('two-column', 180, 970), printed('two-column', 180, 374), printed('one-column', 85, 825), printed('one-column', 85, 374)]) {
      [7, 6, 7, 7].forEach((pt, i) => expect(sizes[i]).toBeCloseTo(pt, 5))
    }
    // The slider multiplies, but nothing goes below 6 pt.
    expect(printed('one-column', 85, 825, 2)[0]).toBeCloseTo(14, 5)
    for (const size of printed('one-column', 85, 825, 0.5)) expect(size).toBeCloseTo(6, 5)
    expect(figureMetrics({ aspectRatio: 'one-column', uiScale: 0.5 }, 825).text(7) * 85 / 825 / 25.4 * 72).toBeCloseTo(6, 5)
  })

  it('draws a dark-mode scale bar in light ink with an outline and a midpoint', () => {
    for (const dark of [false, true]) {
      const { texts, group } = figure({}, 970, undefined, dark)
      const [, outline, half] = group('scale-bar').marks.map(({ attrs }) => attrs)
      const ink = dark ? '#f8fafc' : '#1e293b'
      expect([outline.stroke, half.fill, texts('scale-bar')[0].attrs.fill]).toEqual([ink, ink, ink])
      expect(outline.fill).not.toBe(ink)
      expect(half.width).toBeCloseTo(outline.width / 2)
      expect(texts('scale-bar').map(({ text }) => text)).toEqual(['0', '500', '1000\u00a0km'])
    }
  })

  it('draws the suitability scale without a legend, and names species the legend does not', () => {
    const { texts, group, width, height } = figure({ includeLegend: false }, 970, { suitability: { ...sdm.suitability, showNames: true } })
    expect(texts('suitability-scale').map(({ text }) => text))
      .toEqual(['Habitat suitability', 'Mechanitis polymnia', '0', '0.5', '1', 'Blank land: <0.05 or', 'outside model area'])
    expect(group('suitability-scale').gradients).toHaveLength(1)
    const box = group('suitability-scale').marks[0].attrs
    expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height).toBe(true)
    expect(figure({ includeSuitability: false }, 970, sdm).group('suitability-scale')).toBeUndefined()
    expect(figure({}, 970).group('suitability-scale')).toBeUndefined()
  })

  it('says that blank land may be outside the model, and keeps the note inside its box at both widths', () => {
    for (const [aspectRatio, mm, paperWidth] of [['two-column', 180, 970], ['one-column', 85, 825], ['one-column', 85, 374]]) {
      const { texts, group } = figure({ aspectRatio }, paperWidth, { suitability: { ...sdm.suitability, fullExtent: false } })
      const notes = texts('suitability-scale').slice(4)
      expect(notes.map(({ text }) => text)).toEqual(['Blank land: <0.05 or', 'outside model area'])
      const box = group('suitability-scale').marks[0].attrs
      for (const { text, attrs } of notes) {
        expect(attrs['font-size'] / paperWidth * mm / 25.4 * 72).toBeGreaterThanOrEqual(6 - 1e-6)
        expect(attrs.y + 0.25 * attrs['font-size']).toBeLessThan(box.y + box.height)
        expect(attrs.x + text.length * 0.55 * attrs['font-size']).toBeLessThan(box.x + box.width)
      }
      if (notes[1]) expect(notes[1].attrs.y - notes[0].attrs.y).toBeGreaterThan(notes[0].attrs['font-size'])
    }
  })

  it('explains core, muted and hatched areas when the full Neotropics are drawn', () => {
    const zones = ['Core (3\u00b0 range)', 'Outside 3\u00b0 (analog climate)']
    const footnote = ['Blank land: <0.05 (analog);', 'all novel hatched']
    for (const [aspectRatio, paperWidth] of [['two-column', 970], ['one-column', 825], ['one-column', 374]]) {
      for (const species of [['Mechanitis polymnia'], ['Mechanitis polymnia', 'Oleria onega']]) {
        const { texts, group } = figure({ aspectRatio }, paperWidth,
          { suitability: { ...sdm.suitability, species, fullExtent: true, novelty: true } })
        const notes = texts('suitability-scale').slice(4)
        const two = species.length > 1
        expect(notes.map(({ text }) => text)).toEqual([...zones,
          ...(two ? ['Novel climate:', 'M. polymnia', 'Novel climate:', 'O. onega'] : ['Novel climate (extrapolation)']), ...footnote])
        const { marks } = group('suitability-scale')
        const box = marks[0].attrs
        for (const { text, attrs } of notes) {
          expect(attrs.y + 0.25 * attrs['font-size']).toBeLessThan(box.y + box.height)
          expect(attrs.x + textEm(text) * attrs['font-size']).toBeLessThan(box.x + box.width)
        }
        const hatch = marks.filter(({ tag }) => tag === 'polyline')
        expect(hatch.length).toBeGreaterThan(4)
        const rows = two ? [notes[2], notes[4]] : [notes[2]]
        const slopes = rows.map(() => new Set())
        for (const { attrs } of hatch) {
          const [[x1, y1], [x2, y2]] = attrs.points.split(' ').map(point => point.split(',').map(Number))
          const row = rows.findIndex(({ attrs: a }) => Math.max(y1, y2) < a.y + 0.1 * a['font-size'] && Math.min(y1, y2) > a.y - a['font-size'])
          expect(row).toBeGreaterThanOrEqual(0)
          expect(Math.min(x1, x2) > box.x && Math.max(x1, x2) < rows[row].attrs.x).toBe(true)
          slopes[row].add((x2 - x1) * (y2 - y1) < 0 ? '/' : '\\')
        }
        expect(slopes.map(set => [...set].sort().join(''))).toEqual(two ? ['/', '\\'] : ['/\\'])
      }
    }
    // Rasters without the flag cannot tell analogous from novel climate.
    const { texts } = figure({}, 970, { suitability: { ...sdm.suitability, fullExtent: true } })
    expect(texts('suitability-scale').slice(4).map(({ text }) => text)).toEqual([zones[0], 'Outside 3\u00b0 range', 'Blank land: <0.05'])
  })

  it('leaves the legend out with the occurrences, in figures only', () => {
    expect(showsLegend({ enabled: true, includeLegend: true })).toBe(true)
    expect(showsLegend({ enabled: true, includeLegend: true, includeOccurrences: false })).toBe(false)
    expect(hidesOccurrences({ enabled: true, scripted: true, includeOccurrences: false })).toBe(false)
    expect(hidesOccurrences({ enabled: false, includeOccurrences: false })).toBe(false)
  })

  it('places the suitability scale on the legend, else in a corner clear of other elements', () => {
    const size = { width: 100, height: 60 }
    const frame = { width: 600, height: 400, margin: 10, gap: 5 }
    const dock = { x: 10, y: 190, width: 140, height: 200 }
    expect(placeColorbar(size, { ...frame, dock })).toEqual({ x: 10, y: 125, width: 140, height: 60 })
    expect(placeColorbar(size, { ...frame, dock: { ...dock, y: 10 } }).y).toBe(215)
    const scaleBar = { x: 440, y: 360, width: 150, height: 30 }
    expect(placeColorbar(size, { ...frame, blocked: [scaleBar], corner: 'bottom-right' })).toMatchObject({ x: 490, y: 295 })
    // A legend as high as the map leaves no room above or below it.
    const beside = placeColorbar(size, { ...frame, dock: { ...dock, y: 10, height: 380 } })
    expect(beside.x).toBeGreaterThan(dock.x + dock.width)
  })
})

describe('grid lines around markers', () => {
  it('cuts a line where circles cover it', () => {
    expect(cutLine([[0, 0], [100, 0]], [])).toEqual([[[0, 0], [100, 0]]])
    expect(cutLine([[0, 0], [100, 0]], [{ x: 50, y: 0, r: 10 }, { x: 65, y: 0, r: 10 }, { x: 20, y: 30, r: 10 }])).toEqual([[[0, 0], [40, 0]], [[75, 0], [100, 0]]])
    expect(cutLine([[0, 0], [100, 0]], [{ x: 0, y: 0, r: 10 }, { x: 100, y: 0, r: 10 }])).toEqual([[[10, 0], [90, 0]]])
    expect(cutLine([[0, 0], [100, 0]], [{ x: 50, y: 0, r: 80 }])).toEqual([])
  })

  it('leaves no grid line inside a marker and keeps every tick and label', () => {
    const map = makeMockMap({ width: 900, height: 600, paper: { left: 40, top: 10, width: 960, height: 640 } })
    map.getCenter = () => ({ lng: -65, lat: -5 })
    const settings = { enabled: true, aspectRatio: 'two-column', uiScale: 1, showCoordinates: true }
    // One marker on a crossing of the grid, one given on the far side of the date line's numbering.
    const pies = [{ lng: -60, lat: 0, rPt: 9 }, { lng: 290, lat: -10, rPt: 6 }]
    const draw = context => figureChrome(map, settings, false, context).find(({ id }) => id === 'graticule').marks
    const pt = figureMetrics(settings, 960).pt
    const interior = marks => marks.filter(({ attrs }) => attrs['stroke-opacity'] === 0.16).map(({ attrs }) => attrs.points.split(' ').map(point => point.split(',').map(Number)))
    const inside = marks => interior(marks).filter(([a, b]) => pies.some(({ lng, lat, rPt }) => {
      const { x, y } = map.project([lng > 180 ? lng - 360 : lng, lat])
      return Array.from({ length: 401 }, (_, i) => i / 400).some(t => Math.hypot(a[0] + (b[0] - a[0]) * t - x, a[1] + (b[1] - a[1]) * t - y) < rPt * pt - 0.05)
    }))
    expect(inside(draw({}))).not.toHaveLength(0)
    expect(inside(draw({ pies }))).toHaveLength(0)
    const rest = marks => marks.filter(({ attrs }) => attrs['stroke-opacity'] !== 0.16)
    expect(rest(draw({ pies }))).toEqual(rest(draw({})))
  })

  it('outlines markers with at least 3:1 on the darkest slice colour', () => {
    const light = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
    for (const dark of [false, true]) {
      const [a, b] = [light(figureColors(dark).outline), light('#0072B2')].sort((p, q) => q - p)
      expect((a + 0.05) / (b + 0.05)).toBeGreaterThanOrEqual(3)
    }
  })
})
