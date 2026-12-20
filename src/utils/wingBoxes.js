// Pure wing bounding-box geometry and Drive-file-ID matching helpers for Wings Atlas Gallery.

import { extractGoogleDriveFileId } from './imageProxy'
import { boxKeyFromName } from './colorCalibration'

// Reject low-confidence wing detections so weak guesses fall back cleanly to 100% full view.
export const MIN_WING_BOX_CONF = 0.5
// Cap automatic wing-crop scale so tiny specimens do not upscale into blurry pixels.
export const MAX_AUTO_WING_SCALE = 3.5

function validBoxGeometry(row) {
  const box = row?.box
  return Array.isArray(box) && box.length === 4 && box.every(value => Number.isFinite(value))
    && box[0] >= 0 && box[1] >= 0 && box[2] <= 1 && box[3] <= 1 && box[0] < box[2] && box[1] < box[3]
}

function validBox(row) {
  if (!validBoxGeometry(row)) return false
  if (row.conf !== undefined && row.conf !== null && Number.isFinite(row.conf) && row.conf < MIN_WING_BOX_CONF) {
    return false
  }
  return true
}

function clamp(value) {
  return Math.min(1, Math.max(0, value))
}

export function unionBox(boxes, { padding = 0.02, aspect = null, clampToImage = true } = {}) {
  const valid = (Array.isArray(boxes) ? boxes : []).filter(validBox)
  if (!valid.length) return null
  let x1 = Math.min(...valid.map(row => row.box[0]))
  let y1 = Math.min(...valid.map(row => row.box[1]))
  let x2 = Math.max(...valid.map(row => row.box[2]))
  let y2 = Math.max(...valid.map(row => row.box[3]))
  const pad = Number.isFinite(padding) ? Math.max(0, padding) : 0
  const dx = (x2 - x1) * pad
  const dy = (y2 - y1) * pad
  x1 -= dx; x2 += dx; y1 -= dy; y2 += dy

  const targetAspect = aspect === null ? null : Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  const width = x2 - x1
  const height = y2 - y1
  if (targetAspect !== null) {
    if (width / height < targetAspect) {
      const target = height * targetAspect
      x1 -= (target - width) / 2; x2 += (target - width) / 2
    } else if (height / width < 1 / targetAspect) {
      const target = width / targetAspect
      y1 -= (target - height) / 2; y2 += (target - height) / 2
    }
  }
  if (clampToImage) {
    x1 = clamp(x1); y1 = clamp(y1); x2 = clamp(x2); y2 = clamp(y2)
  }
  return x2 > x1 && y2 > y1 ? { x1, y1, x2, y2 } : null
}

function extractRowSplitMeta(rows) {
  if (!Array.isArray(rows)) return null
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    if (row.layout !== undefined || row.seam_x !== undefined || row.l_box !== undefined || row.r_box !== undefined) {
      const meta = {}
      if (row.layout !== undefined) meta.layout = row.layout
      if (row.seam_x !== undefined) meta.seam_x = row.seam_x
      if (row.l_box !== undefined) meta.l_box = row.l_box
      if (row.r_box !== undefined) meta.r_box = row.r_box
      return meta
    }
  }
  return null
}

/**
 * Build a Map<driveFileId, { photoKey, boxes, splitMeta }> index from wing_boxes_app.json.
 * Exact Drive file ID matching resolves dorsal vs. ventral photos cleanly (99.8% of Sanger records).
 * Low-confidence boxes are filtered out of `boxes` while preserving `photoKey` so ColorChecker
 * calibration can still identify the exact dorsal/ventral photo.
 */
export function buildFileIdBoxIndex(boxMap) {
  const index = new Map()
  if (!boxMap || typeof boxMap !== 'object') return index
  for (const [key, rows] of Object.entries(boxMap)) {
    if (!Array.isArray(rows) || !rows.length) continue
    const usable = rows.filter(validBox)
    const splitMeta = extractRowSplitMeta(rows)
    for (const row of rows) {
      if (row?.file && !index.has(row.file)) {
        index.set(row.file, { photoKey: key, boxes: usable, ...(splitMeta ? { splitMeta } : {}) })
      }
    }
  }
  return index
}

function sameFile(entry, fileId) {
  return !fileId || !entry?.file || entry.file === fileId
}

