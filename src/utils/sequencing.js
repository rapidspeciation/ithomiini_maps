import { filterText, matchesColumn } from './tableFilters'
import { evidenceTypes } from './statusFilters'
import { HIGHER_TAXON_RANKS, isSpeciesLevelRecord, normalizeTaxonRank, PLACEHOLDER_GENERA } from './taxonRank'

export const NO_GENUS = 'Unresolved genus'

function mapGenus(record) {
  const rank = normalizeTaxonRank(record.taxon_rank)
  if (HIGHER_TAXON_RANKS.has(rank) && !['GENUS', 'SUBGENUS'].includes(rank)) return NO_GENUS
  if (record.genus && !PLACEHOLDER_GENERA.has(record.genus)) return record.genus
  return isSpeciesLevelRecord(record) ? record.scientific_name.split(' ')[0] : NO_GENUS
}

export function referenceSelection(features, totalSanger) {
  let selected = 0
  const names = new Set()
  for (const { properties: row } of features) {
    if (row.source === SANGER) selected++
    names.add(row.scientific_name)
  }
  // Include taxa without map records as long as all Sanger records are present.
  if (totalSanger && selected === totalSanger) return null
  for (const name of ['annette', 'andromica']) {
    if (names.has('Genus2 ' + name)) names.add('Greta ' + name)
  }
  return names
}

export const SANGER = 'Sanger Institute'

function groupRows(items, byGenus) {
  const groups = new Map()
  for (const item of items) {
    const label = byGenus ? item.genus : item.name
    if (!groups.has(label)) groups.set(label, { label, counts: [0, 0, 0, 0], items: [] })
    const group = groups.get(label)
    group.items.push(item)
    item.counts.forEach((value, i) => { group.counts[i] += value })
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label))
}

// All existing map filters have already been applied by the store.
export function mapTaxa(features) {
  const taxa = new Map()
  for (const { properties: record } of features) {
    if (record.source !== SANGER) continue
    const name = record.scientific_name || 'Unknown'
    if (!taxa.has(name)) taxa.set(name, { name, genus: mapGenus(record), counts: [0, 0, 0, 0], records: [] })
    const item = taxa.get(name)
    item.records.push(record)
    const index = evidenceTypes.indexOf(record.sequencing_status)
    if (index >= 0) item.counts[index]++
  }
  for (const item of taxa.values()) {
    item.records.sort((a, b) => Number(Boolean(b.sequencing_url)) - Number(Boolean(a.sequencing_url)))
  }
  return [...taxa.values()]
}

export function sourceTaxa(taxa, selectedNames) {
  return Object.entries(taxa).filter(([name]) => !selectedNames || selectedNames.has(name))
    .map(([name, evidence]) => ({
      name, genus: name.split(' ')[0], evidence,
      counts: [evidence.manifest, evidence.missing, evidence.matched + evidence.absent.length, evidence.absent.length],
    }))
}

export function summarize(items, query, byGenus, stage = null) {
  const q = filterText(query)
  const matching = q ? items.filter(item => matchesColumn(item.name, q)) : items
  // Test the displayed row as a whole. A matching genus keeps all of its species.
  const groups = groupRows(matching, byGenus).filter(group => {
    if (stage === 'conflicts') return group.items.some(item => item.evidence.conflicts > 0)
    return stage == null || group.counts[stage] > 0
  })
  const totals = [0, 0, 0, 0]
  for (const group of groups) group.counts.forEach((n, i) => { totals[i] += n })
  return { groups, totals, visible: groups.flatMap(group => group.items) }
}
