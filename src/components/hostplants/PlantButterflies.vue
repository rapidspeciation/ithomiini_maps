<script setup>
import { computed, inject } from 'vue'
import { MapPin } from 'lucide-vue-next'
import { EVIDENCE_TIERS } from '../../utils/hostPlantTiers'
import { butterflyRows } from '../../utils/hostPlantGuide/guideModel'
import ButterflyRow from './ButterflyRow.vue'
import EvidenceTierBadge from './EvidenceTierBadge.vue'
import HostPlantThumb from './HostPlantThumb.vue'

/** Mode 2: the butterflies on one plant, genus or family. */
const props = defineProps({
  target: { type: Object, required: true },
  filters: { type: Object, required: true },
  genera: { type: Array, required: true },
})
const ownOnly = defineModel('ownOnly', { type: Boolean, required: true })
const guide = inject('hostPlantGuide')
const text = computed(() => guide.text.value)

const rows = computed(() => butterflyRows(props.target, props.filters, ownOnly.value))
const tiers = computed(() => EVIDENCE_TIERS.map(({ key }) => ({ key, rows: rows.value.filter(row => row.tier === key) })).filter(tier => tier.rows.length))
const canSplit = computed(() => props.target.rank !== 'species' && props.target.own && props.target.hosts.length > 1)
const slug = computed(() => guide.mapSlug(props.target.own))
const parents = computed(() => [
  props.target.rank !== 'family' && ['family', props.target.family],
  props.target.rank === 'species' && ['genus', props.target.genus],
].filter(Boolean))
const everyTier = EVIDENCE_TIERS.map(tier => tier.key)
const hidden = computed(() => (rows.value.length ? 0 : butterflyRows(props.target, { ...props.filters, tiers: everyTier }, ownOnly.value).length))
</script>

<template>
  <div class="genera" role="group" :aria-label="text.quickGenera">
    <button v-for="genus in genera" :key="genus.key" type="button" :data-genus="genus.name" :aria-pressed="genus.key === target.key" @click="guide.goPlant(genus.key)"><i>{{ genus.name }}</i></button>
  </div>
  <header class="taxon-head">
    <HostPlantThumb :key="target.key" :photo="target.photo" :name="target.name" class="head-thumb" />
    <div class="names">
      <h2 tabindex="-1" data-result-title data-text><component :is="target.rank === 'family' ? 'span' : 'i'">{{ target.name }}</component></h2>
      <p>
        <span class="tag">{{ text.rankName[target.rank] }}</span> <strong>{{ text.butterflies(rows.length) }}</strong>
        <span v-if="parents.length" class="old">
          <button v-for="[rank, name] in parents" :key="rank" type="button" class="text-button" :data-parent="rank" @click="guide.goPlant(`${rank}:${name}`)"><component :is="rank === 'genus' ? 'i' : 'span'">{{ name }}</component></button>
        </span>
      </p>
      <p v-if="target.synonyms.length">{{ text.alsoAs(target.synonyms.join(', ')) }}</p>
      <div v-if="canSplit || slug" class="head-actions">
        <div v-if="canSplit" class="segments" role="group" :aria-label="text.records">
          <button type="button" data-rollup="all" :aria-pressed="!ownOnly" @click="ownOnly = false">{{ text.whole(target.name) }}</button>
          <button type="button" data-rollup="own" :aria-pressed="ownOnly" @click="ownOnly = true">{{ text.only[target.rank] }}</button>
        </div>
        <button v-if="slug" type="button" class="box-button show-map" :aria-label="text.plantOnMap(target.name)" @click="guide.showPlantOnMap(slug)"><MapPin :size="16" aria-hidden="true" />{{ text.map }}</button>
      </div>
    </div>
  </header>
  <section v-for="tier in tiers" :key="tier.key" class="tier-group" :data-tier-group="tier.key">
    <h3><EvidenceTierBadge :tier="tier.key" :locale="guide.locale.value" />{{ text.butterflies(tier.rows.length) }}</h3>
    <div class="cards">
      <ButterflyRow v-for="row in tier.rows" :key="`${target.key} ${row.butterfly.id}`" :row="row" :show-hosts="target.hosts.length > 1 && !ownOnly" />
    </div>
  </section>
  <div v-if="!rows.length" class="empty">
    <p>{{ hidden ? text.hiddenRows(hidden) : text.noRows }}</p>
    <button v-if="hidden" type="button" class="box-button" @click="guide.setFilters({ tiers: everyTier })">{{ text.show }}</button>
    <button v-else type="button" class="box-button" @click="guide.resetFilters()">{{ text.clearFilters }}</button>
  </div>
</template>

<style scoped src="./guide-results.css"></style>
<style scoped>
.genera { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 11px; }
.genera button { min-height: 32px; padding: 3px 10px; border: 1px solid var(--color-border-control); border-radius: 999px; color: var(--color-text-primary); background: var(--color-bg-secondary); font-size: 13px; font-weight: 600; transition: border-color 0.15s, transform 0.1s; }
.genera button:hover { border-color: var(--color-accent-text); }
.genera button:active { transform: scale(0.97); }
.genera button[aria-pressed="true"], .segments button[aria-pressed="true"] { border-color: var(--color-accent-text); color: var(--color-on-accent); background: var(--color-accent); }
.taxon-head { align-items: flex-start; }
.head-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.segments { display: inline-flex; border: 1px solid var(--color-border-control); border-radius: 9px; overflow: hidden; }
.segments button { min-height: 34px; padding: 4px 11px; border: 0; color: var(--color-text-primary); background: var(--color-bg-secondary); font-size: 13px; font-weight: 600; }
.segments button:focus-visible { outline-offset: -3px; }
.tier-group + .tier-group { margin-top: 16px; }
h3 { display: flex; align-items: center; gap: 9px; margin: 0 0 8px; color: var(--color-text-secondary); font-size: 13px; font-weight: 600; }
.cards { grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr)); }
@media (max-width: 768px), (pointer: coarse) { .genera button, .segments button { min-height: 44px; } }
@media (max-width: 768px) { .genera { gap: 5px; } .genera button { padding: 3px 7px; } .head-thumb { width: 96px; } .head-thumb :deep(.frame) { height: 96px; } .head-thumb :deep(.count svg) { display: none; } }
</style>
