// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createPinia } from 'pinia'
import { useDataStore } from '../../stores/data'
import { useDatasetStore } from '../../stores/datasetStore'
import DataTable from '../DataTable.vue'
import SequencingCoverage from '../SequencingCoverage.vue'

vi.mock('../../data/sequencingCoverage.json', () => ({
  default: { date: '2026-12-01', taxa: {
    'Greta annette': { manifest: 8, missing: 3, matched: 2, absent: [], conflicts: 1, aliases: 0 },
    'Greta andromica': { manifest: 2, missing: 1, matched: 1, absent: ['ilG1'], conflicts: 0, aliases: 0 },
  } },
}))

const host = document.createElement('div')
const all = selector => [...host.querySelectorAll(selector)]
const find = selector => host.querySelector(selector)
const header = label => all('thead th').find(th => th.textContent.trim() === label)
const names = () => all('tbody tr.taxon em').map(el => el.textContent)
const click = async el => { el.click(); await nextTick() }
const filter = async (label, value) => {
  const el = find(`[aria-label="${label}"]`)
  el.value = value
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input'))
  await nextTick()
}
let app
function mount(component = SequencingCoverage) {
  const pinia = createPinia()
  const reports = ref(false)
  const data = [
    ['Greta annette', 'Sequenced', 2],
    ['Greta andromica', 'Sequenced', 10],
    ['Greta annette', 'Manifest only', 1],
    ['Greta oto', 'Tissue only', 1],
    ['Ithomia salapia', 'Unverified', 1],
  ]
  useDatasetStore(pinia).loading = false
  useDatasetStore(pinia).allFeatures = data.flatMap(([scientific_name, sequencing_status, count], i) =>
    Array.from({ length: count }, (_, n) => ({
      id: `${i}-${n}`, source: 'Sanger Institute', lat: 1, lng: 2, scientific_name, sequencing_status,
      genus: scientific_name.split(' ')[0], taxon_rank: 'SPECIES',
    })))
  app = createApp(() => component === DataTable ? h(DataTable) : h(SequencingCoverage, {
    reports: reports.value, onSetView: view => { reports.value = view === 'reports' },
  })).use(pinia).provide('openImageGallery', () => {})
  app.mount(host)
  return useDataStore(pinia)
}

afterEach(() => {
  app.unmount()
  vi.restoreAllMocks()
})

it('sorts numeric counts, keeps full matching rows and downloads exactly the displayed order', async () => {
  mount()
  expect(all('thead th').map(th => th.textContent.trim())).toEqual([
    'Species', 'Sequenced', 'Manifest only', 'Tissue only', 'No tube tissue logged',
  ])
  expect(header('Sequenced').getAttribute('aria-sort')).toBe('descending')
  expect(names()).toEqual(['Greta andromica', 'Greta annette', 'Greta oto', 'Ithomia salapia'])
  await click(header('Sequenced').querySelector('button'))
  expect(names()).toEqual(['Greta oto', 'Ithomia salapia', 'Greta annette', 'Greta andromica'])
  await filter('Filter genus', 'Greta')
  await filter('Filter stage', 'Sequenced')
  expect(names()).toEqual(['Greta annette', 'Greta andromica'])
  expect(find('.scope span').textContent).toBe('13 specimens in total')
  const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv')
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await click(find('.export'))
  expect(download.mock.instances[0].download).toMatch(/^ithomiini_sequencing_species_.*\.csv$/)
  expect(await blob.mock.calls[0][0].text()).toMatch(/Species,Sequenced,Manifest only,Tissue only,No tube tissue logged\r\nGreta annette,2,1,0,0\r\nGreta andromica,10,0,0,0$/)
  await click(find('.clear'))
  expect(names()).toHaveLength(4)
})

it('filters grouped rows, drills into a genus and resets stage-specific filters on switching sources', async () => {
  mount()
  await click(find('[aria-label="Group by"] button'))
  await filter('Filter stage', 'Manifest only')
  expect(names()).toEqual(['Greta'])
  expect(header('Genus')).toBeTruthy()
  expect(find('.scope span').textContent).toBe('14 specimens in total')
  await click(find('.name'))
  expect(names()).toEqual(['Greta annette'])
  await click(find('.name'))
  expect(all('.detail .specimen')).toHaveLength(3)
  await click(find('[aria-label="Sequencing data"] button:last-child'))
  expect(names()).toEqual(['Greta annette', 'Greta andromica'])
  await click(header('Unmatched yield').querySelector('button'))
  await click(header('Unmatched yield').querySelector('button'))
  expect(names()).toEqual(['Greta andromica', 'Greta annette'])
  await filter('Filter reports', 'Unmatched yield')
  expect(names()).toEqual(['Greta andromica'])
  await click(find('.name'))
  expect(find('.detail').textContent).toContain('ilG1')
  await filter('Filter reports', 'Conflicts')
  expect(names()).toEqual(['Greta annette'])
})

