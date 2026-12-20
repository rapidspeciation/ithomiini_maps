// Reproducible generator for public/data/wing_split_meta.json from wing_outlines.json.
// Computes per-photo seam_x, spatial layout ('lr' | 'l' | 'r' | 'u'), l_box, and r_box
// across all segmented museum photos (handling left-shifted older trays and 2-wing left-only specimens).

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_OUTLINES_PATH = '/home/manuel/agent-work/shiny-wings-gallery/public/data/wing_outlines.json'
const DEFAULT_OUTPUT_PATH = 'public/data/wing_split_meta.json'

// Median wing-base-to-seam half-gap measured across 12,842 clean 4-wing photos is 0.015.
const SINGLE_SIDE_SEAM_OFFSET = 0.014

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function round4(value) {
  return Math.round(value * 10000) / 10000
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

function roundBox(box) {
  return box.map(round3)
}

/**
 * Parse a relative SVG wing outline path (`mX Yl dx dy ... z` in 0..1000 normalized units)
 * into a normalized `[x1, y1, x2, y2]` bounding box in `[0, 1]`.
 */
export function parseOutlinePathBox(path) {
  if (typeof path !== 'string') return null
  const matches = path.match(/-?\d+/g)
  if (!matches || matches.length < 2) return null
  let x = Number(matches[0])
  let y = Number(matches[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  let minX = x
  let maxX = x
  let minY = y
  let maxY = y
  for (let i = 2; i + 1 < matches.length; i += 2) {
    x += Number(matches[i])
    y += Number(matches[i + 1])
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const x1 = clamp(minX / 1000, 0, 1)
  const y1 = clamp(minY / 1000, 0, 1)
  const x2 = clamp(maxX / 1000, 0, 1)
  const y2 = clamp(maxY / 1000, 0, 1)
  return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null
}

function unionBoxes(boxes) {
  if (!boxes.length) return null
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const box of boxes) {
    if (box[0] < x1) x1 = box[0]
    if (box[1] < y1) y1 = box[1]
    if (box[2] > x2) x2 = box[2]
    if (box[3] > y2) y2 = box[3]
  }
  return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null
}

/**
 * Derive `{ layout, seam_x?, l_box?, r_box? }` for one wing_outlines.json photo entry.
 * Spatial placement (not anatomical 'l'/'r' chirality, which flips when a 2-wing specimen is turned over)
 * determines left vs. right tray half!
 */
export function computePhotoSplitMeta(entry) {
  const wings = Array.isArray(entry?.w) ? entry.w : []
  if (!wings.length) return { layout: 'u' }

  const parsed = []
  for (const wing of wings) {
    if (!Array.isArray(wing) || wing.length < 3) continue
    const box = parseOutlinePathBox(wing[2])
    if (!box) continue
    parsed.push({ kind: wing[0], side: wing[1], box })
  }
  if (!parsed.length) return { layout: 'u' }

  const leftAnat = parsed.filter(w => w.side === 'l').map(w => w.box)
  const rightAnat = parsed.filter(w => w.side === 'r').map(w => w.box)
  const hasUnknown = parsed.some(w => w.side !== 'l' && w.side !== 'r')

  if (leftAnat.length && rightAnat.length) {
    let leftGroup = leftAnat
    let rightGroup = rightAnat
    let leftBox = unionBoxes(leftGroup)
    let rightBox = unionBoxes(rightGroup)
    if (!leftBox || !rightBox) return { layout: 'u' }
    // Order spatially so l_box is always on the left even for upside-down trays.
    if ((leftBox[0] + leftBox[2]) / 2 > (rightBox[0] + rightBox[2]) / 2) {
      ;[leftBox, rightBox] = [rightBox, leftBox]
      ;[leftGroup, rightGroup] = [rightGroup, leftGroup]
    }
    const gap = rightBox[0] - leftBox[2]
    if (gap >= 0) {
      // If one side missed a forewing or hindwing (e.g. 3-wing segmentation), inherit the
      // full specimen's vertical span so cy and height alignment never drift vertically.
      const lh = leftBox[3] - leftBox[1]
      const rh = rightBox[3] - rightBox[1]
      const minY = Math.min(leftBox[1], rightBox[1])
      const maxY = Math.max(leftBox[3], rightBox[3])
      if (leftGroup.length < rightGroup.length && lh < rh * 0.75) {
        leftBox = [leftBox[0], minY, leftBox[2], maxY]
      } else if (rightGroup.length < leftGroup.length && rh < lh * 0.75) {
        rightBox = [rightBox[0], minY, rightBox[2], maxY]
      }
      const roundedLeft = roundBox(leftBox)
      const roundedRight = roundBox(rightBox)
      // Rounding to 3 decimals must never introduce an overlap across the seam.
      if (roundedLeft[2] > roundedRight[0]) return { layout: 'u' }
      const rawMid = (roundedLeft[2] + roundedRight[0]) / 2
      const seamX = clamp(round4(rawMid), roundedLeft[2], roundedRight[0])
      return {
        seam_x: seamX,
        layout: 'lr',
        l_box: roundedLeft,
        r_box: roundedRight,
      }
    }
    return { layout: 'u' }
  }

  if (!hasUnknown && (leftAnat.length || rightAnat.length)) {
    const u = unionBoxes(parsed.map(w => w.box))
    if (!u) return { layout: 'u' }
    const width = u[2] - u[0]

    // Close-up single-wing or spanning unsplit photos fall back to side-by-side.
    if (width >= 0.35 || (parsed.length === 1 && width > 0.28)) {
      return { layout: 'u' }
    }

    // Use anatomical wing chirality ('l' = wingtip left / base right; 'r' = base left / wingtip right)
    // so both left-facing and turned-over right-facing 2-wing photos align thorax-to-seam symmetrically!
    // Never clamp seam_x inside the wing box: keep seam >= l_box[2] (for 'l') and seam <= r_box[0] (for 'r').
    const roundedU = roundBox(u)
    if (leftAnat.length && !rightAnat.length) {
      if (roundedU[2] >= 0.99) return { layout: 'u' }
      const seamX = Math.max(roundedU[2], round4(Math.min(1, roundedU[2] + SINGLE_SIDE_SEAM_OFFSET)))
      return {
        seam_x: seamX,
        layout: 'l',
        l_box: roundedU,
      }
    }
    if (rightAnat.length && !leftAnat.length) {
      if (roundedU[0] <= 0.01) return { layout: 'u' }
      const seamX = Math.min(roundedU[0], round4(Math.max(0, roundedU[0] - SINGLE_SIDE_SEAM_OFFSET)))
      return {
        seam_x: seamX,
        layout: 'r',
        r_box: roundedU,
      }
    }
  }

  return { layout: 'u' }
}

export function buildWingSplitMeta(outlinesDoc) {
  const photos = outlinesDoc?.photos && typeof outlinesDoc.photos === 'object' ? outlinesDoc.photos : outlinesDoc
  if (!photos || typeof photos !== 'object') {
    throw new Error('Invalid wing_outlines.json structure')
  }
  const p = {}
  const counts = { lr: 0, l: 0, r: 0, u: 0 }
  for (const [key, entry] of Object.entries(photos)) {
    const meta = computePhotoSplitMeta(entry)
    p[key] = meta
    counts[meta.layout] = (counts[meta.layout] || 0) + 1
  }
  return {
    doc: {
      v: 1,
      source: outlinesDoc?.source || 'wing_outlines',
      p,
    },
    counts,
    total: Object.keys(p).length,
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const outlinesPath = resolve(process.argv[2] || process.env.WING_OUTLINES_PATH || DEFAULT_OUTLINES_PATH)
  const outputPath = resolve(process.argv[3] || DEFAULT_OUTPUT_PATH)
  const outlinesDoc = JSON.parse(readFileSync(outlinesPath, 'utf8'))
  const { doc, counts, total } = buildWingSplitMeta(outlinesDoc)
  writeFileSync(outputPath, JSON.stringify(doc))
  console.log(`Wrote ${outputPath}: ${total} photos (lr=${counts.lr}, l=${counts.l}, r=${counts.r}, u=${counts.u})`)
}
