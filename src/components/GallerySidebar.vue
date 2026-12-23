<script setup>
import { mimicryLabel } from '../utils/mimicry'
import { computed, ref } from 'vue'
import SpecimenStatus from './SpecimenStatus.vue'
import { SANGER } from '../utils/sequencing'
import { displaySourceLabel } from '../utils/constants'
import { effectiveProxyMode, getProxyState, isR2Enabled, setProxyMode } from '../utils/imageProxy'
import GallerySearchSelect from './GallerySearchSelect.vue'
import { displayRecordId } from '../utils/recordId'
import RecordIdCopy from './RecordIdCopy.vue'

const props = defineProps({
  currentSpecimen: Object,
  outsideFilters: Boolean,
  currentSpecimenKey: String,
  selectedSpecies: String,
  selectedSubspecies: String,
  speciesList: Array,
  subspeciesList: Array,
  individualsList: Array,
  totalSpecies: Number,
  totalIndividuals: Number,
  totalSubspeciesCount: Number,
  allFilteredTotal: Number,
  allFilteredWithoutImages: Number,
  coordinates: Object,
  locationName: String,
  mode: {
    type: String,
    default: 'butterflies',
  },
  photoOrderOptions: {
    type: Array,
    default: () => [],
  },
  dateOrder: {
    type: String,
    default: 'desc',
  },
  // On mobile the sidebar is a slide-in drawer controlled by the parent.
  mobileOpen: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  'select-species',
  'select-subspecies',
  'select-individual',
  'view-on-map',
  'move-photo-order',
  'set-date-order',
  'set-gallery-mode',
  'close-mobile',
])

const subspeciesCount = computed(() => props.subspeciesList?.length || 0)
// Counts read 4,341 like the record total in the sidebar and the legend, not 4341.
const num = (count) => (typeof count === 'number' ? count.toLocaleString() : count)
const isHostPlants = computed(() => props.mode === 'host-plants')
const primaryLabel = computed(() => isHostPlants.value ? 'Host Taxa' : 'Species')
const secondaryLabel = computed(() => isHostPlants.value ? 'GBIF plant taxa' : 'Subspecies')
const singleIndividual = computed(() => (props.individualsList?.length || 0) <= 1)
const individualLabel = computed(() => isHostPlants.value
  ? (singleIndividual.value ? 'Occurrence' : 'Occurrences')
  : (singleIndividual.value ? 'Individual' : 'Individuals'))
// One species (or one subspecies) shows as plain text, like the record popup: a picker with one choice offers nothing.
const singleSpecies = computed(() => (props.speciesList?.length || 0) === 1)
// The whole search is one record: no summary of ones and zeros.
const singleRecord = computed(() => (props.allFilteredTotal ?? 0) <= 1 && singleIndividual.value)
const speciesOptions = computed(() =>
  (props.speciesList || []).map(sp => ({
    value: sp.species,
    label: `${sp.species} (${sp.count})`,
    meta: sp.meta,
    searchText: sp.searchText || sp.species,
  }))
)
const subspeciesOptions = computed(() =>
  (props.subspeciesList || []).map(ssp => ({
    value: ssp.name,
    label: `${ssp.name} (${ssp.count})`,
    searchText: ssp.name,
  }))
)
const individualOptions = computed(() =>
  (props.individualsList || []).map(ind => ({
    value: ind.gallery_id || `${ind.id || ''}|${ind.image_url || ''}`,
    label: displayRecordId(ind.id),
    meta: ind.observation_date || ind.country || '',
    searchText: [ind.id, ind.observation_date, ind.country, ind.source, displaySourceLabel(ind.source)].filter(Boolean).join(' '),
  }))
)
const hostButterflySummary = computed(() => {
  const names = props.currentSpecimen?.associated_butterflies || []
  if (names.length === 0) return null
  return names.slice(0, 5).join(', ') + (names.length > 5 ? ` +${names.length - 5} more` : '')
})

