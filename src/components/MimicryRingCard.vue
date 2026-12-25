<script setup>
import { computed, ref, watch } from 'vue'
import { online } from '../utils/connectivity'
import { getImageUrlCandidates, getProxyState } from '../utils/imageProxy'
import WingPhoto from './WingPhoto.vue'

const props = defineProps({
  /** The mimicry ring name */
  ring: { type: String, required: true },
  /** Whether this ring is unavailable under the current taxonomy filter */
  unavailable: { type: Boolean, default: false },
  /** Whether this ring is currently selected */
  selected: { type: Boolean, default: false },
  /** Current representative record (for photo display), or null */
  currentRep: { type: Object, default: null },
  /** Current species group { species, subspecies[] }, or null */
  currentSpecies: { type: Object, default: null },
  /** Current subspecies record, or null */
  currentSubspecies: { type: Object, default: null },
  /** Zero-based index of the current species within the ring */
  speciesIndex: { type: Number, default: 0 },
  /** Total number of species in this ring */
  speciesCount: { type: Number, default: 0 },
  /** Zero-based index of the current subspecies within the current species */
  subspeciesIndex: { type: Number, default: 0 },
  /** Total number of subspecies in the current species */
  subspeciesCount: { type: Number, default: 0 },
  /** Number of occurrence records for this ring */
  recordCount: { type: Number, default: 0 },
  /** Shown instead of the plain record count, e.g. a tribe's share or why there are none */
  countLabel: { type: String, default: '' },
  /** Tooltip of the count */
  countHint: { type: String, default: undefined },
  /** Optional 1-line clarifying subtitle shown below the ring name */
  subtitle: { type: String, default: '' },
  /** Whether Ithomiini and Heliconiini share this ring */
  crossTribe: { type: Boolean, default: false },
})

const emit = defineEmits([
  'toggle',
  'prev-species',
  'next-species',
  'prev-subspecies',
  'next-subspecies',
])

const cropBox = computed(() => {
  const box = props.currentRep?.crop_box
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return null
  const [x, y, w, h] = box
  return x >= 0 && y >= 0 && w > 0 && h > 0 ? box : null
})

// Snapshot the chain per photo. Marking a tier as failed can itself change
// proxy state, so recomputing the chain mid-retry could skip a working URL.
const candidates = ref([])
const imageFailed = ref(false)
watch([() => props.currentRep, getProxyState().mode, online], ([rep], [previous]) => {
  if (!online.value && rep === previous) return // keep a photo already shown
  const w = cropBox.value?.[2] || 1
  const density = Math.min(3, Math.max(2, window.devicePixelRatio || 1))
  const width = Math.round(Math.min(600 * density, Math.max(400, 180 * density / w)))
  candidates.value = getImageUrlCandidates(rep?.image_url, { width })
  imageFailed.value = !candidates.value.length
}, { immediate: true })

// The normalized box is square in source pixels. Scale each axis to fit
// the square viewport, then translate the box's top-left corner to its origin.
const cropImgStyle = computed(() => {
  if (!cropBox.value) return {}
  const [x, y, w, h] = cropBox.value
  return {
    position: 'absolute',
    maxWidth: 'none',
    maxHeight: 'none',
    width: `${(100 / w).toFixed(3)}%`,
    height: `${(100 / h).toFixed(3)}%`,
    left: `${(-x / w * 100).toFixed(3)}%`,
    top: `${(-y / h * 100).toFixed(3)}%`,
    objectFit: 'fill',
  }
})

// "Name / iNaturalist (CC-BY-4.0)": a long credit wraps, with the licence kept in one piece.
const credit = computed(() => {
  const text = props.currentRep?.credit
  if (!text) return null
  const [, name, license] = text.match(/^(.*\S) (\([^()]*\))$/) || [null, text, '']
  return { text, name, license, url: props.currentRep.observation_url }
})

const photoLabels = { living: 'Living', museum: 'Museum', sanger: 'Meier Group' }
const photoType = computed(() => {
  const rep = props.currentRep
  if (rep?.photo_type) return rep.photo_type
  if (rep?.source === 'Sanger Institute') return 'sanger'
  if (rep?.source === 'iNaturalist') return 'living'
  return null
})
</script>

