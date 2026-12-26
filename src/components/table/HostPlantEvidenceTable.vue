<script setup>
import { useTableColumnFilters, useTableColumnResize } from '../../composables/useTableContext'
import { hostRankLabel } from '../../utils/hostPlantTable'
import { EVIDENCE_TIERS, LOCALITY_SCOPES } from '../../utils/hostPlantTiers'
import EvidenceTierBadge from '../hostplants/EvidenceTierBadge.vue'
import SortableHeaderCell from '../SortableHeaderCell.vue'

defineProps({
  rows: { type: Array, required: true },
  columns: { type: Array, required: true },
  visibleColumns: { type: Object, required: true },
  showColumnFilters: { type: Boolean, default: false },
  sortKey: { type: String, default: 'butterfly' },
  sortDirection: { type: String, default: 'asc' },
})

const emit = defineEmits(['sort'])

const { colStyle, startColResize } = useTableColumnResize()
const { columnFilters, setFilter } = useTableColumnFilters()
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
          <input
            v-if="col.key === 'butterfly'"
            type="text"
            class="column-filter-input"
            placeholder="Butterfly..."
            :value="columnFilters.butterfly ?? ''"
            @input="setFilter('butterfly', $event.target.value)"
          />
          <input
            v-else-if="col.key === 'host'"
            type="text"
            class="column-filter-input"
            placeholder="Host (reported or accepted)..."
            :value="columnFilters.host ?? ''"
            @input="setFilter('host', $event.target.value)"
          />
          <input
            v-else-if="col.key === 'family'"
            type="text"
            class="column-filter-input"
            placeholder="Family..."
            :value="columnFilters.family ?? ''"
            @input="setFilter('family', $event.target.value)"
          />
          <select
            v-else-if="col.key === 'evidence_level'"
            class="column-filter-select"
            :value="columnFilters.confidence ?? ''"
            @change="setFilter('confidence', $event.target.value)"
          >
            <option value="">All</option>
            <option v-for="tier in EVIDENCE_TIERS" :key="tier.key" :value="tier.key">{{ tier.en }}</option>
          </select>
          <select
            v-else-if="col.key === 'locality_display'"
            class="column-filter-select"
            :value="columnFilters.locality_scope ?? ''"
            @change="setFilter('locality_scope', $event.target.value)"
          >
            <option value="">All</option>
            <option v-for="scope in LOCALITY_SCOPES" :key="scope.key" :value="scope.key">{{ scope.en }}</option>
          </select>
          <input
            v-else-if="col.key === 'source'"
            type="text"
            class="column-filter-input"
            placeholder="Source..."
            :value="columnFilters.source ?? ''"
            @input="setFilter('source', $event.target.value)"
          />
          <select
            v-else-if="col.key === 'mapped'"
            class="column-filter-select"
            :value="columnFilters.mapped ?? ''"
            @change="setFilter('mapped', $event.target.value)"
          >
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
          <span
            v-if="row.source_record_count > 1"
            class="merged-records"
            :title="`${row.source_record_count} source records merged`"
          >{{ row.source_record_count }} records</span>
        </td>
        <td v-if="visibleColumns.reported_as" class="cell-long-text">
          <em v-if="row.reported_as">{{ row.reported_as }}</em>
          <span v-else class="text-muted">—</span>
        </td>
        <td v-if="visibleColumns.host_rank">
          <span v-if="row.host_rank === 'genus'" class="confidence-pill genus genus-only">{{ hostRankLabel(row.host_rank, row.host_id_level) }}</span>
          <template v-else>{{ hostRankLabel(row.host_rank, row.host_id_level) }}</template>
        </td>
        <td v-if="visibleColumns.family">{{ row.family }}</td>
        <td v-if="visibleColumns.evidence_level">
          <EvidenceTierBadge :tier="row.evidence_tier" />
        </td>
        <td v-if="visibleColumns.evidence" class="cell-long-text">
          <p v-for="item in row.evidenceItems" :key="item" class="merged-item">{{ item }}</p>
          <span v-if="row.evidenceItems.length === 0">—</span>
        </td>
        <td v-if="visibleColumns.locality_display">{{ row.locality_display || '—' }}</td>
        <td v-if="visibleColumns.source" class="cell-long-text">
          <p v-for="link in row.sourceLinks" :key="`${link.label}|${link.url}`" class="merged-item">
            <a
              v-if="link.url"
              :href="link.url"
              target="_blank"
              rel="noopener noreferrer"
              class="source-link"
            >{{ link.label }}</a>
            <template v-else>{{ link.label }}</template>
          </p>
        </td>
        <td v-if="visibleColumns.gbif_records" class="cell-records">
          {{ row.gbif_records.toLocaleString() }}
          <span v-if="row.host_rank === 'genus' && row.mapped" class="count-unit">map points</span>
        </td>
        <td v-if="visibleColumns.mapped">
          <span class="mapped-badge" :class="{ mapped: row.mapped }">
            {{ row.mapped ? 'Yes' : 'No' }}
          </span>
        </td>
        <td v-if="visibleColumns.notes" class="cell-long-text">
          <p v-for="item in row.noteItems" :key="item" class="merged-item">{{ item }}</p>
          <span v-if="row.noteItems.length === 0">—</span>
        </td>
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

[data-mode="light"] .cell-host.has-accepted-host .reported-host-name {
  color: #52606d;
}

[data-mode="light"] .accepted-host-name {
  color: #111827;
}

.cell-long-text {
  max-width: 360px;
  color: var(--color-text-secondary);
  font-size: 0.78rem;
  line-height: 1.35;
}

.merged-item {
  margin: 0;
}

.merged-item + .merged-item {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px solid var(--color-border);
}

.merged-records {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 6px;
  border: 1px solid var(--color-border-control);
  border-radius: 999px;
  color: var(--color-text-secondary);
  font-size: 0.68rem;
  white-space: nowrap;
}

/* "Genus only" keeps its lower-case second word. */
.data-table .confidence-pill.genus-only {
  text-transform: none;
  white-space: nowrap;
}

.count-unit {
  display: block;
  color: var(--color-text-muted);
  font-size: 0.68rem;
  white-space: nowrap;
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
