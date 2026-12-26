import { compareValues } from '../composables/useTableSort'
import { sanitizeHostPlantNote } from './hostPlantNotes'
import { LOCALITY_SCOPES, evidenceTier, tierLevel, tierOf, tierStrength } from './hostPlantTiers'

export const HOST_BUTTERFLY_ANCHOR = 'butterfly'

export const HOST_BUTTERFLY_COLUMNS = [
  { key: 'butterfly', label: 'Butterfly species', width: '220px' },
  { key: 'host_count', label: 'Host plants', width: '420px' },
  { key: 'species', label: 'Species', width: '95px' },
  { key: 'genus', label: 'Genus', width: '95px' },
  { key: 'family', label: 'Family', width: '95px' },
  { key: 'families', label: 'Families', width: '180px' },
  { key: 'occurrence_backed_count', label: 'Plants on map', width: '115px', title: 'Host plant taxa with GBIF map points' },
  { key: 'sources', label: 'Sources', width: '260px' },
]

export const HOST_EVIDENCE_COLUMNS = [
  { key: 'butterfly', label: 'Butterfly species', width: '210px' },
  { key: 'host', label: 'Host plant', width: '220px' },
  { key: 'reported_as', label: 'Reported as', width: '220px' },
  { key: 'host_rank', label: 'Plant rank', width: '120px' },
  { key: 'family', label: 'Family', width: '130px' },
  { key: 'evidence_level', label: 'Evidence', width: '190px' },
  { key: 'evidence', label: 'Evidence basis', width: '280px' },
  { key: 'locality_display', label: 'Locality', width: '170px', title: 'Where the source places the record; separate from how strong the evidence is' },
  { key: 'source', label: 'Source', width: '280px' },
  {
    key: 'gbif_records',
    label: 'GBIF records',
    csvLabel: 'GBIF places in map area (genus: map points)',
    width: '110px',
    title: 'Places with GBIF records of the plant inside the map area (40° S to 25° N); for genus-only rows, thinned map points.',
  },
  { key: 'mapped', label: 'On map', width: '80px', title: 'Whether GBIF map points exist for this host plant taxon' },
  { key: 'notes', label: 'Notes', width: '320px' },
]

// CSV only: the tables show it as a pill or a summary line.
export const HOST_RECORDS_CSV_COLUMN = { key: 'source_record_count', label: 'Records' }

export const evidenceRank = { direct: 3, literature: 2, needs_check: 1, unknown: 0 }

const HOST_LEVELS = ['species', 'genus', 'family']

/** A note without the data pipeline's own references; see hostPlantNotes.js. */
export const cleanHostNote = sanitizeHostPlantNote

export const normalizeHostName = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase()

export function acceptedHostName(taxon) {
  const resolution = taxon?.gbif_resolution || {}
  const originalName = taxon?.canonical_name
  const resolvedName = resolution.accepted_canonical_name
    || resolution.accepted_scientific_name
    || resolution.canonical_name
    || resolution.genus
    || resolution.scientific_name
  const status = String(resolution.taxonomic_status || '').toUpperCase()
  const isSynonym = status === 'SYNONYM' || Boolean(resolution.accepted_usage_key)
  const isCorrectedName = originalName && resolvedName && normalizeHostName(resolvedName) !== normalizeHostName(originalName)
  return (isSynonym || isCorrectedName) && isCorrectedName && resolvedName ? resolvedName : null
}

export function hostIdLevelForAssociation(association) {
  return [association?.host_id_level, association?.host_taxon_rank]
    .find(level => HOST_LEVELS.includes(level)) || 'family'
}

export function evidenceLevelForAssociation(association) {
  if (association?.evidence_tier) return tierLevel(association.evidence_tier)
  if (evidenceRank[association?.evidence_level]) return association.evidence_level
  return { high: 'direct', medium: 'literature' }[association?.confidence] || 'needs_check'
}

/**
 * One group per distinct butterfly, host plant and host rank.
 * `associations` lists the group's source records, strongest evidence first, and
 * `overlap` names the finer rank that already covers a genus-only or family-only
 * host for the same butterfly (null when the group adds a host of its own).
 * `outranks_cover` marks a covered group with stronger evidence than every host covering it.
 */
