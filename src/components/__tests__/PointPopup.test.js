// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import { useDatasetStore } from '../../stores/datasetStore'
import { useDataStore } from '../../stores/data'
import { useAreaSummaryStore } from '../../stores/areaSummary'
import PointPopup from '../PointPopup.vue'
import { getProxyState, resetProxyStateForTest } from '../../utils/imageProxy'
import { resetWingBoxesForTest, resetWingSplitMetaForTest } from '../../composables/useWingBoxes'

const mounted = []
afterEach(() => {
  for (const { app, host } of mounted.splice(0)) { app.unmount(); host.remove() }
  resetProxyStateForTest()
  resetWingBoxesForTest()
})

function mount(props) {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(PointPopup, props)
  app.use(createPinia())
  app.mount(host)
  mounted.push({ app, host })
  return host
}

const points = ['Suchipakari', 'Rio Pusuno', 'San Pedro de Arajuno', 'Y de Misahualli', '<img src=x onerror=alert(1)>']
  .map((collection_location, index) => ({
    id: `CAM0000${index + 1}`, source: 'Sanger Institute', collection_location,
    lat: -1 - index * 0.06, lng: -77.6, country: 'Ecuador',
    scientific_name: index % 2 ? 'Mechanitis lysimnia' : 'Mechanitis polymnia',
    subspecies: index % 2 ? 'lysimnia' : 'polymnia', observation_date: '18-Jan-22'
  }))

