<script setup>
import { useHostPlantStore } from '../../stores/hostPlants'
import { useTableColumnFilters, useTableColumnResize } from '../../composables/useTableContext'
import {
  conciseList,
  hostDisplayTitle,
  hostLevelClass,
  hostPlantsByHostIdLevel,
} from '../../utils/hostPlantTable'
import HostPlantsLink from '../HostPlantsLink.vue'
import SortableHeaderCell from '../SortableHeaderCell.vue'

defineProps({
  rows: { type: Array, required: true },
  columns: { type: Array, required: true },
  visibleColumns: { type: Object, required: true },
  expanded: { type: Object, required: true },
  showColumnFilters: { type: Boolean, default: false },
  sortKey: { type: String, default: 'butterfly' },
  sortDirection: { type: String, default: 'asc' },
})

const emit = defineEmits(['sort', 'toggle-expand'])

const hostPlantStore = useHostPlantStore()
const { colStyle, startColResize } = useTableColumnResize()
const { columnFilters, setFilter } = useTableColumnFilters()
</script>

<template>
  <table class="data-table host-plant-table">
    <thead>
      <tr>
        <SortableHeaderCell
          v-for="col in columns"
          :key="col.key"
          :column="col"
          :style="colStyle('hostButterfly', col)"
          :sort-key="sortKey"
          :direction="sortDirection"
          @sort="emit('sort', $event)"
        >
          <span class="col-resize-handle" @mousedown.stop.prevent="startColResize($event, 'hostButterfly', col.key)" @click.stop></span>
        </SortableHeaderCell>
      </tr>
      <tr v-if="showColumnFilters" class="filter-row">
        <th v-for="col in columns" :key="'f-' + col.key" class="filter-cell">
          <input
            v-if="col.key === 'butterfly'"
            type="text"
            class="column-filter-input"
            placeholder="Filter butterfly, host, family, source..."
            :value="columnFilters.hostplants ?? ''"
            @input="setFilter('hostplants', $event.target.value)"
          />
        </th>
      </tr>
    </thead>
    <tbody>
      <template v-for="row in rows" :key="row.butterfly">
        <tr class="host-butterfly-row">
          <td class="cell-species">
            <button
              type="button"
              class="row-expand-btn"
              :class="{ active: expanded.has(row.butterfly) }"
              :aria-expanded="expanded.has(row.butterfly)"
              @click="emit('toggle-expand', row.butterfly)"
              :title="expanded.has(row.butterfly) ? 'Collapse host plants' : 'Show all host plants'"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
            <em>{{ row.butterfly }}</em>
            <HostPlantsLink :butterfly="row.butterfly" icon-only />
          </td>
          <td v-if="visibleColumns.host_count" class="cell-host-plants">
            <div class="host-chip-list compact">
              <span
                v-for="plant in row.hostPlants.slice(0, 8)"
                :key="plant.id"
                class="host-chip"
                :class="[hostLevelClass(plant.host_id_level), { overlapping: plant.overlap }]"
                :title="hostDisplayTitle(plant)"
              >
                <span class="host-chip-names" :class="{ 'has-accepted-name': plant.accepted_name }">
                  <em class="reported-name">{{ plant.name }}</em>
                  <span v-if="plant.accepted_name" class="accepted-name">→ <em>{{ plant.accepted_name }}</em></span>
                </span>
                <span v-if="plant.gbif_records > 0" class="chip-count">{{ plant.gbif_records.toLocaleString() }}</span>
              </span>
              <button
                v-if="row.hostPlants.length > 8"
                type="button"
                class="host-chip more"
                @click="emit('toggle-expand', row.butterfly)"
              >
                +{{ row.hostPlants.length - 8 }} more
              </button>
            </div>
          </td>
          <td v-if="visibleColumns.species" class="cell-records"><span class="confidence-pill species">{{ row.counts.species }}</span></td>
          <td v-if="visibleColumns.genus" class="cell-records"><span class="confidence-pill genus">{{ row.counts.genus }}</span></td>
          <td v-if="visibleColumns.family" class="cell-records"><span class="confidence-pill family">{{ row.counts.family }}</span></td>
          <td v-if="visibleColumns.families">{{ conciseList(row.families, 3) }}</td>
          <td v-if="visibleColumns.occurrence_backed_count" class="cell-records">{{ row.occurrence_backed_count }}</td>
          <td v-if="visibleColumns.sources">
            <span class="source-list compact-source-list">
              <template v-for="source in row.sourceLinks.slice(0, 2)" :key="`${source.label}|${source.url}`">
                <a
                  v-if="source.url"
                  :href="source.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="source-link"
                >{{ source.label }}</a>
                <span v-else>{{ source.label }}</span>
              </template>
              <span v-if="row.sourceLinks.length > 2" class="text-muted">+{{ row.sourceLinks.length - 2 }} more</span>
            </span>
          </td>
        </tr>
        <tr v-if="expanded.has(row.butterfly)" class="host-expanded-row">
          <td :colspan="columns.length">
            <div class="host-expanded-content">
              <p v-if="row.consolidation" class="host-consolidation">{{ row.consolidation }}</p>
              <p v-if="row.hides_stronger_genus_record" class="host-consolidation">
                Stronger evidence at genus level is available in All source records.
              </p>
              <div class="host-expanded-panel">
                <div
                  v-for="level in hostPlantStore.hostIdLevels"
                  :key="level.key"
                  class="host-confidence-block"
                >
                  <div class="host-confidence-heading">
                    <span class="confidence-pill" :class="level.key">
                      {{ level.label }}
                    </span>
                    <span>{{ row.counts[level.key] }} {{ row.counts[level.key] === 1 ? 'taxon' : 'taxa' }}</span>
                  </div>
                  <div class="host-chip-list expanded">
                    <span
                      v-for="plant in hostPlantsByHostIdLevel(row.hostPlants)[level.key]"
                      :key="plant.id"
                      class="host-chip"
                      :class="[hostLevelClass(plant.host_id_level), { overlapping: plant.overlap }]"
                      :title="hostDisplayTitle(plant)"
                    >
                      <span class="host-chip-names" :class="{ 'has-accepted-name': plant.accepted_name }">
                        <em class="reported-name">{{ plant.name }}</em>
                        <span v-if="plant.accepted_name" class="accepted-name">→ <em>{{ plant.accepted_name }}</em></span>
                      </span>
                      <span v-if="plant.gbif_records > 0" class="chip-count">{{ plant.gbif_records.toLocaleString() }}</span>
                    </span>
                    <span v-if="row.counts[level.key] === 0" class="text-muted">—</span>
                  </div>
                </div>
              </div>
            </div>
          </td>
        </tr>
      </template>
      <tr v-if="rows.length === 0">
        <td :colspan="columns.length" class="empty-state">
          <div class="empty-content">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <p>No host-plant records match the current selection</p>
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