const showImageCache = ref(false)
const proxyState = getProxyState()
const selectedProxyMode = computed(() => {
  void proxyState.mode.value
  return effectiveProxyMode()
})
const proxyOptions = computed(() => [
  { value: 'auto', label: 'Automatic (recommended)', desc: 'Picks the fastest working photo source' },
  ...(isR2Enabled() ? [{ value: 'r2', label: 'Cloudflare R2', desc: 'Pre-encoded WebP photos from R2 CDN' }] : []),
  { value: 'wsrv', label: 'Fast preview', desc: 'Compressed & cached for quick browsing' },
  { value: 'lh3', label: 'Full resolution (Google Drive)', desc: 'Direct full-size image' },
  { value: 'thumbnail', label: 'Low bandwidth', desc: 'Smaller preview for slow connections' },
  { value: 'off', label: 'Original URL', desc: 'Direct original link, no image proxy' },
])
function statusClass(tier) {
  const s = proxyState.tierStatus.value[tier]
  if (s === 'ok') return 'status-ok'
  if (s === 'blocked') return 'status-blocked'
  return 'status-unknown'
}
</script>

<template>
  <div class="gallery-sidebar" :class="{ 'gallery-sidebar--open': mobileOpen }">
    <button class="gallery-sidebar-close" @click="emit('close-mobile')" aria-label="Close panel">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
    </button>
    <!-- Top row: Butterflies / Host Plants, and the image cache setting, which is reached from here without
         scrolling past the facts (it used to sit at the bottom of the sidebar). -->
    <div class="gallery-top-row">
      <div class="gallery-mode-toggle">
        <button
          class="mode-btn"
          :class="{ active: mode === 'butterflies' }"
          @click="emit('set-gallery-mode', 'butterflies')"
        >
          Butterflies
        </button>
        <button
          class="mode-btn"
          :class="{ active: mode === 'host-plants' }"
          @click="emit('set-gallery-mode', 'host-plants')"
        >
          Host Plants
        </button>
      </div>
      <button
        type="button"
        class="image-cache-btn"
        :class="{ active: showImageCache }"
        title="Photo source: choose how photos load"
        aria-label="Photo source settings"
        aria-controls="gallery-image-cache"
        :aria-expanded="showImageCache"
        @click="showImageCache = !showImageCache"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
          <circle cx="12" cy="12" r="3"/>
        </svg>
        <span class="image-cache-label">Photo source</span>
      </button>
    </div>

    <!-- Photo source: same choices and behaviour as before, opened from the top row -->
    <div v-show="showImageCache" id="gallery-image-cache" class="image-cache-panel" role="group" aria-label="Photo source">
      <div class="image-cache-title">Photo source</div>
      <label class="proxy-option" v-for="opt in proxyOptions" :key="opt.value">
        <input type="radio" name="gallery-proxy-mode"
          :value="opt.value"
          :checked="selectedProxyMode === opt.value"
          @change="setProxyMode(opt.value)" />
        <div class="proxy-option-content">
          <div class="proxy-option-header">
            <span class="proxy-option-name">{{ opt.label }}</span>
            <span v-if="opt.value !== 'auto' && opt.value !== 'off'" class="proxy-status-dot"
                  :class="statusClass(opt.value)" />
          </div>
          <small class="proxy-option-desc">{{ opt.desc }}</small>
        </div>
      </label>
    </div>

    <!-- Species Section -->
    <div class="sidebar-section">
      <div class="section-header">
        <span v-if="!singleSpecies" class="count-badge">{{ num(totalSpecies) }}</span>
        <span class="section-label">{{ primaryLabel }}</span>
      </div>
      <GallerySearchSelect
        v-if="!singleSpecies"
        :model-value="selectedSpecies || ''"
        :options="speciesOptions"
        :placeholder="isHostPlants ? 'Search host taxa...' : 'Search species...'"
        @update:model-value="emit('select-species', $event || null)"
      />
      <!-- One species: plain text, as in the record popup -->
      <div v-else class="single-taxon">{{ selectedSpecies || speciesList?.[0]?.species }}</div>
    </div>

    <!-- Subspecies Section -->
    <div v-if="subspeciesList?.length && (isHostPlants || subspeciesList.length > 1 || subspeciesList[0].name !== selectedSpecies)" class="sidebar-section">
      <div class="section-header">
        <span v-if="subspeciesCount > 1" class="count-badge">{{ num(subspeciesCount) }}</span>
        <span class="section-label">{{ secondaryLabel }}</span>
      </div>
      <GallerySearchSelect
        v-if="subspeciesCount > 1"
        :model-value="selectedSubspecies || ''"
        :options="subspeciesOptions"
        :placeholder="isHostPlants ? 'Search plant taxa...' : 'Search subspecies...'"
        @update:model-value="emit('select-subspecies', $event || null)"
      />
      <div v-else class="single-taxon">{{ selectedSubspecies || subspeciesList[0]?.name }}</div>
    </div>

    <!-- Individuals Section -->
    <div class="sidebar-section">
      <div class="section-header">
        <span v-if="individualsList?.length > 1" class="count-badge">{{ num(individualsList.length) }}</span>
        <span class="section-label">{{ individualLabel }}</span>
      </div>
      <GallerySearchSelect
        v-if="individualsList?.length > 1"
        :model-value="currentSpecimenKey || ''"
        :options="individualOptions"
        :placeholder="isHostPlants ? 'Search occurrences...' : 'Search individuals...'"
        monospace
        @update:model-value="emit('select-individual', $event)"
      />
      <RecordIdCopy v-else class="single-individual-id" :id="currentSpecimen?.id" />
    </div>

    <p v-if="outsideFilters && !isHostPlants" class="detail-row">Photo from outside the map filters</p>
    <div class="sidebar-divider"></div>

    <div v-if="isHostPlants" class="sidebar-section photo-order-section">
      <div class="section-header">
        <span class="section-label">Photo order</span>
      </div>
      <div class="photo-order-list">
        <div
          v-for="(option, index) in photoOrderOptions"
          :key="option.key"
          class="photo-order-row"
          :class="`context-${option.key}`"
        >
          <span class="photo-order-name">{{ option.label }}</span>
          <div class="photo-order-actions">
            <button
              class="order-move-btn"
              :disabled="index === 0"
              title="Move earlier"
              @click="emit('move-photo-order', option.key, -1)"
            >
              ↑
            </button>
            <button
              class="order-move-btn"
              :disabled="index === photoOrderOptions.length - 1"
              title="Move later"
              @click="emit('move-photo-order', option.key, 1)"
            >
              ↓
            </button>
          </div>
        </div>
      </div>
      <select
        class="date-order-select"
        :value="dateOrder"
        @change="emit('set-date-order', $event.target.value)"
      >
        <option value="desc">Newest first</option>
        <option value="asc">Oldest first</option>
      </select>
    </div>

    <div v-if="isHostPlants" class="sidebar-divider"></div>

    <!-- Details Section -->
    <div class="sidebar-details">
      <!-- Observation Date -->
      <div v-if="currentSpecimen?.observation_date" class="detail-row">
        <span class="detail-label">Date:</span>
        <span class="detail-value">{{ currentSpecimen.observation_date }}</span>
      </div>

      <!-- Sex, as in the record popup -->
      <div v-if="!isHostPlants && (currentSpecimen?.sex === 'male' || currentSpecimen?.sex === 'female')" class="detail-row">
        <span class="detail-label">Sex:</span>
        <span class="detail-value"><span class="sex-symbol" :class="currentSpecimen.sex" aria-hidden="true">{{ currentSpecimen.sex === 'male' ? '♂' : '♀' }}</span> {{ currentSpecimen.sex }}</span>
      </div>

      <div v-if="isHostPlants && currentSpecimen?.host_taxon_rank" class="detail-row">
        <span class="detail-label">Rank:</span>
        <span class="detail-value">{{ currentSpecimen.host_taxon_rank }}</span>
      </div>

      <div v-if="isHostPlants && currentSpecimen?.host_family" class="detail-row">
        <span class="detail-label">Family:</span>
        <span class="detail-value">{{ currentSpecimen.host_family }}</span>
      </div>

      <div v-if="isHostPlants && currentSpecimen?.duplicate_image_record_count > 1" class="detail-row">
        <span class="detail-label">Image:</span>
        <span class="detail-value">{{ currentSpecimen.duplicate_image_record_count }} records share this image</span>
      </div>

      <div v-if="isHostPlants && hostButterflySummary" class="detail-row">
        <span class="detail-label">Butterflies:</span>
        <span class="detail-value">{{ hostButterflySummary }}</span>
      </div>

      <!-- Mimicry Ring -->
      <div v-if="!isHostPlants && currentSpecimen?.mimicry_ring && currentSpecimen.mimicry_ring !== 'Unknown'" class="detail-row">
        <span class="detail-label">Mimicry:</span>
        <span class="detail-value">{{ mimicryLabel(currentSpecimen) }}</span>
      </div>

      <!-- Source -->
      <div class="detail-row">
        <span class="detail-label">Source:</span>
        <span class="detail-value">{{ displaySourceLabel(currentSpecimen?.source) }}</span>
      </div>

      <!-- Sequencing / Record type -->
      <div v-if="!isHostPlants" class="detail-row">
        <span class="detail-label">{{ currentSpecimen?.source === SANGER ? 'Sequencing:' : 'Record type:' }}</span>
        <SpecimenStatus :record="currentSpecimen" />
      </div>

      <!-- Country -->
      <div v-if="currentSpecimen?.country && currentSpecimen.country !== 'Unknown'" class="detail-row">
        <span class="detail-label">Country:</span>
        <span class="detail-value">{{ currentSpecimen.country }}</span>
      </div>

      <!-- Locality -->
      <div v-if="locationName" class="detail-row">
        <span class="detail-label">Locality:</span>
        <span class="detail-value location-name">{{ locationName }}</span>
      </div>

      <!-- Coordinates -->
      <div v-if="coordinates" class="detail-row">
        <span class="detail-label">Coordinates:</span>
        <span class="detail-value coords">{{ coordinates.lat.toFixed(4) }}, {{ coordinates.lng.toFixed(4) }}</span>
      </div>

      <!-- Observation URL Link -->
      <a
        v-if="currentSpecimen?.observation_url"
        :href="currentSpecimen.observation_url"
        target="_blank"
        rel="noopener noreferrer"
        class="observation-link"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
          <polyline points="15 3 21 3 21 9"/>
          <line x1="10" y1="14" x2="21" y2="3"/>
        </svg>
        <span v-if="currentSpecimen?.source === 'iNaturalist'">View on iNaturalist</span>
        <span v-else>View on GBIF</span>
      </a>

      <!-- View on Map Button -->
      <button
        v-if="coordinates"
        class="view-on-map-btn"
        @click="emit('view-on-map')"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
          <circle cx="12" cy="10" r="3"/>
        </svg>
        View on Map
      </button>
    </div>

    <!-- Search Summary: left out for one record, whose photo and facts already say it all -->
    <div v-if="!singleRecord" class="sidebar-divider"></div>

    <div v-if="!singleRecord" class="search-summary">
      <div class="summary-title">Search Summary</div>
      <div class="summary-stats-grid">
        <div class="stat-row">
          <span class="stat-label">{{ isHostPlants ? 'Host taxa:' : 'Species:' }}</span>
          <span class="stat-value">{{ num(totalSpecies) }}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label">{{ isHostPlants ? 'GBIF plant taxa:' : 'Subspecies:' }}</span>
          <span class="stat-value">{{ num(totalSubspeciesCount) }}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label">With images:</span>
          <span class="stat-value">{{ num(totalIndividuals) }}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label">Without images:</span>
          <span class="stat-value">{{ num(allFilteredWithoutImages) }}</span>
        </div>
        <div class="stat-row total-row">
          <span class="stat-label">Total records:</span>
          <span class="stat-value">{{ num(allFilteredTotal) }}</span>
        </div>
      </div>
    </div>

  </div>
