<script>
import HostPlantsLink from './HostPlantsLink.vue'
import { ref as moduleRef } from 'vue'
// Shared by every popup instance: whether the genome line starts expanded.
const genomeExpandedPreference = moduleRef(false)
</script>

<script setup>
import { mimicryLabel } from '../utils/mimicry'
import { computed, nextTick, ref, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { ChevronLeft, ChevronRight, CircleDot, ExternalLink } from 'lucide-vue-next'
import { useDataStore } from '../stores/data'
import { formatRecordDate } from '../utils/dateHelpers'
import SpecimenStatus from './SpecimenStatus.vue'
import { SANGER } from '../utils/sequencing'
import { displaySourceLabel } from '../utils/constants'
import {
  formatAssemblyAutosomes,
  formatAssemblyAutosomesTooltip,
  formatChromosomeCount,
  getGoatUrl,
  parseBioprojectIds,
} from '../utils/goatHelpers'
import { usePopupSelection } from '../composables/usePopupSelection'
import { computeClusterStats, countUniqueIndividuals } from '../utils/clusterStats'
import { siteGridLabelFor } from '../utils/sites'
import { countDistinctSpecies } from '../utils/taxonRank'
import { groupCollectionSites, recordedPointsForFeatures } from '../utils/collectionSites'
import LocalityMapLink from './LocalityMapLink.vue'
import WingPhoto from './WingPhoto.vue'
import SplitWingComposite from './SplitWingComposite.vue'
import { useWingPhoto, ventralPhoto } from '../composables/useWingPhoto'
import { ensureWingSplitMeta, useWingBoxes } from '../composables/useWingBoxes'
import { evaluatePairSplitEligibility } from '../utils/wingComposite'
import { extractGoogleDriveFileId } from '../utils/imageProxy'
import PopupRecordNav from './PopupRecordNav.vue'
import PopupTaxon from './PopupTaxon.vue'
import { useAreaSummaryStore } from '../stores/areaSummary'
import { genomeFactLabel, photoCredit, placeLabel } from '../utils/popupFacts'

const props = defineProps({
  coordinates: {
    type: Object, // { lat, lng }
    required: true
  },
  points: {
    type: Array, // Array of point properties at this location
    required: true
  },
  initialSpecies: {
    type: String,
    default: null
  },
  initialSubspecies: {
    type: String,
    default: null
  },
  // Cluster-specific props
  isCluster: {
    type: Boolean,
    default: false
  },
  clusterStats: {
    type: Object, // { locationCount, countries, countriesFormatted, radiusKm, ... }
    default: null
  },
  spreadKm: {
    type: Number,
    default: null
  }
})

const emit = defineEmits(['close', 'open-gallery', 'toggle-dock', 'focus-site', 'layout-change'])

const store = useDataStore()
const area = useAreaSummaryStore()
const showAllClusterSites = ref(false)
const summaryStats = computed(() => props.clusterStats || computeClusterStats(props.points, props.coordinates.lat, props.coordinates.lng, { gridKm: store.siteGridKm }))
const effectiveSpreadKm = computed(() => {
  if (props.spreadKm !== null && Number.isFinite(props.spreadKm)) return props.spreadKm
  return summaryStats.value?.radiusKm ?? 0
})
const gridCellBadge = computed(() => {
  if (props.isCluster || !(store.siteGridKm > 0)) return null
  if (!(effectiveSpreadKm.value > 0.05)) return null
  return `${siteGridLabelFor(store.siteGridKm)} grid`
})
const gridCellBadgeTitle = computed(() =>
  gridCellBadge.value
    ? `Grouped centroid of records within this ${siteGridLabelFor(store.siteGridKm)} cell (display only)`
    : ''
)
const clusterSites = computed(() => props.isCluster ? groupCollectionSites(props.points).filter(site => site.named) : [])
const visibleClusterSites = computed(() => showAllClusterSites.value ? clusterSites.value : clusterSites.value.slice(0, 4))
const locationSite = computed(() => ({ recordedPoints: recordedPointsForFeatures(props.points) }))

// Group points by species
const groupedBySpecies = computed(() => {
  return store.groupPointsBySpecies(props.points)
})

// Get sorted species list (by count, with photos first)
const speciesList = computed(() => {
  return store.getSpeciesWithPhotos(props.points)
})

const points = computed(() => props.points)

const {
  selectedSpecies,
  selectedSubspecies,
  selectedIndividualIndex,
  subspeciesList,
  individualsList,
  selectSpecies,
  selectSubspecies
} = usePopupSelection(points, groupedBySpecies, speciesList, {
  initialSpecies: computed(() => props.initialSpecies),
  initialSubspecies: computed(() => props.initialSubspecies)
})

// The card steps through every record of the species here, whatever its subspecies.
const speciesRecords = computed(() => subspeciesList.value.length
  ? subspeciesList.value.flatMap(({ name }) => groupedBySpecies.value[selectedSpecies.value].subspecies[name].individuals
      .map((record, index) => ({ record, index, subspecies: name })))
  : individualsList.value.map((record, index) => ({ record, index })))
const recordIndex = computed({
  get: () => Math.max(0, speciesRecords.value.findIndex(({ subspecies, index }) =>
    index === selectedIndividualIndex.value && (!subspecies || subspecies === selectedSubspecies.value))),
  set: at => {
    const { subspecies, index } = speciesRecords.value[at]
    if (subspecies) selectSubspecies(subspecies)
    selectedIndividualIndex.value = index
  },
})

// Current individual based on selection
const currentIndividual = computed(() => {
  const list = individualsList.value
  if (list.length === 0) return null
  const idx = Math.min(selectedIndividualIndex.value, list.length - 1)
  return list[idx]
})

// Get photo for current individual (with fallback)
const currentPhoto = computed(() => {
  if (!currentIndividual.value) return null
  return store.getPhotoForItem(currentIndividual.value)
})

// The popup photo tries the same sources as the gallery and table; when every one fails the box says "No photo"
// and stops offering the gallery.
const picturedSpecimen = computed(() => currentPhoto.value?.sameIndividual
  ? currentIndividual.value
  : { image_url: currentPhoto.value?.url, id: currentPhoto.value?.fromId,
      ventral_image_url: currentPhoto.value?.ventral_image_url, image_side: currentPhoto.value?.image_side })
const photos = computed(() => [picturedSpecimen.value, ventralPhoto(picturedSpecimen.value)].filter(Boolean))
const { splitMetaStatus } = useWingBoxes()
const { info: popupDorsalInfo } = useWingPhoto(() => photos.value.length === 2 ? photos.value[0] : null)
const { info: popupVentralInfo } = useWingPhoto(() => photos.value.length === 2 ? photos.value[1] : null)
watch(photos, list => {
  if (list.length === 2 && list.some(p => extractGoogleDriveFileId(p?.image_url))) {
    ensureWingSplitMeta()
  }
}, { immediate: true })
const canSplitPopup = computed(() => {
  if (photos.value.length !== 2) return false
  return evaluatePairSplitEligibility({
    dorsalInfo: popupDorsalInfo.value,
    ventralInfo: popupVentralInfo.value,
    splitMetaStatus: splitMetaStatus.value,
  }).eligible
})
// Desktop defaults to classic Dorsal/Ventral tabs with a 1-click Split (D | V) toggle;
// compact mobile viewports default directly to Split (D | V) when eligible.
const isCompactViewport = useMediaQuery('(max-width: 767.98px)')
const popupView = ref('dorsal')
const userPickedPopupView = ref(false)
const failedSides = ref(new Set())
const selectPopupView = (mode) => {
  userPickedPopupView.value = true
  popupView.value = mode
}
watch([currentIndividual, () => currentPhoto.value?.url], () => {
  userPickedPopupView.value = false
  popupView.value = canSplitPopup.value && isCompactViewport.value ? 'split' : 'dorsal'
  failedSides.value.clear()
}, { immediate: true })
watch([canSplitPopup, isCompactViewport], ([splitReady, compact]) => {
  if (!splitReady && popupView.value === 'split') {
    popupView.value = 'dorsal'
  } else if (!userPickedPopupView.value) {
    popupView.value = splitReady && compact ? 'split' : 'dorsal'
  }
})
const activeSideIndex = computed(() => (popupView.value === 'ventral' ? 1 : 0))
const isPopupSplit = computed(() => popupView.value === 'split' && canSplitPopup.value && !failedSides.value.size)
const hasPhoto = computed(() => Boolean(currentPhoto.value?.url) && failedSides.value.size < photos.value.length)
function photoFailed(index) {
  failedSides.value.add(index)
  if (popupView.value === 'split' || activeSideIndex.value === index) {
    popupView.value = index === 0 ? 'ventral' : 'dorsal'
  }
}
// The card never names a specimen by its ID, which is only copied from the footer.
const photoAlt = index => {
  const { source, scientific_name: name } = currentIndividual.value || {}
  if (source === 'iNaturalist') return `${name}, field photograph`
  return `${name}, ${index || picturedSpecimen.value?.image_side === 'ventral' ? 'ventral' : 'dorsal'} side`
}
const credit = computed(() => hasPhoto.value && currentPhoto.value?.sameIndividual ? photoCredit(currentIndividual.value) : null)
const observationSite = computed(() => currentIndividual.value?.source === 'iNaturalist' ? 'iNaturalist' : 'GBIF')
const expandBtn = ref(null)

// Total counts (species count excludes genus/higher-rank/placeholder rows;
// taxonGroupCount keeps all observations browsable in the popup overview)
const taxonGroupCount = computed(() => Object.keys(groupedBySpecies.value).length)
const totalSpecies = computed(() => props.clusterStats?.speciesCount ?? countDistinctSpecies(props.points))
const totalRecords = computed(() => props.isCluster ? summaryStats.value?.recordCount ?? props.points.length : props.points.length)
const totalIndividuals = computed(() => props.clusterStats?.individualCount ?? countUniqueIndividuals(props.points))
const hasDuplicateRecords = computed(() => totalRecords.value !== totalIndividuals.value)

// Format radius similar to scale bar (round to nice numbers)
const formattedRadius = computed(() => {
  if (!summaryStats.value?.radiusKm) return null
  const km = summaryStats.value.radiusKm

  if (km < 0.1) {
    // Less than 100m - show in meters
    const m = km * 1000
    if (m >= 10) return Math.round(m) + ' m'
    return m.toFixed(1) + ' m'
  } else if (km < 1) {
    // Less than 1km - show in meters, rounded to nearest 10m
    const m = km * 1000
    if (m >= 100) return Math.round(m / 10) * 10 + ' m'
    return Math.round(m) + ' m'
  } else if (km < 10) {
    // 1-10km - show with one decimal
    return km.toFixed(1) + ' km'
  } else if (km < 100) {
    // 10-100km - round to nearest integer
    return Math.round(km) + ' km'
  } else {
    // 100+km - round to nearest 10km
    return Math.round(km / 10) * 10 + ' km'
  }
})

// Sex counts
const maleCount = computed(() => props.points.filter(p => p.sex === 'male').length)
const femaleCount = computed(() => props.points.filter(p => p.sex === 'female').length)

const plural = (count, one, many) => (count === 1 ? one : many)
// Counts read 4,232 like the record total in the sidebar and the legend, not 4232.
const num = (count) => (typeof count === 'number' ? count.toLocaleString() : count)

// Open gallery with current selection
const openGallery = (fromPhoto = false) => {
  // A click on the photo leaves focus on the page; put it on the expand button so it comes back here when the
  // gallery closes.
  if (fromPhoto === true) expandBtn.value?.focus({ preventScroll: true })
  // Set gallery selection in store
  store.gallerySelection = {
    species: selectedSpecies.value,
    subspecies: selectedSubspecies.value,
    individualId: currentPhoto.value?.fromId ?? currentIndividual.value?.id,
    photoUrl: currentPhoto.value?.url
  }
  // Emit to open gallery
  emit('open-gallery')
}

const goatInfo = computed(() => {
  if (!selectedSpecies.value) return null
  return store.getGoatForSpecies(selectedSpecies.value)
})

const normalizedChr = computed(() => {
  if (!selectedSpecies.value) return null
  return store.getChromosomeNumber(selectedSpecies.value)
})

const isEstimated = (field) => field?.source === 'ancestor'

const goatSourceLabel = (field) => {
  if (!field || field.source !== 'ancestor') return ''
  return `Estimated from ${field.aggregation_rank || 'relatives'}`
}

const goatTaxonUrl = computed(() => {
  return getGoatUrl(selectedSpecies.value, store.getGoatForSpecies)
})

// ── Site / cluster summary ───────────────────────────────────────────────
// Sites with several species (and every cluster) open on a species overview;
// choosing a species shows the specimen view below.
const view = ref(null)
watch(() => props.points, () => { view.value = null; listPlace = null })
const hasSummary = computed(() => props.isCluster || taxonGroupCount.value > 1)
const showSummary = computed(() =>
  hasSummary.value && (view.value ?? (props.initialSpecies ? 'detail' : 'summary')) === 'summary')
// The list keeps its place while a record is open: how far it and what scrolls around it were, and the row used.
const card = ref(null)
let listPlace = null
async function openSpecies(species) {
  listPlace = { species, list: card.value.querySelector('.species-summary').scrollTop,
    around: [card.value, card.value.closest('.detail-panel-body')].filter(Boolean).map(el => [el, el.scrollTop]) }
  selectSpecies(species)
  view.value = 'detail'
  await nextTick()
  for (const [el] of listPlace.around) el.scrollTop = 0
  card.value?.querySelector('.popup-back')?.focus({ preventScroll: true })
}
async function backToList() {
  view.value = 'summary'
  await nextTick()
  const place = listPlace
  const list = card.value?.querySelector('.species-summary')
  if (!list) return
  if (place) {
    list.scrollTop = place.list
    for (const [el, top] of place.around) el.scrollTop = top
  }
  const row = [...list.querySelectorAll('.species-row')].find(({ dataset }) => dataset.species === (place?.species ?? selectedSpecies.value))
  row?.focus({ preventScroll: Boolean(place) })
}
// The specimen view is taller; let the map keep the card on screen.
watch(showSummary, () => emit('layout-change'), { flush: 'post' })

const mostCommon = (values) => {
  const counts = new Map()
  for (const value of values) {
    if (!value || value === 'Unknown') continue
    counts.set(value, (counts.get(value) || 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null
}
const siteName = computed(() => mostCommon(props.points.map(point => point.collection_location)))
const siteCountry = computed(() => mostCommon(props.points.map(point => point.country)))

// Where and when the current record was made: its own coordinates, not the middle of its grid cell or cluster.
const place = computed(() => {
  const record = currentIndividual.value
  return placeLabel(record?.collection_location || record?.locality || record?.location, record?.country)
})
const recordCoordinates = computed(() => Number.isFinite(currentIndividual.value?.lat) ? currentIndividual.value : props.coordinates)
const recordSite = computed(() => ({ recordedPoints: recordedPointsForFeatures([currentIndividual.value].filter(Boolean)) }))
const recordSex = computed(() => ['male', 'female'].includes(currentIndividual.value?.sex) ? currentIndividual.value.sex : null)
const mimicryRing = computed(() => {
  const ring = currentIndividual.value?.mimicry_ring
  return ring && ring !== 'Unknown' ? mimicryLabel(currentIndividual.value) : null
})

const speciesRows = computed(() => {
  const plan = store.colorPlan
  const rows = Object.entries(groupedBySpecies.value).map(([species, group]) => {
    const records = Object.values(group.subspecies).flatMap(subspecies => subspecies.individuals)
    const colors = [...new Set(records.map(record => plan.colorForRecord(record)))].slice(0, 4)
    return { species, count: group.count, colors }
  })
  return rows.sort((a, b) => b.count - a.count || a.species.localeCompare(b.species))
})
const maxSpeciesCount = computed(() => Math.max(1, ...speciesRows.value.map(row => row.count)))

// Collapsed by default; the choice holds for later popups in this session.
const genomeExpanded = ref(genomeExpandedPreference.value)
watch(genomeExpanded, value => {
  genomeExpandedPreference.value = value
  emit('layout-change')
}, { flush: 'post' })

// "≈" marks values GoaT estimates from related taxa rather than this species.
const genomeFacts = computed(() => {
  const info = goatInfo.value
  if (!info) return []
  const mark = field => (isEstimated(field) ? '≈' : '')
  const chr = normalizedChr.value
  return [
    info.genome_size && `${mark(info.genome_size)}${store.formatGenomeSize(info.genome_size.value)}`,
    chr && `Chr ${mark(chr)}${formatChromosomeCount(chr)}`,
    info.assembly_level && `${mark(info.assembly_level)}${String(info.assembly_level.value).toLowerCase()}`,
  ].filter(Boolean)
})
const genomeLabels = computed(() => genomeFacts.value.map(genomeFactLabel))

const bioprojects = computed(() => {
  const bp = goatInfo.value?.bioproject
  return bp?.source === 'direct' ? parseBioprojectIds(bp.value) : []
})
</script>

<template>
  <div ref="card" class="point-popup" :class="{ 'cluster-popup': isCluster }">
    <div class="popup-actions">
      <button type="button" class="popup-action-btn" @click="emit('toggle-dock')" title="Dock to right panel" aria-label="Dock to right panel">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="3" y="3" width="18" height="18" rx="2"/>
          <path d="M9 3v18"/>
        </svg>
      </button>
      <button type="button" class="popup-action-btn" @click="emit('close')" title="Close" aria-label="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="18" y1="6" x2="6" y2="18"/>
          <line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </div>

    <!-- Summary: who is here, before any single specimen -->
    <div v-if="showSummary" class="site-summary">
      <header class="summary-header">
        <div class="summary-place">
          <span class="summary-name">{{ isCluster ? (clusterSites.length ? `${num(clusterSites.length)} ${plural(clusterSites.length, 'site', 'sites')}` : 'Several sites') : (placeLabel(siteName, siteCountry) || 'Unnamed site') }}</span>
          <LocalityMapLink v-if="!isCluster" :site="locationSite" />
        </div>
        <div class="summary-meta">
          <template v-if="isCluster">
            {{ summaryStats?.countriesFormatted }}<template v-if="formattedRadius"> · {{ formattedRadius }} radius</template>
          </template>
          <template v-else>
            <span class="coords">{{ coordinates.lat.toFixed(4) }}, {{ coordinates.lng.toFixed(4) }}</span>
            <span v-if="gridCellBadge" class="grid-cell-badge" :title="gridCellBadgeTitle"> · {{ gridCellBadge }}</span>
          </template>
        </div>
        <button v-if="!isCluster" type="button" class="summarise-btn" @click="area.open(coordinates)"><CircleDot :size="14" aria-hidden="true" /> Summarise this area</button>
      </header>

      <div class="location-stats summary-stats">
        <div class="stat">
          <span class="stat-value">{{ num(totalIndividuals) }}</span>
          <span class="stat-label">{{ plural(totalIndividuals, 'individual', 'individuals') }}</span>
        </div>
        <div class="stat">
          <span class="stat-value">{{ num(totalSpecies) }}</span>
          <span class="stat-label">species</span>
        </div>
        <div v-if="hasDuplicateRecords" class="stat">
          <span class="stat-value">{{ num(totalRecords) }}</span>
          <span class="stat-label">records</span>
        </div>
        <div v-if="!isCluster && (maleCount > 0 || femaleCount > 0)" class="sex-stats">
          <span v-if="maleCount > 0" class="sex-count male">♂ {{ num(maleCount) }}</span>
          <span v-if="femaleCount > 0" class="sex-count female">♀ {{ num(femaleCount) }}</span>
        </div>
      </div>

      <div v-if="isCluster && clusterSites.length" class="cluster-sites summary-block">
        <span class="section-label">Sites</span>
        <div v-for="site in visibleClusterSites" :key="site.id" class="cluster-site">
          <span class="cluster-site-label"><button type="button" :title="site.name" :aria-label="`Focus ${site.name} on map`" @click="emit('focus-site', site)">{{ site.name }}</button><small>{{ num(site.recordCount) }}</small></span>
          <LocalityMapLink :site="site" />
        </div>
        <button v-if="clusterSites.length > 4" type="button" class="cluster-sites-toggle" :aria-expanded="showAllClusterSites" @click="showAllClusterSites = !showAllClusterSites">
          {{ showAllClusterSites ? 'Show fewer sites' : `Show ${num(clusterSites.length - 4)} more ${plural(clusterSites.length - 4, 'site', 'sites')}` }}
        </button>
      </div>

      <div class="summary-block">
        <ul class="species-summary" :class="{ 'no-dots': !speciesRows.some(row => row.colors.length) }" :style="{ '--dot-col': `${Math.max(1, ...speciesRows.map(row => row.colors.length)) * 9 - 2}px` }">
          <li v-for="row in speciesRows" :key="row.species">
            <button type="button" class="species-row" :data-species="row.species" :title="`Show ${row.species} specimens`" @click="openSpecies(row.species)">
              <span v-if="row.colors.length || speciesRows.some(other => other.colors.length)" class="species-dots" aria-hidden="true">
                <span v-for="color in row.colors" :key="color" class="species-dot" :style="{ background: color }" />
              </span>
              <span class="species-row-name">{{ row.species }}</span>
              <span class="species-row-bar" aria-hidden="true"><span :style="{ width: `${100 * row.count / maxSpeciesCount}%` }" /></span>
              <span class="species-row-count">{{ num(row.count) }}</span>
              <ChevronRight :size="14" aria-hidden="true" class="species-row-chevron" />
            </button>
          </li>
        </ul>
      </div>
    </div>

    <div v-if="!showSummary && hasSummary" class="popup-crumbs">
      <button type="button" class="popup-back" @click="backToList">
        <ChevronLeft :size="16" aria-hidden="true" /> All species
      </button>
    </div>

    <div v-if="!showSummary" class="record-card">
      <!-- Without a row above the photo, the name goes there, beside the dock and close buttons. -->
      <PopupTaxon
        v-if="!hasSummary" class="taxon-first"
        :species="selectedSpecies" :subspecies="selectedSubspecies" :species-list="speciesList" :subspecies-list="subspeciesList"
        @species="selectSpecies" @subspecies="selectSubspecies" @toggle="emit('layout-change')"
      />
      <figure class="photo-figure">
      <div class="photo-container" :class="{ 'photo-openable': hasPhoto, 'photo-field': currentIndividual?.source === 'iNaturalist' }" @click="hasPhoto && openGallery(true)">
        <template v-if="hasPhoto">
          <SplitWingComposite
            v-if="isPopupSplit"
            :dorsal="photos[0]"
            :ventral="photos[1]"
            :width="800"
            :species-name="currentIndividual?.scientific_name || ''"
            compact
            loading="lazy"
            @side-error="({ side: failedName }) => photoFailed(failedName === 'Dorsal' ? 0 : 1)"
          />
          <!-- Load both previews together so switching sides is immediate. -->
          <template v-else>
            <WingPhoto
              v-for="(photo, index) in photos" :key="photo.image_url"
              :specimen="photo" :width="800"
              :alt="photoAlt(index)"
              :class="{ 'hidden-side': activeSideIndex !== index }"
              :aria-hidden="activeSideIndex !== index"
              loading="lazy"
              @error="photoFailed(index)"
            />
          </template>
          <span v-if="picturedSpecimen.image_side === 'ventral' || (activeSideIndex === 1 && failedSides.has(0))"
            class="wing-label">Ventral</span>
          <div v-else-if="photos.length === 2 && !failedSides.size" class="photo-sides"
            role="group" aria-label="Wing side" @click.stop>
            <button
              type="button"
              title="Dorsal"
              aria-label="Dorsal"
              :aria-pressed="popupView === 'dorsal'"
              @click="selectPopupView('dorsal')"
            >D</button>
            <button
              type="button"
              title="Ventral"
              aria-label="Ventral"
              :aria-pressed="popupView === 'ventral'"
              @click="selectPopupView('ventral')"
            >V</button>
            <button
              v-if="canSplitPopup"
              type="button"
              title="Split Dorsal and Ventral (D | V)"
              aria-label="Split dorsal and ventral"
              :aria-pressed="popupView === 'split'"
              @click="selectPopupView('split')"
            >Split</button>
          </div>
        </template>
        <div v-else class="no-photo">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
            <circle cx="8.5" cy="8.5" r="1.5"/>
            <polyline points="21 15 16 10 5 21"/>
          </svg>
          <span>No photo</span>
        </div>

        <!-- Photo indicator -->
        <div v-if="hasPhoto && !currentPhoto?.sameIndividual" class="photo-indicator">
          Another specimen of this species
        </div>

        <!-- Expand button -->
        <button
          v-if="hasPhoto"
          ref="expandBtn"
          class="expand-btn"
          type="button"
          title="View in Gallery"
          aria-label="Open photo in the gallery"
          @click.stop="openGallery"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="15 3 21 3 21 9"/>
            <polyline points="9 21 3 21 3 15"/>
            <line x1="21" y1="3" x2="14" y2="10"/>
            <line x1="3" y1="21" x2="10" y2="14"/>
          </svg>
        </button>
      </div>

      <figcaption v-if="credit || currentIndividual?.observation_url">
        <span>{{ credit }}</span>
        <a
          v-if="currentIndividual?.observation_url"
          :href="currentIndividual.observation_url" target="_blank" rel="noopener noreferrer" class="observation-link"
        >View on {{ observationSite }} <ExternalLink :size="13" aria-hidden="true" /></a>
      </figcaption>
      </figure>

      <PopupTaxon
        v-if="hasSummary"
        :species="selectedSpecies" :subspecies="selectedSubspecies" :species-list="speciesList" :subspecies-list="subspeciesList"
        @species="selectSpecies" @subspecies="selectSubspecies" @toggle="emit('layout-change')"
      />

      <!-- An iNaturalist observation is described by its photo and link; other records say where they come from. -->
      <dl v-if="recordSex || mimicryRing || currentIndividual?.source !== 'iNaturalist'" class="details-section">
        <div v-if="recordSex" class="detail-row">
          <dt>Sex</dt>
          <dd><span class="sex-symbol" :class="recordSex" aria-hidden="true">{{ recordSex === 'male' ? '♂' : '♀' }}</span> {{ recordSex === 'male' ? 'Male' : 'Female' }}</dd>
        </div>
        <div v-if="mimicryRing" class="detail-row">
          <dt>Mimicry ring</dt>
          <dd>{{ mimicryRing }}</dd>
        </div>
        <template v-if="currentIndividual?.source !== 'iNaturalist'">
          <div class="detail-row">
            <dt>Source</dt>
            <dd>{{ displaySourceLabel(currentIndividual?.source) }}</dd>
          </div>
          <div class="detail-row">
            <dt>{{ currentIndividual?.source === SANGER ? 'Sequencing' : 'Record type' }}</dt>
            <dd><SpecimenStatus :record="currentIndividual" /></dd>
          </div>
        </template>
      </dl>

      <section class="location-summary" aria-label="Locality">
        <div class="location-place">
          <span class="location-name">{{ place || 'Unnamed site' }}</span>
          <LocalityMapLink :site="recordSite" />
        </div>
        <div class="location-meta">
          <span v-if="currentIndividual?.observation_date" class="record-date" :title="currentIndividual.observation_date">{{ formatRecordDate(currentIndividual.observation_date) }}</span>
          <span class="coords">{{ recordCoordinates.lat.toFixed(4) }}, {{ recordCoordinates.lng.toFixed(4) }}</span>
          <HostPlantsLink :butterfly="selectedSpecies" />
          <button type="button" class="summarise-btn" @click="area.open(recordCoordinates)"><CircleDot :size="14" aria-hidden="true" /> Summarise this area</button>
        </div>
        <!-- One species with several records: what the overview would say about the site. -->
        <div v-if="!hasSummary && points.length > 1 && (maleCount > 0 || femaleCount > 0)" class="sex-stats">
          <span v-if="maleCount > 0" class="sex-count male">♂ {{ num(maleCount) }}</span>
          <span v-if="femaleCount > 0" class="sex-count female">♀ {{ num(femaleCount) }}</span>
          <span v-if="totalRecords - maleCount - femaleCount > 0" class="sex-count unknown">
            ? {{ num(totalRecords - maleCount - femaleCount) }}
          </span>
        </div>
      </section>
    </div>

    <!-- Species-level genome facts: one line, details on demand. -->
    <details
      v-if="!showSummary && !isCluster && goatInfo && !store.goatLoading"
      class="goat-section"
      :open="genomeExpanded"
      @toggle="genomeExpanded = $event.target.open"
    >
      <summary class="goat-header">
        <ChevronRight :size="14" aria-hidden="true" class="goat-chevron" />
        <span class="goat-title">Species genome</span>
        <a v-if="goatTaxonUrl" :href="goatTaxonUrl" target="_blank" rel="noopener noreferrer" class="goat-header-link" title="View on GoaT" @click.stop>
          GoaT
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="10" height="10">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
            <polyline points="15 3 21 3 21 9"/>
            <line x1="10" y1="14" x2="21" y2="3"/>
          </svg>
        </a>
        <span v-if="genomeLabels.length" class="goat-brief">
          <span v-for="fact in genomeLabels" :key="fact" :title="fact.endsWith(' est.') ? 'Estimated from related taxa' : undefined">{{ fact }}</span>
        </span>
      </summary>

      <div class="goat-grid">
        <div v-if="goatInfo.genome_size" class="goat-field">
          <span class="goat-label">Genome Size</span>
          <span class="goat-value" :class="{ estimated: isEstimated(goatInfo.genome_size) }">
            {{ store.formatGenomeSize(goatInfo.genome_size.value) }}
            <span v-if="isEstimated(goatInfo.genome_size)" class="est-badge" :title="goatSourceLabel(goatInfo.genome_size)">(est.)</span>
          </span>
        </div>

        <div v-if="normalizedChr" class="goat-field">
          <span class="goat-label">Chromosomes</span>
          <span class="goat-value" :class="{ estimated: isEstimated(normalizedChr) }">
            {{ formatChromosomeCount(normalizedChr) }}
            <span v-if="isEstimated(normalizedChr)" class="est-badge" :title="goatSourceLabel(normalizedChr)">(est.)</span>
          </span>
        </div>

        <div v-if="goatInfo.haploid_number && normalizedChr?.source !== 'direct'" class="goat-field">
          <span class="goat-label">n</span>
          <span class="goat-value" :class="{ estimated: isEstimated(goatInfo.haploid_number) }">
            {{ formatChromosomeCount(goatInfo.haploid_number) }}
            <span v-if="isEstimated(goatInfo.haploid_number)" class="est-badge" :title="goatSourceLabel(goatInfo.haploid_number)">(est.)</span>
          </span>
        </div>

        <div v-if="goatInfo.gc_percent" class="goat-field">
          <span class="goat-label">GC%</span>
          <span class="goat-value" :class="{ estimated: isEstimated(goatInfo.gc_percent) }">
            {{ typeof goatInfo.gc_percent.value === 'number' ? goatInfo.gc_percent.value.toFixed(1) + '%' : goatInfo.gc_percent.value }}
            <span v-if="isEstimated(goatInfo.gc_percent)" class="est-badge" :title="goatSourceLabel(goatInfo.gc_percent)">(est.)</span>
          </span>
        </div>

        <div v-if="goatInfo.busco_completeness" class="goat-field">
          <span class="goat-label">BUSCO</span>
          <span class="goat-value" :class="{ estimated: isEstimated(goatInfo.busco_completeness) }">
            {{ typeof goatInfo.busco_completeness.value === 'number' ? goatInfo.busco_completeness.value.toFixed(1) + '%' : goatInfo.busco_completeness.value }}
            <span v-if="isEstimated(goatInfo.busco_completeness)" class="est-badge" :title="goatSourceLabel(goatInfo.busco_completeness)">(est.)</span>
          </span>
        </div>

        <div v-if="goatInfo.assembly_level" class="goat-field goat-field-wide">
          <span class="goat-label">Assembly</span>
          <span class="goat-value" :class="{ estimated: isEstimated(goatInfo.assembly_level) }">
            {{ goatInfo.assembly_level.value }}
            <span v-if="isEstimated(goatInfo.assembly_level)" class="est-badge" :title="goatSourceLabel(goatInfo.assembly_level)">(est.)</span>
          </span>
        </div>

        <div v-if="goatInfo.assembly_chromosomes" class="goat-field goat-field-wide goat-assembly-autosomes">
          <span class="goat-label">Assembly karyotype (NCBI)</span>
          <span
            class="goat-value goat-autosome-summary"
            :title="formatAssemblyAutosomesTooltip(goatInfo.assembly_chromosomes)"
          >
            {{ formatAssemblyAutosomes(goatInfo.assembly_chromosomes) }}
          </span>
          <details class="assembly-sex-details">
            <summary>Per-assembly sex chromosomes</summary>
            <ul class="assembly-sex-list">
              <li v-for="asm in goatInfo.assembly_chromosomes.assemblies" :key="asm.accession">
                <code>{{ asm.accession }}</code><template v-if="asm.haplotype"> ({{ asm.haplotype }})</template>:
                {{ asm.autosomes }} autosomes · sex: {{ asm.sex_chromosomes?.length ? asm.sex_chromosomes.join(', ') : 'none in this assembly' }}<template v-if="asm.subspecies"> · <em>{{ asm.subspecies }}</em></template>
              </li>
            </ul>
          </details>
        </div>

        <div v-if="bioprojects.length" class="goat-field goat-field-wide">
          <span class="goat-label">BioProject{{ bioprojects.length > 1 ? 's' : '' }}</span>
          <span class="goat-bioprojects">
            <a
              v-for="id in bioprojects"
              :key="id"
              :href="`https://www.ncbi.nlm.nih.gov/bioproject/${id}`"
              target="_blank"
              rel="noopener noreferrer"
              class="goat-bioproject-link"
            >{{ id }}</a>
          </span>
        </div>
      </div>

      <div class="goat-citation">
        Challis et al. 2023, Wellcome Open Research, 8:24
      </div>
    </details>

    <PopupRecordNav
      v-if="!showSummary && currentIndividual"
      v-model:index="recordIndex" :records="speciesRecords.map(({ record }) => record)" :is-specimen="currentIndividual.source === SANGER"
    />
  </div>
</template>

<style scoped>
/* Four text sizes: 18 px for the name, 14 for lists, 13 for facts, 12 for labels. */
.point-popup {
  position: relative;
  box-sizing: border-box;
  width: 440px;
  max-width: calc(100vw - 24px);
  padding: 12px;
  background: var(--color-bg-primary);
  color: var(--color-text-primary);
  border: 1px solid var(--color-border-control);
  border-radius: 12px;
  box-shadow: 0 4px 20px var(--color-shadow-color);
  font-size: 13px;
  line-height: 1.35;
  /* The control border alone is 2.7:1 on the light photo background; a little text colour takes it past 3:1. */
  --photo-badge-border: color-mix(in srgb, var(--color-border-control) 75%, var(--color-text-primary));
}

/* Map popups scroll inside once they reach the room the map gives them (--popup-room, set by MapEngine's
   fitPopupToMap from the controls above and the map's bottom edge). */
:global(.enhanced-popup .point-popup) { max-height: var(--popup-room, none); overflow-y: auto; overscroll-behavior: contain; scrollbar-color: var(--color-border-light) transparent; }
:global(.enhanced-popup .point-popup.cluster-popup) { max-height: min(75vh, 650px, var(--popup-room, 100vh)); max-height: min(75dvh, 650px, var(--popup-room, 100dvh)); overflow-y: auto; overscroll-behavior: contain; scrollbar-color: var(--color-border-light) transparent; }

/* Dock and close stay in view when a tall card scrolls: a sticky row of no height at the top of the card, at the
   same place as before (8 px from the top and right edges). The margins cancel out, so nothing below moves. The
   sticky offset counts from inside the card's 12 px padding, hence -4 px. */
.popup-actions {
  position: sticky;
  top: -4px;
  height: 0;
  margin: -4px -4px 4px 0;
  display: flex;
  justify-content: flex-end;
  gap: 2px;
  z-index: 10;
}

.popup-action-btn {
  flex: none;
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  /* Opaque, the card's own colour: scrolled content passes under the buttons, not through them. */
  background: var(--color-bg-primary);
  border: none;
  color: var(--color-text-secondary);
  cursor: pointer;
  border-radius: 6px;
  transition: background-color 0.15s, color 0.15s;
}
.popup-action-btn:hover { background: var(--color-bg-tertiary); color: var(--color-text-primary); }
.popup-action-btn svg { width: 16px; height: 16px; }

button:focus-visible, a:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }

.record-card { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.taxon-first { padding-right: 60px; }

.photo-figure { margin: 0; }
.photo-container {
  position: relative;
  aspect-ratio: 4 / 3;
  background: var(--color-photo-mat);
  border-radius: 8px;
  overflow: hidden;
}
.photo-container:has(.no-photo) { aspect-ratio: auto; height: 72px; background: var(--color-bg-tertiary); }
.photo-container > img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
/* A field photograph fills its frame; a museum specimen is shown whole. */
.photo-field > img { object-fit: cover; }
.photo-container :deep(.split-badge) { border-color: var(--photo-badge-border); background: var(--color-bg-primary); color: var(--color-text-primary); font-size: 12px; }
.photo-container .hidden-side { opacity: 0; pointer-events: none; }
@media (prefers-reduced-motion: no-preference) {
  .photo-container > img { transition: opacity 150ms ease; }
}
figcaption { display: flex; justify-content: space-between; gap: 12px; margin-top: 6px; font-size: 12px; color: var(--color-text-secondary); }
.observation-link { position: relative; display: inline-flex; flex: none; align-items: center; gap: 4px; margin-left: auto; color: var(--color-accent-text); font-weight: 600; text-decoration: none; border-radius: 4px; }
.observation-link:hover { text-decoration: underline; }

.wing-label {
  position: absolute;
  top: 8px;
  right: 8px;
  padding: 1px 6px;
  border: 1px solid var(--photo-badge-border);
  border-radius: 6px;
  background: var(--color-bg-primary);
  color: var(--color-accent-text);
  font-size: 12px;
  font-weight: 600;
  pointer-events: none;
}

.photo-sides {
  position: absolute;
  right: 8px;
  bottom: 8px;
  z-index: 5;
  display: flex;
  padding: 2px;
  border: 1px solid var(--photo-badge-border);
  background: var(--color-bg-primary);
  box-shadow: 0 1px 5px #0005;
  border-radius: 8px;
}
.photo-sides button {
  min-width: 28px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-primary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.photo-sides button:hover { background: var(--color-accent-subtle); }
.photo-sides button[aria-pressed="true"] { background: var(--color-accent); color: var(--color-on-accent); }
.photo-container:has(.photo-indicator) .photo-sides { bottom: 34px; }

.no-photo {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--color-text-muted);
}
.no-photo svg { width: 28px; height: 28px; }

.photo-indicator {
  position: absolute;
  inset: auto 0 0;
  z-index: 5;
  padding: 4px 8px;
  background: var(--color-scrim);
  color: var(--color-on-scrim);
  font-size: 12px;
  text-align: center;
}

.expand-btn {
  position: absolute;
  bottom: 8px;
  left: 8px;
  z-index: 5;
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-scrim);
  border: none;
  border-radius: 6px;
  color: var(--color-on-scrim);
  cursor: pointer;
  transition: background-color 0.15s;
}
.expand-btn:hover { background: var(--color-info-fill); }
.expand-btn svg { width: 16px; height: 16px; }
.photo-container:has(.photo-indicator) .expand-btn { top: 8px; bottom: auto; }

.details-section { display: grid; gap: 4px; margin: 0; }
.detail-row { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 8px; }
.detail-row dt { color: var(--color-text-muted); }
.detail-row dd { margin: 0; overflow-wrap: anywhere; }
.detail-row dd :deep(.detail-value) { display: flex; flex-wrap: wrap; gap: 0 10px; }

/* Where and when, in one outlined group. */
.location-summary { padding: 8px 10px; border: 1px solid var(--color-accent); border-radius: 8px; }
.location-place { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.location-name { padding-top: 1px; font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.location-place :deep(.locality-map-link) { margin: -5px -5px -5px 0; }
.location-meta { gap: 2px 0; color: var(--color-text-secondary); }
/* Facts with a hairline between them; the one at the start of a wrapped line falls outside and is clipped. */
.location-meta, .goat-brief { display: flex; flex-wrap: wrap; overflow: hidden; }
.location-meta > *, .goat-brief > span { margin: 0 21px 0 -11px; padding-left: 10px; border-left: 1px solid var(--color-border-control); }
.coords { font-variant-numeric: tabular-nums; }
.summarise-btn { display: inline-flex; align-items: center; justify-self: start; align-self: flex-start; gap: 5px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--color-accent-text); font: inherit; font-weight: 600; cursor: pointer; }
.summarise-btn:hover { text-decoration: underline; }
.location-meta > .summarise-btn { margin: 0 0 0 auto; padding: 0; border: 0; }
.grid-cell-badge { white-space: nowrap; }

.sex-stats { display: flex; gap: 12px; }
.location-summary .sex-stats { margin-top: 6px; }
.sex-count { font-weight: 600; font-variant-numeric: tabular-nums; }
.sex-count.male, .sex-symbol.male { color: var(--color-sex-male); }
.sex-count.female, .sex-symbol.female { color: var(--color-sex-female); }
.sex-count.unknown { color: var(--color-text-muted); }

/* Site / cluster summary */
.site-summary { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
/* Leave room for the dock and close buttons in the top-right corner. */
.summary-header { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding-right: 60px; }
.summary-place { display: flex; align-items: center; gap: 4px; min-width: 0; }
.summary-name { font-size: 18px; font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; }
.summary-meta { color: var(--color-text-secondary); }
.location-stats { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 16px; }
.location-stats .sex-stats { margin-left: auto; }
.stat { display: flex; align-items: baseline; gap: 4px; }
.stat-value { font-size: 18px; font-weight: 700; color: var(--color-accent-text); font-variant-numeric: tabular-nums; }
.stat-label { color: var(--color-text-secondary); }
.section-label { color: var(--color-text-secondary); font-size: 12px; font-weight: 600; }

.species-summary { list-style: none; margin: 0; padding: 0; max-height: 300px; overflow-y: auto; border-top: 1px solid var(--color-border); }
.species-summary li + li { border-top: 1px solid var(--color-border); }
/* The dot column is as wide as the most dots in a row (7 px each), so one dot sits next to its name. */
.species-row { display: grid; grid-template-columns: var(--dot-col, 7px) minmax(0, 1fr) 64px minmax(28px, auto) 16px; align-items: center; gap: 8px; width: 100%; min-height: 34px; padding: 6px 4px; border: 0; background: transparent; color: var(--color-text-primary); font: inherit; text-align: left; cursor: pointer; transition: background-color 0.15s; }
.no-dots .species-row { grid-template-columns: minmax(0, 1fr) 64px minmax(28px, auto) 16px; }
.species-row:hover { background: var(--color-bg-tertiary); }
.species-row:focus-visible { outline-offset: -2px; }
.species-row:hover .species-row-chevron { color: var(--color-accent-text); }
.species-dots { display: flex; gap: 2px; }
.species-dot { width: 7px; height: 7px; border-radius: 50%; }
.species-row-name { font-size: 14px; font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.species-row-bar { height: 5px; border-radius: 3px; overflow: hidden; }
.species-row-bar > span { display: block; height: 100%; min-width: 3px; border-radius: 3px; background: var(--color-accent); }
.species-row-count { text-align: right; font-variant-numeric: tabular-nums; }
.species-row-chevron { color: var(--color-text-muted); }

.cluster-site { display: flex; align-items: center; gap: 6px; padding: 3px 0; border-bottom: 1px solid var(--color-border); }
.cluster-site-label { display: flex; align-items: baseline; gap: 6px; flex: 1; min-width: 0; }
.cluster-site-label > button { flex: 1; min-width: 0; min-height: 28px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 3px 0; border: 0; background: transparent; color: var(--color-text-primary); font: inherit; text-align: left; cursor: pointer; }
.cluster-site-label small { flex: none; color: var(--color-text-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.cluster-site-label > button:hover { color: var(--color-accent-text); text-decoration: underline; }
.cluster-sites-toggle { margin-top: 6px; padding: 4px 0; border: 0; background: transparent; color: var(--color-accent-text); font: inherit; font-weight: 600; cursor: pointer; }
.cluster-sites-toggle:hover { text-decoration: underline; }

.popup-crumbs { margin: -4px 60px 8px -4px; }
.popup-back { display: inline-flex; align-items: center; gap: 2px; min-height: 28px; padding: 2px 8px 2px 4px; border: 0; border-radius: 6px; background: transparent; color: var(--color-accent-text); font: inherit; font-weight: 600; cursor: pointer; }
.popup-back:hover { background: var(--color-bg-tertiary); }

/* GoaT genome line (expands to details) */
.goat-section {
  margin-top: 8px;
  border: 1px solid var(--color-info-text);
  border-radius: 8px;
  padding: 8px 10px;
}

.goat-section[open] {
  padding-bottom: 10px;
}

.goat-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  list-style: none;
  cursor: pointer;
  min-width: 0;
  border-radius: 4px;
}
.goat-header:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 4px; }

.goat-header::-webkit-details-marker {
  display: none;
}

.goat-section[open] .goat-header {
  margin-bottom: 8px;
}

.goat-chevron {
  flex-shrink: 0;
  color: var(--color-info-text);
  transition: transform 0.15s;
}

.goat-section[open] .goat-chevron {
  transform: rotate(90deg);
}

.goat-brief {
  flex: 1 0 100%;
  gap: 4px 0;
  font-size: 13px;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}
/* The open grid gives the same facts in full. */
.goat-section[open] .goat-brief { display: none; }

.goat-bioprojects {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
}


.goat-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-info-text);
}

.goat-header-link {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  font-weight: 500;
  color: var(--color-info-text);
  text-decoration: none;
  padding: 2px 6px;
  border-radius: 3px;
  transition: all 0.2s;
}

.goat-header-link:hover {
  background: rgb(var(--color-info-fill-rgb) / 0.15);
  color: var(--color-info-text);
}

.goat-grid {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 10px 12px;
}

.goat-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.goat-field-wide {
  grid-column: span 3;
}

.goat-label {
  font-size: 12px;
  color: var(--color-text-muted);
}

.goat-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

.goat-value.estimated {
  color: var(--color-text-secondary);
}

.est-badge {
  font-size: 12px;
  font-weight: 400;
  color: var(--color-warning-text);
  cursor: help;
}

.goat-bioproject-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  color: var(--color-info-text);
  text-decoration: none;
  font-weight: 500;
}

.goat-bioproject-link:hover {
  color: var(--color-info-text);
  text-decoration: underline;
}

.goat-autosome-summary {
  font-size: 0.72rem;
  font-weight: 500;
  line-height: 1.35;
  cursor: help;
}

.assembly-sex-details {
  margin-top: 2px;
  font-size: 0.68rem;
  color: var(--color-text-secondary);
}

.assembly-sex-details summary {
  cursor: pointer;
  color: var(--color-info-text);
  user-select: none;
}

.assembly-sex-list {
  margin: 4px 0 0;
  padding-left: 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.assembly-sex-list code {
  font-size: 0.65rem;
}

.goat-citation {
  margin-top: 8px;
  font-size: 12px;
  color: var(--color-text-muted);
}

/* Fingers need 44 px. */
@media (pointer: coarse), (max-width: 639px) {
  .species-row, .popup-back, .cluster-site-label > button, .summarise-btn { min-height: 44px; }
  .photo-sides button { min-width: 44px; height: 44px; }
  .species-summary { max-height: none; }
  .observation-link::before { content: ''; position: absolute; inset: -14px -4px; }
  .location-summary { padding-bottom: 0; }
  .goat-header { min-height: 44px; }
  .goat-header-link { min-height: 44px; margin-block: -8px; }
  .goat-bioprojects { gap: 0 16px; }
  .goat-bioproject-link { display: inline-flex; align-items: center; min-height: 44px; }
}
</style>

<style src="./popup-shared.css"></style>
