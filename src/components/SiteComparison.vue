<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { Download, ChevronLeft, ChevronRight, Eye, EyeOff, MapPin, Scan } from 'lucide-vue-next'
import { usePlanningStore, sitesToCsv } from '../stores/planning'
import { downloadCsv } from '../utils/tableExport'
import LocalityMapLink from './LocalityMapLink.vue'
import LocalitySettings from './LocalitySettings.vue'

const emit = defineEmits(['collapse'])
defineExpose({ openPanel })
const planning = usePlanningStore()
defineProps({ exportBlockReason: String })
const expanded = computed(() => planning.showComparison && !planning.comparisonMinimized)
const tab = ref(null)
const collapseButton = ref(null)
async function openPanel() {
  planning.showComparison = true
  planning.comparisonMinimized = false
  await nextTick()
  collapseButton.value?.focus()
}
async function collapsePanel() {
  planning.comparisonMinimized = true
  await nextTick()
  tab.value?.focus()
  emit('collapse')
}
const query = ref('')
const sortBy = ref('records')
const inViewOnly = ref(true)
const visibleCount = ref(50)

const matchingSites = computed(() => {
  const term = query.value.trim().toLocaleLowerCase()
  const candidateSites = inViewOnly.value ? planning.sitesInView : planning.sites
  const list = term
    ? candidateSites.filter(site => `${site.name} ${site.country}`.toLocaleLowerCase().includes(term))
    : candidateSites
  return [...list].sort((a, b) => {
    if (sortBy.value === 'name') return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
    if (sortBy.value === 'coverage') return b.coveragePercent - a.coveragePercent || b.coverageCount - a.coverageCount || b.recordCount - a.recordCount
    return b.recordCount - a.recordCount || a.id.localeCompare(b.id)
  })
})
const multipleTargets = computed(() => planning.targetTaxa.length > 1)
const showCountries = computed(() => new Set(matchingSites.value.map(site => site.country).filter(Boolean)).size > 1)
watch(multipleTargets, value => { if (!value && sortBy.value === 'coverage') sortBy.value = 'records' })
const visibleSites = computed(() => matchingSites.value.slice(0, visibleCount.value))
watch([query, sortBy, inViewOnly], () => { visibleCount.value = 50 })

function labelAction(site) {
  return planning.isLabelShown(site.id) ? `Hide ${site.name} name on map` : `Show ${site.name} name on map`
}

function focus(site) {
  planning.focusSite(site)
}
</script>

