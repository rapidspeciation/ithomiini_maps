import { gzipSync, strToU8 } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OFFLINE_STYLES, outsideAmericas } from '../offlineBasemap'
import { topojsonFeatures } from '../topojsonDecode'

const square = (x, y, size = 1) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]
const polygon = (...rings) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings } })
const multi = (...polygons) => ({ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: polygons } })
const collection = (...features) => ({ type: 'FeatureCollection', features })

describe('topojsonFeatures', () => {
  // Two squares side by side. Arc 0 is their shared edge, going up; arcs 1 and 2 close the left and the right one.
  const topology = {
    type: 'Topology',
    transform: { scale: [0.5, 0.25], translate: [-80, -10] },
    arcs: [
      [[2, 0], [0, 4]],
      [[2, 4], [-2, 0], [0, -4], [2, 0]],
      [[2, 4], [2, 0], [0, -4], [-2, 0]],
    ],
    objects: {
      countries: { type: 'GeometryCollection', geometries: [
        { type: 'Polygon', id: 'L', properties: { name: 'Left' }, arcs: [[0, 1]] },
        { type: 'MultiPolygon', properties: { name: 'Both' }, arcs: [[[0, 1]], [[-3, -1]]] },
        { type: 'LineString', arcs: [0, 1] },
        { type: 'MultiLineString', arcs: [[0], [~0]] },
        { type: 'Point', properties: { name: 'Quito' }, coordinates: [4, 8] },
        { type: 'MultiPoint', coordinates: [[0, 0], [4, 4]] },
        { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'LineString', arcs: [~0] }] },
        { type: null },
      ] },
      one: { type: 'Point', coordinates: [2, 4] },
    },
  }
  const [left, both, line, lines, point, points, group, nothing] = topojsonFeatures(topology, 'countries').features

  it('adds up the steps of quantized arcs and joins arcs without repeating the point they share', () => {
    expect(left).toEqual({ type: 'Feature', id: 'L', properties: { name: 'Left' }, geometry: {
      type: 'Polygon', coordinates: [[[-79, -10], [-79, -9], [-80, -9], [-80, -10], [-79, -10]]] } })
    expect(line.geometry).toEqual({ type: 'LineString', coordinates: left.geometry.coordinates[0] })
  })

  it('walks a negative arc backwards without changing the arc for its neighbour', () => {
    expect(both.geometry.coordinates).toEqual([left.geometry.coordinates,
      [[[-79, -10], [-78, -10], [-78, -9], [-79, -9], [-79, -10]]]])
    expect(lines.geometry.coordinates).toEqual([[[-79, -10], [-79, -9]], [[-79, -9], [-79, -10]]])
  })

  it('reads points, nested collections and empty geometries', () => {
    expect(point.geometry).toEqual({ type: 'Point', coordinates: [-78, -8] })
    expect(point.properties.name).toBe('Quito')
    expect(points.geometry.coordinates).toEqual([[-80, -10], [-78, -9]])
    expect(group.geometry.geometries).toEqual([{ type: 'Point', coordinates: [-80, -10] },
      { type: 'LineString', coordinates: [[-79, -9], [-79, -10]] }])
    expect(nothing.geometry).toBeNull()
    expect(topojsonFeatures(topology, 'one').features).toEqual([
      { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-79, -9] } }])
  })

  it('reads a topology that is not quantized, and closes a ring that quantization shrank', () => {
    const plain = { type: 'Topology', arcs: [[[0, 0], [1.5, 0], [0, 0]]], objects: { a: { type: 'Polygon', arcs: [[0]] } } }
    expect(topojsonFeatures(plain, 'a').features[0].geometry.coordinates).toEqual([[[0, 0], [1.5, 0], [0, 0], [0, 0]]])
  })

  it('refuses other files, missing layers and unknown shapes', () => {
    expect(() => topojsonFeatures({ type: 'FeatureCollection' }, 'a')).toThrow('Not a TopoJSON')
    expect(() => topojsonFeatures(topology, 'rivers')).toThrow('rivers')
    expect(() => topojsonFeatures({ type: 'Topology', arcs: [], objects: { a: { type: 'Circle' } } }, 'a')).toThrow('Circle')
  })
})

describe('outsideAmericas', () => {
  it('drops land that both files have, also when it is one part of another country or a slightly different outline', () => {
    const france = [square(2, 46, 6)]
    const guiana = [square(-54.6, 2.1, 3)]
    const world = collection(polygon(square(-80, -4, 5)), multi(france, guiana), polygon(square(20, 0, 9)))
    const americas = collection(polygon(square(-80.05, -4.02, 5)), polygon(square(-54.62, 2.12, 3)))
    const kept = outsideAmericas(world, americas).features
    expect(kept.map(feature => feature.geometry)).toEqual([
      { type: 'MultiPolygon', coordinates: [france] }, polygon(square(20, 0, 9)).geometry])
  })

  it('keeps a neighbour whose box only overlaps', () => {
    const canada = polygon(square(-141, 42, 30))
    const world = collection(canada)
    expect(outsideAmericas(world, collection(polygon(square(-125, 25, 25)))).features).toEqual([canada])
  })
})

