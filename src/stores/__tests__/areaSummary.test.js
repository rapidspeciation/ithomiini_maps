import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createApp, nextTick } from 'vue'
import { useAreaSummaryStore } from '../areaSummary'
import { useDatasetStore } from '../datasetStore'
import { useFilterStore } from '../filterStore'
import { useViewStore } from '../viewStore'
import AreaSummary from '../../components/AreaSummary.vue'

const specimen = (id, status, extra = {}) => ({ id, sequencing_status: status, lat: 0.01, lng: -76.26, scientific_name: 'Mechanitis polymnia', genus: 'Mechanitis', species: 'polymnia',
  collection_location: 'Pozo Cuyabeno', country: 'Ecuador', tribe: 'Ithomiini', family: 'Nymphalidae', source: 'Sanger Institute', ...extra })
const files = {
  'area_cells/index.json': { metadata: {}, cells: { N00_W077: 2, S01_W077: 1 } },
  'area_cells/N00_W077.json': { taxa: ['a'], rows: [[0, 0.02, -76.26, null, '11'], [0, 0.03, -76.26, 90000, '12']] },
  'area_cells/S01_W077.json': { taxa: ['b'], rows: [[0, -0.02, -76.26, 5, '13']] },
  'host_plant_layers_manifest.json': { metadata: {}, taxa: ['a', 'b'].map(slug => ({ slug, canonical_name: `Solanum ${slug}`, rank: 'species', occurrence_count: 2 })) },
  'host_plant_associations.json': { associations: [
    { butterfly_taxon: 'Mechanitis polymnia', host_taxon_slug: 'a', host_id_level: 'species', evidence_level: 'direct' },
    { butterfly_taxon: 'Godyris zavaleta', host_taxon_slug: 'b', host_id_level: 'species', evidence_level: 'needs_check' }] },
  'host_plant_gallery_preview.json': { items: [] },
}
const CENTRE = { lat: 0.01013, lng: -76.25932 }
let asked, failing, hold
const answer = async (url, { signal } = {}) => {
  const name = String(url).split('data/host_plants/')[1]
  asked.push(name)
  if (hold?.name === name) await hold.promise
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError')
  return failing.has(name) ? { ok: false } : { ok: true, json: async () => structuredClone(files[name]) }
}
const cellsAsked = () => asked.filter(name => /^area_cells\/[NS]/.test(name))
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setTimeout(resolve)) }

let pinia, app
beforeEach(() => {
  asked = []; failing = new Set(); hold = null
  vi.stubGlobal('fetch', vi.fn(answer))
  localStorage.clear()
  window.history.replaceState({}, '', '/')
  pinia = createPinia()
  setActivePinia(pinia)
  useDatasetStore().allFeatures = [specimen('CAM000001', 'Sequenced'), specimen('CAM000002', 'Tissue only'), specimen('CAM000003', 'Tissue only', { lat: 0.2 })]
})
afterEach(() => { app?.unmount(); app = null; document.body.replaceChildren(); vi.unstubAllGlobals() })

function mount() {
  const host = document.body.appendChild(document.createElement('div'))
  app = createApp(AreaSummary); app.use(pinia); app.mount(host)
  return host
}

