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

export const evidenceRank = { direct: 3, literature: 2, needs_check: 1, unknown: 0 }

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

export const hostDisplayTitle = (plant) => [
  `${plant.rank} / ${plant.host_id_level}`,
  plant.accepted_name ? `Accepted: ${plant.accepted_name}` : null,
  plant.family,
  plant.evidence_display,
  plant.evidence_detail,
  `${Number(plant.gbif_records || 0).toLocaleString()} GBIF records`,
].filter(Boolean).join('; ')

export const compactSourceLabel = (source) => {
  if (!source || source === '—') return null
  return source
    .replace(/\s+/g, ' ')
    .replace(/Catalogue row\.\s*/i, '')
    .split(/[.;|]/)[0]
    .trim()
}

export function buildHostPlantEvidenceRows(activeSpecies, hostPlantStore) {
  const rows = []
  for (const association of hostPlantStore.associations) {
    if (!association.butterfly_taxon || !activeSpecies.has(association.butterfly_taxon)) continue
    const taxon = hostPlantStore.taxaBySlug.get(association.host_taxon_slug)
    const accepted = acceptedHostName(taxon)
    const source = association.citation_for_ui
      || association.source_citation
      || association.source_refs
      || '—'
    rows.push({
      id: association.id,
      butterfly: association.butterfly_taxon,
      host: association.host_taxon_name,
      reported_as: association.host_plant_name_verbatim,
      accepted_host: accepted,
      host_rank: association.host_taxon_rank,
      family: association.host_plant_family || taxon?.family || '—',
      evidence_level: association.evidence_level || 'needs_check',
      evidence_display: hostPlantStore.evidenceLevels.find(level => level.key === association.evidence_level)?.label || 'Needs check',
      host_id_level: association.host_id_level || association.host_taxon_rank,
      confidence: association.confidence === 'needs_check' ? 'needs check' : association.confidence,
      confidence_display: hostPlantStore.confidenceDisplayLabel(association.confidence),
      confidence_bucket: association.confidence_bucket || hostPlantStore.confidenceBucket(association.confidence),
      evidence: association.evidence_detail || association.evidence_basis || association.evidence_type || '—',
      source,
      source_url: association.doi_or_url,
      gbif_records: taxon?.occurrence_count || 0,
      mapped: (taxon?.occurrence_count || 0) > 0,
      notes: association.notes_for_web_app || association.caveats || '',
      searchText: [
        association.butterfly_taxon,
        association.host_taxon_name,
        association.host_plant_name_verbatim,
        accepted,
        association.host_taxon_rank,
        association.host_plant_family,
        association.evidence_level,
        association.host_id_level,
        association.evidence_detail,
        association.confidence,
        association.evidence_basis,
        association.evidence_type,
        source,
        association.notes_for_web_app,
        association.caveats,
      ].filter(Boolean).join(' ').toLowerCase(),
    })
  }
  return rows
}

export function buildHostPlantButterflyRows(evidenceRows) {
  const byButterfly = new Map()
  for (const row of evidenceRows) {
    const entry = byButterfly.get(row.butterfly) || {
      butterfly: row.butterfly,
      hostPlants: new Map(),
      counts: { species: 0, genus: 0, family: 0 },
      families: new Set(),
      sources: new Map(),
      occurrenceBacked: new Set(),
    }
    const existing = entry.hostPlants.get(row.host)
    if (!existing || evidenceRank[row.evidence_level] > evidenceRank[existing.evidence_level]) {
      entry.hostPlants.set(row.host, {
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
      })
    }
    if (entry.counts[row.host_id_level] != null) entry.counts[row.host_id_level] += 1
    if (row.family && row.family !== '—') entry.families.add(row.family)
    const source = compactSourceLabel(row.source)
    if (source && !entry.sources.has(source)) {
      entry.sources.set(source, { label: source, url: row.source_url })
    } else if (source && row.source_url && !entry.sources.get(source)?.url) {
      entry.sources.set(source, { label: source, url: row.source_url })
    }
    if (row.mapped) entry.occurrenceBacked.add(row.host)
    byButterfly.set(row.butterfly, entry)
  }

  return [...byButterfly.values()].map(entry => {
    const hosts = [...entry.hostPlants.values()].sort((a, b) => {
      const rankDiff = evidenceRank[b.evidence_level] - evidenceRank[a.evidence_level]
      if (rankDiff) return rankDiff
      return a.name.localeCompare(b.name)
    })
    return {
      butterfly: entry.butterfly,
      hostPlants: hosts,
      host_count: hosts.length,
      counts: entry.counts,
      families: [...entry.families].sort(),
      sources: [...entry.sources.keys()].sort(),
      sourceLinks: [...entry.sources.values()].sort((a, b) => a.label.localeCompare(b.label)),
      occurrence_backed_count: entry.occurrenceBacked.size,
      searchText: [
        entry.butterfly,
        ...hosts.map(host => host.name),
        // Include corrected/accepted names so the filter matches either the
        // originally reported name or the GBIF-resolved one.
        ...hosts.map(host => host.accepted_name).filter(Boolean),
        ...entry.families,
        ...entry.sources.keys(),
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
  species: plants.filter(plant => plant.host_id_level === 'species' || plant.rank === 'species'),
  genus: plants.filter(plant => plant.host_id_level === 'genus' || plant.rank === 'genus'),
  family: plants.filter(plant => plant.host_id_level === 'family' || plant.rank === 'family'),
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
