<script setup>
import { computed, inject, ref, watch } from 'vue'
import { Layers, MapPin } from 'lucide-vue-next'
import { EVIDENCE_TIERS } from '../../utils/hostPlantTiers'
import { hostGroups } from '../../utils/hostPlantGuide/guideModel'
import HostPlantCard from './HostPlantCard.vue'

/** Mode 1: the host plants of one butterfly. */
const props = defineProps({
  butterfly: { type: Object, required: true },
  filters: { type: Object, required: true },
})
const NAMES_SHOWN = 3
const guide = inject('hostPlantGuide')
const text = computed(() => guide.text.value)
const allNames = ref(false)
const withBroader = ref(false)
watch(() => props.butterfly, () => { allNames.value = false; withBroader.value = false })

const groups = computed(() => hostGroups(props.butterfly, props.filters))
// Asking for genus or family records shows all of them.
const broader = computed(() => (props.filters.rank ? [] : groups.value.filter(group => group.covered)))
const shown = computed(() => (props.filters.rank || withBroader.value ? groups.value : groups.value.filter(group => !group.covered)))
const everyTier = EVIDENCE_TIERS.map(tier => tier.key)
const hidden = computed(() => (groups.value.length ? 0 : hostGroups(props.butterfly, { ...props.filters, tiers: everyTier }).length))
const names = computed(() => (allNames.value ? props.butterfly.aliases : props.butterfly.aliases.slice(0, NAMES_SHOWN)))
</script>

<template>
  <header class="taxon-head">
    <div class="names" data-text>
      <h2 tabindex="-1" data-result-title><i>{{ butterfly.name }}</i></h2>
      <p>
        <span class="tag">{{ butterfly.tribe }}</span> <strong>{{ text.plants(shown.length) }}</strong>
        <template v-if="names.length"> <span class="old">{{ text.oldNames }}: <i>{{ names.join(', ') }}</i></span>
          <button v-if="butterfly.aliases.length > NAMES_SHOWN" type="button" class="text-button" :aria-expanded="allNames" @click="allNames = !allNames">{{ allNames ? text.less : text.more(butterfly.aliases.length - NAMES_SHOWN) }}</button>
        </template>
      </p>
    </div>
    <button v-if="guide.canFilterMap()" type="button" class="box-button" :aria-label="text.butterflyOnMap(butterfly.name)" @click="guide.showButterflyOnMap(butterfly)"><MapPin :size="16" aria-hidden="true" />{{ text.map }}</button>
  </header>
  <div v-if="shown.length" class="cards">
    <HostPlantCard v-for="group in shown" :key="`${butterfly.id} ${group.host.key}`" :group="group" />
  </div>
  <button v-if="broader.length" type="button" class="box-button broader" :aria-pressed="withBroader" @click="withBroader = !withBroader"><Layers :size="16" aria-hidden="true" />{{ text.broader(broader.length) }}</button>
  <div v-if="!groups.length" class="empty">
    <p>{{ hidden ? text.hiddenHosts(hidden) : text.noHosts }}</p>
    <button v-if="hidden" type="button" class="box-button" @click="guide.setFilters({ tiers: everyTier })">{{ text.show }}</button>
    <button v-else type="button" class="box-button" @click="guide.resetFilters()">{{ text.clearFilters }}</button>
  </div>
</template>

<style scoped src="./guide-results.css"></style>
