import { isOffline, OfflineError } from '../utils/connectivity'
import { ref, shallowRef } from 'vue'
import { buildFileIdBoxIndex, resolveSpecimenWingInfo } from '../utils/wingBoxes'

const BASE = import.meta.env?.BASE_URL ?? '/'

const boxMap = shallowRef(null)
const fileIdIndex = shallowRef(null)
const boxStatus = ref('idle') // idle | loading | ready | empty | error
let boxesPromise = null

const splitMetaMap = shallowRef(null)
const splitMetaStatus = ref('idle') // idle | loading | ready | empty | error
let splitMetaPromise = null

export function loadWingSplitMeta() {
  if (!splitMetaPromise && isOffline()) return Promise.reject(new OfflineError('Photo detail'))
  if (!splitMetaPromise) {
    splitMetaPromise = fetch(`${BASE}data/wing_split_meta.json`)
      .then(res => {
        if (!res.ok) {
          const error = new Error(`Failed to load wing_split_meta.json (${res.status})`)
          error.status = res.status
          throw error
        }
        return res.json()
      })
      .then(data => {
        const photos = data?.p && typeof data.p === 'object' && !Array.isArray(data.p)
          ? data.p
          : (data && typeof data === 'object' && !Array.isArray(data) ? data : {})
        return Object.freeze(photos)
      })
      .catch(error => {
        splitMetaPromise = null
        throw error
      })
  }
  return splitMetaPromise
}

export function ensureWingSplitMeta(loader = loadWingSplitMeta, { force = false } = {}) {
  if (!force && ['loading', 'ready', 'empty'].includes(splitMetaStatus.value)) return
  splitMetaStatus.value = 'loading'
  Promise.resolve()
    .then(() => loader())
    .then(map => {
      const normalized = map && typeof map === 'object' && !Array.isArray(map) ? map : {}
      splitMetaMap.value = normalized
      splitMetaStatus.value = Object.keys(normalized).length ? 'ready' : 'empty'
    })
    .catch(() => {
      splitMetaMap.value = {}
      splitMetaStatus.value = 'error'
    })
}

export function getWingSplitMeta(photoKey) {
  const map = splitMetaMap.value
  if (!map || !photoKey) return null
  return map[photoKey] || map[photoKey.toUpperCase()] || map[photoKey.toLowerCase()] || null
}

export function resetWingSplitMetaForTest(mockMap = null) {
  splitMetaPromise = null
  if (mockMap === null) {
    splitMetaMap.value = null
    splitMetaStatus.value = 'idle'
  } else {
    splitMetaMap.value = mockMap
    splitMetaStatus.value = Object.keys(mockMap).length ? 'ready' : 'empty'
  }
}

export function loadWingBoxes() {
  if (!boxesPromise && isOffline()) return Promise.reject(new OfflineError('Photo detail'))
  if (!boxesPromise) {
    boxesPromise = fetch(`${BASE}data/wing_boxes_app.json`)
      .then(res => {
        if (!res.ok) {
          const error = new Error(`Failed to load wing_boxes_app.json (${res.status})`)
          error.status = res.status
          throw error
        }
        return res.json()
      })
      .then(data => Object.freeze(
        data && typeof data === 'object' && !Array.isArray(data) ? data : {}
      ))
      .catch(error => {
        boxesPromise = null
        throw error
      })
  }
  return boxesPromise
}

export function ensureWingBoxes(loader = loadWingBoxes, { force = false } = {}) {
  if (!force && ['loading', 'ready', 'empty'].includes(boxStatus.value)) return
  boxStatus.value = 'loading'
  Promise.resolve()
    .then(() => loader())
    .then(map => {
      const normalized = map && typeof map === 'object' && !Array.isArray(map) ? map : {}
      boxMap.value = normalized
      fileIdIndex.value = buildFileIdBoxIndex(normalized)
      boxStatus.value = Object.keys(normalized).length ? 'ready' : 'empty'
    })
    .catch(() => {
      boxMap.value = {}
      fileIdIndex.value = new Map()
      boxStatus.value = 'error'
    })
}

export function getSpecimenWingInfo(specimen) {
  const resolved = resolveSpecimenWingInfo(specimen, boxMap.value, fileIdIndex.value)
  if (!resolved.splitMeta && resolved.photoKey) {
    const meta = getWingSplitMeta(resolved.photoKey)
    if (meta) return { ...resolved, splitMeta: meta }
  }
  return resolved
}

export function resetWingBoxesForTest(mockMap = null) {
  boxesPromise = null
  if (mockMap === null) {
    boxMap.value = null
    fileIdIndex.value = null
    boxStatus.value = 'idle'
    resetWingSplitMetaForTest(null)
  } else {
    boxMap.value = mockMap
    fileIdIndex.value = buildFileIdBoxIndex(mockMap)
    boxStatus.value = Object.keys(mockMap).length ? 'ready' : 'empty'
    resetWingSplitMetaForTest({})
  }
}

export function useWingBoxes() {
  return {
    boxMap,
    fileIdIndex,
    boxStatus,
    splitMetaMap,
    splitMetaStatus,
    ensureWingBoxes,
    ensureWingSplitMeta,
    getSpecimenWingInfo,
    getWingSplitMeta,
  }
}
