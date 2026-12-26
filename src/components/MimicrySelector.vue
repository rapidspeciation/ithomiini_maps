<script setup>
import { ref, computed, reactive, nextTick } from 'vue'
import { useDataStore } from '../stores/data'
import MimicryRingCard from './MimicryRingCard.vue'

const store = useDataStore()
const emit = defineEmits(['close'])

// Search within mimicry rings
const searchQuery = ref('')
const showDropdown = ref(false)
const dropdownInput = ref(null)

// Every ring in the data or the photo catalog, whatever the tribe
const allRings = computed(() => {
  const available = store.availableMimicryRings || []
  const unavailable = store.unavailableMimicryRings || []
  // Sanger alone has only a subset of the rings in the photo catalog.
  return [...new Set([...available, ...unavailable, ...Object.keys(store.mimicryPhotoLookup)])].sort()
})

const isCrossTribe = ring => store.mimicryRingTribes[ring]?.length > 1

// Sex-dependent is not a ring, so it is shown under All but not counted.
const RING_TRIBES = ['Ithomiini', 'Heliconiini']
const TRIBE_FILTERS = [
  { value: 'All', matches: () => true, counts: ring => ring !== 'Sex-dependent' },
  ...RING_TRIBES.map(tribe => ({
    value: tribe, matches: ring => !!store.mimicryRingTribes[ring]?.includes(tribe),
  })),
  { value: 'Cross-tribe', matches: isCrossTribe },
]
const tribeFilter = ref('All')
const tribePills = computed(() => TRIBE_FILTERS.map(({ value, matches, counts = matches }) =>
  ({ value, count: allRings.value.filter(counts).length })))
const hasRingTribes = computed(() => Object.keys(store.mimicryRingTribes).length > 0)
const matchesTribe = ring => TRIBE_FILTERS.find(({ value }) => value === tribeFilter.value).matches(ring)

const ringSections = ref(null)
const setTribeFilter = (value) => {
  tribeFilter.value = value
  if (ringSections.value) ringSections.value.scrollTop = 0
}

// Rings of the chosen tribe, for both the dropdown and the cards
const allRingsForDropdown = computed(() => allRings.value.filter(matchesTribe))

// Fuzzy search filter for dropdown
const filteredDropdownRings = computed(() => {
  if (!searchQuery.value) return allRingsForDropdown.value
  const query = searchQuery.value.toLowerCase()
  return allRingsForDropdown.value.filter(ring => {
    // Fuzzy match: check if all characters appear in order
    let ringLower = ring.toLowerCase()
    let queryIndex = 0
    for (let i = 0; i < ringLower.length && queryIndex < query.length; i++) {
      if (ringLower[i] === query[queryIndex]) {
        queryIndex++
      }
    }
    return queryIndex === query.length
  })
})

// Toggle dropdown
const toggleDropdown = () => {
  showDropdown.value = !showDropdown.value
  if (showDropdown.value) {
    nextTick(() => {
      dropdownInput.value?.focus()
    })
  }
}

// Close dropdown when clicking outside
const closeDropdown = () => {
  showDropdown.value = false
  searchQuery.value = ''
}

// Select from dropdown
const selectFromDropdown = (ring) => {
  toggleRing(ring)
  searchQuery.value = ''
}

// The species the user stepped to, per ring. Unset rings show their default cover.
// A name, not a position: the order differs under Cross-tribe.
const ringSpecies = reactive({})
// { species, index }: a subspecies position belongs to the species it was chosen on.
const ringSubspeciesIndex = reactive({})

// Map insertion order preserves the catalog's ranked cover and navigation order.
const groupedReps = computed(() => {
  const rings = new Map()
  for (const [ring, { representatives }] of Object.entries(store.mimicryPhotoLookup)) {
    const groups = new Map()
    for (const rep of representatives) {
      const species = rep.scientific_name || 'Unknown'
      if (!groups.has(species)) groups.set(species, { species, subspecies: [] })
      groups.get(species).subspecies.push(rep)
    }
    rings.set(ring, [...groups.values()])
  }
  return rings
})

