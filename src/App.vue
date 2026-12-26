<script setup>
import { defineAsyncComponent, ref, shallowRef, computed, onMounted, provide, watch } from 'vue'
import { useDataStore } from './stores/data'
import { usePlanningStore } from './stores/planning'
import { useInstallPrompt } from './composables/useInstallPrompt'
import { useMobileLayout } from './composables/useMobileLayout'
import { Images, Map as MapIcon, Menu, Search, SlidersHorizontal, Table2, X } from 'lucide-vue-next'
import ThemeMenu from './components/ThemeMenu.vue'
import ThemeToggleButton from './components/ThemeToggleButton.vue'
import InstallButton from './components/InstallButton.vue'
import OfflinePacksButton from './components/OfflinePacksButton.vue'
import UpdatePill from './components/UpdatePill.vue'
import Sidebar from './components/Sidebar.vue'
import MapEngine from './components/MapEngine.vue'
import DataTable from './components/DataTable.vue'
import FigureExportBar from './components/FigureExportBar.vue'
import ExportPanel from './components/ExportPanel.vue'
import MimicrySelector from './components/MimicrySelector.vue'
import ColorCalibrationDefs from './components/ColorCalibrationDefs.vue'
import ImageGallery from './components/ImageGallery.vue'
import CommandPaletteDialog from './components/sidebar/CommandPaletteDialog.vue'
import { exportForR } from './utils/rExport'
import { captureMapImage } from './utils/mapImageExport'
import { exportMapSvg, downloadSvgBlob } from './utils/mapSvgExport'
import { buildExportResult, describeURLParams } from './utils/exportMetadata'
import { runConsistentExport } from './utils/scriptedExport'
import { MAP_STYLES } from './utils/mapStyles'
import { useLegendStore } from './stores/legend'
import { checkAllTiers, extractGoogleDriveFileId } from './utils/imageProxy'
import { log } from './utils/logger'
import { linkedView, searchWithView } from './utils/viewParam'

const OfflinePacksModal = defineAsyncComponent(() => import('./components/OfflinePacksModal.vue'))
const IosInstallSheet = defineAsyncComponent(() => import('./components/IosInstallSheet.vue'))
const { showIosSheet } = useInstallPrompt()
const showOfflinePacks = ref(false)
const HostPlantGuideView = defineAsyncComponent(() => import('./components/HostPlantGuideView.vue'))
const SequencingCoverage = defineAsyncComponent(() => import('./components/SequencingCoverage.vue'))
const store = useDataStore()
const mobileLayout = useMobileLayout()
provide('mobileLayout', mobileLayout)
const { isMobile } = mobileLayout

const showMobileSidebar = ref(false)
const planning = usePlanningStore()
watch(() => planning.showComparison, visible => {
  if (visible && isMobile.value) showMobileSidebar.value = false
})
const commandPaletteRef = ref(null)

// View state
const currentView = ref('map')

// Show the denominator only when filters change the result.
const phoneRecordCount = computed(() => {
  const total = store.scopeCount
  const shown = store.filteredGeoJSON?.features.length ?? 0
  const filtered = shown < total
  const count = filtered ? `${shown.toLocaleString()} of ${total.toLocaleString()}` : shown.toLocaleString()
  return { text: `${count} records`, filtered }
})

// Modal states
const showExportPanel = ref(false)
const showMimicrySelector = ref(false)
const showImageGallery = ref(false)
const exportPanelInitialTab = ref('export') // 'export' for data, 'citation' for citation

// Map reference for export
const mapRef = shallowRef(null)
const mapEngineRef = ref(null)

