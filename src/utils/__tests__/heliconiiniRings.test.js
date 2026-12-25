// Colours, legend and figure exports with the rings of both tribes, on the published ring list.
import { readFileSync } from 'node:fs'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useDataStore } from '../../stores/data'
import { useDatasetStore } from '../../stores/datasetStore'
import { useLegendBaseData } from '../../components/Legend/useLegendItemData'
import { MAX_CATEGORY_COLORS, OTHER_COLOR, planColors } from '../colorPlan'
import { DYNAMIC_COLORS } from '../constants'
import { legendRows } from '../exportMetadata'
import { generateRangePolygons } from '../rangePolygons'
import { resolvePointFeatures } from '../rExport/snapshot'

const tribes = JSON.parse(readFileSync('public/data/data_manifest.json', 'utf8')).ring_tribes
const rings = Object.keys(tribes)
const record = (mimicry_ring, id, tribe = tribes[mimicry_ring]?.[0]) =>
  ({ id: `${id}`, mimicry_ring, tribe, scientific_name: `Species ${id}`, source: 'Sanger Institute', lat: 0, lng: -77 })
const features = records => records.map(properties =>
  ({ type: 'Feature', geometry: { type: 'Point', coordinates: [-77, 0] }, properties }))
const plan = records => planColors(features(records), { attribute: 'mimicry_ring' })

describe('colour by mimicry ring', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('takes all 71 rings: the ten largest in colour, the rest grey', () => {
    const all = plan(rings.flatMap((ring, i) => Array.from({ length: i + 1 }, (_, n) => record(ring, `${i}-${n}`))))
    expect(all.groups).toHaveLength(71)
    expect(all.missing).toBe(0)
    expect(all.colored.map(group => group.color)).toEqual(DYNAMIC_COLORS.slice(0, MAX_CATEGORY_COLORS))
    expect(all.otherGroupCount).toBe(61)
  })

  it('gives Ithomiini rings the same colours as before when only Ithomiini are shown', () => {
    const ithomiini = [record('Hermias', 1), record('Hermias', 2), record('Agnosia', 3)].map(r => ({ ...r, tribe: 'Ithomiini' }))
    const colors = plan(ithomiini).groups.map(group => [group.label, group.color])
    expect(colors).toEqual([['Hermias', DYNAMIC_COLORS[0]], ['Agnosia', DYNAMIC_COLORS[1]]])
    // Heliconiini records without a ring, all there were before, do not shift them.
    expect(plan([...ithomiini, record('Unknown', 4, 'Heliconiini')]).groups.map(group => [group.label, group.color])).toEqual(colors)
  })

  it('reaches the legend and the figure exports as one ring per name', () => {
    useDatasetStore().allFeatures = [
      record('Phyllis', 1), record('Phyllis', 2), record('Phyllis', 3),
      record('Hermias', 4, 'Ithomiini'), record('Hermias', 5, 'Heliconiini'),
      { ...record('Sex-dependent', 6, 'Heliconiini'), mimicry_ring_male: 'Eurimedia', mimicry_ring_female: 'Unknown' },
      record('Unknown', 7, 'Heliconiini'),
    ]
    const store = useDataStore()
    store.setColorBy('mimicry')
    expect(store.activeColorMap).toEqual({
      Phyllis: DYNAMIC_COLORS[0], Hermias: DYNAMIC_COLORS[1], 'Sex-dependent': DYNAMIC_COLORS[2],
    })

    const { itemGroupMap, getGroupsForItem } = useLegendBaseData(store, { effectiveGroupBy: 'tribe' }, { value: false })
    expect([...itemGroupMap.value.Heliconiini].sort()).toEqual(['Hermias', 'Phyllis', 'Sex-dependent'])
    expect(getGroupsForItem('Hermias').sort()).toEqual(['Heliconiini', 'Ithomiini'])
    expect(legendRows(store.colorPlan, 'mimicry').map(row => [row.label, row.records])).toEqual([
      ['Phyllis', 3], ['Hermias', 2], ['Sex-dependent', 1], [expect.stringMatching(/unknown/i), 1],
    ])

    const shown = store.displayGeoJSON.features
    const points = resolvePointFeatures(shown, {
      attribute: 'mimicry_ring', palette: store.activeColorMap, hiddenItems: ['Hermias'], project: ([x, y]) => ({ x, y }),
    })
    expect(points.map(point => [point.properties.mimicry_ring, point.properties.display_color])).toEqual([
      ...Array(3).fill(['Phyllis', DYNAMIC_COLORS[0]]), ['Sex-dependent', DYNAMIC_COLORS[2]], ['Unknown', OTHER_COLOR],
    ])
  })
  it('draws ranges per ring across tribes', () => {
    const at = (lng, lat, ring, tribe) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: { ...record(ring, `${lng}${lat}`, tribe), lng, lat },
    })
    const geo = { type: 'FeatureCollection', features: [
      at(-77, 0, 'Hermias', 'Ithomiini'), at(-76, 0, 'Hermias', 'Heliconiini'), at(-76, 1, 'Hermias', 'Heliconiini'),
      at(-70, 0, 'Phyllis'), at(-69, 0, 'Phyllis'), at(-69, 1, 'Phyllis'),
    ] }
    const ranges = generateRangePolygons(geo, { ...useDataStore().DEFAULT_RANGE_SETTINGS, method: 'hulls', minPoints: 3, groupBy: 'mimicry' },
      { Hermias: '#111111', Phyllis: '#222222' })
    expect(new Set(JSON.stringify(ranges).match(/Hermias|Phyllis/g))).toEqual(new Set(['Hermias', 'Phyllis']))
  })
})