export function groupHostPlantAssociations(associations, taxaBySlug = new Map()) {
  const groups = new Map()
  for (const association of associations) {
    const butterfly = association.butterfly_taxon
    if (!butterfly) continue
    const level = hostIdLevelForAssociation(association)
    const taxon = taxaBySlug.get(association.host_taxon_slug)
    const key = `${butterfly}|${level}|${normalizeHostName(association.host_taxon_name)}`
    const group = groups.get(key) || {
      key,
      butterfly,
      host_id_level: level,
      genera: new Set(),
      family: null,
      associations: [],
    }
    group.associations.push(association)
    if (level !== 'family') {
      for (const genus of [String(association.host_taxon_name || '').trim().split(/\s+/)[0], taxon?.genus]) {
        if (genus) group.genera.add(genus)
      }
    }
    group.family ||= association.host_plant_family || taxon?.family || null
    groups.set(key, group)
  }

  // For each butterfly's genus or family: the finest rank covering it and the strongest evidence there.
  const covers = new Map()
  const coverKey = (group, level, name) => `${group.butterfly}|${level}|${normalizeHostName(name)}`
  const cover = (group, level, name) => {
    if (!name) return
    const key = coverKey(group, level, name)
    const known = covers.get(key)
    covers.set(key, {
      rank: known?.rank === 'species' ? 'species' : group.host_id_level,
      evidence: Math.max(known?.evidence || 0, evidenceRank[group.evidence_level]),
    })
  }
  for (const group of groups.values()) {
    group.associations.sort((a, b) =>
      evidenceRank[evidenceLevelForAssociation(b)] - evidenceRank[evidenceLevelForAssociation(a)]
      || tierStrength(tierOf(b)) - tierStrength(tierOf(a)))
    group.evidence_level = evidenceLevelForAssociation(group.associations[0])
    if (group.host_id_level === 'species') for (const genus of group.genera) cover(group, 'genus', genus)
    if (group.host_id_level !== 'family') cover(group, 'family', group.family)
  }

  return [...groups.values()].map(({ genera, ...group }) => {
    const names = { species: [], genus: [...genera], family: [group.family] }[group.host_id_level]
    const covering = names.map(name => covers.get(coverKey(group, group.host_id_level, name))).filter(Boolean)
    return {
      ...group,
      overlap: covering[0]?.rank || null,
      outranks_cover: covering.length > 0
        && covering.every(({ evidence }) => evidence < evidenceRank[group.evidence_level]),
    }
  })
}

/** The plant's rank in words: "Genus only", or both ranks in the rare case that they differ. */
export function hostRankLabel(rank, level = rank) {
  if (rank !== level) return [rank, level].filter(Boolean).join(' / ')
  if (rank === 'genus') return 'Genus only'
  return rank ? rank[0].toUpperCase() + rank.slice(1) : '—'
}

export const hostDisplayTitle = (plant) => [
  hostRankLabel(plant.rank, plant.host_id_level),
  plant.accepted_name ? `Accepted: ${plant.accepted_name}` : null,
  plant.family,
  plant.evidence_display,
  plant.evidence_detail,
  `${Number(plant.gbif_records || 0).toLocaleString()} ${plant.rank === 'genus' ? 'map points' : 'GBIF records'}`,
  plant.source_record_count > 1 ? `${plant.source_record_count} source records` : null,
  plant.overlap ? `Already covered by a named ${plant.overlap} in this ${plant.host_id_level}` : null,
].filter(Boolean).join('; ')

export const compactSourceLabel = (source) => {
  if (!source || source === '—') return null
  return source
    .replace(/\s+/g, ' ')
    .replace(/Catalogue row\.\s*/i, '')
    .split(/[;|]|\.(?!\s*\d)/)[0]
    .trim()
}

const distinct = (values) => [...new Set(values.map(value => String(value || '').trim()).filter(Boolean))]

const recordedLabel = (association) =>
  association.citation_for_ui || association.source_citation || association.source_refs || '—'
const ownCitation = (association) => String(association.source_citation || '').split(',')[0].trim()

/**
 * Citation label for each record. Some records carry another paper's label: "Beccaloni et al. 2008" on
 * Muriel et al.'s DOI. When a label is used with several URLs, the record's own citation replaces it
 * if the label belongs to a different URL, or if the citation belongs to this one.
 */
function citationLabeller(associations) {
  const urlsByLabel = new Map()
  const homes = new Map()
  const add = (map, key, url) => map.set(key, (map.get(key) || new Set()).add(url))
  for (const association of associations) {
    const label = recordedLabel(association)
    add(urlsByLabel, label, association.doi_or_url)
    if (label === ownCitation(association)) add(homes, label, association.doi_or_url)
  }
  return (association) => {
    const label = recordedLabel(association)
    const citation = ownCitation(association)
    const url = association.doi_or_url
    if (!citation || !(urlsByLabel.get(label)?.size > 1)) return label
    const labelLivesElsewhere = homes.has(label) && !homes.get(label).has(url)
    return labelLivesElsewhere || homes.get(citation)?.has(url) ? citation : label
  }
}

