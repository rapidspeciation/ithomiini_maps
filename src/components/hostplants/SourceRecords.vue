<script setup>
import { computed, inject } from 'vue'
import { BadgeCheck, ExternalLink } from 'lucide-vue-next'
import { describeRecord } from '../../utils/hostPlantGuide/guideModel'
import { placeName } from '../../utils/hostPlantGuide/guideText'
import EvidenceTierBadge from './EvidenceTierBadge.vue'

/** Every source behind a host, one box each, with its link, quote and page. */
const props = defineProps({
  records: { type: Array, required: true },
  showPlant: { type: Boolean, default: false },
})
const guide = inject('hostPlantGuide')
const text = computed(() => guide.text.value)
const locale = computed(() => guide.locale.value)

const items = computed(() => props.records.map(record => {
  const found = describeRecord(guide.core(), record)
  const facts = [
    ['place', found.place && placeName(found.place, locale.value)],
    ['captive', found.captive && text.value.captive],
    ['stage', found.stage && (text.value.stages[found.stage] || found.stage)],
    ['page', found.page !== found.verified?.page && found.page],
    ['reference', found.reference],
    ['plantAs', found.plantAs],
    ['butterflyAs', found.butterflyAs],
  ].filter(([, value]) => value)
  return { ...found, facts, plant: record.host.name, rank: record.host.rank }
}))
</script>

<template>
  <ul class="sources" data-text>
    <li v-for="item in items" :key="item.id" class="source">
      <p class="head">
        <component :is="item.source.url ? 'a' : 'span'" class="label" :href="item.source.url" :target="item.source.url && '_blank'" rel="noopener noreferrer" :title="item.source.citation">
          {{ item.source.label }}<ExternalLink v-if="item.source.url" :size="13" aria-hidden="true" />
        </component>
        <EvidenceTierBadge :tier="item.tier" :locale="locale" />
      </p>
      <p v-if="showPlant" class="plant"><component :is="item.rank === 'family' ? 'span' : 'i'">{{ item.plant }}</component></p>
      <p v-if="item.reason" lang="en" class="reason"><strong :lang="locale">{{ text.reason }}</strong>{{ item.reason }}</p>
      <p v-else-if="item.note" lang="en">{{ item.note }}</p>
      <template v-for="(proof, kind) in { readIn: item.verified, corroborated: item.corroborating }" :key="kind">
        <div v-if="proof" class="proof" :class="kind">
          <strong><BadgeCheck :size="14" aria-hidden="true" />{{ text[kind] }}<small v-if="proof.page" lang="en">{{ proof.page }}</small></strong>
          <blockquote v-if="proof.quote" lang="en">{{ proof.quote }}</blockquote>
          <component :is="proof.url ? 'a' : 'span'" v-if="proof.citation || proof.url" class="citation" :href="proof.url" :target="proof.url && '_blank'" rel="noopener noreferrer">{{ proof.citation || proof.url }}</component>
        </div>
      </template>
      <dl v-if="item.facts.length">
        <div v-for="[key, value] in item.facts" :key="key"><dt>{{ text.facts[key] }}</dt><dd>{{ value }}</dd></div>
      </dl>
      <p v-if="item.also.length" class="also">
        {{ text.also }}:
        <template v-for="(other, i) in item.also" :key="other.label"><template v-if="i">, </template><component :is="other.url ? 'a' : 'span'" :href="other.url" :target="other.url && '_blank'" rel="noopener noreferrer" :title="other.citation">{{ other.label }}</component></template>
      </p>
    </li>
  </ul>
</template>

<style scoped>
.sources { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; cursor: auto; }
.source { display: grid; gap: 7px; min-width: 0; padding: 10px 12px; border: 1px solid var(--color-border-control); border-radius: 9px; background: var(--color-bg-primary); font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
p { margin: 0; }
.head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 10px; }
a { color: var(--color-accent-text); text-decoration: underline; text-underline-offset: 2px; }
a:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: 3px; }
.label { display: inline-flex; align-items: center; gap: 5px; font-size: 13.5px; font-weight: 650; }
.plant { font-weight: 600; }
.reason strong { display: block; color: var(--color-tier-verify); }
.proof { display: grid; gap: 4px; padding: 7px 0 0; border-top: 1px solid var(--color-border); }
.proof strong { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; color: var(--color-success-text); }
.proof small { color: var(--color-text-secondary); font-size: 12.5px; font-weight: 500; }
blockquote { margin: 0; padding-left: 10px; border-left: 3px solid var(--color-border-control); color: var(--color-text-secondary); font-style: italic; }
.citation { font-size: 12.5px; }
dl { display: flex; flex-wrap: wrap; gap: 3px 16px; margin: 0; padding-top: 7px; border-top: 1px solid var(--color-border); }
dl div { display: flex; flex-wrap: wrap; gap: 0 6px; min-width: 0; }
dt { color: var(--color-text-muted); }
dd { margin: 0; min-width: 0; font-weight: 550; }
.also { color: var(--color-text-secondary); }
@media (max-width: 768px), (pointer: coarse) { .label, .citation { min-height: 44px; align-items: center; display: inline-flex; } .also a { display: inline-block; padding-block: 12px; } }
</style>
