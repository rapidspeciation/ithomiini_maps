// Pure geometry, seam fallback, and 2-wing mirroring math for the Dorsal + Ventral split-composite view.

import { MAX_AUTO_WING_SCALE, unionBox } from './wingBoxes'

export const DEFAULT_SEAM_X = 0.486
export const HEIGHT_SCALE_MIN = 0.85
export const HEIGHT_SCALE_MAX = 1.18
export const MIN_HALF_SPAN = 0.05
export const VALID_LAYOUTS = Object.freeze(['lr', 'l', 'r', 'u'])

const VALID_LAYOUT_SET = new Set(VALID_LAYOUTS)

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function isFiniteInUnit(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1
}

export function normalizeBox(raw) {
  if (!raw) return null
  if (Array.isArray(raw) && raw.length === 4) {
    const [x1, y1, x2, y2] = raw
    if (raw.every(isFiniteInUnit) && x1 < x2 && y1 < y2) {
      return { x1, y1, x2, y2 }
    }
    return null
  }
  if (typeof raw === 'object') {
    const { x1, y1, x2, y2 } = raw
    if ([x1, y1, x2, y2].every(isFiniteInUnit) && x1 < x2 && y1 < y2) {
      return { x1, y1, x2, y2 }
    }
  }
  return null
}

/**
 * Fast 1D luminance-gradient scan on a 160x120 offscreen canvas to locate the white->black
 * vertical tray seam when explicit split metadata is unavailable.
 * Returns normalized seam_x in [0.30, 0.62], or null if canvas access is tainted or no clear edge exists.
 */
export function detectSeamFromImage(img) {
  if (!img || typeof document === 'undefined') return null
  const nw = img.naturalWidth || 0
  const nh = img.naturalHeight || 0
  if (nw <= 0 || nh <= 0) return null

  const w = 160
  const h = 120
  try {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, w, h)
    const { data } = ctx.getImageData(0, 0, w, h)
    const yStart = Math.floor(h * 0.2)
    const yEnd = Math.ceil(h * 0.8)
    const rows = Math.max(1, yEnd - yStart)
    const colLum = new Float32Array(w)

    for (let x = 0; x < w; x++) {
      let sum = 0
      for (let y = yStart; y < yEnd; y++) {
        const idx = (y * w + x) * 4
        sum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]
      }
      colLum[x] = sum / rows
    }

    const xMin = Math.max(4, Math.floor(w * 0.30))
    const xMax = Math.min(w - 5, Math.ceil(w * 0.62))
    let bestDrop = 0
    let bestX = -1
    for (let x = xMin; x <= xMax; x++) {
      const leftMean = (colLum[x - 4] + colLum[x - 3] + colLum[x - 2] + colLum[x - 1]) / 4
      const rightMean = (colLum[x + 1] + colLum[x + 2] + colLum[x + 3] + colLum[x + 4]) / 4
      const drop = leftMean - rightMean
      if (drop > bestDrop) {
        bestDrop = drop
        bestX = x
      }
    }
    if (bestX < 0 || bestDrop < 45) return null
    return clamp(bestX / w, 0.30, 0.62)
  } catch {
    return null
  }
}

function extractExplicitMeta(splitMeta, boxes) {
  if (splitMeta && typeof splitMeta === 'object' && VALID_LAYOUT_SET.has(splitMeta.layout)) {
    return splitMeta
  }
  if (Array.isArray(boxes)) {
    for (const row of boxes) {
      if (row && typeof row === 'object' && VALID_LAYOUT_SET.has(row.layout)) {
        return row
      }
    }
  }
  return null
}

/**
 * Resolve normalized split metadata `{ layout, seam_x, l_box, r_box, explicit }` for one photo side.
 * Priority:
 * 1. Explicit metadata from wing_split_meta.json or enriched wing_boxes_app.json row.
 * 2. Client-side fallback from union wing box + optional offscreen luminance seam scan.
 * 3. Default museum-tray seam fallback (`seam_x = 0.486`, no boxes -> full-tray composite).
 */