describe('offline basemap styles', () => {
  it.each([['offline-light', 'light'], ['offline-dark', 'dark']])('%s needs nothing from another server', key => {
    const style = OFFLINE_STYLES[key]
    expect(style).toMatchObject({ version: 8 })
    expect(style.sprite).toBeUndefined()
    expect(style.glyphs).toBeUndefined()
    for (const source of Object.values(style.sources)) {
      expect(source.type).toBe('geojson')
      expect(source.data).toMatch(/^atlas-offline:\/\//)
    }
    expect(JSON.stringify(style)).not.toMatch(/https?:/)
    expect(style.layers.map(layer => layer.type)).toEqual(['background', 'line', 'fill', 'line', 'line', 'symbol'])
    for (const layer of style.layers.slice(1)) expect(style.sources).toHaveProperty(layer.source)
  })

  it('draws the two themes with different colours over the same layers', () => {
    const { 'offline-light': light, 'offline-dark': dark } = OFFLINE_STYLES
    expect(dark.layers.map(layer => layer.id)).toEqual(light.layers.map(layer => layer.id))
    expect(dark.layers[0].paint).not.toEqual(light.layers[0].paint)
  })

  describe('its sources', () => {
    const land = { type: 'Topology', arcs: [square(-80, -4, 5)], objects: { countries: { type: 'Polygon', arcs: [[0]], properties: { name: 'Ecuador' } } } }
    const world = { type: 'Topology', arcs: [square(-80, -4, 5), square(20, 0, 9)], objects: { countries: { type: 'GeometryCollection',
      geometries: [{ type: 'Polygon', arcs: [[0]] }, { type: 'Polygon', arcs: [[1]] }] } } }
    const detail = { type: 'Topology', arcs: [], objects: {
      graticule: { type: 'GeometryCollection', geometries: [] },
      country_labels: { type: 'Point', coordinates: [-78, -1], properties: { name: 'Ecuador' } } } }
    let read, setOfflineDetail, asked

    beforeEach(async () => {
      asked = []
      const files = { a: land, w: world, n: detail }
      vi.stubGlobal('fetch', vi.fn(async url => {
        asked.push(url)
        if (url.endsWith('data_manifest.json')) {
          return { ok: true, json: async () => ({ basemaps: { americas_offline: { path: 'geo/a' }, world_offline: { path: 'geo/w' }, neotropics_relief: { path: 'geo/n' } } }) }
        }
        if (url.endsWith('gone')) return { ok: false, status: 404 }
        return { ok: true, arrayBuffer: async () => gzipSync(strToU8(JSON.stringify(files[url.at(-1)]))).buffer }
      }))
      vi.resetModules()
      const module = await import('../offlineBasemap')
      setOfflineDetail = module.setOfflineDetail
      module.registerOfflineProtocol({ addProtocol: (name, load) => { read = async key => (await load({ url: `${name}://${key}` })).data } })
    })
    afterEach(() => { vi.unstubAllGlobals() })

    it('hands MapLibre each country once', async () => {
      const { features } = await read('land')
      expect(features.map(feature => feature.properties.name)).toEqual([undefined, 'Ecuador'])
    })

    it('has names and a grid only once the basemap pack is installed, and redraws them then', async () => {
      expect((await read('names')).features).toEqual([])
      expect(asked).toEqual([])
      const setData = vi.fn()
      setOfflineDetail('geo/n', { getSource: () => ({ setData }) })
      expect(setData.mock.calls.flat()).toEqual(['atlas-offline://grid', 'atlas-offline://names'])
      expect((await read('names')).features[0].properties.name).toBe('Ecuador')
      expect((await read('grid')).features).toEqual([])
      expect(asked).toEqual(['/geo/n'])
    })

    it('reads the installed file of an earlier build, another one after an update, and the current one if it is gone', async () => {
      setOfflineDetail('geo/old-n')
      expect((await read('names')).features).toHaveLength(1)
      setOfflineDetail('geo/new-n')
      await read('names')
      expect(asked).toEqual(['/geo/old-n', '/geo/new-n'])
      setOfflineDetail('geo/gone')
      expect((await read('names')).features).toHaveLength(1)
      expect(asked.slice(2)).toEqual(['/geo/gone', '/data/data_manifest.json', '/geo/n'])
    })
  })
})