const firstHeliconiini = list => list.findIndex(({ subspecies }) => subspecies[0].tribe === 'Heliconiini')

// Under Cross-tribe the first Heliconiini co-mimic follows the cover, one step away.
const getSpeciesList = (ring) => {
  const list = groupedReps.value.get(ring) || []
  const comimic = tribeFilter.value === 'Cross-tribe' ? firstHeliconiini(list) : -1
  return comimic > 1 ? [list[0], list[comimic], ...list.slice(1, comimic), ...list.slice(comimic + 1)] : list
}

// The stepped species, else the ranked cover, or under Heliconiini the first Heliconiini co-mimic.
const getSpeciesIndex = (ring) => {
  const list = getSpeciesList(ring)
  const stepped = list.findIndex(({ species }) => species === ringSpecies[ring])
  if (stepped >= 0) return stepped
  return tribeFilter.value === 'Heliconiini' ? Math.max(0, firstHeliconiini(list)) : 0
}

// Get current subspecies index for a ring
const getSubspeciesIndex = (ring) => {
  const stepped = ringSubspeciesIndex[ring]
  return stepped && stepped.species === getCurrentSpecies(ring)?.species ? stepped.index : 0
}

// Get current species data for a ring
const getCurrentSpecies = (ring) => {
  const list = getSpeciesList(ring)
  if (list.length === 0) return null
  const idx = getSpeciesIndex(ring)
  return list[idx]
}

// Get current subspecies data for a ring
const getCurrentSubspecies = (ring) => {
  const speciesData = getCurrentSpecies(ring)
  if (!speciesData) return null
  const idx = getSubspeciesIndex(ring)
  const validIdx = Math.min(idx, speciesData.subspecies.length - 1)
  return speciesData.subspecies[validIdx]
}

// Get current representative (for photo display)
const getCurrentRep = (ring) => {
  return getCurrentSubspecies(ring)
}

// Navigate species
const prevSpecies = (ring) => {
  const list = getSpeciesList(ring)
  if (list.length <= 1) return
  const current = getSpeciesIndex(ring)
  ringSpecies[ring] = list[(current - 1 + list.length) % list.length].species
  ringSubspeciesIndex[ring] = null // Reset subspecies when species changes
}

const nextSpecies = (ring) => {
  const list = getSpeciesList(ring)
  if (list.length <= 1) return
  const current = getSpeciesIndex(ring)
  ringSpecies[ring] = list[(current + 1) % list.length].species
  ringSubspeciesIndex[ring] = null // Reset subspecies when species changes
}

// Navigate subspecies (stopPropagation is handled inside MimicryRingCard)
const prevSubspecies = (ring) => {
  const speciesData = getCurrentSpecies(ring)
  if (!speciesData || speciesData.subspecies.length <= 1) return
  const current = getSubspeciesIndex(ring)
  ringSubspeciesIndex[ring] = {
    species: speciesData.species,
    index: (current - 1 + speciesData.subspecies.length) % speciesData.subspecies.length,
  }
}

const nextSubspecies = (ring) => {
  const speciesData = getCurrentSpecies(ring)
  if (!speciesData || speciesData.subspecies.length <= 1) return
  const current = getSubspeciesIndex(ring)
  ringSubspeciesIndex[ring] = {
    species: speciesData.species,
    index: (current + 1) % speciesData.subspecies.length,
  }
}

// Count loaded records per mimicry ring, in total and per tribe
const loadedCounts = computed(() => {
  const total = {}
  const byTribe = Object.fromEntries(RING_TRIBES.map(tribe => [tribe, {}]))
  const features = store.allFeatures || []
  features.forEach(f => {
    const ring = f.mimicry_ring || 'Unknown'
    total[ring] = (total[ring] || 0) + 1
    const counts = byTribe[f.tribe]
    if (counts) counts[ring] = (counts[ring] || 0) + 1
  })
  return { total, byTribe }
})
const ringCounts = computed(() => loadedCounts.value.total)
const ringCountsByTribe = computed(() => loadedCounts.value.byTribe)

