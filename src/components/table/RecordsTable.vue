<script setup>
import { reactive, watch } from 'vue'
import { useDataStore } from '../../stores/data'
import { useTableColumnFilters, useTableColumnResize } from '../../composables/useTableContext'
import { getStatusColor } from '../../utils/constants'
import { getImageUrlCandidates, getProxyState, notifyTierFailed, notifyTierLoaded } from '../../utils/imageProxy'
import { getCorrectionInfo, getGoatUrl } from '../../utils/goatHelpers'
import { mimicryLabel } from '../../utils/mimicry'
import { displayRecordId, recordIdTitle } from '../../utils/recordId'
import {
  getChrTooltip,
  getGenomeSummary,
  getRecordFilterPlaceholder,
  getSpatialCheck,
  getSpatialCheckTooltip,
} from '../../utils/recordsTable'
import SortableHeaderCell from '../SortableHeaderCell.vue'

const props = defineProps({
  rows: { type: Array, required: true },
  columns: { type: Array, required: true },
  visibleColumns: { type: Object, required: true },
  showColumnFilters: { type: Boolean, default: false },
  sortKey: { type: String, default: 'scientific_name' },
  sortDirection: { type: String, default: 'asc' },
  uniqueValues: { type: Function, required: true },
  genusDirectRanges: { type: Object, required: true },
})

const emit = defineEmits(['sort', 'open-gallery'])

const store = useDataStore()
const { colStyle, startColResize } = useTableColumnResize()
const { columnFilters, setFilter, syncChromosomeFilter, syncDateFilter } = useTableColumnFilters()

const getPhotoInfo = (row) => store.getPhotoForItem(row)
const getSpeciesGoatUrl = (scientificName) => getGoatUrl(scientificName, store.getGoatForSpecies)
const chrTooltip = (scientificName) => getChrTooltip(scientificName, store, props.genusDirectRanges)
const genomeSummary = (scientificName) => getGenomeSummary(scientificName, store, props.genusDirectRanges)

const onChromosomeInput = (key, value) => {
  setFilter(key, value)
  syncChromosomeFilter()
}

const onDateInput = (key, value) => {
  setFilter(key, value)
  syncDateFilter()
}

const proxyState = getProxyState()
// Snapshot candidate lists per originalUrl + proxy mode so mid-retry tier status
// updates never shrink the list and skip a working fallback (e.g. lh3 after wsrv fails).
const photoStates = reactive({})

watch(() => proxyState.mode.value, () => {
  for (const key of Object.keys(photoStates)) delete photoStates[key]
})

const getPhotoState = (originalUrl) => {
  if (!originalUrl) return null
  const key = `${proxyState.mode.value}|${originalUrl}`
  if (!photoStates[key]) {
    const candidates = getImageUrlCandidates(originalUrl, { width: 120 })
    photoStates[key] = {
      candidates,
      tried: new Set(),
      currentUrl: candidates[0] || '',
      failed: candidates.length === 0,
    }
  }
  return photoStates[key]
}

const handleImageLoad = (e) => {
  notifyTierLoaded(e?.target?.currentSrc || e?.target?.src)
}

const handleImageError = (e, originalUrl) => {
  const state = getPhotoState(originalUrl)
  if (!state) return
  const domSrc = e?.target?.currentSrc || e?.target?.src || ''
  const assignedSrc = state.currentUrl || ''
  const failedSrc = domSrc || assignedSrc
  if (domSrc) state.tried.add(domSrc)
  if (assignedSrc) state.tried.add(assignedSrc)
  if (failedSrc) {
    notifyTierFailed(failedSrc)
  }
  const nextUrl = state.candidates.find(url => url && !state.tried.has(url))
  if (nextUrl) {
    state.currentUrl = nextUrl
  } else {
    state.currentUrl = ''
    state.failed = true
  }
}
</script>

