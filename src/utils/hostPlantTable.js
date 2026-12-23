import { compareValues } from '../composables/useTableSort'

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
  { key: 'evidence_level', label: 'Evidence', width: '110px' },
  { key: 'evidence', label: 'Evidence basis', width: '280px' },
  { key: 'source', label: 'Source', width: '280px' },
  { key: 'gbif_records', label: 'GBIF records', width: '110px' },
  { key: 'mapped', label: 'On map', width: '80px', title: 'Whether GBIF map points exist for this host plant taxon' },
  { key: 'notes', label: 'Notes', width: '320px' },
]

// CSV only: the tables show it as a pill or a summary line.
export const HOST_RECORDS_CSV_COLUMN = { key: 'source_record_count', label: 'Records' }

export const evidenceRank = { direct: 3, literature: 2, needs_check: 1, unknown: 0 }

const HOST_LEVELS = ['species', 'genus', 'family']
const CSV_TODO_NOTE = /\s*Exact butterfly-host-rank key appears \d+ times in current CSV; UI should merge citations or deduplicate display\.?/gi

/** Drop the data pipeline's reminder to itself; the rest of the note stays. */
export const cleanHostNote = (text) => String(text || '').replace(CSV_TODO_NOTE, '').trim()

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
  if (evidenceRank[association?.evidence_level]) return association.evidence_level
  return { high: 'direct', medium: 'literature' }[association?.confidence] || 'needs_check'
}

/**
 * One group per distinct butterfly, host plant and host rank.
 * `associations` lists the group's source records, strongest evidence first, and
 * `overlap` names the finer rank that already covers a genus-only or family-only
 * host for the same butterfly (null when the group adds a host of its own).
 */
export function groupHostPlantAssociations(associations, taxaBySlug = new Map()) {
  const groups = new Map()
  const coveredBy = new Map()
  const cover = (butterfly, rank, name, finerRank) => {
    if (!name) return
    const key = `${butterfly}|${rank}|${normalizeHostName(name)}`
    if (coveredBy.get(key) !== 'species') coveredBy.set(key, finerRank)
  }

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

  for (const group of groups.values()) {
    if (group.host_id_level === 'species') {
      for (const genus of group.genera) cover(group.butterfly, 'genus', genus, 'species')
    }
    if (group.host_id_level !== 'family') cover(group.butterfly, 'family', group.family, group.host_id_level)
  }

  return [...groups.values()].map(({ genera, ...group }) => {
    const names = { species: [], genus: [...genera], family: [group.family] }[group.host_id_level]
    const sorted = [...group.associations].sort((a, b) =>
      evidenceRank[evidenceLevelForAssociation(b)] - evidenceRank[evidenceLevelForAssociation(a)])
    return {
      ...group,
      associations: sorted,
      evidence_level: evidenceLevelForAssociation(sorted[0]),
      overlap: names
        .map(name => coveredBy.get(`${group.butterfly}|${group.host_id_level}|${normalizeHostName(name)}`))
        .find(Boolean) || null,
    }
  })
}

