<script setup>
// Every species' facts from the files the app always keeps on the device: works with no pack and no connection.
import { computed, onMounted, ref, shallowRef } from 'vue'
import { Search } from 'lucide-vue-next'
import { useDatasetStore } from '../stores/datasetStore'
import { useHostPlantStore } from '../stores/hostPlants'
import { fetchLocal } from '../utils/connectivity'
import { readGzipJson } from '../utils/gzipPayload'
import { formatChromosomeCount } from '../utils/goatHelpers'
import { hostNames, mimicryText, sequencingText } from '../utils/fieldLookup'

const MAX_ROWS = 40
const HOSTS_SHOWN = 8
const dataset = useDatasetStore()
const hostPlants = useHostPlantStore()
const species = shallowRef([])
const failed = ref(false)
const query = ref('')
const chosen = ref('')
const allHosts = ref(false)

async function load() {
  failed.value = false
  hostPlants.loadMetadata().catch(() => {})
  try {
    const path = dataset.manifest?.lite_field_summary?.path
    if (!path) throw new Error('This build has no field summary')
    const response = await fetchLocal(`${import.meta.env.BASE_URL}data/${path}`)
    if (!response.ok) throw new Error(`${path} returned ${response.status}`)
    species.value = (await readGzipJson(await response.arrayBuffer())).species
  } catch { failed.value = true }
}
onMounted(load)

const words = computed(() => query.value.trim().toLowerCase().split(/\s+/).filter(Boolean))
const matches = computed(() => species.value.filter(entry => {
  const text = `${entry.scientific_name} ${entry.tribe} ${entry.subspecies.join(' ')} ${entry.mimicry_rings.join(' ')}`.toLowerCase()
  return words.value.every(word => text.includes(word))
}))
const byCount = counts => Object.entries(counts).sort((a, b) => b[1] - a[1])
const plural = (count, one, many) => `${count.toLocaleString('en')} ${count === 1 ? one : many}`

const hosts = computed(() => hostNames(hostPlants.associations.filter(entry => entry.butterfly_taxon === chosen.value)))
function toggle(name) {
  chosen.value = chosen.value === name ? '' : name
  allHosts.value = false
}
function genomeOf(name) {
  const facts = dataset.getGoatForSpecies(name)
  if (!facts) return []
  const inferred = fact => (fact.source === 'ancestor' ? ' (estimated from relatives)' : '')
  const chromosomes = dataset.getChromosomeNumber(name)
  return [
    facts.genome_size && `Genome ${dataset.formatGenomeSize(facts.genome_size.value)}${inferred(facts.genome_size)}`,
    chromosomes && `Chromosomes ${formatChromosomeCount(chromosomes)}${inferred(chromosomes)}`,
  ].filter(Boolean)
}
const rows = computed(() => matches.value.slice(0, MAX_ROWS))
const facts = computed(() => {
  const entry = species.value.find(({ scientific_name: name }) => name === chosen.value)
  if (!entry) return null
  return [
    ['Countries', byCount(entry.countries).map(([name, count]) => `${name} ${count.toLocaleString('en')}`).join(', ')],
    ['Mimicry rings', mimicryText(entry)],
    ['Sequencing', sequencingText(entry.sequencing)],
    ['Host plants', (allHosts.value ? hosts.value : hosts.value.slice(0, HOSTS_SHOWN)).join(', ')],
    ['Genome', genomeOf(entry.scientific_name).join(', ')],
    ['Subspecies', entry.subspecies.join(', ')],
  ]
})
</script>

<template>
  <div class="lookup">
    <label class="search"><Search :size="17" aria-hidden="true" />
      <input v-model="query" type="search" placeholder="Species, tribe or mimicry ring" aria-label="Find a species" autocomplete="off" />
    </label>
    <p v-if="failed" class="empty" role="alert">The species list did not load. <button type="button" @click="load">Try again</button></p>
    <p v-else-if="!species.length" class="empty" role="status">Loading species…</p>
    <template v-else>
      <p class="count" role="status">{{ plural(matches.length, 'species', 'species') }}<template v-if="matches.length > MAX_ROWS">, first {{ MAX_ROWS }} shown</template></p>
      <ul v-if="rows.length">
        <li v-for="entry in rows" :key="entry.scientific_name" :class="{ open: chosen === entry.scientific_name }">
          <button type="button" class="species" :aria-expanded="chosen === entry.scientific_name" @click="toggle(entry.scientific_name)">
            <em>{{ entry.scientific_name }}</em><span class="tribe">{{ entry.tribe }}</span><span class="records">{{ plural(entry.record_count, 'record', 'records') }}</span>
          </button>
          <dl v-if="chosen === entry.scientific_name">
            <template v-for="[label, text] in facts" :key="label"><div><dt>{{ label }}</dt><dd :class="{ none: !text }">{{ text || 'None recorded' }}
              <button v-if="label === 'Host plants' && hosts.length > HOSTS_SHOWN" type="button" class="more" :aria-expanded="allHosts" @click="allHosts = !allHosts">{{ allHosts ? 'Show fewer' : `Show all ${hosts.length} host plants` }}</button></dd></div></template>
          </dl>
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.search { display: flex; align-items: center; gap: 8px; padding: 0 12px; border: 1px solid var(--color-border-control); border-radius: 10px; color: var(--color-text-secondary); background: var(--color-bg-secondary); }
.search input { flex: 1; min-width: 0; height: 44px; border: 0; color: var(--color-text-primary); background: none; font-size: 16px; }
.count, .empty { margin: 10px 2px 6px; color: var(--color-text-secondary); font-size: 13px; }
.empty button { color: var(--color-accent-text); text-decoration: underline; cursor: pointer; }
ul { list-style: none; border: 1px solid var(--color-border-control); border-radius: 10px; background: var(--color-bg-secondary); overflow: hidden; }
li + li { border-top: 1px solid var(--color-border-control); }
li.open { box-shadow: inset 4px 0 0 var(--color-accent); }
.species { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; padding: 8px 14px; text-align: left; cursor: pointer; }
.species:hover { background: var(--color-bg-hover); }
.species em { flex: 1; min-width: 0; font-size: 14.5px; font-weight: 600; }
.tribe { padding: 1px 8px; border: 1px solid var(--color-accent-text); border-radius: 999px; color: var(--color-accent-text); font-size: 12px; }
.records { min-width: 92px; color: var(--color-text-secondary); font-size: 12.5px; text-align: right; font-variant-numeric: tabular-nums; }
dl { padding: 2px 14px 12px 18px; font-size: 13.5px; }
dl div { display: grid; grid-template-columns: 112px 1fr; gap: 10px; padding: 6px 0; border-top: 1px solid var(--color-border); }
dt { color: var(--color-text-secondary); }
.more { display: block; min-height: 24px; color: var(--color-accent-text); font-weight: 600; cursor: pointer; }
.more:hover { text-decoration: underline; }
.none { color: var(--color-text-secondary); }
@media (max-width: 600px) { .records { min-width: 0; } dl div { grid-template-columns: 92px 1fr; } .more, .empty button { min-height: 44px; } }
</style>
