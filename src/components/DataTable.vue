<script setup>
import { ref, computed, watch, inject } from 'vue'
import './table/data-table-shared.css'
import { isSpeciesLevelRecord } from '../utils/taxonRank'
import { useDataStore } from '../stores/data'
import { useHostPlantStore } from '../stores/hostPlants'
import { useTableSort } from '../composables/useTableSort'
import { useTablePagination } from '../composables/useTablePagination'
import { useColumnResize } from '../composables/useColumnResize'
import { provideTableColumnFilters, provideTableColumnResize } from '../composables/useTableContext'
import { downloadTableCsv } from '../utils/tableExport'
import { activeColumnFilters } from '../utils/tableFilters'
import {
  DEFAULT_VISIBLE_RECORD_COLUMNS,
  RANGE_FILTER_FIELDS,
  RECORD_COLUMNS,
  SPECIES_COLUMNS,
  buildGenusDirectRanges,
  buildSpeciesRows,
  compareRecordRows,
  compareSpeciesRows,
  filterRecordRows,
  filterSpeciesRows,
  getSpatialCheck,
  recordCsvValue,
  speciesCsvValue,
} from '../utils/recordsTable'
import {
  HOST_BUTTERFLY_ANCHOR,
  HOST_BUTTERFLY_COLUMNS,
  HOST_EVIDENCE_COLUMNS,
  HOST_RECORDS_CSV_COLUMN,
  buildHostPlantButterflyRows,
  buildHostPlantEvidenceRows,
  buildHostPlantTaxonRows,
  compareHostPlantButterflyRows,
  compareHostPlantEvidenceRows,
  filterHostPlantButterflyRows,
  filterHostPlantEvidenceRows,
  hostButterflyCsvValue,
  hostEvidenceCsvValue,
  nonOverlappingHostRows,
} from '../utils/hostPlantTable'
import ThemeMenu from './ThemeMenu.vue'
import ThemeToggleButton from './ThemeToggleButton.vue'
import TableToolbar from './table/TableToolbar.vue'
import TablePagination from './table/TablePagination.vue'
import RecordsTable from './table/RecordsTable.vue'
import SpeciesTable from './table/SpeciesTable.vue'
import HostPlantButterfliesTable from './table/HostPlantButterfliesTable.vue'
import HostPlantEvidenceTable from './table/HostPlantEvidenceTable.vue'

const store = useDataStore()
const hostPlantStore = useHostPlantStore()
const openImageGallery = inject('openImageGallery')

const tableView = ref('records')
const hostPlantTableMode = ref('butterflies')
// Off: repeated records merged and covered genus/family rows left out. On: everything the sources say.
const showAllHostRecords = ref(false)
const expandedHostButterflies = ref(new Set())
const showColumnSettings = ref(false)
const showColumnFilters = ref(false)
// Phones: rows per page, CSV export, columns and the colour theme sit behind one Options button.
const showTableOptions = ref(false)

const toggleHostButterflyExpanded = (butterfly) => {
  const next = new Set(expandedHostButterflies.value)
  if (next.has(butterfly)) next.delete(butterfly)
  else next.add(butterfly)
  expandedHostButterflies.value = next
}

// Drag-to-resize column widths (shared across all sub-tables via provide/inject).
const { getWidth: getColWidth, startResize: startColResize } = useColumnResize()
const colStyle = (ns, col) => {
  const resized = getColWidth(ns, col.key, null)
  if (resized) return { width: resized, minWidth: resized, maxWidth: resized }
  return { width: col.width }
}
provideTableColumnResize({ colStyle, startColResize })

// Column visibility per sub-table
const visibleColumns = ref({ ...DEFAULT_VISIBLE_RECORD_COLUMNS })
const visibleHostButterflyColumns = ref(Object.fromEntries(HOST_BUTTERFLY_COLUMNS.map(c => [c.key, true])))
const visibleHostEvidenceColumns = ref(Object.fromEntries(HOST_EVIDENCE_COLUMNS.map(c => [c.key, true])))