// What the card and the dropdown say instead of the plain record total, or ''.
const countLabel = (ring) => {
  const total = ringCounts.value[ring]
  if (!total) {
    if (store.atlasRingCounts[ring]) return 'Not in loaded sources'
    return getCurrentRep(ring) ? 'Photos only' : 'No records'
  }
  const tribe = tribeFilter.value
  if (!RING_TRIBES.includes(tribe)) return ''
  const count = ringCountsByTribe.value[tribe][ring] || 0
  if (count === total && !isCrossTribe(ring)) return ''
  return `${count.toLocaleString()} ${tribe} · ${total.toLocaleString()} total`
}
const countHint = ring => !ringCounts.value[ring] && store.atlasRingCounts[ring]
  ? 'Turn on another data source in the sidebar to map this ring' : undefined

// Available rings (would return results with current taxonomy filter)
const availableRings = computed(() => {
  const available = hasTaxonomyFilter.value
    ? store.availableMimicryRings.filter(matchesTribe)
    : allRingsForDropdown.value
  if (!searchQuery.value) return available
  const q = searchQuery.value.toLowerCase()
  return available.filter(r => r.toLowerCase().includes(q))
})

// Unavailable rings (would return no results with current taxonomy filter)
const unavailableRings = computed(() => {
  if (!hasTaxonomyFilter.value) return []
  const available = new Set(store.availableMimicryRings)
  const unavailable = allRingsForDropdown.value.filter(ring => !available.has(ring))
  if (!searchQuery.value) return unavailable
  const q = searchQuery.value.toLowerCase()
  return unavailable.filter(r => r.toLowerCase().includes(q))
})

// Check if there's an active taxonomy filter
const hasTaxonomyFilter = computed(() => {
  return store.filters.family.length > 0 ||
         store.filters.tribe.length > 0 ||
         store.filters.genus.length > 0 ||
         store.filters.species.length > 0 ||
         store.filters.subspecies.length > 0
})

// Currently selected rings (now an array for multi-select)
const selectedRings = computed(() => store.filters.mimicry)

const ringSubtitle = (ring) =>
  ring === 'Sex-dependent' ? 'Ring depends on sex; sex not recorded' : ''

// Toggle a ring selection (multi-select)
const toggleRing = (ring) => {
  const index = store.filters.mimicry.indexOf(ring)
  if (index === -1) {
    if (!ringCounts.value[ring]) return
    store.filters.mimicry.push(ring)
  } else {
    // Remove from selection
    store.filters.mimicry.splice(index, 1)
  }
}

// Remove a specific ring from selection
const removeRing = (ring) => {
  const index = store.filters.mimicry.indexOf(ring)
  if (index !== -1) {
    store.filters.mimicry.splice(index, 1)
  }
}

// Clear all selections
const clearSelection = () => {
  store.filters.mimicry = []
  emit('close')
}
</script>