export function resolveSideSplitMeta({ boxes = [], splitMeta = null, image = null } = {}) {
  const explicit = extractExplicitMeta(splitMeta, boxes)
  const u = unionBox(boxes, { padding: 0, aspect: null })

  if (explicit) {
    const layout = explicit.layout
    if (layout === 'u') {
      return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: true }
    }
    const lBox = normalizeBox(explicit.l_box)
    const rBox = normalizeBox(explicit.r_box)
    const validSeam = Number.isFinite(explicit.seam_x) && explicit.seam_x >= 0 && explicit.seam_x <= 1
      ? explicit.seam_x
      : null

    if (layout === 'lr') {
      if (lBox && rBox && lBox.x2 > rBox.x1) {
        return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: true }
      }
      let seam = null
      if (validSeam !== null && (!lBox || validSeam >= lBox.x2) && (!rBox || validSeam <= rBox.x1)) {
        seam = validSeam
      } else if (lBox && rBox) {
        seam = (lBox.x2 + rBox.x1) / 2
      } else if (validSeam !== null) {
        seam = validSeam
      } else if (lBox) {
        seam = Math.min(1, lBox.x2 + 0.014)
      } else if (rBox) {
        seam = Math.max(0, rBox.x1 - 0.014)
      } else {
        seam = u ? (u.x1 + u.x2) / 2 : DEFAULT_SEAM_X
      }
      if ((lBox && seam < lBox.x2) || (rBox && seam > rBox.x1)) {
        return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: true }
      }
      return {
        layout: 'lr',
        seam_x: seam,
        l_box: lBox || (u && u.x1 < seam ? { x1: u.x1, y1: u.y1, x2: Math.min(u.x2, seam), y2: u.y2 } : null),
        r_box: rBox || (u && u.x2 > seam ? { x1: Math.max(u.x1, seam), y1: u.y1, x2: u.x2, y2: u.y2 } : null),
        explicit: true,
      }
    }

    if (layout === 'l') {
      const box = lBox || u
      let seam = null
      if (box) {
        if (validSeam !== null && validSeam >= box.x2) seam = validSeam
        else seam = Math.min(1, box.x2 + 0.014)
        if (seam < box.x2) {
          return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: true }
        }
      } else {
        seam = validSeam ?? DEFAULT_SEAM_X
      }
      return { layout: 'l', seam_x: seam, l_box: box, r_box: null, explicit: true }
    }

    if (layout === 'r') {
      const box = rBox || u
      let seam = null
      if (box) {
        if (validSeam !== null && validSeam <= box.x1) seam = validSeam
        else seam = Math.max(0, box.x1 - 0.014)
        if (seam > box.x1) {
          return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: true }
        }
      } else {
        seam = validSeam ?? DEFAULT_SEAM_X
      }
      return { layout: 'r', seam_x: seam, l_box: null, r_box: box, explicit: true }
    }
  }

  // Client-side fallback when explicit split metadata is absent (not eligible for strict split mode).
  const detectedSeam = detectSeamFromImage(image)

  if (u) {
    const w = u.x2 - u.x1
    if (u.x2 <= 0.51 && w < 0.22) {
      const fallbackSeam = Math.min(1, u.x2 + 0.014)
      const seam = detectedSeam && detectedSeam >= u.x2 ? detectedSeam : fallbackSeam
      return { layout: 'l', seam_x: seam, l_box: u, r_box: null, explicit: false }
    }
    if (u.x1 >= 0.49 && w < 0.22) {
      const fallbackSeam = Math.max(0, u.x1 - 0.014)
      const seam = detectedSeam && detectedSeam <= u.x1 ? detectedSeam : fallbackSeam
      return { layout: 'r', seam_x: seam, l_box: null, r_box: u, explicit: false }
    }
    if (w >= 0.22) {
      const seam = detectedSeam && detectedSeam > u.x1 + 0.04 && detectedSeam < u.x2 - 0.04
        ? detectedSeam
        : (u.x1 + u.x2) / 2
      return {
        layout: 'lr',
        seam_x: seam,
        l_box: { x1: u.x1, y1: u.y1, x2: Math.max(u.x1 + 0.02, seam - 0.01), y2: u.y2 },
        r_box: { x1: Math.min(u.x2 - 0.02, seam + 0.01), y1: u.y1, x2: u.x2, y2: u.y2 },
        explicit: false,
      }
    }
    return { layout: 'u', seam_x: null, l_box: null, r_box: null, explicit: false }
  }

  return {
    layout: 'u',
    seam_x: null,
    l_box: null,
    r_box: null,
    explicit: false,
  }
}

