<script setup>
import { useDatasetStore } from '../stores/datasetStore'
import { coverageSuffix, coverageText } from '../stores/recordFiles'
import { ref, computed, watch } from 'vue'
import { useDataStore } from '../stores/data'
import { useHostPlantStore } from '../stores/hostPlants'
import { downloadCsv, rowsToCsv } from '../utils/tableExport'
import { displaySourceLabel } from '../utils/constants'
import { log } from '../utils/logger'
import { materializeRow } from '../utils/wbinDecode'

const store = useDataStore()
const dataset = useDatasetStore()
const hostPlantStore = useHostPlantStore()

const emit = defineEmits(['close', 'figure'])

const props = defineProps({
  initialTab: {
    type: String,
    default: 'export'
  },
})

// Export state
const isExporting = ref(false)
const exportSuccess = ref(false)
const citationCopied = ref(false)

// Get filtered data
const filteredData = computed(() => {
  const geo = store.filteredGeoJSON
  if (!geo || !geo.features) return []
  return geo.features.map(f => f.properties)
})

// Build info (injected by Vite)
const commitHash = typeof __COMMIT_HASH__ !== 'undefined' ? __COMMIT_HASH__ : 'dev'
const shortHash = commitHash.substring(0, 7)

// Generate citation text
const citationText = computed(() => {
  const date = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })
  const recordCount = filteredData.value.length
  const url = window.location.href

  return `Wings Atlas. Data accessed on ${date}. ` +
    `${recordCount.toLocaleString()} records retrieved. ` +
    `Version: ${shortHash}. ` +
    `URL: ${url}`
})

// BibTeX citation
const bibtexCitation = computed(() => {
  const year = new Date().getFullYear()
  const month = new Date().toLocaleString('en-US', { month: 'short' }).toLowerCase()
  const url = window.location.href.split('?')[0]

  return `@misc{wings_atlas_${year},
  title = {Wings Atlas},
  author = {Meier, Joana and Dore, M. and {Meier Group}},
  year = {${year}},
  month = {${month}},
  note = {Data version ${shortHash}},
  howpublished = {\\url{${url}}},
}`
})

// Export to CSV
const coverageNote = computed(() => coverageText(dataset.regionalCoverage))

const exportCSV = () => {
  isExporting.value = true

  try {
    const data = filteredData.value
    if (data.length === 0) {
      alert('No data to export')
      return
    }

    const columns = [
      'id', 'scientific_name', 'genus', 'species', 'subspecies',
      'family', 'tribe', 'mimicry_ring', 'mimicry_ring_male', 'mimicry_ring_female', 'sequencing_status',
      'sequencing_tolid', 'sequencing_url',
      'source', 'country', 'lat', 'lng', 'sex', 'image_url'
    ]

    const headers = columns.map(col => ({
      label: col,
      value: row => {
        if (col === 'source') return displaySourceLabel(row.source)
        if (col === 'subspecies') {
          return row.subspecies === row.scientific_name ? '' : (row.subspecies ?? '')
        }
        return row[col]
      },
    }))
    // Omit UTF-8 BOM and keep LF line endings so R read.csv and pandas.read_csv read clean headers.
    const csv = rowsToCsv(headers, data, { newline: '\n' })
    downloadCsv(`ithomiini_data_${shortHash}_${Date.now()}${coverageSuffix(dataset.regionalCoverage)}.csv`, csv, { bom: false })

    exportSuccess.value = true
    setTimeout(() => { exportSuccess.value = false }, 3000)

  } catch (e) {
    log.export.error('CSV export failed:', e)
    alert('Export failed: ' + e.message)
  } finally {
    isExporting.value = false
  }
}