function lookupKey(data, key) {
  if (!data || !key) return undefined
  return data[key] || data[key.toUpperCase()] || data[key.toLowerCase()]
}

/**
 * Resolve `{ photoKey, boxes }` for a Wings Atlas specimen record.
 * - Non-Drive photos (iNaturalist, GBIF, host plants) gracefully return `{ photoKey: null, boxes: [] }`.
 * - Sanger/Drive photos match by exact Drive file ID first, then explicit photo filename, then
 *   CAM_ID + 'd' or 'v' fallback (only when the box entry is not locked to a different Drive file).
 */
export function resolveSpecimenWingInfo(specimen, boxMap, fileIdIndex = null) {
  if (!specimen?.image_url || !boxMap) return { photoKey: null, boxes: [] }

  const fileId = extractGoogleDriveFileId(specimen.image_url)
  if (!fileId) return { photoKey: null, boxes: [] }

  if (fileIdIndex && fileIdIndex.has(fileId)) {
    return { ...fileIdIndex.get(fileId), fileId }
  }

  const explicitName = specimen.photo_name || specimen.Name
  if (explicitName) {
    const key = boxKeyFromName(explicitName)
    const rows = lookupKey(boxMap, key)
    if (Array.isArray(rows) && rows.length && rows.every(row => sameFile(row, fileId))) {
      const splitMeta = extractRowSplitMeta(rows)
      return { photoKey: key, fileId, boxes: rows.filter(validBox), ...(splitMeta ? { splitMeta } : {}) }
    }
  }

  const rawId = String(specimen.id || '').trim()
  if (/^(CAM\d{5,7}|M\d{4,5})$/i.test(rawId)) {
    for (const suffix of ['d', 'v']) {
      const candidateKey = `${rawId.toUpperCase()}${suffix}`
      const rows = lookupKey(boxMap, candidateKey)
      if (Array.isArray(rows) && rows.length && rows.every(row => sameFile(row, fileId))) {
        const splitMeta = extractRowSplitMeta(rows)
        return { photoKey: candidateKey, fileId, boxes: rows.filter(validBox), ...(splitMeta ? { splitMeta } : {}) }
      }
    }
  }

  return { photoKey: null, boxes: [] }
}

/**
 * Compute Panzoom `{ scale, x, y }` to center and frame detected wing boxes inside the
 * gallery viewer container (Panzoom applies `scale(scale) translate(x, y)` around 50% 50%).
 * Caps extreme automatic upscaling so small specimens remain sharp while normal wings fill the stage.
 * Returns null if no valid wing box exists or if framing would not enlarge the wings.
 */
export function computeWingFrameTransform({
  boxes,
  imgWidth,
  imgHeight,
  naturalWidth = 0,
  containerWidth,
  containerHeight,
  maxScale = MAX_AUTO_WING_SCALE,
  fit = 0.88,
  minGain = 1.05,
} = {}) {
  if (!imgWidth || !imgHeight || imgWidth <= 0 || imgHeight <= 0) return null
  const u = unionBox(boxes, { padding: 0, aspect: null })
  if (!u) return null

  const cw = containerWidth && containerWidth > 0 ? containerWidth : imgWidth
  const ch = containerHeight && containerHeight > 0 ? containerHeight : imgHeight

  const bw = Math.max(1, (u.x2 - u.x1) * imgWidth)
  const bh = Math.max(1, (u.y2 - u.y1) * imgHeight)
  const rawScale = Math.min((cw * fit) / bw, (ch * fit) / bh)
  if (!Number.isFinite(rawScale) || rawScale < minGain) return null

  const hardCap = Number.isFinite(maxScale) && maxScale > 1 ? Math.min(maxScale, MAX_AUTO_WING_SCALE) : MAX_AUTO_WING_SCALE
  const pixelCap = naturalWidth > 0 && imgWidth > 0
    ? Math.max(2.4, (naturalWidth / imgWidth) * 1.2)
    : hardCap
  const effectiveMax = Math.min(hardCap, pixelCap)

  const scale = Math.min(effectiveMax, Math.max(1, rawScale))
  if (scale < minGain) return null

  const cx = (u.x1 + u.x2) / 2
  const cy = (u.y1 + u.y2) / 2

  return {
    scale,
    x: imgWidth * (0.5 - cx),
    y: imgHeight * (0.5 - cy),
    box: u,
  }
}