const activeColumns = computed(() => RECORD_COLUMNS.filter(col => visibleColumns.value[col.key]))
const activeHostButterflyColumns = computed(() => HOST_BUTTERFLY_COLUMNS.filter(c => visibleHostButterflyColumns.value[c.key]))
const activeHostEvidenceColumns = computed(() => HOST_EVIDENCE_COLUMNS.filter(c => visibleHostEvidenceColumns.value[c.key]))

const activeColumnToggle = computed(() => {
  if (tableView.value === 'records') {
    return { columns: RECORD_COLUMNS, visible: visibleColumns.value, lockedKey: null }
  }
  if (tableView.value === 'hostplants') {
    return hostPlantTableMode.value === 'butterflies'
      ? { columns: HOST_BUTTERFLY_COLUMNS, visible: visibleHostButterflyColumns.value, lockedKey: HOST_BUTTERFLY_ANCHOR }
      : { columns: HOST_EVIDENCE_COLUMNS, visible: visibleHostEvidenceColumns.value, lockedKey: null }
  }
  return null
})

// Raw data from filtered GeoJSON
const rawData = computed(() => {
  const geo = store.filteredGeoJSON
  if (!geo || !geo.features) return []
  return geo.features.map(f => f.properties)
})

const activeButterflySpecies = computed(() => new Set(
  rawData.value.filter(isSpeciesLevelRecord).map(row => row.scientific_name)
))

const genusDirectRanges = computed(() => buildGenusDirectRanges(activeButterflySpecies.value, store))

// Column filters (provided to sub-tables so they never mutate props directly)
const columnFilters = ref({})
const activeFilters = computed(() => activeColumnFilters(columnFilters.value, RANGE_FILTER_FIELDS))
const activeFilterCount = computed(() => activeFilters.value.length)

const setFilter = (key, value) => {
  columnFilters.value[key] = value
}

const syncChromosomeFilter = () => {
  const min = columnFilters.value.goat_chromosome_min
  const max = columnFilters.value.goat_chromosome_max
  if (min || max) {
    columnFilters.value.goat_chromosome = `${min || '0'}-${max || '999'}`
  } else {
    delete columnFilters.value.goat_chromosome
  }
}

const syncDateFilter = () => {
  const min = columnFilters.value.date_year_min
  const max = columnFilters.value.date_year_max
  if (min && max) {
    columnFilters.value.observation_date = '__year_range__'
  } else if (min) {
    columnFilters.value.observation_date = '__year_min__'
  } else if (max) {
    columnFilters.value.observation_date = '__year_max__'
  } else {
    delete columnFilters.value.observation_date
  }
}

provideTableColumnFilters({
  columnFilters,
  setFilter,
  syncChromosomeFilter,
  syncDateFilter,
})

const uniqueValues = (key) => {
  const vals = new Set()
  for (const row of rawData.value) {
    const v = key === 'spatial_check' ? getSpatialCheck(row) : row[key]
    if (v && v !== 'Unknown') vals.add(v)
  }
  return [...vals].sort()
}

const uniqueAssemblyLevels = computed(() => {
  const vals = new Set()
  for (const sp of Object.values(store.goatSpecies)) {
    const al = sp.assembly_level
    if (al?.value && al.source === 'direct') vals.add(al.value)
  }
  return [...vals].sort()
})

// 1. Records pipeline (filter -> useTableSort)
const columnFilteredData = computed(() =>
  filterRecordRows(rawData.value, activeFilters.value, columnFilters.value, store)
)
const recordsSort = useTableSort(columnFilteredData, {
  defaultSortKey: 'scientific_name',
  defaultDirection: 'asc',
  unsortableColumns: ['photo'],
  compareRows: (a, b, col, dir) => compareRecordRows(a, b, col, dir, store),
})

// 2. Species (GoaT) pipeline (aggregate -> filter -> useTableSort)
const speciesData = computed(() => (tableView.value === 'species' ? buildSpeciesRows(rawData.value, store) : []))
const filteredSpeciesData = computed(() => filterSpeciesRows(speciesData.value, activeFilters.value))
const speciesSort = useTableSort(filteredSpeciesData, {
  defaultSortKey: 'scientific_name',
  defaultDirection: 'asc',
  compareRows: compareSpeciesRows,
})

