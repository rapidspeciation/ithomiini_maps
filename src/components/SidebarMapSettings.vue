<script setup>
import { computed } from 'vue'
import { useDataStore } from '../stores/data'
import { useLegendStore } from '../stores/legend'
import { Eye, EyeOff } from 'lucide-vue-next'
import { mapModeLabel } from '../utils/mapModes'
import { SITE_GRID_OPTIONS, siteGridLabelFor } from '../utils/sites'

const store = useDataStore()
const legendStore = useLegendStore()

const siteGridHint = computed(() => {
  if (store.siteGridKm === 0) {
    return 'Shows one marker per exact coordinate (~1 m; raw coordinates exported).'
  }
  return `Groups records within each ${siteGridLabelFor(store.siteGridKm)} cell into one marker (display only; raw coordinates exported).`
})

// Toggle legend visibility
function toggleLegend() {
  legendStore.showLegend = !legendStore.showLegend
  store.legendSettings.showLegend = legendStore.showLegend
}

function resetHeatmapSettings() {
  store.heatmapSettings = { ...store.DEFAULT_HEATMAP_SETTINGS }
}

function resetRangeSettings() {
  store.rangeSettings = { ...store.DEFAULT_RANGE_SETTINGS }
}
</script>

<template>
  <!-- Options of the map mode chosen on the map (MapModeSwitch.vue) -->
  <div class="filter-section" data-map-mode-options>
    <label class="section-label">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polygon points="12 2 2 7 12 12 22 7 12 2"/>
        <polyline points="2 17 12 22 22 17"/>
        <polyline points="2 12 12 17 22 12"/>
      </svg>
      {{ mapModeLabel(store.visualizationMode) }} settings
    </label>

    <!-- Points settings -->
    <div v-if="store.visualizationMode === 'points'">
      <label class="toggle-row scatter-toggle">
        <input type="checkbox" v-model="store.sizeByIndividuals" />
        <span>Size markers by individuals</span>
      </label>
      <p class="filter-hint">
        One marker per site; larger markers hold more individuals.
      </p>
    </div>

    <!-- Clusters settings -->
    <div v-if="store.visualizationMode === 'clusters'" class="settings-panel">
      <p class="filter-hint" style="margin-top: 0; margin-bottom: 8px;">
        Groups nearby points into clusters. Click a cluster to view all points.
      </p>
      <div class="setting-row">
        <label>Cluster Radius <span class="unit-label">(pixels)</span></label>
        <div class="slider-group">
          <input
            type="range"
            min="20"
            max="200"
            step="10"
            v-model.number="store.clusterSettings.radiusPixels"
          />
          <input
            type="number"
            class="setting-input"
            min="10"
            max="500"
            v-model.number.lazy="store.clusterSettings.radiusPixels"
            @keydown.enter="$event.target.blur()"
          />
        </div>
        <p class="count-mode-hint">
          Points within this pixel distance are grouped into clusters.
          Lower values create more clusters; higher values merge nearby points.
        </p>
      </div>

      <div class="setting-row">
        <label for="cluster-appearance">Cluster appearance</label>
        <select id="cluster-appearance" v-model="store.clusterSettings.compositionRings" class="style-select">
          <option :value="true">Taxon composition rings</option>
          <option :value="false">Plain numbered circles</option>
        </select>
        <p v-if="store.clusterSettings.compositionRings" class="count-mode-hint">Ring segments show proportions of records, using legend colours. The centre counts all matching records.</p>
      </div>

      <label class="toggle-row cluster-points-toggle">
        <input type="checkbox" v-model="store.clusterSettings.showClusterPoints" />
        <span>Show points of selected cluster</span>
      </label>
    </div>

    <!-- Site grouping grid (shared by Points & Clusters) -->
    <div
      v-if="store.visualizationMode === 'points' || store.visualizationMode === 'clusters'"
      class="setting-row site-grid-setting"
      data-site-grid-control
    >
      <label id="site-grid-label">Site grouping grid</label>
      <div class="segmented-control" role="group" aria-labelledby="site-grid-label">
        <button
          v-for="option in SITE_GRID_OPTIONS"
          :key="option.param"
          type="button"
          class="segmented-btn"
          :class="{ active: store.siteGridKm === option.value }"
          :aria-pressed="store.siteGridKm === option.value"
          :data-grid-option="option.param"
          :title="option.desc"
          @click="store.siteGridKm = option.value"
        >
          {{ option.label }}
        </button>
      </div>
      <p class="filter-hint site-grid-hint">{{ siteGridHint }}</p>
    </div>

    <!-- Heatmap settings -->
    <div v-if="store.visualizationMode === 'heatmap'" class="settings-panel">
      <div class="setting-row" data-heatmap-style-control>
        <label id="heatmap-style-label">Style</label>
        <div class="segmented-control segmented-control--two" role="group" aria-labelledby="heatmap-style-label">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: store.heatmapSettings.style === 'kde' }"
            :aria-pressed="store.heatmapSettings.style === 'kde'"
            data-heatmap-style="kde"
            title="Adaptive zoom-scaled smooth kernel density"
            @click="store.heatmapSettings.style = 'kde'"
          >
            Smooth
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: store.heatmapSettings.style === 'hex' }"
            :aria-pressed="store.heatmapSettings.style === 'hex'"
            data-heatmap-style="hex"
            title="Interactive hexagonal density grid with exact counts"
            @click="store.heatmapSettings.style = 'hex'"
          >
            Hex grid
          </button>
        </div>
      </div>

      <div class="setting-row" data-heatmap-metric-control>
        <label id="heatmap-metric-label">Metric</label>
        <div class="segmented-control segmented-control--two" role="group" aria-labelledby="heatmap-metric-label">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: store.heatmapSettings.metric === 'individuals' }"
            :aria-pressed="store.heatmapSettings.metric === 'individuals'"
            data-heatmap-metric="individuals"
            title="Weight density by unique individuals"
            @click="store.heatmapSettings.metric = 'individuals'"
          >
            Individuals
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: store.heatmapSettings.metric === 'species' }"
            :aria-pressed="store.heatmapSettings.metric === 'species'"
            data-heatmap-metric="species"
            title="Weight density by distinct species richness"
            @click="store.heatmapSettings.metric = 'species'"
          >
            Species
          </button>
        </div>
      </div>

      <div class="setting-row" data-heatmap-palette-control>
        <label id="heatmap-palette-label">Palette</label>
        <div class="segmented-control segmented-control--two" role="group" aria-labelledby="heatmap-palette-label">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: store.heatmapSettings.palette === 'auto' }"
            :aria-pressed="store.heatmapSettings.palette === 'auto'"
            data-heatmap-palette="auto"
            title="YlOrRd on light basemaps, Inferno on dark basemaps"
            @click="store.heatmapSettings.palette = 'auto'"
          >
            Auto
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: store.heatmapSettings.palette === 'viridis' }"
            :aria-pressed="store.heatmapSettings.palette === 'viridis'"
            data-heatmap-palette="viridis"
            title="Perceptually uniform Viridis palette"
            @click="store.heatmapSettings.palette = 'viridis'"
          >
            Viridis
          </button>
        </div>
      </div>

      <div v-if="store.heatmapSettings.style === 'hex'" class="setting-row" data-heatmap-hex-size>
        <label>Hex size <span class="unit-label">(km)</span></label>
        <div class="slider-group">
          <input type="range" min="10" max="200" step="5" v-model.number="store.heatmapSettings.hexSize" />
          <span class="slider-value">{{ store.heatmapSettings.hexSize }}km</span>
        </div>
      </div>

      <template v-else>
        <div class="setting-row">
          <label>Radius</label>
          <div class="slider-group">
            <input type="range" min="5" max="50" step="1" v-model.number="store.heatmapSettings.radius" />
            <span class="slider-value">{{ store.heatmapSettings.radius }}px</span>
          </div>
        </div>
        <div class="setting-row">
          <label>Intensity</label>
          <div class="slider-group">
            <input type="range" min="0.1" max="3" step="0.1" v-model.number="store.heatmapSettings.intensity" />
            <span class="slider-value">{{ store.heatmapSettings.intensity.toFixed(1) }}</span>
          </div>
        </div>
      </template>

      <div class="setting-row">
        <label>Opacity</label>
        <div class="slider-group">
          <input type="range" min="0" max="1" step="0.05" v-model.number="store.heatmapSettings.opacity" />
          <span class="slider-value">{{ Math.round(store.heatmapSettings.opacity * 100) }}%</span>
        </div>
      </div>

      <label v-if="store.heatmapSettings.style === 'kde'" class="toggle-row heatmap-zoom-toggle">
        <input type="checkbox" v-model="store.heatmapSettings.showSitesOnZoom" />
        <span>Fade to clickable sites on zoom</span>
      </label>

      <button class="btn-reset-heatmap" @click="resetHeatmapSettings">
        Reset to defaults
      </button>
    </div>

    <!-- Ranges settings -->
    <div v-if="store.visualizationMode === 'ranges'" class="settings-panel">
      <div class="setting-row">
        <label>Method</label>
        <select v-model="store.rangeSettings.method" class="style-select">
          <option value="hexbin">Hex Density</option>
          <option value="hulls">Hull Polygons</option>
        </select>
      </div>

      <!-- Hex Density controls -->
      <div v-if="store.rangeSettings.method === 'hexbin'" class="setting-row">
        <label>Cell size <span class="unit-label">(km)</span></label>
        <div class="slider-group">
          <input type="range" min="10" max="200" step="10" v-model.number="store.rangeSettings.hexSize" />
          <span class="slider-value">{{ store.rangeSettings.hexSize }}km</span>
        </div>
      </div>

      <!-- Hull Polygon controls -->
      <template v-if="store.rangeSettings.method === 'hulls'">
        <div class="setting-row">
          <label>Group by</label>
          <select v-model="store.rangeSettings.groupBy" class="style-select">
            <option value="species">Species</option>
            <option value="subspecies">Subspecies</option>
            <option value="genus">Genus</option>
            <option value="mimicry">Mimicry Ring</option>
          </select>
        </div>
        <div class="setting-row">
          <label>Smoothing <span class="unit-label">(buffer km)</span></label>
          <div class="slider-group">
            <input type="range" min="0" max="100" step="5" v-model.number="store.rangeSettings.bufferKm" />
            <span class="slider-value">{{ store.rangeSettings.bufferKm }}km</span>
          </div>
        </div>
        <div class="setting-row">
          <label>Min. points</label>
          <div class="slider-group">
            <input type="range" min="3" max="20" step="1" v-model.number="store.rangeSettings.minPoints" />
            <input
              type="number"
              class="setting-input"
              min="3"
              max="100"
              v-model.number.lazy="store.rangeSettings.minPoints"
              @keydown.enter="$event.target.blur()"
            />
          </div>
        </div>
      </template>

      <div class="setting-row">
        <label>Fill opacity</label>
        <div class="slider-group">
          <input type="range" min="0" max="1" step="0.05" v-model.number="store.rangeSettings.opacity" />
          <span class="slider-value">{{ Math.round(store.rangeSettings.opacity * 100) }}%</span>
        </div>
      </div>
      <label class="toggle-row range-points-toggle">
        <input type="checkbox" v-model="store.rangeSettings.showPoints" />
        <span>Show points underneath</span>
      </label>
      <button class="btn-reset-heatmap" @click="resetRangeSettings">
        Reset to defaults
      </button>
    </div>
  </div>

  <!-- Legend Toggle -->
  <div class="filter-section">
    <label class="toggle-row legend-toggle" @click="toggleLegend">
      <component :is="legendStore.showLegend ? Eye : EyeOff" :size="18" />
      <span>Show Legend</span>
      <span
        class="toggle-badge-inline"
        :class="{ active: legendStore.showLegend }"
      >
        {{ legendStore.showLegend ? 'ON' : 'OFF' }}
      </span>
    </label>
    <p class="filter-hint">
      Hover over or tab into the legend on the map for customization options (colors, labels, position, point styles)
    </p>
  </div>
