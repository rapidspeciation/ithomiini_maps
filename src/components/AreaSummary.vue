<script setup>
import { online } from '../utils/connectivity'
import { computed, onMounted, ref, watch } from 'vue'
import { Check, Crosshair, Download, Image as ImageIcon, Leaf, RotateCw, X } from 'lucide-vue-next'
import { useAreaSummaryStore } from '../stores/areaSummary'
import { useDatasetStore } from '../stores/datasetStore'
import { coverageSuffix, coverageText } from '../stores/recordFiles'
import { useFilterStore } from '../stores/filterStore'
import { useHostPlantStore } from '../stores/hostPlants'
import { ANY_BUTTERFLY, AREA_CSV_COLUMNS, AREA_RADII, BUTTERFLIES_HERE, activeFilterLabels, areaTable, butterfliesByEvidence, filterDescription, nameShortener, parseCoordinates } from '../utils/areaSummary'
import { displayStatusLabel, getStatusColor } from '../utils/constants'
import { gbifOccurrenceUrl } from '../utils/hostPlantGallery'
import { getTableThumbnailUrl } from '../utils/imageProxy'
import { elementPng } from '../utils/mapImageExport'
import { downloadBlob, downloadCsv, rowsToCsv } from '../utils/tableExport'
import { SANGER } from '../utils/sequencing'

const TOP = 5
const area = useAreaSummaryStore()
const filterStore = useFilterStore()
const hostPlants = useHostPlantStore()
const dataset = useDatasetStore()
const coverageNote = computed(() => coverageText(dataset.regionalCoverage))

const num = value => value.toLocaleString()
const plural = (count, one, many) => `${num(count)} ${count === 1 ? one : many}`
const coordinates = computed(() => `${area.centre.lat.toFixed(4)}, ${area.centre.lng.toFixed(4)}`)
const title = computed(() => area.place || 'Selected place')

// Typed coordinates move the circle; a text that is not a place keeps the last one.
const typed = ref('')
const typedWrong = ref(false)
watch(() => area.centre, () => { typed.value = coordinates.value; typedWrong.value = false }, { immediate: true })
function moveToTyped() {
  if (typed.value === coordinates.value) { typedWrong.value = false; return }
  const point = parseCoordinates(typed.value)
  typedWrong.value = !point
  if (point) area.open(point)
}

const filterLabels = computed(() => activeFilterLabels(filterStore.filters, filterStore.boundingBox))
const specimensOff = computed(() => filterStore.filters.source.length > 0 && !filterStore.filters.source.includes(SANGER))

const allSpecies = ref(false)
const allPlants = ref(false)
watch(() => area.centre, () => { allSpecies.value = false; allPlants.value = false })
const speciesRows = computed(() => allSpecies.value ? area.specimens.species : area.specimens.species.slice(0, TOP))
const mostSpecimens = computed(() => area.specimens.species[0]?.count || 1)
const plantRows = computed(() => allPlants.value ? area.plants.plants : area.plants.plants.slice(0, TOP))

const evidenceLabel = key => hostPlants.evidenceLevels.find(level => level.key === key)?.label
// A lone butterfly has room for its whole name; genera that share an initial in this list are never cut to it.
const shortName = computed(() => nameShortener(area.plants.plants.flatMap(({ butterflies }) => butterflies.map(({ name }) => name))))
const hostOf = plant => butterfliesByEvidence(plant).map(({ evidence, names }) => ({
  evidence, names, counted: names.length > 2,
  text: names.length > 2 ? `${num(names.length)} butterflies` : names.map(plant.butterflies.length === 1 ? String : shortName.value).join(', '),
}))
const download = computed(() => hostPlants.manifest?.metadata?.gbif_download_doi)
const failedPhotos = ref(new Set())