.host-butterfly-row .cell-species {
  white-space: nowrap;
}

.host-butterfly-row .cell-species .row-expand-btn {
  margin-right: 8px;
  vertical-align: middle;
}

.host-butterfly-row .cell-species em {
  vertical-align: middle;
}

.row-expand-btn {
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--color-border);
  border-radius: 5px;
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: all 0.2s;
  flex: 0 0 auto;
}

.row-expand-btn:hover,
.row-expand-btn.active {
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}

.row-expand-btn svg {
  width: 14px;
  height: 14px;
  transition: transform 0.2s;
}

.row-expand-btn.active svg {
  transform: rotate(90deg);
}

.cell-host-plants {
  min-width: 360px;
}

.host-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
}

.host-chip-list.compact {
  max-width: 520px;
}

.host-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  padding: 3px 7px;
  border-radius: 5px;
  border: 1px solid rgb(var(--color-text-primary-rgb) / 0.08);
  background: rgb(var(--color-text-primary-rgb) / 0.06);
  color: var(--color-text-primary);
  font-size: 0.74rem;
  line-height: 1.2;
  max-width: 280px;
  vertical-align: top;
}

.host-chip-names {
  display: grid;
  min-width: 0;
  row-gap: 1px;
}

.host-chip em,
.host-chip .reported-name,
.host-chip .accepted-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.host-chip .chip-count {
  flex: 0 0 auto;
  align-self: center;
}