</template>

<style scoped>
.filter-section {
  margin-bottom: 20px;
}

.section-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.7rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 1px;
  color: var(--color-text-secondary);
  margin-bottom: 10px;
}

.section-label svg {
  width: 14px;
  height: 14px;
  opacity: 0.7;
}

.slider-value {
  min-width: 45px;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--color-accent-text);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.filter-hint {
  font-size: 0.7rem;
  color: var(--color-text-muted);
  font-style: italic;
  margin-top: 6px;
}

/* Toggle Row */
.toggle-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  background: var(--color-bg-tertiary);
  border-radius: 6px;
  cursor: pointer;
  user-select: none;
  transition: background 0.2s;
}

.toggle-row:hover {
  background: var(--color-bg-hover);
}

.toggle-row input[type="checkbox"] {
  width: 18px;
  height: 18px;
  cursor: pointer;
  accent-color: var(--color-accent);
}

.toggle-row span {
  font-size: 0.9rem;
  color: var(--color-text-primary);
  font-weight: 500;
}

.scatter-toggle {
  background: linear-gradient(135deg, rgb(var(--color-info-fill-rgb) / 0.1) 0%, rgb(var(--color-info-fill-rgb) / 0.05) 100%);
  border: 1px solid rgb(var(--color-info-fill-rgb) / 0.2);
}