<template>
  <div class="ring-card" :class="{ selected, unavailable, 'photos-only': !recordCount }">
    <!-- A native toggle covers the card. Navigation buttons sit above it as siblings. -->
    <button
      v-if="recordCount"
      class="ring-toggle"
      type="button"
      :aria-label="ring"
      :aria-pressed="selected"
      @click="emit('toggle')"
    />
    <!-- Photo Display -->
    <div class="ring-photo-container">
      <div v-if="!imageFailed" class="ring-photo">
        <div class="photo-frame">
          <WingPhoto
            :specimen="currentRep"
            :candidates="candidates"
            :fallback-style="cropImgStyle"
            :alt="currentRep.scientific_name"
            @error="imageFailed = true"
          />
        </div>
      </div>

      <!-- No photo placeholder -->
      <div v-else class="ring-photo-placeholder">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
          <circle cx="8.5" cy="8.5" r="1.5"/>
          <polyline points="21 15 16 10 5 21"/>
        </svg>
        <span>{{ online || !currentRep?.image_url ? 'No photo' : 'Photo needs a connection' }}</span>
      </div>

      <span
        v-if="!imageFailed && photoLabels[photoType]"
        class="source-badge"
        :class="photoType"
      >
        {{ photoLabels[photoType] }}
      </span>
    </div>

    <!-- Species navigation row -->
    <div class="taxonomy-nav" v-if="currentRep">
      <div class="nav-row">
        <button
          class="nav-btn"
          :class="{ disabled: speciesCount <= 1 }"
          :disabled="speciesCount <= 1"
          @click="emit('prev-species')"
          title="Previous species"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="m15 18-6-6 6-6"/>
          </svg>
        </button>
        <span class="nav-label">
          <span class="nav-prefix">Species <span v-if="speciesCount > 1">{{ speciesIndex + 1 }}/{{ speciesCount }}</span></span>
          <strong class="species-name">{{ currentSpecies?.species }}</strong>
        </span>
        <button
          class="nav-btn"
          :class="{ disabled: speciesCount <= 1 }"
          :disabled="speciesCount <= 1"
          @click="emit('next-species')"
          title="Next species"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="m9 18 6-6-6-6"/>
          </svg>
        </button>
      </div>

      <!-- Subspecies navigation row -->
      <div v-if="subspeciesCount > 1 || currentSubspecies?.subspecies" class="nav-row subsp-row">
        <button
          class="nav-btn"
          :class="{ disabled: subspeciesCount <= 1 }"
          :disabled="subspeciesCount <= 1"
          @click="emit('prev-subspecies')"
          title="Previous subspecies"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="m15 18-6-6 6-6"/>
          </svg>
        </button>
        <span class="nav-label">
          <span class="nav-prefix">Subspecies <span v-if="subspeciesCount > 1">{{ subspeciesIndex + 1 }}/{{ subspeciesCount }}</span></span>
          <span class="subsp-name">{{ currentSubspecies?.subspecies || 'Species level' }}</span>
        </span>
        <button
          class="nav-btn"
          :class="{ disabled: subspeciesCount <= 1 }"
          :disabled="subspeciesCount <= 1"
          @click="emit('next-subspecies')"
          title="Next subspecies"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="m9 18 6-6-6-6"/>
          </svg>
        </button>
      </div>
    </div>

    <!-- Ring Info -->
    <div class="ring-info">
      <span class="ring-name">{{ ring }}</span>
      <span v-if="crossTribe" class="tribe-tag" title="Shared by Ithomiini and Heliconiini">Cross-tribe</span>
      <span v-if="subtitle" class="ring-subtitle">{{ subtitle }}</span>
      <span v-if="recordCount && unavailable" class="ring-count unavailable-text">Not in filter</span>
      <span v-else class="ring-count" :title="countHint">{{ countLabel || `${recordCount.toLocaleString()} ${recordCount === 1 ? 'record' : 'records'}` }}</span>
      <component
        :is="credit.url ? 'a' : 'span'"
        v-if="credit"
        class="photo-credit"
        v-bind="credit.url ? { href: credit.url, target: '_blank', rel: 'noopener noreferrer' } : {}"
        :title="credit.text"
        @click.stop
      ><span><span class="credit-name">{{ credit.name }}</span>{{ ' ' }}<span class="credit-license">{{ credit.license }}</span></span></component>
    </div>

    <!-- Selection indicator -->
    <div class="select-indicator">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
        <polyline points="20 6 9 17 4 12"/>
      </svg>
    </div>
  </div>
</template>

<style scoped>
/* Ring Card */
.ring-card {
  position: relative;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 10px;
  text-align: center;
  background: var(--color-bg-tertiary);
  border: 2px solid var(--color-border-control);
  border-radius: 10px;
  transition: background 0.2s, border-color 0.2s, transform 0.2s;
}

.ring-toggle {
  position: absolute;
  inset: 0;
  z-index: 1;
  border-radius: inherit;
  border: none;
  background: transparent;
  cursor: pointer;
}

.ring-toggle:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 3px;
}

.ring-card.photos-only {
  border-style: dashed;
  border-color: var(--color-border);
  background: var(--color-bg-secondary);
}

.photos-only .ring-name {
  color: var(--color-text-secondary);
}

@media (hover: hover) and (pointer: fine) {
  .ring-card:not(.photos-only):hover {
    border-color: var(--color-accent-text);
    background: var(--color-bg-hover);
    transform: translateY(-2px);
  }

  .ring-card:not(.photos-only):hover .photo-frame {
    transform: scale(1.05);
  }
}

.ring-card:has(.ring-toggle:active) {
  transform: scale(0.99);
}

.ring-card.selected,
.ring-card.selected:hover {
  border-color: var(--color-accent);
  background: rgb(var(--color-accent-rgb) / 0.1);
}