const fileName = computed(() => `area_summary_${coordinates.value.replace(', ', '_')}_${area.radius}km${coverageSuffix(dataset.regionalCoverage)}`)
function exportCsv() {
  const filters = [filterDescription(filterStore.filters, filterStore.boundingBox), coverageNote.value].filter(Boolean).join('; ')
  const settings = {
    map_filters: filters,
    plants_shown_for: hostsOfText.value,
    evidence_levels: evidenceNames.value,
    location_uncertainty: area.hideUncertain
      ? `records less certain than ${area.radius} km left out (${num(area.plants.hidden)})` : 'all records kept',
    gbif_download_doi: download.value,
  }
  const rows = areaTable({ centre: area.centre, radius: area.radius, place: area.place, settings }, area.specimens, area.plants, evidenceLabel)
  downloadCsv(`${fileName.value}.csv`, rowsToCsv(AREA_CSV_COLUMNS, rows))
}
const sheet = ref(null)
const savingImage = ref(false)
const imageFailed = ref(false)
async function exportImage() {
  savingImage.value = true
  imageFailed.value = false
  try {
    downloadBlob(`${fileName.value}.png`, await elementPng(sheet.value, 300))
  } catch {
    imageFailed.value = true
  } finally {
    savingImage.value = false
  }
}

// The saved image names the butterflies when they are one or two.
const hostsOfNames = computed(() => area.butterflyChoice === ANY_BUTTERFLY ? null
  : area.butterflyChoice !== BUTTERFLIES_HERE ? area.butterflyChoice
    : area.butterfliesHere.length <= 2 ? area.butterfliesHere.join(', ') : null)
const hostsOfText = computed(() => hostsOfNames.value || (area.butterflyChoice === ANY_BUTTERFLY ? 'any Atlas butterfly' : `all butterflies here (${num(area.butterfliesHere.length)})`))
const evidenceNames = computed(() => hostPlants.evidenceLevels.filter(({ key }) => area.evidence.includes(key)).map(({ label }) => label).join(', '))
const photoOf = ({ slugs }) => slugs.map(slug => area.photos.get(slug)).find(Boolean)
// Keyboard users arrive in the panel; the ring appears with the first Tab.
const panel = ref(null)
onMounted(() => panel.value?.focus({ preventScroll: true }))
</script>