<template>
  <div class="mimicry-selector">
    <!-- Header -->
    <div class="selector-header">
      <h3>
        <img src="../assets/Mimicry_bttn.svg" alt="Mimicry" class="header-icon" />
        Mimicry Rings
      </h3>
      <button class="btn-close" aria-label="Close" @click="emit('close')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M18 6 6 18M6 6l12 12"/>
        </svg>
      </button>
    </div>

    <div class="selector-filters">
      <!-- Tribe Filter -->
      <div
        v-if="hasRingTribes"
        class="tribe-pills"
        role="group"
        aria-label="Filter mimicry rings by tribe"
        :aria-describedby="RING_TRIBES.includes(tribeFilter) ? 'tribe-pills-hint' : undefined"
      >
        <button
          v-for="pill in tribePills"
          :key="pill.value"
          type="button"
          class="tribe-pill"
          :class="{ active: tribeFilter === pill.value }"
          :aria-pressed="tribeFilter === pill.value"
          @click="setTribeFilter(pill.value)"
        >
          {{ pill.value }} <span class="tribe-pill-count">{{ pill.count }}</span>
        </button>
      </div>

      <!-- Dropdown Filter -->
      <div class="selector-dropdown-wrapper">
        <button
          class="dropdown-trigger"
          @click="toggleDropdown"
          :class="{ active: showDropdown }"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="11" cy="11" r="8"/>
            <path d="m21 21-4.3-4.3"/>
          </svg>
          <span v-if="selectedRings.length === 0">Select mimicry rings...</span>
          <span v-else>{{ selectedRings.length }} ring{{ selectedRings.length > 1 ? 's' : '' }} selected</span>
          <svg class="chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="m6 9 6 6 6-6"/>
          </svg>
        </button>

        <!-- Dropdown list -->
        <div v-if="showDropdown" class="dropdown-list" @click.stop>
          <div class="dropdown-search">
            <input
              ref="dropdownInput"
              type="text"
              v-model="searchQuery"
              placeholder="Type to filter..."
              @keydown.escape="closeDropdown"
            />
          </div>
          <div class="dropdown-options">
            <button
              v-for="ring in filteredDropdownRings"
              :key="ring"
              class="dropdown-option"
              :disabled="!ringCounts[ring]"
              :title="countHint(ring)"
              :class="{ selected: selectedRings.includes(ring) }"
              @click="selectFromDropdown(ring)"
            >
              <span v-if="ringCounts[ring]" class="option-check">
                <svg v-if="selectedRings.includes(ring)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
              </span>
              <span class="option-name">{{ ring }}</span>
              <span class="option-count">{{ countLabel(ring) || ringCounts[ring].toLocaleString() }}</span>
            </button>
            <div v-if="filteredDropdownRings.length === 0" class="dropdown-empty">
              No {{ tribeFilter === 'All' ? '' : tribeFilter }} rings match "{{ searchQuery }}"
            </div>
          </div>
        </div>

        <!-- Click outside to close -->
        <div v-if="showDropdown" class="dropdown-backdrop" @click="closeDropdown"></div>
      </div>

      <p v-if="RING_TRIBES.includes(tribeFilter)" id="tribe-pills-hint" class="tribe-pills-hint">
        To map only one tribe, choose it under Filters → Taxonomy → Tribe in the sidebar.
      </p>
    </div>

    <!-- Current Selection -->
    <div v-if="selectedRings.length > 0" class="current-selection">
      <span class="selection-label">Selected:</span>
      <button
        v-for="ring in selectedRings"
        :key="ring"
        class="selection-tag"
        @click="removeRing(ring)"
      >
        {{ ring }}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M18 6 6 18M6 6l12 12"/>
        </svg>
      </button>
    </div>

    <!-- Ring Sections -->
    <div ref="ringSections" class="ring-sections">
      <!-- Available Rings Section -->
      <div class="ring-section" v-if="availableRings.length > 0">
        <div class="section-header" v-if="hasTaxonomyFilter">
          <span class="section-title">Available for current filter</span>
          <span class="section-count">{{ availableRings.length }}</span>
        </div>

        <div class="ring-grid">
          <MimicryRingCard
            v-for="ring in availableRings"
            :key="ring"
            :ring="ring"
            :selected="selectedRings.includes(ring)"
            :current-rep="getCurrentRep(ring)"
            :current-species="getCurrentSpecies(ring)"
            :current-subspecies="getCurrentSubspecies(ring)"
            :species-index="getSpeciesIndex(ring)"
            :species-count="getSpeciesList(ring).length"
            :subspecies-index="getSubspeciesIndex(ring)"
            :subspecies-count="getCurrentSpecies(ring)?.subspecies.length || 0"
            :record-count="ringCounts[ring] || 0"
            :count-label="countLabel(ring)"
            :count-hint="countHint(ring)"
            :subtitle="ringSubtitle(ring)"
            :cross-tribe="isCrossTribe(ring)"
            @toggle="toggleRing(ring)"
            @prev-species="prevSpecies(ring)"
            @next-species="nextSpecies(ring)"
            @prev-subspecies="prevSubspecies(ring)"
            @next-subspecies="nextSubspecies(ring)"
          />
        </div>
      </div>

      <!-- Unavailable Rings Section -->
      <div class="ring-section unavailable-section" v-if="unavailableRings.length > 0 && hasTaxonomyFilter">
        <div class="section-header">
          <span class="section-title">Not in current filter</span>
          <span class="section-count">{{ unavailableRings.length }}</span>
        </div>

        <div class="ring-grid unavailable">
          <MimicryRingCard
            v-for="ring in unavailableRings"
            :key="ring"
            :ring="ring"
            :unavailable="true"
            :selected="selectedRings.includes(ring)"
            :current-rep="getCurrentRep(ring)"
            :current-species="getCurrentSpecies(ring)"
            :current-subspecies="getCurrentSubspecies(ring)"
            :species-index="getSpeciesIndex(ring)"
            :species-count="getSpeciesList(ring).length"
            :subspecies-index="getSubspeciesIndex(ring)"
            :subspecies-count="getCurrentSpecies(ring)?.subspecies.length || 0"
            :record-count="ringCounts[ring] || 0"
            :count-label="countLabel(ring)"
            :count-hint="countHint(ring)"
            :subtitle="ringSubtitle(ring)"
            :cross-tribe="isCrossTribe(ring)"
            @toggle="toggleRing(ring)"
            @prev-species="prevSpecies(ring)"
            @next-species="nextSpecies(ring)"
            @prev-subspecies="prevSubspecies(ring)"
            @next-subspecies="nextSubspecies(ring)"
          />
        </div>
      </div>

      <!-- Empty state -->
      <div v-if="availableRings.length === 0 && unavailableRings.length === 0" class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="8"/>
          <path d="m21 21-4.3-4.3"/>
        </svg>
        <p>No mimicry rings found</p>
      </div>
    </div>

    <!-- Footer -->
    <div class="selector-footer">
      <p v-if="selectedRings.includes('Sex-dependent')" class="footer-note">
        Sex-dependent records have unknown sex and are excluded from individual rings.
      </p>
      <p class="footer-note attribution">
        Rings: <a href="https://doi.org/10.5281/zenodo.5777463" target="_blank" rel="noopener noreferrer">Doré et al. (2021, 2022)</a>
        &amp; <a href="https://doi.org/10.5281/zenodo.17236958" target="_blank" rel="noopener noreferrer">Pérochon et al. (2025)</a>
        (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC-BY-4.0</a>)
      </p>
      <div class="footer-actions">
        <button class="btn-clear" @click="clearSelection" :disabled="selectedRings.length === 0">
          Clear Selection
        </button>
        <button class="btn-apply" @click="emit('close')">
          Apply Filter
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mimicry-selector {
  background: var(--color-bg-secondary);
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
  width: 700px;
  max-width: 95vw;
  max-height: 85vh;
  max-height: 85dvh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* Header */
.selector-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--color-border);
}

