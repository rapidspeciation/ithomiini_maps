import { isOffline, OfflineError } from '../utils/connectivity'
import { ref, shallowRef, reactive } from 'vue'
import { boxKeyFromName, decodeWireEntryToSvgTables, filterIdForKey } from '../utils/colorCalibration'

const BASE = import.meta.env?.BASE_URL ?? '/'

// Module-wide lazy color calibration registry.
// Fetches public/data/color_luts.json on demand for any calibrated specimen view,
// keeps the raw map in shallowRef (never proxied), caches decoded SVG tableValues
// in a bounded LRU Map, and mounts only ref-counted active <filter> nodes.
const MAX_TABLE_CACHE = 400

const lutMap = shallowRef(null)
const lutStatus = ref('idle') // idle | loading | ready | empty | error
const activeDefs = reactive({}) // filterId -> { id, r, g, b }
const refCounts = new Map()
const tableCache = new Map()
let colorLutsPromise = null

export function loadColorLuts() {
  if (!colorLutsPromise && isOffline()) return Promise.reject(new OfflineError('Photo detail'))
  if (!colorLutsPromise) {
    colorLutsPromise = fetch(`${BASE}data/color_luts.json`)
      .then(res => {
        if (!res.ok) {
          const error = new Error(`Failed to load color_luts.json (${res.status})`)
          error.status = res.status
          throw error
        }
        return res.json()
      })
      .then(data => Object.freeze(
        data && typeof data === 'object' && !Array.isArray(data) && data.p && typeof data.p === 'object' && !Array.isArray(data.p)
          ? data.p
          : {}
      ))
      .catch(error => {
        colorLutsPromise = null
        throw error
      })
  }
  return colorLutsPromise
}

export function ensureColorLuts(loader = loadColorLuts, { force = false } = {}) {
  if (!force && ['loading', 'ready', 'empty'].includes(lutStatus.value)) return
  lutStatus.value = 'loading'
  Promise.resolve()
    .then(() => loader())
    .then(map => {
      const normalized = map && typeof map === 'object' && !Array.isArray(map) ? map : {}
      lutMap.value = normalized
      lutStatus.value = Object.keys(normalized).length ? 'ready' : 'empty'
    })
    .catch(() => {
      lutMap.value = {}
      lutStatus.value = 'error'
    })
}

function lookupEntry(map, nameOrKey) {
  const key = boxKeyFromName(nameOrKey)
  if (!map || !key) return null
  const raw = map[key] || map[key.toUpperCase()] || map[key.toLowerCase()]
  if (!raw) return null
  return { raw, key }
}

function getTablesForEntry(entry) {
  if (tableCache.has(entry.key)) {
    const hit = tableCache.get(entry.key)
    tableCache.delete(entry.key)
    tableCache.set(entry.key, hit)
    return hit
  }
  const tables = decodeWireEntryToSvgTables(entry.raw)
  if (!tables) return null
  if (tableCache.size >= MAX_TABLE_CACHE) {
    const oldest = tableCache.keys().next().value
    if (oldest !== undefined) tableCache.delete(oldest)
  }
  tableCache.set(entry.key, tables)
  return tables
}

export function hasColorLut(nameOrKey) {
  const entry = lookupEntry(lutMap.value, nameOrKey)
  return Boolean(entry && getTablesForEntry(entry))
}

export function retainColorFilter(nameOrKey) {
  const entry = lookupEntry(lutMap.value, nameOrKey)
  if (!entry) return null
  const tables = getTablesForEntry(entry)
  if (!tables) return null
  const id = filterIdForKey(entry.key)
  const prev = refCounts.get(id) || 0
  refCounts.set(id, prev + 1)
  if (prev === 0) {
    activeDefs[id] = { id, r: tables.r, g: tables.g, b: tables.b }
  }
  return id
}

export function releaseColorFilter(id) {
  if (!id) return
  const next = (refCounts.get(id) || 0) - 1
  if (next <= 0) {
    refCounts.delete(id)
    delete activeDefs[id]
  } else {
    refCounts.set(id, next)
  }
}

export function resetColorCalibrationForTest(mockMap = null) {
  colorLutsPromise = null
  for (const key of Object.keys(activeDefs)) delete activeDefs[key]
  refCounts.clear()
  tableCache.clear()
  if (mockMap === null) {
    lutMap.value = null
    lutStatus.value = 'idle'
  } else {
    lutMap.value = mockMap
    lutStatus.value = Object.keys(mockMap).length ? 'ready' : 'empty'
  }
}

export function useColorCalibration() {
  return { lutMap, lutStatus, activeDefs, ensureColorLuts, hasColorLut, retainColorFilter, releaseColorFilter }
}
