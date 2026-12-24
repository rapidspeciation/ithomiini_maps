// Read-only taxonomic search alias helpers (public/data/taxonomy_search_aliases.json).
// Taxonomic curation runs 100% at prep time; these helpers only support search autocomplete,
// legacy URL canonicalization (?sp=<old_name>), and GoaT synonym fallback without mutating records.

const normalizeName = name => String(name || '').trim().replace(/\s+/g, ' ')

const toSpeciesBinomial = (entry) => {
  const canonical = normalizeName(entry?.canonical_species)
  if (canonical) return canonical
  const current = normalizeName(entry?.current_name)
  if (!current) return ''
  const parts = current.split(' ')
  return parts.length >= 2 ? `${parts[0]} ${parts[1]}` : current
}

/** Deduplicated search entries for the species filter: each old name points to its canonical species. */
export function nameCorrectionSearchEntries(aliases = []) {
  const seen = new Map()
  for (const entry of aliases || []) {
    const oldName = normalizeName(entry?.old_name)
    const currentName = normalizeName(entry?.current_name)
    const accepted = toSpeciesBinomial(entry)
    if (!oldName || !currentName || !accepted || oldName === currentName) continue
    if (!seen.has(oldName)) {
      seen.set(oldName, {
        oldName,
        currentName,
        accepted,
        inputRank: entry?.input_rank || '',
        canonicalRank: entry?.canonical_rank || '',
        mappingType: entry?.mapping_type || '',
        reference: entry?.reference || '',
      })
    }
  }
  return [...seen.values()]
}

/**
 * Canonicalize a legacy species query (e.g. from ?sp=Agraulis+vanillae) to its accepted
 * canonical species binomial using taxonomy_search_aliases.json. Returns the normalized
 * input unchanged when no alias matches.
 */
export function canonicalizeSpeciesQuery(query, aliases = []) {
  const normalized = normalizeName(query)
  if (!normalized || !aliases?.length) return normalized
  const target = normalized.toLowerCase()
  for (const entry of aliases) {
    const oldName = normalizeName(entry?.old_name)
    if (oldName && oldName.toLowerCase() === target) {
      return toSpeciesBinomial(entry) || normalized
    }
  }
  return normalized
}

/**
 * Build a Map<canonical_species, string[]> of known binomial old names (species-rank synonyms
 * and orthographic variants) pointing to each canonical species. Used for O(1) GoaT fallback.
 */
export function buildAliasesBySpecies(aliases = []) {
  const bySpecies = new Map()
  for (const entry of aliases || []) {
    const oldName = normalizeName(entry?.old_name)
    const accepted = toSpeciesBinomial(entry)
    if (!oldName || !accepted || oldName === accepted) continue
    // Prefer species-rank binomials (two tokens, excluding "(No subspecies described)" annotations)
    const parts = oldName.split(' ')
    const isBinomial = parts.length === 2 && !oldName.includes('(')
    if (!isBinomial && entry?.input_rank !== 'species') continue
    if (!bySpecies.has(accepted)) bySpecies.set(accepted, new Set())
    bySpecies.get(accepted).add(oldName)
  }
  const out = new Map()
  for (const [species, names] of bySpecies.entries()) {
    out.set(species, [...names].sort())
  }
  return out
}

/** Return sorted unique binomial aliases that map to the given canonical species name. */
export function getAliasesForSpecies(scientificName, aliases = []) {
  const target = normalizeName(scientificName)
  if (!target || !aliases?.length) return []
  return buildAliasesBySpecies(aliases).get(target) || []
}