</template>

<style scoped>
.gallery-sidebar {
  width: 340px;
  min-width: 340px;
  flex-shrink: 0;
  background: var(--color-bg-primary);
  border-right: 1px solid var(--color-border);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
}

.photo-order-section {
  gap: 8px;
}

.photo-order-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.photo-order-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 34px;
  padding: 6px 8px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border);
  border-left-width: 3px;
  border-radius: 6px;
}

.photo-order-row.context-field {
  border-left-color: var(--color-accent);
}

.photo-order-row.context-ambiguous {
  border-left-color: var(--color-info-text);
}

.photo-order-row.context-preserved {
  border-left-color: var(--color-warning-text);
}

.photo-order-name {
  color: var(--color-text-primary);
  font-size: 0.78rem;
  line-height: 1.2;
}

.photo-order-actions {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}

.order-move-btn {
  width: 26px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgb(var(--color-text-primary-rgb) / 0.08);
  border-radius: 5px;
  background: rgb(var(--color-text-primary-rgb) / 0.05);
  color: var(--color-text-secondary);
  cursor: pointer;
}

.order-move-btn:not(:disabled):hover {
  background: rgb(var(--color-text-primary-rgb) / 0.1);
  color: var(--color-text-primary);
}

.order-move-btn:disabled {
  opacity: 0.28;
  cursor: default;
}

