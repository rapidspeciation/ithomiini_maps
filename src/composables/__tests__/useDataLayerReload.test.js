import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useDataStore } from '../../stores/data'
import { useDatasetStore } from '../../stores/datasetStore'
import { useDataLayer } from '../useDataLayer'

const row = id => ({ id, scientific_name: 'Mechanitis polymnia', subspecies: 'x', source: 'Sanger Institute', tribe: 'Ithomiini', lat: -1, lng: -78 })
let loaded, sources, calls, map

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
  loaded = true
  sources = {}
  calls = []
  const layers = {}
  const known = {
    getSource: id => sources[id], getLayer: id => layers[id], isSourceLoaded: () => loaded,
    addSource: (id, source) => {
      calls.push(`add ${id}`)
      sources[id] = { ...source, setData: () => calls.push(`update ${id}`) }
    },
    removeSource: id => { calls.push(`remove ${id}`); delete sources[id] },
    addLayer: layer => { layers[layer.id] = layer },
    removeLayer: id => { delete layers[id] },
  }
  map = ref(new Proxy(known, { get: (target, key) => (key === 'then' ? undefined : target[key] ?? vi.fn()) }))
})
afterEach(() => vi.unstubAllGlobals())

it('updates the points in place, but starts a new source while tiles of the old data still load', () => {
  useDatasetStore().allFeatures = [row('a')]
  const store = useDataStore()
  store.visualizationMode = 'ranges'
  const { addDataLayer } = useDataLayer(map, {})
  const points = () => calls.splice(0).filter(call => call.endsWith('points-source') && !call.includes('cluster'))
  addDataLayer({ skipZoom: true })
  expect(points()).toEqual(['add points-source'])
  addDataLayer({ skipZoom: true })
  expect(points()).toEqual(['update points-source'])
  loaded = false
  addDataLayer({ skipZoom: true })
  expect(points()).toEqual(['remove points-source', 'add points-source'])
})
