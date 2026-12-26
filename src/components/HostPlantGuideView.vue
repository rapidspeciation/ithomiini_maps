<script setup>
import { computed, inject, nextTick, onActivated, onDeactivated, provide, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { CloudDownload, CloudCheck, Leaf, LoaderCircle, Search, SlidersHorizontal } from 'lucide-vue-next'
import { useDataStore } from '../stores/data'
import { useHostPlantStore } from '../stores/hostPlants'
import { useOfflinePacksStore } from '../stores/offlinePacksStore'
import { useHostPlantThumbs } from '../composables/useHostPlantThumbs'
import { DEFAULT_TIERS, EVIDENCE_TIERS } from '../utils/hostPlantTiers'
import { buildGuideModel, butterflyPasses, butterflyRows, hostGroups, mapSlug } from '../utils/hostPlantGuide/guideModel'
import { createGuideSearch } from '../utils/hostPlantGuide/guideSearch'
import { GUIDE_TEXT } from '../utils/hostPlantGuide/guideText'
import { getStorage, setStorage } from '../utils/storageHelpers'
import { log } from '../utils/logger'
import ButterflyHosts from './hostplants/ButterflyHosts.vue'
import GuideFilters from './hostplants/GuideFilters.vue'
import PlantButterflies from './hostplants/PlantButterflies.vue'
import TaxonPicker from './hostplants/TaxonPicker.vue'
import HostPlantPhotoLightbox from './HostPlantPhotoLightbox.vue'

/** Host plants both ways: the plants of a butterfly, and the butterflies on a plant. */
const props = defineProps({
  // { butterfly }: a new object for every request, so asking for the same butterfly again shows it again.
  request: { type: Object, default: null },
})
const QUICK_GENERA = ['Solanum', 'Passiflora', 'Cestrum', 'Lycianthes', 'Witheringia', 'Brunfelsia', 'Physalis', 'Prestonia']
const FIRST_BUTTERFLY = 'Mechanitis polymnia'
const PACK = 'host-plants-guide'

const atlas = useDataStore()
const hostPlants = useHostPlantStore()
const packs = useOfflinePacksStore()
const thumbs = useHostPlantThumbs()
const setView = inject('setView', () => {})
const openOfflinePacks = inject('openOfflinePacks', () => {})

const locale = ref(getStorage('host-plant-guide-locale', 'en') === 'es' ? 'es' : 'en')
const text = computed(() => GUIDE_TEXT[locale.value])
const setLocale = value => { locale.value = value; setStorage('host-plant-guide-locale', value) }

// --- data ---
const model = shallowRef(null)
const search = shallowRef(null)
const failed = ref(false)
async function load() {
  failed.value = false
  try {
    const built = buildGuideModel(await packs.readHostPlantCore())
    search.value = createGuideSearch(built)
    model.value = built
    const chosen = atlas.filters.species?.length === 1 && search.value.findButterfly(atlas.filters.species[0])
    butterfly.value = chosen || search.value.findButterfly(FIRST_BUTTERFLY) || built.butterflies[0]
    target.value = genera.value[0] || built.targets[0]
    if (props.request) showRequest(props.request)
  } catch (error) {
    log.data.warn('Host plants:', error)
    failed.value = true
  }
}

// --- what is shown ---
const mode = ref('butterfly')
const butterfly = shallowRef(null)
const target = shallowRef(null)
const ownOnly = ref(false)
const query = ref('')
const noFilters = () => ({ tiers: [...DEFAULT_TIERS], tribe: '', country: '', rank: '', scope: '' })
const filters = reactive(noFilters())
const setFilters = change => Object.assign(filters, change)
const resetFilters = () => setFilters(noFilters())
const filtersOpen = ref(false)
const changed = computed(() => ['tribe', 'country', 'scope', ...(mode.value === 'butterfly' ? ['rank'] : [])].filter(key => filters[key]).length +
  EVIDENCE_TIERS.filter(tier => tier.defaultOn !== filters.tiers.includes(tier.key)).length)

const genera = computed(() => QUICK_GENERA.map(name => targetByKey.value.get(`genus:${name}`)).filter(Boolean))
const targetByKey = computed(() => new Map((model.value?.targets || []).map(item => [item.key, item])))

const scroller = useTemplateRef('scroller')
let place = 0
function toTop(focus) {
  place = 0
  nextTick(() => {
    if (!scroller.value) return
    scroller.value.scrollTop = 0
    if (focus) scroller.value.querySelector('[data-result-title]')?.focus({ preventScroll: true })
  })
}
function setMode(value) {
  if (mode.value === value) return
  mode.value = value
  query.value = ''
  toTop()
}
function goButterfly(item) {
  mode.value = 'butterfly'
  butterfly.value = item
  query.value = ''
  toTop(true)
}
/** Also for the plant already shown: choosing it again starts it afresh, with all its records. */
function goPlant(key) {
  const found = targetByKey.value.get(key)
  if (!found) return
  mode.value = 'plant'
  target.value = found
  ownOnly.value = false
  query.value = ''
  toTop(true)
}
function showRequest({ butterfly: name }) {
  const found = search.value.findButterfly(name)
  resetFilters()
  filtersOpen.value = false
  closePhotos()
  if (found) return goButterfly(found)
  mode.value = 'butterfly'
  query.value = name || ''
}
function searchOther(value) {
  const words = query.value
  setMode(value)
  query.value = words
}
watch(() => props.request, request => { if (request && model.value) showRequest(request) })

// --- names on the left ---
const onlyVisible = hits => hits.filter(({ item }) => butterflyPasses(item, filters))
const rowsOn = item => butterflyRows(item, filters).length
const plantCounts = computed(() => (mode.value === 'plant' ? new Map((model.value?.targets || []).map(item => [item.key, rowsOn(item)])) : new Map()))
// The same number as on the page the name opens.
const hostCounts = computed(() => (mode.value === 'butterfly' ? new Map((model.value?.butterflies || [])
  .map(item => [item.id, hostGroups(item, filters).filter(group => filters.rank || !group.covered).length])) : new Map()))
const butterflyHits = value => onlyVisible(search.value.butterflies(value))
// The whole list leaves out plants without results. A search still finds them.
const plantHits = value => search.value.plants(value).filter(({ item }) => (value ? !(filters.tribe || filters.country) : plantCounts.value.get(item.key)) ||
  value && item.hosts.some(host => host.records.some(record => butterflyPasses(record.butterfly, filters))))
const hits = computed(() => (mode.value === 'butterfly' ? butterflyHits(query.value) : plantHits(query.value)))
// "datura" is almost the old butterfly name "satura", but it is exactly a plant.
const foundInOther = computed(() => {
  if (!query.value || (hits.value.length && !hits.value[0].fuzzy)) return false
  const others = (mode.value === 'butterfly' ? plantHits : butterflyHits)(query.value)
  return others.length > 0 && (!others[0].fuzzy || !hits.value.length)
})
const status = computed(() => {
  const isButterfly = mode.value === 'butterfly'
  if (!hits.value.length) return isButterfly ? text.value.noButterflies : text.value.noPlants
  if (hits.value[0].fuzzy) return text.value.didYouMean
  return isButterfly ? text.value.butterflies(hits.value.length) : text.value.plants(hits.value.length)
})
const picker = computed(() => (mode.value === 'butterfly'
  ? { label: text.value.findButterfly, placeholder: text.value.findButterflyHint, itemKey: item => item.id, selectedKey: butterfly.value?.id, groupOf: null }
  : { label: text.value.findPlant, placeholder: text.value.findPlantHint, itemKey: item => item.key, selectedKey: target.value?.key, groupOf: query.value ? null : item => text.value.groups[item.rank] }))
const choose = item => (mode.value === 'butterfly' ? goButterfly(item) : goPlant(item.key))

/** How many results each kind of evidence holds, whether it is switched on or not. */
const tierCounts = computed(() => Object.fromEntries(EVIDENCE_TIERS.map(({ key }) => {
  const only = { ...filters, tiers: [key] }
  return [key, mode.value === 'butterfly' ? hostGroups(butterfly.value, only).filter(group => filters.rank || !group.covered).length : butterflyRows(target.value, only, ownOnly.value).length]
})))

// --- photos ---
const photos = shallowRef(null)
const lightboxOpen = ref(false)
async function openPhotos(photo, name) {
  const credit = photo.thumb ? await thumbs.creditWhenRead(photo.slug) : null
  photos.value = {
    slug: photo.slug, plantName: name, initialPhotoUrl: credit?.image_url || null,
    fallbackThumb: credit && { ...credit, url: thumbs.src(photo.slug) },
  }
  lightboxOpen.value = true
}
function closePhotos() { lightboxOpen.value = false }

// --- the map ---
const mapSlugOf = host => mapSlug(host, slug => hostPlants.taxaBySlug.get(slug)?.occurrence_count)
function showPlantOnMap(slug) {
  hostPlants.setSelectedTaxa([slug])
  setView('map')
}
// The species filter is changed only when that cannot break a combined selection, as in the sequencing view.
const canFilterMap = () => !atlas.filters.subspecies?.length && (atlas.filters.taxonomyCombinators?.species ?? 'AND') === 'AND'
function showButterflyOnMap(item) {
  atlas.filters.species = [item.name]
  setView('map')
}

const sourceLabels = records => [...new Set(records.flatMap(({ entry }) => [entry.s, ...(entry.also || [])]))]
  .map(at => model.value.core.sources[model.value.core.source_ids[at]].label)
const butterflyCount = host => {
  const found = targetByKey.value.get(host.key)
  return found ? rowsOn(found) : 0
}
provide('hostPlantGuide', {
  text, locale, thumbs, core: () => model.value.core, openPhotos, goButterfly, goPlant, setFilters, resetFilters,
  mapSlug: mapSlugOf, showPlantOnMap, canFilterMap, showButterflyOnMap, sourceLabels, butterflyCount,
})

// --- offline ---
const offline = computed(() => {
  if (packs.jobs[PACK]) return { icon: LoaderCircle, label: text.value.offlineSaving, state: 'saving' }
  if (packs.hostPlantThumbsUrl) return { icon: CloudCheck, label: text.value.offlineSaved, state: 'saved' }
  return { icon: CloudDownload, label: text.value.offlineSave(model.value?.core.plants.filter(plant => plant.thumb).length || 0), state: 'online' }
})

// The view is kept while the map is shown, but the browser forgets how far it was scrolled.
onActivated(() => { if (scroller.value) scroller.value.scrollTop = place })
onDeactivated(closePhotos)

load()
</script>

<template>
  <section class="plant-guide" :lang="locale" :aria-label="text.title">
    <header class="top">
      <h1><Leaf :size="19" aria-hidden="true" />{{ text.title }}</h1>
      <div class="segments modes" role="group" :aria-label="text.modes">
        <button type="button" data-mode-button="butterfly" :aria-pressed="mode === 'butterfly'" :aria-label="text.byButterflyLong" @click="setMode('butterfly')"><span class="long">{{ text.byButterflyLong }}</span><span class="short">{{ text.byButterfly }}</span></button>
        <button type="button" data-mode-button="plant" :aria-pressed="mode === 'plant'" :aria-label="text.byPlantLong" @click="setMode('plant')"><span class="long">{{ text.byPlantLong }}</span><span class="short">{{ text.byPlant }}</span></button>
      </div>
      <button v-if="model && packs.supported" type="button" class="offline" :data-offline="offline.state" :aria-label="offline.label" :title="offline.label" @click="openOfflinePacks()">
        <component :is="offline.icon" :size="17" aria-hidden="true" /><span>{{ offline.label }}</span>
      </button>
      <div class="segments" role="group" :aria-label="text.language">
        <button v-for="(name, code) in { en: 'English', es: 'Español' }" :key="code" type="button" :data-locale="code" :lang="code" :aria-label="name" :title="name" :aria-pressed="locale === code" @click="setLocale(code)">{{ code.toUpperCase() }}</button>
      </div>
    </header>

    <div v-if="!model" class="state" role="status">
      <template v-if="failed"><p>{{ text.failed }}</p><button type="button" class="retry" @click="load">{{ text.retry }}</button></template>
      <template v-else><LoaderCircle :size="26" class="spin" aria-hidden="true" /><p>{{ text.loading }}</p></template>
    </div>

    <template v-else>
      <GuideFilters id="host-plant-filters" class="filter-bar" :class="{ 'phone-open': filtersOpen }" :text="text" :locale="locale" :filters="filters" :tier-counts="tierCounts"
        :tribes="model.tribes" :countries="model.countries" :show-rank="mode === 'butterfly'" :changed="changed" @change="setFilters" @reset="resetFilters" />
      <div class="body">
        <TaxonPicker :key="mode" v-model:query="query" v-bind="picker" :text="text" :status="status" :hits="hits" @select="choose">
          <template #default="{ hit }">
            <span class="option"><component :is="hit.item.rank === 'family' ? 'span' : 'i'">{{ hit.item.name }}</component><small v-if="hit.via">{{ text.oldName(hit.via) }}</small></span>
            <span class="option-count">{{ mode === 'butterfly' ? text.hosts(hostCounts.get(hit.item.id) || 0) : text.butterflies(plantCounts.get(hit.item.key) || 0) }}</span>
          </template>
          <template #aside>
            <button type="button" class="filters-toggle" :aria-label="text.filters" :aria-expanded="filtersOpen" aria-controls="host-plant-filters" @click="filtersOpen = !filtersOpen"><SlidersHorizontal :size="18" aria-hidden="true" /><b v-if="changed">{{ changed }}</b></button>
          </template>
          <template #other>
            <button v-if="foundInOther" type="button" class="other-mode" @click="searchOther(mode === 'butterfly' ? 'plant' : 'butterfly')"><Search :size="16" aria-hidden="true" />{{ mode === 'butterfly' ? text.inPlants(query) : text.inButterflies(query) }}</button>
          </template>
        </TaxonPicker>
        <div ref="scroller" class="scroll" @scroll.passive="place = $event.target.scrollTop">
          <ButterflyHosts v-if="mode === 'butterfly'" :butterfly="butterfly" :filters="filters" />
          <PlantButterflies v-else v-model:own-only="ownOnly" :target="target" :filters="filters" :genera="genera" />
        </div>
      </div>
    </template>

    <HostPlantPhotoLightbox v-if="photos" v-bind="photos" :open="lightboxOpen" :locale="locale" @close="closePhotos" />
  </section>
</template>

<style scoped>
.plant-guide { display: flex; flex-direction: column; min-height: 0; color: var(--color-text-primary); background: var(--color-bg-secondary); font-size: 14px; line-height: 1.45; overflow: hidden; }
.top { display: flex; align-items: center; gap: 10px; padding: 8px 14px; border-bottom: 1px solid var(--color-border); background: var(--color-bg-primary); }
h1 { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 16px; font-weight: 700; white-space: nowrap; }
h1 svg { color: var(--color-accent-text); }
button { cursor: pointer; }
button:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
.segments { display: inline-flex; border: 1px solid var(--color-border-control); border-radius: 9px; overflow: hidden; }
.segments button { min-height: 34px; padding: 4px 12px; border: 0; color: var(--color-text-primary); background: var(--color-bg-secondary); font-size: 13px; font-weight: 600; white-space: nowrap; }
.segments button + button { border-left: 1px solid var(--color-border-control); }
.segments button:hover { background: var(--color-bg-tertiary); }
.segments button[aria-pressed="true"] { color: var(--color-on-accent); background: var(--color-accent); }
.segments button:focus-visible { outline-offset: -3px; }
.short { display: none; }
.offline { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; margin-left: auto; padding: 4px 12px; border: 1px solid var(--color-border-control); border-radius: 999px; color: var(--color-text-secondary); background: none; font-size: 12.5px; font-weight: 600; white-space: nowrap; }
.offline:hover { border-color: var(--color-accent-text); color: var(--color-accent-text); }
.offline[data-offline="saved"] { color: var(--color-success-text); }
.offline[data-offline="saving"] svg, .spin { animation: guide-spin 1s linear infinite; }
.modes + .segments { margin-left: auto; }
.state { display: grid; flex: 1; place-content: center; justify-items: center; gap: 12px; padding: 24px; color: var(--color-text-secondary); text-align: center; }
.state p { margin: 0; }
.retry { min-height: 44px; padding: 0 18px; border: 0; border-radius: 9px; color: var(--color-on-accent); background: var(--color-accent); font-weight: 650; }
.body { display: grid; flex: 1; grid-template: minmax(0, 1fr) / minmax(210px, 270px) minmax(0, 1fr); min-height: 0; }
.scroll { min-width: 0; padding: 13px 16px 28px; overflow-y: auto; overscroll-behavior: contain; }
.option { min-width: 0; overflow-wrap: anywhere; }
.option small { display: block; color: var(--color-text-secondary); font-size: 12px; }
.option-count { flex: none; color: var(--color-text-secondary); font-size: 12px; }
[aria-current] :is(.option small, .option-count) { color: var(--color-text-primary); }
.filters-toggle { display: none; }
.other-mode { display: flex; align-items: center; gap: 8px; min-height: 44px; margin: 6px 12px 12px; padding: 6px 12px; border: 1px solid var(--color-border-control); border-radius: 9px; color: var(--color-accent-text); background: var(--color-bg-secondary); font-size: 13px; font-weight: 600; text-align: left; overflow-wrap: anywhere; }
@keyframes guide-spin { to { transform: rotate(1turn); } }
@media (max-width: 1240px) { .long { display: none; } .short { display: inline; } }
@media (max-width: 768px) {
  .plant-guide { padding-top: var(--phone-content-top); }
  .top { order: 0; gap: 6px; padding: 5px 10px; }
  h1, .offline span { display: none; }
  .modes { flex: 1; }
  .modes button { flex: 1; }
  .segments button { min-width: 44px; min-height: 44px; padding: 4px 8px; }
  .offline { width: 44px; min-height: 44px; margin: 0; padding: 0; border-radius: 9px; }
  .filter-bar { order: 2; }
  .filter-bar:not(.phone-open) { display: none; }
  .body { display: contents; }
  .picker { order: 1; }
  .scroll { flex: 1; order: 3; min-height: 0; padding: 8px 10px 24px; }
  .filters-toggle { position: relative; display: grid; flex: none; place-items: center; width: 44px; height: 44px; border: 1px solid var(--color-border-control); border-radius: 9px; color: var(--color-text-primary); background: var(--color-bg-secondary); }
  .filters-toggle[aria-expanded="true"] { border-color: var(--color-accent-text); color: var(--color-accent-text); }
  .filters-toggle b { position: absolute; top: -5px; right: -5px; min-width: 19px; height: 19px; border-radius: 10px; color: var(--color-on-accent); background: var(--color-accent); font-size: 12px; line-height: 19px; }
}
@media (prefers-reduced-motion: reduce) { .spin, .offline svg { animation: none !important; } }
</style>
