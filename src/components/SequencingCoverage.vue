<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronRight, Dna, ExternalLink, ListFilter, MapPin, Search } from 'lucide-vue-next'
import { useDataStore } from '../stores/data'
import { displayRecordId, isSyntheticId } from '../utils/recordId'
import { displayStatusLabel, getStatusColor, getStatusTooltip } from '../utils/constants'
import { SANGER, NO_GENUS, mapTaxa, sourceTaxa, summarize, referenceSelection } from '../utils/sequencing'
import { evidenceTypes } from '../utils/statusFilters'
import reference from '../data/sequencingCoverage.json'
import { useTableSort, compareValues } from '../composables/useTableSort'
import { useIncrementalLimits } from '../composables/useTablePagination'
import { downloadTableCsv } from '../utils/tableExport'
import SortableHeaderCell from './SortableHeaderCell.vue'
import ThemeToggleButton from './ThemeToggleButton.vue'
import TableToolbar from './table/TableToolbar.vue'
import TablePagination from './table/TablePagination.vue'

const props = defineProps({ reports: Boolean })
const emit = defineEmits(['set-view'])
const store = useDataStore()
const query = ref('')
const genusScope = ref('')
const stage = ref('')
const toggleStage = label => { stage.value = stage.value === label ? '' : label }
const genus = ref(false)
const hasFilters = computed(() => Boolean(query.value.trim() || genusScope.value || stage.value))
const clearFilters = () => {
  query.value = genusScope.value = stage.value = ''
}
const expanded = ref(null)
const list = ref(null)
const table = ref(null)
const format = n => n.toLocaleString('en-US')
const sum = counts => counts.reduce((a, b) => a + b, 0)
const features = computed(() => store.filteredGeoJSON?.features ?? [])
const mapped = computed(() => mapTaxa(features.value))
const allSanger = computed(() => store.allFeatures.filter(row => row.source === SANGER).length)
const selection = computed(() => referenceSelection(features.value, allSanger.value))
const referenceTaxa = computed(() => sourceTaxa(reference.taxa, selection.value))
const taxa = computed(() => props.reports ? referenceTaxa.value : mapped.value)
const genera = computed(() => [...new Set(taxa.value.map(item => item.genus))].sort())
const headings = computed(() => props.reports
  ? ['On manifest', 'Unmatched manifest', 'With ToLQC yield', 'Unmatched yield']
  : evidenceTypes.map(displayStatusLabel))
const stageKeys = computed(() => props.reports ? headings.value : evidenceTypes)
const columns = computed(() => [
  { key: 'label', label: genus.value ? 'Genus' : 'Species' },
  ...headings.value.map((label, key) => ({
    key,
    label,
    title: !props.reports ? getStatusTooltip(evidenceTypes[key]) : undefined,
  })),
])
const summary = computed(() => {
  const items = genusScope.value ? taxa.value.filter(item => item.genus === genusScope.value) : taxa.value
  const index = stage.value === 'Conflicts'
    ? 'conflicts'
    : stageKeys.value.indexOf(stage.value)
  return summarize(items, query.value, genus.value, index === -1 ? null : index)
})
const evidenceLabel = i => props.reports
  ? ['on the manifest', 'with unmatched manifest IDs', 'with ToLQC yield', 'with unmatched yield IDs'][i]
  : ['with sequenced specimens', 'with manifest-only specimens', 'with tissue-only specimens', 'with no tube tissue logged'][i]