export const hostDisplayTitle = (plant) => [
  `${plant.rank} / ${plant.host_id_level}`,
  plant.accepted_name ? `Accepted: ${plant.accepted_name}` : null,
  plant.family,
  plant.evidence_display,
  plant.evidence_detail,
  `${Number(plant.gbif_records || 0).toLocaleString()} GBIF records`,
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

const associationSource = (association) =>
  association.citation_for_ui || association.source_citation || association.source_refs || '—'

/** One link per citation and URL. A label shared by two URLs falls back to each record's own citation. */
function associationSourceLinks(associations) {
  const links = new Map()
  for (const association of associations) {
    const label = associationSource(association)
    const url = association.doi_or_url || null
    const key = `${label}|${url || ''}`
    if (!links.has(key)) {
      links.set(key, { label, url, citation: String(association.source_citation || '').split(',')[0].trim() })
    }
  }
  const all = [...links.values()]
  return all.map(({ label, url, citation }) => ({
    label: citation && all.filter(link => link.label === label).length > 1 ? citation : label,
    url,
  }))
}

function hostPlantRow(group, associations, hostPlantStore) {
  const [association] = associations
  const taxon = hostPlantStore.taxaBySlug.get(association.host_taxon_slug)
  const accepted = acceptedHostName(taxon)
  const evidenceLevel = evidenceLevelForAssociation(association)
  const evidenceDisplay = hostPlantStore.evidenceLevels.find(level => level.key === evidenceLevel)?.label || 'Needs check'
  const family = association.host_plant_family || taxon?.family || '—'
  const reportedAs = distinct(associations.map(a => a.host_plant_name_verbatim))
  const evidenceItems = distinct(associations.map(a =>
    cleanHostNote(a.evidence_detail) || cleanHostNote(a.evidence_basis) || a.evidence_type))
  const noteItems = distinct(associations.map(a => cleanHostNote(a.notes_for_web_app) || cleanHostNote(a.caveats)))
  const sourceLinks = associationSourceLinks(associations)
  const source = distinct(sourceLinks.map(link => link.label)).join('; ')
  return {
    id: association.id,
    source_ids: associations.map(a => a.id),
    source_record_count: associations.length,
    overlap: group.overlap,
    butterfly: association.butterfly_taxon,
    host: association.host_taxon_name,
    reported_as: reportedAs.join('; '),
    accepted_host: accepted,
    host_rank: association.host_taxon_rank,
    family,
    evidence_level: evidenceLevel,
    evidence_display: evidenceDisplay,
    host_id_level: group.host_id_level,
    confidence: association.confidence === 'needs_check' ? 'needs check' : association.confidence,
    confidence_display: hostPlantStore.confidenceDisplayLabel(association.confidence),
    confidence_bucket: association.confidence_bucket || hostPlantStore.confidenceBucket(association.confidence),
    evidence: evidenceItems.join('; ') || '—',
    evidenceItems,
    source,
    sourceLinks,
    gbif_records: taxon?.occurrence_count || 0,
    mapped: (taxon?.occurrence_count || 0) > 0,
    notes: noteItems.join('; '),
    noteItems,
  }
}

/** Every source record of the active butterflies, one row each. */
export function buildHostPlantEvidenceRows(activeSpecies, hostPlantStore) {
  const groups = groupHostPlantAssociations(
    hostPlantStore.associations.filter(a => activeSpecies.has(a.butterfly_taxon)), hostPlantStore.taxaBySlug)
  const groupOf = new Map(groups.flatMap(group => group.associations.map(a => [a, group])))
  return hostPlantStore.associations
    .filter(association => groupOf.has(association))
    .map(association => hostPlantRow(groupOf.get(association), [association], hostPlantStore))
}

/** One row per distinct butterfly, host plant and rank, with its source records merged. */
export function buildHostPlantTaxonRows(activeSpecies, hostPlantStore) {
  return groupHostPlantAssociations(
    hostPlantStore.associations.filter(a => activeSpecies.has(a.butterfly_taxon)), hostPlantStore.taxaBySlug)
    .map(group => hostPlantRow(group, group.associations, hostPlantStore))
}

/** The default view: leave out genus and family rows that a finer host already covers. */
export const nonOverlappingHostRows = (taxonRows) => taxonRows.filter(row => !row.overlap)

const plural = (count, singular) => `${count.toLocaleString()} ${singular}${count === 1 ? '' : 's'}`

/** e.g. "Consolidated from 61 source records (6 repeated citations, 8 overlapping genus-only records)" */
export function hostConsolidationSummary(taxonRows) {
  const recordsIn = rows => rows.reduce((sum, row) => sum + row.source_record_count, 0)
  const kept = nonOverlappingHostRows(taxonRows)
  const total = recordsIn(taxonRows)
  if (total === kept.length) return null
  const overlapping = level => recordsIn(taxonRows.filter(row => row.overlap && row.host_id_level === level))
  const parts = [
    [recordsIn(kept) - kept.length, 'repeated citation'],
    [overlapping('genus'), 'overlapping genus-only record'],
    [overlapping('family'), 'overlapping family-only record'],
  ].filter(([count]) => count > 0).map(([count, label]) => plural(count, label))
  return `Consolidated from ${plural(total, 'source record')} (${parts.join(', ')})`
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
      evidence_display: row.evidence_display,
      evidence_detail: row.evidence,
      host_id_level: row.host_id_level,
      rank: row.host_rank,
      family: row.family,
      gbif_records: row.gbif_records,
      source_record_count: row.source_record_count,
      overlap: row.overlap,
    })).sort((a, b) =>
      evidenceRank[b.evidence_level] - evidenceRank[a.evidence_level] || a.name.localeCompare(b.name))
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
      consolidation: hostConsolidationSummary(allRows),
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
    if (confidence && row.evidence_level.toLowerCase() !== confidence) return false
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
    valA = evidenceRank[a.evidence_level] || 0
    valB = evidenceRank[b.evidence_level] || 0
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
    case 'host_rank': return `${row.host_rank} / ${row.host_id_level}`
    case 'evidence_level': return row.evidence_display
    case 'mapped': return row.mapped ? 'Yes' : 'No'
    default: return row[key] ?? ''
  }
}
