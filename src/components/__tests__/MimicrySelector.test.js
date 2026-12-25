import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '../../stores/data'
import { getProxyState } from '../../utils/imageProxy'
import { useDatasetStore } from '../../stores/datasetStore'
import MimicrySelector from '../MimicrySelector.vue'
import MimicryRingCard from '../MimicryRingCard.vue'

const catalog = JSON.parse(readFileSync('public/data/mimicry_representatives.json', 'utf8'))
const manifest = JSON.parse(readFileSync('public/data/data_manifest.json', 'utf8'))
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
    expect(rings.flatMap(ring => ring.representatives)).toHaveLength(635)
    dataset.addPhotosFromData([{ ...sanger, scientific_name: 'Brevioleria arzalia' }])
    expect(dataset.mimicryPhotoLookup.Agnosia.representatives).toEqual(catalog.rings.Agnosia)
    expect(dataset.getPhotoForItem({ scientific_name: 'Brevioleria arzalia' })?.url).toBe(sanger.image_url)
    dataset.rebuildPhotoLookups()

    app = createApp(MimicrySelector).use(pinia)
    app.mount(host)
    expect(host.querySelectorAll('.ring-card')).toHaveLength(72)
    expect(host.querySelectorAll('.living')).toHaveLength(63)
    expect(host.querySelectorAll('.museum')).toHaveLength(6)
    expect(host.querySelectorAll('.sanger')).toHaveLength(1)
    expect(host.querySelectorAll('.ring-photo-placeholder')).toHaveLength(2)
    for (const card of host.querySelectorAll('.ring-card')) {
      const ring = card.querySelector('.ring-name').textContent
      const cover = catalog.rings[ring][0]
      expect(card.querySelector('.species-name')?.textContent).toBe(cover?.scientific_name)
      const expectedBadge = cover?.photo_type === 'sanger' ? 'meier group' : cover?.photo_type
      expect(card.querySelector('.source-badge')?.textContent.toLowerCase()).toBe(expectedBadge)
    }
    const agnosia = [...host.querySelectorAll('.ring-card')].find(card =>
      card.querySelector('.ring-name').textContent === 'Agnosia')
    expect(agnosia.querySelector('.species-name').textContent).toBe('Pteronymia andreas')
    expect(agnosia.querySelector('.nav-prefix').textContent).toBe('Species 1/26')
    expect(agnosia.querySelector('.subsp-name').textContent).toBe('Species level')
    agnosia.querySelector('[title="Next species"]').click()
    await nextTick()
    expect(agnosia.querySelector('.species-name').textContent).toBe('Episcada salvinia')
  })

  it('allows browsing but blocks map selection until records arrive', async () => {
    const dataset = await loadData(catalog)
    const store = useDataStore()
    app = createApp(MimicrySelector).use(pinia)
    app.mount(host)
    const card = [...host.querySelectorAll('.ring-card')].find(card =>
      card.querySelector('.ring-name').textContent === 'Aureliana')
    expect(card.querySelector('.ring-count').textContent).toBe('Photos only')
    expect(card.querySelector('.ring-toggle')).toBeNull()
    const first = card.querySelector('.species-name').textContent
    card.querySelector('[title="Next species"]').click()
    await nextTick()
    expect(card.querySelector('.species-name').textContent).not.toBe(first)
    host.querySelector('.dropdown-trigger').click()
    await nextTick()
    const option = [...host.querySelectorAll('.dropdown-option')].find(el => el.textContent.includes('Aureliana'))
    expect(option.disabled).toBe(true)
    option.dispatchEvent(new Event('click'))
    expect(store.filters.mimicry).toEqual([])
    dataset.allFeatures = [...dataset.allFeatures, { ...sanger, mimicry_ring: 'Aureliana' }]
    await nextTick()
    expect(option.disabled).toBe(false)
    card.querySelector('.ring-toggle').click()
    expect(store.filters.mimicry).toEqual(['Aureliana'])
    expect(host.querySelector('button button')).toBeNull()
  })

  it('uses initial and incremental map photos when the catalog is unavailable', async () => {
    const dataset = await loadData(null)
    expect(dataset.mimicryPhotoLookup.Agnosia.representatives[0].image_url).toBe(sanger.image_url)
    dataset.addPhotosFromData([{ ...sanger, mimicry_ring: 'Other' }])
    expect(dataset.mimicryPhotoLookup.Other.representatives).toHaveLength(1)
  })

  it('displays the clarifying subtitle on the Sex-dependent card only', async () => {
    await loadData(catalog)
    app = createApp(MimicrySelector).use(pinia)
    app.mount(host)
    const cards = [...host.querySelectorAll('.ring-card')]
    const sexDep = cards.find(card => card.querySelector('.ring-name').textContent === 'Sex-dependent')
    expect(sexDep).toBeTruthy()
    expect(sexDep.querySelector('.ring-subtitle')?.textContent.trim()).toBe(
      'Ring depends on sex; sex not recorded'
    )
    const agnosia = cards.find(card => card.querySelector('.ring-name').textContent === 'Agnosia')
    expect(agnosia.querySelector('.ring-subtitle')).toBeNull()
  })
})