.scatter-toggle:hover {
  background: linear-gradient(135deg, rgb(var(--color-info-fill-rgb) / 0.15) 0%, rgb(var(--color-info-fill-rgb) / 0.08) 100%);
  border-color: rgb(var(--color-info-fill-rgb) / 0.3);
}

.legend-toggle {
  background: linear-gradient(135deg, rgb(var(--color-accent-rgb) / 0.1) 0%, rgb(var(--color-accent-rgb) / 0.05) 100%);
  border: 1px solid rgb(var(--color-accent-rgb) / 0.2);
}

.legend-toggle:hover {
  background: linear-gradient(135deg, rgb(var(--color-accent-rgb) / 0.15) 0%, rgb(var(--color-accent-rgb) / 0.08) 100%);
  border-color: rgb(var(--color-accent-rgb) / 0.3);
}

/* Toggle Badges */
.toggle-badge-inline {
  margin-left: auto;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 0.65rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s;
  background: rgb(var(--color-text-muted-rgb) / 0.2);
  color: var(--color-text-muted);
  border: 1px solid transparent;
}

.toggle-badge-inline:hover {
  background: rgb(var(--color-text-muted-rgb) / 0.3);
  border-color: rgb(var(--color-text-muted-rgb) / 0.4);
}

.toggle-badge-inline.active {
  background: rgb(var(--color-accent-rgb) / 0.15);
  color: var(--color-accent-text);
  border-color: rgb(var(--color-accent-rgb) / 0.3);
}