.date-order-select {
  width: 100%;
  min-height: 34px;
  padding: 7px 9px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border-control);
  border-radius: 6px;
  color: var(--color-text-primary);
  font-size: 0.78rem;
}

.sidebar-section {
  display: flex;
  flex-direction: column;
}

.gallery-mode-toggle {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  background: var(--color-bg-primary);
  border: 1px solid var(--color-border);
  border-radius: 8px;
}

.mode-btn {
  min-height: 42px;
  padding: 8px 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 0.9rem;
  cursor: pointer;
}

.mode-btn.active {
  background: var(--color-accent);
  color: var(--color-on-accent);
}

.section-header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.count-badge {
  background: rgb(var(--color-accent-rgb) / 0.2);
  color: var(--color-accent-text);
  font-size: 0.7rem;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 4px;
  min-width: 20px;
  text-align: center;
}

.section-label {
  font-size: 0.7rem;
  color: var(--color-text-muted);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.sidebar-select {
  width: 100%;
  padding: 8px 10px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border-control);
  border-radius: 6px;
  color: var(--color-text-primary);
  font-size: 0.8rem;
  font-style: italic;
  cursor: pointer;
  transition: all 0.2s;
}

.sidebar-select:hover {
  border-color: var(--color-border-control);
}

.sidebar-select:focus {
  outline: none;
  border-color: var(--color-accent);
  box-shadow: 0 0 0 2px rgb(var(--color-accent-rgb) / 0.15);
}