<template>
  <aside ref="panel" class="area-summary" tabindex="-1" aria-label="Area summary" @keydown.esc="area.close()">
    <div class="area-scroll">
      <div ref="sheet" class="area-sheet">
        <header class="area-header">
          <div class="area-title">
            <h2>{{ title }}</h2>
            <button type="button" class="icon-btn" aria-label="Close area summary" title="Close" data-screen-only @click="area.close()"><X :size="18" aria-hidden="true" /></button>
          </div>
          <div class="area-place">
            <span class="print-only">{{ coordinates }} · within {{ area.radius }} km</span>
            <input
              v-model="typed" data-screen-only type="text" inputmode="text" autocomplete="off" spellcheck="false" aria-label="Latitude, longitude"
              :aria-invalid="typedWrong" :aria-describedby="typedWrong ? 'area-typed-wrong' : undefined"
              @change="moveToTyped" @keydown.enter="moveToTyped"
            />
            <button type="button" class="icon-btn outlined" data-screen-only aria-label="Choose the centre on the map" title="Choose the centre on the map" :aria-pressed="area.picking" @click="area.picking = !area.picking"><Crosshair :size="17" aria-hidden="true" /></button>
            <div class="radius" role="group" aria-label="Radius" data-screen-only>
              <button v-for="km in AREA_RADII" :key="km" type="button" :aria-pressed="area.radius === km" @click="area.radius = km">{{ km }}<span v-if="km === AREA_RADII.at(-1)"> km</span></button>
            </div>
          </div>
          <p v-if="typedWrong" id="area-typed-wrong" class="area-wrong" role="alert">Type latitude, longitude: 0.0101, -76.2593</p>
          <p v-if="filterLabels.length" class="area-filters">
            <span>Only <em>{{ filterLabels.join(', ') }}</em></span>
            <button type="button" class="text-btn" data-screen-only @click="filterStore.resetAllFilters()">Clear filters</button>
          </p>
          <p v-if="coverageNote" class="area-coverage" role="status">{{ coverageNote }}</p>
        </header>

        <section class="area-box specimens" aria-labelledby="area-specimens">
          <h3 id="area-specimens">Specimens &amp; tissue</h3>
          <p v-if="!area.specimens.individuals" class="empty">{{ specimensOff ? 'The Meier Group source is off.' : `No Meier Group specimens within ${area.radius} km` }}</p>
          <template v-else>
            <p class="totals"><strong>{{ num(area.specimens.individuals) }}</strong> {{ area.specimens.individuals === 1 ? 'individual' : 'individuals' }}
              <span>{{ plural(area.specimens.species.length, 'species', 'species') }}</span><span>{{ plural(area.specimens.sites, 'site', 'sites') }}</span></p>
            <div class="status-bar" aria-hidden="true">
              <span v-for="{ status, count } in area.specimens.statuses.filter(({ count }) => count)" :key="status" :style="{ flexGrow: count, background: getStatusColor(status) }" />
            </div>
            <ul class="status-key">
              <li v-for="{ status, count } in area.specimens.statuses" :key="status">
                <span class="dot" :style="{ background: getStatusColor(status) }" aria-hidden="true" />{{ displayStatusLabel(status) }} <strong>{{ num(count) }}</strong>
              </li>
            </ul>
            <ul class="rows">
              <li v-for="{ name, count } in speciesRows" :key="name" class="species-line">
                <em>{{ name }}</em>
                <span class="bar" aria-hidden="true"><span :style="{ width: `${100 * count / mostSpecimens}%` }" /></span>
                <span class="count">{{ num(count) }}</span>
              </li>
              <li v-if="allSpecies && area.specimens.unnamed" class="species-line"><span>Not named to species</span><span /><span class="count">{{ num(area.specimens.unnamed) }}</span></li>
            </ul>
            <p v-if="area.specimens.species.length > speciesRows.length" class="print-only note">and {{ num(area.specimens.species.length - speciesRows.length) }} more species</p>
            <button v-if="area.specimens.species.length > TOP" type="button" class="text-btn" data-screen-only :aria-expanded="allSpecies" @click="allSpecies = !allSpecies">{{ allSpecies ? 'Show fewer' : `Show all ${num(area.specimens.species.length)} species` }}</button>
          </template>
          <p v-if="area.otherRecords" class="note">{{ plural(area.otherRecords, 'record', 'records') }} from other sources nearby</p>
        </section>

        <section class="area-box plants" aria-labelledby="area-plants">
          <h3 id="area-plants">Recorded host plants</h3>
          <div class="plant-filters">
            <label class="hosts-of">
              <span>Hosts of</span>
              <component :is="hostsOfNames ? 'em' : 'span'" class="print-only choice">{{ hostsOfText }}</component>
              <select :value="area.butterflyChoice" data-screen-only @change="area.butterfly = $event.target.value">
                <option :value="BUTTERFLIES_HERE">all butterflies here ({{ num(area.butterfliesHere.length) }})</option>
                <option :value="ANY_BUTTERFLY">any Atlas butterfly</option>
                <option v-for="name in area.butterfliesHere" :key="name" :value="name">{{ name }}</option>
              </select>
            </label>
            <div class="evidence-levels" role="group" aria-label="Evidence" data-screen-only>
              <button v-for="level in hostPlants.evidenceLevels" :key="level.key" type="button" :title="level.description" :class="`evidence-${level.key}`" :aria-pressed="area.evidence.includes(level.key)" @click="area.toggleEvidence(level.key)"><Check v-if="area.evidence.includes(level.key)" :size="13" aria-hidden="true" />{{ level.label }}</button>
            </div>
          </div>

          <p class="print-only note">Evidence: {{ evidenceNames }}<template v-if="area.hideUncertain"> · without records less certain than {{ area.radius }} km</template></p>

          <p v-if="area.plantsState === 'error'" class="empty" role="alert">
            The plant records did not load.
            <button type="button" class="text-btn" data-screen-only @click="area.loadPlants()"><RotateCw :size="14" aria-hidden="true" /> Try again</button>
          </p>
          <p v-else-if="area.plantsState === 'offline'" class="empty" role="status">Host plants of this area are not on this device. Offline packs cover Ecuador and the Tropical Andes only.</p>
          <p v-else-if="area.plantsState !== 'ready'" class="empty" role="status">Loading plant records…</p>
          <template v-else>
            <p v-if="!area.plants.records" class="empty">No mapped host-plant records within {{ area.radius }} km</p>
            <template v-else>
              <p class="totals"><strong>{{ num(area.plants.plants.length) }}</strong> plant species <span>{{ plural(area.plants.records, 'GBIF record', 'GBIF records') }}</span></p>
              <ul class="rows">
                <li v-for="plant in plantRows" :key="plant.name" class="plant-line">
                  <a v-if="online && photoOf(plant) && !failedPhotos.has(plant.name)" class="thumb" :href="gbifOccurrenceUrl(photoOf(plant).gbifID)" target="_blank" rel="noopener noreferrer" :title="`Photo of ${plant.name}: see its GBIF record`">
                    <img :src="getTableThumbnailUrl(photoOf(plant).image_url)" :alt="`${plant.name}, photograph`" @error="failedPhotos.add(plant.name)" />
                  </a>
                  <span v-else class="thumb" aria-hidden="true"><Leaf :size="18" /></span>
                  <span class="plant-name">
                    <em :title="plant.reportedAs.length ? `Reported as ${plant.reportedAs.join(', ')}` : undefined">{{ plant.name }}</em>
                    <span v-for="{ evidence, names, counted, text } in hostOf(plant)" :key="evidence" class="plant-facts"><span class="badge" :class="`evidence-${evidence}`">{{ evidenceLabel(evidence) }}</span>
                      <component :is="counted ? 'span' : 'em'" class="host-of" :title="`${evidenceLabel(evidence)}: host of ${names.join(', ')}`">{{ text }}</component></span>
                  </span>
                  <span class="plant-numbers"><strong :title="`Nearest record: ${plant.nearestKm.toFixed(1)} km from the centre`">{{ plant.nearestKm.toFixed(1) }} km</strong><span>{{ plural(plant.records.length, 'record', 'records') }}</span></span>
                </li>
              </ul>
              <p v-if="area.plants.plants.length > plantRows.length" class="print-only note">and {{ num(area.plants.plants.length - plantRows.length) }} more</p>
              <button v-if="area.plants.plants.length > TOP" type="button" class="text-btn" data-screen-only :aria-expanded="allPlants" @click="allPlants = !allPlants">{{ allPlants ? 'Show fewer' : `Show all ${num(area.plants.plants.length)} plants` }}</button>
            </template>
            <label v-if="area.plants.records || area.plants.hidden" class="uncertain" data-screen-only>
              <input v-model="area.hideUncertain" type="checkbox" /> Hide records less certain than {{ area.radius }} km<template v-if="area.plants.hidden"> ({{ num(area.plants.hidden) }} hidden)</template>
            </label>
            <p v-if="area.plants.withoutUncertainty" class="note">{{ num(area.plants.withoutUncertainty) }} of {{ plural(area.plants.records, 'record gives', 'records give') }} no location uncertainty</p>
          </template>
          <p class="note caveat">Plant records near a site do not confirm local butterfly use.
            <a v-if="download" :href="`https://doi.org/${download}`" target="_blank" rel="noopener noreferrer">GBIF download<span class="print-only"> doi.org/{{ download }}</span></a></p>
        </section>
      </div>
    </div>

    <footer class="area-actions">
      <button type="button" class="primary" :disabled="area.plantsState !== 'ready'" @click="exportCsv"><Download :size="16" aria-hidden="true" /> CSV</button>
      <button type="button" :disabled="savingImage || area.plantsState !== 'ready'" @click="exportImage"><ImageIcon :size="16" aria-hidden="true" /> {{ savingImage ? 'Saving…' : 'PNG, 300 dpi' }}</button>
      <p v-if="imageFailed" role="alert">The image could not be saved. Try again.</p>
    </footer>
  </aside>
