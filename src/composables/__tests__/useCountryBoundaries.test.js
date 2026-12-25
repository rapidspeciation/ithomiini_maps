// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ref, shallowRef } from 'vue'
import { sharedBorders, useCountryBoundaries } from '../useCountryBoundaries'
import { loadOfflineCountries } from '../../utils/offlineBasemap'

const OFFLINE_BORDERS = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { offline: true }, geometry: null }] }
vi.mock('../../utils/offlineBasemap', async importOriginal => ({ ...await importOriginal(), loadOfflineCountries: vi.fn() }))

beforeEach(() => { loadOfflineCountries.mockReset().mockResolvedValue(OFFLINE_BORDERS) })
afterEach(() => vi.unstubAllGlobals())

function setup() {
  const map = {
    getStyle: vi.fn(() => ({ layers: [] })),
    getLayer: vi.fn(), getSource: vi.fn(),
    addSource: vi.fn(), addLayer: vi.fn(),
  }
  const boundaries = useCountryBoundaries(shallowRef(map), ref('light'))
  boundaries.showBoundaries.value = true
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ type: 'FeatureCollection', features: [] }) })))
  return { map, ...boundaries }
}

it('only applies the latest boundary request across a style change', async () => {
  const { map, addBoundariesLayer } = setup()
  await Promise.all([addBoundariesLayer(), addBoundariesLayer()])
  expect(map.addSource).toHaveBeenCalledTimes(1)
  expect(map.addLayer).toHaveBeenCalledTimes(2)
})

it('does not restore borders disabled during the fetch', async () => {
  const { map, addBoundariesLayer, toggleBoundaries } = setup()
  const pending = addBoundariesLayer()
  toggleBoundaries()
  await pending
  expect(map.addSource).not.toHaveBeenCalled()
})

it('waits for the replacement style if the previous fetch finishes mid-switch', async () => {
  const { map, addBoundariesLayer } = setup()
  const pending = addBoundariesLayer()
  map.getStyle.mockReturnValueOnce(undefined)
  await pending
  expect(map.addSource).not.toHaveBeenCalled()
  await addBoundariesLayer()
  expect(map.addSource).toHaveBeenCalledTimes(1)
})

it('draws only borders two countries share in a figure, at the printed width', async () => {
  const square = x => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[x, 0], [x + 1, 0], [x + 1, 1], [x, 1], [x, 0]]] } })
  const data = { type: 'FeatureCollection', features: [square(0), square(1)] }
  expect(sharedBorders(data).features[0].geometry.coordinates).toEqual([[[1, 0], [1, 1]]])

  const { map } = setup()
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => data })))
  let width = 0.95
  const { showBoundaries, addBoundariesLayer } = useCountryBoundaries(shallowRef(map), ref('light'), { figureWidth: () => width })
  showBoundaries.value = true
  await addBoundariesLayer()
  expect(map.addLayer.mock.lastCall[0].paint['line-width']).toBe(0.95)
  expect(map.addSource.mock.lastCall[1].data.features[0].geometry.type).toBe('MultiLineString')
  width = null
  await addBoundariesLayer()
  expect(map.addSource.mock.lastCall[1].data).toEqual(data)
})

it('gives light figure borders a dark edge, and none to dark borders or the live map', async () => {
  const { map } = setup()
  const layers = async (style, width) => {
    map.addLayer.mockClear()
    const { showBoundaries, addBoundariesLayer } = useCountryBoundaries(shallowRef(map), ref(style), { figureWidth: () => width })
    showBoundaries.value = true
    await addBoundariesLayer()
    return map.addLayer.mock.calls.map(([layer]) => layer)
  }
  const [, casing, line] = await layers('dark', 1)
  expect([casing.id, line.id]).toEqual(['country-boundaries-casing', 'country-boundaries-line'])
  expect(casing.paint['line-width']).toBeGreaterThan(line.paint['line-width'])
  expect(line.paint['line-opacity']).toBe(1)
  for (const drawn of [await layers('light', 1), await layers('dark', null)]) {
    expect(drawn.map(({ id }) => id)).not.toContain('country-boundaries-casing')
  }
})

it('reports borders that could not load, and clears the report when they do', async () => {
  const { map, addBoundariesLayer, boundariesFailed } = setup()
  const loads = fetch
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })))
  await addBoundariesLayer()
  expect(boundariesFailed.value).toBe(true)
  expect(map.addSource).not.toHaveBeenCalled()
  vi.stubGlobal('fetch', loads)
  await addBoundariesLayer()
  expect(boundariesFailed.value).toBe(false)
  expect(map.addSource).toHaveBeenCalledOnce()
})

it('does not replace borders the server refused with the coarser offline ones', async () => {
  const { map, addBoundariesLayer, boundariesFailed } = setup()
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })))
  await addBoundariesLayer()
  expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/geo\/countries\.json$/))
  expect(boundariesFailed.value).toBe(true)
  expect(loadOfflineCountries).not.toHaveBeenCalled()
  expect(map.addSource).not.toHaveBeenCalled()
})

it.each([
  ['the browser is offline', false, 0],
  ['the network fails although the browser says it is online', true, 1],
])('draws the offline borders when %s', async (_, onLine, requests) => {
  const { map, addBoundariesLayer, boundariesFailed } = setup()
  vi.stubGlobal('navigator', { onLine })
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
  boundariesFailed.value = true // left by an earlier request
  await addBoundariesLayer()
  expect(fetch).toHaveBeenCalledTimes(requests)
  expect(boundariesFailed.value).toBe(false)
  expect(map.addSource.mock.lastCall[1].data).toEqual(OFFLINE_BORDERS)
})

it('reports the borders when the offline ones are missing too', async () => {
  const { map, addBoundariesLayer, boundariesFailed } = setup()
  vi.stubGlobal('navigator', { onLine: false })
  loadOfflineCountries.mockRejectedValue(new Error('not on this device'))
  await addBoundariesLayer()
  expect(boundariesFailed.value).toBe(true)
  expect(map.addSource).not.toHaveBeenCalled()
})