<template>
  <table class="data-table">
    <thead>
      <tr>
        <SortableHeaderCell
          v-for="col in columns"
          :key="col.key"
          :column="col"
          :style="colStyle('records', col)"
          :disabled="col.key === 'photo'"
          :sort-key="sortKey"
          :direction="sortDirection"
          @sort="emit('sort', $event)"
        >
          <span class="col-resize-handle" @mousedown.stop.prevent="startColResize($event, 'records', col.key)" @click.stop></span>
        </SortableHeaderCell>
      </tr>
      <tr v-if="showColumnFilters" class="filter-row">
        <th v-for="col in columns" :key="'filter-' + col.key" class="filter-cell">
          <template v-if="col.key === 'photo'">
            <select
              :aria-label="`Filter ${col.label}`"
              class="column-filter-select filter-select-narrow"
              :value="columnFilters.photo ?? ''"
              @change="setFilter('photo', $event.target.value)"
            >
              <option value="">All</option>
              <option value="has">Has</option>
              <option value="no">None</option>
            </select>
          </template>

          <template v-else-if="col.key === 'goat_chromosome'">
            <div class="filter-range">
              <input
                :aria-label="`${col.label}: min`"
                type="number"
                class="column-filter-input range-input"
                placeholder="Min"
                :value="columnFilters.goat_chromosome_min ?? ''"
                @input="onChromosomeInput('goat_chromosome_min', $event.target.value)"
              />
              <span class="range-sep">–</span>
              <input
                :aria-label="`${col.label}: max`"
                type="number"
                class="column-filter-input range-input"
                placeholder="Max"
                :value="columnFilters.goat_chromosome_max ?? ''"
                @input="onChromosomeInput('goat_chromosome_max', $event.target.value)"
              />
            </div>
          </template>

          <template v-else-if="col.key === 'observation_date'">
            <div class="filter-range">
              <input
                :aria-label="`${col.label}: from`"
                type="number"
                class="column-filter-input range-input"
                placeholder="From"
                :value="columnFilters.date_year_min ?? ''"
                min="2000"
                max="2030"
                @input="onDateInput('date_year_min', $event.target.value)"
              />
              <span class="range-sep">–</span>
              <input
                :aria-label="`${col.label}: to`"
                type="number"
                class="column-filter-input range-input"
                placeholder="To"
                :value="columnFilters.date_year_max ?? ''"
                min="2000"
                max="2030"
                @input="onDateInput('date_year_max', $event.target.value)"
              />
            </div>
          </template>

          <select
            v-else-if="col.key === 'sex'"
            :aria-label="`Filter ${col.label}`"
            class="column-filter-select"
            :value="columnFilters[col.key] ?? ''"
            @change="setFilter(col.key, $event.target.value)"
          >
            <option value="">All</option>
            <option value="male">Male</option>
            <option value="female">Female</option>
          </select>

          <select
            v-else-if="col.key === 'goat_genome'"
            :aria-label="`Filter ${col.label}`"
            class="column-filter-select"
            :value="columnFilters[col.key] ?? ''"
            @change="setFilter(col.key, $event.target.value)"
          >
            <option value="">All</option>
            <option value="direct">Measured (this species)</option>
            <option value="estimated">Estimated (from relatives)</option>
            <option value="none">No data</option>
          </select>

          <select
            v-else-if="['sequencing_status', 'source', 'spatial_check', 'country', 'mimicry_ring'].includes(col.key)"
            :aria-label="`Filter ${col.label}`"
            class="column-filter-select"
            :value="columnFilters[col.key] ?? ''"
            @change="setFilter(col.key, $event.target.value)"
          >
            <option value="">All</option>
            <option v-for="val in uniqueValues(col.key)" :key="val" :value="val">{{ val }}</option>
          </select>

          <input
            v-else
            :aria-label="`Filter ${col.label}`"
            type="text"
            class="column-filter-input"
            :placeholder="getRecordFilterPlaceholder(col.key)"
            :value="columnFilters[col.key] ?? ''"
            @input="setFilter(col.key, $event.target.value)"
          />
        </th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="(row, idx) in rows" :key="row.id || idx">
        <td v-if="visibleColumns.photo" class="cell-photo">
          <div class="photo-cell">
            <template v-if="getPhotoInfo(row)">
              <div class="photo-wrapper" :class="{ 'other-individual': !getPhotoInfo(row).sameIndividual }" @click="emit('open-gallery', row)">
                <img
                  v-if="getPhotoState(getPhotoInfo(row).url)?.currentUrl && !getPhotoState(getPhotoInfo(row).url)?.failed"
                  :key="getPhotoState(getPhotoInfo(row).url).currentUrl"
                  :src="getPhotoState(getPhotoInfo(row).url).currentUrl"
                  @load="handleImageLoad"
                  @error="(e) => handleImageError(e, getPhotoInfo(row).url)"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                  :title="getPhotoInfo(row).sameIndividual ? 'Photo of this individual' : 'Another specimen of this species'"
                />
                <span v-if="!getPhotoInfo(row).sameIndividual" class="other-indicator">
                  Example
                </span>
              </div>
            </template>
            <span v-else class="no-photo">—</span>
          </div>
        </td>
        <td v-if="visibleColumns.id" class="cell-id" :title="recordIdTitle(row.id)">
          {{ displayRecordId(row.id, '') }}
        </td>
        <td
          v-if="visibleColumns.scientific_name"
          class="cell-species"
          :class="{ 'cell-corrected': row.scientific_name_original }"
        >
          <em>{{ row.scientific_name }}</em>
          <span
            v-if="row.scientific_name_original"
            class="original-value"
            :title="`Original: ${row.scientific_name_original}`"
          >
            was: <em>{{ row.scientific_name_original }}</em>
          </span>
        </td>
        <td
          v-if="visibleColumns.subspecies"
          class="cell-subspecies"
          :class="{ 'cell-corrected': getCorrectionInfo(row)?.originalSubspecies }"
        >
          {{ row.subspecies || '—' }}
          <span
            v-if="getCorrectionInfo(row)?.originalSubspecies"
            class="original-value"
            :title="`Original: ${row.subspecies_original}`"
          >
            was: <em>{{ row.subspecies_original }}</em>
          </span>
        </td>
        <td v-if="visibleColumns.goat_chromosome" class="cell-chr">
          <template v-if="store.getChromosomeNumber(row.scientific_name)">
            <span class="chr-value" :title="chrTooltip(row.scientific_name)">
              {{ store.getChromosomeNumber(row.scientific_name).value }}
              <span v-if="store.getChromosomeNumber(row.scientific_name).source !== 'direct'" class="chr-est">(est.)</span>
            </span>
          </template>
          <span v-else class="text-muted">—</span>
        </td>
        <td v-if="visibleColumns.goat_genome" class="cell-genome">
          <template v-if="genomeSummary(row.scientific_name)">
            <a
              v-if="getSpeciesGoatUrl(row.scientific_name)"
              :href="getSpeciesGoatUrl(row.scientific_name)"
              target="_blank"
              rel="noopener noreferrer"
              class="genome-link"
              :class="{ direct: genomeSummary(row.scientific_name).hasDirect }"
              :title="genomeSummary(row.scientific_name).detail"
            >
              {{ genomeSummary(row.scientific_name).label }}
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="10" height="10"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>
            </a>
            <span v-else class="genome-text" :class="{ direct: genomeSummary(row.scientific_name).hasDirect, estimated: !genomeSummary(row.scientific_name).hasDirect }">
              {{ genomeSummary(row.scientific_name).label }}
            </span>
          </template>
          <span v-else class="text-muted">—</span>
        </td>
        <td v-if="visibleColumns.sex" class="cell-sex">
          <span v-if="row.sex === 'male'" class="sex-badge male" title="Male">♂</span>
          <span v-else-if="row.sex === 'female'" class="sex-badge female" title="Female">♀</span>
          <span v-else class="text-muted">—</span>
        </td>
        <td v-if="visibleColumns.mimicry_ring" class="cell-mimicry">
          <span
            v-if="row.mimicry_ring && row.mimicry_ring !== 'Unknown'"
            class="mimicry-badge"
            :class="{ 'ring-options': row.mimicry_ring === 'Sex-dependent' }"
          >
            {{ mimicryLabel(row) }}
          </span>
          <span v-else class="text-muted">—</span>
        </td>
        <td v-if="visibleColumns.sequencing_status" class="cell-status">
          <span
            class="status-badge"
            :style="{ '--status-color': getStatusColor(row.sequencing_status) }"
          >
            {{ row.sequencing_status }}
          </span>
        </td>
        <td v-if="visibleColumns.source" class="cell-source">
          {{ row.source }}
        </td>
        <td v-if="visibleColumns.spatial_check" class="cell-spatial-check" :title="getSpatialCheckTooltip(row)">
          {{ getSpatialCheck(row) }}
        </td>
        <td v-if="visibleColumns.curated" class="cell-curated">
          <template v-if="getCorrectionInfo(row)">
            <span
              class="curated-badge"
              :style="{ '--curated-color': getCorrectionInfo(row).color }"
              :title="[
                getCorrectionInfo(row).originalName ? `Species was: ${getCorrectionInfo(row).originalName}` : '',
                getCorrectionInfo(row).originalSubspecies ? `Subspecies was: ${getCorrectionInfo(row).originalSubspecies}` : '',
                getCorrectionInfo(row).recordedAs ? `Recorded as: ${getCorrectionInfo(row).recordedAs}` : '',
                getCorrectionInfo(row).reference ? `Current name per: ${getCorrectionInfo(row).reference}` : ''
              ].filter(Boolean).join('\n')"
            >
              {{ getCorrectionInfo(row).type }}
            </span>
          </template>
          <span v-else class="text-muted">—</span>
        </td>
        <td v-if="visibleColumns.observation_date" class="cell-date">
          {{ row.observation_date || '—' }}
        </td>
        <td v-if="visibleColumns.country" class="cell-country">
          {{ row.country || '—' }}
        </td>
        <td v-if="visibleColumns.lat" class="cell-coord">
          {{ row.lat ? parseFloat(row.lat).toFixed(4) : '—' }}
        </td>
        <td v-if="visibleColumns.lng" class="cell-coord">
          {{ row.lng ? parseFloat(row.lng).toFixed(4) : '—' }}
        </td>
      </tr>

      <tr v-if="rows.length === 0">
        <td :colspan="columns.length" class="empty-state">
          <div class="empty-content">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <p>No records match your filters</p>
          </div>
        </td>
      </tr>
    </tbody>
  </table>