</template>

<style scoped>
.area-summary { position: absolute; top: 0; right: 0; z-index: 20; display: flex; flex-direction: column; box-sizing: border-box; width: var(--dock-width, 400px); height: 100%; color: var(--color-text-primary); background: var(--color-bg-primary); border-left: 1px solid var(--color-border-control); box-shadow: -4px 0 20px var(--color-shadow-color); font-size: 13px; line-height: 1.35; }
.area-scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-color: var(--color-border-light) transparent; }
.area-sheet { display: grid; gap: 10px; padding: 12px; background: var(--color-bg-primary); }
h2, h3, p, ul { margin: 0; padding: 0; }
ul { list-style: none; }
button, input, select { font: inherit; }
button { cursor: pointer; }
.area-summary:focus-visible { outline: none !important; }
button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
/* The saved image shows what the screen's controls say. */
.print-only { display: none; }
.area-sheet[data-capturing] .print-only { display: inline; }
.area-sheet[data-capturing] p.print-only { display: block; }
.area-sheet[data-capturing] [data-screen-only] { display: none; }

.area-header { display: grid; gap: 8px; }
.area-title { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
h2 { font-size: 18px; font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; }
.icon-btn { display: grid; flex: none; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--color-text-secondary); transition: background-color 0.15s, color 0.15s; }
.area-title .icon-btn { margin: -4px -4px -4px 0; }
.icon-btn.outlined { border-color: var(--color-border-control); }
.icon-btn:hover { background: var(--color-bg-tertiary); color: var(--color-text-primary); }
.icon-btn[aria-pressed="true"] { border-color: var(--color-accent); background: var(--color-accent); color: var(--color-on-accent); }
.area-place { display: flex; align-items: center; gap: 6px; }
.area-place input { flex: 1; min-width: 0; height: 32px; box-sizing: border-box; padding: 0 8px; border: 1px solid var(--color-border-control); border-radius: 8px; background: var(--color-bg-primary); color: var(--color-text-primary); font-variant-numeric: tabular-nums; }
.area-place input[aria-invalid="true"] { border-color: var(--color-danger-text); }
.area-wrong { color: var(--color-danger-text); }
.radius { display: flex; flex: none; height: 32px; box-sizing: border-box; overflow: hidden; border: 1px solid var(--color-border-control); border-radius: 8px; }
.radius button { min-width: 36px; padding: 0 9px; border: 0; background: transparent; color: var(--color-text-primary); font-variant-numeric: tabular-nums; transition: background-color 0.15s; }
.radius button + button { border-left: 1px solid var(--color-border-control); }
.radius button:hover { background: var(--color-bg-tertiary); }
.radius button[aria-pressed="true"] { background: var(--color-accent); color: var(--color-on-accent); font-weight: 600; }
.radius button:focus-visible { outline-offset: -4px; outline-color: currentColor; }
.area-filters { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; color: var(--color-text-secondary); }
.area-coverage { color: var(--color-warning-text); font-weight: 600; }
.text-btn { display: inline-flex; flex: none; align-items: center; gap: 4px; min-height: 24px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--color-accent-text); font-weight: 600; }
.text-btn:hover { text-decoration: underline; }

