// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { createApp, h, nextTick, reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const viewer = vi.hoisted(() => ({ props: null }))
vi.mock('../HostPlantPhotoLightbox.vue', () => ({ default: {
  name: 'HostPlantPhotoLightbox', inheritAttrs: false,
  setup: (_, { attrs }) => () => { viewer.props = { ...attrs }; return null },
} }))

import HostPlantGuideView from '../HostPlantGuideView.vue'
import { useDataStore } from '../../stores/data'
import { online } from '../../utils/connectivity'
import { useHostPlantStore } from '../../stores/hostPlants'
import { useOfflinePacksStore } from '../../stores/offlinePacksStore'

// Real records of seven butterflies, cut from the published core file.
const core = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../__tests__/fixtures/hostPlantCore.sample.json'), 'utf8'))
const lead = slug => ({ slug, creator: 'A. Botanist', creator_basis: 'media.creator', license_code: 'CC BY 4.0', image_url: `https://photos.example/${slug}.jpg` })
const INTERNAL = /\b(?:assoc|hosts|mclellan|acg|primary)_\d+|\.(?:txt|xlsx|csv|json)\b|corroborating_evidence/i
const DOUBT = /doubt|dudoso|needs? (?:check|verification)|why it needs/i

let app
let props
let packs
const setView = vi.fn()
const openOfflinePacks = vi.fn()
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(done => setTimeout(done, 0)) }
const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const click = async selector => { (typeof selector === 'string' ? $(selector) : selector).click(); await settle() }
const type = async words => { const box = $('.picker input'); box.value = words; box.dispatchEvent(new Event('input')); await settle() }
const select = async (key, value) => { const box = $(`[data-filter="${key}"]`); box.value = value; box.dispatchEvent(new Event('change')); await settle() }
const title = () => $('[data-result-title]').textContent.trim()
const cards = () => $$('.host-card').map(card => card.dataset.host)
const card = name => $(`.host-card[data-host="${name}"]`)
const rows = () => $$('.butterfly-row').map(row => row.dataset.butterfly)
const names = () => $$('.picker [data-option] .option').map(option => option.firstElementChild.textContent)
const tier = key => $(`[data-tier="${key}"]`)

async function open({ request = null, bundle = null, species = [], failing = 0, data = core } = {}) {
  const pinia = createPinia()
  setActivePinia(pinia)
  packs = useOfflinePacksStore()
  packs.readHostPlantCore = vi.fn(async () => { if (failing-- > 0) throw new Error('offline'); return data })
  packs.readHostPlantThumbBundle = vi.fn(async () => bundle)
  useDataStore().filters.species = species
  props = reactive({ request })
  app = createApp({ render: () => h(HostPlantGuideView, props) }).use(pinia)
  app.provide('setView', setView)
  app.provide('openOfflinePacks', openOfflinePacks)
  app.mount(document.body.appendChild(document.createElement('div')))
  await settle()
}

