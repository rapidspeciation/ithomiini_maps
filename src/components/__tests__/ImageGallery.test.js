// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { createPinia } from 'pinia'
import ColorCalibrationDefs from '../ColorCalibrationDefs.vue'
import ImageGallery from '../ImageGallery.vue'
import FallbackImage from '../FallbackImage.vue'
import GalleryPhotoLightbox from '../GalleryPhotoLightbox.vue'
import { useDatasetStore } from '../../stores/datasetStore'
import { useDataStore } from '../../stores/data'
import { getImageUrlCandidates, getProxiedUrl, getProxyState, resetProxyStateForTest, setR2ConfigForTest } from '../../utils/imageProxy'
import { ensureWingBoxes, resetWingBoxesForTest, resetWingSplitMetaForTest } from '../../composables/useWingBoxes'
import { hasColorLut, resetColorCalibrationForTest } from '../../composables/useColorCalibration'
import { resetGalleryViewOptionsForTest } from '../../composables/useGalleryViewOptions'

const mounted = []
beforeEach(() => {
  // Keep default component tests offline/deterministic; specific tests populate mocks explicitly.
  resetWingBoxesForTest({})
  resetColorCalibrationForTest({})
})
afterEach(() => {
  for (const { app, host } of mounted.splice(0)) { app.unmount(); host.remove() }
  document.body.innerHTML = ''
  setR2ConfigForTest({ base: '', hasThumbs: false })
  resetProxyStateForTest()
  resetWingBoxesForTest()
  resetColorCalibrationForTest()
  resetGalleryViewOptionsForTest()
})

const record = (i, scientific_name, subspecies) => ({
  id: `CAM0${70000 + i}`, source: 'Sanger Institute', scientific_name, subspecies,
  genus: scientific_name.split(' ')[0], family: 'Nymphalidae', tribe: 'Ithomiini', lat: -1, lng: -77.6,
  country: 'Ecuador', image_url: `https://example.org/${i}.jpg`,
})
const records = [
  ...Array.from({ length: 6 }, (_, i) => record(i, 'Mechanitis messenoides', 'deceptus')),
  ...Array.from({ length: 3 }, (_, i) => record(10 + i, 'Hypothyris euclea', 'intermedia')),
]

async function mountGallery({ selection, features = records, supplement = [], sources = null } = {}) {
  const outside = document.createElement('button')
  outside.textContent = 'Expand photo'
  document.body.append(outside)
  outside.focus()
  const host = document.createElement('div')
  document.body.append(host)
  const pinia = createPinia()
  const app = createApp(() => [h(ColorCalibrationDefs), h(ImageGallery, { initialMode: 'butterflies' })])
  app.use(pinia)
  useDatasetStore(pinia).allFeatures = features
  useDatasetStore(pinia).imageSupplement = supplement
  if (sources) {
    sources.forEach(s => useDatasetStore(pinia).loadedSources.add(s))
    useDataStore(pinia).filters.source = sources
  }
  if (selection) useDataStore(pinia).gallerySelection = selection
  app.mount(host)
  mounted.push({ app, host })
  await nextTick(); await nextTick()
  return { host, outside, app }
}