// Export to GeoJSON
const exportGeoJSON = () => {
  isExporting.value = true

  try {
    const geo = store.filteredGeoJSON
    if (!geo || !geo.features || geo.features.length === 0) {
      alert('No data to export')
      return
    }

    const exportData = {
      type: 'FeatureCollection',
      metadata: {
        ...(dataset.regionalCoverage.length && { regional_coverage: dataset.regionalCoverage }),
        title: 'Wings Atlas distribution data',
        version: shortHash,
        exportDate: new Date().toISOString(),
        recordCount: geo.features.length,
        source: 'https://rapidspeciation.github.io/ithomiini_maps/'
      },
      features: geo.features.map(f => ({
        ...f,
        properties: {
          ...materializeRow(f.properties),
          source: displaySourceLabel(f.properties?.source),
          subspecies: f.properties?.subspecies === f.properties?.scientific_name
            ? null
            : (f.properties?.subspecies ?? null),
        },
      }))
    }

    const json = JSON.stringify(exportData, null, 2)
    const blob = new Blob([json], { type: 'application/geo+json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `ithomiini_data_${shortHash}_${Date.now()}${coverageSuffix(dataset.regionalCoverage)}.geojson`
    link.click()
    URL.revokeObjectURL(url)

    exportSuccess.value = true
    setTimeout(() => { exportSuccess.value = false }, 3000)

  } catch (e) {
    log.export.error('GeoJSON export failed:', e)
    alert('Export failed: ' + e.message)
  } finally {
    isExporting.value = false
  }
}

// Copy citation
const copyCitation = (type = 'plain') => {
  const text = type === 'bibtex' ? bibtexCitation.value : citationText.value
  navigator.clipboard.writeText(text)
  citationCopied.value = true
  setTimeout(() => { citationCopied.value = false }, 2000)
}

// Active tab - use prop as initial value
const activeTab = ref(props.initialTab || 'export')

// The host plant maps come from their own GBIF download, cited beside the butterfly one.
const hostPlantDownload = computed(() => {
  const metadata = hostPlantStore.manifest?.metadata
  if (!metadata?.gbif_download_doi) return null
  return {
    doi: metadata.gbif_download_doi,
    url: metadata.gbif_download_doi_url || `https://doi.org/${metadata.gbif_download_doi}`,
    date: metadata.gbif_download_created?.slice(0, 10),
    records: metadata.gbif_download_records,
    nonCommercial: /licenses\/by-nc\/4\.0/.test(metadata.gbif_download_license || ''),
  }
})
watch(activeTab, tab => {
  if (tab === 'citation') {
    hostPlantStore.loadMetadata().catch(error => log.export.error('Host plant citation could not be loaded:', error))
  }
}, { immediate: true })
</script>

<template>
  <div class="export-panel">
    <!-- Header -->
    <div class="panel-header">
      <h3>Export & Citation</h3>
      <button class="btn-close" aria-label="Close" @click="emit('close')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M18 6 6 18M6 6l12 12"/>
        </svg>
      </button>
    </div>

    <!-- Tabs -->
    <div class="panel-tabs">
      <button
        :class="{ active: activeTab === 'export' }"
        @click="activeTab = 'export'"
      >
        Export Data
      </button>
      <button
        :class="{ active: activeTab === 'citation' }"
        @click="activeTab = 'citation'"
      >
        Citation
      </button>
    </div>

    <!-- Content -->
    <div class="panel-content">

      <!-- Export Data Tab -->
      <div v-if="activeTab === 'export'" class="tab-content">
        <div class="data-summary">
          <div class="summary-item">
            <span class="summary-value">{{ filteredData.length.toLocaleString() }}</span>
            <span class="summary-label">Records</span>
          </div>
          <div class="summary-item">
            <span class="summary-value">{{ shortHash }}</span>
            <span class="summary-label">Version</span>
          </div>
        </div>

        <p v-if="coverageNote" class="coverage-note" role="status"><strong>Regional subset</strong> {{ coverageNote }}</p>
        <p v-if="store.exportBlockReason" role="alert">{{ store.exportBlockReason }}</p>
        <div v-else class="export-options">
          <button
            class="export-btn"
            @click="exportCSV"
            :disabled="isExporting || filteredData.length === 0"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            <div class="btn-text">
              <span class="btn-title">Download CSV</span>
              <span class="btn-desc">Spreadsheet format</span>
            </div>
          </button>

          <button
            class="export-btn"
            @click="exportGeoJSON"
            :disabled="isExporting || filteredData.length === 0"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            <div class="btn-text">
              <span class="btn-title">Download GeoJSON</span>
              <span class="btn-desc">GIS/mapping format</span>
            </div>
          </button>

          <button class="export-btn" @click="emit('figure')">
            <div class="btn-text">
              <span class="btn-title">Open Figure Export</span>
              <span class="btn-desc">PNG, Hybrid SVG or R ZIP</span>
            </div>
          </button>
        </div>

        <Transition name="fade">
          <div v-if="exportSuccess && activeTab === 'export'" class="success-toast">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
              <polyline points="22 4 12 14.01 9 11.01"/>
            </svg>
            Export complete!
          </div>
        </Transition>

      </div>

      <!-- Citation Tab -->
      <div v-if="activeTab === 'citation'" class="tab-content">
        <div class="citation-section">
          <label class="citation-label">Plain Text</label>
          <div class="citation-box">
            <p class="citation-text">{{ citationText }}</p>
            <button
              class="copy-btn"
              @click="copyCitation('plain')"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
              </svg>
              Copy
            </button>
          </div>
        </div>

        <div class="citation-section">
          <label class="citation-label">BibTeX</label>
          <div class="citation-box bibtex">
            <pre class="citation-code">{{ bibtexCitation }}</pre>
            <button
              class="copy-btn"
              @click="copyCitation('bibtex')"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
              </svg>
              Copy
            </button>
          </div>
        </div>

        <div class="citation-info">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10"/>
            <line x1="12" y1="16" x2="12" y2="12"/>
            <line x1="12" y1="8" x2="12.01" y2="8"/>
          </svg>
          <p>
            Citations include a version hash for reproducibility.
            The URL preserves your current filter settings.
          </p>
        </div>

        <!-- Doré et al. (2022) CC-BY-4.0 Data Attribution -->
        <div class="gbif-citation-section dore-citation-section">
          <label class="citation-label">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/>
              <path d="M12 16v-4"/>
              <path d="M12 8h.01"/>
            </svg>
            Doré et al. (2022) Data Attribution (CC-BY-4.0)
          </label>
          <div class="gbif-citation-box">
            <p class="gbif-citation-text">
              Published Ithomiini 0.25° grid-cell occurrences (19,271 species-level rows) from Willmott et al. (2021) / Doré et al. (2022)
              and subspecies mimicry classification from Doré et al. (2021), licensed under
              <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC-BY-4.0</a>.
              Modified from the source Zenodo archives (standardized country names, taxonomic curation, normalized <code>TICIDAM</code> to <code>Ticida-M</code>, and mapped to the Wings Atlas schema).
            </p>
            <div class="dore-links">
              <a
                href="https://doi.org/10.5281/zenodo.5777452"
                target="_blank"
                rel="noopener noreferrer"
                class="gbif-link"
              >
                Grid-cell records (doi:10.5281/zenodo.5777452)
              </a>
              <a
                href="https://doi.org/10.5281/zenodo.5777463"
                target="_blank"
                rel="noopener noreferrer"
                class="gbif-link"
              >
                Mimicry classification (doi:10.5281/zenodo.5777463)
              </a>
            </div>
          </div>
        </div>

        <!-- Pérochon et al. (2025) CC-BY-4.0 Data Attribution -->
        <div class="gbif-citation-section perochon-citation-section">
          <label class="citation-label">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/>
              <path d="M12 16v-4"/>
              <path d="M12 8h.01"/>
            </svg>
            Pérochon et al. (2025) Data Attribution (CC-BY-4.0)
          </label>
          <div class="gbif-citation-box">
            <p class="gbif-citation-text">
              Heliconiini mimicry classification and type specimen plates (photos by Chris Jiggins) from
              Pérochon et al. (2025), <i>Global Ecology and Biogeography</i> 34(9): e70127, licensed under
              <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC-BY-4.0</a>.
              Modified from the source Zenodo archive (ring names in title case, genus and subspecies names matched to the atlas taxonomy,
              <i>Heliconius nattereri</i> rings assigned by sex, and plates cropped and resized).
            </p>
            <div class="dore-links">
              <a
                href="https://doi.org/10.1111/geb.70127"
                target="_blank"
                rel="noopener noreferrer"
                class="gbif-link"
              >
                Article (doi:10.1111/geb.70127)
              </a>
              <a
                href="https://doi.org/10.5281/zenodo.17236958"
                target="_blank"
                rel="noopener noreferrer"
                class="gbif-link"
              >
                Mimicry classification (doi:10.5281/zenodo.17236958)
              </a>
            </div>
          </div>
        </div>

        <!-- GBIF Data Citation -->
        <div v-if="store.gbifCitation" class="gbif-citation-section">
          <label class="citation-label">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/>
              <path d="M12 16v-4"/>
              <path d="M12 8h.01"/>
            </svg>
            GBIF download before spatial screening
          </label>
          <div class="gbif-citation-box">
            <p class="gbif-citation-text">Neotropical Ithomiini, Heliconiini and Haeterini · {{ store.gbifCitation.citation_text }}</p>
            <a
              v-if="store.gbifCitation.doi_url"
              :href="store.gbifCitation.doi_url"
              target="_blank"
              rel="noopener noreferrer"
              class="gbif-link"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                <polyline points="15 3 21 3 21 9"/>
                <line x1="10" y1="14" x2="21" y2="3"/>
              </svg>
              View on GBIF
            </a>
            <div class="gbif-stats">
              <div v-for="(count, source) in store.gbifCitation.dataset_breakdown" :key="source" class="stat">
                <span class="stat-value">{{ count.toLocaleString() }}</span>
                <span class="stat-label">{{ source }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Host plant GBIF download -->
        <div v-if="hostPlantDownload" class="gbif-citation-section host-plant-citation-section">
          <label class="citation-label">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/>
              <path d="M12 16v-4"/>
              <path d="M12 8h.01"/>
            </svg>
            GBIF download for the host plant maps
          </label>
          <div class="gbif-citation-box">
            <p class="gbif-citation-text">
              Host plant points and photos · GBIF Occurrence Download {{ hostPlantDownload.url }}<template v-if="hostPlantDownload.date">
              created on {{ hostPlantDownload.date }}</template><template v-if="hostPlantDownload.records">
              ({{ hostPlantDownload.records.toLocaleString() }} records before filtering)</template>.
              <template v-if="hostPlantDownload.nonCommercial">
                Licensed under
                <a href="https://creativecommons.org/licenses/by-nc/4.0/" target="_blank" rel="noopener noreferrer">CC BY-NC 4.0</a>.
              </template>
            </p>
            <a :href="hostPlantDownload.url" target="_blank" rel="noopener noreferrer" class="gbif-link">
              Host plant records (doi:{{ hostPlantDownload.doi }})
            </a>
          </div>
        </div>

        <Transition name="fade">
          <div v-if="citationCopied" class="success-toast">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
              <polyline points="22 4 12 14.01 9 11.01"/>
            </svg>
            Citation copied!
          </div>
        </Transition>
      </div>
    </div>
  </div>
</template>

<style scoped>
.export-panel {
  background: var(--color-bg-secondary);
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
  width: 420px;
  max-width: 95vw;
  max-height: 90vh;
  max-height: 90dvh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* Header */
.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--color-border);
}

.panel-header h3 {
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--color-text-primary);
  margin: 0;
}

.btn-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  background: transparent;
  border: none;
  border-radius: 6px;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: all 0.2s;
}

