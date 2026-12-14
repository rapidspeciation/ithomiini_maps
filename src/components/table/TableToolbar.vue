<script setup>
import { Download } from 'lucide-vue-next'

defineProps({
  variant: {
    type: String,
    default: 'table',
    validator: (value) => ['table', 'sequencing'].includes(value),
  },
  showExport: { type: Boolean, default: true },
  exportDisabled: { type: Boolean, default: false },
  exportTitle: { type: String, default: '' },
  optionsOpen: { type: Boolean, default: false },
})

const emit = defineEmits(['export'])
</script>

<template>
  <header v-if="variant === 'sequencing'" class="toolbar">
    <slot name="leading" />
    <slot name="before-export" />
    <button
      v-if="showExport"
      type="button"
      class="export"
      :disabled="exportDisabled"
      :title="exportTitle || undefined"
      @click="emit('export')"
    >
      <Download :size="16" aria-hidden="true" />Export CSV
    </button>
    <slot name="after-export" />
  </header>

  <div v-else class="table-header" :class="{ 'table-header--options-open': optionsOpen }">
    <div class="header-left">
      <slot name="leading" />
    </div>
    <div class="header-right">
      <slot name="before-export" />
      <button
        v-if="showExport"
        type="button"
        class="table-export-btn table-secondary"
        :disabled="exportDisabled"
        :title="exportTitle || undefined"
        @click="emit('export')"
      >
        <Download :size="16" aria-hidden="true" />
        Export CSV
      </button>
      <slot name="after-export" />
    </div>
  </div>
</template>

<style scoped>
/* Table tab header bar */
.table-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px 16px;
  padding: 12px 16px;
  background: var(--color-bg-primary);
  border-bottom: 1px solid var(--color-border);
}

.header-left {
  display: flex;
  align-items: center;
  gap: 16px;
}

.header-right {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 8px 12px;
  position: relative;
}

.table-export-btn {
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

.table-export-btn:hover:not(:disabled) {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
}

.table-export-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

/* Sequencing tab header bar */
.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: space-between;
  padding: 12px 18px;
  background: var(--color-bg-primary);
  border-bottom: 1px solid var(--color-border);
}

.toolbar :deep(.theme-toggle) {
  margin-left: auto;
}

.export {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: .825rem;
  padding: 7px 10px;
  color: inherit;
  font-family: inherit;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border-control);
  border-radius: 7px;
  cursor: pointer;
  transition: background .15s;
}

.export:hover {
  background: var(--color-bg-hover);
}

.export:disabled {
  color: var(--color-text-secondary);
  background: transparent;
  cursor: default;
}

@media (max-width: 768px) {
  .table-header {
    position: relative;
    gap: 8px;
    padding: 8px 12px;
  }

  .header-right {
    display: contents;
  }

  .header-left {
    flex: 1 1 auto;
    min-width: 0;
    flex-wrap: wrap;
    gap: 2px 10px;
    order: 0;
  }

  .header-left :deep(.page-info) {
    display: none;
  }

  .header-right :deep(> .column-filter-toggle:not(.table-secondary)) {
    order: 1;
    padding: 6px 10px;
  }

  .header-right :deep(.table-options-toggle) {
    order: 2;
    display: flex;
  }

  .header-right :deep(.view-mode-toggle) {
    order: 3;
    flex: 1 1 100%;
  }

  .header-right :deep(.view-mode-toggle button) {
    flex: 1 1 0;
  }

  .table-export-btn.table-secondary,
  .header-right :deep(.table-secondary) {
    order: 5;
    display: none;
  }

  .table-header--options-open .table-export-btn.table-secondary,
  .table-header--options-open .header-right :deep(.table-secondary) {
    display: flex;
  }

  .table-export-btn,
  .header-right :deep(> button),
  .header-right :deep(> select),
  .header-right :deep(.view-mode-toggle button),
  .header-right :deep(.table-mode-toggle) {
    min-height: 44px;
  }

  .header-right :deep(.table-mode-toggle) {
    width: 44px;
  }

  .toolbar {
    gap: 4px;
    padding: 4px 12px 10px;
  }

  .toolbar :deep(.theme-toggle) {
    min-height: 44px;
    min-width: 44px;
  }

  .toolbar :deep(.switch) {
    width: 100%;
  }

  .export {
    min-height: 44px;
  }
}
</style>