.area-box { display: grid; gap: 8px; min-width: 0; padding: 10px; border: 1px solid; border-radius: 8px; }
.area-box > .text-btn { justify-self: start; }
.specimens { border-color: var(--color-info-text); }
.plants { border-color: var(--color-accent); }
h3 { font-size: 14px; font-weight: 700; }
.specimens h3 { color: var(--color-info-text); }
.plants h3 { color: var(--color-accent-text); }
.totals { color: var(--color-text-secondary); }
.totals strong { color: var(--color-text-primary); font-size: 18px; font-variant-numeric: tabular-nums; }
.totals span { margin-left: 8px; padding-left: 9px; border-left: 1px solid var(--color-border-control); font-variant-numeric: tabular-nums; }
.empty { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; color: var(--color-text-secondary); }
.note { color: var(--color-text-secondary); font-size: 12px; }
.note a { color: var(--color-accent-text); }

.status-bar { display: flex; gap: 2px; height: 10px; overflow: hidden; border-radius: 5px; }
.status-bar span { min-width: 3px; }
.status-key { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px 12px; }
.status-key strong { font-variant-numeric: tabular-nums; }
.dot { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; }

.rows { border-top: 1px solid var(--color-border); }
.rows li + li { border-top: 1px solid var(--color-border); }
.species-line { display: grid; grid-template-columns: minmax(0, 1fr) 72px 32px; align-items: center; gap: 8px; min-height: 28px; }
.species-line em { overflow: hidden; font-size: 14px; text-overflow: ellipsis; white-space: nowrap; }
.bar { height: 5px; }
.bar span { display: block; height: 100%; min-width: 3px; border-radius: 3px; background: var(--color-info-text); }
.count { text-align: right; font-variant-numeric: tabular-nums; }

