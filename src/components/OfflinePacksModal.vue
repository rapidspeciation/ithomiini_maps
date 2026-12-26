<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle, TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { Check, CloudOff, Database, Download, HardDriveDownload, Leaf, Map as MapIcon, MapPin, RefreshCw, Sprout, Trash2, X } from 'lucide-vue-next'
import { useOfflinePacksStore } from '../stores/offlinePacksStore'
import { useDatasetStore } from '../stores/datasetStore'
import { regionName } from '../stores/recordFiles'
import { useInstallPrompt } from '../composables/useInstallPrompt'
import FieldLookup from './FieldLookup.vue'
import InstallButton from './InstallButton.vue'

const emit = defineEmits(['close'])
const store = useOfflinePacksStore()
const dataset = useDatasetStore()
const { isIosSafari, isStandalone } = useInstallPrompt()

const TIERS = {
  included: { icon: HardDriveDownload },
  regional: { title: 'Regions', icon: MapPin },
  clade: { title: 'Tribes', icon: Leaf },
  hostplants: { title: 'Host plants', icon: Sprout },
  full: { title: 'Everything', icon: Database },
  basemap: { title: 'Basemap', icon: MapIcon },
}
const mb = bytes => {
  const value = bytes / 1e6
  return `${value < 10 ? value.toFixed(value < 0.1 ? 2 : 1) : Math.round(value)} MB`
}
const groups = computed(() => Object.entries(TIERS).map(([tier, info]) => ({
  tier, ...info,
  packs: store.packs.filter(pack => pack.tier === tier).map(pack => {
    const status = store.statusOf(pack)
    const job = store.jobs[pack.id]
    const left = store.bytesToGet(pack)
    return {
      ...pack, status, job, left,
      percent: job?.total ? Math.round(100 * job.loaded / job.total) : 0,
      // Files shared with a pack already here are not downloaded again.
      // The guide's own counts are on its files; a pack's record_count is of butterfly records.
      hostRecords: pack.files.find(file => file.host_record_count)?.host_record_count,
      photos: pack.files.find(file => file.photo_count)?.photo_count,
      shared: status === 'available' && left < pack.download_bytes,
    }
  }),
})).filter(group => group.packs.length))

// The included pack is the app itself: green only once the browser keeps all of it.
const SHELL_TEXT = {
  ready: 'Included, ready offline',
  preparing: 'Preparing offline shell…',
  unavailable: !window.isSecureContext ? 'Offline unavailable (requires HTTPS)'
    : 'serviceWorker' in navigator ? 'Offline unavailable: reload the page to try again' : 'Offline unavailable in this browser or private window',
}
const ACTIONS = {
  available: { label: 'Download', icon: Download },
  update: { label: 'Update', icon: RefreshCw },
  incomplete: { label: 'Resume', icon: Download },
}
const storage = computed(() => store.estimate?.quota
  ? `Browser storage estimate: ${mb(store.estimate.usage)} used of ${(store.estimate.quota / 1e9).toFixed(1)} GB` : '')
const limitedTo = computed(() => dataset.regionalCoverage.map(({ region }) => regionName(region)).join(' and '))

const tab = ref('packs')
function refresh() {
  store.loadCatalog({ fresh: true })
  store.refreshCached().catch(() => {})
  store.checkShell()
  store.refreshEstimate()
}
onMounted(refresh)
watch(() => store.online, connected => { if (connected) refresh() })
</script>