.btn-close:hover {
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
}

.btn-close svg {
  width: 18px;
  height: 18px;
}

/* Tabs */
.panel-tabs {
  display: flex;
  gap: 4px;
  padding: 8px 16px;
  background: var(--color-bg-primary);
}

.panel-tabs button {
  flex: 1;
  padding: 10px 16px;
  background: transparent;
  border: none;
  border-radius: 6px;
  color: var(--color-text-muted);
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
}

.panel-tabs button:hover {
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
}

.panel-tabs button.active {
  background: var(--color-accent);
  color: var(--color-on-accent);
}

/* Content */
.panel-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
}

.tab-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* Data Summary */
.data-summary {
  display: flex;
  gap: 16px;
}

.summary-item {
  flex: 1;
  background: var(--color-bg-tertiary);
  border-radius: 8px;
  padding: 16px;
  text-align: center;
}

.summary-value {
  display: block;
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--color-accent-text);
  font-variant-numeric: tabular-nums;
}

.summary-label {
  font-size: 0.75rem;
  color: var(--color-text-muted);
  text-transform: uppercase;
  letter-spacing: 1px;
}

/* Export Options */
.export-options {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.export-btn {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  color: var(--color-text-primary);
  cursor: pointer;
  transition: all 0.2s;
  text-align: left;
}

.export-btn:hover:not(:disabled) {
  background: var(--color-bg-hover);
  border-color: var(--color-accent);
}

.export-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.export-btn svg {
  width: 24px;
  height: 24px;
  color: var(--color-accent-text);
  flex-shrink: 0;
}

.btn-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.btn-title {
  font-size: 0.95rem;
  font-weight: 500;
}

.btn-desc {
  font-size: 0.75rem;
  color: var(--color-text-muted);
}

/* Citation Section */
.citation-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.citation-label {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--color-text-secondary);
  text-transform: uppercase;
  letter-spacing: 1px;
}