describe('area summary', () => {
  it('counts specimens at once and plants when their cells arrive, reading each cell once', async () => {
    const area = useAreaSummaryStore()
    area.open(CENTRE)
    expect(area.specimens.individuals).toBe(2)
    expect(area.place).toBe('Pozo Cuyabeno, Ecuador')
    await settle()
    expect(area.plants.plants.map(({ name }) => name)).toEqual(['Solanum a'])
    expect(cellsAsked().length).toBeLessThanOrEqual(4)
    area.radius = 25
    await settle()
    expect(area.specimens.individuals).toBe(3)
    expect(new Set(cellsAsked()).size).toBe(cellsAsked().length)
    area.butterfly = 'any'
    area.toggleEvidence('needs_check')
    expect(area.plants.plants.map(({ name }) => name)).toEqual(['Solanum a', 'Solanum b'])
    area.hideUncertain = true
    expect(area.plants).toMatchObject({ records: 2, hidden: 1 })
  })

  it('drops the answer for a place that is no longer the one shown', async () => {
    const area = useAreaSummaryStore()
    let release
    hold = { name: 'area_cells/N00_W077.json', promise: new Promise(resolve => { release = resolve }) }
    area.open(CENTRE)
    await settle()
    expect(area.plantsState).toBe('loading')
    area.open({ lat: -30, lng: -50 })
    await settle()
    release()
    await settle()
    expect(area.plantsState).toBe('ready')
    expect(area.plants.records).toBe(0)
  })

  it('keeps the specimens and offers another try when a plant cell fails', async () => {
    failing.add('area_cells/N00_W077.json')
    const area = useAreaSummaryStore()
    area.open(CENTRE)
    const host = mount()
    await settle()
    expect(host.querySelector('.specimens').textContent).toContain('2 individuals')
    expect(host.querySelector('.plants').textContent).toContain('did not load')
    failing.clear()
    ;[...host.querySelectorAll('button')].find(button => button.textContent.includes('Try again')).click()
    await settle()
    expect(host.querySelector('.plants').textContent).toContain('Solanum a')
    expect(host.querySelector('.plants').textContent).toContain('Observed')
    expect(host.textContent).toContain('Plant records near a site do not confirm local butterfly use')
    expect(host.innerHTML).not.toMatch(/CAM\d{3,}/)
  })

  it('says when no plant is recorded, follows the map filters and clears them', async () => {
    const area = useAreaSummaryStore()
    useFilterStore().filters.status = ['Sequenced']
    area.open({ lat: 0.01, lng: -76.26 })
    files['area_cells/index.json'].cells = {}
    const host = mount()
    await settle()
    files['area_cells/index.json'].cells = { N00_W077: 2, S01_W077: 1 }
    expect(host.textContent).toContain('1 individual')
    expect(host.textContent).toContain('No mapped host-plant records within 15 km')
    ;[...host.querySelectorAll('button')].find(button => button.textContent.includes('Clear filters')).click()
    await nextTick()
    expect(host.textContent).toContain('2 individuals')
  })

  it('moves to typed coordinates and rejects what is not a place', async () => {
    const area = useAreaSummaryStore()
    area.open(CENTRE)
    const input = mount().querySelector('input[type=text]')
    const type = async text => { input.value = text; input.dispatchEvent(new Event('input')); input.dispatchEvent(new Event('change')); await nextTick() }
    await type('somewhere')
    expect(area.centre).toEqual(CENTRE)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    await type('-1.5 -77.25')
    expect(area.centre).toEqual({ lat: -1.5, lng: -77.25 })
  })

  it('groups the butterflies of a plant by their evidence and writes full names where initials clash', async () => {
    const kept = files['host_plant_associations.json'].associations
    const link = (butterfly_taxon, evidence_level) => ({ butterfly_taxon, host_taxon_slug: 'a', host_id_level: 'species', evidence_level })
    files['host_plant_associations.json'].associations = [link('Haetera piera', 'direct'), link('Hyposcada illinissa', 'needs_check'), link('Mechanitis polymnia', 'needs_check')]
    const area = useAreaSummaryStore()
    area.butterfly = 'any'
    area.toggleEvidence('needs_check')
    area.open(CENTRE)
    const host = mount()
    await settle()
    files['host_plant_associations.json'].associations = kept
    const rows = [...host.querySelectorAll('.plant-line')]
    expect(rows).toHaveLength(1)
    expect([...rows[0].querySelectorAll('.plant-facts')].map(line => ['.badge', '.host-of'].map(part => line.querySelector(part).textContent)))
      .toEqual([['Observed', 'Haetera piera'], ['Needs check', 'Hyposcada illinissa, M. polymnia']])
    expect(host.querySelector('.plants .totals').textContent).toContain('2 GBIF records')
    expect([...host.querySelectorAll('.print-only')].map(node => node.textContent)).toContain('Evidence: Observed, Reported, Needs check')
  })

  it('is part of a shared link', async () => {
    const area = useAreaSummaryStore()
    const view = useViewStore()
    area.radius = 25
    area.open(CENTRE)
    await nextTick()
    expect(new URLSearchParams(location.search).get('area')).toBe('0.01013,-76.25932,25')
    area.close()
    await nextTick()
    expect(location.search).not.toContain('area')
    window.history.replaceState({}, '', '/?area=0.01013,-76.25932,10')
    view.restoreVisualizationFromURL()
    expect([area.centre, area.radius]).toEqual([CENTRE, 10])
    area.close()
    for (const wrong of ['x', '95,1,10', '1']) { window.history.replaceState({}, '', `/?area=${wrong}`); view.restoreVisualizationFromURL(); expect(area.centre).toBeNull() }
  })
})