describe('Tribe filter pills', () => {
  const ringsOf = tribe => Object.keys(catalog.ring_tribes).filter(ring => catalog.ring_tribes[ring].includes(tribe)).sort()
  const shared = Object.keys(catalog.ring_tribes).filter(ring => catalog.ring_tribes[ring].length > 1).sort()
  const pills = () => [...host.querySelectorAll('.tribe-pill')]
  const names = () => [...host.querySelectorAll('.ring-name')].map(el => el.textContent)
  const card = ring => [...host.querySelectorAll('.ring-card')].find(el => el.querySelector('.ring-name').textContent === ring)
  const speciesOf = ring => card(ring).querySelector('.species-name').textContent
  const choose = async (tribe) => {
    pills().find(pill => pill.textContent.trim().startsWith(tribe)).click()
    await nextTick()
  }
  const mountSelector = () => {
    app = createApp(MimicrySelector).use(pinia)
    app.mount(host)
  }

  it('reads the tribes from the manifest, or from the photo catalog when the manifest has none', async () => {
    const dataset = await loadData(catalog)
    expect(dataset.mimicryRingTribes).toEqual(catalog.ring_tribes)
    dataset.manifest = { ...manifest, ring_tribes: { Hermias: ['Ithomiini'] } }
    expect(useDataStore().mimicryRingTribes).toEqual({ Hermias: ['Ithomiini'] })
    expect(manifest.ring_tribes).toEqual(catalog.ring_tribes)
  })

  it('has no pills for a version 1 catalog without tribes', async () => {
    const { ring_tribes: _, ...older } = catalog
    await loadData(older)
    mountSelector()
    expect(pills()).toHaveLength(0)
    expect(host.querySelectorAll('.ring-card')).toHaveLength(72)
  })

  it('counts and filters the cards and the dropdown', async () => {
    await loadData(catalog)
    mountSelector()
    const group = host.querySelector('[role="group"]')
    expect(group.getAttribute('aria-label')).toBe('Filter mimicry rings by tribe')
    expect(pills().map(pill => pill.textContent.trim())).toEqual(['All 71', 'Ithomiini 44', 'Heliconiini 38', 'Cross-tribe 11'])
    host.querySelector('.dropdown-trigger').click()
    for (const [tribe, rings] of [['Ithomiini', ringsOf('Ithomiini')], ['Heliconiini', ringsOf('Heliconiini')],
      ['Cross-tribe', shared], ['All', Object.keys(catalog.rings).sort()]]) {
      await choose(tribe)
      expect(names()).toEqual(rings)
      expect([...host.querySelectorAll('.option-name')].map(el => el.textContent)).toEqual(rings)
      expect(pills().filter(pill => pill.getAttribute('aria-pressed') === 'true').map(pill => pill.textContent.trim().split(' ')[0]))
        .toEqual([tribe])
    }
    expect([...host.querySelectorAll('.tribe-tag')].map(tag => tag.closest('.ring-card').querySelector('.ring-name').textContent))
      .toEqual(shared)
  })

  it('searches within the chosen tribe and says so when nothing matches', async () => {
    await loadData(catalog)
    mountSelector()
    await choose('Heliconiini')
    host.querySelector('.dropdown-trigger').click()
    await nextTick()
    const input = host.querySelector('.dropdown-search input')
    input.value = 'Agnosia'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    expect(host.querySelectorAll('.dropdown-option')).toHaveLength(0)
    expect(host.querySelector('.dropdown-empty').textContent.trim()).toBe('No Heliconiini rings match "Agnosia"')
  })

  it('also filters the sections of an active taxonomy filter', async () => {
    const dataset = await loadData(catalog)
    dataset.allFeatures = [
      { ...sanger, tribe: 'Ithomiini', genus: 'Athesis' },
      { ...sanger, id: 'H1', tribe: 'Heliconiini', genus: 'Heliconius', mimicry_ring: 'Phyllis' },
    ]
    useDataStore().filters.genus = ['Athesis']
    mountSelector()
    const sections = () => [...host.querySelectorAll('.section-count')].map(el => el.textContent)
    expect(sections()).toEqual(['1', '71'])
    await choose('Heliconiini')
    expect(sections()).toEqual(['38'])
    expect(card('Phyllis').textContent).toContain('Not in filter')
  })

  it('keeps selected rings of another tribe in the Selected bar', async () => {
    const dataset = await loadData(catalog)
    dataset.allFeatures = [...dataset.allFeatures, { ...sanger, id: 'H1', mimicry_ring: 'Phyllis' }]
    mountSelector()
    card('Agnosia').querySelector('.ring-toggle').click()
    await choose('Heliconiini')
    card('Phyllis').querySelector('.ring-toggle').click()
    await nextTick()
    expect(card('Agnosia')).toBeUndefined()
    expect([...host.querySelectorAll('.selection-tag')].map(tag => tag.textContent.trim())).toEqual(['Agnosia', 'Phyllis'])
    expect(useDataStore().filters.mimicry).toEqual(['Agnosia', 'Phyllis'])
  })

  it('shows a Heliconiini butterfly on every card under Heliconiini and the Ithomiini covers elsewhere', async () => {
    await loadData(catalog)
    mountSelector()
    await choose('Heliconiini')
    for (const ring of ringsOf('Heliconiini')) {
      expect(speciesOf(ring)).toBe(catalog.rings[ring].find(rep => rep.tribe === 'Heliconiini').scientific_name)
      expect(card(ring).querySelector('.photo-credit')).not.toBeNull()
    }
    for (const tribe of ['Ithomiini', 'Cross-tribe', 'All']) {
      await choose(tribe)
      for (const ring of shared) expect(speciesOf(ring)).toBe(catalog.rings[ring][0].scientific_name)
    }
  })

  it('keeps the species the user stepped to, and never carries a subspecies position to another species', async () => {
    await loadData(catalog)
    mountSelector()
    const [cover] = catalog.rings.Hermias
    card('Hermias').querySelector('[title="Next subspecies"]').click()
    await nextTick()
    expect(speciesOf('Hermias')).toBe(cover.scientific_name)
    const stepped = card('Hermias').querySelector('.subsp-name').textContent
    expect(stepped).not.toBe(cover.subspecies)
    await choose('Heliconiini')
    const first = catalog.rings.Hermias.find(rep => rep.tribe === 'Heliconiini')
    expect(card('Hermias').querySelector('.subsp-name').textContent).toBe(first.subspecies || 'Species level')
    await choose('All')
    expect(card('Hermias').querySelector('.subsp-name').textContent).toBe(stepped)
    card('Hermias').querySelector('[title="Next species"]').click()
    await nextTick()
    const second = speciesOf('Hermias')
    await choose('Heliconiini')
    expect(speciesOf('Hermias')).toBe(second)
  })

  it('shows Hermathena as a browsable card that cannot be selected', async () => {
    await loadData(catalog)
    mountSelector()
    await choose('Heliconiini')
    const hermathena = card('Hermathena')
    expect(hermathena.classList).toContain('photos-only')
    expect(hermathena.querySelector('.ring-count').textContent).toBe('Photos only')
    expect(hermathena.querySelector('.ring-toggle')).toBeNull()
    expect(hermathena.querySelector('.photo-credit').textContent).toContain('bewambay')
    hermathena.querySelector('[title="Next subspecies"]').click()
    await nextTick()
    expect(hermathena.querySelector('.source-badge').textContent.trim()).toBe('Museum')
    expect(hermathena.querySelector('.photo-credit').textContent).toContain('Chris Jiggins')
  })
})