.citation-box {
  position: relative;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  padding: 14px;
  padding-right: 70px;
}

.citation-text {
  font-size: 0.85rem;
  color: var(--color-text-primary);
  line-height: 1.6;
  margin: 0;
  word-break: break-word;
}

.citation-box.bibtex {
  padding-right: 14px;
  padding-bottom: 50px;
}

.citation-code {
  font-family: var(--font-family-mono, monospace);
  font-size: 0.75rem;
  color: var(--color-text-secondary);
  line-height: 1.5;
  margin: 0;
  white-space: pre-wrap;
  word-break: break-all;
}

.copy-btn {
  position: absolute;
  top: 10px;
  right: 10px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border);
  border-radius: 4px;
  color: var(--color-text-secondary);
  font-size: 0.75rem;
  cursor: pointer;
  transition: all 0.2s;
}

.citation-box.bibtex .copy-btn {
  top: auto;
  bottom: 10px;
}

.copy-btn:hover {
  background: var(--color-accent);
  color: var(--color-on-accent);
  border-color: var(--color-accent);
}

.copy-btn svg {
  width: 12px;
  height: 12px;
}

/* Citation Info */
.citation-info {
  display: flex;
  gap: 10px;
  padding: 12px;
  background: rgb(var(--color-accent-rgb) / 0.1);
  border-radius: 8px;
  font-size: 0.8rem;
  color: var(--color-text-secondary);
}