/** One link per citation and URL. */
function associationSourceLinks(associations, labelFor) {
  const links = new Map()
  for (const association of associations) {
    const label = labelFor(association)
    const url = association.doi_or_url || null
    links.set(`${label}|${url || ''}`, { label, url })
  }
  return [...links.values()]
}

function hostPlantRow(group, associations, hostPlantStore, labelFor) {
  const [association] = associations
  const taxon = hostPlantStore.taxaBySlug.get(association.host_taxon_slug)
  const accepted = acceptedHostName(taxon)
  const evidenceLevel = evidenceLevelForAssociation(association)
  const tier = evidenceTier(tierOf(association))
  const family = association.host_plant_family || taxon?.family || '—'
  // One record can already carry several reported names.
  const reportedAs = distinct(associations.flatMap(a => String(a.host_plant_name_verbatim || '').split('; ')))
  const evidenceItems = distinct(associations.map(a =>
    cleanHostNote(a.evidence_detail) || cleanHostNote(a.evidence_basis) || a.evidence_type))
  const noteItems = distinct(associations.flatMap(a => [
    cleanHostNote(a.notes_for_web_app) || cleanHostNote(a.caveats),
    // Why a doubted record is doubted is the one thing its reader needs.
    a.evidence_tier === 'needs_verification' && cleanHostNote(a.audit_reason),
  ]))
  const sourceLinks = associationSourceLinks(associations, labelFor)
  const source = distinct(sourceLinks.map(link => link.label)).join('; ')
  return {
    id: association.id,
    source_ids: associations.map(a => a.id),
    source_record_count: associations.length,
    overlap: group.overlap,
    outranks_cover: group.outranks_cover,
    butterfly: association.butterfly_taxon,
    host: association.host_taxon_name,
    reported_as: reportedAs.join('; '),
    accepted_host: accepted,
    host_rank: association.host_taxon_rank,
    family,
    evidence_level: evidenceLevel,
    evidence_tier: tier.key,
    evidence_display: tier.en,
    locality_scope: association.locality_scope || null,
    locality_display: LOCALITY_SCOPES.find(scope => scope.key === association.locality_scope)?.en || '',
    host_id_level: group.host_id_level,
    confidence: association.confidence === 'needs_check' ? 'needs check' : association.confidence,
    confidence_display: hostPlantStore.confidenceDisplayLabel(association.confidence),
    confidence_bucket: association.confidence_bucket || hostPlantStore.confidenceBucket(association.confidence),
    evidence: evidenceItems.join('; ') || '—',
    evidenceItems,
    source,
    sourceLinks,
    // The map shows at most 2,000 points per species; this is how many places GBIF has in the map area.
    // A genus map joins the thinned points of its species, so for a genus this counts the points on the map.
    gbif_records: (association.host_taxon_rank === 'genus' ? null : taxon?.gbif_record_count) ?? taxon?.occurrence_count ?? 0,
    mapped: (taxon?.occurrence_count || 0) > 0,
    notes: noteItems.join('; '),
    noteItems,
  }
}

const activeHostGroups = (activeSpecies, hostPlantStore) => groupHostPlantAssociations(
  hostPlantStore.associations.filter(a => activeSpecies.has(a.butterfly_taxon)), hostPlantStore.taxaBySlug)

/** Every source record of the active butterflies, one row each. */
export function buildHostPlantEvidenceRows(activeSpecies, hostPlantStore) {
  const labelFor = citationLabeller(hostPlantStore.associations)
  const groupOf = new Map(activeHostGroups(activeSpecies, hostPlantStore)
    .flatMap(group => group.associations.map(a => [a, group])))
  return hostPlantStore.associations
    .filter(association => groupOf.has(association))
    .map(association => hostPlantRow(groupOf.get(association), [association], hostPlantStore, labelFor))
}

/** One row per distinct butterfly, host plant and rank, with its source records merged. */
export function buildHostPlantTaxonRows(activeSpecies, hostPlantStore) {
  const labelFor = citationLabeller(hostPlantStore.associations)
  return activeHostGroups(activeSpecies, hostPlantStore)
    .map(group => hostPlantRow(group, group.associations, hostPlantStore, labelFor))
}

/** The default view: leave out genus and family rows that a finer host already covers. */
export const nonOverlappingHostRows = (taxonRows) => taxonRows.filter(row => !row.overlap)

