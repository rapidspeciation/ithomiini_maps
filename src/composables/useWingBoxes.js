import { ref, shallowRef } from 'vue'
import { buildFileIdBoxIndex, resolveSpecimenWingInfo } from '../utils/wingBoxes'

const BASE = import.meta.env?.BASE_URL ?? '/'

const boxMap = shallowRef(null)
const fileIdIndex = shallowRef(null)
const boxStatus = ref('idle') // idle | loading | ready | empty | error
let boxesPromise = null

export function loadWingBoxes() {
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
  return resolveSpecimenWingInfo(specimen, boxMap.value, fileIdIndex.value)
}

export function resetWingBoxesForTest(mockMap = null) {
  boxesPromise = null
  if (mockMap === null) {
    boxMap.value = null
    fileIdIndex.value = null
    boxStatus.value = 'idle'
  } else {
    boxMap.value = mockMap
    fileIdIndex.value = buildFileIdBoxIndex(mockMap)
    boxStatus.value = Object.keys(mockMap).length ? 'ready' : 'empty'
  }
}

export function useWingBoxes() {
  return { boxMap, fileIdIndex, boxStatus, ensureWingBoxes, getSpecimenWingInfo }
}