<template>
  <button v-show="!expanded" ref="tab" type="button" class="field-sites-tab" title="Field sites" aria-label="Open field sites" aria-controls="field-sites-panel" :aria-expanded="expanded" @click="openPanel">
    <ChevronLeft :size="14" aria-hidden="true" /><MapPin :size="19" aria-hidden="true" />
  </button>
  <Transition name="field-sites-slide">
  <aside v-show="expanded" id="field-sites-panel" class="site-comparison" aria-label="Field sites" :inert="!expanded" @keydown.esc="collapsePanel">
    <header class="comparison-header">
      <div>
        <h2>Field sites</h2>
        <p>{{ matchingSites.length.toLocaleString() }} {{ matchingSites.length === 1 ? 'site' : 'sites' }}{{ inViewOnly ? ' in view' : '' }}</p>
      </div>
      <div class="comparison-actions">
        <button ref="collapseButton" type="button" class="icon-button" aria-label="Collapse field sites" title="Collapse field sites" @click="collapsePanel"><ChevronRight :size="20" /></button>
      </div>
    </header>

    <LocalitySettings />

    <div class="comparison-controls">
      <label class="search-label">
        <span>Find a site</span>
        <input v-model="query" type="search" placeholder="Locality or country" />
      </label>
      <label class="sort-label">
        <span>Sort</span>
        <select v-model="sortBy">
          <option value="records">Most records</option>
          <option v-if="multipleTargets" value="coverage">Most selected taxa</option>
          <option value="name">Name</option>
        </select>
      </label>
    </div>

    <button type="button" class="view-filter" :class="{ active: inViewOnly }" :aria-pressed="inViewOnly" @click="inViewOnly = !inViewOnly">
      <Scan :size="14" aria-hidden="true" />
      In view
    </button>

    <div class="list-heading">
      <span v-if="planning.targetTaxa.length === 1" class="single-target">{{ planning.targetTaxa[0] }}</span>
      <span v-else>Locality</span>
      <span>Records</span>
    </div>

    <div class="site-list" role="list">
      <article v-for="site in visibleSites" :key="site.id" class="site-row" :class="{ selected: planning.selectedSiteId === site.id }" role="listitem">
        <button type="button" class="site-focus" :aria-label="`Show ${site.name} on map`" @click="focus(site)">
          <span class="site-heading"><span class="site-name">{{ site.name }}</span><strong class="record-count">{{ site.recordCount.toLocaleString() }}</strong></span>
          <span v-if="showCountries && site.country" class="site-country">{{ site.country }}</span>
          <span v-if="multipleTargets" class="target-breakdown">
            <span v-for="target in site.targetCounts" :key="target.label"><span>{{ target.label }}</span><strong>{{ target.count.toLocaleString() }}</strong></span>
          </span>
        </button>
        <div class="site-actions">
        <LocalityMapLink :site="site" />
        <button
          type="button"
          class="label-button"
          :class="{ active: planning.isLabelShown(site.id), pinned: planning.shortlistSet.has(site.id) }"
          :aria-label="labelAction(site)"
          :title="labelAction(site)"
          :aria-pressed="planning.isLabelShown(site.id)"
          @click="planning.toggleLabel(site)"
        ><component :is="planning.isLabelShown(site.id) ? Eye : EyeOff" :size="18" /></button>
        </div>
      </article>
      <p v-if="!matchingSites.length" class="empty-sites">{{ query ? 'No sites match this search.' : inViewOnly ? 'No sites in view. Zoom out or turn off In view.' : 'No sites in the current selection. Change the filters to see sites.' }}</p>
      <button v-if="visibleCount < matchingSites.length" type="button" class="show-more" @click="visibleCount += 50">Show 50 more sites</button>
    </div>

    <footer class="comparison-footer">
      <button type="button" :disabled="!matchingSites.length || !!exportBlockReason" :title="exportBlockReason" @click="downloadCsv('field-sites.csv', sitesToCsv(matchingSites))"><Download :size="15" aria-hidden="true" /> Export sites</button>
    </footer>
  </aside>
  </Transition>
</template>