describe('Photo credit', () => {
  const mountCard = (currentRep, onToggle = () => {}) => {
    app = createApp(MimicryRingCard, { ring: 'Phyllis', recordCount: 3, currentRep, onToggle })
    app.mount(host)
    return host.querySelector('.photo-credit')
  }
  // Keep a click on the link from leaving the test page.
  const click = element => element.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }))

  it('links the credit to its source and does not toggle the card', () => {
    const toggle = vi.fn()
    const [rep] = catalog.rings.Phyllis
    const link = mountCard(rep, toggle)
    expect(link.tagName).toBe('A')
    expect(link.textContent).toBe(rep.credit)
    expect(link.title).toBe(rep.credit)
    expect(link.getAttribute('href')).toBe(rep.observation_url)
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')
    expect(link.closest('button')).toBeNull()
    click(link.querySelector('.credit-name'))
    expect(toggle).not.toHaveBeenCalled()
    host.querySelector('.ring-toggle').click()
    expect(toggle).toHaveBeenCalledOnce()
  })

  it('shortens the name but never the licence, for every credited photo', () => {
    const credited = Object.values(catalog.rings).flat().filter(rep => rep.credit)
    expect(credited).toHaveLength(110)
    for (const rep of credited) {
      const link = mountCard(rep)
      expect(link.textContent).toBe(rep.credit)
      expect(link.querySelector('.credit-license').textContent).toBe(` (${rep.license})`)
      app.unmount()
    }
    app = null
  })

  it('is plain text without a source page, and absent without a credit', () => {
    expect(mountCard({ ...sanger, credit: 'Ana' }).tagName).toBe('SPAN')
    app.unmount()
    expect(mountCard(sanger)).toBeNull()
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

  it('retains the crop across proxy retries and resets the placeholder on navigation', async () => {
    const original = 'https://drive.google.com/uc?id=example'
    const rep = ref({ ...sanger, image_url: original, crop_box: [0.5, 0.2, 0.2, 0.3] })
    app = createApp(() => h(MimicryRingCard, { ring: 'Agnosia', currentRep: rep.value }))
    app.mount(host)
    const image = () => host.querySelector('img')
    expect(new URL(image().src).searchParams.get('w')).toBe('1200')
    for (const url of ['https://wsrv.nl/', 'https://lh3.googleusercontent.com/d/example=w1200',
      'https://drive.google.com/thumbnail?id=example&sz=w1200', original]) {
      expect(image().src).toContain(url)
      expect(image().style.position).toBe('absolute')
      expect(host.querySelector('.source-badge').textContent).toBe('Meier Group')
      image().dispatchEvent(new Event('error'))
      await nextTick()
    }
    expect(getProxyState().tierStatus.value.wsrv).toBe('blocked')
    expect(image()).toBeNull()
    expect(host.querySelector('.ring-photo-placeholder').textContent).toContain('No photo')
    expect(host.querySelector('.source-badge')).toBeNull()
    rep.value = catalog.rings.Agnosia[0]
    await nextTick()
    expect(image().src).toContain('https://wsrv.nl/')
    expect(image().style.position).toBe('absolute')
    expect(host.querySelector('.source-badge').textContent).toBe('Living')
    image().dispatchEvent(new Event('error'))
    await nextTick()
    expect(image().src).toBe(rep.value.image_url)
    rep.value = sanger
    await nextTick()
    expect(new URL(image().src).searchParams.get('w')).toBe('400')
    expect(image().style.cssText).toBe('')
  })

  it('requests a larger image for tight crops on a 3× display', () => {
    vi.stubGlobal('devicePixelRatio', 3)
    const currentRep = { ...sanger, crop_box: [0, 0, 0.2, 0.3] }
    app = createApp(MimicryRingCard, { ring: 'Agnosia', currentRep })
    app.mount(host)
    expect(new URL(host.querySelector('img').src).searchParams.get('w')).toBe('1800')
  })

  it('ignores incomplete, non-numeric and degenerate crop boxes', async () => {
    const rep = ref(sanger)
    app = createApp(() => h(MimicryRingCard, { ring: 'Agnosia', currentRep: rep.value }))
    app.mount(host)
    for (const crop_box of ['oops', [0, 0, 1], [0, 0, 0, 1], [0, 0, 1, -1], [NaN, 0, 1, 1]]) {
      rep.value = { ...sanger, crop_box }
      await nextTick()
      const image = host.querySelector('img')
      expect(image.style.cssText).toBe('')
      expect(new URL(image.src).searchParams.get('w')).toBe('400')
    }
  })
})