.selector-header h3 {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--color-text-primary);
  margin: 0;
}

.selector-header h3 svg {
  width: 22px;
  height: 22px;
  color: var(--color-accent-text);
}

.selector-header h3 .header-icon {
  width: 28px;
  height: 28px;
}

.btn-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  background: transparent;
  border: none;
  border-radius: 6px;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: all 0.2s;
}

.btn-close:hover {
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
}

.btn-close svg {
  width: 18px;
  height: 18px;
}

/* Tribe pills and search: one row when it fits. */
.selector-filters {
  display: flex;
  flex-wrap: wrap;
  flex-shrink: 0;
  gap: 10px;
  margin: 16px 20px 0;
}

/* Tribe Filter */
.tribe-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tribe-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 14px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border-control);
  border-radius: 8px;
  color: var(--color-text-primary);
  font-size: 0.85rem;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}

.tribe-pill:hover:not(.active) {
  border-color: var(--color-accent-text);
}

.tribe-pill:active {
  transform: scale(0.98);
}

.tribe-pill.active {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-on-accent);
  font-weight: 600;
}

.tribe-pill-count {
  color: var(--color-text-secondary);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}

.tribe-pill.active .tribe-pill-count {
  color: inherit;
}

.tribe-pill:focus-visible,
.dropdown-trigger:focus-visible,
.selection-tag:focus-visible,
.footer-note a:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