const counted = (count, one, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`

/**
 * The drawer's line on how the listed hosts relate to the source records, or null when they match one to one.
 * e.g. "Consolidated from 61 source records (6 additional records for listed hosts, 8 overlapping genus-only records)"
 */
export function hostConsolidationSummary(taxonRows, { includeOverlapping = false } = {}) {
  const recordsIn = rows => rows.reduce((sum, row) => sum + row.source_record_count, 0)
  const total = recordsIn(taxonRows)
  if (includeOverlapping) {
    return [
      total > taxonRows.length
        ? `${counted(taxonRows.length, 'host name')} from ${counted(total, 'source record')} (see Evidence rows for individual citations).`
        : null,
      taxonRows.some(row => row.overlap) ? 'Dashed: already covered by a more precise host of this butterfly.' : null,
    ].filter(Boolean).join(' ') || null
  }
  const kept = nonOverlappingHostRows(taxonRows)
  if (total === kept.length) return null
  const additional = recordsIn(kept) - kept.length
  const overlapping = level => recordsIn(taxonRows.filter(row => row.overlap && row.host_id_level === level))
  const parts = [
    additional && counted(additional, 'additional record for listed hosts', 'additional records for listed hosts'),
    ...['genus', 'family'].map(level => overlapping(level) && counted(overlapping(level), `overlapping ${level}-only record`)),
  ].filter(Boolean)
  return `Consolidated from ${counted(total, 'source record')} (${parts.join(', ')})`
}

/** One row per butterfly. Counts always describe the host plants in `hostPlants`, never raw records. */
export function buildHostPlantButterflyRows(taxonRows, { includeOverlapping = false } = {}) {
  const byButterfly = new Map()
  for (const row of taxonRows) {
    const rows = byButterfly.get(row.butterfly) || []
    rows.push(row)
    byButterfly.set(row.butterfly, rows)
  }

  return [...byButterfly].map(([butterfly, allRows]) => {
    const rows = includeOverlapping ? allRows : nonOverlappingHostRows(allRows)
    const hosts = rows.map(row => ({
      id: row.id,
      name: row.host,
      accepted_name: row.accepted_host,
      confidence: row.confidence,
      confidence_bucket: row.confidence_bucket,
      evidence_level: row.evidence_level,
      evidence_tier: row.evidence_tier,
      evidence_display: row.evidence_display,
      evidence_detail: row.evidence,
      host_id_level: row.host_id_level,
      rank: row.host_rank,
      family: row.family,
      gbif_records: row.gbif_records,
      source_record_count: row.source_record_count,
      overlap: row.overlap,
    })).sort((a, b) =>
      tierStrength(b.evidence_tier) - tierStrength(a.evidence_tier) || a.name.localeCompare(b.name))
    const byLevel = hostPlantsByHostIdLevel(hosts)
    // Sources and families come from every record, so a merged one is never lost.
    const sources = new Map()
    for (const { label, url } of allRows.flatMap(row => row.sourceLinks)) {
      const compact = compactSourceLabel(label)
      if (compact) sources.set(`${compact}|${url || ''}`, { label: compact, url })
    }
    const sourceLinks = [...sources.values()].sort((a, b) => a.label.localeCompare(b.label))
    const families = distinct(allRows.map(row => row.family)).filter(family => family !== '—').sort()
    return {
      butterfly,
      hostPlants: hosts,
      host_count: hosts.length,
      counts: Object.fromEntries(HOST_LEVELS.map(level => [level, byLevel[level].length])),
      source_record_count: allRows.reduce((sum, row) => sum + row.source_record_count, 0),
      consolidation: hostConsolidationSummary(allRows, { includeOverlapping }),
      hides_stronger_genus_record: !includeOverlapping
        && allRows.some(row => row.host_id_level === 'genus' && row.outranks_cover),
      families,
      sources: distinct(sourceLinks.map(link => link.label)),
      sourceLinks,
      occurrence_backed_count: rows.filter(row => row.mapped).length,
      searchText: [
        butterfly,
        ...hosts.map(host => host.name),
        // Include corrected/accepted names so the filter matches either the
        // originally reported name or the GBIF-resolved one.
        ...hosts.map(host => host.accepted_name).filter(Boolean),
        ...families,
        ...sourceLinks.map(link => link.label),
      ].join(' ').toLowerCase(),
    }
  })
}

export function filterHostPlantButterflyRows(data, filters) {
  const query = String(filters.hostplants || filters.scientific_name || '').trim().toLowerCase()
  if (!query) return data
  return data.filter(row => row.searchText.includes(query))
}

export function filterHostPlantEvidenceRows(data, filters) {
  return data.filter(row => {
    const butterfly = String(filters.butterfly || filters.scientific_name || '').trim().toLowerCase()
    const host = String(filters.host || '').trim().toLowerCase()
    const confidence = String(filters.confidence || '').trim().toLowerCase()
    const family = String(filters.family || '').trim().toLowerCase()
    const source = String(filters.source || '').trim().toLowerCase()
    const mapped = String(filters.mapped || '').trim().toLowerCase()
    if (butterfly && !row.butterfly.toLowerCase().includes(butterfly)) return false
    // Match either the originally reported host name or the corrected/accepted one.
    if (host && !`${row.host} ${row.accepted_host || ''}`.toLowerCase().includes(host)) return false
    if (confidence && ![row.evidence_tier, row.evidence_level].includes(confidence)) return false
    if (filters.locality_scope && row.locality_scope !== filters.locality_scope) return false
    if (family && row.family.toLowerCase() !== family) return false
    if (source && !row.source.toLowerCase().includes(source)) return false
    if (mapped === 'yes' && !row.mapped) return false
    if (mapped === 'no' && row.mapped) return false
    return true
  })
}

export function compareHostPlantButterflyRows(a, b, col, direction) {
  let valA = a[col]
  let valB = b[col]
  if (col === 'host_count') {
    valA = a.host_count
    valB = b.host_count
  } else if (col === 'occurrence_backed_count') {
    valA = a.occurrence_backed_count
    valB = b.occurrence_backed_count
  } else if (col === 'species') {
    valA = a.counts.species
    valB = b.counts.species
  } else if (col === 'genus') {
    valA = a.counts.genus
    valB = b.counts.genus
  } else if (col === 'family') {
    valA = a.counts.family
    valB = b.counts.family
  } else {
    valA = String(valA || '').toLowerCase()
    valB = String(valB || '').toLowerCase()
  }
  return compareValues(valA, valB, direction)
}

export function compareHostPlantEvidenceRows(a, b, col, direction) {
  let valA = a[col]
  let valB = b[col]
  if (col === 'gbif_records') {
    valA = a.gbif_records
    valB = b.gbif_records
  } else if (col === 'evidence_level') {
    valA = tierStrength(a.evidence_tier)
    valB = tierStrength(b.evidence_tier)
  } else {
    valA = String(valA || '').toLowerCase()
    valB = String(valB || '').toLowerCase()
  }
  return compareValues(valA, valB, direction)
}

export const hostPlantsByHostIdLevel = (plants) => ({
  species: plants.filter(plant => plant.host_id_level === 'species'),
  genus: plants.filter(plant => plant.host_id_level === 'genus'),
  family: plants.filter(plant => plant.host_id_level === 'family'),
})

export const confidenceClass = (confidence) => {
  const normalized = String(confidence || '').toLowerCase().replace(/\s+/g, '-')
  if (normalized === 'needs-check') return 'low'
  return normalized || 'unknown'
}

export const hostLevelClass = (level) => {
  const normalized = String(level || '').toLowerCase().replace(/\s+/g, '-')
  return ['species', 'genus', 'family'].includes(normalized) ? normalized : 'unknown'
}

export const conciseList = (items, limit = 3) => {
  if (!items?.length) return '—'
  const visible = items.slice(0, limit).join(', ')
  const extra = items.length > limit ? ` +${items.length - limit} more` : ''
  return `${visible}${extra}`
}

export function hostButterflyCsvValue(row, key) {
  switch (key) {
    case 'butterfly': return row.butterfly
    case 'host_count': return row.hostPlants
      .map(p => (p.accepted_name ? `${p.name} -> ${p.accepted_name}` : p.name))
      .join('; ')
    case 'species': return row.counts.species
    case 'genus': return row.counts.genus
    case 'family': return row.counts.family
    case 'families': return row.families.join('; ')
    case 'occurrence_backed_count': return row.occurrence_backed_count
    case 'sources': return row.sources.join('; ')
    default: return row[key] ?? ''
  }
}

export function hostEvidenceCsvValue(row, key) {
  switch (key) {
    case 'host': return row.accepted_host ? `${row.host} -> ${row.accepted_host}` : row.host
    case 'host_rank': return hostRankLabel(row.host_rank, row.host_id_level)
    case 'evidence_level': return row.evidence_display
    case 'mapped': return row.mapped ? 'Yes' : 'No'
    default: return row[key] ?? ''
  }
}
