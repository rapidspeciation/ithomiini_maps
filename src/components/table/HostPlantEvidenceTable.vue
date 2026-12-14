<script setup>
import { confidenceClass } from '../../utils/hostPlantTable'
import SortableHeaderCell from '../SortableHeaderCell.vue'

defineProps({
  rows: { type: Array, required: true },
  columns: { type: Array, required: true },
  visibleColumns: { type: Object, required: true },
  columnFilters: { type: Object, required: true },
  showColumnFilters: { type: Boolean, default: false },
  sortKey: { type: String, default: 'butterfly' },
  sortDirection: { type: String, default: 'asc' },
  colStyle: { type: Function, required: true },
  startColResize: { type: Function, required: true },
})

const emit = defineEmits(['sort'])
</script>

<template>
  <table class="data-table host-plant-table evidence-table">
    <thead>
      <tr>
        <SortableHeaderCell
          v-for="col in columns"
          :key="col.key"
          :column="col"
          :style="colStyle('hostEvidence', col)"
          :sort-key="sortKey"
          :direction="sortDirection"
          @sort="emit('sort', $event)"
        >
          <span class="col-resize-handle" @mousedown.stop.prevent="startColResize($event, 'hostEvidence', col.key)" @click.stop></span>
        </SortableHeaderCell>
      </tr>
      <tr v-if="showColumnFilters" class="filter-row">
        <th v-for="col in columns" :key="'f-' + col.key" class="filter-cell">
          <input v-if="col.key === 'butterfly'" type="text" class="column-filter-input" placeholder="Butterfly..." v-model="columnFilters.butterfly" />
          <input v-else-if="col.key === 'host'" type="text" class="column-filter-input" placeholder="Host (reported or accepted)..." v-model="columnFilters.host" />
          <input v-else-if="col.key === 'family'" type="text" class="column-filter-input" placeholder="Family..." v-model="columnFilters.family" />
          <select v-else-if="col.key === 'evidence_level'" class="column-filter-select" v-model="columnFilters.confidence">
            <option value="">All</option>
            <option value="direct">Observed</option>
            <option value="literature">Reported</option>
            <option value="needs_check">Needs check</option>
          </select>
          <input v-else-if="col.key === 'source'" type="text" class="column-filter-input" placeholder="Source..." v-model="columnFilters.source" />
          <select v-else-if="col.key === 'mapped'" class="column-filter-select" v-model="columnFilters.mapped">
            <option value="">All</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="row in rows" :key="row.id">
        <td v-if="visibleColumns.butterfly" class="cell-species"><em>{{ row.butterfly }}</em></td>
        <td v-if="visibleColumns.host" class="cell-host" :class="{ 'has-accepted-host': row.accepted_host }">
          <em class="reported-host-name">{{ row.host }}</em>
          <span v-if="row.accepted_host" class="accepted-host-name">→ <em>{{ row.accepted_host }}</em></span>
        </td>
        <td v-if="visibleColumns.reported_as" class="cell-long-text">
          <em v-if="row.reported_as">{{ row.reported_as }}</em>
          <span v-else class="text-muted">—</span>
        </td>
        <td v-if="visibleColumns.host_rank">{{ row.host_rank }} / {{ row.host_id_level }}</td>
        <td v-if="visibleColumns.family">{{ row.family }}</td>
        <td v-if="visibleColumns.evidence_level">
          <span class="confidence-pill" :class="confidenceClass(row.evidence_level)">
            {{ row.evidence_display }}
          </span>
        </td>
        <td v-if="visibleColumns.evidence" class="cell-long-text">{{ row.evidence }}</td>
        <td v-if="visibleColumns.source" class="cell-long-text">
          <a
            v-if="row.source_url"
            :href="row.source_url"
            target="_blank"
            rel="noopener noreferrer"
            class="source-link"
          >
            {{ row.source }}
          </a>
          <span v-else>{{ row.source }}</span>
        </td>
        <td v-if="visibleColumns.gbif_records" class="cell-records">{{ row.gbif_records.toLocaleString() }}</td>
        <td v-if="visibleColumns.mapped">
          <span class="mapped-badge" :class="{ mapped: row.mapped }">
            {{ row.mapped ? 'Yes' : 'No' }}
          </span>
        </td>
        <td v-if="visibleColumns.notes" class="cell-long-text">{{ row.notes || '—' }}</td>
      </tr>
      <tr v-if="rows.length === 0">
        <td :colspan="columns.length" class="empty-state">
          <div class="empty-content">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <p>No host-plant evidence rows match your filters</p>
          </div>
        </td>
      </tr>
    </tbody>
  </table>
</template>

<style scoped src="./data-table-shared.css"></style>

<style scoped>
.host-plant-table .cell-species {
  min-width: 190px;
}

.cell-host.has-accepted-host .reported-host-name {
  color: #b8bec8;
}

.accepted-host-name {
  color: var(--color-text-primary);
  display: block;
  font-size: 0.84rem;
  font-weight: 600;
  margin-top: 2px;
}

:global([data-mode="light"]) .cell-host.has-accepted-host .reported-host-name {
  color: #52606d;
}

:global([data-mode="light"]) .accepted-host-name {
  color: #111827;
}

.cell-long-text {
  max-width: 360px;
  color: var(--color-text-secondary);
  font-size: 0.78rem;
  line-height: 1.35;
}

.mapped-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 7px;
  border-radius: 5px;
  background: rgb(var(--color-text-primary-rgb) / 0.05);
  color: var(--color-text-muted);
  font-size: 0.72rem;
  font-weight: 700;
}

.mapped-badge.mapped {
  background: rgb(var(--color-accent-rgb) / 0.14);
  color: var(--color-accent-text);
}
</style>
