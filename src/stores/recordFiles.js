import { decodeWbinPayload } from '../utils/wbinClient'

/** Compact record files are `.wbin.gz`; anything else is a plain JSON array of records. */
export const isCompactPath = path => /\.wbin(\.gz)?$/.test(path || '')

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false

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

  const request = (path, signal) => {
    const url = `${import.meta.env.BASE_URL}data/${path}`
    return signal ? fetch(url, { signal }) : fetch(url)
  }

  /**
   * The records of one file: `{ path, source }`, plus `id` and `tribe` for a chunk and `count` when it is known.
   * @returns {Promise<object[]>} WbinRows from a compact file, plain objects from JSON
   */
  return async function readRecords(wanted, signal) {
    let { path, count } = wanted
    let response = await request(path, signal)
    if (response.status === 404 && isCompactPath(path) && !isOffline()) {
      let next = currentFile(refreshed, wanted)
      if (!next || next.path === path) next = currentFile(await refreshManifest(), wanted)
      if (next && next.path !== path) {
        ({ path, count } = next)
        response = await request(path, signal)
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
  const response = await fetch(`${import.meta.env.BASE_URL}${file.url}`, { signal })
  if (!response.ok) throw new Error(`${file.url} returned ${response.status}`)
  const table = await decodeWbinPayload(await response.arrayBuffer())
  if (table.rowCount !== file.record_count) throw new Error(`Incomplete ${file.url}`)
  const tribe = wanted.tribe || 'Ithomiini'
  const rows = table.rows().filter(row => row.tribe === tribe && row.source === wanted.source)
  if (file.kind === 'occurrences') return { rows, coverage: null }
  return { rows, coverage: { region: file.id, countries: file.countries, tribe, source: wanted.source } }
}

/** One entry per region in use: `{ region, countries, sources }`. */
export function summarizeCoverage(parts) {
  const regions = new Map()
  for (const { region, countries, source } of parts) {
    if (!regions.has(region)) regions.set(region, { region, countries, sources: [] })
    const { sources } = regions.get(region)
    if (!sources.includes(source)) sources.push(source)
  }
  return [...regions.values()]
}