.tribe-pills-hint {
  flex: 1 0 100%;
  margin: -4px 0 0;
  font-size: 0.75rem;
  line-height: 1.3;
  color: var(--color-text-secondary);
}

/* Dropdown Filter */
.selector-dropdown-wrapper {
  position: relative;
  flex: 1 1 200px;
}

.dropdown-trigger {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 14px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  color: var(--color-text-primary);
  font-size: 0.9rem;
  cursor: pointer;
  transition: all 0.2s;
}

.dropdown-trigger:hover {
  border-color: var(--color-border-control);
}

.dropdown-trigger.active {
  border-color: var(--color-accent);
}

.dropdown-trigger svg {
  width: 18px;
  height: 18px;
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.dropdown-trigger svg.chevron {
  margin-left: auto;
  transition: transform 0.2s;
}

.dropdown-trigger.active svg.chevron {
  transform: rotate(180deg);
}

.dropdown-trigger span {
  flex: 1;
  text-align: left;
}

.dropdown-backdrop {
  position: fixed;
  inset: 0;
  z-index: 99;
}

.dropdown-list {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  margin-top: 4px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
  z-index: 100;
  overflow: hidden;
}

.dropdown-search {
  padding: 10px;
  border-bottom: 1px solid var(--color-border);
}

.dropdown-search input {
  width: 100%;
  padding: 8px 12px;
  background: var(--color-bg-primary);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: var(--color-text-primary);
  font-size: 0.85rem;
  outline: none;
}

.dropdown-search input:focus {
  border-color: var(--color-accent);
}

.dropdown-search input::placeholder {
  color: var(--color-text-muted);
}

.dropdown-options {
  max-height: 250px;
  overflow-y: auto;
}

.dropdown-option {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 14px;
  background: transparent;
  border: none;
  color: var(--color-text-primary);
  font-size: 0.85rem;
  cursor: pointer;
  transition: background 0.15s;
  text-align: left;
}

/* Inside the list's clipped edge. */
.dropdown-option:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: -2px;
}

.dropdown-option:disabled {
  color: var(--color-text-muted);
  opacity: 1;
  cursor: default;
}

.dropdown-option:hover:enabled {
  background: rgb(var(--color-text-primary-rgb) / 0.05);
}

.dropdown-option.selected {
  background: rgb(var(--color-accent-rgb) / 0.1);
}

.option-check {
  width: 18px;
  height: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px solid var(--color-border);
  border-radius: 4px;
  flex-shrink: 0;
}