.citation-info svg {
  width: 18px;
  height: 18px;
  color: var(--color-accent-text);
  flex-shrink: 0;
  margin-top: 2px;
}

.citation-info p {
  margin: 0;
  line-height: 1.5;
}

/* GBIF Data Citation */
.gbif-citation-section {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--color-border);
}

.gbif-citation-section .citation-label {
  display: flex;
  align-items: center;
  gap: 8px;
}

.gbif-citation-section .citation-label svg {
  width: 16px;
  height: 16px;
  color: var(--color-accent-text);
}

.gbif-citation-box {
  margin-top: 8px;
  padding: 12px;
  background: var(--color-bg-primary);
  border-radius: 6px;
  border: 1px solid var(--color-border);
}

.gbif-citation-text {
  font-size: 0.75rem;
  color: var(--color-text-secondary);
  line-height: 1.5;
  margin: 0 0 12px 0;
}

.gbif-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: rgb(var(--color-accent-rgb) / 0.1);
  border: 1px solid rgb(var(--color-accent-rgb) / 0.3);
  border-radius: 4px;
  color: var(--color-accent-text);
  font-size: 0.75rem;
  text-decoration: none;
  transition: all 0.2s;
}

.gbif-link:hover {
  background: rgb(var(--color-accent-rgb) / 0.2);
  border-color: rgb(var(--color-accent-rgb) / 0.5);
}

.gbif-link svg {
  width: 14px;
  height: 14px;
}

.dore-links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.gbif-stats {
  display: flex;
  gap: 16px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--color-border);
}

.gbif-stats .stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.gbif-stats .stat-value {
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-accent-text);
}

.gbif-stats .stat-label {
  font-size: 0.7rem;
  color: var(--color-text-muted);
}

/* Success Toast */
.success-toast {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  background: var(--color-accent);
  color: var(--color-on-accent);
  border-radius: 8px;
  font-size: 0.85rem;
  font-weight: 500;
}

.success-toast svg {
  width: 18px;
  height: 18px;
}

/* Transitions */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* Responsive */
@media (max-width: 480px) {
  .export-panel {
    width: 100%;
    max-width: 100%;
    border-radius: 0;
    max-height: 100vh;
    max-height: 100dvh;
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }

  .data-summary {
    flex-direction: column;
  }
}
</style>

<style scoped>
.coverage-note { margin-bottom: 12px; padding: 10px 12px; border: 1px solid var(--color-warning-text); border-radius: 8px; color: var(--color-text-primary); font-size: 13px; }
.coverage-note strong { margin-right: 4px; color: var(--color-warning-text); }
</style>