.plant-filters { display: grid; gap: 8px; }
.hosts-of { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--color-text-secondary); }
.hosts-of > span:first-child { flex: none; }
.hosts-of select { flex: 1; min-width: 0; height: 32px; padding: 0 6px; border: 1px solid var(--color-border-control); border-radius: 8px; background: var(--color-bg-primary); color: var(--color-text-primary); }
.choice { color: var(--color-text-primary); }
.evidence-direct { --evidence: var(--color-success-text); }
.evidence-literature { --evidence: var(--color-info-text); }
.evidence-needs_check { --evidence: var(--color-warning-text); }
.evidence-levels { display: flex; flex-wrap: wrap; gap: 6px; }
.evidence-levels button { display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 10px; border: 1px solid var(--color-border-control); border-radius: 14px; background: transparent; color: var(--color-text-secondary); font-size: 12px; transition: background-color 0.15s; }
.evidence-levels button:hover { background: var(--color-bg-tertiary); }
.evidence-levels button[aria-pressed="true"] { border-color: var(--evidence); color: var(--evidence); font-weight: 600; }
.plant-line { display: grid; grid-template-columns: 48px minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 6px 0; }
.thumb { display: grid; place-items: center; width: 48px; height: 48px; overflow: hidden; border-radius: 6px; background: var(--color-bg-tertiary); color: var(--color-text-muted); }
.thumb img { width: 100%; height: 100%; object-fit: cover; transition: transform 0.15s; }
.thumb:hover img { transform: scale(1.06); }
.plant-name { display: grid; gap: 3px; min-width: 0; }
.plant-name > em { overflow: hidden; font-size: 14px; text-overflow: ellipsis; white-space: nowrap; }
.plant-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; min-width: 0; color: var(--color-text-secondary); font-size: 12px; }
.badge { flex: none; padding: 0 6px; border: 1px solid var(--evidence); border-radius: 8px; color: var(--evidence); font-weight: 600; }
.host-of { overflow-wrap: anywhere; }
.plant-numbers { display: grid; justify-items: end; gap: 3px; font-variant-numeric: tabular-nums; }
.plant-numbers strong { font-size: 14px; }
.plant-numbers span { color: var(--color-text-secondary); font-size: 12px; }
.uncertain { display: flex; align-items: center; gap: 8px; }
.uncertain input { flex: none; width: 16px; height: 16px; margin: 0; accent-color: var(--color-accent); }

.area-actions { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 12px; border-top: 1px solid var(--color-border); }
.area-actions button { display: flex; flex: 1; align-items: center; justify-content: center; gap: 6px; height: 36px; border: 1px solid var(--color-border-control); border-radius: 8px; background: transparent; color: var(--color-text-primary); font-weight: 600; transition: background-color 0.15s; }
.area-actions button:hover:not(:disabled) { background: var(--color-bg-tertiary); }
.area-actions .primary { border-color: var(--color-accent); background: var(--color-accent); color: var(--color-on-accent); }
.area-actions .primary:hover:not(:disabled) { background: var(--color-accent-hover); }
.area-actions button:disabled { cursor: default; opacity: 0.55; }
.area-actions p { flex: 1 0 100%; color: var(--color-danger-text); }

@media (prefers-reduced-motion: reduce) {
  .thumb img { transition: none; }
  .thumb:hover img { transform: none; }
}
@media (pointer: coarse), (max-width: 768px) {
  .icon-btn { width: 44px; height: 44px; }
  .area-title .icon-btn { margin: -8px -8px -4px 0; }
  .area-place { flex-wrap: wrap; }
  .area-place input, .hosts-of select { height: 44px; font-size: 16px; }
  .radius { flex: 1 0 100%; height: 46px; }
  .radius button { flex: 1; }
  .text-btn, .uncertain { min-height: 44px; }
  .evidence-levels button { height: 44px; border-radius: 22px; }
  .area-actions button { height: 44px; }
  .note a { position: relative; }
  .note a::before { content: ''; position: absolute; inset: -15px -4px; }
}
/* Phone: a sheet over the lower part of the map, so the circle stays in view above it. */
@media (max-width: 768px) {
  .area-summary { top: auto; bottom: 0; z-index: 35; width: 100%; height: 62%; border-top: 1px solid var(--color-border-control); border-left: 0; border-radius: 14px 14px 0 0; box-shadow: 0 -4px 20px var(--color-shadow-color); }
}
</style>
