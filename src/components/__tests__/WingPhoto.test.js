// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createPinia } from 'pinia'
import { useDatasetStore } from '../../stores/datasetStore'
import { useDataStore } from '../../stores/data'
import { resetWingBoxesForTest } from '../../composables/useWingBoxes'
import { resetColorCalibrationForTest, useColorCalibration } from '../../composables/useColorCalibration'
import { resetGalleryViewOptionsForTest, useGalleryViewOptions } from '../../composables/useGalleryViewOptions'
import { filterIdForKey } from '../../utils/colorCalibration'
import ColorCalibrationDefs from '../ColorCalibrationDefs.vue'
import SpeciesSummary from '../SpeciesSummary.vue'
import PointPopup from '../PointPopup.vue'
import MimicryRingCard from '../MimicryRingCard.vue'
import DataTable from '../DataTable.vue'
import WingPhoto from '../WingPhoto.vue'

const specimen = {
  id: 'CAM071930', image_url: 'https://drive.google.com/uc?id=VENTRAL',
  source: 'Sanger Institute', scientific_name: 'Mechanitis polymnia',
  tribe: 'Ithomiini', genus: 'Mechanitis', lat: -1, lng: -77,
}
const boxes = {
  CAM071930v: [{ box: [0.15, 0.25, 0.55, 0.65], conf: 0.92, file: 'VENTRAL' }],
  CAM071930d: [{ box: [0.15, 0.25, 0.55, 0.65], conf: 0.92, file: 'DORSAL' }],
}
const luts = { CAM071930v: '29zhvsHGl5qgZWVqMzU5ExQW' }
let app, host
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  resetWingBoxesForTest(boxes)
  resetColorCalibrationForTest(luts)
  vi.stubGlobal('fetch', vi.fn(async url => ({
    ok: true, json: async () => url.endsWith('color_luts.json') ? { p: luts } : boxes,
  })))
})
afterEach(() => {
  app.unmount()
  host.remove()
  expect(Object.keys(useColorCalibration().activeDefs)).toEqual([])
  resetGalleryViewOptionsForTest()
  resetWingBoxesForTest()
  resetColorCalibrationForTest()
  vi.unstubAllGlobals()
})

function mount(render) {
  const pinia = createPinia()
  app = createApp(() => [h(ColorCalibrationDefs), render()]).use(pinia)
  app.provide('openImageGallery', () => {})
  useDatasetStore(pinia).loadedSources.add(specimen.source)
  useDatasetStore(pinia).allFeatures = [specimen]
  useDataStore(pinia).filters.species = [specimen.scientific_name]
  app.mount(host)
}
async function load(img) {
  for (const [name, value] of Object.entries({ naturalWidth: 400, naturalHeight: 300, clientWidth: 100, clientHeight: 100 })) {
    Object.defineProperty(img, name, { value, configurable: true })
  }
  img.dispatchEvent(new Event('load'))
  await nextTick()
  await nextTick()
}

it('loads the artifacts once on the map and shares the exact photo filter across previews', async () => {
  resetWingBoxesForTest()
  resetColorCalibrationForTest()
  const views = ref(true)
  const borrowed = { ...specimen, image_url: null, id: 'OTHER' }
  mount(() => h('div', [
    h(SpeciesSummary),
    views.value && h(PointPopup, { points: [borrowed], coordinates: { lat: -1, lng: -77 } }),
    views.value && h(MimicryRingCard, { ring: 'Tiger', currentRep: { ...specimen, crop_box: [0, 0, 0.3, 0.4] } }),
    views.value && h(DataTable),
  ]))
  useDatasetStore().photoLookup['mechanitis polymnia'] = { id: specimen.id, url: specimen.image_url }
  await nextTick()
  const images = [...host.querySelectorAll('.specimen img, .photo-container img, .ring-photo img, .photo-wrapper img')]
  expect(images).toHaveLength(4)
  for (const img of images) await load(img)
  await vi.waitFor(() => expect(host.querySelectorAll('filter')).toHaveLength(1))
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('wing_boxes_app.json'))).toHaveLength(1)
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('color_luts.json'))).toHaveLength(1)
  for (const img of images) {
    expect(img.style.filter).toBe('url(#atlas-cc-CAM071930v)')
    const [scale, x, y] = img.style.transform.match(/[\d.]+/g).map(Number)
    expect(scale).toBeCloseTo(2.3)
    expect(x).toBeCloseTo(15)
    expect(y).toBeCloseTo(3.75)
    expect(img.style.position).not.toBe('absolute')
  }
  views.value = false
  await nextTick()
  expect(host.querySelectorAll('filter')).toHaveLength(1)
  const { zoomWings, calibrateColors } = useGalleryViewOptions()
  zoomWings.value = false
  calibrateColors.value = false
  await nextTick()
  await nextTick()
  expect(host.querySelector('filter')).toBeNull()
  expect(images[0].style.filter).toBe('')
  expect(images[0].style.transform).toBe('')
})

it('keeps the wing frame without a LUT and leaves a field photo alone', async () => {
  // The ventral LUT must never be applied to a dorsal image.
  const row = ref({ ...specimen, image_url: 'https://drive.google.com/uc?id=DORSAL' })
  mount(() => h(WingPhoto, { specimen: row.value }))
  await load(host.querySelector('img'))
  expect(host.querySelector('img').style.transform).toContain('scale(')
  expect(host.querySelector('img').style.filter).toBe('')
  row.value = { ...specimen, image_url: 'https://example.org/field.jpg' }
  await nextTick()
  await load(host.querySelector('img'))
  expect(host.querySelector('img').style.transform).toBe('')
  expect(host.querySelector('img').style.filter).toBe('')
  expect(fetch).not.toHaveBeenCalled()
})

it('does not guess a crop or color correction for a missing file, even with a matching CAM ID', async () => {
  mount(() => h(SpeciesSummary))
  useDatasetStore().allFeatures = [{ ...specimen, image_url: 'https://drive.google.com/uc?id=OTHER' }]
  await nextTick()
  const img = host.querySelector('img')
  await load(img)
  expect(img.style.transform).toBe('')
  expect(img.style.filter).toBe('')
  expect(filterIdForKey('A B')).not.toBe(filterIdForKey('A_B'))
})

it('releases the old side filter and frames the replacement file independently', async () => {
  resetColorCalibrationForTest({ ...luts, CAM071930d: '1tjcuLvAkZOaYGBlMDI2ExMV' })
  resetWingBoxesForTest({ ...boxes, CAM071930d: [{ box: [0.1, 0.2, 0.8, 0.9], file: 'DORSAL' }] })
  const row = ref({ ...specimen, image_url: 'https://drive.google.com/uc?id=DORSAL' })
  mount(() => h(WingPhoto, { specimen: row.value }))
  const dorsal = host.querySelector('img')
  await load(dorsal)
  expect(dorsal.style.filter).toBe('url(#atlas-cc-CAM071930d)')
  row.value = specimen
  await nextTick()
  const ventral = host.querySelector('img')
  await load(ventral)
  expect(ventral.style.transform).not.toBe(dorsal.style.transform)
  expect(ventral.style.filter).toBe('url(#atlas-cc-CAM071930v)')
  expect(host.querySelector('#atlas-cc-CAM071930d')).toBeNull()
})