// 3. Host plants pipelines (build -> filter -> useTableSort)
const hostPlantTaxonRows = computed(() => buildHostPlantTaxonRows(activeButterflySpecies.value, hostPlantStore))
const hostPlantEvidenceRows = computed(() => (showAllHostRecords.value
  ? buildHostPlantEvidenceRows(activeButterflySpecies.value, hostPlantStore)
  : nonOverlappingHostRows(hostPlantTaxonRows.value)))
const hostPlantButterflyRows = computed(() =>
  buildHostPlantButterflyRows(hostPlantTaxonRows.value, { includeOverlapping: showAllHostRecords.value })
)

const filteredHostPlantButterflyRows = computed(() =>
  filterHostPlantButterflyRows(hostPlantButterflyRows.value, columnFilters.value)
)
const hostButterflySort = useTableSort(filteredHostPlantButterflyRows, {
  defaultSortKey: 'butterfly',
  defaultDirection: 'asc',
  compareRows: compareHostPlantButterflyRows,
})

const filteredHostPlantEvidenceRows = computed(() =>
  filterHostPlantEvidenceRows(hostPlantEvidenceRows.value, columnFilters.value)
)
const hostEvidenceSort = useTableSort(filteredHostPlantEvidenceRows, {
  defaultSortKey: 'butterfly',
  defaultDirection: 'asc',
  compareRows: compareHostPlantEvidenceRows,
})

// Shared pagination over whichever sub-table is currently active
const activeSortedRows = computed(() => {
  if (tableView.value === 'species') return speciesSort.sortedData.value
  if (tableView.value === 'hostplants') {
    return hostPlantTableMode.value === 'butterflies'
      ? hostButterflySort.sortedData.value
      : hostEvidenceSort.sortedData.value
  }
  return recordsSort.sortedData.value
})

const {
  pageSize,
  currentPage,
  totalCount: activeTableCount,
  totalPages,
  paginatedRows,
  visiblePages,
  setPage,
  resetPage,
} = useTablePagination(activeSortedRows, {
  defaultPageSize: 50,
  resetOn: [rawData, tableView, hostPlantTableMode, showAllHostRecords],
})

const activeCountLabel = computed(() => {
  if (tableView.value === 'species') return 'species'
  if (tableView.value !== 'hostplants') return 'records'
  const one = activeTableCount.value === 1
  if (hostPlantTableMode.value === 'butterflies') return one ? 'butterfly' : 'butterflies'
  if (showAllHostRecords.value) return one ? 'source record' : 'source records'
  // The same plant feeds several butterflies, so a mixed list counts pairs, not plants.
  const severalButterflies = new Set(activeSortedRows.value.map(row => row.butterfly)).size > 1
  if (severalButterflies) return 'butterfly–host pairs'
  return one ? 'host plant' : 'host plants'
})

watch(tableView, (view) => {
  if (view === 'hostplants') hostPlantStore.loadMetadata().catch(() => {})
})

const handleSort = (toggleFn, column) => {
  if (!toggleFn(column)) return
  resetPage()
}

const openGalleryForRow = (row) => {
  if (!openImageGallery) return
  const photo = store.getPhotoForItem(row)
  store.gallerySelection = {
    species: row.scientific_name,
    subspecies: row.subspecies || null,
    individualId: photo?.fromId ?? row.id,
    photoUrl: photo?.url,
  }
  openImageGallery()
}