// View control
const setView = (view) => {
  if (view !== 'map' && !store.exportMode) store.exportSettings.enabled = false
  currentView.value = view
  // Shared links open the view they were copied from.
  const search = searchWithView(window.location.search, view)
  if (search !== window.location.search) {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}${window.location.hash}`)
  }
}

// The host plants of one butterfly, from a popup, the species summary or a table row.
// A new object each time, so asking again for the same butterfly shows it again.
const hostPlantRequest = shallowRef(null)
const openHostPlants = (butterfly) => {
  hostPlantRequest.value = { butterfly }
  showMobileSidebar.value = false
  setView('hostplants')
}

// Modal controls
const openExport = () => {
  if (store.exportBlockReason) return alert(store.exportBlockReason)
  exportPanelInitialTab.value = 'export'
  showExportPanel.value = true
}
const editingFigure = computed(() => store.exportSettings.enabled && !store.exportMode)
const figureWarning = ref('')
const figureOutside = ref(false)
function openFigure() {
  closeExport()
  showMobileSidebar.value = false
  setView('map')
  store.exportSettings.enabled = true
}
async function downloadFigure() {
  if (store.exportSettings.format === 'svg') return directExportSvg()
  if (store.exportSettings.format === 'r') return directExportForR()
  return directExportMap()
}
const directExportForR = async () => {
  if (store.exportBlockReason) return alert(store.exportBlockReason)
  if (!mapRef.value) {
    alert('Map not available. Please ensure you are on the Map view.')
    return
  }
  try {
    await mapEngineRef.value.waitForVisualReady()
    await exportForR(mapRef.value)
  } catch (e) {
    log.export.error('[Export] R export failed:', e)
    alert('Export failed: ' + e.message)
  }
}
const closeExport = () => { showExportPanel.value = false }

const openMimicrySelector = () => { showMimicrySelector.value = true }
const closeMimicrySelector = () => { showMimicrySelector.value = false }

const imageGalleryMode = ref('butterflies')
const openImageGallery = (mode = 'butterflies') => {
  imageGalleryMode.value = mode === 'host-plants' ? 'host-plants' : 'butterflies'
  showImageGallery.value = true
}
const closeImageGallery = () => { showImageGallery.value = false }

// One capture path for the Export Image button and window.ithomiiniMapsExport().
const renderMapImage = (options) => captureMapImage(mapRef.value, { ...store.exportSettings }, options)
const exportHybridSvg = (options = {}) => exportMapSvg(mapRef.value, { ...store.exportSettings }, {
  waitForVisualReady: () => mapEngineRef.value?.waitForVisualReady?.(),
  getLocalityLabels: () => mapEngineRef.value?.getLocalityLabels?.() || [],
  styleKey: mapEngineRef.value?.getCurrentStyleKey?.() || store.basemap,
  hexMaxCount: mapEngineRef.value?.getHexMaxCount?.() || 0,
  ...options,
})

// Capture is serialized so concurrent clicks cannot race pixel ratio restoration.
const isExportingMap = ref(false)
const directExportMap = async () => {
  if (store.exportBlockReason) return alert(store.exportBlockReason)
  if (isExportingMap.value) return
  if (!mapRef.value || currentView.value !== 'map') {
    alert('Open the map view before exporting an image.')
    return
  }
  const startVersion = storeChanges
  isExportingMap.value = true
  try {
    await mapEngineRef.value.waitForVisualReady()
    const { blob, width, height, format } = await renderMapImage()
    if (store.exportBlockReason) {
      alert(store.exportBlockReason)
      return
    }
    if (storeChanges !== startVersion) {
      alert('The map selection changed while exporting. Please wait for the view to finish updating and try again.')
      return
    }
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.download = `wings_atlas_map_${width}x${height}_${Date.now()}.${format}`
    link.href = url
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (error) {
    log.export.error('Image export failed:', error)
    alert('Export failed: ' + error.message)
  } finally {
    isExportingMap.value = false
  }
}

const directExportSvg = async () => {
  if (store.exportBlockReason) return alert(store.exportBlockReason)
  if (isExportingMap.value) return
  if (!mapRef.value || currentView.value !== 'map') {
    alert('Open the map view before exporting Hybrid SVG.')
    return
  }
  const startVersion = storeChanges
  isExportingMap.value = true
  try {
    const { blob, width, height, stats } = await exportHybridSvg()
    if (store.exportBlockReason) {
      alert(store.exportBlockReason)
      return
    }
    if (storeChanges !== startVersion) {
      alert('The map selection changed while exporting. Please wait for the view to finish updating and try again.')
      return
    }
    downloadSvgBlob(blob, width, height)
    if (stats?.warnings?.length) {
      log.export.warn('Hybrid SVG export completed with warnings:', stats.warnings)
      alert(`Hybrid SVG exported with warnings:\n• ${stats.warnings.join('\n• ')}`)
    }
  } catch (error) {
    log.export.error('Hybrid SVG export failed:', error)
    alert('Export failed: ' + error.message)
  } finally {
    isExportingMap.value = false
  }
}

const blobToBase64 = blob => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1))
  reader.onerror = () => reject(reader.error || new Error('The picture could not be read.'))
  reader.readAsDataURL(blob)
})

/**
 * ?export=1 only: the picture the Export Image button would download, as
 * base64, with what it shows (docs/field-sites.md). Waits for its own readiness.
 */
const linkParams = describeURLParams(window.location.search, { styleKeys: Object.keys(MAP_STYLES) })
let pendingExport = null
// Store state the picture depends on; any change bumps the counter (sync, so a change
// and its undo during one capture still count for both scripted and manual exports).
let storeChanges = 0
{
  const legendStore = useLegendStore()
  watch(() => [store.displayGeoJSON, store.colorPlan, store.colorBy, store.colorByAttribute, store.basemap,
    store.exportBlockReason, JSON.stringify(store.filters), legendStore.hiddenItems.join('\u0000')], () => { storeChanges++ }, { flush: 'sync' })
}
const exportForScript = async () => {
  const deadline = performance.now() + 40000
  while (store.loading || !store.allFeatures.length || store.sourceLoading.size > 0 || !mapRef.value || !mapEngineRef.value) {
    if (store.chunkError) throw new Error(store.chunkError)
    if (performance.now() > deadline) throw new Error('The map data did not finish loading for export.')
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  if (store.exportBlockReason) throw new Error(store.exportBlockReason)
  if (currentView.value !== 'map') setView('map')
  const engine = mapEngineRef.value
  const { output, snapshot, attempts } = await runConsistentExport({
    prepare: () => engine.prepareExport({ timeoutMs: Math.max(1000, deadline - performance.now()) }),
    capture: hooks => renderMapImage(hooks),
    version: () => `${storeChanges}|${engine.exportStateVersion()}`,
    // Every field, read together at the captured state; nothing is read after the capture.
    snapshot: async () => {
      const state = await engine.collectExportState()
      if (store.exportBlockReason) throw new Error(store.exportBlockReason)
      const hidden = new Set(useLegendStore().hiddenItems)
      const features = (store.displayGeoJSON?.features || []).filter(f => !hidden.has(f.properties[store.colorByAttribute]))
      return buildExportResult({
        pngBase64: null, width: null, height: null,
        params: linkParams,
        basemap: state.basemap,
        colorBy: store.colorBy,
        title: state.title,
        titleTruncated: state.titleTruncated,
        view: state.view,
        features,
        plan: store.colorPlan,
        legendTruncated: state.legendTruncated,
        markers: state.markers,
        labels: state.labels,
        overlays: state.overlays,
        project: state.project,
        legendPlacement: state.legendPlacement,
      })
    },
  })
  if (store.exportBlockReason) throw new Error(store.exportBlockReason)
  return { ...snapshot, png_base64: await blobToBase64(output.blob), width: output.width, height: output.height,
    capture_attempts: attempts }
}
if (store.exportMode) {
  window.ithomiiniMapsExport = () => {
    pendingExport ??= exportForScript().finally(() => { pendingExport = null })
    return pendingExport
  }
}

// Receive map instance from MapEngine
const onMapReady = (map) => {
  mapRef.value = map
}

// Provide modal openers to children
provide('openMimicrySelector', openMimicrySelector)
provide('openImageGallery', openImageGallery)
provide('openExport', openExport)
provide('directExportMap', directExportMap)
provide('setView', setView)
provide('openHostPlants', openHostPlants)
provide('openOfflinePacks', () => { showOfflinePacks.value = true })
provide('mapRef', mapRef)

onMounted(async () => {
  await store.loadMapData()

  // Probe active image tiers (Cloudflare R2 health + Drive fallback tiers)
  const firstDriveFeature = store.allFeatures.find(f => extractGoogleDriveFileId(f.image_url))
  const fileId = firstDriveFeature ? extractGoogleDriveFileId(firstDriveFeature.image_url) : null
  checkAllTiers(fileId)

  // Check URL for view param
  const params = new URLSearchParams(window.location.search)
  const view = linkedView(params.get('view'))
  if (view !== 'map') setView(view)
})
</script>

<template>
  <div class="app-container">
    <ColorCalibrationDefs />
    <!-- Sidebar with filters -->
    <FigureExportBar
      v-if="editingFigure"
      :settings="store.exportSettings"
      :mobile="isMobile"
      :warning="figureWarning"
      :outside="figureOutside"
      :download="downloadFigure"
      :place-legend="() => mapEngineRef.autoPlaceLegend()"
      :fit-records="() => mapEngineRef.fitToRecords()"
      :marker-sizes="Boolean(store.figurePies) && store.sizeByIndividuals"
      :suitability="Boolean(store.figureContext.suitability)"
      @close="store.exportSettings.enabled = false"
    />
    <Sidebar
      v-show="!editingFigure"
      @open-export="openExport"
      @open-mimicry="openMimicrySelector"
      @open-gallery="openImageGallery"
      @open-map-export="openFigure"
      @open-global-search="commandPaletteRef?.open()"
      :current-view="currentView"
      @set-view="setView"
    />
    
    <!-- Main content area -->
    <main class="main-content">
      <!-- Loading state -->
      <div v-if="store.loading" class="loading-overlay">
        <div class="loading-content">
          <div class="spinner"></div>
          <p class="loading-text">Loading distribution data...</p>
          <p class="loading-subtext">Preparing records</p>
        </div>
      </div>

      <!-- Map View -->
      <MapEngine
        ref="mapEngineRef"
        v-show="!store.loading && currentView === 'map'"
        class="view-container"
        @figure-warning="figureWarning = $event"
        @figure-outside="figureOutside = $event"
        @map-ready="onMapReady"
        @open-gallery="openImageGallery"
      >
        <template #phone-count>
          <button
            v-if="!showMobileSidebar && !showImageGallery"
            type="button"
            class="mobile-record-count"
            :class="{ 'is-filtered': phoneRecordCount.filtered }"
            :aria-label="`${phoneRecordCount.text}. Open the menu to change filters`"
            @click="showMobileSidebar = true"
          >
            <SlidersHorizontal :size="15" aria-hidden="true" />
            {{ phoneRecordCount.text }}
          </button>
        </template>
      </MapEngine>

      <SequencingCoverage
        v-if="!store.loading && ['sequencing', 'reports'].includes(currentView)"
        :reports="currentView === 'reports'"
        class="view-container"
        @set-view="setView"
      />

      <!-- Table View -->
      <DataTable 
        v-if="!store.loading && currentView === 'table'"
        class="view-container"
      />

      <!-- Host plants: kept alive, so a look at the map loses neither the search nor the place in the list -->
      <KeepAlive>
        <HostPlantGuideView
          v-if="currentView === 'hostplants'"
          class="view-container"
          :request="hostPlantRequest"
        />
      </KeepAlive>
    </main>

    <!-- MODALS -->
    
    <!-- Export Panel Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div 
          v-if="showExportPanel" 
          class="modal-overlay"
          @click.self="closeExport"
        >
          <ExportPanel
            :initial-tab="exportPanelInitialTab"
            @figure="openFigure"
            @close="closeExport"
          />
        </div>
      </Transition>
    </Teleport>

    <!-- Mimicry Selector Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div
          v-if="showMimicrySelector"
          class="modal-overlay mimicry-overlay"
          @click.self="closeMimicrySelector"
        >
          <MimicrySelector @close="closeMimicrySelector" />
        </div>
      </Transition>
    </Teleport>

    <!-- Image Gallery (Full screen) -->
    <Teleport to="body">
      <Transition name="fade">
        <ImageGallery 
          v-if="showImageGallery" 
          :initial-mode="imageGalleryMode"
          @close="closeImageGallery" 
        />
      </Transition>
    </Teleport>

    <OfflinePacksModal v-if="showOfflinePacks" @close="showOfflinePacks = false" />
    <IosInstallSheet v-if="showIosSheet" />
    <UpdatePill v-if="!editingFigure" />

    <!-- Command Palette Dialog (Ctrl+K / Cmd+K) -->
    <CommandPaletteDialog ref="commandPaletteRef" />

    <template v-if="isMobile">
      <nav v-if="!store.exportSettings.enabled && !showMobileSidebar && !showImageGallery" class="mobile-quick-bar" aria-label="Atlas">
        <button class="mobile-menu-btn" @click="showMobileSidebar = true">
          <Menu aria-hidden="true" />Menu
        </button>
        <button :aria-pressed="currentView === 'map'" @click="setView('map')">
          <MapIcon aria-hidden="true" />Map
        </button>
        <button :aria-pressed="currentView === 'table'" @click="setView('table')">
          <Table2 aria-hidden="true" />Table
        </button>
        <button @click="openImageGallery()">
          <Images aria-hidden="true" />Gallery
        </button>
        <button @click="commandPaletteRef?.open()">
          <Search aria-hidden="true" />Search
        </button>
        <button @click="openMimicrySelector">
          <img src="./assets/Mimicry_bttn.svg" alt="" />Mimicry
        </button>
      </nav>

      <!-- Mobile sidebar overlay (reuses desktop Sidebar) -->
      <Transition name="mobile-sidebar">
        <div v-if="showMobileSidebar" class="mobile-sidebar-overlay" @click.self="showMobileSidebar = false">
          <aside class="mobile-sidebar-panel">
            <div class="mobile-menu-header">
              <ThemeMenu />
              <ThemeToggleButton class="mobile-theme-toggle" />
              <OfflinePacksButton :icon-size="20" @open="showOfflinePacks = true" />
              <InstallButton icon-only />
              <button class="mobile-sidebar-close" @click="showMobileSidebar = false" aria-label="Close menu">
                <X aria-hidden="true" />
              </button>
            </div>
            <Sidebar
              compact
              :current-view="currentView"
              @set-view="(v) => { setView(v); showMobileSidebar = false }"
              @open-export="() => { openExport(); showMobileSidebar = false }"
              @open-mimicry="() => { openMimicrySelector(); showMobileSidebar = false }"
              @open-gallery="() => { openImageGallery(); showMobileSidebar = false }"
              @open-map-export="openFigure"
              @open-global-search="() => { showMobileSidebar = false; commandPaletteRef?.open() }"
            />
          </aside>
        </div>
      </Transition>
    </template>
  </div>
</template>

<style>
.app-container {
  display: flex;
  height: 100vh;
  height: 100dvh;
  width: 100vw;
}

.main-content {
  flex: 1;
  min-width: 0;
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--color-bg-primary);
}

.view-container {
  flex: 1;
  min-width: 0;
  width: 100%;
  height: 100%;
}

/* Loading Overlay */
.loading-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, var(--color-bg-primary) 0%, var(--color-bg-secondary) 100%);
  z-index: 100;
}

.loading-content {
  text-align: center;
}

.spinner {
  width: 60px;
  height: 60px;
  margin: 0 auto 24px;
  border: 3px solid rgb(var(--color-text-primary-rgb) / 0.1);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 1s linear infinite;
}

.loading-text {
  font-size: 1.2em;
  color: var(--color-text-primary);
  margin-bottom: 8px;
}

.loading-subtext {
  font-size: 0.9em;
  color: var(--color-text-muted);
}

/* Modal Overlay */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: 20px;
}

@media (max-width: 768px) {
  .mimicry-overlay {
    height: 100vh;
    height: 100dvh;
    padding: calc(10px + env(safe-area-inset-top, 0px))
      calc(10px + env(safe-area-inset-right, 0px))
      calc(10px + env(safe-area-inset-bottom, 0px))
      calc(10px + env(safe-area-inset-left, 0px));
  }
}

/* Modal Transitions */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.3s ease;
}

.modal-enter-active > *,
.modal-leave-active > * {
  transition: transform 0.3s ease, opacity 0.3s ease;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-from > *,
.modal-leave-to > * {
  transform: scale(0.95) translateY(20px);
  opacity: 0;
}

/* Fade transition for gallery */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* Responsive Layout */
@media (max-width: 768px) {
  .app-container > aside.sidebar {
    display: none;
  }

  .app-container {
    flex-direction: column;
    --phone-top: calc(8px + env(safe-area-inset-top, 0px));
    --phone-content-top: calc(var(--phone-top) + 60px);
    --phone-left: calc(10px + env(safe-area-inset-left, 0px));
    --phone-right: calc(10px + env(safe-area-inset-right, 0px));
    /* The legend uses measured map bounds for dragging and corner snapping. */
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }

  .main-content {
    min-height: 0;
  }

  .location-search {
    display: none;
  }

  .data-table-container {
    padding-top: var(--phone-content-top);
  }
}

.mobile-menu-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: var(--phone-top) 14px 8px var(--phone-left);
  background: var(--color-bg-primary);
}

.mobile-menu-header .theme-menu-option {
  min-height: 44px;
}

/* Room for five controls of 44 px on the narrowest phones. */
.mobile-menu-header .theme-menu-chevron {
  display: none;
}

.mobile-sidebar-close,
.mobile-theme-toggle {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 1px solid var(--color-border-control);
  border-radius: 8px;
  color: var(--color-text-primary);
}

.mobile-sidebar-close {
  margin-left: auto;
}

/* Mobile sidebar overlay */
.mobile-sidebar-overlay {
  position: fixed;
  inset: 0;
  height: 100vh;
  height: 100dvh;
  z-index: 150;
  background: rgba(0, 0, 0, 0.4);
  backdrop-filter: blur(2px);
}

.mobile-sidebar-panel {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: min(85vw, 400px);
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  background: var(--color-bg-secondary);
  box-shadow: 4px 0 24px rgba(0, 0, 0, 0.4);
}

/* Phones: Reset, Share and Export stay at the bottom of the Menu while it scrolls (it is about 2,300 px long). The
   footer keeps its own place at the end, so it never covers the last filters. */
.mobile-sidebar-panel > .sidebar {
  overflow: visible !important;
}
.mobile-sidebar-panel .sidebar-footer button {
  min-height: 44px;
}
.mobile-sidebar-panel .sidebar-footer {
  position: sticky;
  bottom: 0;
  z-index: 5;
  padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px));
  box-shadow: 0 -6px 16px var(--color-shadow-color);
}

.mobile-sidebar-panel > .sidebar {
  position: static !important;
  width: 100% !important;
  max-width: 100% !important;
  height: auto !important;
  min-height: 100% !important;
  max-height: none !important;
  font-size: 1.05rem;
}

.mobile-sidebar-enter-active,
.mobile-sidebar-leave-active {
  transition: opacity 0.25s ease;
}

.mobile-sidebar-enter-active .mobile-sidebar-panel,
.mobile-sidebar-leave-active .mobile-sidebar-panel {
  transition: transform 0.25s ease;
}

.mobile-sidebar-enter-from,
.mobile-sidebar-leave-to {
  opacity: 0;
}

.mobile-sidebar-enter-from .mobile-sidebar-panel,
.mobile-sidebar-leave-to .mobile-sidebar-panel {
  transform: translateX(-100%);
}

/* One outlined strip, with the active view picked out in the atlas colour. */
.mobile-quick-bar {
  position: absolute;
  top: var(--phone-top);
  left: var(--phone-left);
  right: var(--phone-right);
  z-index: 100;
  display: flex;
  padding: 3px;
  border: 1px solid var(--color-border-control);
  border-radius: 13px;
  background: var(--color-bg-primary);
  box-shadow: var(--shadow-md);
}

.mobile-quick-bar button {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 40px;
  min-height: 44px;
  border-radius: 9px;
  color: var(--color-text-primary);
  font-size: 0.7rem;
  line-height: 1.15;
  font-weight: 600;
}

.mobile-quick-bar :is(svg, img) {
  width: 19px;
  height: 19px;
}

.mobile-quick-bar button:active,
.mobile-record-count:active {
  transform: scale(0.96);
}

.mobile-quick-bar [aria-pressed="true"] {
  background: var(--color-accent);
  color: var(--color-on-accent);
}

.mobile-record-count {
  position: absolute;
  top: var(--phone-content-top);
  left: var(--phone-left);
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--color-border-control);
  border-radius: 999px;
  background: var(--color-bg-overlay);
  color: var(--color-text-primary);
  font-size: 0.75rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  box-shadow: var(--shadow-md);
}

.mobile-record-count svg,
.mobile-record-count.is-filtered {
  color: var(--color-accent-text);
  border-color: var(--color-accent);
}
</style>