.sidebar-select.individual-select {
  font-style: normal;
  font-family: monospace;
}

.sex-symbol.male { color: var(--color-sex-male); }
.sex-symbol.female { color: var(--color-sex-female); }

.single-taxon {
  padding: 8px 10px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: var(--color-text-primary);
  font-size: 0.85rem;
  font-style: italic;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.single-individual-id {
  padding: 8px 10px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: var(--color-text-primary);
  font-size: 0.8rem;
  font-family: monospace;
}

.sidebar-divider {
  height: 1px;
  background: var(--color-border);
  margin: 4px 0;
}

.sidebar-details {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.detail-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 0.75rem;
}

.detail-label {
  color: var(--color-text-muted);
  flex-shrink: 0;
  min-width: 50px;
}

.detail-value {
  color: var(--color-text-primary);
  word-break: break-word;
}

.observation-link {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 6px 10px;
  background: rgb(var(--color-accent-rgb) / 0.1);
  border: 1px solid rgb(var(--color-accent-rgb) / 0.3);
  border-radius: 5px;
  color: var(--color-accent-text);
  font-size: 0.75rem;
  text-decoration: none;
  transition: all 0.2s;
  cursor: pointer;
}

.observation-link:hover {
  background: rgb(var(--color-accent-rgb) / 0.2);
  border-color: rgb(var(--color-accent-rgb) / 0.5);
  color: var(--color-accent-text);
}

.observation-link svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.view-on-map-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  margin-top: 8px;
  padding: 8px 10px;
  background: rgb(var(--color-accent-rgb) / 0.12);
  border: 1px solid var(--color-accent);
  border-radius: 5px;
  color: var(--color-accent-text);
  font-size: 0.75rem;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
}

.view-on-map-btn:hover {
  background: rgb(var(--color-accent-rgb) / 0.22);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}

.view-on-map-btn svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.location-name {
  font-style: italic;
}

.coords {
  font-family: monospace;
  font-size: 0.7rem;
}

.search-summary {
  background: rgb(var(--color-accent-rgb) / 0.05);
  border: 1px solid rgb(var(--color-accent-rgb) / 0.15);
  border-radius: 6px;
  padding: 10px;
}

.summary-title {
  font-size: 0.7rem;
  color: var(--color-accent-text);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  margin-bottom: 8px;
}

.summary-stats-grid {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.stat-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 0.75rem;
}

.stat-row .stat-label {
  color: var(--color-text-muted);
}