const exportTableCsv = () => {
  if (store.exportBlockReason) return alert(store.exportBlockReason)
  if (tableView.value === 'species') {
    downloadTableCsv('species_goat', SPECIES_COLUMNS, speciesSort.sortedData.value, (sp, key) => speciesCsvValue(sp, key, store))
    return
  }
  if (tableView.value === 'hostplants' && hostPlantTableMode.value === 'butterflies') {
    const name = showAllHostRecords.value ? 'host_plants_by_butterfly_all_records' : 'host_plants_by_butterfly'
    downloadTableCsv(name, [...activeHostButterflyColumns.value, HOST_RECORDS_CSV_COLUMN], hostButterflySort.sortedData.value, hostButterflyCsvValue)
    return
  }
  if (tableView.value === 'hostplants') {
    const [name, columns] = showAllHostRecords.value
      ? ['host_plants_source_records', activeHostEvidenceColumns.value]
      : ['host_plants_evidence', [...activeHostEvidenceColumns.value, HOST_RECORDS_CSV_COLUMN]]
    downloadTableCsv(name, columns, hostEvidenceSort.sortedData.value, hostEvidenceCsvValue)
    return
  }
  const cols = activeColumns.value.filter(c => c.key !== 'photo')
  downloadTableCsv('records', cols, recordsSort.sortedData.value, (row, key) => recordCsvValue(row, key, store, genusDirectRanges.value))
}
</script>

