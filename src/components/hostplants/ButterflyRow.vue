<script setup>
import { computed, inject, ref } from 'vue'
import { ArrowRight, ChevronDown, MapPin } from 'lucide-vue-next'
import { tierClass } from '../../utils/hostPlantTiers'
import SourceRecords from './SourceRecords.vue'

/** One butterfly on the chosen plant. */
const props = defineProps({
  row: { type: Object, required: true },
  showHosts: { type: Boolean, default: false },
})
const HOSTS_SHOWN = 6
const guide = inject('hostPlantGuide')
const text = computed(() => guide.text.value)
const open = ref(false)
const labels = computed(() => guide.sourceLabels(props.row.records))
function onCard(event) {
  if (!event.target.closest('a, button, [data-text]')) open.value = !open.value
}
</script>

<template>
  <article class="butterfly-row" :class="[tierClass(row.tier), { open }]" :data-butterfly="row.butterfly.name" @click="onCard">
    <div class="main">
      <h3><button type="button" class="name" :title="text.hostsOf(row.butterfly.name)" :aria-label="text.hostsOf(row.butterfly.name)" @click="guide.goButterfly(row.butterfly)"><i>{{ row.butterfly.name }}</i><ArrowRight :size="15" aria-hidden="true" /></button></h3>
      <p class="meta" data-text>{{ row.butterfly.tribe }}</p>
      <p v-if="showHosts" class="meta" data-text>
        <template v-for="(host, i) in row.hosts.slice(0, HOSTS_SHOWN)" :key="host.key"><template v-if="i">, </template><component :is="host.rank === 'family' ? 'span' : 'i'">{{ host.name }}</component></template><template v-if="row.hosts.length > HOSTS_SHOWN">{{ ' ' }}{{ text.more(row.hosts.length - HOSTS_SHOWN) }}</template>
      </p>
    </div>
    <div class="actions">
      <button type="button" class="sources-toggle" :aria-expanded="open" @click="open = !open">{{ text.sources(labels.length) }}<ChevronDown :size="16" aria-hidden="true" /></button>
      <button v-if="guide.canFilterMap()" type="button" class="show-map" :aria-label="text.butterflyOnMap(row.butterfly.name)" @click="guide.showButterflyOnMap(row.butterfly)"><MapPin :size="15" aria-hidden="true" />{{ text.map }}</button>
    </div>
    <SourceRecords v-if="open" :records="row.records" :show-plant="showHosts" />
  </article>
</template>

<style scoped src="./guide-card.css"></style>
<style scoped>
.name { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; color: var(--color-accent-text); background: none; font: inherit; font-size: 15px; text-align: left; cursor: pointer; }
.name:hover i { text-decoration: underline; text-underline-offset: 3px; }
.name:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: 4px; }
@media (max-width: 768px), (pointer: coarse) { .name { min-height: 44px; margin-block: -10px; } }
</style>