</template>

<style scoped>
.cell-date {
  white-space: nowrap;
}

.cell-id {
  font-family: monospace;
  font-size: 0.8rem;
  color: var(--color-text-muted);
}

.cell-subspecies {
  font-style: italic;
  color: var(--color-text-secondary);
}

.cell-sex {
  text-align: center;
}

.sex-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  font-size: 1rem;
  font-weight: bold;
}

.sex-badge.male {
  background: var(--color-sex-male-bg);
  color: var(--color-sex-male);
}

.sex-badge.female {
  background: var(--color-sex-female-bg);
  color: var(--color-sex-female);
}

.cell-coord {
  font-family: monospace;
  font-size: 0.8rem;
  color: var(--color-text-muted);
}

.cell-photo {
  padding: 4px 8px;
}

.photo-cell {
  display: flex;
  justify-content: center;
  align-items: center;
}

.photo-wrapper {
  position: relative;
  width: 50px;
  height: 50px;
  border-radius: 6px;
  overflow: hidden;
  background: var(--color-bg-tertiary);
  cursor: pointer;
}

.photo-wrapper img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.photo-wrapper.other-individual {
  border: 2px dashed var(--color-text-muted);
}

.other-indicator {
  position: absolute;
  inset: auto 0 0;
  background: rgba(0, 0, 0, 0.8);
  color: white;
  text-align: center;
  font: 600 10px/16px system-ui, sans-serif;
}

