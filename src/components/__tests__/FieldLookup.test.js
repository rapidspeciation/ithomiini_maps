// @vitest-environment happy-dom
import { gzipSync, strToU8 } from 'fflate'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import FieldLookup from '../FieldLookup.vue'
import { useDatasetStore } from '../../stores/datasetStore'

afterEach(() => vi.unstubAllGlobals())

it('shows eight host plants and the rest on request', async () => {
  const species = [{ scientific_name: 'Mechanitis polymnia', tribe: 'Ithomiini', subspecies: [], mimicry_rings: [], countries: { Ecuador: 3 },
    sequencing: { Unverified: 2, Observation: 1 }, record_count: 3 }]
  const associations = Array.from({ length: 10 }, (_, i) => ({ butterfly_taxon: 'Mechanitis polymnia', host_taxon_rank: 'species',
    host_taxon_name: `Solanum plant${i}`, host_plant_genus: 'Solanum', host_plant_family: 'Solanaceae' }))
  vi.stubGlobal('fetch', vi.fn(async url => (String(url).endsWith('lite.json.gz')
    ? new Response(gzipSync(strToU8(JSON.stringify({ species }))))
    : new Response(JSON.stringify({ associations, taxa: [], metadata: {} })))))
  const pinia = createPinia()
  setActivePinia(pinia)
  useDatasetStore().manifest = { lite_field_summary: { path: 'lite.json.gz' } }
  const host = document.createElement('div')
  const app = createApp(FieldLookup).use(pinia)
  app.mount(host)
  await vi.waitFor(() => expect(host.querySelector('.species')).not.toBeNull())
  host.querySelector('.species').click()
  await vi.waitFor(() => expect(host.querySelector('.more')?.textContent).toBe('Show all 10 host plants'))
  expect(host.textContent).toContain('No tube tissue logged 2')
  expect(host.textContent).not.toContain('Observation')
  expect(host.textContent).not.toContain('Solanum plant9')
  host.querySelector('.more').click()
  await nextTick()
  expect(host.textContent).toContain('Solanum plant9')
  app.unmount()
})
