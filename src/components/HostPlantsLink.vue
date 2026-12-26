<script setup>
import { computed, inject } from 'vue'
import { Leaf } from 'lucide-vue-next'
import { useHostPlantStore } from '../stores/hostPlants'

/** Opens a butterfly in the host-plant view. Nothing is shown for a butterfly without host records. */
const props = defineProps({
  butterfly: { type: String, default: '' },
  iconOnly: { type: Boolean, default: false },
})
const openHostPlants = inject('openHostPlants', null)
const hostPlants = openHostPlants ? useHostPlantStore() : null
hostPlants?.loadHostCounts()

const count = computed(() => hostPlants?.hostCounts.get(props.butterfly) || 0)
const label = computed(() => `${count.value} host ${count.value === 1 ? 'plant' : 'plants'} of ${props.butterfly}`)
</script>

<template>
  <button v-if="count" type="button" class="host-plants-link" :class="{ 'icon-only': iconOnly }"
    :aria-label="label" :title="label" @click.stop="openHostPlants(butterfly)">
    <Leaf :size="14" aria-hidden="true" /><template v-if="!iconOnly">Host plants ({{ count }})</template>
  </button>
</template>

<style scoped>
.host-plants-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 4px 10px;
  border: 1px solid var(--color-border-control);
  border-radius: 6px;
  color: var(--color-accent-text);
  background: var(--color-bg-secondary);
  font-size: 12px;
  font-weight: 600;
  vertical-align: middle;
  cursor: pointer;
  transition: border-color 0.15s, transform 0.1s;
}
.host-plants-link:hover { border-color: var(--color-accent-text); }
.host-plants-link:active { transform: translateY(1px); }
.host-plants-link:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
.icon-only { width: 28px; min-height: 28px; margin-left: 4px; padding: 0; }
@media (max-width: 768px), (pointer: coarse) {
  .host-plants-link { min-height: 44px; }
  .icon-only { width: 44px; }
}
</style>
