import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '../../stores/data'
import { online } from '../../utils/connectivity'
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
    expect(card.querySelector('.ring-count').textContent).toBe('Not in loaded sources')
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

  it('puts the first Heliconiini co-mimic one step from the cover under Cross-tribe only', async () => {
    await loadData(catalog)
    mountSelector()
    await choose('Cross-tribe')
    for (const ring of shared) {
      const species = [...new Set(catalog.rings[ring].map(rep => rep.scientific_name))]
      const comimic = catalog.rings[ring].find(rep => rep.tribe === 'Heliconiini').scientific_name
      const seen = [speciesOf(ring)]
      while (seen.length < species.length) {
        card(ring).querySelector('[title="Next species"]').click()
        await nextTick()
        seen.push(speciesOf(ring))
      }
      expect(seen).toEqual([species[0], comimic, ...species.slice(1).filter(name => name !== comimic)])
      expect(card(ring).querySelector('.nav-prefix').textContent).toBe(`Species ${species.length}/${species.length}`)
    }
    card('Hermias').querySelector('[title="Next species"]').click()
    await choose('All')
    card('Hermias').querySelector('[title="Next species"]').click()
    await nextTick()
    expect(speciesOf('Hermias')).toBe([...new Set(catalog.rings.Hermias.map(rep => rep.scientific_name))][1])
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

describe('Record counts and attribution', () => {
  // Meier Group counts of 25 December 2026: Eurimedia has Ithomiini only, Hermias both tribes,
  // Charithonia records in other sources only, and Hermathena none anywhere.
  const records = [['Eurimedia', 'Ithomiini', 749], ['Hermias', 'Ithomiini', 387], ['Hermias', 'Heliconiini', 17],
    ['Phyllis', 'Heliconiini', 2], ['Sex-dependent', 'Ithomiini', 1]].flatMap(([mimicry_ring, tribe, count]) =>
    Array.from({ length: count }, (_, i) => ({ ...sanger, id: `${mimicry_ring}-${tribe}-${i}`, mimicry_ring, tribe })))
  const card = ring => [...host.querySelectorAll('.ring-card')].find(el => el.querySelector('.ring-name').textContent === ring)
  const option = ring => [...host.querySelectorAll('.dropdown-option')].find(el => el.querySelector('.option-name').textContent === ring)
  const counts = ring => [card(ring).querySelector('.ring-count').textContent, option(ring).querySelector('.option-count').textContent]
  const choose = async (tribe) => {
    [...host.querySelectorAll('.tribe-pill')].find(pill => pill.textContent.trim().startsWith(tribe)).click()
    await nextTick()
  }
  const mountSelector = async (representatives = catalog, atlasManifest = manifest) => {
    const dataset = await loadData(representatives)
    dataset.manifest = atlasManifest
    dataset.allFeatures = records
    app = createApp(MimicrySelector).use(pinia)
    app.mount(host)
    host.querySelector('.dropdown-trigger').click()
    await nextTick()
  }

  it('gives the share of the chosen tribe on shared rings, and plain totals otherwise', async () => {
    await mountSelector()
    for (const tribe of ['All', 'Cross-tribe']) {
      await choose(tribe)
      expect(counts('Eurimedia')).toEqual(['749 records', '749'])
      expect(counts('Hermias')).toEqual(['404 records', '404'])
      expect(host.querySelector('.tribe-pills-hint')).toBeNull()
    }
    await choose('Heliconiini')
    expect(counts('Eurimedia')).toEqual(Array(2).fill('0 Heliconiini · 749 total'))
    expect(counts('Hermias')).toEqual(Array(2).fill('17 Heliconiini · 404 total'))
    expect(counts('Phyllis')).toEqual(['2 records', '2'])
    const hint = host.querySelector('.tribe-pills-hint')
    expect(host.querySelector('.tribe-pills').getAttribute('aria-describedby')).toBe(hint.id)
    await choose('Ithomiini')
    expect(counts('Hermias')).toEqual(Array(2).fill('387 Ithomiini · 404 total'))
  })

  it('selects the whole ring whatever the pill', async () => {
    await mountSelector()
    await choose('Heliconiini')
    card('Eurimedia').querySelector('.ring-toggle').click()
    expect(useDataStore().filters.mimicry).toEqual(['Eurimedia'])
  })

  it('tells rings of an unloaded source from rings without any record', async () => {
    expect(manifest.ring_counts.Charithonia).toBeGreaterThan(0)
    expect(Object.keys(manifest.ring_counts).filter(ring => !manifest.ring_counts[ring])).toEqual(['Hermathena'])
    expect(Object.keys(catalog.ring_counts).sort()).toEqual(Object.keys(catalog.rings).sort())
    await mountSelector()
    expect(counts('Charithonia')).toEqual(Array(2).fill('Not in loaded sources'))
    expect(counts('Hermathena')).toEqual(Array(2).fill('Photos only'))
    for (const ring of ['Charithonia', 'Hermathena']) {
      expect(card(ring).querySelector('.ring-toggle')).toBeNull()
      expect(option(ring).disabled).toBe(true)
    }
    expect(card('Charithonia').querySelector('.ring-count').title).toContain('another data source')
    expect(option('Charithonia').title).toContain('another data source')
    expect(card('Hermathena').querySelector('.ring-count').title).toBe('')
  })

  it('reads the atlas totals from the photo catalog, and says Photos only without them', async () => {
    await mountSelector(catalog, null)
    expect(counts('Charithonia')[0]).toBe('Not in loaded sources')
    app.unmount()
    const { ring_counts: _, ...older } = catalog
    setActivePinia(pinia = createPinia())
    await mountSelector(older, null)
    expect(counts('Charithonia')).toEqual(Array(2).fill('Photos only'))
  })

  it('keeps the linked attribution when Sex-dependent is selected', async () => {
    await mountSelector()
    const links = () => [...host.querySelectorAll('.selector-footer a')].map(link => [link.textContent, link.getAttribute('href')])
    const expected = [
      ['Doré et al. (2021, 2022)', 'https://doi.org/10.5281/zenodo.5777463'],
      ['Pérochon et al. (2025)', 'https://doi.org/10.5281/zenodo.17236958'],
      ['CC-BY-4.0', 'https://creativecommons.org/licenses/by/4.0/'],
    ]
    expect(links()).toEqual(expected)
    expect(host.querySelector('.selector-footer').textContent).not.toContain('unknown sex')
    card('Sex-dependent').querySelector('.ring-toggle').click()
    await nextTick()
    expect(host.querySelector('.selector-footer').textContent).toContain('unknown sex')
    expect(links()).toEqual(expected)
    for (const link of host.querySelectorAll('.selector-footer a')) {
      expect([link.target, link.rel]).toEqual(['_blank', 'noopener noreferrer'])
    }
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

  it('shows the whole credit with the licence in one piece, for every credited photo', () => {
    const credited = Object.values(catalog.rings).flat().filter(rep => rep.credit)
    expect(credited).toHaveLength(110)
    for (const rep of credited) {
      const link = mountCard(rep)
      expect(link.textContent).toBe(rep.credit)
      expect(link.querySelector('.credit-license').textContent).toBe(`(${rep.license})`)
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

  it('shows the photos that ship with the atlas offline, and the others when the connection is back', async () => {
    const plate = catalog.rings.Hermathena.find(rep => rep.image_url.startsWith('images/mimicry/'))
    const rep = ref(plate)
    const placeholder = () => host.querySelector('.ring-photo-placeholder')?.textContent
    online.value = false
    try {
      app = createApp(() => h(MimicryRingCard, { ring: 'Hermathena', currentRep: rep.value }))
      app.mount(host)
      expect(host.querySelector('img').src).toContain(plate.image_url)
      rep.value = sanger
      await nextTick()
      expect(host.querySelector('img')).toBeNull()
      expect(placeholder()).toBe('Photo needs a connection')
      online.value = true
      await nextTick()
      const shown = host.querySelector('img').src
      expect(shown).toContain('example.org')
      host.querySelector('img').dispatchEvent(new Event('load'))
      online.value = false
      await nextTick()
      expect(host.querySelector('img').src).toBe(shown)
    } finally { online.value = true }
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