function isDriveInfo(info) {
  if (!info) return false
  if (info.fileId) return true
  if (typeof info.imageUrl === 'string' && /drive\.google\.com|googleusercontent\.com/.test(info.imageUrl)) return true
  return false
}

/**
 * Decide whether a Dorsal + Ventral pair is eligible for the split-composite stage.
 * Strict contract shared across PointPopup, ImageGallery, and GalleryPhotoLightbox:
 * requires Drive museum photos + explicit non-'u' split metadata on BOTH sides (never guesses
 * from union boxes or accepts non-Drive field photos). When `splitMetaStatus` is supplied, also
 * requires metadata load completion unless both rows carry inline explicit box metadata.
 */
export function canUseSplitComposite(
  dorsalMeta,
  ventralMeta,
  { hasDriveFileD = true, hasDriveFileV = true, splitMetaStatus = 'ready', hasInlineMeta = false } = {}
) {
  if (!hasDriveFileD || !hasDriveFileV) return false
  const bothExplicitValid = Boolean(
    dorsalMeta?.explicit && dorsalMeta.layout && dorsalMeta.layout !== 'u' &&
    ventralMeta?.explicit && ventralMeta.layout && ventralMeta.layout !== 'u'
  )
  if (!bothExplicitValid) return false
  if (splitMetaStatus && splitMetaStatus !== 'ready' && !hasInlineMeta) return false
  return true
}

/** Shared eligibility + mirroring summary for a Dorsal/Ventral pair across all viewers. */
export function evaluatePairSplitEligibility({ dorsalInfo = null, ventralInfo = null, splitMetaStatus = 'ready' } = {}) {
  const dorsalMeta = resolveSideSplitMeta({
    boxes: dorsalInfo?.boxes || [],
    splitMeta: dorsalInfo?.splitMeta || null,
  })
  const ventralMeta = resolveSideSplitMeta({
    boxes: ventralInfo?.boxes || [],
    splitMeta: ventralInfo?.splitMeta || null,
  })
  const hasInlineMeta = Boolean(
    dorsalInfo?.boxes?.some(row => row && VALID_LAYOUT_SET.has(row.layout)) &&
    ventralInfo?.boxes?.some(row => row && VALID_LAYOUT_SET.has(row.layout))
  )
  const hasDriveFileD = isDriveInfo(dorsalInfo)
  const hasDriveFileV = isDriveInfo(ventralInfo)
  const eligible = canUseSplitComposite(dorsalMeta, ventralMeta, {
    hasDriveFileD,
    hasDriveFileV,
    splitMetaStatus,
    hasInlineMeta,
  })
  const requiresMirror = Boolean(dorsalMeta.layout === 'r' || ventralMeta.layout === 'l')
  return { eligible, requiresMirror, dorsalMeta, ventralMeta }
}

/** True when rendering this pair in split-composite mode mirrors either photo horizontally. */
export function pairRequiresMirror(dorsalMeta, ventralMeta) {
  return Boolean(dorsalMeta?.layout === 'r' || ventralMeta?.layout === 'l')
}

