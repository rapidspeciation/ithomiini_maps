<script setup>
import { computed } from 'vue'
import { ChevronDown, X } from 'lucide-vue-next'
import { EVIDENCE_TIERS, LOCALITY_SCOPES, tierClass } from '../../utils/hostPlantTiers'
import { RANKS } from '../../utils/hostPlantGuide/guideModel'
import { placeName } from '../../utils/hostPlantGuide/guideText'

const props = defineProps({
  text: { type: Object, required: true },
  locale: { type: String, required: true },
  filters: { type: Object, required: true },
  tierCounts: { type: Object, required: true },
  tribes: { type: Array, required: true },
  countries: { type: Array, required: true },
  showRank: { type: Boolean, default: false },
  changed: { type: Number, default: 0 },
})
const emit = defineEmits(['change', 'reset'])

const selects = computed(() => [
  { key: 'tribe', options: props.tribes.map(name => [name, name]) },
  { key: 'country', options: props.countries.map(name => [name, placeName(name, props.locale)]).sort((a, b) => a[1].localeCompare(b[1], props.locale)) },
  ...(props.showRank ? [{ key: 'rank', options: RANKS.map(rank => [rank, props.text.ranks[rank]]) }] : []),
  { key: 'scope', label: 'place', options: LOCALITY_SCOPES.map(scope => [scope.key, scope[props.locale]]) },
])
const toggle = key => emit('change', {
  tiers: props.filters.tiers.includes(key) ? props.filters.tiers.filter(tier => tier !== key) : [...props.filters.tiers, key],
})
</script>

<template>
  <div class="filters">
    <div class="tiers" role="group" :aria-label="text.evidence">
      <button v-for="tier in EVIDENCE_TIERS" :key="tier.key" type="button" class="tier" :class="tierClass(tier.key)" :data-tier="tier.key"
        :aria-pressed="filters.tiers.includes(tier.key)" :title="`${tier[locale]}. ${tier[`${locale}Hint`]}`" @click="toggle(tier.key)">
        <i aria-hidden="true" />{{ tier[`${locale}Short`] || tier[locale] }}<b>{{ tierCounts[tier.key] || 0 }}</b>
      </button>
    </div>
    <div class="selects">
      <label v-for="select in selects" :key="select.key" :class="{ set: filters[select.key] }">
        <span>{{ text[select.label || select.key] }}</span>
        <select :data-filter="select.key" :value="filters[select.key]" @change="emit('change', { [select.key]: $event.target.value })">
          <option value="">{{ text.all }}</option>
          <option v-for="[value, name] in select.options" :key="value" :value="value">{{ name }}</option>
        </select>
        <ChevronDown :size="15" aria-hidden="true" />
      </label>
      <button v-if="changed" type="button" class="reset" @click="emit('reset')"><X :size="15" aria-hidden="true" />{{ text.clearFilters }}</button>
    </div>
  </div>
</template>

<style scoped>
.filters { display: grid; gap: 8px; padding: 9px 14px; border-bottom: 1px solid var(--color-border); background: var(--color-bg-primary); }
.tiers, .selects { display: flex; flex-wrap: wrap; gap: 6px; }
button { cursor: pointer; }
.tier { display: inline-flex; align-items: center; gap: 5px; min-height: 30px; padding: 3px 7px; border: 1px solid var(--color-border-control); border-radius: 999px; color: var(--color-text-secondary); background: transparent; font-size: 12px; font-weight: 600; transition: background 0.15s, transform 0.1s; }
.tier i { width: 9px; height: 9px; border: 2px solid var(--tier-color); border-radius: 50%; }
.tier b { font-variant-numeric: tabular-nums; }
.tier[aria-pressed="true"] { border-color: var(--tier-color); color: var(--tier-color); background: var(--tier-fill); }
.tier[aria-pressed="true"] i { background: var(--tier-color); }
.tier:hover { border-color: var(--tier-color); }
.tier:active { transform: scale(0.97); }
label { position: relative; display: inline-flex; align-items: center; gap: 6px; min-width: 0; min-height: 32px; padding-left: 10px; border: 1px solid var(--color-border-control); border-radius: 8px; color: var(--color-text-secondary); background: var(--color-bg-secondary); font-size: 12.5px; }
label.set { border-color: var(--color-accent-text); box-shadow: inset 0 0 0 1px var(--color-accent-text); }
label > span { flex: none; }
label svg { position: absolute; right: 8px; pointer-events: none; }
select { min-width: 0; max-width: 190px; height: 30px; padding: 0 27px 0 2px; border: 0; border-radius: 7px; color: var(--color-text-primary); background: var(--color-bg-secondary); font-size: 12.5px; font-weight: 600; appearance: none; text-overflow: ellipsis; cursor: pointer; }
.reset { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; padding: 0 9px; border: 0; color: var(--color-accent-text); background: none; font-size: 12.5px; font-weight: 600; }
.reset:hover { text-decoration: underline; }
:is(button, select):focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
@media (max-width: 768px) {
  .filters { max-height: 60dvh; padding: 8px 10px; overflow-y: auto; }
  .tier, label, select, .reset { min-height: 44px; }
  .selects { display: grid; grid-template-columns: minmax(0, 1fr); }
  select { flex: 1; max-width: none; text-align: right; }
}
</style>
