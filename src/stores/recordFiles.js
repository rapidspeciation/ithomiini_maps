import { fetchLocal, isOffline } from '../utils/connectivity'
import { decodeWbinPayload } from '../utils/wbinClient'

/** Compact record files are `.wbin.gz`; anything else is a plain JSON array of records. */
export const isCompactPath = path => /\.wbin(\.gz)?$/.test(path || '')

/** The current manifest's file for a chunk, found by its stable id, or by its source when the source is one file. */
export function currentFile(manifest, wanted) {
  if (wanted.tribe) return manifest?.chunks?.find(chunk => chunk.id === wanted.id) || null
  const info = manifest?.sources?.[wanted.source]
  const path = info?.compact_path || info?.file
  return path ? { path, count: info.records } : null
}

/**
 * Fetches record files. File names carry a content hash, so a tab left open across a weekly deploy asks for files that
 * are gone: on such a 404 the manifest is read again and the file's new name is tried once.
 * @param {{ onManifest?: (manifest: object) => void }} [options]
 */
export function createRecordReader({ onManifest } = {}) {
  let refreshed = null
  let refreshing = null

  function refreshManifest() {
    refreshing ??= (async () => {
      const response = await fetch(`${import.meta.env.BASE_URL}data/data_manifest.json`, { cache: 'no-store' })
      if (!response.ok) throw new Error(`data_manifest.json returned ${response.status}`)
      refreshed = await response.json()
      onManifest?.(refreshed)
      return refreshed
    })().finally(() => { refreshing = null })
    return refreshing
  }

  // A chunk that is not on the device is not asked for offline. The startup layer always is: the app is empty without it.
  const request = ({ tribe, source }, path, signal) => {
    const url = `${import.meta.env.BASE_URL}data/${path}`
    if (signal) return fetchLocal(url, { signal, what: tribe ? `${source}, ${tribe}` : source })
    return fetch(url)
  }

  /**
   * The records of one file: `{ path, source }`, plus `id` and `tribe` for a chunk and `count` when it is known.
   * @returns {Promise<object[]>} WbinRows from a compact file, plain objects from JSON
   */
  return async function readRecords(wanted, signal) {
    let { path, count } = wanted
    let response = await request(wanted, path, signal)
    if (response.status === 404 && isCompactPath(path) && !isOffline()) {
      let next = currentFile(refreshed, wanted)
      if (!next || next.path === path) next = currentFile(await refreshManifest(), wanted)
      if (next && next.path !== path) {
        ({ path, count } = next)
        response = await request(wanted, path, signal)
      }
    }
    if (!response.ok) throw new Error(`${path} returned ${response.status}`)

    const misplaced = (tribe, source) => (wanted.tribe && tribe !== wanted.tribe) || (source && source !== wanted.source)
    let rows
    let wrong
    if (isCompactPath(path)) {
      const table = await decodeWbinPayload(await response.arrayBuffer(), { source: wanted.source })
      const { tribe, source } = table.raw
      rows = table.rows()
      wrong = rows.some(row => misplaced(tribe?.get(row._i), source?.get(row._i)))
    } else {
      rows = await response.json()
      wrong = Array.isArray(rows) && rows.some(row => misplaced(row.tribe, row.source))
    }
    if (!Array.isArray(rows) || (count !== undefined && rows.length !== count)) throw new Error(`Incomplete ${path}`)
    if (wrong) throw new Error(`Unexpected classification in ${path}`)
    return rows
  }
}

// --- offline packs ------------------------------------------------------------------------------------------------------

// Tropical Andes contains Ecuador, so it wins when both are installed.
const REGION_PRECEDENCE = ['region_tropical_andes', 'region_ecuador']

/**
 * Installed files that can stand in for a chunk that cannot be fetched, best first: the full chunk of an earlier
 * version, then one region's part of it. The first one that loads is used alone, so no record is counted twice.
 * @param {{ tribe?: string, source: string }} wanted
 * @param {object[]} descriptors file entries of offline_packs.json, as saved when their pack was installed
 */