function resolveHalfConfig(meta, targetHalf) {
  const layout = VALID_LAYOUT_SET.has(meta?.layout) ? meta.layout : 'lr'
  const seamX = Number.isFinite(meta?.seam_x) ? clamp(meta.seam_x, 0, 1) : DEFAULT_SEAM_X
  const lBox = normalizeBox(meta?.l_box)
  const rBox = normalizeBox(meta?.r_box)

  if (targetHalf === 'left') {
    const mirror = layout === 'r'
    const box = mirror ? (rBox || lBox) : (lBox || rBox)
    const span = box
      ? Math.max(MIN_HALF_SPAN, mirror ? (box.x2 - seamX) : (seamX - box.x1))
      : null
    const traySpan = Math.max(0.05, mirror ? (1 - seamX) : seamX)
    return { layout, seamX, mirror, box, span, traySpan }
  }

  // Right half (Ventral): mirror when wings only sit on the left white half (layout === 'l')
  const mirror = layout === 'l'
  const box = mirror ? (lBox || rBox) : (rBox || lBox)
  const span = box
    ? Math.max(MIN_HALF_SPAN, mirror ? (seamX - box.x1) : (box.x2 - seamX))
    : null
  const traySpan = Math.max(0.05, mirror ? seamX : (1 - seamX))
  return { layout, seamX, mirror, box, span, traySpan }
}

function buildHalfTransform(width, height, tx, ty, mirror) {
  const rWidth = Math.round(width * 100) / 100
  const rHeight = Math.round(height * 100) / 100
  const rTx = Math.round(tx * 100) / 100
  const rTy = Math.round(ty * 100) / 100
  const transform = mirror
    ? `translate(${rTx}px, ${rTy}px) scaleX(-1)`
    : `translate(${rTx}px, ${rTy}px)`
  return {
    width: rWidth,
    height: rHeight,
    tx: rTx,
    ty: rTy,
    mirror,
    style: {
      width: `${rWidth}px`,
      height: `${rHeight}px`,
      transform,
    },
  }
}

/**
 * Compute exact pixel geometry and CSS transforms for the left (Dorsal) and right (Ventral) halves
 * of a seamless vertical split-composite stage.
 *
 * Guarantees:
 * - Left seam (`seamX_D`) sits strictly at `x = HW` (right edge of left half).
 * - Right seam (`seamX_V`) sits strictly at `x = 0` (left edge of right half).
 * - When `zoomWings` is true and boxes are present, vertical wing centers align (`cy_D === cy_V === CH / 2`)
 *   and vertical wing spans match within `[0.85, 1.18]`.
 * - 2-wing left-only ventral photos (`layout === 'l'`) are horizontally mirrored (`scaleX(-1)`) around `seamX_V`
 *   so ventral wings extend outward to the right with bilateral butterfly symmetry.
 */
