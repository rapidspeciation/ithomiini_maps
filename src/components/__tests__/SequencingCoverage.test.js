// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createPinia } from 'pinia'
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
  useDatasetStore(pinia).allFeatures = data.flatMap(([scientific_name, sequencing_status, count], i) =>
    Array.from({ length: count }, (_, n) => ({
      id: `${i}-${n}`, source: 'Sanger Institute', lat: 1, lng: 2, scientific_name, sequencing_status,
      genus: scientific_name.split(' ')[0], taxon_rank: 'SPECIES',
    })))
  app = createApp(() => component === DataTable ? h(DataTable) : h(SequencingCoverage, {
    reports: reports.value, onSetView: view => { reports.value = view === 'reports' },
  })).use(pinia).provide('openImageGallery', () => {})
  app.mount(host)
}

afterEach(() => {
  app.unmount()
  vi.restoreAllMocks()
})

it('sorts numeric counts, keeps full matching rows and downloads exactly the displayed order', async () => {
  mount()
  expect(all('thead th').map(th => th.textContent.trim())).toEqual([
    'Species', 'Sequenced', 'Manifest only', 'Tissue only', 'Unverified',
  ])
  expect(header('Sequenced').getAttribute('aria-sort')).toBe('descending')
  expect(names()).toEqual(['Greta andromica', 'Greta annette', 'Greta oto', 'Ithomia salapia'])
  await click(header('Sequenced').querySelector('button'))
  expect(names()).toEqual(['Greta oto', 'Ithomia salapia', 'Greta annette', 'Greta andromica'])
  await filter('Filter genus', 'Greta')
  await filter('Filter stage', 'Sequenced')
  expect(names()).toEqual(['Greta annette', 'Greta andromica'])
  expect(find('.scope strong').textContent).toBe('13 Sanger specimens')
  const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv')
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await click(find('.export'))
  expect(download.mock.instances[0].download).toMatch(/^ithomiini_sequencing_species_.*\.csv$/)
  expect(await blob.mock.calls[0][0].text()).toMatch(/Species,Sequenced,Manifest only,Tissue only,Unverified\r\nGreta annette,2,1,0,0\r\nGreta andromica,10,0,0,0$/)
  await click(find('.clear'))
  expect(names()).toHaveLength(4)
})

it('filters grouped rows, drills into a genus and resets stage-specific filters on switching sources', async () => {
  mount()
  await click(find('[aria-label="Group by"] button'))
  await filter('Filter stage', 'Manifest only')
  expect(names()).toEqual(['Greta'])
  expect(header('Genus')).toBeTruthy()
  expect(find('.scope strong').textContent).toBe('14 Sanger specimens')
  await click(find('.name'))
  expect(names()).toEqual(['Greta annette'])
  await click(find('.name'))
  expect(all('.detail .specimen')).toHaveLength(3)
  await click(find('[aria-label="Sequencing data"] button:last-child'))
  expect(names()).toEqual(['Greta annette', 'Greta andromica'])
  await click(header('Unmatched yield').querySelector('button'))
  await click(header('Unmatched yield').querySelector('button'))
  expect(names()).toEqual(['Greta andromica', 'Greta annette'])
  await filter('Filter stage', 'Unmatched yield')
  expect(names()).toEqual(['Greta andromica'])
  await click(find('.name'))
  expect(find('.detail').textContent).toContain('ilG1')
  await filter('Filter stage', 'Conflicts')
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
  expect(await blob.mock.calls[0][0].text()).toMatch(/Genus,Sequenced,Manifest only,Tissue only,Unverified\r\nGreta,12,1,1,0$/)
  await filter('Filter stage', 'Unverified')
  expect(find('.export').disabled).toBe(true)
  expect(find('.empty').textContent).toContain('No rows')
  await click(find('.clear'))
  expect(names()).toEqual(['Greta', 'Ithomia'])
  expect(find('.export').disabled).toBe(false)
})