.dropdown-option.selected .option-check {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.option-check svg {
  width: 12px;
  height: 12px;
  color: var(--color-on-accent);
}

.option-name {
  flex: 1;
}

.option-count {
  font-size: 0.75rem;
  color: var(--color-text-muted);
  padding: 2px 8px;
  background: var(--color-bg-primary);
  border-radius: 10px;
}

.dropdown-empty {
  padding: 20px;
  text-align: center;
  color: var(--color-text-muted);
  font-size: 0.85rem;
}

/* Current Selection */
.current-selection {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  /* The long card list must not squeeze it. */
  flex-shrink: 0;
  max-height: 15vh;
  max-height: 15dvh;
  overflow-y: auto;
  gap: 8px;
  margin: 12px 20px 0;
  padding: 10px 14px;
  background: rgb(var(--color-accent-rgb) / 0.1);
  border-radius: 8px;
}

.selection-label {
  font-size: 0.8rem;
  color: var(--color-text-secondary);
}

.selection-tag {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  background: var(--color-accent);
  border: none;
  border-radius: 4px;
  color: var(--color-on-accent);
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
}

.selection-tag svg {
  width: 14px;
  height: 14px;
}

/* Ring Sections */
.ring-sections {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  margin-top: 10px;
  padding: 6px 20px 16px;
}

.ring-section {
  margin-bottom: 24px;
}

.ring-section:last-child {
  margin-bottom: 0;
}

.section-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--color-border);
}

.section-title {
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--color-text-secondary);
}

.section-count {
  font-size: 0.7rem;
  padding: 2px 6px;
  background: var(--color-bg-tertiary);
  border-radius: 10px;
  color: var(--color-text-muted);
}

.unavailable-section .section-title {
  color: var(--color-text-muted);
}

/* Ring Grid */
.ring-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 12px;
}

/* Empty State */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  color: var(--color-text-muted);
}

.empty-state svg {
  width: 48px;
  height: 48px;
  margin-bottom: 12px;
  opacity: 0.5;
}

.empty-state p {
  font-size: 0.9rem;
}

/* Footer */
.selector-footer {
  padding: 16px 20px;
  border-top: 1px solid var(--color-border);
  background: var(--color-bg-primary);
}

.footer-note {
  font-size: 0.75rem;
  color: var(--color-text-muted);
  margin: 0 0 12px 0;
  font-style: italic;
}

.footer-note:has(+ .attribution) {
  margin-bottom: 4px;
}

.footer-note a {
  color: var(--color-text-secondary);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.footer-note a:hover {
  color: var(--color-accent-text);
}

.footer-actions {
  display: flex;
  gap: 10px;
}

.btn-clear,
.btn-apply {
  flex: 1;
  padding: 10px 16px;
  border-radius: 6px;
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-clear {
  background: transparent;
  border: 1px solid var(--color-border);
  color: var(--color-text-secondary);
}

.btn-clear:hover:not(:disabled) {
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
}

.btn-clear:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-apply {
  background: var(--color-accent);
  border: none;
  color: var(--color-on-accent);
}

.btn-apply:hover {
  background: var(--color-accent-hover);
}

/* Touch targets */
@media (pointer: coarse) {
  .btn-close,
  .tribe-pill,
  .dropdown-trigger,
  .dropdown-option,
  .selection-tag {
    min-width: 44px;
    min-height: 44px;
  }
}

/* Responsive */
@media (max-width: 768px) {
  .mimicry-selector {
    max-height: 100%;
    max-width: 100%;
  }

  .selector-header {
    padding: 6px 12px;
  }

  .btn-close {
    width: 44px;
    height: 44px;
  }

  /* One full-width row at 360 px and up. */
  .tribe-pill {
    flex: 1 1 auto;
    min-height: 44px;
    gap: 4px;
    padding: 0 4px;
    font-size: 0.8rem;
  }

  .tribe-pills {
    flex: 1 0 100%;
    gap: 4px;
  }

  .selector-filters,
  .current-selection {
    margin: 10px 12px 0;
  }

  .dropdown-options {
    max-height: min(250px, 35dvh);
  }

  .ring-sections {
    margin-top: 6px;
    padding: 6px 12px 12px;
  }

  .selector-footer {
    padding: 12px;
  }

  .footer-note {
    margin-bottom: 8px;
    text-align: center;
    text-wrap: balance;
  }

  .btn-clear,
  .btn-apply {
    min-height: 44px;
    padding: 8px;
  }

  /* minmax(0, …): long names and photos no longer push the right column off the dialog. */
  .ring-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