const filterLabel = i => 'Show ' + (genus.value ? 'genera ' : 'taxa ') + evidenceLabel(i)
const filterTitle = i => {
  const base = filterLabel(i)
  if (props.reports) return base
  const detail = getStatusTooltip(evidenceTypes[i])
  return detail ? `${base} — ${detail}` : base
}
const cellValue = (row, key) => key === 'label' ? row.label : row.counts[key]
const { sortKey, sortDirection, sortedData, toggleSort } = useTableSort(computed(() => summary.value.groups), {
  defaultSortKey: 0,
  defaultDirection: 'desc',
  compareRows: (a, b, key, direction) => compareValues(cellValue(a, key), cellValue(b, key), direction),
})
// When the header is pinned, bring the new first row into view without hiding the table.
const sortRows = key => {
  toggleSort(key)
  if (list.value.scrollTop > table.value.offsetTop) list.value.scrollTop = table.value.offsetTop
}
const exportCsv = () => {
  if (store.exportBlockReason) return alert(store.exportBlockReason)
  const name = (props.reports ? 'reports_' : 'sequencing_') + (genus.value ? 'genus' : 'species')
  downloadTableCsv(name, columns.value, sortedData.value, cellValue)
}
watch(() => props.reports, () => {
  stage.value = ''
  sortKey.value = 0
  sortDirection.value = 'desc'
})
watch(genera, options => {
  if (!options.includes(genusScope.value)) genusScope.value = ''
})
const taxonCount = computed(() => {
  const groups = summary.value.groups
  if (!genus.value) return groups.length + (groups.length === 1 ? ' taxon' : ' taxa')
  const count = groups.filter(group => group.label !== NO_GENUS).length
  return count + (count === 1 ? ' genus' : ' genera')
})
const { getLimit: specimenLimit, showMore: showMoreSpecimens, resetLimits: resetSpecimenLimits } = useIncrementalLimits(20)
watch(expanded, resetSpecimenLimits)
const selectedTaxon = computed(() => expanded.value && mapped.value.find(item => item.name === expanded.value))
const specimens = computed(() => {
  const records = selectedTaxon.value?.records ?? []
  return evidenceTypes.map(key => ({
    key,
    label: displayStatusLabel(key),
    records: records.filter(record => record.sequencing_status === key),
    limit: specimenLimit(key),
  })).filter(group => group.records.length)
})
const showMappedTaxon = async name => {
  query.value = name
  emit('set-view', 'sequencing')
  await nextTick()
  expanded.value = name
}
// Only narrow the species filter when it cannot change a combined taxonomy selection.
const canFilterMap = computed(() => !store.filters.subspecies.length &&
  store.filters.taxonomyCombinators.species === 'AND')
const filterMap = name => {
  store.filters.species = [name]
  emit('set-view', 'map')
}
const platformName = url => ({ pacbio: 'PacBio', ont: 'ONT', illumina: 'Illumina' })[new URL(url).pathname.split('/')[1]] || 'Platform'
const referenceInfo = computed(() => summary.value.visible.reduce((counts, row) => {
  counts.aliases += row.evidence.aliases
  counts.conflicts += row.evidence.conflicts
  return counts
}, { aliases: 0, conflicts: 0 }))
const percent = (value, total) => total ? (value * 100 / total).toFixed(1) + '%' : '—'
const total = computed(() => sum(summary.value.totals))
const showSpecimen = async record => {
  emit('set-view', 'map')
  await nextTick()
  store.focusPoint = { lat: record.lat, lng: record.lng, properties: record }
}
const drillDown = label => {
  if (genus.value) {
    genusScope.value = label
    genus.value = false
  } else expanded.value = expanded.value === label ? null : label
}
watch([features, genus, genusScope, query, stage, () => props.reports], () => {
  expanded.value = null
  if (list.value) list.value.scrollTop = 0
})
</script>