<template>
  <div class="data-table-container" :class="{ 'data-table-container--options-open': showTableOptions }">
    <TableToolbar
      variant="table"
      :options-open="showTableOptions"
      :export-disabled="!!store.exportBlockReason"
      :export-title="store.exportBlockReason || 'Download the current table as CSV (filters applied)'"
      @export="exportTableCsv"
    >
      <template #leading>
        <span class="record-count">
          <strong>{{ activeTableCount.toLocaleString() }}</strong>
          {{ activeCountLabel }}
          <span v-if="activeFilterCount > 0" class="filter-indicator">(filtered)</span>
        </span>
        <span v-if="activeTableCount > 0" class="page-info">
          Page {{ currentPage }} of {{ totalPages }}
        </span>
      </template>

      <template #before-export>
        <div class="table-theme-controls table-secondary">
          <ThemeMenu variant="table" />
          <ThemeToggleButton class="table-mode-toggle" />
        </div>

        <div class="view-mode-toggle">
          <button
            :class="{ active: tableView === 'records' }"
            @click="tableView = 'records'"
          >Records</button>
          <button
            :class="{ active: tableView === 'species' }"
            @click="tableView = 'species'"
          >Species (GoaT)</button>
          <button
            :class="{ active: tableView === 'hostplants' }"
            @click="tableView = 'hostplants'"
          >Host Plants</button>
        </div>

        <div v-if="tableView === 'hostplants'" class="view-mode-toggle sub-toggle">
          <button
            :class="{ active: hostPlantTableMode === 'butterflies' }"
            @click="hostPlantTableMode = 'butterflies'"
          >By butterfly</button>
          <button
            :class="{ active: hostPlantTableMode === 'evidence' }"
            @click="hostPlantTableMode = 'evidence'"
          >Evidence rows</button>
        </div>

        <div
          v-if="tableView === 'hostplants'"
          class="view-mode-toggle sub-toggle host-records-toggle"
          role="group"
          aria-label="Repeated host records"
        >
          <button
            type="button"
            :class="{ active: !showAllHostRecords }"
            :aria-pressed="!showAllHostRecords"
            title="Each host plant once per butterfly, with its sources merged"
            @click="showAllHostRecords = false"
          >Deduplicated</button>
          <button
            type="button"
            :class="{ active: showAllHostRecords }"
            :aria-pressed="showAllHostRecords"
            title="Everything the sources report, including repeats and genus-only or family-only records"
            @click="showAllHostRecords = true"
          >All source records</button>
        </div>

        <select v-model="pageSize" class="page-size-select table-secondary" aria-label="Rows per page">
          <option :value="25">25 rows</option>
          <option :value="50">50 rows</option>
          <option :value="100">100 rows</option>
          <option :value="200">200 rows</option>
        </select>

        <button
          class="column-filter-toggle"
          :class="{ active: showColumnFilters }"
          @click="showColumnFilters = !showColumnFilters"
          title="Toggle column filters"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16">
            <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
          </svg>
          Filters
          <span v-if="activeFilterCount > 0" class="filter-count">{{ activeFilterCount }}</span>
        </button>

        <!-- Phones only: shows the controls marked table-secondary -->
        <button
          type="button"
          class="table-options-toggle"
          :class="{ active: showTableOptions }"
          :aria-expanded="showTableOptions"
          @click="showTableOptions = !showTableOptions"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16" aria-hidden="true">
            <line x1="4" y1="6" x2="20" y2="6" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="4" y1="18" x2="20" y2="18" />
            <circle cx="9" cy="6" r="2" fill="currentColor" /><circle cx="15" cy="12" r="2" fill="currentColor" /><circle cx="8" cy="18" r="2" fill="currentColor" />
          </svg>
          Options
        </button>
      </template>

      <template #after-export>
        <button
          v-if="activeColumnToggle"
          class="btn-columns table-secondary"
          @click="showColumnSettings = !showColumnSettings"
          :class="{ active: showColumnSettings }"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="3" width="7" height="7" />
            <rect x="14" y="3" width="7" height="7" />
            <rect x="14" y="14" width="7" height="7" />
            <rect x="3" y="14" width="7" height="7" />
          </svg>
          Columns
        </button>

        <Transition name="fade">
          <div v-if="showColumnSettings && activeColumnToggle" class="column-dropdown">
            <label
              v-for="col in activeColumnToggle.columns"
              :key="col.key"
              class="column-toggle"
              :class="{ locked: col.key === activeColumnToggle.lockedKey }"
            >
              <input
                type="checkbox"
                :checked="activeColumnToggle.visible[col.key]"
                :disabled="col.key === activeColumnToggle.lockedKey"
                @change="activeColumnToggle.visible[col.key] = $event.target.checked"
              />
              <span>{{ col.label }}</span>
            </label>
          </div>
        </Transition>
      </template>
    </TableToolbar>

    <!-- Active Sub-Table -->
    <div class="table-wrapper">
      <RecordsTable
        v-if="tableView === 'records'"
        :rows="paginatedRows"
        :columns="activeColumns"
        :visible-columns="visibleColumns"
        :show-column-filters="showColumnFilters"
        :sort-key="recordsSort.sortKey.value"
        :sort-direction="recordsSort.sortDirection.value"
        :unique-values="uniqueValues"
        :genus-direct-ranges="genusDirectRanges"
        @sort="col => handleSort(recordsSort.toggleSort, col)"
        @open-gallery="openGalleryForRow"
      />

      <SpeciesTable
        v-else-if="tableView === 'species'"
        :rows="paginatedRows"
        :columns="SPECIES_COLUMNS"
        :show-column-filters="showColumnFilters"
        :sort-key="speciesSort.sortKey.value"
        :sort-direction="speciesSort.sortDirection.value"
        :unique-assembly-levels="uniqueAssemblyLevels"
        @sort="col => handleSort(speciesSort.toggleSort, col)"
      />

      <HostPlantButterfliesTable
        v-else-if="tableView === 'hostplants' && hostPlantTableMode === 'butterflies'"
        :rows="paginatedRows"
        :columns="activeHostButterflyColumns"
        :visible-columns="visibleHostButterflyColumns"
        :expanded="expandedHostButterflies"
        :show-all-records="showAllHostRecords"
        :show-column-filters="showColumnFilters"
        :sort-key="hostButterflySort.sortKey.value"
        :sort-direction="hostButterflySort.sortDirection.value"
        @sort="col => handleSort(hostButterflySort.toggleSort, col)"
        @toggle-expand="toggleHostButterflyExpanded"
      />

      <HostPlantEvidenceTable
        v-else-if="tableView === 'hostplants' && hostPlantTableMode === 'evidence'"
        :rows="paginatedRows"
        :columns="activeHostEvidenceColumns"
        :visible-columns="visibleHostEvidenceColumns"
        :show-column-filters="showColumnFilters"
        :sort-key="hostEvidenceSort.sortKey.value"
        :sort-direction="hostEvidenceSort.sortDirection.value"
        @sort="col => handleSort(hostEvidenceSort.toggleSort, col)"
      />
    </div>

    <TablePagination
      :current-page="currentPage"
      :total-pages="totalPages"
      :visible-pages="visiblePages"
      @update:current-page="setPage"
    />
  </div>
