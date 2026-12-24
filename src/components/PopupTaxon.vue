<script setup>
// The name on a record's popup card, and the lists that change it, folded away until asked for.
import { computed } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import { subspeciesEpithet } from '../utils/popupFacts'

const props = defineProps({
  species: String,
  subspecies: String,
  speciesList: { type: Array, required: true }, // [{ species, count }]
  subspeciesList: { type: Array, required: true }, // [{ name, count }]
})
const emit = defineEmits(['species', 'subspecies', 'toggle'])

const epithet = computed(() => subspeciesEpithet(props.subspecies, props.species))
const choices = computed(() => [
  props.speciesList.length > 1 && {
    label: 'Species', value: props.species, event: 'species',
    options: props.speciesList.map(({ species, count }) => ({ value: species, label: species, count })),
  },
  props.subspeciesList.length > 1 && {
    label: 'Subspecies', value: props.subspecies, event: 'subspecies',
    options: props.subspeciesList.map(({ name, count }) => ({ value: name, label: subspeciesEpithet(name, props.species) ?? 'Not identified', count })),
  },
].filter(Boolean))
</script>

<template>
  <div class="taxon">
    <h2>{{ species }}</h2>
    <div v-if="epithet" class="subspecies">subsp. <i>{{ epithet }}</i></div>
    <details v-if="choices.length" class="taxon-switch" @toggle="emit('toggle')">
      <summary><ChevronRight :size="14" aria-hidden="true" />Change {{ choices[0].label.toLowerCase() }}</summary>
      <label v-for="choice in choices" :key="choice.label">
        {{ choice.label }}
        <select class="taxonomy-select" :value="choice.value" @change="emit(choice.event, $event.target.value)">
          <option v-for="option in choice.options" :key="option.value" :value="option.value">{{ option.label }} ({{ option.count.toLocaleString() }})</option>
        </select>
      </label>
    </details>
  </div>
</template>

<style scoped>
h2 { margin: 0; font-size: 18px; font-weight: 700; font-style: italic; line-height: 1.25; overflow-wrap: anywhere; }
.subspecies { font-size: 14px; color: var(--color-text-secondary); overflow-wrap: anywhere; }
.taxon-switch { margin-top: 2px; }
summary { display: inline-flex; align-items: center; gap: 2px; margin-left: -4px; padding: 2px 6px 2px 2px; border-radius: 6px; color: var(--color-accent-text); font-weight: 600; list-style: none; cursor: pointer; }
summary::-webkit-details-marker { display: none; }
summary:hover { background: var(--color-bg-tertiary); }
summary:focus-visible, select:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
summary svg { transition: transform 0.15s; }
[open] summary svg { transform: rotate(90deg); }
label { display: grid; grid-template-columns: 76px minmax(0, 1fr); align-items: center; gap: 8px; margin-top: 6px; color: var(--color-text-muted); }
select { width: 100%; min-height: 34px; padding: 4px 8px; border: 1px solid var(--color-border-control); border-radius: 8px; background: var(--color-bg-secondary); color: var(--color-text-primary); font: inherit; font-size: 14px; font-style: italic; cursor: pointer; }
select:hover { border-color: var(--color-accent); }
@media (pointer: coarse), (max-width: 639px) {
  summary { min-height: 44px; }
  select { min-height: 44px; font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) { summary svg { transition: none; } }
</style>