.no-photo {
  color: var(--color-text-muted);
}

.mimicry-badge.ring-options {
  white-space: normal;
  width: 150px;
  line-height: 1.4;
  color: var(--color-text-primary);
}

.mimicry-badge {
  display: inline-block;
  padding: 2px 8px;
  background: rgba(168, 85, 247, 0.15);
  color: #d8b4fe;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 500;
}

[data-mode="light"] .mimicry-badge {
  color: #7e22ce;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  background: rgb(var(--color-text-primary-rgb) / 0.05);
  border-radius: 4px;
  font-size: 0.75rem;
}

.status-badge::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--status-color);
}

.curated-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  background: rgb(var(--color-text-primary-rgb) / 0.05);
  border-radius: 4px;
  font-size: 0.75rem;
  color: var(--curated-color);
  border: 1px solid color-mix(in srgb, var(--curated-color) 30%, transparent);
}

.curated-badge::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--curated-color);
}

.cell-corrected {
  background: rgba(245, 158, 11, 0.08);
  border-left: 3px solid rgba(245, 158, 11, 0.4);
}

.original-value {
  display: block;
  font-size: 0.7rem;
  color: var(--color-text-muted);
  font-style: normal;
  margin-top: 2px;
  opacity: 0.75;
}

.original-value em {
  text-decoration: line-through;
  color: var(--color-warning-text);
}
</style>
