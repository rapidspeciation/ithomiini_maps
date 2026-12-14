<script setup>
defineProps({
  mode: {
    type: String,
    default: 'paged',
    validator: (value) => ['paged', 'incremental'].includes(value),
  },
  currentPage: { type: Number, default: 1 },
  totalPages: { type: Number, default: 0 },
  visiblePages: { type: Array, default: () => [] },
  remaining: { type: Number, default: 0 },
  itemLabel: { type: String, default: 'rows' },
})

const emit = defineEmits(['update:currentPage', 'show-more'])
</script>

<template>
  <button
    v-if="mode === 'incremental' && remaining > 0"
    type="button"
    class="show-more-btn"
    @click="emit('show-more')"
  >
    Show more {{ itemLabel }} ({{ remaining }} left)
  </button>

  <nav v-else-if="mode === 'paged' && totalPages > 1" class="pagination" aria-label="Pagination">
    <button
      type="button"
      class="page-btn"
      aria-label="First page"
      :disabled="currentPage === 1"
      @click="emit('update:currentPage', 1)"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="m11 17-5-5 5-5" />
        <path d="m18 17-5-5 5-5" />
      </svg>
    </button>

    <button
      type="button"
      class="page-btn"
      aria-label="Previous page"
      :disabled="currentPage === 1"
      @click="emit('update:currentPage', currentPage - 1)"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="m15 18-6-6 6-6" />
      </svg>
    </button>

    <template v-for="(page, index) in visiblePages" :key="`${page}-${index}`">
      <span v-if="page === '...'" class="page-ellipsis">...</span>
      <button
        v-else
        type="button"
        class="page-btn page-number"
        :class="{ active: page === currentPage }"
        :aria-current="page === currentPage ? 'page' : undefined"
        @click="emit('update:currentPage', page)"
      >
        {{ page }}
      </button>
    </template>

    <button
      type="button"
      class="page-btn"
      aria-label="Next page"
      :disabled="currentPage === totalPages"
      @click="emit('update:currentPage', currentPage + 1)"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="m9 18 6-6-6-6" />
      </svg>
    </button>

    <button
      type="button"
      class="page-btn"
      aria-label="Last page"
      :disabled="currentPage === totalPages"
      @click="emit('update:currentPage', totalPages)"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="m13 17 5-5-5-5" />
        <path d="m6 17 5-5-5-5" />
      </svg>
    </button>
  </nav>
</template>

<style scoped>
.show-more-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 12px 0 0;
  border: 0;
  background: none;
  color: var(--color-accent-text);
  font: inherit;
  text-align: left;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
  transition: background 0.15s;
}

.show-more-btn:hover {
  opacity: 0.85;
}

.pagination {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 4px;
  padding: 12px 16px;
  background: var(--color-bg-primary);
  border-top: 1px solid var(--color-border);
}

.page-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 32px;
  height: 32px;
  padding: 0 8px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 4px;
  color: var(--color-text-secondary);
  font-size: 0.8rem;
  cursor: pointer;
  transition: all 0.2s;
}

.page-btn:hover:not(:disabled) {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
}

.page-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.page-btn.active {
  background: var(--color-accent);
  color: var(--color-on-accent);
  border-color: var(--color-accent);
}

.page-btn svg {
  width: 14px;
  height: 14px;
}

.page-ellipsis {
  padding: 0 8px;
  color: var(--color-text-muted);
}

@media (max-width: 768px) {
  .show-more-btn {
    min-height: 44px;
  }
}
</style>
