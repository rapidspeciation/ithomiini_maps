/**
 * Shared rank-aware taxonomy helpers matching scripts/process_data.py semantics,
 * with safeguards for legacy unranked data (placeholders and curation_status).
 */

export const PLACEHOLDER_GENERA = new Set([
  'Unknown',
  'MISSING',
  'NOT_FOUND',
  'Genus1',
  'Genus2',
])

export const PLACEHOLDER_SPECIES = new Set([
  'species',
  'sp.',
  '(family)',
  '(tribe)',
])

export const HIGHER_TAXON_RANKS = new Set([
  'GENUS',
  'SUBGENUS',
  'SUBTRIBE',
  'TRIBE',
  'SUBFAMILY',
  'FAMILY',
  'SUPERFAMILY',
  'ORDER',
  'CLASS',
  'PHYLUM',
  'KINGDOM',
])

const MISSING_VALUES = new Set(['unknown', 'na', 'nan', 'null', 'none'])

function cleanText(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || MISSING_VALUES.has(trimmed.toLowerCase())) return null
  return trimmed
}

/** Normalize an explicit taxon_rank to uppercase Darwin Core text, or null if absent. */
export function normalizeTaxonRank(value) {
  const cleaned = cleanText(value)
  return cleaned ? cleaned.toUpperCase() : null
}

/**
 * True only when a record represents a species or infraspecific taxon,
 * never a genus-only, higher-rank, or placeholder observation.
 *
 * Accepts either a GeoJSON Feature ({ properties }) or a plain record object.
 */
export function isSpeciesLevelRecord(record) {
  const item = record?.properties || record
  if (!item || typeof item !== 'object') return false

  const rank = normalizeTaxonRank(item.taxon_rank)
  if (rank && HIGHER_TAXON_RANKS.has(rank)) return false

  // Legacy unranked safeguard: curation flagged higher_rank_only (e.g. old
  // "Epityches d'Almeida, 1938" or informal unranked rows without taxon_rank).
  if (!rank && String(item.curation_status || '').trim().toLowerCase() === 'higher_rank_only') {
    return false
  }

  const sciName = cleanText(item.scientific_name)
  if (!sciName || sciName.toLowerCase() === 'unknown species') return false

  const parts = sciName.split(/\s+/)
  const hasGenusKey = Object.prototype.hasOwnProperty.call(item, 'genus') && item.genus !== undefined
  const hasSpeciesKey = Object.prototype.hasOwnProperty.call(item, 'species') && item.species !== undefined

  if (hasGenusKey) {
    // Some collection rows have a failed genus lookup but a complete binomial.
    const useBinomial = ['NOT_FOUND', 'Unknown'].includes(item.genus) &&
      parts.length === 2 && parts[1] === item.species
    const genus = cleanText(useBinomial ? parts[0] : item.genus)
    if (!genus || PLACEHOLDER_GENERA.has(genus)) return false
  } else if (PLACEHOLDER_GENERA.has(parts[0])) {
    return false
  }

  if (hasSpeciesKey) {
    const species = cleanText(item.species)
    if (!species || PLACEHOLDER_SPECIES.has(species)) return false
  } else if (parts.length < 2 || PLACEHOLDER_SPECIES.has(parts[1])) {
    return false
  }

  return true
}

/**
 * Count distinct species names across records, excluding genus-only,
 * higher-rank, and placeholder observations while preserving total counts elsewhere.
 */
export function countDistinctSpecies(records = []) {
  const species = new Set()
  for (const record of records || []) {
    if (!isSpeciesLevelRecord(record)) continue
    const item = record?.properties || record
    const name = cleanText(item.scientific_name)
    if (name) species.add(name)
  }
  return species.size
}

/**
 * Return the sole species scientific_name across records when exactly one
 * species-level taxon is present, independent of record order or co-occurring
 * higher-rank/placeholder rows. Returns null when zero or 2+ species exist.
 */
export function getSingleSpeciesName(records = []) {
  let sole = null
  for (const record of records || []) {
    if (!isSpeciesLevelRecord(record)) continue
    const item = record?.properties || record
    const name = cleanText(item.scientific_name)
    if (!name) continue
    if (sole === null) sole = name
    else if (sole !== name) return null
  }
  return sole
}
