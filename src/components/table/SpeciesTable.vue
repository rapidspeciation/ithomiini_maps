<script setup>
import { useDataStore } from '../../stores/data'
import { useTableColumnFilters, useTableColumnResize } from '../../composables/useTableContext'
import { formatAssemblyAutosomes, formatAssemblyAutosomesTooltip } from '../../utils/goatHelpers'
import HostPlantsLink from '../HostPlantsLink.vue'
import SortableHeaderCell from '../SortableHeaderCell.vue'

defineProps({
  rows: { type: Array, required: true },
  columns: { type: Array, required: true },
  showColumnFilters: { type: Boolean, default: false },
  sortKey: { type: String, default: 'scientific_name' },
  sortDirection: { type: String, default: 'asc' },
  uniqueAssemblyLevels: { type: Array, required: true },
})

const emit = defineEmits(['sort'])

const store = useDataStore()
const { colStyle, startColResize } = useTableColumnResize()
const { columnFilters, setFilter, syncChromosomeFilter } = useTableColumnFilters()

const onChromosomeInput = (key, value) => {
  setFilter(key, value)
  syncChromosomeFilter()
}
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
        <th v-for="col in columns" :key="'f-' + col.key" class="filter-cell">
          <input
            v-if="col.key === 'scientific_name'"
            type="text"
            class="column-filter-input"
            placeholder="Filter species..."
            aria-label="Filter species"
            :value="columnFilters.scientific_name ?? ''"
            @input="setFilter('scientific_name', $event.target.value)"
          />

          <select
            v-else-if="col.key === 'goat_status'"
            class="column-filter-select"
            aria-label="Filter GoaT data basis"
            :value="columnFilters.goat_status ?? ''"
            @change="setFilter('goat_status', $event.target.value)"
          >
            <option value="">All</option>
            <option value="direct">Measured (this species)</option>
            <option value="estimated">Estimated (from relatives)</option>
            <option value="none">No data</option>
          </select>

          <div v-else-if="col.key === 'chromosome_number'" class="filter-range">
            <input
              type="number"
              class="column-filter-input range-input"
              placeholder="Min"
              aria-label="Chromosomes: min"
              :value="columnFilters.goat_chromosome_min ?? ''"
              @input="onChromosomeInput('goat_chromosome_min', $event.target.value)"
            />
            <span class="range-sep">–</span>
            <input
              type="number"
              class="column-filter-input range-input"
              placeholder="Max"
              aria-label="Chromosomes: max"
              :value="columnFilters.goat_chromosome_max ?? ''"
              @input="onChromosomeInput('goat_chromosome_max', $event.target.value)"
            />
          </div>

          <select
            v-else-if="col.key === 'genome_size'"
            class="column-filter-select"
            aria-label="Filter genome size"
            :value="columnFilters.genome_size ?? ''"
            @change="setFilter('genome_size', $event.target.value)"
          >
            <option value="">All</option>
            <option value="has">Has data</option>
            <option value="none">No data</option>
          </select>

          <select
            v-else-if="col.key === 'assembly_level'"
            class="column-filter-select"
            aria-label="Filter assembly level"
            :value="columnFilters.assembly_level ?? ''"
            @change="setFilter('assembly_level', $event.target.value)"
          >
            <option value="">All</option>
            <option v-for="val in uniqueAssemblyLevels" :key="val" :value="val">{{ val }}</option>
          </select>

          <select
            v-else-if="col.key === 'bioproject'"
            class="column-filter-select"
            aria-label="Filter BioProject"
            :value="columnFilters.bioproject ?? ''"
            @change="setFilter('bioproject', $event.target.value)"
          >
            <option value="">All</option>
            <option value="has">Has BioProject</option>
            <option value="none">None</option>
          </select>
        </th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="sp in rows" :key="sp.scientific_name">
        <td class="cell-species"><em>{{ sp.scientific_name }}</em> <HostPlantsLink :butterfly="sp.scientific_name" icon-only /></td>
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
            {{ sp.chromosome_display ?? sp.chromosome_number }}
            <span v-if="sp.chr_source === 'ancestor'" class="chr-est">(est.)</span>
          </span>
          <span v-else class="text-muted">—</span>
        </td>
        <td>
          <span v-if="sp.haploid_number != null">
            {{ sp.haploid_number }}
            <span v-if="sp.haploid_source === 'ancestor'" class="chr-est">(est.)</span>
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
        <td>
          <div>{{ sp.assembly_level || '—' }}</div>
          <div
            v-if="sp.assembly_chromosomes"
            class="asm-autosomes-note"
            :title="formatAssemblyAutosomesTooltip(sp.assembly_chromosomes)"
          >
            {{ formatAssemblyAutosomes(sp.assembly_chromosomes) }}
          </div>
        </td>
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

.asm-autosomes-note {
  font-size: 0.72rem;
  color: var(--color-text-secondary);
  margin-top: 2px;
  line-height: 1.3;
  cursor: help;
}
</style>
