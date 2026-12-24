/** Everything recorded within a few kilometres of a point: Meier Group specimens and the plants butterflies feed on. */
import { countUniqueIndividuals, haversineDistance } from './clusterStats'
import { displaySourceLabel, displayStatusLabel, displayTribeLabel } from './constants'
import { groupCollectionSites } from './collectionSites'
import { acceptedHostName, evidenceLevelForAssociation, evidenceRank, hostIdLevelForAssociation } from './hostPlantTable'
import { isSpeciesLevelRecord } from './taxonRank'

export const AREA_RADII = [10, 15, 25]
export const SPECIMEN_STATUSES = ['Sequenced', 'Manifest only', 'Tissue only', 'Unverified']
/** The plant filter's choices besides one butterfly's name. */
export const BUTTERFLIES_HERE = 'here'
export const ANY_BUTTERFLY = 'any'

const KM_PER_DEGREE = 111.19

/** The box of whole degrees around the circle, a little generous so rounding never cuts a record. */
function boundsAround({ lat, lng }, radiusKm) {
  const height = radiusKm / KM_PER_DEGREE * 1.001
  const width = height / Math.max(0.01, Math.cos((Math.abs(lat) + height) * Math.PI / 180))
  return { south: lat - height, north: lat + height, west: lng - width, east: lng + width }
}

/** Names of the one-degree files a circle touches (scripts/host_plants/build_area_cells.py writes them). */
export function areaCells(centre, radiusKm) {
  const { south, north, west, east } = boundsAround(centre, radiusKm)
  const names = []
  for (let lat = Math.floor(south); lat <= Math.floor(north); lat++) {
    for (let lng = Math.floor(west); lng <= Math.floor(east); lng++) {
      names.push(`${lat < 0 ? 'S' : 'N'}${String(Math.abs(lat)).padStart(2, '0')}_${lng < 0 ? 'W' : 'E'}${String(Math.abs(lng)).padStart(3, '0')}`)
    }
  }
  return names
}

/** The rows within the radius, edge included, each with its distance in `km`. Rows carry `lat` and `lng`. */
export function recordsWithin(rows, centre, radiusKm) {
  const { south, north, west, east } = boundsAround(centre, radiusKm)
  const near = []
  for (const row of rows) {
    if (!(row.lat >= south && row.lat <= north && row.lng >= west && row.lng <= east)) continue
    const km = haversineDistance(centre.lat, centre.lng, row.lat, row.lng)
    if (km <= radiusKm) near.push({ row, km })
  }
  return near
}

/** A plant cell file as rows. */
export const plantRows = ({ taxa, rows }) =>
  rows.map(([taxon, lat, lng, uncertainty, gbifID]) => ({ slug: taxa[taxon], lat, lng, uncertainty, gbifID }))

/** The species names among some records, by name. */
export const speciesNames = records =>
  [...new Set(records.filter(isSpeciesLevelRecord).map(record => record.scientific_name))].sort((a, b) => a.localeCompare(b))

