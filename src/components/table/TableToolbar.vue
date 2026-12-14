<script setup>
import { Download } from 'lucide-vue-next'

defineProps({
  variant: {
    type: String,
    default: 'table',
    validator: (value) => ['table', 'sequencing'].includes(value),
  },
  exportDisabled: { type: Boolean, default: false },
  exportTitle: { type: String, default: '' },
  optionsOpen: { type: Boolean, default: false },
})

const emit = defineEmits(['export'])
</script>

<template>
  <header
    class="table-toolbar"
    :class="[`table-toolbar--${variant}`, { 'table-toolbar--options-open': optionsOpen }]"
  >
    <div class="table-toolbar__leading">
      <slot name="leading" />
    </div>
    <div class="table-toolbar__actions">
      <slot name="before-export" />
      <button
        type="button"
        class="table-toolbar__export export"
        :disabled="exportDisabled"
        :title="exportTitle || undefined"
        @click="emit('export')"
      >
        <Download :size="16" aria-hidden="true" />Export CSV
      </button>
      <slot name="after-export" />
    </div>
  </header>
</template>

<style scoped>
.table-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  background: var(--color-bg-primary);
  border-bottom: 1px solid var(--color-border);
}

.table-toolbar--table {
  gap: 8px 16px;
  padding: 12px 16px;
}

.table-toolbar--sequencing {
  gap: 12px;
  padding: 12px 18px;
}

.table-toolbar__leading {
  display: flex;
  align-items: center;
  gap: 16px;
}

.table-toolbar--table .table-toolbar__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 8px 12px;
  position: relative;
}

.table-toolbar--sequencing .table-toolbar__actions {
  display: contents;
}

.table-toolbar__export {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  color: var(--color-text-secondary);
  font-size: 0.8rem;
  font-family: inherit;
  padding: 6px 12px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.table-toolbar__export:hover:not(:disabled) {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
}

.table-toolbar__export:disabled {
  color: var(--color-text-secondary);
  background: transparent;
  opacity: 0.55;
  cursor: default;
}

.table-toolbar--sequencing .table-toolbar__export {
  font-size: 0.825rem;
  padding: 7px 10px;
  color: inherit;
  border-color: var(--color-border-control);
  border-radius: 7px;
}

.table-toolbar--sequencing .table-toolbar__export:disabled {
  opacity: 1;
}

@media (max-width: 768px) {
  .table-toolbar--table {
    position: relative;
    gap: 8px;
    padding: 8px 12px;
  }

  .table-toolbar--table .table-toolbar__leading {
    flex: 1 1 auto;
    min-width: 0;
    flex-wrap: wrap;
    gap: 2px 10px;
    order: 0;
  }

  .table-toolbar--table .table-toolbar__actions {
    display: contents;
  }

  .table-toolbar--table .table-toolbar__export {
    order: 5;
    display: none;
    min-height: 44px;
  }

  .table-toolbar--table.table-toolbar--options-open .table-toolbar__export {
    display: inline-flex;
  }

  .table-toolbar--sequencing {
    gap: 4px;
    padding: 4px 12px 10px;
  }

  .table-toolbar--sequencing .table-toolbar__export {
    min-height: 44px;
  }
}
</style>