beforeEach(() => {
  viewer.props = null
  online.value = true
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async url => ({
    ok: String(url).endsWith('hostplant_thumbs_manifest.json'),
    json: async () => ({ thumbnails: core.plants.filter(plant => plant.thumb).map(plant => lead(plant.slug)) }),
  })))
  vi.stubGlobal('caches', { open: async () => ({ match: async () => undefined, keys: async () => [] }) })
})
afterEach(() => {
  app?.unmount()
  app = null
  online.value = true
  document.body.innerHTML = ''
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('butterfly to host plants', () => {
  it('finds a butterfly by its name, by an old name, and with a typing mistake', async () => {
    await open()
    expect(title()).toBe('Mechanitis polymnia')
    expect(names()).toHaveLength(7)
    await type('dryas')
    expect(names()).toEqual(['Dryas iulia'])
    await type('Agraulis vanillae')
    expect(names()).toEqual(['Dione vanillae'])
    expect($('.option small').textContent).toBe('Old name: Agraulis vanillae')
    await click('.picker [data-option]')
    expect(title()).toBe('Dione vanillae')
    expect($('.picker input').value).toBe('')
    await type('mecanitis menapis')
    expect(names()[0]).toBe('Mechanitis menapis')
    expect($('.picker .status').textContent).toContain('Did you mean')
  })

  it('starts on the one species the atlas is filtered to', async () => {
    await open({ species: ['Pagyris euryanassa'] })
    expect(title()).toBe('Pagyris euryanassa')
  })

  it('shows a plant once, under its accepted name, and keeps every source', async () => {
    await open({ request: { butterfly: 'Mechanitis menapis' } })
    await click(tier('captive_experimental'))
    const all = cards()
    expect(new Set(all).size).toBe(all.length)
    expect(all).not.toContain('Solanum acerosum')
    const index = core.butterflies.findIndex(b => b.name === 'Mechanitis menapis')
    const on = new Set(core.evidence_tiers.filter(t => t.key !== 'needs_verification').map(t => core.evidence_tiers.indexOf(t)))
    const same = ['Solanum acerifolium', 'Solanum acerosum']
    const records = core.associations.filter(a => a.b === index && on.has(a.t) && same.includes(core.plants[a.h].name))
    expect(new Set(records.map(a => a.h)).size).toBe(2)
    const plant = card('Solanum acerifolium')
    expect(plant.textContent).toContain('Also as Solanum acerosum')
    await click(plant.querySelector('.sources-toggle'))
    const sources = records.map(a => core.sources[core.source_ids[a.s]])
    const labels = [...plant.querySelectorAll('.source .label')]
    expect(labels.map(label => label.textContent.trim()).sort()).toEqual(sources.map(source => source.label).sort())
    expect(labels.map(label => label.getAttribute('href')).sort()).toEqual(sources.map(source => source.url).sort())
  })

  it('shows the checked quote, page, citation and link of a source', async () => {
    await open({ request: { butterfly: 'Mechanitis menapis' } })
    await click(tier('captive_experimental'))
    await click(card('Solanum betaceum').querySelector('.sources-toggle'))
    const proof = card('Solanum betaceum').querySelector('.proof.readIn')
    expect(proof.querySelector('blockquote').textContent).toContain('bajo condiciones controladas')
    expect(proof.querySelector('small').textContent).toContain('1492')
    expect(proof.querySelector('.citation').getAttribute('href')).toBe('https://doi.org/10.15517/rbt.v67i6.33654')
    props.request = { butterfly: 'Dione juno' }
    await settle()
    const confirmed = $$('.host-card').find(plant => plant.querySelector('.confirmed'))
    await click(confirmed.querySelector('.sources-toggle'))
    expect(confirmed.querySelector('.proof.corroborated .citation').getAttribute('href')).toMatch(/^https:/)
  })

  it('switches the five kinds of evidence, three of them on at first', async () => {
    await open({ request: { butterfly: 'Mechanitis menapis' } })
    const pressed = () => $$('[data-tier]').filter(chip => chip.getAttribute('aria-pressed') === 'true').map(chip => chip.dataset.tier)
    expect(pressed()).toEqual(['field_vouchered', 'primary_verified', 'catalogue_record'])
    const before = cards()
    expect($$('.host-card.tier-needs-verification, .host-card.tier-captive-experimental')).toHaveLength(0)
    await click(tier('needs_verification'))
    const doubtful = $$('.host-card.tier-needs-verification')
    expect(cards().length).toBe(before.length + doubtful.length)
    await click(doubtful[0].querySelector('.sources-toggle'))
    expect($('.host-card.open').textContent).toContain('Why it needs checking')
    for (const key of ['field_vouchered', 'primary_verified', 'catalogue_record', 'needs_verification']) await click(tier(key))
    expect(cards()).toEqual([])
    await click('.empty button')
    expect(pressed()).toHaveLength(5)
    expect(cards().length).toBeGreaterThan(before.length)
  })

  it('opens a butterfly that has only evidence that is off at first with that evidence on', async () => {
    const index = core.butterflies.findIndex(b => b.name === 'Mechanitis menapis')
    const captive = core.evidence_tiers.findIndex(t => t.key === 'captive_experimental')
    const data = { ...core, associations: core.associations.filter(a => a.b !== index || a.t === captive) }
    await open({ data })
    props.request = { butterfly: 'Mechanitis menapis' }
    await settle()
    expect(cards().length).toBeGreaterThan(0)
    expect(tier('captive_experimental').getAttribute('aria-pressed')).toBe('true')
    expect(tier('needs_verification').getAttribute('aria-pressed')).toBe('false')
    props.request = { butterfly: 'Mechanitis polymnia' }
    await settle()
    expect(tier('captive_experimental').getAttribute('aria-pressed')).toBe('false')
  })

  it('names a second source once, in its own box', async () => {
    await open({ request: { butterfly: 'Dione juno' } })
    const confirmed = $$('.host-card').find(plant => plant.querySelector('.confirmed'))
    await click(confirmed.querySelector('.sources-toggle'))
    const source = confirmed.querySelector('.proof.corroborated').closest('.source')
    expect(source.textContent.split(source.querySelector('.corroborated .citation').textContent)).toHaveLength(2)
  })

  it('shows Datura stramonium calmly as a catalogue record', async () => {
    const index = core.plants.findIndex(plant => plant.slug === 'species_datura_stramonium')
    const eaters = core.associations.filter(a => a.h === index).map(a => core.butterflies[a.b].name)
    expect(eaters).toHaveLength(3)
    await open()
    for (const butterfly of eaters) {
      props.request = { butterfly }
      await settle()
      const datura = card('Datura stramonium')
      expect(datura.classList).toContain('tier-catalogue-record')
      await click(datura.querySelector('.sources-toggle'))
      expect(datura.textContent).toContain('Authoritative catalogue')
      expect(datura.textContent).not.toMatch(DOUBT)
    }
  })

  it('never shows an internal reference, in any source of any butterfly', async () => {
    await open()
    for (const key of ['captive_experimental', 'needs_verification']) await click(tier(key))
    for (const { name } of core.butterflies) {
      await type(name)
      await click('.picker [data-option]')
      $$('.sources-toggle').forEach(toggle => toggle.click())
      await settle()
      expect($$('.source').length).toBeGreaterThan(4)
      expect($('.plant-guide').textContent).not.toMatch(INTERNAL)
    }
  })

  it('filters by where the record is from, by rank, tribe and country', async () => {
    await open({ request: { butterfly: 'Dryas iulia' } })
    const all = cards()
    expect(all).toContain('Passiflora lutea')
    await select('scope', 'nearctic_only')
    expect(cards()).toContain('Passiflora lutea')
    expect(cards().length).toBeLessThan(all.length)
    await select('scope', '')
    await select('rank', 'genus')
    expect(cards()).toEqual(['Passiflora'])
    await select('tribe', 'Ithomiini')
    expect(names()).toEqual(['Mechanitis lysimnia', 'Mechanitis menapis', 'Mechanitis polymnia', 'Pagyris euryanassa'])
    await select('country', 'Uruguay')
    expect(names().length).toBeLessThan(4)
    await click('.reset')
    expect(names()).toHaveLength(7)
    expect(cards()).toEqual(all)
  })

  it('shows the same butterfly afresh when it is asked for again', async () => {
    await open({ request: { butterfly: 'Dione juno' } })
    expect(title()).toBe('Dione juno')
    await click('[data-mode-button="plant"]')
    await select('tribe', 'Ithomiini')
    expect($('.butterfly-row')).not.toBeNull()
    props.request = { butterfly: 'Dione juno' }
    await settle()
    expect(title()).toBe('Dione juno')
    expect($('[data-filter="tribe"]').value).toBe('')
    expect(document.activeElement).toBe($('[data-result-title]'))
  })
})

describe('the map', () => {
  it('is offered for a plant with map points, and opens on that plant alone', async () => {
    await open({ request: { butterfly: 'Mechanitis menapis' } })
    await click(tier('captive_experimental'))
    await click(card('Solanum betaceum').querySelector('.show-map'))
    expect(useHostPlantStore().selectedTaxonSlugs).toEqual(['species_solanum_betaceum'])
    expect(setView).toHaveBeenCalledWith('map')
  })

  it('is not offered for a plant without points, a genus or a family', async () => {
    await open({ request: { butterfly: 'Dryas iulia' } })
    expect(card('Passiflora lutea').querySelector('.show-map')).toBeNull()
    await select('rank', 'genus')
    expect(core.plants.find(plant => plant.slug === 'genus_passiflora').occ_total).toBeGreaterThan(0)
    expect(card('Passiflora').querySelector('.show-map')).toBeNull()
    await click('[data-mode-button="plant"]')
    expect($('.taxon-head .show-map')).toBeNull()
  })

  it('follows the live count of the map when that is loaded', async () => {
    await open({ request: { butterfly: 'Dryas iulia' } })
    useHostPlantStore().taxa = [{ slug: 'species_passiflora_lutea', occurrence_count: 12 }]
    await settle()
    expect(card('Passiflora lutea').querySelector('.show-map')).not.toBeNull()
  })
})

describe('host plant to butterflies', () => {
  it('finds a plant by name, old name, genus and family', async () => {
    await open()
    await click('[data-mode-button="plant"]')
    expect(title()).toBe('Solanum')
    await type('passiflora lutea')
    expect(names()).toEqual(['Passiflora lutea'])
    await type('Cyphomandra betacea')
    expect(names()).toEqual(['Solanum betaceum'])
    await type('solanaceae')
    expect(names()[0]).toBe('Solanaceae')
    expect(names()).toContain('Datura stramonium')
    await type('datura')
    await click('.picker [data-option]')
    await click('.picker [data-option][aria-current]')
    expect(title()).toMatch(/^Datura/)
    expect(rows()).toHaveLength(3)
    expect($$('[data-tier-group]').map(group => group.dataset.tierGroup)).toEqual(['catalogue_record'])
  })

  it('goes back to all of Solanum when its chip is chosen again', async () => {
    await open()
    await click('[data-mode-button="plant"]')
    const list = () => $$('.butterfly-row').map(row => row.textContent)
    const all = list()
    await click('[data-rollup="own"]')
    expect(list()).not.toEqual(all)
    expect(rows().length).toBeGreaterThan(0)
    await type('lycopersicum')
    await click('[data-genus="Solanum"]')
    expect(list()).toEqual(all)
    expect($('[data-rollup="all"]').getAttribute('aria-pressed')).toBe('true')
    expect($('.picker input').value).toBe('')
  })

  it('groups by evidence and rolls a species up to its genus and family', async () => {
    await open()
    await click('[data-mode-button="plant"]')
    const groups = $$('[data-tier-group]').map(group => group.dataset.tierGroup)
    expect(groups).toEqual(['field_vouchered', 'primary_verified', 'catalogue_record'].filter(key => groups.includes(key)))
    expect(new Set(rows()).size).toBe(rows().length)
    await type('Passiflora lutea')
    await click('.picker [data-option]')
    const onLutea = rows().length
    await click('[data-parent="genus"]')
    expect(title()).toBe('Passiflora')
    expect(rows().length).toBeGreaterThanOrEqual(onLutea)
    await click('[data-parent="family"]')
    expect(title()).toBe('Passifloraceae')
  })

  it('leads from a butterfly to its host plants or to the map, and from a card back to the plant', async () => {
    await open()
    await click('[data-mode-button="plant"]')
    await click('.butterfly-row[data-butterfly="Pagyris euryanassa"] .show-map, .butterfly-row .show-map')
    expect(useDataStore().filters.species).toHaveLength(1)
    expect(setView).toHaveBeenCalledWith('map')
    const first = rows()[0]
    await click('.butterfly-row .name')
    expect(title()).toBe(first)
    const plant = cards()[0]
    await click('.host-card .used-by')
    expect(title()).toBe(plant)
    expect(rows()).toContain(first)
  })

  it('offers the other search when a name is only found there', async () => {
    await open()
    await type('datura')
    await click('.other-mode')
    expect($('.picker input').value).toBe('datura')
    expect(names()).toEqual(['Datura', 'Datura stramonium'])
  })
})

describe('photos, language and offline use', () => {
  it('opens all photos of the plant on the one that was clicked', async () => {
    await open({ request: { butterfly: 'Pagyris euryanassa' } })
    const datura = card('Datura stramonium')
    expect(datura.querySelector('.count').textContent).toContain('+119 photos')
    expect(datura.querySelector('img').getAttribute('src')).toMatch(/data\/hostplants_offline\/thumbs\/species_datura_stramonium\.webp$/)
    expect(datura.querySelector('.credit').textContent).toBe('A. Botanist, CC BY 4.0')
    await click(datura.querySelector('[data-photos]'))
    expect(viewer.props).toMatchObject({
      open: true, slug: 'species_datura_stramonium', plantName: 'Datura stramonium', locale: 'en', initialPhotoUrl: 'https://photos.example/species_datura_stramonium.jpg',
    })
    expect(viewer.props.fallbackThumb).toMatchObject({ image_url: viewer.props.initialPhotoUrl, url: datura.querySelector('img').getAttribute('src') })
    viewer.props.onClose()
    await settle()
    expect(viewer.props.open).toBe(false)
    await click('[data-mode-button="plant"]')
    await click('.taxon-head [data-photos]')
    expect(viewer.props).toMatchObject({ open: true, slug: 'genus_solanum', plantName: 'Solanum' })
  })

  it('takes the photos from the offline pack when it is installed', async () => {
    const bundle = { entries: { species_datura_stramonium: { ...lead('species_datura_stramonium'), creator: 'Saved Author' } }, url: slug => (bundle.entries[slug] ? `blob:${slug}` : null), close() {} }
    await open({ request: { butterfly: 'Pagyris euryanassa' }, bundle })
    const datura = card('Datura stramonium')
    expect(datura.querySelector('img').getAttribute('src')).toBe('blob:species_datura_stramonium')
    expect(datura.querySelector('.credit').textContent).toContain('Saved Author')
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('hostplants_offline'))).toEqual([])
    await click(datura.querySelector('[data-photos]'))
    expect(viewer.props.fallbackThumb.url).toBe('blob:species_datura_stramonium')
  })

  it('offers offline only the photos saved on the device', async () => {
    online.value = false
    const bundle = { entries: { species_datura_stramonium: lead('species_datura_stramonium') }, url: slug => (bundle.entries[slug] ? `blob:${slug}` : null), close() {} }
    await open({ request: { butterfly: 'Pagyris euryanassa' }, bundle })
    const datura = card('Datura stramonium')
    expect(datura.querySelector('.count').textContent).toBe('Saved photo')
    await click(datura.querySelector('[data-photos]'))
    expect(viewer.props.fallbackThumb.url).toBe('blob:species_datura_stramonium')
    const other = $$('.host-card').find(plant => plant.querySelector('.plant-thumb .none'))
    expect(other.querySelector('[data-photos]')).toBeNull()
    expect(other.textContent).toContain('Photo needs a connection')
    expect(fetch.mock.calls.filter(([url]) => /hostplants_offline|host_plants/.test(url))).toEqual([])
  })

  it('has no photo to open offline without the pack, and shows them when the connection is back', async () => {
    online.value = false
    await open({ request: { butterfly: 'Pagyris euryanassa' } })
    expect($$('[data-photos], .plant-thumb img')).toEqual([])
    expect(fetch.mock.calls.filter(([url]) => /hostplants_offline|host_plants/.test(url))).toEqual([])
    online.value = true
    await settle()
    expect(card('Datura stramonium').querySelector('.count').textContent).toContain('+119 photos')
    expect(card('Datura stramonium').querySelector('.credit').textContent).toBe('A. Botanist, CC BY 4.0')
  })

  it('shows the first gallery photo of a plant without a small copy, with its credit', async () => {
    const slug = 'species_datura_stramonium'
    const data = { ...core, plants: core.plants.map(plant => (plant.slug === slug ? { ...plant, thumb: null } : plant)) }
    const answer = fetch.getMockImplementation()
    fetch.mockImplementation(async url => (String(url).endsWith('host_plant_gallery_preview.json')
      ? { ok: true, json: async () => ({ items: [1, 2].map(n => ({ host_taxon_slug: slug, image_url: `https://photos.example/preview${n}.jpg`, media_license: 'CC0 1.0', media_creator: 'Conveyor Belt', media_creator_basis: 'media.creator', institution_code: 'US' })) }) }
      : answer(url)))
    await open({ request: { butterfly: 'Pagyris euryanassa' }, data })
    const datura = card('Datura stramonium')
    expect(decodeURIComponent(datura.querySelector('img').src)).toContain('photos.example/preview1.jpg')
    expect(datura.querySelector('.credit').textContent).toBe('Conveyor Belt (US), CC0 1.0')
    await click(datura.querySelector('[data-photos]'))
    expect(viewer.props).toMatchObject({ initialPhotoUrl: 'https://photos.example/preview1.jpg', fallbackThumb: null })
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('preview'))).toHaveLength(1)
  })

  it('speaks English and Spanish', async () => {
    await open({ request: { butterfly: 'Pagyris euryanassa' } })
    expect($('.plant-guide').lang).toBe('en')
    await click('[data-locale="es"]')
    expect($('.plant-guide').lang).toBe('es')
    expect(tier('catalogue_record').textContent).toContain('Catálogo autorizado')
    expect(card('Datura stramonium').textContent).toContain('Ver en el mapa')
    expect(card('Datura stramonium').textContent).toContain('+119 fotos')
    expect($('.plant-guide').textContent).not.toMatch(/Show on map|Authoritative|Host plants/)
    await click('[data-locale="en"]')
    expect(card('Datura stramonium').textContent).toContain('Show on map')
  })

  it('leads to the offline packs and says whether the guide is saved', async () => {
    await open()
    const saved = core.plants.filter(plant => plant.thumb).length
    expect($('.offline').textContent).toContain(`Save offline (${saved} photos)`)
    await click('.offline')
    expect(openOfflinePacks).toHaveBeenCalledOnce()
    packs.jobs['host-plants-guide'] = { loaded: 1, total: 2 }
    await nextTick()
    expect($('.offline').dataset.offline).toBe('saving')
  })

  it('can be tried again when the data did not open', async () => {
    await open({ failing: 1 })
    expect($('.state').textContent).toContain('could not be opened')
    await click('.retry')
    expect(title()).toBe('Mechanitis polymnia')
  })

  it('opens a card on its empty space, and leaves its text alone', async () => {
    await open({ request: { butterfly: 'Pagyris euryanassa' } })
    const datura = card('Datura stramonium')
    datura.querySelector('h3').click()
    await settle()
    expect(datura.querySelector('.source')).toBeNull()
    await click(datura)
    expect(datura.querySelector('.source')).not.toBeNull()
    await click(datura)
    expect(datura.querySelector('.source')).toBeNull()
  })
})