.host-chip .reported-name {
  color: inherit;
}

.host-chip-names.has-accepted-name .reported-name {
  color: #b8bec8;
}

.host-chip .accepted-name {
  color: inherit;
  font-size: 0.74rem;
  font-weight: 700;
}

.host-chip .accepted-name em {
  color: inherit;
}

.host-chip.species,
.host-chip.high {
  background: rgb(var(--color-accent-rgb) / 0.14);
  border-color: rgb(var(--color-accent-rgb) / 0.28);
  color: #86efac;
}

.host-chip.genus,
.host-chip.medium {
  background: rgba(251, 191, 36, 0.12);
  border-color: rgba(251, 191, 36, 0.25);
  color: #fcd34d;
}

.host-chip.family,
.host-chip.low,
.host-chip.needs-check {
  background: rgba(251, 113, 133, 0.12);
  border-color: rgba(251, 113, 133, 0.25);
  color: #fda4af;
}

.host-chip.overlapping {
  border-style: dashed;
  border-color: currentColor;
}

.host-consolidation {
  margin: 0 0 8px;
  color: var(--color-text-secondary);
  font-size: 0.74rem;
}

.host-chip.more {
  cursor: pointer;
  color: #60a5fa;
}

.chip-count {
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.18);
  color: inherit;
  font-size: 0.64rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

[data-mode="light"] .chip-count {
  background: rgba(15, 23, 42, 0.16);
  color: inherit;
}

.host-expanded-row td {
  background: rgba(0, 0, 0, 0.12);
  padding: 8px 14px;
}

/* The table is wider than the screen: keep the drawer inside the part that shows (.table-wrapper). */
.host-expanded-content {
  position: sticky;
  left: 14px;
  width: calc(100cqi - 28px);
}

.host-expanded-panel {
  display: grid;
  gap: 8px;
  max-height: 320px;
  overflow-y: auto;
  padding-right: 4px;
}

.host-confidence-block {
  display: grid;
  grid-template-columns: 86px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
}

.host-confidence-heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--color-text-secondary);
  font-size: 0.72rem;
}

.compact-source-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  align-items: center;
}

/* Light-mode host chip contrast: keep fully global so scoped CSS cannot miss the html theme class. */
:global(html.light .host-chip.species),
:global(html.light .host-chip.high) {
  background: rgba(34, 197, 94, 0.18) !important;
  border-color: rgba(22, 163, 74, 0.42) !important;
  color: #166534 !important;
}

:global(html.light .host-chip.genus),
:global(html.light .host-chip.medium) {
  background: rgba(245, 158, 11, 0.18) !important;
  border-color: rgba(217, 119, 6, 0.46) !important;
  color: #92400e !important;
}

:global(html.light .host-chip.family),
:global(html.light .host-chip.low),
:global(html.light .host-chip.needs-check) {
  background: rgba(244, 63, 94, 0.16) !important;
  border-color: rgba(225, 29, 72, 0.42) !important;
  color: #9f1239 !important;
}

:global(html.light .host-chip.overlapping) {
  border-color: currentColor !important;
  border-color: color-mix(in srgb, currentColor 70%, black) !important; /* 6:1 on the grey drawer too */
}

:global(html.light .host-chip .reported-name),
:global(html.light .host-chip .accepted-name),
:global(html.light .host-chip .accepted-name em),
:global(html.light .host-chip .chip-count) {
  color: inherit !important;
}

:global(html.light .host-chip-names.has-accepted-name .reported-name) {
  color: #475569 !important;
}

@media (max-width: 768px) {
  .row-expand-btn,
  .host-chip.more {
    min-width: 44px;
    min-height: 44px;
    justify-content: center;
  }

  /* The larger button uses the cell's own padding, so the name keeps its room. */
  .host-butterfly-row .cell-species .row-expand-btn {
    margin: -4px 4px -4px -10px;
  }
}
</style>