<template>
  <DialogRoot :open="true" @update:open="open => { if (!open) emit('close') }">
    <DialogPortal>
      <DialogOverlay class="packs-overlay" />
      <DialogContent class="packs-modal">
        <header>
          <div>
            <DialogTitle class="title">Offline packs</DialogTitle>
            <DialogDescription class="sub">Keep the atlas on this device for the field</DialogDescription>
          </div>
          <span v-if="!store.online" class="offline-tag"><CloudOff :size="14" aria-hidden="true" /> Offline</span>
          <InstallButton class="install" />
          <DialogClose class="close" aria-label="Close"><X :size="20" aria-hidden="true" /></DialogClose>
        </header>

        <TabsRoot v-model="tab" class="tabs">
          <TabsList class="tab-list" aria-label="Offline packs">
            <TabsTrigger value="packs" class="tab">Packs</TabsTrigger>
            <TabsTrigger value="lookup" class="tab">Field lookup</TabsTrigger>
          </TabsList>

          <TabsContent value="packs" class="body">
            <p v-if="isIosSafari && !isStandalone" class="notice">On iPhone and iPad the installed app keeps its own storage. Add Wings Atlas to the Home Screen first, then download packs there.</p>
            <p v-if="limitedTo" class="notice">
              The map now shows only records from {{ limitedTo }} for some sources.
              <button v-if="store.online" type="button" class="link" @click="dataset.loadFullRecords()">Load all records</button>
            </p>
            <p v-if="!store.supported" class="notice">This browser cannot store packs here. Open the atlas over HTTPS, outside a private window.</p>
            <p v-if="store.catalogError" class="notice" role="alert">The list of packs did not load. <button type="button" class="link" @click="refresh">Try again</button></p>

            <section v-for="group in groups" :key="group.tier">
              <h3 v-if="group.title">{{ group.title }}</h3>
              <article v-for="pack in group.packs" :key="pack.id" class="pack" :class="[`tier-${pack.tier}`, `is-${pack.status}`]" :data-pack="pack.id">
                <span class="pack-icon"><component :is="['installed', 'ready'].includes(pack.status) ? Check : pack.status === 'unavailable' ? CloudOff : group.icon" :size="18" aria-hidden="true" /></span>
                <div class="pack-text">
                  <h4>{{ pack.title }}</h4>
                  <p>{{ pack.description }}</p>
                  <p class="facts">
                    <span v-if="pack.record_count">{{ pack.record_count.toLocaleString('en') }} records</span>
                    <span v-if="pack.hostRecords">{{ pack.hostRecords.toLocaleString('en') }} host records</span>
                    <span v-if="pack.photos">{{ pack.photos.toLocaleString('en') }} photos</span>
                    <span v-if="pack.included" class="shell" role="status">{{ SHELL_TEXT[pack.status] }}</span>
                    <span v-if="pack.included">{{ mb(pack.download_bytes) }}</span>
                    <span v-else-if="pack.status === 'installed'">On this device, {{ mb(pack.download_bytes) }}</span>
                    <span v-else class="size">Download: {{ mb(pack.left) }}</span>
                    <span v-if="pack.shared">the rest is already here</span>
                  </p>
                </div>
                <div v-if="!pack.included" class="actions">
                  <button v-if="pack.job" type="button" class="action" @click="store.cancel(pack.id)">Cancel</button>
                  <button v-else-if="ACTIONS[pack.status]" type="button" class="action primary" :disabled="!store.online || !store.supported"
                    :aria-label="`${ACTIONS[pack.status].label} ${pack.title}`" @click="store.install(pack.id)">
                    <component :is="ACTIONS[pack.status].icon" :size="15" aria-hidden="true" /> {{ ACTIONS[pack.status].label }}
                  </button>
                  <button v-if="!pack.job && pack.status !== 'available'" type="button" class="action icon" :aria-label="`Delete ${pack.title}`" title="Delete" @click="store.remove(pack.id)">
                    <Trash2 :size="16" aria-hidden="true" />
                  </button>
                </div>
                <div v-if="pack.job" class="progress">
                  <div role="progressbar" :aria-label="`${pack.title} download`" :aria-valuenow="pack.percent" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: `${pack.percent}%` }" /></div>
                  <span>{{ pack.job.waiting ? 'Waiting' : `${pack.percent}%` }}</span>
                </div>
                <p v-if="store.errors[pack.id]" class="error" role="alert">{{ store.errors[pack.id] }}</p>
              </article>
            </section>
            <footer>
              <p>Species range models (118.5 MB), butterfly specimen photos and the full plant galleries are online only. The host-plant pack keeps one photo of each plant.</p>
              <p v-if="storage">{{ storage }}</p>
            </footer>
          </TabsContent>

          <TabsContent value="lookup" class="body"><FieldLookup /></TabsContent>
        </TabsRoot>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.packs-overlay { position: fixed; inset: 0; z-index: 1100; background: rgb(0 0 0 / 0.55); }
