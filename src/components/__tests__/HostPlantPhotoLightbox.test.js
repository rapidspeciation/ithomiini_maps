// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { createApp, h, nextTick, reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const zoom = vi.hoisted(() => ({ zoomIn: vi.fn(), zoomOut: vi.fn(), reset: vi.fn(), destroy: vi.fn(), setOptions: vi.fn(), zoomWithWheel: vi.fn(), options: null }))
vi.mock('@panzoom/panzoom', () => ({ default: (el, options) => { zoom.options = options; zoom.el = el; return zoom } }))

import HostPlantPhotoLightbox from '../HostPlantPhotoLightbox.vue'
import { useHostPlantStore } from '../../stores/hostPlants'
import { online } from '../../utils/connectivity'

const SLUG = 'species_datura_stramonium'
const TOTAL = 95
const item = n => ({
  id: String(n), image_url: `https://photos.example/${n}.jpg`, host_taxon_slug: SLUG, photo_context: n % 2 ? 'field' : 'preserved',
  media_license: n % 3 ? 'CC BY-NC 4.0' : 'CC BY 4.0', media_license_url: 'https://creativecommons.org/licenses/by/4.0/', media_commercial_safe: n % 3 === 0,
  media_creator: `Creator ${n}`, media_creator_basis: 'media.creator', institution_code: 'iNaturalist',
  country: 'Chile', observation_date: '2026-12-10', observation_url: `https://www.gbif.org/occurrence/${n}`,
})
let pages
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const $ = selector => document.querySelector(selector)
const button = label => $(`.plant-lightbox [aria-label="${label}"]`)
const key = (name, options) => document.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options }))
const counter = () => $('.counter').textContent.trim()

let app
let props
async function open(extra = {}) {
  props = reactive({ open: true, slug: SLUG, plantName: 'Datura stramonium', onClose: () => { props.open = false }, ...extra })
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp({ render: () => h(HostPlantPhotoLightbox, props) }).use(pinia)
  app.mount(document.body.appendChild(document.createElement('div')))
  await settle()
}
const swipe = (from, to) => {
  const send = (type, list, x) => {
    const event = new Event(type, { bubbles: true })
    event[list] = [{ clientX: x, clientY: 100 }]
    $('.stage').dispatchEvent(event)
  }
  send('touchstart', 'touches', from)
  send('touchend', 'changedTouches', to)
}

beforeEach(() => {
  document.body.innerHTML = '<button id="opener">Open</button>'
  window.history.replaceState(null, '', '/')
  online.value = true
  Object.values(zoom).forEach(value => value?.mockClear?.())
  pages = {
    'host_plant_layers_manifest.json': { metadata: { gallery_initial_limit: 10, gallery_page_size: 40, gallery_indexes_by_taxon: { [SLUG]: 'gallery_taxa/x/index.json' } }, taxa: [] },
    'gallery_taxa/x/index.json': { page_size: 40, total_images: TOTAL, eligible_photo_count: TOTAL, commercial_safe_photo_count: 31, pages: [1, 2, 3].map(n => `gallery_taxa/x/page_${n}.json`) },
    ...Object.fromEntries([1, 2, 3].map(n => [`gallery_taxa/x/page_${n}.json`, { items: Array.from({ length: n === 3 ? 15 : 40 }, (_, i) => item((n - 1) * 40 + i + 1)) }])),
  }
  vi.stubGlobal('fetch', vi.fn(async url => {
    const body = pages[String(url).split('data/host_plants/')[1]]
    return { ok: Boolean(body), json: async () => body }
  }))
})
afterEach(() => {
  app?.unmount()
  app = null
  online.value = true
  vi.unstubAllGlobals()
})