export function computeSplitCompositeLayout({
  containerWidth,
  containerHeight,
  dorsal = {},
  ventral = {},
  zoomWings = true,
  fitX = 0.90,
  fitY = 0.88,
  maxScale = MAX_AUTO_WING_SCALE,
} = {}) {
  if (!Number.isFinite(containerWidth) || !Number.isFinite(containerHeight) || containerWidth <= 0 || containerHeight <= 0) {
    return null
  }

  const hw = containerWidth / 2
  const ch = containerHeight

  const wnD = dorsal.naturalWidth > 0 ? dorsal.naturalWidth : (ventral.naturalWidth > 0 ? ventral.naturalWidth : 0)
  const hnD = dorsal.naturalHeight > 0 ? dorsal.naturalHeight : (ventral.naturalHeight > 0 ? ventral.naturalHeight : 0)
  const wnV = ventral.naturalWidth > 0 ? ventral.naturalWidth : wnD
  const hnV = ventral.naturalHeight > 0 ? ventral.naturalHeight : hnD
  if (wnD <= 0 || hnD <= 0 || wnV <= 0 || hnV <= 0) return null

  const aspectD = hnD / wnD
  const aspectV = hnV / wnV

  const leftCfg = resolveHalfConfig(dorsal.meta, 'left')
  const rightCfg = resolveHalfConfig(ventral.meta, 'right')

  const maxTraySpan = Math.max(leftCfg.traySpan, rightCfg.traySpan)
  const fullScaleP = Math.min(hw / maxTraySpan, ch / aspectD, ch / aspectV)
  if (!Number.isFinite(fullScaleP) || fullScaleP <= 0) return null

  const hasBothBoxes = Boolean(leftCfg.box && rightCfg.box)
  const hasAnyBox = Boolean(leftCfg.box || rightCfg.box)

  if (!zoomWings || !hasAnyBox) {
    // Never mirror full-tray photos (handwritten tray labels would reverse).
    const unmirroredTraySpan = Math.max(Math.max(0.05, leftCfg.seamX), Math.max(0.05, 1 - rightCfg.seamX))
    const trayScaleP = Math.min(hw / unmirroredTraySpan, ch / aspectD, ch / aspectV)
    const wD = trayScaleP
    const hD = wD * aspectD
    const wV = trayScaleP
    const hV = wV * aspectV

    const txD = hw - leftCfg.seamX * wD
    const tyD = ch / 2 - 0.5 * hD
    const txV = -rightCfg.seamX * wV
    const tyV = ch / 2 - 0.5 * hV

    return {
      left: { ...buildHalfTransform(wD, hD, txD, tyD, false), seamX: leftCfg.seamX, box: leftCfg.box },
      right: { ...buildHalfTransform(wV, hV, txV, tyV, false), seamX: rightCfg.seamX, box: rightCfg.box },
      scale: wD,
      heightScaleRatio: 1,
      zoomed: false,
    }
  }

  // Use available box on one side as geometry proxy if the partner lacks a box.
  const bD = leftCfg.box
  const bV = rightCfg.box
  const bhD = bD ? Math.max(MIN_HALF_SPAN, bD.y2 - bD.y1) : Math.max(MIN_HALF_SPAN, bV.y2 - bV.y1)
  const bhV = bV ? Math.max(MIN_HALF_SPAN, bV.y2 - bV.y1) : bhD
  const bhDPhys = bhD * aspectD
  const bhVPhys = bhV * aspectV

  const rawRatio = hasBothBoxes ? (bhDPhys / bhVPhys) : 1
  const heightScaleRatio = clamp(rawRatio, HEIGHT_SCALE_MIN, HEIGHT_SCALE_MAX)

  const spanD = leftCfg.span ?? rightCfg.span
  const spanV = rightCfg.span ?? leftCfg.span
  const halfSpan = Math.max(spanD, spanV * heightScaleRatio)

  const pBySpan = (hw * fitX) / halfSpan
  const pByHeightD = (ch * fitY) / bhDPhys
  const pByHeightV = (ch * fitY) / (bhVPhys * heightScaleRatio)

  const capScale = Number.isFinite(maxScale) && maxScale > 1
    ? Math.min(maxScale, MAX_AUTO_WING_SCALE)
    : MAX_AUTO_WING_SCALE
  const pCap = fullScaleP * capScale

  const P = Math.min(pBySpan, pByHeightD, pByHeightV, pCap)
  if (!Number.isFinite(P) || P <= 0) return null

  const wD = P
  const hD = wD * aspectD
  const wV = P * heightScaleRatio
  const hV = wV * aspectV

  const cyD = bD ? (bD.y1 + bD.y2) / 2 : 0.5
  const cyV = bV ? (bV.y1 + bV.y2) / 2 : cyD

  const txD = leftCfg.mirror ? hw + leftCfg.seamX * wD : hw - leftCfg.seamX * wD
  const tyD = ch / 2 - cyD * hD
  const txV = rightCfg.mirror ? rightCfg.seamX * wV : -rightCfg.seamX * wV
  const tyV = ch / 2 - cyV * hV

  return {
    left: { ...buildHalfTransform(wD, hD, txD, tyD, leftCfg.mirror), seamX: leftCfg.seamX, box: bD },
    right: { ...buildHalfTransform(wV, hV, txV, tyV, rightCfg.mirror), seamX: rightCfg.seamX, box: bV },
    scale: P,
    heightScaleRatio,
    zoomed: true,
  }
}
