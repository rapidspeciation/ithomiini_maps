import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useDatasetStore } from '../../stores/datasetStore'
import MimicrySelector from '../MimicrySelector.vue'
import MimicryRingCard from '../MimicryRingCard.vue'

const catalog = JSON.parse(readFileSync('public/data/mimicry_representatives.json', 'utf8'))
const sanger = {
  mimicry_ring: 'Agnosia', scientific_name: 'Athesis acrisione', source: 'Sanger Institute',
  id: 'A1', image_url: 'https://example.org/wing.jpg',
}

let pinia, app, host

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  host = document.createElement('div')
})

afterEach(() => {
  app?.unmount()
  app = null
  vi.unstubAllGlobals()
})

async function loadData(representatives) {
  const data = {
    'map_points_sanger.json': [{ ...sanger }],
    'map_points_images.json': [],
    'mimicry_representatives.json': representatives,
  }
  vi.stubGlobal('fetch', vi.fn(async url => {
    const body = data[url.split('/').pop()]
    return { ok: !!body, json: async () => body }
  }))
  const dataset = useDatasetStore()
  await dataset.loadMapData()
  return dataset
}

describe('Mimicry ring catalog', () => {
  it('shows all ranked covers with only Sanger active and preserves them through source updates', async () => {
    const dataset = await loadData(catalog)
    expect(fetch).toHaveBeenCalledWith(`${import.meta.env.BASE_URL}data/mimicry_representatives.json`)
    expect([...dataset.loadedSources]).toEqual(['Sanger Institute'])
    const rings = Object.values(dataset.mimicryPhotoLookup)
    expect(rings.flatMap(ring => ring.representatives)).toHaveLength(525)
    dataset.addPhotosFromData([{ ...sanger, scientific_name: 'Brevioleria arzalia' }])
    expect(dataset.mimicryPhotoLookup.Agnosia.representatives).toEqual(catalog.rings.Agnosia)
    expect(dataset.getPhotoForItem({ scientific_name: 'Brevioleria arzalia' })?.url).toBe(sanger.image_url)
    dataset.rebuildPhotoLookups()

    app = createApp(MimicrySelector).use(pinia)
    app.mount(host)
    expect(host.querySelectorAll('.ring-card')).toHaveLength(45)
    expect(host.querySelectorAll('.living')).toHaveLength(37)
    expect(host.querySelectorAll('.museum')).toHaveLength(5)
    expect(host.querySelectorAll('.sanger')).toHaveLength(1)
    expect(host.querySelectorAll('.ring-photo-placeholder')).toHaveLength(2)
    for (const card of host.querySelectorAll('.ring-card')) {
      const ring = card.querySelector('.ring-name').textContent
      const cover = catalog.rings[ring][0]
      expect(card.querySelector('.species-name')?.textContent).toBe(cover?.scientific_name)
      expect(card.querySelector('.source-badge')?.textContent.toLowerCase()).toBe(cover?.photo_type)
    }
    const agnosia = [...host.querySelectorAll('.ring-card')].find(card =>
      card.querySelector('.ring-name').textContent === 'Agnosia')
    expect(agnosia.querySelector('.species-name').textContent).toBe('Pteronymia andreas')
    expect(agnosia.querySelector('.nav-prefix').textContent).toBe('Species 1/26')
    agnosia.querySelector('[title="Next species"]').click()
    await nextTick()
    expect(agnosia.querySelector('.species-name').textContent).toBe('Episcada salvinia')
  })

  it('uses initial and incremental map photos when the catalog is unavailable', async () => {
    const dataset = await loadData(null)
    expect(dataset.mimicryPhotoLookup.Agnosia.representatives[0].image_url).toBe(sanger.image_url)
    dataset.addPhotosFromData([{ ...sanger, mimicry_ring: 'Other' }])
    expect(dataset.mimicryPhotoLookup.Other.representatives).toHaveLength(1)
  })
})

describe('Ring card photography', () => {
  it('maps a normalized crop to the square viewport and requests enough pixels', () => {
    const currentRep = { ...sanger, crop_box: [0.125, 0.3, 0.5, 0.4] }
    app = createApp(MimicryRingCard, { ring: 'Agnosia', currentRep })
    app.mount(host)
    const img = host.querySelector('img')
    expect(new URL(img.src).searchParams.get('w')).toBe('720')
    expect(img.style.position).toBe('absolute')
    expect(img.style.objectFit).toBe('fill')
    expect([img.style.width, img.style.height, img.style.left, img.style.top].map(parseFloat))
      .toEqual([200, 250, -25, -75])
  })

  it('clears crop and badge on error and resets when navigating to a new image', async () => {
    const rep = ref({ ...sanger, crop_box: [0.5, 0.2, 0.2, 0.3] })
    app = createApp(() => h(MimicryRingCard, { ring: 'Agnosia', currentRep: rep.value }))
    app.mount(host)
    const image = () => host.querySelector('img')
    expect(new URL(image().src).searchParams.get('w')).toBe('1200')
    image().dispatchEvent(new Event('error'))
    await nextTick()
    expect(image().src).toMatch(/^data:image\/svg\+xml/)
    expect(image().style.cssText).toBe('')
    expect(host.querySelector('.source-badge')).toBeNull()
    rep.value = catalog.rings.Agnosia[0]
    await nextTick()
    expect(image().style.position).toBe('absolute')
    expect(host.querySelector('.source-badge').textContent).toBe('Living')
    rep.value = sanger
    await nextTick()
    expect(new URL(image().src).searchParams.get('w')).toBe('400')
    expect(image().style.cssText).toBe('')
  })
})