describe('PointPopup', () => {
  it('links positive yield to the exact specimen and labels manifest evidence separately', () => {
    const report = 'https://tolqc.cog.sanger.ac.uk/meier/insects/Mechanitis_polymnia/'
    const point = { ...points[0], sequencing_status: 'Sequenced', sequencing_tolid: 'ilMecPoly75', sequencing_url: report }
    const coordinates = { lat: point.lat, lng: point.lng }
    const host = mount({ coordinates, points: [point] })
    expect(host.querySelector('a[href*="tolqc"]').href).toBe(report)
    expect(host.textContent).toContain('ilMecPoly75')
    expect(host.querySelector('.details-section').textContent).toContain('Sequencing')
    const other = mount({ coordinates, points: [{ ...point, sequencing_status: 'Manifest only' }] })
    expect(other.querySelector('a[href*="tolqc"]')).toBeNull()
    expect(other.textContent).toContain('No ToLQC yield yet')
    const tissueOnly = mount({ coordinates, points: [{ ...point, sequencing_status: 'Tissue only' }] })
    expect(tissueOnly.textContent).toContain('Tissue only')
    expect(tissueOnly.querySelector('.status-badge').getAttribute('title')).toBe(
      'Tissue recorded in tube fields or as wet-preserved material, with no sequencing submission recorded.'
    )
    const missing = mount({ coordinates, points: [{ ...point, sequencing_status: 'Unverified' }] })
    expect(missing.textContent).toContain('No tube tissue logged')
    expect(missing.textContent).not.toContain('Unverified')
    expect(missing.querySelector('.status-badge').getAttribute('title')).toBe(
      'No tissue is logged in the tube fields. Includes released and unpreserved butterflies, dry vouchers, and specimens whose tissue status is unclear.'
    )
    expect(missing.querySelector('a[href*="tolqc"]')).toBeNull()
    const published = mount({ coordinates, points: [{ ...point, source: 'Dore et al. (2022)', sequencing_status: 'Published' }] })
    expect(published.textContent).toContain('Record type')
    expect(published.textContent).not.toContain('Sequencing')
  })

  it('shows both possible rings when the sex is unknown', () => {
    const point = { ...points[0], mimicry_ring: 'Sex-dependent', mimicry_ring_male: 'Agnosia', mimicry_ring_female: 'Doto' }
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [point] })
    expect(host.textContent).toContain('Sex unknown · Male Agnosia · Female Doto')
  })

  it('shows Heliconiini and cross-tribe rings', () => {
    const ringOf = record => {
      const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [{ ...points[0], tribe: 'Heliconiini', ...record }] })
      return [...host.querySelectorAll('.detail-row')].find(row => row.querySelector('dt')?.textContent === 'Mimicry ring')
        ?.querySelector('dd').textContent
    }
    expect(ringOf({ scientific_name: 'Heliconius erato', mimicry_ring: 'Phyllis' })).toBe('Phyllis')
    expect(ringOf({ scientific_name: 'Eueides isabella', mimicry_ring: 'Hermias' })).toBe('Hermias')
    expect(ringOf({ scientific_name: 'Heliconius nattereri', mimicry_ring: 'Sex-dependent',
      mimicry_ring_male: 'Eurimedia', mimicry_ring_female: 'Unknown' })).toBe('Sex unknown · Male Eurimedia · Female Unknown')
    expect(ringOf({ scientific_name: 'Speyeria cybele', mimicry_ring: 'Unknown' })).toBeUndefined()
  })

  it('opens clusters on a species overview with sites, then drills into specimens', async () => {
    let focused = null
    const host = mount({
      coordinates: { lat: -1, lng: -77.6 }, points, isCluster: true,
      onFocusSite: site => { focused = site }
    })
    expect(host.querySelector('.site-summary')).not.toBeNull()
    expect(host.querySelector('.photo-container')).toBeNull()
    expect(host.textContent).toContain('5individuals')
    const rows = [...host.querySelectorAll('.species-row')]
    expect(rows.map(row => row.querySelector('.species-row-name').textContent)).toEqual(['Mechanitis polymnia', 'Mechanitis lysimnia'])
    expect(rows[0].querySelector('.species-row-count').textContent).toBe('3')

    expect(host.querySelectorAll('.cluster-site')).toHaveLength(4)
    expect(host.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(host.querySelector('img')).toBeNull()
    host.querySelector('[aria-label="Focus Suchipakari on map"]').click()
    expect(focused.name).toBe('Suchipakari')
    expect(focused.recordCount).toBe(1)
    const mapsLink = [...host.querySelectorAll('.cluster-site')]
      .find(row => row.textContent.includes('Suchipakari')).querySelector('.locality-map-link')
    expect(new URL(mapsLink.href).searchParams.get('query')).toBe('-1,-77.6')
    expect(mapsLink.target).toBe('_blank')
    expect(mapsLink.rel).toContain('noopener')
    host.querySelector('.cluster-sites-toggle').click()
    await nextTick()
    expect(host.querySelectorAll('.cluster-site')).toHaveLength(5)

    rows[1].click()
    await nextTick()
    expect(host.querySelector('.site-summary')).toBeNull()
    expect(host.querySelector('.photo-container')).not.toBeNull()
    // Two species to choose from, folded away; the chosen species has one subspecies, shown as text.
    expect(host.querySelector('.taxon-switch').open).toBe(false)
    expect(host.querySelector('.taxon-switch summary').textContent).toBe('Change species')
    expect(host.querySelectorAll('.taxonomy-select')).toHaveLength(1)
    expect(host.querySelector('.taxonomy-select').value).toBe('Mechanitis lysimnia')
    expect(host.querySelector('.taxon h2').textContent).toBe('Mechanitis lysimnia')
    expect(host.querySelector('.subspecies').textContent).toBe('subsp. lysimnia')
    // A record of a cluster shows its own place, not the middle of the cluster.
    expect(host.querySelector('.location-name').textContent).toBe('Rio Pusuno, Ecuador')
    expect(host.querySelector('.coords').textContent).toBe('-1.0600, -77.6000')
    expect(host.querySelector('.goat-section')).toBeNull()
    host.querySelector('.popup-back').click()
    await nextTick()
    expect(host.querySelector('.site-summary')).not.toBeNull()
  })

  it('opens a site with several species on the overview unless a species was requested', async () => {
    const site = points.slice(0, 2).map(point => ({ ...point, collection_location: 'Suchipakari', lat: -1 }))
    const overview = mount({ coordinates: { lat: -1, lng: -77.6 }, points: site })
    expect(overview.querySelector('.summary-name').textContent).toBe('Suchipakari, Ecuador')
    const direct = mount({ coordinates: { lat: -1, lng: -77.6 }, points: site, initialSpecies: 'Mechanitis lysimnia' })
    expect(direct.querySelector('.site-summary')).toBeNull()
    expect(direct.querySelector('.popup-back')).not.toBeNull()
    expect(direct.querySelector('.location-name').textContent).toBe('Suchipakari, Ecuador')
  })

  it('shows the place, date and coordinates of one record in one group', () => {
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [points[0]] })
    expect(host.querySelector('.photo-container')).not.toBeNull()
    expect([...host.querySelectorAll('.location-name, .record-date, .location-summary .coords')].map(element => element.textContent))
      .toEqual(['Suchipakari, Ecuador', '18 Jan 2022', '-1.0000, -77.6000'])
    expect(new URL(host.querySelector('.location-summary .locality-map-link').href).searchParams.get('query')).toBe('-1,-77.6')
    expect(host.querySelector('.cluster-sites')).toBeNull()
    expect(host.querySelector('.cluster-sites-toggle')).toBeNull()
  })

  it('returns from a record to the same place and row of a long species list', async () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ ...points[0], id: `r${index}`, scientific_name: `Mechanitis species${String(index).padStart(2, '0')}`, subspecies: null }))
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: many })
    const card = host.querySelector('.point-popup')
    const list = () => host.querySelector('.species-summary')
    list().scrollTop = 640
    card.scrollTop = 120
    const row = [...host.querySelectorAll('.species-row')].at(-3)
    const name = row.querySelector('.species-row-name').textContent
    row.click()
    await nextTick(); await nextTick()
    expect(host.querySelector('.taxon h2').textContent).toBe(name)
    expect(card.scrollTop).toBe(0)
    expect(document.activeElement).toBe(host.querySelector('.popup-back'))
    host.querySelector('.popup-back').click()
    await nextTick(); await nextTick()
    expect([list().scrollTop, card.scrollTop]).toEqual([640, 120])
    expect(document.activeElement.querySelector('.species-row-name').textContent).toBe(name)
  })

  it('opens the area summary around the record', () => {
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [points[1]] })
    host.querySelector('.summarise-btn').click()
    expect(useAreaSummaryStore().centre).toEqual({ lat: points[1].lat, lng: points[1].lng })
  })

  it('labels a borrowed photo and opens the pictured specimen', async () => {
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [points[0]] })
    useDatasetStore().photoLookup['mechanitis polymnia'] = {
      url: 'https://example.org/other.jpg', id: 'CAM99999', ventral_image_url: 'https://example.org/other-v.jpg',
    }
    await nextTick()
    expect(host.querySelector('.photo-indicator').textContent.trim()).toBe('Another specimen of this species')
    host.querySelector('[aria-label="Ventral"]').click()
    await nextTick()
    expect(host.querySelector('img[aria-hidden="false"]').src).toContain('other-v.jpg')
    host.querySelector('.expand-btn').click()
    expect(useDataStore().gallerySelection.individualId).toBe('CAM99999')
  })

  it('defaults paired specimens to Dorsal on desktop with 1-click Split/D/V switching, defaults to Split on mobile, resets between individuals and hides single-side controls', async () => {
    resetWingBoxesForTest({
      CAM00001d: [{ box: [0.35, 0.3, 0.65, 0.6], file: 'DRIVE_D1' }],
      CAM00001v: [{ box: [0.35, 0.3, 0.65, 0.6], file: 'DRIVE_V1' }],
    })
    resetWingSplitMetaForTest({
      CAM00001d: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
      CAM00001v: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
    })
    const pair = { ...points[0], image_url: 'https://drive.google.com/uc?id=DRIVE_D1', ventral_image_url: 'https://drive.google.com/uc?id=DRIVE_V1' }
    const single = { ...points[0], id: 'CAM00002', image_url: 'https://example.org/single.jpg' }
    const open = vi.fn()
    const props = { coordinates: { lat: -1, lng: -77.6 }, points: [pair, single], onOpenGallery: open }
    const host = mount(props)
    const visible = () => host.querySelector('.photo-container > img[aria-hidden="false"]').src
    // Desktop defaults to classic Dorsal with Split button right beside D / V
    expect(host.querySelector('.photo-sides [aria-pressed="true"]').textContent).toBe('D')
    expect(visible()).toContain('DRIVE_D1')
    host.querySelector('[aria-label="Split dorsal and ventral"]').click()
    await nextTick()
    expect(host.querySelector('[data-testid="split-wing-composite"]')).not.toBeNull()
    expect(host.querySelector('.photo-sides [aria-pressed="true"]').textContent).toBe('Split')
    host.querySelector('[aria-label="Dorsal"]').click()
    await nextTick()
    expect(visible()).toContain('DRIVE_D1')
    host.querySelector('[aria-label="Ventral"]').click()
    await nextTick()
    expect(visible()).toContain('DRIVE_V1')
    expect(host.querySelector('.photo-sides [aria-pressed="true"]').textContent).toBe('V')
    expect(open).not.toHaveBeenCalled()
    host.querySelector('.expand-btn').click()
    expect(useDataStore().gallerySelection.photoUrl).toBe(pair.image_url)
    const select = host.querySelector('.individual-select')
    select.value = '1'
    select.dispatchEvent(new Event('change'))
    await nextTick()
    expect(host.querySelector('.photo-sides')).toBeNull()
    expect(visible()).toContain('single.jpg')
    select.value = '0'
    select.dispatchEvent(new Event('change'))
    await nextTick()
    expect(host.querySelector('.photo-sides [aria-pressed="true"]').textContent).toBe('D')

    // Mobile (<= 767.98px) automatically defaults to Split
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
      const mobileHost = mount(props)
      await nextTick()
      expect(mobileHost.querySelector('[data-testid="split-wing-composite"]')).not.toBeNull()
      expect(mobileHost.querySelector('.photo-sides [aria-pressed="true"]').textContent).toBe('Split')
    } finally {
      window.matchMedia = origMatchMedia
    }
  })

  it('returns to dorsal and removes the switch when the last ventral candidate fails', async () => {
    getProxyState().mode.value = 'off' // One direct candidate per side.
    const pair = { ...points[0], image_url: 'https://example.org/d.jpg', ventral_image_url: 'https://example.org/v.jpg' }
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [pair] })
    const visible = () => host.querySelector('.photo-container img[aria-hidden="false"]')
    host.querySelector('[aria-label="Ventral"]').click()
    await nextTick()
    expect(visible().src).toBe(pair.ventral_image_url)
    visible().dispatchEvent(new Event('error'))
    await nextTick()
    expect(visible().src).toBe(pair.image_url)
    expect(host.querySelector('.photo-sides')).toBeNull()
    expect(host.querySelector('.expand-btn')).not.toBeNull()
    expect(host.querySelector('.no-photo')).toBeNull()
  })

  it('identifies a ventral-only specimen without offering a switch', () => {
    const point = { ...points[0], image_url: 'https://example.org/v.jpg', image_side: 'ventral' }
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [point] })
    expect(host.querySelector('.wing-label').textContent).toBe('Ventral')
    expect(host.querySelector('.photo-sides')).toBeNull()
  })

  it('opens the gallery from a click on the record photo, once per click', async () => {
    let opened = 0
    const withPhoto = { ...points[0], image_url: 'https://example.org/photo.jpg' }
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [withPhoto], onOpenGallery: () => { opened++ } })
    await nextTick()
    const photo = host.querySelector('.photo-container')
    expect(photo.querySelector('.photo-indicator')).toBeNull()
    expect(photo.classList.contains('photo-openable')).toBe(true)
    photo.querySelector('img').click()
    expect(opened).toBe(1)
    host.querySelector('.expand-btn').click()
    expect(opened).toBe(2)
    expect(host.querySelector('.expand-btn').getAttribute('aria-label')).toBe('Open photo in the gallery')

    const without = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [points[1]], onOpenGallery: () => { opened++ } })
    without.querySelector('.photo-container').click()
    expect(opened).toBe(2)
    expect(without.querySelector('.photo-container').classList.contains('photo-openable')).toBe(false)
  })

  it('shows "No photo" with no gallery action when every photo source fails', async () => {
    let opened = 0
    const withPhoto = { ...points[0], image_url: 'https://example.org/broken.jpg' }
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [withPhoto], onOpenGallery: () => { opened++ } })
    await nextTick()
    // Each candidate (proxy, then direct) fails in turn; the last failure gives up.
    for (let i = 0; i < 5 && host.querySelector('.photo-container img'); i++) {
      host.querySelector('.photo-container img').dispatchEvent(new Event('error'))
      await nextTick()
    }
    const photo = host.querySelector('.photo-container')
    expect(photo.querySelector('img')).toBeNull()
    expect(photo.textContent).toContain('No photo')
    expect(photo.classList.contains('photo-openable')).toBe(false)
    expect(host.querySelector('.expand-btn')).toBeNull()
    expect(host.querySelector('.photo-indicator')).toBeNull()
    photo.click()
    expect(opened).toBe(0)
  })

  it('tries the next photo source when the first one fails', async () => {
    const withPhoto = { ...points[0], image_url: 'https://example.org/photo.jpg' }
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [withPhoto] })
    await nextTick()
    const first = host.querySelector('.photo-container img').getAttribute('src')
    host.querySelector('.photo-container img').dispatchEvent(new Event('error'))
    await nextTick()
    const second = host.querySelector('.photo-container img')
    expect(second).not.toBeNull()
    expect(second.getAttribute('src')).not.toBe(first)
    expect(host.querySelector('.expand-btn')).not.toBeNull()
  })

  it('shows a one-record popup without choices or counts of 1', () => {
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [points[0]] })
    expect(host.querySelectorAll('select')).toHaveLength(0)
    expect(host.querySelector('.taxon-switch')).toBeNull()
    expect(host.querySelector('.taxon').textContent).toBe('Mechanitis polymniasubsp. polymnia')
    expect(host.querySelector('.stepper')).toBeNull()
    expect(host.querySelector('.sex-stats')).toBeNull()
    expect(host.querySelector('.details-section').textContent).not.toContain('Sex')
  })

  it('counts the males, females and records without a sex at one site', () => {
    const sexes = ['male', 'female', 'female', null, 'male', 'female']
    const site = sexes.map((sex, index) => ({ ...points[0], id: `CAM1000${index}`, sex }))
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: site })
    const counts = [...host.querySelectorAll('.location-summary .sex-stats .sex-count')].map(el => el.textContent.trim())
    expect(counts).toEqual(['♂ 2', '♀ 3', '? 1'])
  })

  it('shows both ends of a GBIF range date, with the date as recorded in the tooltip', () => {
    const record = { ...points[0], id: '4953915499', source: 'GBIF (Other Institutions)', observation_date: '1997-11-07/1997-11-10' }
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [record] })
    const date = host.querySelector('.record-date')
    expect(date.textContent).toBe('7–10 Nov 1997')
    expect(date.title).toBe('1997-11-07/1997-11-10')
  })

  it('describes an iNaturalist observation by its photo, credit and link, never by another specimen or a raw timestamp', () => {
    const record = { ...points[0], id: '5217272401', subspecies: null, source: 'iNaturalist', sequencing_status: 'Observation',
      collection_location: 'Vila Jaraguá, São Paulo - SP, Brasil', country: 'Brazil', observation_date: '2025-06-26T10:34',
      image_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/527578638/original.jpg', observation_url: 'https://www.inaturalist.org/observations/293137632' }
    const host = mount({ coordinates: { lat: -23.460185, lng: -46.757357 }, points: [record, { ...record, id: '5217272402', image_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/1/original.jpg' }] })
    expect(host.querySelector('.location-name').textContent).toBe('Vila Jaraguá, São Paulo, Brazil')
    expect(host.querySelector('.record-date').textContent).toBe('26 Jun 2025')
    expect(host.querySelector('.record-date').title).toBe('2025-06-26T10:34')
    expect(host.querySelector('figcaption').textContent).toBe('Photo: paularomano · CC0View on iNaturalist ')
    expect(host.querySelector('.subspecies')).toBeNull()
    expect(host.querySelector('.details-section')).toBeNull()
    expect(host.querySelector('.photo-container img').alt).toBe('Mechanitis polymnia, field photograph')
    expect(host.querySelector('.record-id-text').textContent).toBe('GBIF 5217272401')
    expect(host.querySelector('.individual-select').selectedOptions[0].textContent).toBe('Record 1 of 2')
    return nextTick(() => host.querySelector('[aria-label="Next record"]').click()).then(nextTick).then(() => {
      expect(host.querySelector('.record-id-text').textContent).toBe('GBIF 5217272402')
      expect(host.querySelector('figcaption span').textContent).toBe('See iNaturalist for credit')
      expect(host.querySelector('[aria-label="Next record"]').disabled).toBe(true)
    })
  })

  it('never spells out a specimen ID, in text, tooltips, labels or the photo description, until it is copied', async () => {
    const site = [0, 1].map(i => ({ ...points[0], id: `CAM0000${i + 1}`, image_url: 'https://example.org/d.jpg' }))
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: site })
    await nextTick()
    expect(host.innerHTML).not.toContain('CAM0000')
    expect(host.querySelector('.photo-container img').alt).toBe('Mechanitis polymnia, dorsal side')
    expect([...host.querySelectorAll('.individual-select option')].map(el => el.textContent)).toEqual(['Specimen 1 of 2', 'Specimen 2 of 2'])
  })

  it('copies the specimen ID from its button, and shows it only then', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [points[0]] })
    const button = host.querySelector('button.single-individual-id')
    expect(button.getAttribute('aria-label')).toBe('Copy specimen ID')
    expect(button.querySelector('.record-id-text').textContent).toBe('Specimen ID')
    button.click()
    for (let i = 0; i < 3; i++) { await Promise.resolve(); await nextTick() }
    expect(writeText).toHaveBeenCalledWith('CAM00001')
    expect(button.getAttribute('title')).toBe('Copied')
    expect(button.querySelector('.record-id-live').textContent).toBe('Record ID copied')
    expect(button.querySelector('.record-id-text').textContent).toBe('CAM00001')
  })

  it('says nothing was copied when both copy methods fail, and leaves the ID selected to copy by hand', async () => {
    const writeText = vi.fn(async () => { throw new Error('denied') })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const execCommand = vi.fn(() => false)
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [points[0]] })
    host.querySelector('button.single-individual-id').click()
    for (let i = 0; i < 4; i++) { await Promise.resolve(); await nextTick() }
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(host.querySelector('button.single-individual-id')).toBeNull()
    const field = host.querySelector('.single-individual-id input')
    expect(field.value).toBe('CAM00001')
    expect(document.activeElement).toBe(field)
    expect(host.querySelector('.single-individual-id').textContent).toContain('Copy failed')
    expect(host.textContent).not.toContain('Record ID copied')
    delete document.execCommand
  })

  it('shows a record without a CAM ID as plain "No ID", not a copy button', () => {
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [{ ...points[0], id: 'NOID-SANGER-abc' }] })
    expect(host.querySelector('button.single-individual-id')).toBeNull()
    expect(host.querySelector('.single-individual-id').textContent.trim()).toBe('No ID')
  })

  it('shows the sex of one record as a detail row', () => {
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [{ ...points[0], sex: 'male' }] })
    const rows = [...host.querySelectorAll('.details-section .detail-row')].map(el => el.textContent.replace(/\s+/g, ''))
    expect(rows).toContain('Sex♂Male')
    expect(host.querySelector('.sex-stats')).toBeNull()
  })

  it('steps through the records of one species at a site', async () => {
    const site = points.slice(0, 2).map(point => ({ ...point, collection_location: 'Suchipakari', lat: -1, scientific_name: 'Mechanitis polymnia', subspecies: 'polymnia' }))
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: site })
    const shown = () => host.querySelector('.individual-select').selectedOptions[0].textContent
    expect(shown()).toBe('Specimen 1 of 2')
    host.querySelector('[aria-label="Next specimen"]').click()
    await nextTick()
    expect(shown()).toBe('Specimen 2 of 2')
    expect(host.querySelector('[aria-label="Previous specimen"]').disabled).toBe(false)
  })

  it('steps on to the next subspecies of the same species', async () => {
    const site = ['casabranca', 'casabranca', null].map((subspecies, i) => ({ ...points[0], id: `CAM0000${i + 1}`, subspecies }))
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: site })
    const select = host.querySelector('.individual-select')
    expect(select.options).toHaveLength(3)
    expect(host.querySelector('.subspecies').textContent).toBe('subsp. casabranca')
    select.value = '2'
    select.dispatchEvent(new Event('change'))
    await nextTick()
    expect(host.querySelector('.subspecies')).toBeNull()
    expect(select.selectedOptions[0].textContent).toBe('Specimen 3 of 3')
  })

  it('puts focus on the expand button when the photo opens the gallery, so it comes back there', async () => {
    const withPhoto = { ...points[0], image_url: 'https://example.org/photo.jpg' }
    let focusedAtOpen = null
    const host = mount({
      coordinates: { lat: -1, lng: -77.6 }, points: [withPhoto],
      onOpenGallery: () => { focusedAtOpen = document.activeElement }
    })
    await nextTick()
    host.querySelector('.photo-container img').click()
    expect(focusedAtOpen).toBe(host.querySelector('.expand-btn'))
  })

  it('excludes higher-rank and legacy higher_rank_only records from species count while keeping all rows browsable', async () => {
    const mixedSite = [
      {
        ...points[0],
        id: 'SP-1',
        scientific_name: 'Epityches eupompe',
        genus: 'Epityches',
        species: 'eupompe',
        subspecies: 'eupompe',
        taxon_rank: 'SPECIES',
      },
      {
        ...points[0],
        id: 'GEN-1',
        scientific_name: 'Epityches sp.',
        genus: 'Epityches',
        species: 'sp.',
        subspecies: 'Epityches sp.',
        taxon_rank: 'GENUS',
      },
      {
        ...points[0],
        id: 'FAM-1',
        scientific_name: 'Nymphalidae',
        genus: 'Unknown',
        species: '(family)',
        subspecies: 'Nymphalidae',
        taxon_rank: 'FAMILY',
        tribe: null,
      },
    ]
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: mixedSite })
    expect(host.querySelector('.site-summary')).not.toBeNull()
    expect(host.textContent).toContain('3individuals')
    expect(host.textContent).toContain('1species')
    // All 3 taxon rows stay selectable so no observation is hidden.
    const rowNames = [...host.querySelectorAll('.species-row-name')].map(el => el.textContent.trim())
    expect(rowNames).toEqual(['Epityches eupompe', 'Epityches sp.', 'Nymphalidae'])

    // Higher-rank-only site (explicit GENUS + legacy unranked higher_rank_only) reports 0 species and 2 individuals.
    const higherOnly = [
      mixedSite[1],
      {
        ...points[0],
        id: 'LEG-1',
        scientific_name: "Epityches d'Almeida, 1938",
        genus: 'Epityches',
        species: "d'Almeida,",
        subspecies: "Epityches d'Almeida, 1938",
        curation_status: 'higher_rank_only',
      },
    ]
    const higherHost = mount({ coordinates: { lat: -1, lng: -77.6 }, points: higherOnly })
    expect(higherHost.textContent).toContain('2individuals')
    expect(higherHost.textContent).toContain('0species')
    expect(higherHost.querySelectorAll('.species-row')).toHaveLength(2)
  })

  it('marks the middle of a grid cell in the overview, and gives a record its own coordinates', () => {
    // Summary view (2 species in a 1 km cell with spreadKm = 0.25 km)
    const groupedMultiSpecies = [
      { ...points[0], lat: -1.000, lng: -77.600, collection_location: 'Suchipakari' },
      { ...points[1], lat: -1.002, lng: -77.602, collection_location: 'Suchipakari' },
    ]
    const summaryHost = mount({ coordinates: { lat: -1.001, lng: -77.601 }, points: groupedMultiSpecies, spreadKm: 0.25 })
    expect(summaryHost.querySelector('.grid-cell-badge')?.textContent).toContain('· 1 km grid')

    const groupedSingleSpecies = [
      { ...points[0], id: 'A1', lat: -1.000, lng: -77.600 },
      { ...points[0], id: 'A2', lat: -1.002, lng: -77.602 },
    ]
    const detailHost = mount({ coordinates: { lat: -1.001, lng: -77.601 }, points: groupedSingleSpecies, spreadKm: 0.25 })
    expect(detailHost.querySelector('.grid-cell-badge')).toBeNull()
    expect(detailHost.querySelector('.coords').textContent).toBe('-1.0000, -77.6000')

    // Single coordinate (spreadKm = 0) does NOT show the grid badge
    const singleHost = mount({ coordinates: { lat: -1.0, lng: -77.6 }, points: [points[0]], spreadKm: 0 })
    expect(singleHost.querySelector('.grid-cell-badge')).toBeNull()

    // Cluster popups do NOT show the grid badge
    const clusterHost = mount({ coordinates: { lat: -1.0, lng: -77.6 }, points: groupedMultiSpecies, isCluster: true, spreadKm: 0.25 })
    expect(clusterHost.querySelector('.grid-cell-badge')).toBeNull()
  })

  it('renders the D/V split composite for paired specimens grouped in one cell', async () => {
    resetWingBoxesForTest({
      CAM042388d: [{ box: [0.35, 0.3, 0.65, 0.6], file: 'DRIVE_D1' }],
      CAM042388v: [{ box: [0.35, 0.3, 0.65, 0.6], file: 'DRIVE_V1' }],
    })
    resetWingSplitMetaForTest({
      CAM042388d: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
      CAM042388v: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
    })
    const groupedPaired = [
      { ...points[0], id: 'CAM042388', lat: -1.000, lng: -77.600, image_url: 'https://drive.google.com/uc?id=DRIVE_D1', ventral_image_url: 'https://drive.google.com/uc?id=DRIVE_V1' },
      { ...points[0], id: 'CAM042389', lat: -1.002, lng: -77.602, image_url: 'https://drive.google.com/uc?id=DRIVE_D2', ventral_image_url: 'https://drive.google.com/uc?id=DRIVE_V2' },
    ]
    const host = mount({ coordinates: { lat: -1.001, lng: -77.601 }, points: groupedPaired, spreadKm: 0.28 })
    await nextTick()
    host.querySelector('[aria-label="Split dorsal and ventral"]').click()
    await nextTick()
    expect(host.querySelector('[data-testid="split-wing-composite"]')).not.toBeNull()
    expect(host.querySelector('.photo-sides [aria-pressed="true"]')?.textContent).toBe('Split')
  })

  it('keeps non-Drive field photo pairs and pending metadata pairs out of Split mode', async () => {
    const fieldPair = {
      ...points[0],
      id: 'INAT12345',
      image_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/1/medium.jpg',
      ventral_image_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/2/medium.jpg',
    }
    resetWingSplitMetaForTest({
      INAT12345d: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
      INAT12345v: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
    })
    const fieldHost = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [fieldPair] })
    await nextTick()
    expect(fieldHost.querySelector('[data-testid="split-wing-composite"]')).toBeNull()
    expect(fieldHost.querySelector('[aria-label="Split dorsal and ventral"]')).toBeNull()

    // Pending metadata (splitMetaStatus === 'idle' / null) must not enable Split either
    resetWingBoxesForTest(null)
    const drivePair = {
      ...points[0],
      id: 'CAM00001',
      image_url: 'https://drive.google.com/uc?id=DRIVE_D1',
      ventral_image_url: 'https://drive.google.com/uc?id=DRIVE_V1',
    }
    const pendingHost = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [drivePair] })
    await nextTick()
    expect(pendingHost.querySelector('[data-testid="split-wing-composite"]')).toBeNull()
  })

  it('displays normalized direct haploid ranges and separate assembled autosomes in GoaT section', async () => {
    const host = mount({ coordinates: { lat: -1, lng: -77.6 }, points: [points[0]] })
    const dataset = useDatasetStore()
    dataset.goatLoaded = true
    dataset.goatSpecies = {
      'Mechanitis polymnia': {
        taxon_id: '127245',
        chromosome_number: { value: 18, source: 'direct', count: 1 },
        haploid_number: { value: 29, min: 29, max: 39, source: 'ancestor', aggregation_rank: 'subfamily' },
        haploid_range: { value: 18, min: 18, max: 18, source: 'direct', basis: 'chromosome_number', count: 1 },
        assembly_level: { value: 'Chromosome', source: 'direct', count: 1 },
        assembly_chromosomes: {
          min: 14,
          max: 16,
          assemblies: [
            { accession: 'GCA_965197365.1', biosample: 'SAMEA112290178', haplotype: 'hap1', subspecies: null, autosomes: 14, sex_chromosomes: ['W', 'Z'] },
            { accession: 'GCA_965197355.1', biosample: 'SAMEA112290178', haplotype: 'hap2', subspecies: null, autosomes: 15, sex_chromosomes: [] },
            { accession: 'GCA_986269885.1', biosample: 'SAMEA114395567', haplotype: 'hap1', subspecies: null, autosomes: 16, sex_chromosomes: ['W', 'Z'] },
            { accession: 'GCA_986270205.1', biosample: 'SAMEA114395567', haplotype: 'hap2', subspecies: null, autosomes: 16, sex_chromosomes: [] },
          ],
        },
      },
      'Mechanitis mazaeus': {
        taxon_id: '471061',
        chromosome_number: { value: 18, source: 'ancestor', aggregation_rank: 'genus' },
        haploid_number: { value: 29, min: 29, max: 39, source: 'ancestor', aggregation_rank: 'subfamily' },
      },
    }
    await nextTick()
    expect(host.querySelector('.goat-brief').textContent).toContain('18 chromosomes')
    // Competing ancestor haploid_number (29) must NOT appear when direct count (18) is present
    expect(host.querySelector('.goat-grid').textContent).not.toContain('29')
    expect(host.querySelector('.goat-autosome-summary').textContent.trim()).toBe(
      'Assembled autosomes: 14–16 (4 assemblies; sex chromosomes listed separately)'
    )
    expect(host.querySelector('.assembly-sex-list').textContent).toContain('GCA_965197365.1')
    expect(host.querySelector('.assembly-sex-list').textContent).toContain('W, Z')
    expect(host.querySelector('.assembly-sex-list').textContent).toContain('none in this assembly')

    // Ancestor-only species still displays the estimated n tile with (est.)
    const estHost = mount({
      coordinates: { lat: -1, lng: -77.6 },
      points: [{ ...points[0], scientific_name: 'Mechanitis mazaeus', subspecies: 'mazaeus' }],
    })
    const estDataset = useDatasetStore()
    estDataset.goatLoaded = true
    estDataset.goatSpecies = dataset.goatSpecies
    await nextTick()
    expect(estHost.querySelector('.goat-grid').textContent).toContain('29')
    expect(estHost.querySelector('.goat-grid').textContent).toContain('(est.)')
  })
})
