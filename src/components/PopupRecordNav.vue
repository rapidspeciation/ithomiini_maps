<script setup>
// The foot of a record's popup card: its ID on the left, the other records of this taxon here on the right.
// A museum specimen's ID is not spelled out (nor in tooltips or labels) until the copy button is used.
import { computed } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import RecordIdCopy from './RecordIdCopy.vue'

const props = defineProps({
  records: { type: Array, required: true },
  isSpecimen: Boolean,
})
const index = defineModel('index', { type: Number, required: true })

const at = computed(() => Math.min(index.value, props.records.length - 1))
const record = computed(() => props.records[at.value])
const noun = computed(() => (props.isSpecimen ? 'Specimen' : 'Record'))
// On a phone the ID and the stepper share one row; the stepper's label for screen readers keeps the noun.
const compact = useMediaQuery('(max-width: 639px)')
const total = computed(() => props.records.length.toLocaleString())
const idLabel = computed(() => {
  if (props.isSpecimen) return { label: 'Specimen ID', concealed: true }
  return /^\d+$/.test(record.value.id) ? { label: `GBIF ${record.value.id}` } : {}
})
</script>

<template>
  <footer class="record-nav">
    <RecordIdCopy :key="record.id" class="single-individual-id" :id="record.id" v-bind="idLabel" />
    <div v-if="records.length > 1" class="stepper" role="group" :aria-label="`${noun}s here`">
      <button type="button" :disabled="at === 0" :aria-label="`Previous ${noun.toLowerCase()}`" @click="index = at - 1"><ChevronLeft :size="16" aria-hidden="true" /></button>
      <select class="individual-select" :value="at" :aria-label="noun" @change="index = Number($event.target.value)">
        <option v-for="(item, i) in records" :key="item.id" :value="i">{{ compact ? '' : `${noun} ` }}{{ i + 1 }} of {{ total }}</option>
      </select>
      <button type="button" :disabled="at === records.length - 1" :aria-label="`Next ${noun.toLowerCase()}`" @click="index = at + 1"><ChevronRight :size="16" aria-hidden="true" /></button>
    </div>
  </footer>
</template>

<style scoped>
.record-nav { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--color-border); }
.single-individual-id { width: auto; max-width: 100%; min-height: 30px; padding: 4px 8px; border: 1px solid var(--color-border-control); border-radius: 8px; background: var(--color-bg-secondary); color: var(--color-text-primary); font-size: 13px; font-variant-numeric: tabular-nums; }
.stepper { display: flex; margin-left: auto; border: 1px solid var(--color-border-control); border-radius: 8px; background: var(--color-bg-secondary); }
.stepper button, .stepper select { min-height: 28px; border: 0; background: transparent; color: var(--color-text-primary); font: inherit; cursor: pointer; }
.stepper button { display: grid; place-items: center; width: 30px; border-radius: 7px; }
.stepper button:hover:not(:disabled) { background: var(--color-bg-tertiary); color: var(--color-accent-text); }
.stepper button:active:not(:disabled) { transform: translateY(1px); }
.stepper button:disabled { color: var(--color-text-muted); cursor: default; opacity: 0.55; }
.stepper select { appearance: none; padding: 0 4px; text-align: center; text-align-last: center; font-variant-numeric: tabular-nums; }
.stepper select:hover { text-decoration: underline; }
.stepper button:focus-visible, .stepper select:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 1px; }
@media (pointer: coarse), (max-width: 639px) {
  .single-individual-id, .stepper button, .stepper select { min-height: 44px; }
  .stepper button { width: 44px; }
  .stepper select { font-size: 16px; }
}
</style>
