<script setup>
import { computed, inject, ref } from 'vue'
import { BadgeCheck, ChevronDown, MapPin } from 'lucide-vue-next'
import { tierClass } from '../../utils/hostPlantTiers'
import EvidenceTierBadge from './EvidenceTierBadge.vue'
import HostPlantThumb from './HostPlantThumb.vue'
import SourceRecords from './SourceRecords.vue'

/** One host plant of a butterfly, with all its sources in a drawer. */
const props = defineProps({ group: { type: Object, required: true } })
const guide = inject('hostPlantGuide')
const text = computed(() => guide.text.value)
const open = ref(false)

const host = computed(() => props.group.host)
const slug = computed(() => guide.mapSlug(host.value))
const labels = computed(() => guide.sourceLabels(props.group.records))
const confirmed = computed(() => props.group.records.some(record => record.entry.ce))
const butterflies = computed(() => guide.butterflyCount(host.value))

// Empty space on the card opens and closes it. Text can still be selected.
function onCard(event) {
  if (!event.target.closest('a, button, [data-text]')) open.value = !open.value
}
</script>

<template>
  <article class="host-card" :class="[tierClass(group.tier), { open }]" :data-host="host.name" @click="onCard">
    <HostPlantThumb :photo="host.photo" :name="host.name" />
    <div class="main">
      <h3 data-text><component :is="host.rank === 'family' ? 'span' : 'i'">{{ host.name }}</component></h3>
      <p class="meta" data-text>
        <span v-if="host.rank !== 'species'" class="rank">{{ text.ranks[host.rank] }}</span>
        <span v-if="host.rank !== 'family'">{{ host.family }}</span>
      </p>
      <p v-if="host.synonyms.length" class="meta" data-text>{{ text.alsoAs(host.synonyms.join(', ')) }}</p>
      <p class="badges">
        <EvidenceTierBadge :tier="group.tier" :locale="guide.locale.value" />
        <span v-if="confirmed" class="confirmed"><BadgeCheck :size="14" aria-hidden="true" />{{ text.corroborated }}</span>
      </p>
      <p class="labels" data-text>{{ labels.slice(0, 2).join(', ') }}<template v-if="labels.length > 2">{{ ' ' }}{{ text.more(labels.length - 2) }}</template></p>
    </div>
    <div class="actions">
      <button type="button" class="sources-toggle" :aria-expanded="open" @click="open = !open">{{ text.sources(labels.length) }}<ChevronDown :size="16" aria-hidden="true" /></button>
      <button type="button" class="used-by" :title="text.usedBy(host.name)" :aria-label="`${text.usedBy(host.name)} (${butterflies})`" @click="guide.goPlant(host.key)">{{ text.butterflies(butterflies) }}</button>
      <button v-if="slug" type="button" class="show-map" :aria-label="text.plantOnMap(host.name)" @click="guide.showPlantOnMap(slug)"><MapPin :size="15" aria-hidden="true" />{{ text.map }}</button>
    </div>
    <SourceRecords v-if="open" class="drawer" :records="group.records" />
  </article>
</template>

<style scoped src="./guide-card.css"></style>
<style scoped>
.host-card { grid-template-columns: auto minmax(0, 1fr); }
h3 { font-size: 16px; }
.actions, .drawer { grid-column: 1 / -1; }
.rank { margin-right: 6px; padding: 1px 7px; border: 1px solid var(--color-border-control); border-radius: 6px; color: var(--color-text-secondary); font-size: 12px; font-weight: 600; }
.badges { display: flex; flex-wrap: wrap; gap: 5px 8px; margin-top: 7px; }
.confirmed { display: inline-flex; align-items: center; gap: 4px; color: var(--color-success-text); font-size: 12px; font-weight: 650; }
.labels { margin-top: 7px; color: var(--color-text-secondary); font-size: 13px; }
</style>