export function installedProviders(wanted, descriptors = []) {
  const tribe = wanted.tribe || 'Ithomiini'
  const holds = part => part.tribe === tribe && part.source === wanted.source
  const full = descriptors.filter(file => file.kind === 'occurrences' && holds(file))
  const regional = REGION_PRECEDENCE.flatMap(id => descriptors.filter(file =>
    file.kind === 'regional-occurrences' && file.id === id && file.record_counts?.some(holds)))
  return [...full, ...regional]
}

/** The records an installed file holds for a chunk, and the region they are limited to (null for a full chunk). */
export async function readInstalled(wanted, file, signal) {
  const response = await fetchLocal(`${import.meta.env.BASE_URL}${file.url}`, { signal, what: 'An offline pack' })
  if (!response.ok) throw new Error(`${file.url} returned ${response.status}`)
  const table = await decodeWbinPayload(await response.arrayBuffer())
  if (table.rowCount !== file.record_count) throw new Error(`Incomplete ${file.url}`)
  const tribe = wanted.tribe || 'Ithomiini'
  const rows = table.rows().filter(row => row.tribe === tribe && row.source === wanted.source)
  if (file.kind === 'occurrences') return { rows, coverage: null }
  return { rows, coverage: { region: file.id, countries: file.countries, tribe, source: wanted.source } }
}

/**
 * One entry per region in use. `pairs` are the limited records' tribes and sources; `mixed_sources` are the sources that
 * also show other tribes in full or from another region, so naming the source alone would say too much.
 * @param {{ region: string, countries: string[], tribe: string, source: string }[]} parts
 * @param {{ tribe: string, source: string }[]} shown every tribe and source on the map, limited or not
 */
export function summarizeCoverage(parts, shown = parts) {
  const regions = new Map()
  for (const { region, countries, tribe, source } of parts) {
    if (!regions.has(region)) regions.set(region, { region, countries, sources: [], pairs: [], mixed_sources: [] })
    const { sources, pairs } = regions.get(region)
    if (!sources.includes(source)) sources.push(source)
    pairs.push({ tribe, source })
  }
  for (const entry of regions.values()) {
    const limited = ({ tribe, source }) => entry.pairs.some(pair => pair.tribe === tribe && pair.source === source)
    entry.mixed_sources = entry.sources.filter(source => shown.some(part => part.source === source && !limited(part)))
  }
  return [...regions.values()]
}

const REGION_NAMES = { region_ecuador: 'Ecuador', region_tropical_andes: 'Tropical Andes' }
export const regionName = id => REGION_NAMES[id] || id
const SHORT_SOURCES = { 'GBIF (Museums & other)': 'GBIF', iNaturalist: 'iNaturalist', 'Dore et al. (2022)': 'Doré' }
const SOURCE_ORDER = Object.keys(SHORT_SOURCES)

/**
 * Which records are limited to an offline pack's region, in words; empty when every source is complete.
 * "GBIF, iNaturalist: Ecuador only (offline pack)", or with the tribes when a source is complete for the others.
 */
export const coverageText = coverage => coverage.flatMap(({ region, sources, pairs, mixed_sources: mixed }) => {
  const groups = new Map() // tribes, or '' for a source limited as a whole -> its sources
  for (const source of [...sources].sort((a, b) => SOURCE_ORDER.indexOf(a) - SOURCE_ORDER.indexOf(b))) {
    const tribes = mixed.includes(source) ? pairs.filter(pair => pair.source === source).map(pair => pair.tribe).join(' & ') : ''
    groups.set(tribes, [...(groups.get(tribes) || []), SHORT_SOURCES[source] || source])
  }
  return [...groups].map(([tribes, names]) =>
    `${tribes ? `${tribes} (${names.join(', ')})` : names.join(', ')}: ${regionName(region)} only (offline pack)`)
}).join('; ')

/** File name ending of an export limited to a region's pack, as "_ecuador_offline"; empty when every source is complete. */
export const coverageSuffix = coverage => (coverage.length
  ? `_${coverage.map(({ region }) => region.replace(/^region_/, '')).join('_')}_offline` : '')