/* Fade the photo only: the text and the photo credit stay readable. */
.ring-card.unavailable .ring-photo {
  opacity: 0.45;
}

.ring-card.unavailable:hover .ring-photo {
  opacity: 0.8;
}

/* Clip the photo independently so the badge can straddle the corner. */
.ring-photo-container {
  width: 100%;
  aspect-ratio: 1;
  flex-shrink: 0;
  min-height: 0;
  margin-bottom: 8px;
  position: relative;
}

.ring-photo {
  width: 100%;
  aspect-ratio: 1;
  border-radius: 6px;
  overflow: hidden;
  position: relative;
}

.photo-frame {
  position: absolute;
  inset: 0;
  transition: transform 0.25s ease;
}

.ring-photo img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.ring-photo-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: var(--color-bg-primary);
  border-radius: 6px;
  color: var(--color-text-muted);
}

.ring-photo-placeholder svg {
  width: 32px;
  height: 32px;
  margin-bottom: 4px;
}

.ring-photo-placeholder span {
  font-size: 0.7rem;
}

/* Taxonomy Navigation */
.taxonomy-nav {
  width: 100%;
  margin-bottom: 8px;
}

.nav-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 2px;
  margin: 0 -6px 8px;
}

.nav-row.subsp-row {
  margin-bottom: 0;
}

.nav-label {
  flex: 1;
  min-width: 0;
  text-align: center;
  font-size: 0.75rem;
  line-height: 1.3;
  overflow-wrap: anywhere;
  color: var(--color-text-secondary);
}

.nav-prefix {
  display: block;
  font-size: 0.7rem;
  color: var(--color-text-muted);
}

.species-name {
  display: block;
  font-weight: 600;
  font-style: italic;
  color: var(--color-text-primary);
}

.subsp-name {
  display: block;
  font-style: italic;
  color: var(--color-text-secondary);
}

.nav-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  z-index: 2;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border-control);
  border-radius: 4px;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: all 0.2s;
  padding: 0;
}

.nav-btn:hover:not(.disabled) {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-on-accent);
}

.nav-btn.disabled {
  display: none;
}

.nav-btn svg {
  width: 14px;
  height: 14px;
}

/* Extend the touch target to 40 px without overlapping adjacent rows. */
@media (pointer: coarse) {
  .nav-btn::after {
    content: '';
    position: absolute;
    inset: -5px;
  }
}

/* Source Badge */
.source-badge {
  position: absolute;
  top: -6px;
  left: -6px;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 1.3;
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.25);
}

.source-badge.sanger {
  background: var(--color-info-fill);
  color: var(--color-on-info);
}

.source-badge.living {
  background: #087447;
  color: #fff;
}

.source-badge.museum {
  background: #4b5563;
  color: #ffffff;
}

/* Ring Info */
.ring-info {
  text-align: center;
  width: 100%;
  margin-top: auto;
}

.ring-name {
  display: block;
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--color-text-primary);
  margin-bottom: 4px;
}

.ring-subtitle {
  display: block;
  font-size: 0.7rem;
  line-height: 1.3;
  color: var(--color-text-secondary);
  margin-bottom: 4px;
}

/* The block below the name; records and credit follow on their own lines. */
.tribe-tag {
  display: table;
  margin: 0 auto 4px;
  padding: 0 6px;
  border: 1px solid var(--color-border-control);
  border-radius: 4px;
  font-size: 0.7rem;
  font-weight: 600;
  line-height: 1.5;
  color: var(--color-text-secondary);
}

.ring-count {
  display: block;
  font-size: 0.7rem;
  color: var(--color-text-secondary);
}

/* Photo credit: a link above the card's toggle */
.photo-credit {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: fit-content;
  max-width: 100%;
  min-height: 24px;
  margin: 2px auto -6px;
  border-radius: 4px;
  font-size: 0.7rem;
  line-height: 1.25;
  overflow-wrap: anywhere;
  color: var(--color-text-secondary);
}

.credit-license {
  white-space: nowrap;
}

a.photo-credit {
  text-decoration: none;
}

a.photo-credit .credit-name {
  text-decoration: underline;
  text-underline-offset: 2px;
}

a.photo-credit:hover {
  color: var(--color-accent-text);
}

a.photo-credit:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 1px;
}

@media (pointer: coarse) {
  a.photo-credit {
    min-height: 44px;
    margin: 0 auto -8px;
  }
}

.ring-count.unavailable-text {
  color: var(--color-danger-text);
  font-style: italic;
}

/* Selection Indicator */
.select-indicator {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 20px;
  height: 20px;
  background: var(--color-accent);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transform: scale(0.5);
  transition: all 0.2s;
  pointer-events: none;
  z-index: 3;
}

.ring-card.selected .select-indicator {
  opacity: 1;
  transform: scale(1);
}

.select-indicator svg {
  width: 12px;
  height: 12px;
  color: var(--color-on-accent);
}
</style>
