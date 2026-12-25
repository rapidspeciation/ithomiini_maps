<script setup>
// The one place on the map that speaks of offline use: a pill only while offline or downloading.
import { computed, onMounted } from 'vue'
import { PackageOpen } from 'lucide-vue-next'
import { useOfflinePacksStore } from '../stores/offlinePacksStore'

defineProps({ iconSize: { type: Number, default: 16 } })
defineEmits(['open'])
const store = useOfflinePacksStore()
const pill = computed(() => {
  if (store.downloading) return `${Math.round(store.progress * 100)}%`
  return store.online ? '' : 'Offline'
})
onMounted(() => { if (!store.catalog) store.loadCatalog() })
</script>

<template>
  <button type="button" class="chrome-btn" title="Offline packs" :aria-label="pill ? `Offline packs, ${pill}` : 'Offline packs'"
    aria-haspopup="dialog" data-offline-packs @click="$emit('open')">
    <PackageOpen :size="iconSize" aria-hidden="true" /><span v-if="pill" class="pill">{{ pill }}</span>
  </button>
</template>

<style scoped src="./chrome-button.css"></style>
<style scoped>
.pill { color: var(--color-accent-text); font-variant-numeric: tabular-nums; }
/* No room for words in the phone menu's header: a dot, and the button's name says the rest. */
.mobile-menu-header .pill { position: absolute; top: 6px; right: 6px; width: 9px; height: 9px; border-radius: 50%; background: var(--color-warning-text); font-size: 0; }
</style>