.toggle-badge-inline.active:hover {
  background: rgb(var(--color-accent-rgb) / 0.25);
  border-color: rgb(var(--color-accent-rgb) / 0.5);
}

/* Settings Panel & Rows */
.settings-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 12px;
  background: var(--color-bg-primary);
  border-radius: 6px;
}

.setting-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.setting-row label {
  font-size: 0.75rem;
  color: var(--color-text-secondary);
  font-weight: 500;
}

.site-grid-setting {
  margin-top: 12px;
}

.site-grid-hint {
  margin-top: 2px;
  margin-bottom: 0;
}

.segmented-control {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 2px;
  padding: 2px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border-control);
  border-radius: 6px;
}

.segmented-control--two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.segmented-btn {
  padding: 5px 4px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 0.74rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}

.segmented-btn:hover {
  color: var(--color-text-primary);
  background: var(--color-bg-hover);
}

.segmented-btn.active {
  background: rgb(var(--color-accent-rgb) / 0.18);
  color: var(--color-accent-text);
  border-color: rgb(var(--color-accent-rgb) / 0.35);
  font-weight: 600;
}

.segmented-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.count-mode-hint {
  font-size: 0.7rem;
  color: var(--color-text-muted);
  font-style: italic;
  margin-top: 4px;
  margin-bottom: 0;
}

.unit-label {
  font-weight: 400;
  font-size: 0.65rem;
  color: var(--color-text-muted);
}

.cluster-points-toggle,
.range-points-toggle,
.heatmap-zoom-toggle {
  margin-top: 8px;
  background: linear-gradient(135deg, rgb(var(--color-accent-rgb) / 0.08) 0%, rgb(var(--color-accent-rgb) / 0.03) 100%);
  border: 1px solid rgb(var(--color-accent-rgb) / 0.15);
}

.heatmap-zoom-toggle {
  margin-top: 0;
  padding: 9px 10px;
}

.heatmap-zoom-toggle span {
  font-size: 0.78rem;
}

.style-select {
  width: 100%;
  padding: 6px 10px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border-control);
  border-radius: 4px;
  color: var(--color-text-primary);
  font-size: 0.8rem;
  cursor: pointer;
}

.style-select:focus {
  outline: none;
  border-color: var(--color-accent);
}

/* Slider Group */
.slider-group {
  display: flex;
  align-items: center;
  gap: 12px;
}

.slider-group input[type="range"] {
  flex: 1;
  height: 4px;
  -webkit-appearance: none;
  appearance: none;
  background: var(--color-bg-tertiary);
  border-radius: 2px;
  outline: none;
}

.slider-group input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--color-accent);
  cursor: pointer;
  transition: transform 0.15s;
}

.slider-group input[type="range"]::-webkit-slider-thumb:hover {
  transform: scale(1.15);
}

.slider-group input[type="range"]::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 50%;
  background: var(--color-accent);
  cursor: pointer;
}

/* Setting Input */
.setting-input {
  width: 55px;
  padding: 4px 6px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border-control);
  border-radius: 4px;
  color: var(--color-accent-text);
  font-size: 0.8rem;
  font-weight: 600;
  text-align: center;
  font-variant-numeric: tabular-nums;
  -moz-appearance: textfield;
}

.setting-input::-webkit-outer-spin-button,
.setting-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.setting-input:focus {
  outline: none;
  border-color: var(--color-accent);
  box-shadow: 0 0 0 2px rgb(var(--color-accent-rgb) / 0.15);
}

/* Reset Heatmap Button */
.btn-reset-heatmap {
  width: 100%;
  padding: 6px 12px;
  margin-top: 4px;
  background: transparent;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  color: var(--color-text-secondary);
  font-size: 0.7rem;
  cursor: pointer;
  transition: all 0.15s;
}

.btn-reset-heatmap:hover {
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
  border-color: var(--color-text-muted);
}
</style>
