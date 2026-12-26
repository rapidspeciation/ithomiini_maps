<script setup>
import { computed, inject } from 'vue'
import { useDataStore } from '../stores/data'
import { useSDMStore } from '../stores/sdm'
import {
  formatAssemblyAutosomes,
  formatAssemblyAutosomesTooltip,
  formatChromosomeCount,
} from '../utils/goatHelpers'
import WingPhoto from './WingPhoto.vue'
import HostPlantsLink from './HostPlantsLink.vue'

const openGallery = inject('openImageGallery', null)
const store = useDataStore()
const sdm = useSDMStore()
const name = computed(() => store.filters.species[0])
const stats = computed(() => {
  const features = store.filteredGeoJSON?.features || []
  const rows = features.map(f => f.properties).filter(row => row.scientific_name === name.value)
  const sanger = rows.filter(row => row.source === 'Sanger Institute')
  const photo = sanger.find(row => row.image_url && row.sequencing_status === 'Sequenced')
    || sanger.find(row => row.image_url)
  const rings = new Set(rows.map(row => row.mimicry_ring)
    .filter(ring => ring && !['Unknown', 'Sex-dependent'].includes(ring)))
  return {
    tribe: rows[0]?.tribe,
    records: rows.length,
    sanger: sanger.length,
    sequenced: sanger.filter(row => row.sequencing_status === 'Sequenced').length,
    rings: rings.size,
    specimen: photo,
  }
})
const goat = computed(() => store.getGoatForSpecies(name.value))
const normalizedChr = computed(() => store.getChromosomeNumber(name.value))

function showSpecimen() {
  const row = stats.value.specimen
  store.gallerySelection = {
    species: row.scientific_name,
    subspecies: row.subspecies || null,
    individualId: row.id,
    photoUrl: row.image_url,
  }
  openGallery?.()
}

function toggleModel() {
  if (!sdm.enabled) sdm.toggle()
  sdm.selectedSpecies = sdm.selectedSpecies.includes(name.value)
    ? sdm.selectedSpecies.filter(sp => sp !== name.value)
    : [...sdm.selectedSpecies.slice(0, 1), name.value]
}
</script>

<template>
  <section v-if="stats.records" class="species-summary" aria-label="Species summary">
    <button v-if="stats.specimen" class="specimen" type="button"
      :aria-label="`Open ${name} specimen in gallery`" @click="showSpecimen">
      <WingPhoto :specimen="stats.specimen" :alt="name" loading="eager" />
    </button>
    <div>
      <strong><i>{{ name }}</i></strong>
      <p>{{ stats.tribe || 'Unassigned' }} · {{ stats.records.toLocaleString() }} records</p>
      <p v-if="stats.sanger">{{ stats.sanger }} Meier Group · {{ stats.sequenced }} sequenced</p>
      <p v-if="normalizedChr?.source === 'direct'">
        GoaT · {{ formatChromosomeCount(normalizedChr) }} chromosomes
      </p>
      <p
        v-if="goat?.assembly_chromosomes"
        class="species-assembly-autosomes"
        :title="formatAssemblyAutosomesTooltip(goat.assembly_chromosomes)"
      >
        {{ formatAssemblyAutosomes(goat.assembly_chromosomes) }}
      </p>
      <p v-if="goat?.assembly_level?.source === 'direct'">{{ goat.assembly_level.value }} assembly</p>
      <p v-if="stats.rings">{{ stats.rings }} mimicry {{ stats.rings === 1 ? 'ring' : 'rings' }}</p>
      <button v-if="sdm.hasSDMForSpecies(name)" type="button" class="filter-tile"
        :aria-pressed="sdm.selectedSpecies.includes(name)" @click="toggleModel">
        {{ sdm.selectedSpecies.includes(name) ? 'Hide' : 'Show' }} distribution model
      </button>
      <HostPlantsLink :butterfly="name" class="summary-link" />
    </div>
  </section>
</template>

<style scoped>
.species-summary {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--color-text-secondary);
  background: var(--color-bg-primary);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  padding: 10px;
  font-size: 12px;
  line-height: 1.55;
}
strong { color: var(--color-text-primary); font-size: 14px; }
.specimen {
  flex: 0 0 34%;
  aspect-ratio: 4 / 3;
  overflow: hidden;
  border-radius: 5px;
  cursor: zoom-in;
}
.specimen img { display: block; width: 100%; height: 100%; object-fit: contain; }
button { margin-top: 5px; }
.summary-link { margin-top: 5px; }
.filter-tile {
  padding: 5px 9px;
  font-weight: 600;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  cursor: pointer;
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
}
.filter-tile[aria-pressed="true"] {
  background: rgb(var(--color-accent-rgb) / 0.12);
  border-color: rgb(var(--color-accent-rgb) / 0.45);
  color: var(--color-accent-text);
}
.filter-tile:hover, .filter-tile:focus-visible { border-color: var(--color-accent); }
</style>