<template>
  <section class="coverage" aria-labelledby="coverage-title">
    <TableToolbar variant="sequencing" :export-disabled="!sortedData.length || !!store.exportBlockReason"
      :export-title="store.exportBlockReason" @export="exportCsv">
      <template #leading>
        <h1 id="coverage-title"><Dna aria-hidden="true" />Sequencing</h1>
      </template>
      <template #before-export>
        <ThemeToggleButton class="seq-theme-toggle" />
      </template>
      <template #after-export>
        <div class="switch seq-data-switch" aria-label="Sequencing data" role="group">
          <button :aria-pressed="!reports" @click="emit('set-view','sequencing')">Map specimens</button>
          <button :aria-pressed="reports" @click="emit('set-view','reports')">ToLQC &amp; manifest</button>
        </div>
      </template>
    </TableToolbar>

    <div ref="list" class="scroll">
      <div class="overview">
        <div class="scope" aria-live="polite">
          <strong v-if="reports">{{ taxonCount }} {{ selection ? 'in map selection' : 'in reports' }}</strong>
          <template v-else-if="stage">
            <strong>{{ taxonCount }} {{ evidenceLabel(stageKeys.indexOf(stage)) }}</strong>
            <span>{{ format(total) }} {{ total === 1 ? 'specimen' : 'specimens' }} in total</span>
          </template>
          <template v-else>
            <strong>{{ format(total) }} Meier Group {{ total === 1 ? 'specimen' : 'specimens' }}</strong>
            <span>{{ taxonCount }}</span>
          </template>
          <button v-if="reports && (referenceInfo.conflicts || stage === 'Conflicts')" class="conflicts"
            :aria-pressed="stage === 'Conflicts'" @click="toggleStage('Conflicts')">
            <ListFilter :size="15" aria-hidden="true" />
            {{ referenceInfo.conflicts }} name {{ referenceInfo.conflicts === 1 ? 'conflict' : 'conflicts' }}
          </button>
        </div>
        <div class="figures" :class="{ pairs: reports }">
          <button v-for="(n, i) in summary.totals" :key="stageKeys[i]" class="figure"
            :aria-pressed="stage === stageKeys[i]" :class="{ subset: reports && i % 2 }"
            :title="filterTitle(i)" :aria-label="filterLabel(i) + ' · ' + format(n)"
            @click="toggleStage(stageKeys[i])">
            <span class="figure-label">
              <i v-if="!reports" :style="{ '--stage': getStatusColor(evidenceTypes[i]) }"></i>
              {{ reports && i % 2 ? 'Unmatched' : headings[i] }}
              <ListFilter :size="14" aria-hidden="true" />
            </span>
            <strong>{{ format(n) }}</strong>
            <small v-if="!reports">{{ percent(n, total) }}</small>
            <small v-else-if="i % 2">{{ percent(n, summary.totals[i - 1]) }}</small>
          </button>
        </div>
        <div class="bar" v-if="!reports && total" aria-hidden="true">
          <span v-for="(n, i) in summary.totals" :key="i"
            :style="{ flex: n, '--stage': getStatusColor(evidenceTypes[i]) }"></span>
        </div>
        <p class="hint">
          <template v-if="reports">Map filters select taxa. Manifest and yield counts cover whole taxa and can overlap. Unmatched ToLIDs have no collection match.</template>
          <template v-else>Map filters apply. Sequenced means positive ToLQC yield.</template>
        </p>
      </div>

      <div class="tools">
        <div class="search-tools">
          <label class="find"><Search aria-hidden="true" />
            <input v-model="query" type="search" aria-label="Find a genus or species" :placeholder="hasFilters ? 'Search' : 'Genus or species'">
          </label>
          <button v-if="hasFilters" class="clear" @click="clearFilters" aria-label="Clear filters" title="Clear filters">
            Clear<span> filters</span>
          </button>
        </div>
        <select v-model="genusScope" aria-label="Filter genus">
          <option value="">All genera</option>
          <option v-for="name in genera" :key="name" :value="name">{{ name }}</option>
        </select>
        <select v-model="stage" :aria-label="reports ? 'Filter reports' : 'Filter stage'">
          <option value="">{{ reports ? 'All reports' : 'All stages' }}</option>
          <option v-for="(label, i) in headings" :key="stageKeys[i]" :value="stageKeys[i]">{{ label }}</option>
          <option v-if="reports" value="Conflicts">Name conflicts</option>
        </select>
        <div class="switch" role="group" aria-label="Group by">
          <button :aria-pressed="genus" @click="genus = true">Genus</button>
          <button :aria-pressed="!genus" @click="genus = false">Species</button>
        </div>
      </div>
      <div v-if="!sortedData.length" class="empty">
        <template v-if="hasFilters">No rows match these filters.</template>
        <template v-else-if="reports">No reports match this map selection. Try widening your map filters.</template>
        <template v-else>
          <strong>No Meier Group specimens match these filters.</strong>
          <p>Include Meier Group in Sources or check the selected filters. You can also compare the selected taxa with the public reports.</p>
          <button @click="emit('set-view','reports')">Compare ToLQC &amp; manifest</button>
        </template>
      </div>
      <table v-else ref="table" :aria-label="reports ? 'ToLQC &amp; manifest' : 'Map specimens'">
        <thead>
          <tr class="grid columns" :class="{ stages: !reports }">
            <SortableHeaderCell v-for="col in columns" :key="col.key" :column="col"
              :style="!reports && col.key !== 'label' ? { '--stage': getStatusColor(evidenceTypes[col.key]) } : null"
              :sort-key="sortKey" :direction="sortDirection" @sort="sortRows" />
          </tr>
        </thead>
        <tbody>
          <template v-for="group in sortedData" :key="group.label">
            <tr class="grid taxon" :class="{ expanded: expanded === group.label }" @click="drillDown(group.label)">
              <td>
                <button class="name" :aria-expanded="genus ? undefined : expanded === group.label">
                  <ChevronRight aria-hidden="true" :class="{ rotated: expanded === group.label }" />
                  <span class="taxon-label">
                    <em>{{ group.label }}</em>
                    <span v-if="!reports" class="bar" aria-hidden="true">
                      <span v-for="(n, i) in group.counts" :key="i"
                        :style="{ flex: n, '--stage': getStatusColor(evidenceTypes[i]) }"></span>
                    </span>
                    <small v-else-if="stage !== 'Conflicts' && group.items.some(item => item.evidence.conflicts)" class="warning">Name conflict</small>
                  </span>
                </button>
              </td>
              <td v-for="(n, i) in group.counts" :key="i" :class="{ zero: !n, highlight: n && !reports && i === 0 }">
                {{ format(n) }}
              </td>
            </tr>
            <tr v-if="expanded === group.label" class="detail-row">
              <td colspan="5" class="detail">
                <template v-if="reports">
                  <button v-if="selectedTaxon" class="mapped" @click="showMappedTaxon(group.label)">
                    <MapPin aria-hidden="true" /> View {{ format(selectedTaxon.records.length) }} mapped {{ selectedTaxon.records.length === 1 ? 'specimen' : 'specimens' }}
                  </button>
                  <template v-for="item in group.items" :key="item.name">
                    <a v-if="item.evidence.report" :href="item.evidence.report" target="_blank" rel="noopener noreferrer">
                      {{ item.name }} · ToLQC <ExternalLink aria-hidden="true" />
                    </a>
                    <span v-else>No public species report available in this review.</span>
                    <a v-for="(n, url) in item.evidence.platforms" :key="url" :href="url" target="_blank" rel="noopener noreferrer">
                      {{ platformName(url) }} report ({{ n }}) <ExternalLink aria-hidden="true" />
                    </a>
                    <p v-if="item.evidence.missing">{{ format(item.evidence.missing) }} unmatched manifest {{ item.evidence.missing === 1 ? 'ToLID' : 'ToLIDs' }} · Only the count is public here.</p>
                    <p v-if="item.evidence.conflicts">{{ item.evidence.conflicts }} collection {{ item.evidence.conflicts === 1 ? 'ID has' : 'IDs have' }} a different species name.</p>
                    <p v-if="item.evidence.aliases">{{ item.evidence.aliases }} additional {{ item.evidence.aliases === 1 ? 'ToLID' : 'ToLIDs' }} excluded pending identification.</p>
                    <p v-if="item.evidence.absent.length"><strong>Positive yield without a collection match</strong><br>{{ item.evidence.absent.join(', ') }}</p>
                  </template>
                </template>
                <template v-else>
                  <button v-if="canFilterMap" class="filter-map" @click="filterMap(group.label)">
                    <MapPin aria-hidden="true" /> Filter map to {{ group.label }}
                  </button>
                  <section v-for="batch in specimens" :key="batch.key" class="batch">
                    <h2 :title="getStatusTooltip(batch.key)"><i :style="{ '--stage': getStatusColor(batch.key) }"></i>{{ batch.label }} · {{ format(batch.records.length) }}</h2>
                    <div class="specimens">
                      <div v-for="record in batch.records.slice(0, batch.limit)" :key="record.id" class="specimen">
                        <button @click="showSpecimen(record)" title="Show specimen on map">
                          <MapPin aria-hidden="true" /><span class="sr-only">Show on map </span>
                          {{ displayRecordId(record.id) }}
                          <template v-if="isSyntheticId(record.id)"> · {{ record.collection_location || record.country }} {{ record.observation_date }}</template>
                        </button>
                        <a v-if="record.sequencing_url" :href="record.sequencing_url" target="_blank" rel="noopener noreferrer">
                          ToLQC · {{ record.sequencing_tolid }} <ExternalLink aria-hidden="true" />
                        </a>
                      </div>
                    </div>
                    <TablePagination
                      mode="incremental"
                      :remaining="batch.records.length - batch.limit"
                      item-label="specimens"
                      @show-more="showMoreSpecimens(batch.key)"
                    />
                  </section>
                </template>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <p v-if="reports" class="foot">Manifest review {{ reference.date }} · {{ referenceInfo.aliases }} {{ referenceInfo.aliases === 1 ? 'alias' : 'aliases' }} excluded. Positive yield alone does not establish sequencing depth.</p>
    </div>
  </section>
