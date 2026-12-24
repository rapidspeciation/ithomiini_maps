const CORRECTION_COLORS = {
  Synonym: '#f59e0b',
  Spelling: '#f97316',
  Subspecies: '#a855f7',
  Reclassified: '#06b6d4',
  Renamed: '#22c55e'
}

/**
 * Get correction/curation info for a data record
 * @param {Object} item - Data record with curation_status, curated_name, curation_basis fields
 * @returns {Object|null} Correction info with type, label, tooltip
 */
export function getCorrectionInfo(item) {
  const hasNameChange = !!item?.scientific_name_original
  const hasSubspeciesChange = !!item?.subspecies_original && item.subspecies_original !== item.subspecies

  if (!hasNameChange && !hasSubspeciesChange) return null

  let type = 'Corrected'
  if (hasNameChange && item.curation_status === 'synonym_resolved') {
    type = 'Synonym'
  } else if (hasNameChange && item.curation_status === 'corrected_literature') {
    type = 'Spelling'
  } else if (hasNameChange) {
    type = 'Spelling'
  }

  if (hasSubspeciesChange && !hasNameChange) {
    type = 'Subspecies'
  }

  if (hasNameChange && item.curation_status === 'verified' && hasSubspeciesChange) {
    type = 'Reclassified'
  }

  // Renamed during prep-time backbone curation (name_correction provenance attached on disk).
  if (item.name_correction) {
    type = 'Renamed'
  }

  return {
    type,
    color: CORRECTION_COLORS[type] || '#f59e0b',
    originalName: item.scientific_name_original || null,
    originalSubspecies: hasSubspeciesChange ? item.subspecies_original : null,
    recordedAs: item.name_correction?.recorded_as || null,
    reference: item.name_correction?.reference || null
  }
}

/**
 * Build GoaT species URL
 * @param {string} speciesName - Scientific name
 * @returns {string|null} GoaT URL
 */
export function getGoatUrl(speciesName, getGoatForSpecies) {
  const goat = getGoatForSpecies?.(speciesName)
  if (!goat?.taxon_id) return null
  return `https://goat.genomehubs.org/record?recordId=${goat.taxon_id}&result=taxon&taxonomy=ncbi`
}

/** GoaT returns one BioProject ID, a list, or a JSON-encoded list; keep valid, unique IDs. */
export function parseBioprojectIds(value) {
  if (!value) return []
  let parsed = value
  if (typeof parsed === 'string' && parsed.trim().startsWith('[')) {
    try { parsed = JSON.parse(parsed) } catch { /* fall back to splitting */ }
  }
  const ids = Array.isArray(parsed) ? parsed : String(parsed).split(/[\s,;]+/)
  return [...new Set(ids.map(id => String(id).trim()).filter(id => /^PRJ[A-Z]{2}\d+$/i.test(id)))]
}

/**
 * Resolve one normalized chromosome record for a GoaT species entry.
 * Prefers precomputed `haploid_range`, then direct `haploid_number` (min/max or scalar value),
 * then direct `chromosome_number` (min/max or scalar value), preserving ancestor estimates
 * for species without direct counts. Never merges `assembly_chromosomes`.
 */
export function normalizeChromosomeRecord(goatEntry) {
  if (!goatEntry || typeof goatEntry !== 'object') return null

  const pre = goatEntry.haploid_range
  if (pre && pre.source === 'direct' && pre.value != null) {
    return {
      ...pre,
      min: pre.min ?? pre.value,
      max: pre.max ?? pre.value,
    }
  }

  const hap = goatEntry.haploid_number
  if (hap && hap.source === 'direct' && hap.value != null) {
    return {
      ...hap,
      min: hap.min ?? hap.value,
      max: hap.max ?? hap.value,
      basis: 'haploid_number',
    }
  }

  const chr = goatEntry.chromosome_number
  if (!chr || chr.value == null) return null
  if (chr.source === 'direct') {
    return {
      ...chr,
      min: chr.min ?? chr.value,
      max: chr.max ?? chr.value,
      basis: 'chromosome_number',
    }
  }
  return chr
}

/** Return inclusive [min, max] bounds for filtering and genus summaries. */
export function getChromosomeBounds(chr) {
  if (!chr || chr.value == null) return null
  if (chr.source === 'direct') {
    const lo = chr.min ?? chr.value
    const hi = chr.max ?? chr.value
    return { min: Math.min(lo, hi), max: Math.max(lo, hi) }
  }
  return { min: chr.value, max: chr.value }
}

/** Format a GoaT chromosome or haploid record (`min–max` for direct ranges, else scalar value). */
export function formatChromosomeCount(chr) {
  if (!chr || chr.value == null) return ''
  if (chr.source === 'direct' && chr.min != null && chr.max != null && chr.min !== chr.max) {
    return `${chr.min}–${chr.max}`
  }
  return String(chr.value)
}

/** Test whether a chromosome count/range overlaps an inclusive [filterMin, filterMax] window. */
export function chromosomeOverlapsRange(chr, filterMin, filterMax) {
  const bounds = getChromosomeBounds(chr)
  if (!bounds) return false
  if (filterMin != null && Number.isFinite(filterMin) && bounds.max < filterMin) return false
  if (filterMax != null && Number.isFinite(filterMax) && bounds.min > filterMax) return false
  return true
}

/** Format focal Mechanitis & Melinaea assembled autosomes separately from literature haploid counts. */
export function formatAssemblyAutosomes(asm) {
  if (!asm || asm.min == null || asm.max == null || !Array.isArray(asm.assemblies) || asm.assemblies.length === 0) {
    return ''
  }
  const rangeStr = asm.min === asm.max ? String(asm.min) : `${asm.min}–${asm.max}`
  const count = asm.assemblies.length
  const unit = count === 1 ? 'assembly' : 'assemblies'
  return `Assembled autosomes: ${rangeStr} (${count} ${unit}; sex chromosomes listed separately)`
}

/** Build a multi-line per-assembly tooltip detailing autosomes, sex chromosomes, and subspecies. */
export function formatAssemblyAutosomesTooltip(asm) {
  if (!asm || !Array.isArray(asm.assemblies) || asm.assemblies.length === 0) return ''
  return asm.assemblies
    .map(item => {
      const meta = [item.haplotype, item.subspecies].filter(Boolean).join(', ')
      const header = meta ? `${item.accession} (${meta})` : item.accession
      const sex = item.sex_chromosomes?.length ? item.sex_chromosomes.join(', ') : 'none in this assembly'
      return `${header}: ${item.autosomes} autosomes; sex: ${sex}`
    })
    .join('\n')
}