describe('HostPlantPhotoLightbox', () => {
  it('opens on the clicked photo and moves through the others by button, key and thumbnail', async () => {
    await open({ initialPhotoUrl: item(3).image_url })
    expect(counter()).toBe('Photo 3 of 95')
    button('Next photo').click()
    await settle()
    expect(counter()).toBe('Photo 4 of 95')
    expect($('[data-fact="creator"] dd').textContent).toBe('Creator 4')
    expect($('.context').textContent).toContain('Herbarium sheet')
    key('ArrowRight'); await settle()
    expect(counter()).toBe('Photo 5 of 95')
    key('ArrowLeft'); key('ArrowLeft'); await settle()
    expect(counter()).toBe('Photo 3 of 95')
    document.querySelectorAll('.strip .thumb')[9].click(); await settle()
    expect(counter()).toBe('Photo 10 of 95')
    expect($('.strip [aria-current="true"]').getAttribute('aria-label')).toContain('Photo 10')
    expect($('.photo').src).toContain(encodeURIComponent('/10.jpg').slice(-6))
  })

  it('does not read the 7 MB association table to show photos', async () => {
    await open()
    expect(fetch.mock.calls.map(([url]) => url).filter(url => url.includes('associations'))).toEqual([])
  })

  it('reads more photos near the end of the loaded ones and from the last tile', async () => {
    await open()
    $('.strip .more').click(); await settle()
    expect(document.querySelectorAll('.strip .thumb:not(.more)')).toHaveLength(80)
    expect(counter()).toBe('Photo 1 of 95')
    document.querySelectorAll('.strip .thumb')[77].click(); await settle()
    expect(document.querySelectorAll('.strip .thumb')).toHaveLength(95)
    expect($('.strip .more')).toBe(null)
    expect(counter()).toBe('Photo 78 of 95')
  })

  it('leaves the list of the atlas gallery alone', async () => {
    await open()
    const store = useHostPlantStore()
    const dataset = store.galleryDataset = { metadata: { preview: true }, items: [item(1)] }
    $('.strip .more').click(); await settle()
    button('Next photo').click(); await settle()
    expect(store.galleryDataset).toBe(dataset)
    expect(store.galleryVisibleLimitBySlug).toEqual({})
  })

  it('does not offer more photos before the first ones are read', async () => {
    let release
    const answer = fetch.getMockImplementation()
    fetch.mockImplementation(async url => { if (url.includes('page_1')) await new Promise(done => { release = done }); return answer(url) })
    await open({ fallbackThumb: { url: 'thumb.webp', image_url: item(1).image_url } })
    expect(counter()).toBe('Photo 1 of 95')
    expect($('.strip')).toBe(null)
    release(); await settle()
    expect($('.strip .more').textContent.trim()).toBe('+40 more')
  })

  it('finds a clicked photo that is on a later page', async () => {
    await open({ initialPhotoUrl: item(60).image_url })
    expect(counter()).toBe('Photo 60 of 95')
  })

  it('closes with Escape, gives the focus back and leaves no history step', async () => {
    $('#opener').focus()
    await open()
    expect(window.history.state.hostPlantPhotos).toBe(true)
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {
      window.history.replaceState(null, '', '/')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    key('Escape'); await settle()
    expect($('.plant-lightbox')).toBe(null)
    expect(back).toHaveBeenCalledTimes(1)
    expect(document.activeElement.id).toBe('opener')
    back.mockRestore()
  })

  it('closes with the phone Back button without going back twice', async () => {
    await open()
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    window.history.replaceState(null, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate')); await settle()
    expect($('.plant-lightbox')).toBe(null)
    expect(back).not.toHaveBeenCalled()
    back.mockRestore()
  })

  it('keeps Tab inside the viewer', async () => {
    await open()
    const items = [...document.querySelectorAll('.plant-lightbox button:not(:disabled), .plant-lightbox a[href]')]
    items.at(-1).focus(); key('Tab')
    expect(document.activeElement).toBe(items[0])
    key('Tab', { shiftKey: true })
    expect(document.activeElement).toBe(items.at(-1))
  })

  it('zooms one photo from 1 to 6 times, starts again on the next, and does not swipe while zoomed', async () => {
    await open()
    expect(zoom.options).toMatchObject({ minScale: 1, maxScale: 6 })
    button('Zoom in').click()
    expect(zoom.zoomIn).toHaveBeenCalled()
    zoom.el.dispatchEvent(new CustomEvent('panzoomchange', { detail: { scale: 2 } })); await nextTick()
    expect($('.zoom output').textContent).toBe('200%')
    swipe(300, 100); await settle()
    expect(counter()).toBe('Photo 1 of 95')
    button('Reset').click(); await nextTick()
    expect($('.zoom output').textContent).toBe('100%')
    swipe(300, 260); await settle()
    expect(counter()).toBe('Photo 1 of 95')
    zoom.destroy.mockClear()
    swipe(300, 100); await settle()
    expect(counter()).toBe('Photo 2 of 95')
    expect(zoom.destroy).toHaveBeenCalled()
    swipe(100, 300); await settle()
    expect(counter()).toBe('Photo 1 of 95')
  })

  it('names the collection, never an author, of an uncredited CC0 photo', async () => {
    const { media_creator: _, ...rest } = item(1)
    pages['gallery_taxa/x/page_1.json'].items[0] = { ...rest, media_license: 'CC0 1.0', media_commercial_safe: true, media_creator_basis: 'cc0_uncredited', institution_code: 'US' }
    await open()
    expect($('[data-fact="creator"]')).toBe(null)
    expect($('[data-fact="collection"]').textContent).toBe('CollectionUS')
    expect($('.license').textContent).toContain('Commercial use allowed')
    props.locale = 'es'; await nextTick()
    expect($('[data-fact="collection"] dt').textContent).toBe('Colección')
    expect(counter()).toBe('Foto 1 de 95')
  })

  it('names a herbarium that holds the rights under Rights, not as the photographer', async () => {
    pages['gallery_taxa/x/page_1.json'].items[0] = { ...item(1), media_creator: 'Royal Botanic Gardens, Kew', media_creator_basis: 'media.rightsHolder', institution_code: 'K' }
    await open()
    expect($('[data-fact="creator"]')).toBe(null)
    expect($('[data-fact="rights"]').textContent).toBe('RightsRoyal Botanic Gardens, Kew')
  })

  it('shows no license badge for a photo without a media license', async () => {
    const { media_license: _, ...rest } = item(1)
    pages['gallery_taxa/x/page_1.json'].items[0] = rest
    await open()
    expect($('.license')).toBe(null)
    expect($('.record').href).toBe('https://www.gbif.org/occurrence/1')
  })

  it('shows the saved photo offline, with its credit and without asking the network', async () => {
    online.value = false
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await open({ initialPhotoUrl: item(7).image_url, fallbackThumb: { url: 'blob:thumb', image_url: item(7).image_url, license_code: 'CC BY 4.0', license_url: 'https://creativecommons.org/licenses/by/4.0/', commercial_safe: true, creator: 'Ana', creator_basis: 'media.creator', photo_context: 'field' } })
    expect($('.photo').getAttribute('src')).toBe('blob:thumb')
    expect(counter()).toBe('Photo 1 of 1')
    expect($('[data-fact="creator"] dd').textContent).toBe('Ana')
    expect(fetch).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})