<style scoped>
.site-comparison { position: absolute; top: 0; right: 0; z-index: 25; display: flex; flex-direction: column; box-sizing: border-box; width: 380px; height: 100%; color: var(--color-text-primary); background: var(--color-bg-primary); border-left: 1px solid var(--color-border); box-shadow: -4px 0 20px rgba(0,0,0,.3); overflow: hidden; font-size: .82rem; }
.field-sites-tab { position: absolute; right: 0; top: 210px; z-index: 24; display: flex; align-items: center; justify-content: center; gap: 2px; width: 48px; height: 48px; padding: 0 6px 0 2px; border: 1px solid var(--color-border-control); border-right: 0; border-radius: 10px 0 0 10px; color: var(--color-text-primary); background: var(--color-bg-primary); box-shadow: -3px 3px 10px rgba(0,0,0,.15); }
/* Phones open Field sites from Map layers and tools. */
@media (max-width: 768px) { .field-sites-tab { display: none; } }
.field-sites-tab:hover { color: var(--color-accent-text); background: var(--color-bg-secondary); }
.field-sites-slide-enter-active, .field-sites-slide-leave-active { transition: transform 200ms cubic-bezier(.22, 1, .36, 1); }
.field-sites-slide-enter-from, .field-sites-slide-leave-to { transform: translateX(100%); }
@media (prefers-reduced-motion: reduce) { .field-sites-slide-enter-active, .field-sites-slide-leave-active { transition: none; } }
.comparison-actions { display: flex; gap: 2px; flex: none; }
.comparison-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 15px 16px 11px; }
.comparison-header h2 { margin: 0 0 3px; font-size: 1rem; font-weight: 700; letter-spacing: -.015em; }
.comparison-header p { margin: 0; color: var(--color-text-secondary); font-size: .74rem; font-variant-numeric: tabular-nums; }
button { font: inherit; cursor: pointer; }
.icon-button { display: grid; place-items: center; min-width: 30px; min-height: 30px; padding: 0; color: var(--color-text-secondary); border: 0; border-radius: 6px; background: transparent; }
.icon-button:hover { color: var(--color-text-primary); background: var(--color-bg-tertiary); }
.comparison-controls { display: grid; grid-template-columns: minmax(0, 1fr) 145px; gap: 9px; padding: 0 16px 10px; }
.comparison-controls label { display: grid; gap: 4px; min-width: 0; color: var(--color-text-secondary); font-size: .72rem; }
.comparison-controls input, .comparison-controls select { width: 100%; min-width: 0; padding: 7px 8px; color: var(--color-text-primary); background: var(--color-bg-primary); border: 1px solid var(--color-border-control); border-radius: 6px; font: inherit; font-size: .77rem; }
.comparison-controls input::placeholder { color: var(--color-text-secondary); }
.view-filter { display: flex; align-items: center; gap: 7px; align-self: flex-start; margin: 0 16px 10px; padding: 6px 9px; color: var(--color-text-secondary); border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg-primary); font-size: .74rem; }
.view-filter:hover, .view-filter.active { color: var(--color-accent-text); border-color: var(--color-accent); }
.site-list { flex: 1; min-height: 0; overflow-y: auto; border-top: 1px solid var(--color-border); scrollbar-color: var(--color-border) transparent; }
.site-row { display: flex; align-items: flex-start; border-bottom: 1px solid var(--color-border); }
.site-row.selected { background: var(--color-bg-tertiary); }
.site-focus { flex: 1; min-width: 0; display: grid; gap: 4px; padding: 12px 0 12px 16px; text-align: left; color: inherit; border: 0; background: transparent; }
.site-focus:hover .site-name { color: var(--color-accent-text); }
.site-name { display: flex; align-items: center; gap: 6px; font-weight: 650; overflow-wrap: anywhere; }
.site-country { color: var(--color-text-secondary); font-size: .72rem; }
.target-breakdown { display: grid; gap: 3px; margin: 3px 0; font-size: .72rem; }
.target-breakdown > span { display: flex; justify-content: space-between; gap: 12px; color: var(--color-text-secondary); }
.target-breakdown > span > span { overflow-wrap: anywhere; }
.target-breakdown strong { color: var(--color-text-primary); font-variant-numeric: tabular-nums; }
.label-button { display: grid; place-items: center; flex: none; width: 32px; height: 32px; margin: 0; color: var(--color-text-secondary); border: 0; border-radius: 6px; background: transparent; }
.label-button:hover, .label-button.active { color: var(--color-text-primary); }
.label-button.pinned { color: var(--color-accent-text); }
.empty-sites { margin: 0; padding: 24px 16px; color: var(--color-text-secondary); line-height: 1.5; }
.show-more { width: 100%; padding: 12px; color: var(--color-accent-text); border: 0; background: transparent; font-weight: 650; }
.show-more:hover { background: var(--color-bg-tertiary); }
.comparison-footer { display: flex; gap: 8px; padding: 11px 16px; border-top: 1px solid var(--color-border); }
.comparison-footer button { display: flex; justify-content: center; align-items: center; gap: 5px; flex: 1; min-width: 0; padding: 8px 6px; color: var(--color-text-primary); border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg-tertiary); font-size: .75rem; }
.comparison-footer button:hover:not(:disabled) { border-color: var(--color-accent); }
.comparison-footer button:disabled { opacity: .45; cursor: default; }
a:focus-visible, button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.list-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 14px; padding: 2px 80px 9px 16px; color: var(--color-text-secondary); font-size: .72rem; }
.single-target { font-style: italic; }
.site-heading { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
.record-count { font-variant-numeric: tabular-nums; }
.site-actions { display: flex; align-items: flex-start; flex: none; gap: 0; padding: 6px 8px; }
@media (pointer: coarse) { .icon-button { min-width: 44px; min-height: 44px; } }
@media (max-width: 768px) {
  .site-comparison { top: var(--phone-content-top); bottom: 0; width: 100%; height: auto; border-top: 1px solid var(--color-border); }
}
</style>
