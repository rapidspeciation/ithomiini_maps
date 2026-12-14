<script setup>
import { useDataStore } from '../../stores/data'
import SortableHeaderCell from '../SortableHeaderCell.vue'

defineProps({
  rows: { type: Array, required: true },
  columns: { type: Array, required: true },
  columnFilters: { type: Object, required: true },
  showColumnFilters: { type: Boolean, default: false },
  sortKey: { type: String, default: 'scientific_name' },
  sortDirection: { type: String, default: 'asc' },
  colStyle: { type: Function, required: true },
  startColResize: { type: Function, required: true },
  uniqueAssemblyLevels: { type: Array, required: true },
})

const emit = defineEmits(['sort', 'sync-chromosome'])

const store = useDataStore()
</script>

<template>
  <table class="data-table species-table">
    <thead>
      <tr>
        <SortableHeaderCell
          v-for="col in columns"
          :key="col.key"
          :column="col"
          :style="colStyle('species', col)"
          :sort-key="sortKey"
          :direction="sortDirection"
          @sort="emit('sort', $event)"
        >
          <span class="col-resize-handle" @mousedown.stop.prevent="startColResize($event, 'species', col.key)" @click.stop></span>
        </SortableHeaderCell>
      </tr>
      <tr v-if="showColumnFilters" class="filter-row">
        <th class="filter-cell">
          <input type="text" class="column-filter-input" placeholder="Filter species..." aria-label="Filter species" v-model="columnFilters.scientific_name" />
        </th>
        <th class="filter-cell"></th>
        <th class="filter-cell">
          <select class="column-filter-select" aria-label="Filter GoaT data basis" v-model="columnFilters.goat_status">
            <option value="">All</option>
            <option value="direct">Measured (this species)</option>
            <option value="estimated">Estimated (from relatives)</option>
            <option value="none">No data</option>
          </select>
        </th>
        <th class="filter-cell">
          <div class="filter-range">
            <input type="number" class="column-filter-input range-input" placeholder="Min" aria-label="Chromosomes: min" v-model="columnFilters.goat_chromosome_min" @input="emit('sync-chromosome')" />
            <span class="range-sep">–</span>
            <input type="number" class="column-filter-input range-input" placeholder="Max" aria-label="Chromosomes: max" v-model="columnFilters.goat_chromosome_max" @input="emit('sync-chromosome')" />
          </div>
        </th>
        <th class="filter-cell"></th>
        <th class="filter-cell">
          <select class="column-filter-select" aria-label="Filter genome size" v-model="columnFilters.genome_size">
            <option value="">All</option>
            <option value="has">Has data</option>
            <option value="none">No data</option>
          </select>
        </th>
        <th class="filter-cell">
          <select class="column-filter-select" aria-label="Filter assembly level" v-model="columnFilters.assembly_level">
            <option value="">All</option>
            <option v-for="val in uniqueAssemblyLevels" :key="val" :value="val">{{ val }}</option>
          </select>
        </th>
        <th class="filter-cell">
          <select class="column-filter-select" aria-label="Filter BioProject" v-model="columnFilters.bioproject">
            <option value="">All</option>
            <option value="has">Has BioProject</option>
            <option value="none">None</option>
          </select>
        </th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="sp in rows" :key="sp.scientific_name">
        <td class="cell-species"><em>{{ sp.scientific_name }}</em></td>
        <td class="cell-records">{{ sp.records }}</td>
        <td class="cell-genome">
          <a
            v-if="sp.taxon_id && sp.goat_status !== 'No data'"
            :href="`https://goat.genomehubs.org/record?recordId=${sp.taxon_id}&result=taxon&taxonomy=ncbi`"
            target="_blank"
            rel="noopener noreferrer"
            class="genome-link"
            :class="{ direct: sp.goat_status === 'Measured' }"
            :title="sp.goat_status === 'Measured' ? 'Measured for this species — view on GoaT' : 'Estimated from relatives — view on GoaT'"
          >
            {{ sp.goat_status === 'Measured' ? 'Measured' : 'Est.' }}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="10" height="10"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>
          </a>
          <span v-else class="text-muted">—</span>
        </td>
        <td class="cell-chr">
          <span v-if="sp.chromosome_number != null" class="chr-value">
            {{ sp.chromosome_number }}
            <span v-if="sp.chr_source === 'ancestor'" class="chr-est">(est.)</span>
          </span>
          <span v-else class="text-muted">—</span>
        </td>
        <td>
          <span v-if="sp.haploid_number != null">
            {{ sp.haploid_number }}
          </span>
          <span v-else class="text-muted">—</span>
        </td>
        <td>
          <span v-if="sp.genome_size != null">
            {{ store.formatGenomeSize(sp.genome_size) }}
            <span v-if="sp.genome_size_source === 'ancestor'" class="chr-est">(est.)</span>
          </span>
          <span v-else class="text-muted">—</span>
        </td>
        <td>{{ sp.assembly_level || '—' }}</td>
        <td>
          <a v-if="sp.bioproject" :href="`https://www.ncbi.nlm.nih.gov/bioproject/${sp.bioproject}`" target="_blank" rel="noopener noreferrer" class="bioproject-link">
            {{ sp.bioproject }}
          </a>
          <span v-else class="text-muted">—</span>
        </td>
      </tr>
      <tr v-if="rows.length === 0">
        <td :colspan="columns.length" class="empty-state">
          <div class="empty-content">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <p>No species with GoaT data in current selection</p>
          </div>
        </td>
      </tr>
    </tbody>
  </table>
</template>

<style scoped src="./data-table-shared.css"></style>

<style scoped>
.bioproject-link {
  color: var(--color-info-text);
  text-decoration: none;
  font-size: 0.8rem;
  font-family: monospace;
}

.bioproject-link:hover {
  text-decoration: underline;
  color: var(--color-info-text);
}
</style>
