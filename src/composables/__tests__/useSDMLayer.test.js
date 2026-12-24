import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, ref } from 'vue'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import * as GeoTIFF from 'geotiff'
import { useSDMStore } from '../../stores/sdm'
import { useDatasetStore } from '../../stores/datasetStore'
import { useFilterStore } from '../../stores/filterStore'
import { detectUint8Raster, mergeRasterBuffers, useSDMLayer, visibleExtent } from '../useSDMLayer'

// The committed TIFFs are read and decoded for real, but once per file for the whole test file:
// fetch still answers every request (the tests count them), and each file's bytes and rasters are reused.
vi.mock('geotiff', async importOriginal => {
  const real = await importOriginal()
  const decoded = new WeakMap()
  return {
    ...real,
    fromArrayBuffer(buffer) {
      if (!decoded.has(buffer)) {
        decoded.set(buffer, (async () => {
          const image = await (await real.fromArrayBuffer(buffer)).getImage()
          const rasters = await image.readRasters()
          image.readRasters = async () => rasters
          return { getImage: async () => image }
        })())
      }
      return decoded.get(buffer)
    },
  }
})

const fixtureBytes = new Map()

async function fixtureFetch(url) {
  const file = path.join(process.cwd(), 'public', url.replace(/^\//, ''))
  if (!fixtureBytes.has(file)) {
    fixtureBytes.set(file, readFile(file)
      .then(buffer => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength))
      .catch(() => null))
  }
  const arrayBuffer = await fixtureBytes.get(file)
  return arrayBuffer ? { ok: true, arrayBuffer: async () => arrayBuffer } : { ok: false }
}

function fakeMap() {
  const layers = new Map()
  const sources = new Map()
  return {
    layers, sources,
    getStyle: () => ({ layers: [...layers.values()] }),
    getLayer: id => layers.get(id),
    getSource: id => sources.get(id),
    addSource: vi.fn((id, source) => sources.set(id, source)),
    addLayer: vi.fn((layer, before) => {
      if (before && !layers.has(before)) throw Error('missing before layer')
      layers.set(layer.id, layer)
    }),
    removeLayer: vi.fn(id => layers.delete(id)),
    removeSource: vi.fn(id => sources.delete(id)),
    on: vi.fn(), off: vi.fn(),
    setPaintProperty: vi.fn((id, key, value) => { layers.get(id).paint[key] = value }),
  }
}

const settle = async () => { await nextTick(); await new Promise(resolve => setTimeout(resolve, 0)); await nextTick() }

async function makeGeoTiffBuffer({
  values,
  width,
  height,
  dtype = 'uint8',
  origin = [-80, 2],
  pixelScale = [1, 1],
  nodata = dtype === 'uint8' ? 255 : -9999,
}) {
  const isU8 = dtype === 'uint8'
  const typed = isU8 ? new Uint8Array(values) : new Float32Array(values)
  const metadata = {
    width,
    height,
    BitsPerSample: [isU8 ? 8 : 32],
    SampleFormat: [isU8 ? 1 : 3],
    ModelPixelScale: [pixelScale[0], pixelScale[1], 0],
    ModelTiepoint: [0, 0, 0, origin[0], origin[1], 0],
    GeographicTypeGeoKey: 4326,
    GTModelTypeGeoKey: 2,
    GTRasterTypeGeoKey: 1,
  }
  if (nodata !== null && nodata !== undefined) {
    metadata.GDAL_NODATA = `${nodata}\0`
  }
  return GeoTIFF.writeArrayBuffer(typed, metadata)
}

function mockTiffFetch(urlMap) {
  return vi.fn(async url => {
    for (const [suffix, buffer] of Object.entries(urlMap)) {
      if (url.endsWith(suffix)) {
        return { ok: true, arrayBuffer: async () => buffer }
      }
    }
    return { ok: false }
  })
}

describe('useSDMLayer', () => {
  let renderedImages
  let imageByUrl

  beforeEach(() => {
    renderedImages = []
    imageByUrl = new Map()
    const canvasToImage = new WeakMap()
    let canvasSeq = 0
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn(fixtureFetch))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function () {
      const canvas = this
      return {
        createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
        putImageData: vi.fn((imageData) => {
          renderedImages.push(imageData)
          canvasToImage.set(canvas, imageData)
        }),
      }
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function () {
      const url = `data:image/png;base64,test${++canvasSeq}`
      if (canvasToImage.has(this)) imageByUrl.set(url, canvasToImage.get(this))
      return url
    })
  })

  function setup(species = ['Ithomia agnosia'], { showFullExtent = true } = {}) {
    const store = useSDMStore()
    store.metadata = { n_species: species.length, species: species.map(name => ({ species: name })) }
    store.selectedSpecies = species
    store.showFullExtent = showFullExtent
    store.enabled = true
    const map = fakeMap()
    const layer = useSDMLayer(ref(map))
    return { store, map, layer }
  }

  it('changes opacity without downloading or rebuilding TIFF layers', async () => {
    const { store, map, layer } = setup()
    await layer.updateLayer()
    const requests = fetch.mock.calls.length
    store.opacity = 0.35
    await settle()
    expect(fetch).toHaveBeenCalledTimes(requests)
    expect(map.getLayer('sdm-layer-0').paint['raster-opacity']).toBe(0.35)
    expect(map.setPaintProperty).toHaveBeenCalledWith('sdm-layer-0', 'raster-opacity', 0.35)
  })

  it('restores two raster layers after a style reset without new TIFF requests', async () => {
    const { map, layer } = setup(['Ithomia agnosia', 'Aeria elara'])
    map.layers.set('points-layer', { id: 'points-layer' })
    await layer.updateLayer()
    const requests = fetch.mock.calls.length
    map.layers.clear(); map.sources.clear()
    map.layers.set('points-layer', { id: 'points-layer' })
    await layer.updateLayer()
    expect(fetch).toHaveBeenCalledTimes(requests)
    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(map.getLayer('sdm-layer-1')).toBeTruthy()
    expect(map.addLayer).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'sdm-layer-1' }), 'points-layer')
  })

  it('keeps the first raster intact when adding a second species', async () => {
    const { store, map, layer } = setup(['Ithomia agnosia', 'Aeria elara'])
    store.selectedSpecies = ['Ithomia agnosia']
    await layer.updateLayer()
    const firstSource = map.getSource('sdm-source-0')
    map.removeLayer.mockClear()
    map.removeSource.mockClear()
    // Some style transitions retain the existing custom source until the
    // replacement style finishes loading.
    layer.invalidatePending()
    store.selectedSpecies = ['Ithomia agnosia', 'Aeria elara']
    await layer.updateLayer()
    expect(map.getSource('sdm-source-0')).toBe(firstSource)
    expect(map.getLayer('sdm-layer-1')).toBeTruthy()
    expect(map.removeLayer).not.toHaveBeenCalledWith('sdm-layer-0')
    expect(map.removeSource).not.toHaveBeenCalledWith('sdm-source-0')
  })

  it.each([
    ['range-fill', 'range-fill'],
    ['heatmap-layer', 'heatmap-layer'],
    ['clusters', 'clusters'],
    ['host-plant-layer', 'host-plant-layer'],
    ['country-boundaries-fill', 'country-boundaries-fill'],
    ['collection-locality-labels', 'collection-locality-labels'],
  ])('places SDM below %s when points-layer is absent', async (overlay, before) => {
    const { map, layer } = setup()
    map.layers.set(overlay, { id: overlay })
    await layer.updateLayer()
    expect(map.addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'sdm-layer-0' }), before)
  })

  it('places SDM below the earliest scientific layer, including hosts', async () => {
    const { map, layer } = setup()
    map.layers.set('base', { id: 'base' })
    map.layers.set('host-plant-layer', { id: 'host-plant-layer' })
    map.layers.set('points-layer', { id: 'points-layer' })
    await layer.updateLayer()
    expect(map.addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'sdm-layer-0' }), 'host-plant-layer')
  })

  it('goes back below borders and labels when the basemap tone or the species changes', async () => {
    const { store, map, layer } = setup(['Ithomia agnosia', 'Aeria elara'])
    store.selectedSpecies = ['Ithomia agnosia']
    for (const id of ['base', 'country-boundaries-line', 'collection-locality-labels', 'points-layer']) map.layers.set(id, { id })
    await layer.updateLayer()
    const light = renderedImages.at(-1).data
    store.darkBasemap = true
    await layer.updateLayer()
    expect(renderedImages.at(-1).data).not.toEqual(light)
    store.selectedSpecies = ['Aeria elara']
    await layer.updateLayer()
    const sdmCalls = map.addLayer.mock.calls.filter(([added]) => added.id.startsWith('sdm-layer'))
    expect(sdmCalls.length).toBeGreaterThanOrEqual(3)
    for (const [, before] of sdmCalls) expect(before).toBe('country-boundaries-line')
  })

  it('ignores an obsolete request after selecting another species', async () => {
    const { store, map, layer } = setup(['Ithomia agnosia', 'Aeria elara'])
    let releaseOld
    const blocked = new Promise(resolve => { releaseOld = resolve })
    fetch.mockImplementation(async url => {
      if (url.includes('ithomia_agnosia_ensemble_core')) await blocked
      return fixtureFetch(url)
    })
    store.selectedSpecies = ['Ithomia agnosia']
    const old = layer.updateLayer()
    store.selectedSpecies = ['Aeria elara']
    const current = layer.updateLayer()
    await current
    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    const additions = map.addLayer.mock.calls.length
    releaseOld()
    await old
    await settle()
    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(map.addLayer).toHaveBeenCalledTimes(additions)
  })

  it('does not add a pending raster during a style switch', async () => {
    const { map, layer } = setup()
    let release
    const blocked = new Promise(resolve => { release = resolve })
    fetch.mockImplementation(async url => {
      await blocked
      return fixtureFetch(url)
    })
    const pending = layer.updateLayer()
    layer.invalidatePending()
    release()
    await pending
    expect(map.getLayer('sdm-layer-0')).toBeUndefined()
  })

  it('keeps latest species and opacity edits made while MapLibre has no style', async () => {
    const { store, map, layer } = setup(['Ithomia agnosia', 'Aeria elara'])
    store.selectedSpecies = ['Ithomia agnosia']
    await layer.updateLayer()
    let styleAvailable = false
    const getLayer = map.getLayer
    map.getStyle = () => styleAvailable ? { version: 8 } : undefined
    map.getLayer = id => {
      if (!styleAvailable) throw Error('style is undefined')
      return getLayer(id)
    }

    store.opacity = 0.4
    store.selectedSpecies = ['Ithomia agnosia', 'Aeria elara']
    await settle()
    expect(map.addLayer).toHaveBeenCalledTimes(1)

    map.layers.clear(); map.sources.clear()
    styleAvailable = true
    await layer.updateLayer() // MapEngine's onStyleIdle callback
    expect(map.getLayer('sdm-layer-0').paint['raster-opacity']).toBe(0.4)
    expect(map.getLayer('sdm-layer-1').paint['raster-opacity']).toBe(0.4)
  })

  it('masks uint8 255 nodata BEFORE scaling and scales valid 0..254 to val/254.0', async () => {
    // Row 0 pixels (lng = -79.5, -78.5, -77.5, -76.5, -75.5 at lat = 1.5):
    //   col 0: 255 (nodata -> transparent, excluded from getSuitabilityAt)
    //   col 1: 0   (0.0 < 0.05 -> transparent, excluded)
    //   col 2: 10  (10/254 ≈ 0.0394 < 0.05 -> transparent, excluded)
    //   col 3: 127 (127/254 === 0.5 -> visible warm pixel)
    //   col 4: 254 (254/254 === 1.0 -> max warm orange [140, 60, 0, 255])
    const row0 = [255, 0, 10, 127, 254]
    const row1 = [255, 255, 255, 255, 255]
    const coreBuf = await makeGeoTiffBuffer({
      values: [...row0, ...row1],
      width: 5,
      height: 2,
      dtype: 'uint8',
      origin: [-80, 2],
      pixelScale: [1, 1],
      nodata: 255,
    })
    vi.stubGlobal('fetch', mockTiffFetch({
      'test_uint8_ensemble_core.tif': coreBuf,
    }))

    const { layer } = setup(['Test Uint8'], { showFullExtent: false })
    await layer.updateLayer()

    expect(renderedImages).toHaveLength(1)
    const rgba = renderedImages[0].data
    // col 0 (255 nodata): must be fully transparent, NOT max suitability!
    expect(rgba[0 * 4 + 3]).toBe(0)
    // col 1 (0 -> 0.0) and col 2 (10 -> 0.0394 < 0.05): transparent
    expect(rgba[1 * 4 + 3]).toBe(0)
    expect(rgba[2 * 4 + 3]).toBe(0)
    // col 3 (127 -> 0.5): opaque warm pixel
    expect(rgba[3 * 4 + 3]).toBe(255)
    expect(rgba[3 * 4]).toBeGreaterThan(rgba[3 * 4 + 2])
    // col 4 (254 -> 1.0): exact top stop of warm ramp [140, 60, 0, 255]
    expect([rgba[4 * 4], rgba[4 * 4 + 1], rgba[4 * 4 + 2], rgba[4 * 4 + 3]]).toEqual([140, 60, 0, 255])

    // Cursor suitability lookup matches exact val / 254.0 and excludes 255 & <0.05
    expect(layer.getSuitabilityAt(-79.5, 1.5)).toBeNull()
    expect(layer.getSuitabilityAt(-78.5, 1.5)).toBeNull()
    expect(layer.getSuitabilityAt(-77.5, 1.5)).toBeNull()
    const s127 = layer.getSuitabilityAt(-76.5, 1.5)
    expect(s127).toHaveLength(1)
    expect(s127[0].species).toBe('Test Uint8')
    expect(s127[0].value).toBeCloseTo(0.5, 6)
    const s254 = layer.getSuitabilityAt(-75.5, 1.5)
    expect(s254).toHaveLength(1)
    expect(s254[0].value).toBeCloseTo(1.0, 6)
  })

  it('defaults uint8 nodata to 255 when GDAL_NODATA tag is absent and honors custom GDAL_NODATA', async () => {
    const noTagBuf = await makeGeoTiffBuffer({
      values: [255, 127, 254, 255],
      width: 4,
      height: 1,
      dtype: 'uint8',
      origin: [-80, 1],
      pixelScale: [1, 1],
      nodata: null,
    })
    vi.stubGlobal('fetch', mockTiffFetch({
      'notag_sp_ensemble_core.tif': noTagBuf,
    }))
    const { layer } = setup(['Notag Sp'], { showFullExtent: false })
    await layer.updateLayer()

    expect(layer.getSuitabilityAt(-79.5, 0.5)).toBeNull()
    expect(layer.getSuitabilityAt(-78.5, 0.5)[0].value).toBeCloseTo(0.5, 6)
    expect(layer.getSuitabilityAt(-77.5, 0.5)[0].value).toBeCloseTo(1.0, 6)

    // End-to-end GeoTIFF round-trip check for custom GDAL_NODATA tag (250) masked BEFORE scaling
    const customNdBuf = await makeGeoTiffBuffer({
      values: [250, 127, 254, 250],
      width: 4,
      height: 1,
      dtype: 'uint8',
      origin: [-80, 1],
      pixelScale: [1, 1],
      nodata: 250,
    })
    let lastCustomImageData = null
    HTMLCanvasElement.prototype.getContext.mockImplementation(() => ({
      createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: vi.fn((imgData) => { lastCustomImageData = imgData }),
    }))
    vi.stubGlobal('fetch', mockTiffFetch({
      'customnd_sp_ensemble_core.tif': customNdBuf,
    }))
    const { layer: customLayer } = setup(['Customnd Sp'], { showFullExtent: false })
    await customLayer.updateLayer()

    expect(lastCustomImageData.data[0 * 4 + 3]).toBe(0)
    expect(lastCustomImageData.data[3 * 4 + 3]).toBe(0)
    expect(lastCustomImageData.data[1 * 4 + 3]).toBe(255)
    expect(lastCustomImageData.data[2 * 4 + 3]).toBe(255)
    expect(customLayer.getSuitabilityAt(-79.5, 0.5)).toBeNull()
    expect(customLayer.getSuitabilityAt(-76.5, 0.5)).toBeNull()
    expect(customLayer.getSuitabilityAt(-78.5, 0.5)[0].value).toBeCloseTo(0.5, 6)
    expect(customLayer.getSuitabilityAt(-77.5, 0.5)[0].value).toBeCloseTo(1.0, 6)

    // Direct helper check confirming custom nodata 250 AND reserved 255 are both masked before /254 scaling
    const { values: merged, zones } = mergeRasterBuffers(
      { values: new Uint8Array([255, 250, 127, 254]), isUint8: true, noData: 250 },
      { values: new Uint8Array([127, 255, 255, 255]), isUint8: true, noData: 250 },
    )
    expect(merged[0]).toBeCloseTo(0.5, 6)
    expect(merged[1]).toBe(-9999)
    expect(merged[2]).toBeCloseTo(0.5, 6)
    expect(merged[3]).toBeCloseTo(1.0, 6)
    expect([...zones]).toEqual([2, 0, 1, 1])
    expect(detectUint8Raster(new Uint8Array(1), 1, 8)).toBe(true)
    expect(detectUint8Raster(new Float32Array(1), 3, 32)).toBe(false)
  })

  it('merges uint8 core + extension so core wins on valid pixels and extension fills 255-nodata', async () => {
    // col 0: core=200, ext=50  -> core wins (200/254)
    // col 1: core=0,   ext=254 -> core valid 0 wins (0.0, not overwritten by ext!)
    // col 2: core=255, ext=127 -> extension fills (127/254 === 0.5)
    // col 3: core=255, ext=255 -> remains nodata (-9999, transparent)
    const coreBuf = await makeGeoTiffBuffer({
      values: [200, 0, 255, 255, 255, 255, 255, 255],
      width: 4,
      height: 2,
      dtype: 'uint8',
      origin: [-80, 2],
      pixelScale: [1, 1],
      nodata: 255,
    })
    const extBuf = await makeGeoTiffBuffer({
      values: [50, 254, 127, 255, 255, 255, 255, 255],
      width: 4,
      height: 2,
      dtype: 'uint8',
      origin: [-80, 2],
      pixelScale: [1, 1],
      nodata: 255,
    })
    vi.stubGlobal('fetch', mockTiffFetch({
      'merge_sp_ensemble_core.tif': coreBuf,
      'merge_sp_ensemble_extension.tif': extBuf,
    }))

    const { store, layer } = setup(['Merge Sp'])
    store.showFullExtent = true
    await layer.updateLayer()

    expect(layer.getSuitabilityAt(-79.5, 1.5)[0].value).toBeCloseTo(200 / 254, 5)
    expect(layer.getSuitabilityAt(-78.5, 1.5)).toBeNull() // core 0.0 won over ext 254
    expect(layer.getSuitabilityAt(-77.5, 1.5)[0].value).toBeCloseTo(0.5, 6) // ext filled 255
    expect(layer.getSuitabilityAt(-76.5, 1.5)).toBeNull() // both 255

    const rgba = renderedImages[0].data
    expect(rgba[0 * 4 + 3]).toBe(255)
    expect(rgba[1 * 4 + 3]).toBe(0)
    expect(rgba[2 * 4 + 3]).toBe(Math.round(0.55 * 255)) // outside the core: muted
    expect(rgba[3 * 4 + 3]).toBe(0)
  })

  it('decodes bit-7 extensions into zones and draws core, muted analog and grey hatched cells', async () => {
    // Column 0 is core; the rest is outside it: 0, 126, 127 (never written), 128, 254, 255.
    const tiff = values => makeGeoTiffBuffer({ values: [...values, ...values], width: 7, height: 2, origin: [-80, 2] })
    vi.stubGlobal('fetch', mockTiffFetch({
      'bit_seven_ensemble_core.tif': await tiff([254, 255, 255, 255, 255, 255, 255]),
      'bit_seven_ensemble_extension.tif': await tiff([255, 0, 126, 127, 128, 254, 255]),
    }))
    const { store, map, layer } = setup(['Bit Seven'])
    store.metadata = { ...store.metadata, raster_encoding: { ext_novelty_bit7: true } }
    await layer.updateLayer()
    const at = column => layer.getSuitabilityAt(-79.5 + column, 1.5)?.[0] ?? null
    expect(at(0)).toEqual({ species: 'Bit Seven', speciesIndex: 0, value: 1, zone: 1 })
    expect(at(1)).toBeNull() // analogous, below the display cut
    expect(at(2)).toEqual({ species: 'Bit Seven', speciesIndex: 0, value: 1, zone: 2 })
    expect(at(3)).toBeNull()
    expect(at(4)).toEqual({ species: 'Bit Seven', speciesIndex: 0, value: 0, zone: 3 })
    expect(at(5)).toEqual({ species: 'Bit Seven', speciesIndex: 0, value: 1, zone: 3 })
    expect(at(6)).toBeNull()

    const { data } = imageByUrl.get(map.getSource('sdm-source-0').url)
    const pixel = column => [...data.slice(column * 4, column * 4 + 4)]
    expect(pixel(0)).toEqual([140, 60, 0, 255])
    expect(pixel(2)).toEqual([140, 60, 0, Math.round(0.55 * 255)])
    for (const column of [1, 3, 6]) expect(pixel(column)[3]).toBe(0)
    // Novel cells are the same grey whatever suitability they store.
    for (const column of [4, 5]) expect(pixel(column)).toEqual([148, 163, 184, Math.round(0.22 * 255)])
    // The prediction ends at column 2: novel climate is not suitable habitat to frame.
    expect(layer.getVisibleExtents()).toEqual([[-80, 0, -77, 2]])

    store.showFullExtent = false
    await settle()
    expect(at(2)).toBeNull()
    expect(at(5)).toBeNull()
  })

  it('keeps the second ramp for the second species where the first has nothing to show', async () => {
    const row = values => makeGeoTiffBuffer({ values, width: 2, height: 1, origin: [-80, 1] })
    vi.stubGlobal('fetch', mockTiffFetch({
      'first_sp_ensemble_core.tif': await row([5, 254]), // 0.02: below the display cut
      'second_sp_ensemble_core.tif': await row([132, 254]),
    }))
    const { layer } = setup(['First sp', 'Second sp'], { showFullExtent: false })
    await layer.updateLayer()
    expect(layer.getSuitabilityAt(-79.5, 0.5)).toEqual([
      { species: 'Second sp', speciesIndex: 1, value: expect.closeTo(132 / 254, 5), zone: 1 },
    ])
    expect(layer.getSuitabilityAt(-78.5, 0.5).map(item => item.speciesIndex)).toEqual([0, 1])
  })

  it('redraws the first species from a cross to a single diagonal when a second one joins, and back', async () => {
    const size = 24
    const tiff = value => makeGeoTiffBuffer({ values: new Array(size * size).fill(value), width: size, height: size, origin: [-80, 2] })
    const urls = {}
    for (const name of ['first_sp', 'second_sp']) {
      urls[`${name}_ensemble_core.tif`] = await tiff(255)
      urls[`${name}_ensemble_extension.tif`] = await tiff(200)
    }
    vi.stubGlobal('fetch', mockTiffFetch(urls))
    const { store, map, layer } = setup(['First sp', 'Second sp'])
    store.metadata = { ...store.metadata, raster_encoding: { ext_novelty_bit7: true } }
    const lines = slot => {
      const { data } = imageByUrl.get(map.getSource(`sdm-source-${slot}`).url)
      const isLine = (x, y) => data[(y * size + x) * 4 + 3] > 128
      // Row 3: '/' passes x = 9 (x + y = 12); '\\' passes x = 3 (x = y).
      return { slash: isLine(9, 3), backslash: isLine(3, 3) }
    }
    store.selectedSpecies = ['First sp']
    await layer.updateLayer()
    expect(lines(0)).toEqual({ slash: true, backslash: true })
    store.selectedSpecies = ['First sp', 'Second sp']
    await layer.updateLayer()
    expect(lines(0)).toEqual({ slash: true, backslash: false })
    expect(lines(1)).toEqual({ slash: false, backslash: true })
    store.selectedSpecies = ['First sp']
    await layer.updateLayer()
    expect(lines(0)).toEqual({ slash: true, backslash: true })
  })

  it('reads every extension byte, and the older scale when the flag is absent', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
    const core = { values: new Uint8Array(256).fill(255), isUint8: true, noData: 255 }
    const extension = { values: bytes, isUint8: true, noData: 255 }
    const { values, zones } = mergeRasterBuffers(core, extension, { noveltyBit7: true })
    for (let raw = 0; raw < 256; raw++) {
      const missing = raw === 127 || raw === 255
      expect(zones[raw], `zone of ${raw}`).toBe(missing ? 0 : raw >= 128 ? 3 : 2)
      expect(values[raw], `value of ${raw}`).toBeCloseTo(missing ? -9999 : (raw % 128) / 126, 6)
    }
    const old = mergeRasterBuffers(core, extension)
    expect(old.values[127]).toBeCloseTo(0.5, 6)
    expect(old.values[254]).toBeCloseTo(1, 6)
    expect([old.zones[127], old.zones[254], old.zones[255]]).toEqual([2, 2, 0])
    // Core bytes never carry the flag.
    const own = mergeRasterBuffers({ ...extension }, null, { noveltyBit7: true })
    expect(own.values[127]).toBeCloseTo(0.5, 6)
    expect(own.zones[200]).toBe(1)
  })

  it('safely ignores extension raster when dimensions do not match core', async () => {
    const coreBuf = await makeGeoTiffBuffer({
      values: [127, 255, 255, 255],
      width: 2,
      height: 2,
      dtype: 'uint8',
      origin: [-80, 2],
      pixelScale: [1, 1],
    })
    const badExtBuf = await makeGeoTiffBuffer({
      values: new Array(9).fill(254),
      width: 3,
      height: 3,
      dtype: 'uint8',
      origin: [-80, 2],
      pixelScale: [1, 1],
    })
    vi.stubGlobal('fetch', mockTiffFetch({
      'mismatch_sp_ensemble_core.tif': coreBuf,
      'mismatch_sp_ensemble_extension.tif': badExtBuf,
    }))

    const { store, map, layer } = setup(['Mismatch Sp'])
    store.showFullExtent = true
    await layer.updateLayer()

    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(layer.getSuitabilityAt(-79.5, 1.5)[0].value).toBeCloseTo(0.5, 6)
    expect(layer.getSuitabilityAt(-78.5, 1.5)).toBeNull()
  })

  it('falls back to _ensemble.tif when _ensemble_core.tif is missing (uint8)', async () => {
    const fallbackBuf = await makeGeoTiffBuffer({
      values: [255, 254, 127, 10],
      width: 4,
      height: 1,
      dtype: 'uint8',
      origin: [-80, 1],
      pixelScale: [1, 1],
    })
    vi.stubGlobal('fetch', mockTiffFetch({
      'fallback_sp_ensemble.tif': fallbackBuf,
    }))

    const { map, layer } = setup(['Fallback Sp'])
    await layer.updateLayer()

    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(layer.getSuitabilityAt(-79.5, 0.5)).toBeNull()
    expect(layer.getSuitabilityAt(-78.5, 0.5)[0].value).toBeCloseTo(1.0, 6)
    expect(layer.getSuitabilityAt(-77.5, 0.5)[0].value).toBeCloseTo(0.5, 6)
    expect(layer.getSuitabilityAt(-76.5, 0.5)).toBeNull()
  })

  it('renders two-species mixed uint8 (warm) + float32 (cool) overlay accurately', async () => {
    const sp1U8Buf = await makeGeoTiffBuffer({
      values: [254, 255, 127, 255],
      width: 4,
      height: 1,
      dtype: 'uint8',
      origin: [-80, 1],
      pixelScale: [1, 1],
      nodata: 255,
    })
    const sp2F32Buf = await makeGeoTiffBuffer({
      values: [1.0, 0.5, -9999, 0.04],
      width: 4,
      height: 1,
      dtype: 'float32',
      origin: [-80, 1],
      pixelScale: [1, 1],
      nodata: -9999,
    })
    vi.stubGlobal('fetch', mockTiffFetch({
      'species_alpha_ensemble_core.tif': sp1U8Buf,
      'species_beta_ensemble_core.tif': sp2F32Buf,
    }))

    const { map, layer } = setup(['Species Alpha', 'Species Beta'], { showFullExtent: false })
    await layer.updateLayer()

    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(map.getLayer('sdm-layer-1')).toBeTruthy()
    expect(renderedImages).toHaveLength(2)

    // Slot 0 (warm orange): col 0 is 254->1.0 ([140, 60, 0, 255]), col 1 is 255 nodata (alpha 0)
    const warmRgba = imageByUrl.get(map.getSource('sdm-source-0').url).data
    expect([warmRgba[0], warmRgba[1], warmRgba[2], warmRgba[3]]).toEqual([140, 60, 0, 255])
    expect(warmRgba[1 * 4 + 3]).toBe(0)

    // Slot 1 (cool blue): col 0 is 1.0 ([8, 48, 107, 255]), col 2 is -9999 nodata (alpha 0), col 3 is 0.04 < 0.05 (alpha 0)
    const coolRgba = imageByUrl.get(map.getSource('sdm-source-1').url).data
    expect([coolRgba[0], coolRgba[1], coolRgba[2], coolRgba[3]]).toEqual([8, 48, 107, 255])
    expect(coolRgba[2 * 4 + 3]).toBe(0)
    expect(coolRgba[3 * 4 + 3]).toBe(0)

    // Overlapping cell col 0 returns both species with exact values
    const overlap = layer.getSuitabilityAt(-79.5, 0.5)
    expect(overlap).toHaveLength(2)
    expect(overlap[0]).toEqual({ species: 'Species Alpha', speciesIndex: 0, value: expect.closeTo(1.0, 5), zone: 1 })
    expect(overlap[1]).toEqual({ species: 'Species Beta', speciesIndex: 1, value: expect.closeTo(1.0, 5), zone: 1 })
    // col 1 only Species Beta (Species Alpha is 255 nodata)
    const betaOnly = layer.getSuitabilityAt(-78.5, 0.5)
    expect(betaOnly).toEqual([{ species: 'Species Beta', speciesIndex: 1, value: expect.closeTo(0.5, 5), zone: 1 }])
    // col 2 only Species Alpha (Species Beta is -9999 nodata)
    const alphaOnly = layer.getSuitabilityAt(-77.5, 0.5)
    expect(alphaOnly).toEqual([{ species: 'Species Alpha', speciesIndex: 0, value: expect.closeTo(0.5, 5), zone: 1 }])
  })

  it('preserves full float32 (-9999 and NaN) backward compatibility with core + extension', async () => {
    const coreF32 = await makeGeoTiffBuffer({
      values: [-9999, Number.NaN, 0.75, 0.02],
      width: 4,
      height: 1,
      dtype: 'float32',
      origin: [-80, 1],
      pixelScale: [1, 1],
      nodata: -9999,
    })
    const extF32 = await makeGeoTiffBuffer({
      values: [0.6, -9999, 0.2, 0.9],
      width: 4,
      height: 1,
      dtype: 'float32',
      origin: [-80, 1],
      pixelScale: [1, 1],
      nodata: -9999,
    })
    vi.stubGlobal('fetch', mockTiffFetch({
      'legacy_f32_ensemble_core.tif': coreF32,
      'legacy_f32_ensemble_extension.tif': extF32,
    }))

    const { store, layer } = setup(['Legacy F32'])
    store.showFullExtent = true
    await layer.updateLayer()

    // col 0: core -9999 -> filled by ext 0.6
    expect(layer.getSuitabilityAt(-79.5, 0.5)[0].value).toBeCloseTo(0.6, 5)
    // col 1: core NaN + ext -9999 -> nodata
    expect(layer.getSuitabilityAt(-78.5, 0.5)).toBeNull()
    // col 2: core 0.75 wins over ext 0.2
    expect(layer.getSuitabilityAt(-77.5, 0.5)[0].value).toBeCloseTo(0.75, 5)
    // col 3: core 0.02 wins over ext 0.9, and 0.02 < 0.05 -> excluded/transparent
    expect(layer.getSuitabilityAt(-76.5, 0.5)).toBeNull()
  })

  it('keeps active multi-tribe SDMs intact across tribe/mimicry switches and toggles core+extension URLs', async () => {
    const dataset = useDatasetStore()
    const filters = useFilterStore()
    dataset.allFeatures = [
      { id: 'I1', source: 'Sanger Institute', tribe: 'Ithomiini', scientific_name: 'Mechanitis polymnia', mimicry_ring: 'tiger', lat: -1, lng: -78 },
      { id: 'H1', source: 'Sanger Institute', tribe: 'Heliconiini', scientific_name: 'Heliconius melpomene', mimicry_ring: 'Unknown', lat: -1, lng: -78 },
      { id: 'A1', source: 'Sanger Institute', tribe: 'Haeterini', scientific_name: 'Cithaerias aurora', mimicry_ring: 'Unknown', lat: -1, lng: -78 },
    ]
    filters.filters.tribe = ['Ithomiini']
    filters.filters.mimicry = ['tiger']
    expect(filters.filteredGeoJSON.features.map(f => f.properties.id)).toEqual(['I1'])

    const { map, store, layer } = setup(['Heliconius melpomene', 'Cithaerias aurora'])
    store.showFullExtent = true
    await layer.updateLayer()

    const urls = fetch.mock.calls.map(([u]) => String(u))
    expect(urls).toEqual(expect.arrayContaining([
      expect.stringContaining('heliconius_melpomene_ensemble_core.tif'),
      expect.stringContaining('heliconius_melpomene_ensemble_extension.tif'),
      expect.stringContaining('cithaerias_aurora_ensemble_core.tif'),
      expect.stringContaining('cithaerias_aurora_ensemble_extension.tif'),
    ]))
    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(map.getLayer('sdm-layer-1')).toBeTruthy()

    // Switching tribe filter with an active mimicry filter leaves the independent SDM overlay intact
    filters.filters.tribe = ['Heliconiini']
    await settle()
    expect(filters.filteredGeoJSON.features).toHaveLength(0)
    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(map.getLayer('sdm-layer-1')).toBeTruthy()

    filters.filters.mimicry = []
    filters.filters.tribe = ['Haeterini']
    await settle()
    expect(filters.filteredGeoJSON.features.map(f => f.properties.id)).toEqual(['A1'])
    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(map.getLayer('sdm-layer-1')).toBeTruthy()

    // Toggling showFullExtent false -> true switches cleanly between core-only and core+extension
    fetch.mockClear()
    store.showFullExtent = false
    await settle()
    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(map.getLayer('sdm-layer-1')).toBeTruthy()
    expect(fetch).not.toHaveBeenCalled()

    store.showFullExtent = true
    await settle()
    expect(map.getLayer('sdm-layer-0')).toBeTruthy()
    expect(map.getLayer('sdm-layer-1')).toBeTruthy()
  })
})

it('measures the part of a prediction the map draws', () => {
  const values = new Float32Array(20).fill(0.01)
  values[6] = 0.05 // column 1, row 1
  values[13] = 0.9 // column 3, row 2
  values[19] = NaN
  const raster = { values, width: 5, height: 4, bbox: [-90, -20, -40, 20] }
  expect(visibleExtent(raster)).toEqual([-80, -10, -50, 10])
  expect(visibleExtent({ ...raster, values: values.map(() => 0) })).toBeNull()
})
