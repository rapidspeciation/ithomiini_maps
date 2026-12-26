<script setup>
import { computed } from 'vue'
import { evidenceTier, tierClass } from '../../utils/hostPlantTiers'

const props = defineProps({
  tier: { type: String, required: true },
  locale: { type: String, default: 'en' },
})
const info = computed(() => evidenceTier(props.tier))
</script>

<template>
  <span class="tier-badge" :class="tierClass(tier)" :title="info[`${locale}Hint`]">{{ info[locale] }}</span>
</template>

<style scoped>
.tier-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border: 1px solid color-mix(in srgb, var(--tier-color) 45%, transparent);
  border-radius: 999px;
  color: var(--tier-color);
  background: var(--tier-fill);
  font-size: 12px;
  font-weight: 650;
  line-height: 1.45;
}
</style>