describe('ImageGallery', () => {
  it('shows the actual borrowed specimen even outside map filters, including a different subspecies', async () => {
    const source = record(42, 'Mechanitis messenoides', 'different')
    const { host } = await mountGallery({
      selection: { species: source.scientific_name, subspecies: 'deceptus', individualId: source.id, photoUrl: source.image_url },
      supplement: [source],
    })
    await nextTick()
    const sidebar = host.querySelector('.gallery-sidebar')
    expect(sidebar.querySelector('.single-individual-id').textContent.trim()).toBe(source.id)
    expect(sidebar.textContent).toContain('different')
    expect(sidebar.textContent).toContain('outside the map filters')
    expect(host.querySelector('.nav-next')).toBeNull()
  })

  it('opens with the group of the shown photo unfolded in the strip', async () => {
    const { host } = await mountGallery({ selection: { species: 'Mechanitis messenoides', subspecies: 'deceptus', individualId: 'CAM070003' } })
    await nextTick()
    const groups = [...host.querySelectorAll('.species-group')]
    const open = groups.find(g => g.textContent.includes('Mechanitis messenoides'))
    // Every photo of the open group is a thumbnail, not a single folded preview.
    expect(open.querySelectorAll('.thumbnail:not(.preview-thumb)').length).toBe(6)
    const other = groups.find(g => g.textContent.includes('Hypothyris euclea'))
    expect(other.querySelector('.preview-thumb')).not.toBeNull()
  })

  it('is a dialog: focus moves to Close, stays inside on Tab, and returns on close', async () => {
    const { host, outside, app } = await mountGallery()
    const root = host.querySelector('.image-gallery')
    expect(root.getAttribute('role')).toBe('dialog')
    expect(root.getAttribute('aria-modal')).toBe('true')
    expect(document.activeElement).toBe(host.querySelector('.btn-close'))

    outside.focus()
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    document.dispatchEvent(tab)
    expect(tab.defaultPrevented).toBe(true)
    expect(root.contains(document.activeElement)).toBe(true)

    app.unmount(); mounted.length = 0
    expect(document.activeElement).toBe(outside)
  })

  it('shows the previous and next arrows only when there is more than one photo', async () => {
    const many = await mountGallery()
    expect(many.host.querySelector('.nav-prev')).not.toBeNull()
    expect(many.host.querySelector('.nav-next')).not.toBeNull()
    for (const { app, host } of mounted.splice(0)) { app.unmount(); host.remove() }
    const one = await mountGallery({ features: [records[0]] })
    expect(one.host.querySelector('.image-gallery')).not.toBeNull()
    expect(one.host.querySelector('.nav-prev')).toBeNull()
    expect(one.host.querySelector('.nav-next')).toBeNull()
  })

  it('keeps the arrows in the caption row: previous, name and count, next (a row under the photo on phones)', async () => {
    const { host } = await mountGallery()
    const row = host.querySelector('.photo-nav-row')
    expect([...row.children].map(el => el.className.split(' ').find(c => ['nav-prev', 'image-counter', 'nav-next'].includes(c))))
      .toEqual(['nav-prev', 'image-counter', 'nav-next'])
    expect(host.querySelector('.image-viewer').contains(host.querySelector('.nav-prev'))).toBe(false)
  })

  it('shows one record like the popup: plain names, no count badges, no Search summary', async () => {
    const { host } = await mountGallery({ features: [records[0]] })
    const sidebar = host.querySelector('.gallery-sidebar')
    expect(sidebar.querySelectorAll('.single-taxon').length).toBe(2)
    expect(sidebar.querySelector('.single-taxon').textContent.trim()).toBe('Mechanitis messenoides')
    expect(sidebar.querySelector('.single-individual-id').textContent.trim()).toBe('CAM070000')
    expect(sidebar.querySelectorAll('.count-badge').length).toBe(0)
    expect(sidebar.querySelector('.search-summary')).toBeNull()
    expect(sidebar.textContent).toContain('Individual')
    expect(sidebar.textContent).not.toContain('Individuals')
  })

  it('names the sex and says "Coordinates" like the popup, and shows no "1 / 1" for one photo', async () => {
    const { host } = await mountGallery({ features: [{ ...records[0], sex: 'female' }] })
    const rows = [...host.querySelectorAll('.sidebar-details .detail-row')].map(el => el.textContent.replace(/\s+/g, ''))
    expect(rows).toContain('Sex:♀female')
    expect(rows.some(r => r.startsWith('Coordinates:'))).toBe(true)
    expect(host.querySelector('.image-counter').textContent).not.toContain('/')
    expect(host.querySelector('.image-counter').classList.contains('image-counter--single')).toBe(true)
  })

  it('opens Photo source from the top row of the sidebar, before the facts, with the five plain choices', async () => {
    const { host } = await mountGallery()
    const sidebar = host.querySelector('.gallery-sidebar')
    const button = sidebar.querySelector('.gallery-top-row .image-cache-btn')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.textContent).toContain('Photo source')
    // It comes before the species picker and the record facts in the sidebar.
    expect(button.compareDocumentPosition(sidebar.querySelector('.sidebar-details')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    button.click(); await nextTick()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const panel = sidebar.querySelector('#gallery-image-cache')
    expect(panel.style.display).not.toBe('none')
    expect([...panel.querySelectorAll('.proxy-option-name')].map(e => e.textContent)).toEqual([
      'Automatic (recommended)',
      'Fast preview',
      'Full resolution (Google Drive)',
      'Low bandwidth',
      'Original URL',
    ])
    expect(sidebar.querySelector('.collapsible-section')).toBeNull()
  })

  it('hides the gallery close button while the phone Info drawer, with its own close button, is open', async () => {
    const { host } = await mountGallery()
    const galleryClose = host.querySelector('.btn-close')
    expect(galleryClose.classList.contains('btn-close--behind-drawer')).toBe(false)
    host.querySelector('.btn-gallery-filters').click(); await nextTick()
    expect(galleryClose.classList.contains('btn-close--behind-drawer')).toBe(true)
    host.querySelector('.gallery-sidebar-close').click(); await nextTick()
    expect(galleryClose.classList.contains('btn-close--behind-drawer')).toBe(false)
  })

  it('keeps pickers, count badges and the Search summary for several records', async () => {
    const { host } = await mountGallery()
    const sidebar = host.querySelector('.gallery-sidebar')
    // Two species keep their picker; the shown species has one subspecies, which reads as plain text.
    expect([...sidebar.querySelectorAll('.single-taxon')].map(el => el.textContent.trim())).toEqual(['deceptus'])
    expect(sidebar.querySelectorAll('.count-badge').length).toBe(2)
    expect(sidebar.querySelector('.search-summary')).not.toBeNull()
    expect(sidebar.querySelector('.search-summary').textContent).toContain('Total records:')
    expect(sidebar.querySelector('.sidebar-details').textContent).toContain('Sequencing:')
  })

  const pair = {
    ...records[0], image_url: 'https://drive.google.com/uc?id=DORSAL',
    ventral_image_url: 'https://drive.google.com/uc?id=VENTRAL',
  }
  const pairBoxes = {
    CAM070000d: [{ box: [0.1, 0.2, 0.5, 0.7], file: 'DORSAL' }],
    CAM070000v: [{ box: [0.3, 0.1, 0.9, 0.8], file: 'VENTRAL' }],
  }
  const pairSplitMeta = {
    CAM070000d: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
    CAM070000v: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
  }

  it.each([
    ['CAM070000d', 'Ventral'],
    ['CAM070000v', 'Dorsal'],
  ])('labels only the side without a LUT when %s is calibrated in both side-by-side (desktop default) and split views', async (key, original) => {
    resetWingBoxesForTest(pairBoxes)
    resetWingSplitMetaForTest(pairSplitMeta)
    resetColorCalibrationForTest({ [key]: '29zhvsHGl5qgZWVqMzU5ExQW' })
    const { host } = await mountGallery({ features: [pair] })
    // Desktop defaults to side-by-side view
    expect(host.querySelector('[data-pair-mode="side-by-side"]').getAttribute('aria-pressed')).toBe('true')
    for (const name of ['Dorsal', 'Ventral']) {
      const img = host.querySelector(`[data-side="${name}"]`)
      const note = name === original ? ' · Original color' : ''
      expect(img.closest('.wing-panel').querySelector('.wing-label').textContent).toBe(name + note)
    }

    // 1-click toggle to Split (D | V)
    host.querySelector('[data-pair-mode="split"]').click()
    await nextTick()
    const checkSplitLabels = enabled => {
      for (const name of ['Dorsal', 'Ventral']) {
        const img = host.querySelector(`[data-side="${name}"]`)
        const note = enabled && name === original ? ' · Original color' : ''
        const badge = host.querySelector(`[data-badge="${name}"]`)
        expect(badge.textContent.trim()).toBe(name[0] + (enabled && name === original ? ' · orig' : ''))
        expect(img.getAttribute('aria-label')).toBe(`Enlarge ${name.toLowerCase()} photo: ${pair.scientific_name}${note}`)
      }
    }
    checkSplitLabels(true)
    const toggle = host.querySelector('[data-testid="toggle-calibrate-colors"]')
    toggle.click()
    await nextTick()
    checkSplitLabels(false)
    toggle.click()
    await nextTick()
    checkSplitLabels(true)
  })

  it('zooms a pair incrementally for small trackpad wheel and pinch events', async () => {
    const { host } = await mountGallery({ features: [pair] })
    const viewer = host.querySelector('.image-viewer')
    const percent = () => parseInt(host.querySelector('.zoom-level').textContent)
    await new Promise(resolve => setTimeout(resolve, 10))
    for (let i = 0; i < 40; i++) viewer.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }))
    await vi.waitFor(() => expect(percent()).toBeGreaterThan(100))
    const zoomed = percent()
    expect(zoomed).toBeLessThan(120)
    for (let i = 0; i < 4; i++) viewer.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, ctrlKey: true }))
    await vi.waitFor(() => expect(percent()).toBeLessThan(zoomed))
    expect(percent()).toBeGreaterThan(100)
  })

  it('keeps dorsal keyboard access after ventral fails and clears the error on navigation', async () => {
    getProxyState().mode.value = 'off' // One direct candidate per side.
    resetWingBoxesForTest(pairBoxes)
    resetWingSplitMetaForTest(pairSplitMeta)
    const nextPair = { ...records[1], ventral_image_url: 'https://example.org/next-v.jpg' }
    const { host } = await mountGallery({ features: [pair, nextPair] })
    host.querySelector('[data-pair-mode="split"]').click()
    await nextTick()
    const [dorsal, ventral] = host.querySelectorAll('.split-half img')
    dorsal.dispatchEvent(new Event('load'))
    ventral.dispatchEvent(new Event('error'))
    await nextTick()
    expect(host.querySelectorAll('.split-half .image-error')).toHaveLength(1)
    expect(ventral.closest('.split-half').textContent).toContain('Failed to load image')
    expect(ventral.tabIndex).toBe(-1)
    expect(dorsal.tabIndex).toBe(0)
    dorsal.focus()
    dorsal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await nextTick()
    expect(document.querySelector('.gallery-lightbox img').src).toContain('DORSAL')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    host.querySelector('.nav-next').click()
    await nextTick()
    expect(host.querySelector('.image-error')).toBeNull()
    const nextVentral = host.querySelector('[data-side="Ventral"]')
    expect(nextVentral.src).toBe(nextPair.ventral_image_url)
    nextVentral.dispatchEvent(new Event('load'))
    await nextTick()
    expect(nextVentral.tabIndex).toBe(0)
  })

  it('labels a ventral-only photo on the single stage', async () => {
    const { host } = await mountGallery({ features: [{ ...records[0], image_side: 'ventral' }] })
    const image = host.querySelector('.gallery-image')
    image.dispatchEvent(new Event('load'))
    await nextTick()
    expect(host.querySelector('.wing-label').textContent).toBe('Ventral')
    expect(image.getAttribute('aria-label')).toContain('ventral')
    expect(host.querySelector('.photo-pair')).toBeNull()
  })

  it('defaults paired specimens to Side-by-side on desktop with 1-click Split (D | V) toggle, per-side filters, lightbox Split/D/V + locked zoom, and single-stage restore', async () => {
    resetWingBoxesForTest(pairBoxes)
    resetWingSplitMetaForTest(pairSplitMeta)
    resetColorCalibrationForTest({ CAM070000d: '29zhvsHGl5qgZWVqMzU5ExQW', CAM070000v: '1tjcuLvAkZOaYGBlMDI2ExMV' })
    const { host } = await mountGallery({ features: [pair, records[1]] })

    // Desktop defaults to Side-by-side view with 1-click Split (D | V) toggle
    expect(host.querySelector('.photo-pair')).not.toBeNull()
    expect(host.querySelector('[data-pair-mode="side-by-side"]').getAttribute('aria-pressed')).toBe('true')
    host.querySelector('[data-pair-mode="split"]').click()
    await nextTick()
    expect(host.querySelector('[data-testid="split-wing-composite"]')).not.toBeNull()
    expect(host.querySelector('[data-pair-mode="split"]').getAttribute('aria-pressed')).toBe('true')
    const images = [...host.querySelectorAll('.gallery-image')]
    expect(images.map(img => img.dataset.side)).toEqual(['Dorsal', 'Ventral'])
    for (const img of images) {
      for (const [key, value] of Object.entries({ clientWidth: 400, clientHeight: 300, naturalWidth: 1600, naturalHeight: 1200 })) {
        Object.defineProperty(img, key, { configurable: true, value })
      }
      img.dispatchEvent(new Event('load'))
    }
    await nextTick()
    await nextTick()
    expect(images[0].style.transform).toContain('translate(')
    expect(images[0].style.transform).not.toBe(images[1].style.transform)
    expect(images.map(img => img.style.filter)).toEqual(['url(#atlas-cc-CAM070000d)', 'url(#atlas-cc-CAM070000v)'])

    // Single locked Panzoom zoom in + reset
    host.querySelector('[aria-label="Zoom in"]').click()
    await nextTick()
    expect(host.querySelector('.reset-btn').disabled).toBe(false)
    host.querySelector('.reset-btn').click()
    await nextTick()
    expect(host.querySelector('.reset-btn').disabled).toBe(true)

    // Click Ventral half -> opens Lightbox on Ventral with Split | Dorsal | Ventral toggle
    images[1].click()
    await nextTick()
    const enlarged = document.querySelector('.gallery-lightbox img')
    expect(enlarged.src).toContain('VENTRAL')
    expect(enlarged.style.filter).toBe(images[1].style.filter)
    const lbToggle = document.querySelector('[data-testid="lightbox-view-toggle"]')
    expect(lbToggle).not.toBeNull()
    const [lbSplitBtn, lbDorsalBtn, lbVentralBtn] = lbToggle.querySelectorAll('button')
    expect(lbVentralBtn.getAttribute('aria-pressed')).toBe('true')
    lbSplitBtn.click()
    await nextTick()
    await nextTick()
    expect(document.querySelector('.gallery-lightbox [data-testid="split-wing-composite"]')).not.toBeNull()
    const lbZoom = document.querySelector('[data-testid="lightbox-split-zoom"]')
    expect(lbZoom).not.toBeNull()
    lbZoom.querySelector('[aria-label="Zoom in split photo"]').click()
    await nextTick()
    expect(parseInt(lbZoom.querySelector('.lb-zoom-readout').textContent)).toBeGreaterThan(100)
    lbZoom.querySelector('[aria-label="Reset split zoom"]').click()
    await nextTick()
    expect(parseInt(lbZoom.querySelector('.lb-zoom-readout').textContent)).toBe(100)
    lbDorsalBtn.click()
    await nextTick()
    expect(document.querySelector('.gallery-lightbox img').src).toContain('DORSAL')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(images[1])

    // Toggle Zoom to wings OFF in split view -> switches to full-tray composite transform (still pinned at seam)
    const zoomedTransform = images[0].style.transform
    host.querySelector('#gallery-zoom-wings').click()
    await nextTick()
    await nextTick()
    expect(images[0].style.transform).not.toBe(zoomedTransform)

    // Switch to Side-by-side mode -> renders .photo-pair with unzoomed WingPhotos
    host.querySelector('[data-pair-mode="side-by-side"]').click()
    await nextTick()
    expect(host.querySelector('.photo-pair')).not.toBeNull()
    const sideImages = [...host.querySelectorAll('.gallery-image')]
    expect(sideImages.every(img => !img.style.transform)).toBe(true)

    // Navigate to single-photo record and back
    host.querySelector('.nav-next').click()
    await nextTick()
    expect(host.querySelectorAll('.gallery-image')).toHaveLength(1)
    expect(host.querySelector('.wing-label')).toBeNull()
    expect(host.querySelector('[data-testid="pair-view-toggle"]')).toBeNull()
    host.querySelector('.nav-prev').click()
    await nextTick()
    expect(host.querySelectorAll('.gallery-image')).toHaveLength(2)
  })

  it('mirrors 2-wing left-only ventral photos in split-composite view', async () => {
    resetWingBoxesForTest({
      CAM070000d: [{ box: [0.34, 0.31, 0.48, 0.6], file: 'DORSAL', layout: 'l', seam_x: 0.494, l_box: [0.34, 0.31, 0.48, 0.6] }],
      CAM070000v: [{ box: [0.35, 0.31, 0.49, 0.59], file: 'VENTRAL', layout: 'l', seam_x: 0.502, l_box: [0.35, 0.31, 0.49, 0.59] }],
    })
    resetWingSplitMetaForTest({
      CAM070000d: { seam_x: 0.494, layout: 'l', l_box: [0.34, 0.31, 0.48, 0.6] },
      CAM070000v: { seam_x: 0.502, layout: 'l', l_box: [0.35, 0.31, 0.49, 0.59] },
    })
    const { host } = await mountGallery({ features: [pair] })
    host.querySelector('[data-pair-mode="split"]').click()
    await nextTick()
    const images = [...host.querySelectorAll('.gallery-image')]
    for (const img of images) {
      for (const [key, value] of Object.entries({ clientWidth: 400, clientHeight: 300, naturalWidth: 1600, naturalHeight: 1200 })) {
        Object.defineProperty(img, key, { configurable: true, value })
      }
      img.dispatchEvent(new Event('load'))
    }
    await nextTick()
    await nextTick()
    expect(images[0].style.transform).not.toContain('scaleX(-1)')
    expect(images[1].style.transform).toContain('scaleX(-1)')
    expect(images[1].dataset.mirrored).toBe('true')
  })

  it('defaults Zoom to wings and Calibrate colors to ON, applies SVG filter + wing crop, resets to wing crop, and opens lightbox on click', async () => {
    const sampleWire = btoa(String.fromCharCode(
      235, 224, 210,
      196, 188, 176,
      156, 150, 140,
      116, 112, 105,
      78, 76, 72,
      44, 43, 41
    ))
    resetWingBoxesForTest({
      CAM070000d: [{ box: [0.1, 0.15, 0.6, 0.65], conf: 0.95, file: 'DRIVE_FILE_0' }],
    })
    resetColorCalibrationForTest({
      CAM070000d: sampleWire,
    })

    const sangerFeatures = [
      {
        ...record(0, 'Mechanitis messenoides', 'deceptus'),
        image_url: 'https://wsrv.nl/?url=https://drive.google.com/uc?id=DRIVE_FILE_0&w=400&output=webp',
      },
      {
        ...record(1, 'Ithomia iphianassa', null),
        source: 'iNaturalist',
        image_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/442585012/original.jpeg',
      },
    ]

    const { host } = await mountGallery({
      features: sangerFeatures,
      sources: ['Sanger Institute', 'iNaturalist'],
    })
    const zoomToggle = host.querySelector('[data-testid="toggle-zoom-wings"]')
    const colorToggle = host.querySelector('[data-testid="toggle-calibrate-colors"]')
    expect(zoomToggle.getAttribute('aria-checked')).toBe('true')
    expect(colorToggle.getAttribute('aria-checked')).toBe('true')

    // ColorChecker SVG filter is mounted and applied to the calibrated Sanger photo
    const img = host.querySelector('.gallery-image')
    expect(host.querySelector('filter#atlas-cc-CAM070000d')).not.toBeNull()
    expect(img.style.filter).toBe('url(#atlas-cc-CAM070000d)')

    // Give img realistic layout geometry and trigger onload -> wing crop applies
    Object.defineProperty(img, 'offsetWidth', { configurable: true, value: 800 })
    Object.defineProperty(img, 'offsetHeight', { configurable: true, value: 600 })
    const container = host.querySelector('.image-viewer')
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 900 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 640 })

    img.dispatchEvent(new Event('load'))
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 10))

    // Wing crop zoomed > 100%, touch-action stays pan-y, Reset disabled at base wing crop
    const wingPct = Number(host.querySelector('.zoom-level').textContent.replace('%', ''))
    expect(wingPct).toBeGreaterThan(150)
    expect(img.style.touchAction).toBe('pan-y')
    expect(host.querySelector('.reset-btn').disabled).toBe(true)

    // Manual zoom in enables Reset, and Reset snaps back to the wing crop (not 100%)
    host.querySelector('button[aria-label="Zoom in"]').click()
    await nextTick()
    const zoomedPct = Number(host.querySelector('.zoom-level').textContent.replace('%', ''))
    expect(zoomedPct).toBeGreaterThan(wingPct)
    expect(host.querySelector('.reset-btn').disabled).toBe(false)

    host.querySelector('.reset-btn').click()
    await nextTick()
    expect(Number(host.querySelector('.zoom-level').textContent.replace('%', ''))).toBe(wingPct)

    // Dragging > 6px pans without opening the lightbox
    img.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerType: 'mouse', clientX: 100, clientY: 100 }))
    img.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerType: 'mouse', clientX: 140, clientY: 100 }))
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 140, clientY: 100 }))
    await nextTick()
    expect(document.body.querySelector('.gallery-lightbox')).toBeNull()

    // Clicking the photo (without dragging) opens the lightbox; Escape closes lightbox only
    img.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerType: 'mouse', clientX: 100, clientY: 100 }))
    img.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }))
    await nextTick()
    const lightbox = document.body.querySelector('.gallery-lightbox')
    expect(lightbox).not.toBeNull()
    const photo = lightbox.querySelector('img')
    for (const [key, value] of Object.entries({ clientWidth: 800, clientHeight: 600, naturalWidth: 2400, naturalHeight: 1800 })) {
      Object.defineProperty(photo, key, { configurable: true, value })
    }
    photo.dispatchEvent(new Event('load'))
    await nextTick()
    await nextTick()
    expect(photo.style.filter).toBe(img.style.filter)
    expect(photo.style.transform).toContain('scale(')
    lightbox.querySelector('.lb-btn').click()
    await nextTick()
    await nextTick()
    expect(photo.style.transform).toBe('')
    expect(host.querySelectorAll('filter')).toHaveLength(1)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.body.querySelector('.gallery-lightbox')).toBeNull()
    expect(host.querySelector('.image-gallery')).not.toBeNull()

    // Toggling Calibrate colors OFF removes filter; toggling Zoom to wings OFF resets to 100%
    colorToggle.click()
    await nextTick()
    expect(colorToggle.getAttribute('aria-checked')).toBe('false')
    expect(img.style.filter).toBe('')

    zoomToggle.click()
    await nextTick()
    expect(zoomToggle.getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('.zoom-level').textContent).toBe('100%')

    // Turning both back ON and stepping to an iNaturalist photo falls back cleanly to 100% uncalibrated
    colorToggle.click()
    zoomToggle.click()
    await nextTick()
    host.querySelector('.nav-next').click()
    await nextTick()
    const nextImg = host.querySelector('.gallery-image')
    Object.defineProperty(nextImg, 'offsetWidth', { configurable: true, value: 800 })
    Object.defineProperty(nextImg, 'offsetHeight', { configurable: true, value: 600 })
    nextImg.dispatchEvent(new Event('load'))
    await nextTick()
    expect(host.querySelector('.zoom-level').textContent).toBe('100%')
    expect(nextImg.style.filter).toBe('')
  })

  it('lists Cloudflare R2 in Photo source when R2 is enabled', async () => {
    setR2ConfigForTest({ base: 'https://wings-media.ithomiini-ikiam.com', hasThumbs: true })
    const { host } = await mountGallery()
    const sidebar = host.querySelector('.gallery-sidebar')
    sidebar.querySelector('.gallery-top-row .image-cache-btn').click()
    await nextTick()
    const labels = [...sidebar.querySelectorAll('#gallery-image-cache .proxy-option-name')].map(e => e.textContent)
    expect(labels).toEqual([
      'Automatic (recommended)',
      'Cloudflare R2',
      'Fast preview',
      'Full resolution (Google Drive)',
      'Low bandwidth',
      'Original URL',
    ])
  })

  it('preserves Panzoom inline transform when toggling Calibrate colors ALONE off and on (at base crop and after manual zoom)', async () => {
    const sampleWire = btoa(String.fromCharCode(
      235, 224, 210, 196, 188, 176, 156, 150, 140, 116, 112, 105, 78, 76, 72, 44, 43, 41
    ))
    resetWingBoxesForTest({
      CAM070000d: [{ box: [0.09, 0.14, 0.62, 0.60], conf: 0.95, file: 'DRIVE_FILE_0' }],
    })
    resetColorCalibrationForTest({ CAM070000d: sampleWire })

    const { host } = await mountGallery({
      features: [{
        ...record(0, 'Mechanitis messenoides', 'deceptus'),
        image_url: 'https://wsrv.nl/?url=https://drive.google.com/uc?id=DRIVE_FILE_0&w=400&output=webp',
      }],
    })
    const img = host.querySelector('.gallery-image')
    const container = host.querySelector('.image-viewer')
    Object.defineProperty(img, 'offsetWidth', { configurable: true, value: 800 })
    Object.defineProperty(img, 'offsetHeight', { configurable: true, value: 600 })
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 900 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 640 })

    img.dispatchEvent(new Event('load'))
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 40))

    const baseTransform = img.style.transform
    expect(baseTransform).toContain('scale(')
    expect(baseTransform).toContain('translate(')
    expect(img.style.filter).toBe('url(#atlas-cc-CAM070000d)')

    // Toggle Calibrate colors ALONE OFF -> transform MUST remain identical (never wiped!)
    const colorToggle = host.querySelector('[data-testid="toggle-calibrate-colors"]')
    colorToggle.click()
    await nextTick()
    expect(img.style.filter).toBe('')
    expect(img.style.transform).toBe(baseTransform)

    // Toggle Calibrate colors ALONE back ON -> filter returns and transform stays identical
    colorToggle.click()
    await nextTick()
    expect(img.style.filter).toBe('url(#atlas-cc-CAM070000d)')
    expect(img.style.transform).toBe(baseTransform)

    // Manual zoom in -> toggle Calibrate colors OFF and ON -> zoomed transform preserved
    host.querySelector('button[aria-label="Zoom in"]').click()
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 40))
    const zoomedTransform = img.style.transform
    expect(zoomedTransform).not.toBe(baseTransform)

    colorToggle.click()
    await nextTick()
    expect(img.style.filter).toBe('')
    expect(img.style.transform).toBe(zoomedTransform)

    colorToggle.click()
    await nextTick()
    expect(img.style.filter).toBe('url(#atlas-cc-CAM070000d)')
    expect(img.style.transform).toBe(zoomedTransform)
  })

  it('shows per-photo unavailable state (calibrated -> missing LUT -> calibrated) without mutating global preference, and guards late wing-box arrival', async () => {
    const sampleWire = btoa(String.fromCharCode(
      235, 224, 210, 196, 188, 176, 156, 150, 140, 116, 112, 105, 78, 76, 72, 44, 43, 41
    ))
    resetWingBoxesForTest({
      CAM070000d: [{ box: [0.1, 0.15, 0.6, 0.65], conf: 0.95, file: 'FILE_CAL_1' }],
      CAM070001d: [{ box: [0.1, 0.15, 0.6, 0.65], conf: 0.95, file: 'FILE_NOLUT_2' }],
      CAM070002d: [{ box: [0.1, 0.15, 0.6, 0.65], conf: 0.95, file: 'FILE_CAL_3' }],
    })
    resetColorCalibrationForTest({
      CAM070000d: sampleWire,
      CAM070002d: sampleWire,
    })

    const { host } = await mountGallery({
      features: [
        { ...record(0, 'Mechanitis messenoides', 'deceptus'), image_url: 'https://drive.google.com/uc?id=FILE_CAL_1' },
        { ...record(1, 'Mechanitis messenoides', 'deceptus'), image_url: 'https://drive.google.com/uc?id=FILE_NOLUT_2' },
        { ...record(2, 'Mechanitis messenoides', 'deceptus'), image_url: 'https://drive.google.com/uc?id=FILE_CAL_3' },
      ],
    })
    const colorToggle = host.querySelector('[data-testid="toggle-calibrate-colors"]')
    const img = () => host.querySelector('.gallery-image')

    // Photo 1: calibrated
    expect(colorToggle.getAttribute('aria-checked')).toBe('true')
    expect(colorToggle.classList.contains('is-unavailable')).toBe(false)
    expect(img().style.filter).toBe('url(#atlas-cc-CAM070000d)')

    // Photo 2: missing LUT -> preference stays true, switch clearly marks per-photo unavailable
    host.querySelector('.nav-next').click()
    await nextTick()
    expect(colorToggle.getAttribute('aria-checked')).toBe('true')
    expect(colorToggle.classList.contains('is-unavailable')).toBe(true)
    expect(colorToggle.getAttribute('title')).toContain('No ColorChecker data for this photo')
    expect(img().style.filter).toBe('')

    // Photo 3: calibrated again -> automatically active without user re-toggling
    host.querySelector('.nav-next').click()
    await nextTick()
    expect(colorToggle.getAttribute('aria-checked')).toBe('true')
    expect(colorToggle.classList.contains('is-unavailable')).toBe(false)
    expect(img().style.filter).toBe('url(#atlas-cc-CAM070002d)')
  })

  it('does not override manual zoom when late-arriving wing boxes resolve, and surfaces wing-box fetch errors', async () => {
    resetWingBoxesForTest(null)
    let resolveBoxes
    const delayedLoader = () => new Promise(resolve => { resolveBoxes = resolve })
    ensureWingBoxes(delayedLoader)

    const { host } = await mountGallery({
      features: [{ ...record(0, 'Mechanitis messenoides', 'deceptus'), image_url: 'https://drive.google.com/uc?id=LATE_FILE' }],
    })
    const img = host.querySelector('.gallery-image')
    const container = host.querySelector('.image-viewer')
    Object.defineProperty(img, 'offsetWidth', { configurable: true, value: 800 })
    Object.defineProperty(img, 'offsetHeight', { configurable: true, value: 600 })
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 900 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 640 })

    img.dispatchEvent(new Event('load'))
    await nextTick()
    expect(host.querySelector('.zoom-level').textContent).toBe('100%')

    // User manually zooms before wing boxes finish loading
    host.querySelector('button[aria-label="Zoom in"]').click()
    await nextTick()
    const manualPct = host.querySelector('.zoom-level').textContent
    expect(Number(manualPct.replace('%', ''))).toBeGreaterThan(100)

    // Late wing boxes arrive -> must NOT overwrite user's manual zoom
    resolveBoxes({ CAM070000d: [{ box: [0.2, 0.2, 0.5, 0.5], conf: 0.95, file: 'LATE_FILE' }] })
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(host.querySelector('.zoom-level').textContent).toBe(manualPct)
  })

  it('surfaces a failed wing-box index fetch on both toggles without mutating user preference, and retries on toggle', async () => {
    let failBoxes = true
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes('wing_boxes_app.json')) {
        if (failBoxes) return { ok: false, status: 503 }
        return {
          ok: true,
          json: async () => ({ CAM070000d: [{ box: [0.1, 0.15, 0.6, 0.65], conf: 0.95, file: 'ERR_FILE' }] }),
        }
      }
      return { ok: true, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)
    resetWingBoxesForTest(null)

    try {
      const { host } = await mountGallery({
        features: [{ ...record(0, 'Mechanitis messenoides', 'deceptus'), image_url: 'https://drive.google.com/uc?id=ERR_FILE' }],
      })
      await new Promise(resolve => setTimeout(resolve, 15))
      await nextTick()

      const zoomToggle = host.querySelector('[data-testid="toggle-zoom-wings"]')
      const colorToggle = host.querySelector('[data-testid="toggle-calibrate-colors"]')

      expect(zoomToggle.getAttribute('aria-checked')).toBe('true')
      expect(colorToggle.getAttribute('aria-checked')).toBe('true')
      expect(zoomToggle.classList.contains('is-unavailable')).toBe(true)
      expect(colorToggle.classList.contains('is-unavailable')).toBe(true)
      expect(zoomToggle.getAttribute('title')).toContain('failed to load')
      expect(colorToggle.getAttribute('title')).toContain('failed to load')

      // Recover network and toggle Zoom to wings OFF -> ON to retry cleanly
      failBoxes = false
      zoomToggle.click()
      await nextTick()
      zoomToggle.click()
      await new Promise(resolve => setTimeout(resolve, 15))
      await nextTick()

      expect(zoomToggle.classList.contains('is-unavailable')).toBe(false)
      expect(zoomToggle.getAttribute('title')).not.toContain('failed to load')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('prevents offscreen lazy FallbackImage thumbnails from blacklisting their specimen R2 ROI', async () => {
    vi.useFakeTimers()
    const previousImage = global.Image
    const probedUrls = []
    class FastProbeImage {
      set src(value) {
        this._src = value
        if (!value) return
        probedUrls.push(value)
        setTimeout(() => this.onload?.(), 10)
      }
      get src() { return this._src }
    }
    global.Image = FastProbeImage
    setR2ConfigForTest({ base: 'https://wings-media.ithomiini-ikiam.com', hasThumbs: true })

    const host = document.createElement('div')
    document.body.append(host)
    const driveUrl = 'https://drive.google.com/uc?id=LAZY_THUMB_SPECIMEN'
    const app = createApp(FallbackImage, {
      candidates: getImageUrlCandidates(driveUrl, { width: 400 }),
      alt: 'Lazy specimen',
      loading: 'lazy',
    })
    app.mount(host)
    mounted.push({ app, host })

    try {
      // Advance well past the 3s stall timer without loading the offscreen lazy thumbnail
      await vi.advanceTimersByTimeAsync(10_000)
      expect(probedUrls).toHaveLength(0)
      // Specimen's R2 ROI must NOT be blacklisted
      expect(getProxiedUrl(driveUrl, { width: 2000 }))
        .toBe('https://wings-media.ithomiini-ikiam.com/v1/roi/LAZY_THUMB_SPECIMEN.webp')
    } finally {
      global.Image = previousImage
      vi.useRealTimers()
    }
  })

  it('snapshots lightbox candidates so R2 -> wsrv errors cleanly fall through to lh3 and show error fallback if all fail', async () => {
    setR2ConfigForTest({ base: 'https://wings-media.ithomiini-ikiam.com', hasThumbs: true })
    const host = document.createElement('div')
    document.body.append(host)
    const driveUrl = 'https://drive.google.com/uc?id=LB_FALLBACK_1'
    const app = createApp(GalleryPhotoLightbox, {
      open: true,
      src: 'https://wings-media.ithomiini-ikiam.com/v1/roi/LB_FALLBACK_1.webp',
      originalUrl: driveUrl,
      alt: 'Specimen',
      caption: 'Hypomenitis libethris',
    })
    app.mount(host)
    mounted.push({ app, host })
    await nextTick()

    const lbImg = () => document.body.querySelector('.gallery-lightbox img')
    expect(lbImg().getAttribute('src')).toBe('https://wings-media.ithomiini-ikiam.com/v1/roi/LB_FALLBACK_1.webp')

    // R2 fails -> wsrv
    lbImg().dispatchEvent(new Event('error'))
    await nextTick()
    expect(lbImg().getAttribute('src')).toContain('https://wsrv.nl/')

    // wsrv fails -> lh3 (never skipped!)
    lbImg().dispatchEvent(new Event('error'))
    await nextTick()
    expect(lbImg().getAttribute('src')).toBe('https://lh3.googleusercontent.com/d/LB_FALLBACK_1=w2400')

    // Exhaust remaining tiers -> explicit error message + Open original link
    lbImg().dispatchEvent(new Event('error'))
    await nextTick()
    lbImg().dispatchEvent(new Event('error'))
    await nextTick()
    lbImg().dispatchEvent(new Event('error'))
    await nextTick()
    expect(document.body.querySelector('.gallery-lightbox .lb-error')?.textContent).toContain('Failed to load photo')
    expect(document.body.querySelector('.gallery-lightbox .lb-link')?.getAttribute('href'))
      .toBe('https://drive.google.com/file/d/LB_FALLBACK_1/view')
  })

  it('keeps a speculative fallback race winner active across subsequent tier-status updates', async () => {
    vi.useFakeTimers()
    const previousImage = global.Image
    class InstantFallbackImage {
      set src(value) {
        this._src = value
        if (!value) return
        setTimeout(() => this.onload?.(), 10)
      }
      get src() { return this._src }
    }
    global.Image = InstantFallbackImage
    setR2ConfigForTest({ base: 'https://wings-media.ithomiini-ikiam.com', hasThumbs: true })

    try {
      const specimen = {
        ...record(0, 'Hypomenitis libethris', 'libethris'),
        image_url: 'https://drive.google.com/uc?id=RACE_FILE_1',
      }
      const { host } = await mountGallery({ features: [specimen] })
      await nextTick()

      const img = () => host.querySelector('.gallery-image')
      expect(img().getAttribute('src')).toBe('https://wings-media.ithomiini-ikiam.com/v1/roi/RACE_FILE_1.webp')

      // Advance past 3s stall race so wsrv wins without blacklisting R2
      await vi.advanceTimersByTimeAsync(3_100)
      await nextTick()
      const winnerSrc = img().getAttribute('src')
      expect(winnerSrc).toContain('https://wsrv.nl/')

      // Photo finishes loading from winner
      img().dispatchEvent(new Event('load'))
      await nextTick()

      // Subsequent tier-status change (e.g. lh3 probe settling) must NOT blank/reload the slow R2 URL
      getProxyState().tierStatus.value.lh3 = 'ok'
      await nextTick()
      expect(img().getAttribute('src')).toBe(winnerSrc)
    } finally {
      global.Image = previousImage
      vi.useRealTimers()
    }
  })

  it('marks calibration unavailable when wing_boxes_app.json loads empty even if color LUTs are ready', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes('wing_boxes_app.json')) {
        return { ok: true, json: async () => ({}) }
      }
      if (String(url).includes('color_luts.json')) {
        return {
          ok: true,
          json: async () => ({
            v: 1,
            enc: 'patch6x3_u8_b64',
            p: { CAM070000d: '29zhvsHGl5qgZWVqMzU5ExQW' },
          }),
        }
      }
      return { ok: false, status: 404 }
    })
    vi.stubGlobal('fetch', fetchMock)
    resetWingBoxesForTest(null)
    resetColorCalibrationForTest(null)

    try {
      const specimen = {
        ...record(0, 'Hypomenitis libethris', 'libethris'),
        image_url: 'https://drive.google.com/uc?id=FILE_EMPTY_BOX',
      }
      const { host } = await mountGallery({ features: [specimen] })
      await new Promise(resolve => setTimeout(resolve, 15))
      await nextTick()

      // Verify color LUTs actually loaded ready (not empty) while wing boxes loaded empty
      expect(hasColorLut('CAM070000d')).toBe(true)
      const calToggle = host.querySelector('[data-testid="toggle-calibrate-colors"]')
      expect(calToggle).toBeTruthy()
      expect(calToggle.classList.contains('is-unavailable')).toBe(true)
      expect(calToggle.getAttribute('title')).toContain('not available')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('defaults automatically to Split (D | V) on compact mobile viewports (<= 767.98px)', async () => {
    const origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn((query) => ({
      matches: query.includes('max-width: 767.98px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    try {
      resetWingBoxesForTest(pairBoxes)
      resetWingSplitMetaForTest(pairSplitMeta)
      const { host } = await mountGallery({ features: [pair] })
      expect(host.querySelector('[data-testid="split-wing-composite"]')).not.toBeNull()
      expect(host.querySelector('[data-pair-mode="split"]').getAttribute('aria-pressed')).toBe('true')
    } finally {
      window.matchMedia = origMatchMedia
    }
  })

  it('never mirrors handwritten tray labels in full-photo mode for a mirrored 2-wing pair and exits lightbox Split if delayed metadata is u', async () => {
    const mirroredMeta = {
      CAM070000d: { seam_x: 0.49, layout: 'l', l_box: [0.33, 0.31, 0.47, 0.58] },
      CAM070000v: { seam_x: 0.49, layout: 'l', l_box: [0.33, 0.31, 0.47, 0.58] },
    }
    resetWingBoxesForTest(pairBoxes)
    resetWingSplitMetaForTest(mirroredMeta)
    const { host } = await mountGallery({ features: [pair] })
    // Switch to Split (D | V) while Zoom to wings is ON -> Split is active
    host.querySelector('[data-pair-mode="split"]').click()
    await nextTick()
    expect(host.querySelector('[data-testid="split-wing-composite"]')).not.toBeNull()
    for (const img of host.querySelectorAll('.split-half img')) {
      for (const [key, value] of Object.entries({ clientWidth: 400, clientHeight: 300, naturalWidth: 1600, naturalHeight: 1200 })) {
        Object.defineProperty(img, key, { configurable: true, value })
      }
      img.dispatchEvent(new Event('load'))
    }
    await nextTick()
    await nextTick()
    expect(host.querySelector('[data-badge="Ventral"]').textContent).toContain('↔')

    // Turn Zoom to wings OFF -> falls back to unmirrored side-by-side (never mirrors tray labels)
    host.querySelector('[data-testid="toggle-zoom-wings"]').click()
    await nextTick()
    expect(host.querySelector('[data-testid="split-wing-composite"]')).toBeNull()
    expect(host.querySelector('.photo-pair')).not.toBeNull()

    // Turn Zoom to wings back ON -> Split is restored automatically
    host.querySelector('[data-testid="toggle-zoom-wings"]').click()
    await nextTick()
    expect(host.querySelector('[data-testid="split-wing-composite"]')).not.toBeNull()

    // Open Lightbox in Split and toggle full tray -> renders unmirrored .lb-tray-pair
    const [dorsalImg, ventralImg] = host.querySelectorAll('.split-half img')
    dorsalImg.dispatchEvent(new Event('load'))
    ventralImg.dispatchEvent(new Event('load'))
    await nextTick()
    dorsalImg.click()
    await nextTick()
    document.querySelector('[data-testid="lightbox-view-toggle"] button:nth-child(1)').click()
    await nextTick()
    expect(document.querySelector('.gallery-lightbox [data-testid="split-wing-composite"]')).not.toBeNull()
    document.querySelector('.gallery-lightbox [data-testid="lightbox-toggle-tray"]').click()
    await nextTick()
    expect(document.querySelector('.gallery-lightbox [data-testid="lightbox-tray-pair"]')).not.toBeNull()
    expect(document.querySelector('.gallery-lightbox [data-testid="split-wing-composite"]')).toBeNull()

    // Delayed metadata disqualifying pair as 'u' exits Lightbox Split immediately
    resetWingSplitMetaForTest({
      CAM070000d: { seam_x: 0.5, layout: 'u' },
      CAM070000v: { seam_x: 0.49, layout: 'l', l_box: [0.33, 0.31, 0.47, 0.58] },
    })
    await nextTick()
    const remainingBtns = [...document.querySelectorAll('.gallery-lightbox [data-testid="lightbox-view-toggle"] button')]
    expect(remainingBtns.map(b => b.textContent.trim())).toEqual(['Dorsal', 'Ventral'])
    expect(remainingBtns[0].getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.gallery-lightbox [data-testid="lightbox-tray-pair"]')).toBeNull()
  })
})