.packs-modal { position: fixed; z-index: 1101; top: 50%; left: 50%; transform: translate(-50%, -50%); display: flex; flex-direction: column; width: min(680px, calc(100vw - 32px)); height: min(760px, calc(100dvh - 48px)); border: 1px solid var(--color-border-control); border-radius: 14px; color: var(--color-text-primary); background: var(--color-bg-primary); box-shadow: 0 16px 48px var(--color-shadow-color); overflow: hidden; }
header { display: flex; align-items: center; gap: 10px; padding: 16px 16px 10px 20px; }
header > div { flex: 1; min-width: 0; }
.title { font-size: 18px; font-weight: 650; }
.sub { color: var(--color-text-secondary); font-size: 13px; }
.offline-tag { display: flex; align-items: center; gap: 5px; padding: 3px 10px; border: 1px solid var(--color-warning-text); border-radius: 999px; color: var(--color-warning-text); font-size: 12px; font-weight: 600; }
.close { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 8px; color: var(--color-text-secondary); cursor: pointer; }
.close:hover { color: var(--color-text-primary); background: var(--color-bg-hover); }
.tabs { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.tab-list { display: flex; gap: 20px; padding: 0 20px; border-bottom: 1px solid var(--color-border-control); }
.tab { min-height: 40px; border-bottom: 2px solid transparent; color: var(--color-text-secondary); font-size: 14px; font-weight: 600; cursor: pointer; }
.tab[data-state='active'] { border-color: var(--color-accent); color: var(--color-text-primary); }
.body { flex: 1; min-height: 0; padding: 14px 20px 18px; overflow-y: auto; overscroll-behavior: contain; }
.notice { margin-bottom: 10px; padding: 10px 12px; border: 1px solid var(--color-info-text); border-radius: 10px; font-size: 13px; }
.link { color: var(--color-accent-text); font-weight: 600; text-decoration: underline; cursor: pointer; }
section { margin-bottom: 14px; }
h3 { margin-bottom: 6px; color: var(--color-text-secondary); font-size: 12px; font-weight: 650; }
.pack { --tier: var(--color-accent-text); display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 4px 12px; padding: 11px 12px; border: 1px solid color-mix(in srgb, var(--tier) 55%, transparent); border-left: 4px solid var(--tier); border-radius: 10px; background: var(--color-bg-secondary); transition: border-color 0.2s; }
.pack:hover { border-color: var(--tier); }
.pack + .pack { margin-top: 8px; }
.tier-regional { --tier: var(--color-info-text); }
.tier-full { --tier: var(--color-warning-text); }
.tier-hostplants { --tier: var(--color-success-text); }
.tier-basemap { --tier: var(--color-sex-female); }
.pack-icon { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; color: var(--tier); background: color-mix(in srgb, var(--tier) 14%, transparent); }
.is-installed .pack-icon, .is-ready .pack-icon { color: var(--color-on-accent); background: var(--color-accent); }
h4 { font-size: 14.5px; font-weight: 650; }
.pack-text p { color: var(--color-text-secondary); font-size: 13px; line-height: 1.4; }
.pack-text .facts { display: flex; flex-wrap: wrap; margin-top: 3px; font-size: 12.5px; font-variant-numeric: tabular-nums; }
.facts span + span::before { content: '·'; margin: 0 6px; }
.facts .size { color: var(--color-text-primary); font-weight: 600; }
.is-ready .shell { color: var(--color-accent-text); font-weight: 600; }
.is-unavailable .shell { color: var(--color-warning-text); font-weight: 600; }
.actions { display: flex; gap: 6px; }
.action { display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 0 12px; border: 1px solid var(--color-border-control); border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; }
.action:hover:not(:disabled) { border-color: var(--color-accent); }
.action:active:not(:disabled) { transform: translateY(1px); }
.action.primary { border-color: var(--color-accent); color: var(--color-on-accent); background: var(--color-accent); }
.action.icon { width: 36px; padding: 0; color: var(--color-text-secondary); }
.action.icon:hover { border-color: var(--color-danger-text); color: var(--color-danger-text); }
.action:disabled { opacity: 0.5; cursor: not-allowed; }
.progress, .error { grid-column: 1 / -1; }
.progress { display: flex; align-items: center; gap: 10px; margin-top: 4px; font-size: 12px; font-variant-numeric: tabular-nums; }
.progress [role='progressbar'] { flex: 1; height: 6px; border-radius: 3px; background: var(--color-border-control); overflow: hidden; }
.progress i { display: block; height: 100%; background: var(--color-accent); transition: width 0.2s; }
.error { color: var(--color-danger-text); font-size: 13px; }
footer { display: grid; gap: 2px; padding-top: 10px; border-top: 1px solid var(--color-border-control); color: var(--color-text-secondary); font-size: 12.5px; }
@media (max-width: 600px) {
  .packs-modal { top: auto; bottom: 0; left: 0; transform: none; width: 100vw; height: calc(100dvh - max(24px, env(safe-area-inset-top))); border-radius: 16px 16px 0 0; }
  header { padding: 10px 8px 4px 16px; }
  .sub { display: none; }
  .body { padding: 12px 14px calc(18px + env(safe-area-inset-bottom)); }
  .pack { grid-template-columns: auto 1fr; }
  .actions { grid-column: 1 / -1; margin-top: 6px; }
  .is-installed { grid-template-columns: auto 1fr auto; }
  .is-installed .actions { grid-column: auto; margin-top: 0; }
  .action { min-height: 44px; flex: 1; }
  .action.icon { flex: 0 0 44px; }
  .close, .tab, header .install { min-width: 44px; min-height: 44px; }
  .link { display: inline-flex; align-items: center; min-height: 44px; }
}
</style>