</template>

<style scoped>
.data-table-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  background: var(--color-bg-secondary);
  border-radius: 8px;
  overflow: hidden;
}

.record-count {
  font-size: 0.9rem;
  color: var(--color-text-secondary);
  white-space: nowrap;
}

.record-count strong {
  color: var(--color-accent-text);
}

.page-info {
  font-size: 0.8rem;
  color: var(--color-text-muted);
  white-space: nowrap;
}

.filter-indicator {
  font-size: 0.75rem;
  color: var(--color-accent-text);
  font-weight: 400;
}

.table-theme-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.table-mode-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  min-height: 32px;
  padding: 0;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: var(--color-text-primary);
  cursor: pointer;
  transition: all 0.2s;
  --theme-toggle-icon-size: 16px;
}

.table-mode-toggle:hover {
  background: var(--color-bg-secondary);
  border-color: var(--color-border-light);
}

.table-mode-toggle.is-light {
  --theme-toggle-icon: var(--color-warning-text);
}

.page-size-select {
  padding: 6px 10px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border-control);
  border-radius: 6px;
  color: var(--color-text-primary);
  font-size: 0.8rem;
  cursor: pointer;
}

/* View Mode Toggle */
.view-mode-toggle {
  display: flex;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  overflow: hidden;
}

.view-mode-toggle button {
  padding: 6px 12px;
  background: var(--color-bg-tertiary);
  border: none;
  color: var(--color-text-secondary);
  font-size: 0.8rem;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}

.view-mode-toggle button:not(:last-child) {
  border-right: 1px solid var(--color-border);
}

.view-mode-toggle button:hover {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
}

.view-mode-toggle button.active {
  background: rgb(var(--color-accent-rgb) / 0.15);
  color: var(--color-accent-text);
}

/* The group clips its corners, so the focus ring sits inside the button. */
.view-mode-toggle button:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: -2px;
}

.view-mode-toggle.sub-toggle button {
  font-size: 0.72rem;
  padding: 6px 10px;
}

.btn-columns,
.column-filter-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: var(--color-text-secondary);
  font-size: 0.8rem;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-columns:hover,
.btn-columns.active,
.column-filter-toggle:hover {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
}

.btn-columns svg {
  width: 14px;
  height: 14px;
}

.column-filter-toggle.active {
  background: rgb(var(--color-accent-rgb) / 0.15);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}

.filter-count {
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-size: 0.65rem;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 10px;
  min-width: 18px;
  text-align: center;
}

.table-options-toggle {
  display: none;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: var(--color-text-secondary);
  font-size: 0.8rem;
  cursor: pointer;
}

.table-options-toggle.active {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
  border-color: var(--color-border-light);
}

.column-dropdown {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  padding: 8px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
  z-index: 100;
  min-width: 150px;
}

.column-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.8rem;
  color: var(--color-text-secondary);
  transition: background 0.2s;
}

.column-toggle:hover {
  background: var(--color-bg-tertiary);
}

.column-toggle input {
  accent-color: var(--color-accent);
}

.column-toggle.locked {
  cursor: default;
  opacity: 0.55;
}

.table-wrapper {
  container-type: inline-size;
  flex: 1;
  overflow: auto;
  min-width: 0;
  max-width: 100%;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

@media (max-width: 768px) {
  .page-info {
    display: none;
  }

  .column-filter-toggle {
    order: 1;
    padding: 6px 10px;
    min-height: 44px;
  }

  .table-options-toggle {
    order: 2;
    display: flex;
    min-height: 44px;
  }

  .view-mode-toggle {
    order: 3;
    flex: 1 1 100%;
  }

  .view-mode-toggle button {
    flex: 1 1 0;
    min-height: 44px;
  }

  .table-secondary {
    order: 5;
    display: none;
  }

  .data-table-container--options-open .table-secondary {
    display: flex;
  }

  .page-size-select,
  .btn-columns,
  .table-mode-toggle {
    min-height: 44px;
  }

  .table-mode-toggle {
    width: 44px;
  }
}
</style>