</template>

<style scoped>
.coverage {
  --stage-tint: black 8%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  color: var(--color-text-primary);
  background: var(--color-bg-secondary);
  font-size: .875rem;
  font-variant-numeric: tabular-nums;
  line-height: 1.45;
}
:global([data-mode="dark"] .coverage) { --stage-tint: white 32%; }
button, input, select { color: inherit; font: inherit; }
button { cursor: pointer; border: 0; background: none; }
button, a { transition: background .15s; }
.scope, .tools, .name, .find, h1, .figure span, .specimen { display: flex; align-items: center; }
.tools, .scope { gap: 12px; justify-content: space-between; }
.tools {
  padding: 12px 18px;
  background: var(--color-bg-primary);
  border-bottom: 1px solid var(--color-border);
}
.seq-theme-toggle { margin-left: auto; }
h1 { font-size: 1.1rem; font-weight: 600; margin: 0; gap: 8px; }
h1 svg { color: var(--color-accent-text); width: 22px; }
.switch { display: flex; border: 1px solid var(--color-border-control); border-radius: 7px; overflow: hidden; }
.switch button {
  flex: auto;
  font-size: .825rem;
  color: var(--color-text-secondary);
  background: var(--color-bg-tertiary);
  padding: 7px 12px;
  white-space: nowrap;
}
.switch button + button { border-left: 1px solid var(--color-border-control); }
.switch button:hover, .taxon:hover { background: var(--color-bg-hover); }
.switch button[aria-pressed=true], .taxon.expanded {
  background: rgb(var(--color-accent-rgb) / .13);
  color: var(--color-accent-text);
}
.switch button[aria-pressed=true] { font-weight: 600; }
.scroll { position: relative; overflow-y: auto; flex: 1; }
.overview {
  margin: 16px 18px;
  border: 1px solid var(--color-border-control);
  border-radius: 9px;
  overflow: hidden;
  background: var(--color-bg-primary);
}
.scope { padding: 10px 14px; border-bottom: 1px solid var(--color-border); }
.scope span, small, .hint, .foot, .empty, .zero { color: var(--color-text-secondary); }
.scope span { text-align: right; }
.figures { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
.figure { position: relative; padding: 10px 14px; text-align: left; }
.figure:hover, .conflicts:hover { background: var(--color-bg-hover); }
.figure[aria-pressed=true], .conflicts[aria-pressed=true] {
  background: rgb(var(--color-accent-rgb) / .1);
  box-shadow: inset 0 0 0 2px var(--color-accent-text);
}
.figure:focus-visible, .switch button:focus-visible { outline-offset: -3px; }
.figure svg { color: var(--color-text-secondary); margin-left: auto; flex: none; }
.pairs .subset { border-left: 0; background-color: var(--color-bg-secondary); }
.pairs .subset strong { font-size: 1rem; }
.pairs .subset:hover { background-color: var(--color-bg-hover); }
.pairs .figure:nth-child(3) { border-left-color: var(--color-border-control); }
.conflicts {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: .8rem;
  padding: 5px 9px;
  margin-block: -6px;
  border-radius: 6px;
  color: var(--color-accent-text);
  border: 1px solid var(--color-border-control);
}
.figure + .figure:not(.subset) { border-left: 1px solid var(--color-border); }
.figure span { gap: 6px; font-size: .83rem; }
.figure i, .batch i, .stages th:not(:first-child) :deep(.th-content)::before {
  content: "";
  border-radius: 50%;
  width: 9px;
  height: 9px;
  flex: none;
}
.figure i, .batch i, .stages th:not(:first-child) :deep(.th-content)::before, .bar span {
  background: var(--stage);
  background: color-mix(in srgb, var(--stage), var(--stage-tint));
}
.figure strong { margin-right: 9px; font-size: 1.35rem; font-weight: 600; }
small, .hint, .foot { font-size: .8rem; }
.hint, .foot { padding: 9px 14px; margin: 0; }
.hint { border-top: 1px solid var(--color-border); }
.bar { display: flex; height: 7px; }
.tools { border-top: 1px solid var(--color-border); justify-content: start; gap: 8px; }
.tools .switch { margin-left: auto; flex: none; }
.tools select { font-size: .825rem; padding: 7px 10px; max-width: 28%; min-height: 36px; }
.search-tools { display: flex; align-items: center; min-width: 0; gap: 5px; }
.clear { color: var(--color-accent-text); text-decoration: underline; white-space: nowrap; font-size: .825rem; }
.find { min-width: 0; position: relative; color: var(--color-text-secondary); }
.find svg { position: absolute; left: 10px; width: 16px; pointer-events: none; }
input, select {
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border-control);
  border-radius: 7px;
  min-width: 0;
  color: var(--color-text-primary);
}
input { width: 100%; padding: 7px 8px 7px 34px; }
input::placeholder { color: var(--color-text-secondary); }
table, thead, tbody { display: block; width: 100%; }
/* Keep the browser from following a reordered row past the sticky header. */
tbody { overflow-anchor: none; }
thead { position: sticky; top: 0; z-index: 1; }
.grid {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) repeat(4, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 18px;
  align-items: center;
  text-align: center;
  border-bottom: 1px solid var(--color-border);
}
.grid > :first-child { text-align: left; }
.columns { background: var(--color-bg-tertiary); font-size: .8rem; padding-block: 0; }
.columns th { font-weight: 600; text-align: inherit; }
.columns :deep(.th-content) { min-height: 44px; }
.columns th:not(:first-child) :deep(.th-content) { justify-content: center; }
.taxon { min-height: 44px; cursor: pointer; padding-block: 6px; }
.name { width: 100%; gap: 8px; overflow-wrap: anywhere; text-align: left; padding: 0; }
.name svg, .detail svg { width: 16px; height: 16px; flex: none; }
.rotated { transform: rotate(90deg); }
.highlight { font-weight: 600; }
.taxon-label { display: grid; flex: 1; min-width: 0; gap: 4px; }
.taxon-label .bar { height: 4px; width: min(132px, 100%); border-radius: 3px; overflow: hidden; }
.warning { font-weight: 600; }
.batch h2 { display: flex; align-items: center; gap: 6px; margin: 8px 0 2px; font-size: .85rem; font-weight: 600; }
.specimens { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 330px), 1fr)); column-gap: 28px; }
.detail {
  width: 100%;
  display: block;
  padding: 8px 18px 8px 42px;
  background: var(--color-bg-primary);
  overflow-wrap: anywhere;
  border-left: 3px solid var(--color-accent);
}
.detail p { margin: 5px 0; }
.detail button, .detail a, .empty button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  color: var(--color-accent-text);
  padding: 0 12px 0 0;
  text-align: left;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.detail :is(.mapped, .filter-map) {
  padding: 5px 10px;
  border: 1px solid var(--color-border-control);
  border-radius: 7px;
  text-decoration: none;
  margin: 3px 12px 3px 0;
}
.detail :is(.mapped, .filter-map):hover { background: var(--color-bg-hover); }
.specimen { justify-content: space-between; flex-wrap: wrap; border-top: 1px solid var(--color-border); }
.detail-row { display: block; }
.empty { padding: 28px 20px; text-align: center; }
.empty p { margin: 8px auto; max-width: 52ch; }
@media (max-width: 1080px) {
  .figures { grid-template-columns: 1fr 1fr; }
  .figures .figure:nth-child(odd) { border-left: 0; }
  .figures:not(.pairs) .figure:nth-child(n+3) { border-top: 1px solid var(--color-border); }
  .pairs { grid-auto-flow: column; grid-template-rows: auto auto; }
  .pairs .figure:nth-child(n+3) { border-left: 1px solid var(--color-border-control); }
  .pairs .subset { display: flex; flex-wrap: wrap; align-items: center; gap: 0 6px; }
  .pairs .subset strong { margin: 0; }
  .grid { padding-inline: 12px; }
}
@media (min-width: 769px) and (max-width: 1100px) {
  .tools { flex-wrap: wrap; }
  .search-tools { flex: 1 1 150px; }
}
@media (max-width: 950px) and (min-width: 769px), (max-width: 620px) {
  .grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .grid > :first-child { grid-column: 1 / -1; }
  .name { font-size: .95rem; }
  .taxon-label { display: flex; gap: 10px; align-items: center; justify-content: space-between; }
  .taxon-label .bar { width: 26%; flex: none; }
  .stages th:not(:first-child) :deep(.th-content)::before {
    position: absolute;
    bottom: 0;
    width: 100%;
    height: 2px;
    border-radius: 0;
  }
  .columns { gap: 0 4px; font-size: .75rem; align-items: end; }
  .columns :deep(.th-content:focus-visible) { outline-offset: -2px; }
  .columns th:not(:first-child) :deep(.th-content) {
    position: relative;
    align-items: end;
    padding-bottom: 15px;
    overflow-wrap: anywhere;
  }
  .columns th:not(:first-child) :deep(.sort-icon) { position: absolute; bottom: 0; }
}
@media (max-width: 768px) {
  .coverage { margin-top: var(--phone-content-top); }
  .seq-theme-toggle { min-height: 44px; min-width: 44px; }
  .seq-data-switch { width: 100%; }
  .switch button, .detail button, .detail a, .empty button { min-height: 44px; }
  .switch button { padding: 6px 9px; }
  .overview { margin: 4px 10px; }
  .scope, .figure, .hint { padding: 5px 9px; }
  .scope { gap: 6px; font-size: .81rem; }
  .conflicts { min-height: 44px; margin: 0; }
  .scope:has(.conflicts) { padding-block: 2px; }
  .pairs .figure { padding-block: 3px; min-height: 44px; }
  .pairs .subset .figure-label { width: 100%; }
  .figure span { font-size: .78rem; gap: 4px; }
  .hint { font-size: .75rem; line-height: 1.3; }
  .specimen :is(button, a) { padding-right: 0; font-size: .81rem; }
  .tools { gap: 5px; }
  .figure strong { font-size: 1.2rem; }
  .tools { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 6px 10px; }
  .tools select { min-height: 44px; max-width: 100%; width: 100%; padding: 6px; }
  .tools .switch { grid-area: 1 / 2; width: 100%; }
  .clear { display: grid; place-items: center; text-decoration: none; min-width: 44px; min-height: 44px; border: 1px solid var(--color-border-control); border-radius: 7px; }
  .clear span { display: none; }
  input { font-size: 1rem; min-height: 44px; }
  input::placeholder { font-size: .8rem; }
  .detail { padding: 6px 12px; }
  .taxon { gap: 1px 4px; padding: 4px 12px; }
}
</style>