/** Individuals, sites, sequencing status and species of some specimens. The four statuses add up to the individuals. */
export function summariseSpecimens(records) {
  const count = (key, value) => countUniqueIndividuals(records.filter(record => record[key] === value))
  return {
    individuals: countUniqueIndividuals(records),
    sites: groupCollectionSites(records).length,
    statuses: SPECIMEN_STATUSES.map(status => ({ status, count: count('sequencing_status', status) })),
    species: speciesNames(records)
      .map(name => ({ name, count: count('scientific_name', name) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    unnamed: countUniqueIndividuals(records.filter(record => !isSpeciesLevelRecord(record))),
  }
}

/**
 * The plant species recorded near a place that are hosts of `butterflies` (null: of any butterfly in the Atlas),
 * reported at one of the `evidence` levels. Only hosts known to species count, and hosts that GBIF holds to be one
 * species share its records, so they are one plant under its accepted name (Dilkea parviflora is Dilkea retusa). Each
 * plant has its best evidence, its butterflies each with the best evidence for that pair, its records and the nearest one.
 */
export function summarisePlants(near, { associations, taxaBySlug, butterflies = null, evidence, hideWiderThanKm = null }) {
  const wanted = butterflies && new Set(butterflies)
  const hosts = new Map()
  const hostOfSlug = new Map()
  for (const association of associations) {
    if (wanted && !wanted.has(association.butterfly_taxon)) continue
    const level = evidenceLevelForAssociation(association)
    if (!evidence.includes(level) || hostIdLevelForAssociation(association) !== 'species') continue
    const taxon = taxaBySlug.get(association.host_taxon_slug)
    if (taxon?.rank !== 'species') continue
    const name = acceptedHostName(taxon) || taxon.canonical_name
    const host = hosts.get(name) || { name, family: taxon.family, evidence: level, slugs: new Set(), reportedAs: new Set(), butterflies: new Map(), records: new Map() }
    host.slugs.add(taxon.slug)
    host.reportedAs.add(taxon.canonical_name)
    if (evidenceRank[level] > evidenceRank[host.evidence]) host.evidence = level
    const known = host.butterflies.get(association.butterfly_taxon)
    if (!known || evidenceRank[level] > evidenceRank[known]) host.butterflies.set(association.butterfly_taxon, level)
    hosts.set(name, host)
    hostOfSlug.set(taxon.slug, host)
  }
  const hidden = new Set()
  for (const { row, km } of near) {
    const host = hostOfSlug.get(row.slug)
    if (!host) continue
    if (hideWiderThanKm !== null && row.uncertainty > hideWiderThanKm * 1000) hidden.add(row.gbifID)
    else host.records.set(row.gbifID, { ...row, km })
  }
  const plants = [...hosts.values()].filter(host => host.records.size).map(host => ({
    ...host,
    slugs: [...host.slugs],
    reportedAs: [...host.reportedAs].filter(name => name !== host.name),
    butterflies: [...host.butterflies].map(([name, evidence]) => ({ name, evidence })).sort((a, b) => a.name.localeCompare(b.name)),
    records: [...host.records.values()],
    nearestKm: Math.min(...[...host.records.values()].map(record => record.km)),
  })).sort((a, b) => b.records.length - a.records.length || a.nearestKm - b.nearestKm || a.name.localeCompare(b.name))
  const records = plants.flatMap(plant => plant.records)
  return {
    plants,
    records: records.length,
    withoutUncertainty: records.filter(record => record.uncertainty === null).length,
    hidden: hidden.size,
  }
}

/** A plant's butterflies by the evidence for each of them, strongest first. */
export function butterfliesByEvidence({ butterflies }) {
  const levels = [...new Set(butterflies.map(({ evidence }) => evidence))].sort((a, b) => evidenceRank[b] - evidenceRank[a])
  return levels.map(evidence => ({ evidence, names: butterflies.filter(butterfly => butterfly.evidence === evidence).map(({ name }) => name) }))
}

/** Writes "M. polymnia" for a name whose genus is the only one in `names` with its initial; other names stay whole. */
export function nameShortener(names) {
  const genera = new Map()
  for (const name of names) genera.set(name[0], (genera.get(name[0]) || new Set()).add(name.split(' ')[0]))
  return name => (genera.get(name[0])?.size === 1 ? name.replace(/^(\p{L})\p{L}+ /u, '$1. ') : name)
}

/** "0.0101, -76.2593" or "0.0101 -76.2593" as a point, or null when it is not a place on Earth. */
export function parseCoordinates(text) {
  const match = /^\s*([+-]?\d+(?:\.\d+)?)\s*°?\s*(?:,|;|\s)\s*([+-]?\d+(?:\.\d+)?)\s*°?\s*$/.exec(String(text ?? '').replace(/\u2212/g, '-'))
  if (!match) return null
  const [lat, lng] = [Number(match[1]), Number(match[2])]
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null
}

const LISTED = ['family', 'tribe', 'genus', 'species', 'subspecies', 'mimicry', 'status', 'country', 'collectionLocation']

/** The map filters that change these counts, in words: at most two names, then how many more. */
export function activeFilterLabels(filters, boundingBox) {
  const names = LISTED.flatMap(key => filters[key] || [])
  if (filters.sex !== 'all') names.push(filters.sex)
  if (filters.camidSearch) names.push('specimen search')
  if (filters.dateStart || filters.dateEnd) names.push('dates')
  if (filters.goatCoverage !== 'all' || filters.goatDataSource?.length || filters.goatChromosomeMin != null || filters.goatChromosomeMax != null) names.push('genome data')
  if (boundingBox) names.push('selected area')
  return names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names
}

const COMBINED = ['tribe', 'genus', 'species', 'subspecies']

/** Every map filter in full, for the CSV. A specimen search is named but not quoted, as it may be a specimen's ID. */
export function filterDescription(filters, boundingBox) {
  const label = { tribe: displayTribeLabel, status: displayStatusLabel, source: displaySourceLabel }
  const title = { mimicry: 'mimicry ring', status: 'sequencing status', source: 'data source', collectionLocation: 'locality' }
  const parts = ['source', ...LISTED].filter(key => filters[key]?.length).map(key =>
    `${COMBINED.includes(key) && filters.taxonomyCombinators?.[key] === 'OR' ? 'or ' : ''}${title[key] || key}: ${filters[key].map(label[key] || String).join(', ')}`)
  if (filters.sex !== 'all') parts.push(`sex: ${filters.sex}`)
  if (filters.camidSearch) parts.push('specimen search')
  if (filters.dateStart || filters.dateEnd) parts.push(`dates: ${filters.dateStart || 'any'} to ${filters.dateEnd || 'any'}`)
  if (filters.goatCoverage !== 'all') parts.push(`genome coverage: ${filters.goatCoverage}`)
  if (filters.goatDataSource?.length) parts.push(`genome data: ${filters.goatDataSource.join(', ')}`)
  if (filters.goatChromosomeMin != null || filters.goatChromosomeMax != null) parts.push(`chromosomes: ${filters.goatChromosomeMin ?? 'any'} to ${filters.goatChromosomeMax ?? 'any'}`)
  if (boundingBox) parts.push('selected map area')
  return parts.join('; ') || 'none'
}

/**
 * One table for the CSV: status, species and plant rows. Plants list their GBIF records; specimens only have counts.
 * Every row repeats the place and `settings`, the choices that made the counts.
 */
export function areaTable({ centre, radius, place, settings = {} }, specimens, plants, evidenceLabel) {
  const area = { place, latitude: centre.lat, longitude: centre.lng, radius_km: radius, ...settings }
  return [
    ...specimens.statuses.map(({ status, count }) => ({ ...area, group: 'Sequencing status', name: displayStatusLabel(status), count })),
    ...specimens.species.map(({ name, count }) => ({ ...area, group: 'Specimens by species', name, count })),
    ...(specimens.unnamed ? [{ ...area, group: 'Specimens by species', name: 'Not named to species', count: specimens.unnamed }] : []),
    ...plants.plants.map(plant => ({
      ...area, group: 'Host plant', name: plant.name, count: plant.records.length, reported_as: plant.reportedAs.join('; '), family: plant.family,
      strongest_evidence: evidenceLabel(plant.evidence),
      host_of: plant.butterflies.map(({ name, evidence }) => `${name} (${evidenceLabel(evidence)})`).join('; '),
      nearest_km: plant.nearestKm.toFixed(1),
      records_without_uncertainty: plant.records.filter(record => record.uncertainty === null).length,
      gbif_ids: plant.records.map(record => record.gbifID).join('; '),
    })),
  ]
}
export const AREA_CSV_COLUMNS = ['place', 'latitude', 'longitude', 'radius_km', 'group', 'name', 'count', 'reported_as', 'family', 'strongest_evidence',
  'host_of', 'nearest_km', 'records_without_uncertainty', 'gbif_ids',
  'map_filters', 'plants_shown_for', 'evidence_levels', 'location_uncertainty', 'gbif_download_doi'].map(key => ({ label: key, value: row => row[key] }))