.stat-row .stat-value {
  color: var(--color-accent-text);
  font-weight: 600;
}

.stat-row.total-row {
  margin-top: 4px;
  padding-top: 6px;
  border-top: 1px solid rgb(var(--color-accent-rgb) / 0.15);
}

.stat-row.total-row .stat-value {
  font-size: 0.9rem;
}

/* Top row: mode toggle and the image cache button */
.gallery-top-row {
  display: flex;
  align-items: stretch;
  gap: 6px;
}

.gallery-top-row .gallery-mode-toggle {
  flex: 1;
  min-width: 0;
}

.image-cache-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 44px;
  min-height: 44px;
  padding: 0 10px;
  background: var(--color-bg-primary);
  border: 1px solid var(--color-border-control);
  border-radius: 8px;
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 0.8rem;
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s, border-color 0.15s;
}

.image-cache-btn svg {
  width: 18px;
  height: 18px;
}

.image-cache-btn:hover {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
}

.image-cache-btn.active {
  border-color: var(--color-accent);
  color: var(--color-accent-text);
  background: var(--color-accent-subtle);
}

.image-cache-btn:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

/* The name shows on phones, where the button stands alone at the top of the drawer. */
.image-cache-label {
  display: none;
}

.image-cache-panel {
  padding: 8px 10px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border);
  border-radius: 8px;
}

.image-cache-title {
  margin-bottom: 4px;
  font-size: 0.7rem;
  font-weight: 600;
  letter-spacing: 0.5px;
  text-transform: uppercase;
  color: var(--color-text-secondary);
}

/* Proxy Options */
.proxy-option {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 4px 2px;
  cursor: pointer;
  border-radius: 4px;
  user-select: none;
}

.proxy-option:hover {
  background: rgb(var(--color-text-primary-rgb) / 0.05);
}

.proxy-option input[type="radio"] {
  margin-top: 3px;
  accent-color: var(--color-accent);
  cursor: pointer;
}

.proxy-option-name {
  font-size: 0.78rem;
  color: var(--color-text-primary);
}

.proxy-option-desc {
  font-size: 0.68rem;
  color: var(--color-text-muted);
  display: block;
  margin-top: 1px;
}

.proxy-option-header {
  display: flex;
  align-items: center;
  gap: 5px;
}

.proxy-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
  flex-shrink: 0;
}

.status-ok { background: var(--color-accent); }
.status-blocked { background: var(--color-danger); }
.status-unknown { background: var(--color-text-muted); }

/* Close button only shown in the mobile drawer */
.gallery-sidebar-close {
  display: none;
}

/* Responsive: the sidebar becomes a slide-in drawer instead of being hidden,
   so all gallery filters/search/details stay available on mobile. */
@media (max-width: 768px) {
  .gallery-sidebar {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    z-index: 60;
    width: min(86vw, 360px);
    max-width: 360px;
    transform: translateX(-100%);
    /* Closed: no shadow spilling onto the photo, and out of the Tab order once it has slid away. */
    visibility: hidden;
    transition: transform 0.25s ease, visibility 0s linear 0.25s;
  }

  .gallery-sidebar--open {
    transform: translateX(0);
    visibility: visible;
    transition: transform 0.25s ease;
    box-shadow: 4px 0 28px rgba(0, 0, 0, 0.5);
  }

  /* The mode toggle is surfaced outside the drawer on mobile, so hide the
     in-drawer copy to avoid duplication. */
  .gallery-sidebar .gallery-mode-toggle {
    display: none;
  }

  /* Alone at the top of the drawer, left of its close button: named, not just an icon. */
  .image-cache-label {
    display: inline;
  }

  /* The named button right above already says "Image cache". */
  .image-cache-title {
    display: none;
  }

  .gallery-top-row {
    padding-right: 56px;
  }

  .gallery-sidebar-close {
    display: flex;
    align-items: center;
    justify-content: center;
    position: absolute;
    /* 44 px, level with the Image cache button in the top row. */
    top: 16px;
    right: 12px;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 1px solid var(--color-border-control);
    border-radius: 8px;
    background: var(--color-bg-primary);
    color: var(--color-text-secondary);
    cursor: pointer;
    z-index: 2;
  }

  .gallery-sidebar-close svg {
    width: 18px;
    height: 18px;
  }
}
</style>