it.each([['Table', DataTable], ['Sequencing', SequencingCoverage]])('matches trimmed text and toggles the same Species arrow in %s', async (_, component) => {
  mount(component)
  const records = component === DataTable
  if (records) await click(find('[title="Toggle column filters"]'))
  await filter(records ? 'Filter Species' : 'Find a genus or species', '  gReTa  ')
  const labels = () => [...new Set(all('tbody em').map(el => el.textContent))]
  const species = header('Species')
  if (!records) await click(species.querySelector('button'))
  expect(labels()).toEqual(['Greta andromica', 'Greta annette', 'Greta oto'])
  expect(species.getAttribute('aria-sort')).toBe('ascending')
  await click(species.querySelector('button'))
  expect(labels()).toEqual(['Greta oto', 'Greta annette', 'Greta andromica'])
  expect(species.getAttribute('aria-sort')).toBe('descending')
  expect(species.querySelector('.sort-icon.desc')).toBeTruthy()
  expect(all('th[aria-sort]')).toHaveLength(1)
})

it('exports genus totals and prevents empty downloads until local filters are cleared', async () => {
  mount()
  await click(find('[aria-label="Group by"] button'))
  await filter('Filter genus', 'Greta')
  const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv')
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await click(find('.export'))
  expect(await blob.mock.calls[0][0].text()).toMatch(/Genus,Sequenced,Manifest only,Tissue only,No tube tissue logged\r\nGreta,12,1,1,0$/)
  await filter('Filter stage', 'Unverified')
  expect(find('.figure:last-child').getAttribute('title')).toContain('No tissue is logged in the tube fields.')
  expect(find('.export').disabled).toBe(true)
  expect(find('.empty').textContent).toContain('No rows')
  await click(find('.clear'))
  expect(names()).toEqual(['Greta', 'Ithomia'])
  expect(find('.export').disabled).toBe(false)
})

it('keeps summary buttons, row filters, and complete stage counts in sync', async () => {
  mount()
  const buttons = all('.figure')
  await click(buttons[1])
  expect(names()).toEqual(['Greta annette'])
  expect(find('[aria-label="Filter stage"]').value).toBe('Manifest only')
  expect(buttons[1].getAttribute('aria-pressed')).toBe('true')
  expect(find('.scope strong').textContent).toBe('1 taxon with manifest-only specimens')
  expect(find('.scope span').textContent).toBe('3 specimens in total')
  expect(all('.taxon .bar span')).toHaveLength(4)
  await click(buttons[1])
  expect(names()).toHaveLength(4)
  await filter('Filter stage', 'Tissue only')
  expect(buttons[2].getAttribute('aria-pressed')).toBe('true')
  await click(find('.clear'))
  expect(find('.figure[aria-pressed=true]')).toBeNull()
})

it('finds conflicting names and opens mapped evidence without changing map filters', async () => {
  const store = mount()
  await click(find('[aria-label="Sequencing data"] button:last-child'))
  expect(find('.bar')).toBeNull()
  expect(find('.conflicts').textContent).toContain('1 name conflict')
  expect(find('.warning')).toBeTruthy()
  await click(find('.conflicts'))
  expect(names()).toEqual(['Greta annette'])
  expect(find('.warning')).toBeNull()
  await click(find('.name'))
  expect(find('.detail').textContent).toContain('3 unmatched manifest ToLIDs')
  await click(find('.mapped'))
  expect(names()).toEqual(['Greta annette'])
  expect(all('.batch h2').map(el => el.textContent)).toEqual(['Sequenced · 2', 'Manifest only · 1'])
  expect(store.filters.species).toEqual([])
  await click(find('.filter-map'))
  expect(store.filters.species).toEqual(['Greta annette'])
  expect(store.filters.source).toEqual(['Sanger Institute'])
})

it('uses the specimen label instead of a synthetic key and respects alternative taxonomy filters', async () => {
  const store = mount()
  store.allFeatures = [{
    ...store.allFeatures[0], id: 'NOID-SANGER-xyz', collection_location: 'Puyo',
    observation_date: '2006', sequencing_status: 'Unverified',
  }]
  store.filters.taxonomyCombinators.species = 'OR'
  await nextTick()
  await click(find('.name'))
  expect(find('.filter-map')).toBeNull()
  const button = find('.specimen button')
  expect(button.textContent.replace(/\s+/g, ' ')).toContain('No ID · Puyo 2006')
  expect(button.textContent).not.toContain('NOID-')
  await click(button)
  expect(store.focusPoint.properties.id).toBe('NOID-SANGER-xyz')
})
