// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { ref, shallowRef } from 'vue'
import { useCountryBoundaries } from '../useCountryBoundaries'

afterEach(() => vi.unstubAllGlobals())

function setup() {
  const map = {
    getStyle: vi.fn(() => ({ layers: [] })),
    getLayer: vi.fn(), getSource: vi.fn(),
    addSource: vi.fn(), addLayer: vi.fn(),
  }
  const boundaries = useCountryBoundaries(shallowRef(map), ref('light'))
  boundaries.showBoundaries.value = true
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ type: 'FeatureCollection', features: [] }) })))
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
