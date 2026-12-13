<script setup>
import { computed } from 'vue'
import { ChevronUp } from 'lucide-vue-next'

const props = defineProps({
  column: { type: Object, required: true },
  sortKey: [String, Number],
  direction: String,
  disabled: Boolean,
})
defineEmits(['sort'])
const sorted = computed(() => !props.disabled && props.column.key === props.sortKey)
</script>

<template>
  <th scope="col" :title="column.title" :class="{ sortable: !disabled, sorted }"
    :aria-sort="sorted ? (direction === 'desc' ? 'descending' : 'ascending') : undefined"
    @click="!disabled && $emit('sort', column.key)">
    <span v-if="disabled">{{ column.label }}</span>
    <button v-else type="button" class="th-content">
      <span>{{ column.label }}</span>
      <ChevronUp v-if="sorted" class="sort-icon" :class="{ desc: direction === 'desc' }"
        :size="14" aria-hidden="true" />
    </button>
    <slot />
  </th>
</template>

<style scoped>
.sortable { cursor: pointer; user-select: none; color: var(--color-text-secondary); }
.sortable:hover { color: var(--color-text-primary); }
.sortable.sorted { color: var(--color-accent-text); }
.th-content {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 4px;
  cursor: inherit;
  color: inherit;
  font: inherit;
  text-align: inherit;
  white-space: inherit;
  background: none;
  border: 0;
  padding: 0;
}
.sort-icon { flex: none; transition: transform .2s; }
.sort-icon.desc { transform: rotate(180deg); }
</style>
