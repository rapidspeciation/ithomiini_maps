// Client-side X-Rite ColorChecker 6-step neutral ramp decoder & monotone sRGB LUT builder.
// Expands 18-byte `patch6x3_u8_b64` wire entries into exact 256-node SVG
// `<feComponentTransfer type="table">` transfer tables in IEC 61966-2-1 sRGB space.

// Canonical CIE Y -> IEC 61966-2-1 sRGB targets for Munsell N9.5, N8, N6.5, N5, N3.5, N2.
export const CC_REF_SRGB_DESC = Object.freeze([0.954109, 0.792914, 0.636818, 0.483051, 0.333404, 0.192746])
export const CC_REF_SRGB_ASC = Object.freeze(CC_REF_SRGB_DESC.slice().reverse())

export const FLAG_CLIPPED_252 = 1
export const FLAG_TOP_CROPPED = 2
export const FLAG_TOP_PATCH_OOB = 4

export function filterIdForKey(key) {
  return `atlas-cc-${String(key || '').replace(/[^A-Za-z0-9-]/gu, c => `_${c.codePointAt(0).toString(16)}_`)}`
}

export function boxKeyFromName(name) {
  if (!name || typeof name !== 'string') return null
  const dot = name.lastIndexOf('.')
  const stem = dot === -1 ? name : name.slice(0, dot)
  return stem.replace(/\s+\((\d+)\)$/, '_$1')
}

function decodeBase6418(b64) {
  if (typeof b64 !== 'string' || !b64.trim()) return null
  try {
    const bin = atob(b64)
    if (bin.length !== 18) return null
    const bytes = new Uint8Array(18)
    for (let i = 0; i < 18; i++) bytes[i] = bin.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

export function parseWireEntry(raw) {
  if (!raw) return null
  if (typeof raw === 'string') return { p: raw, flags: 0 }
  if (Array.isArray(raw) && typeof raw[0] === 'string') {
    return { p: raw[0], flags: Number.isFinite(raw[1]) ? (raw[1] | 0) : 0 }
  }
  return null
}

// Fritsch-Carlson monotone piecewise cubic Hermite (PCHIP) knot slopes.
function pchipSlopes(xs, ys) {
  const n = xs.length
  const h = new Array(n - 1)
  const d = new Array(n - 1)
  for (let i = 0; i < n - 1; i++) {
    h[i] = xs[i + 1] - xs[i]
    d[i] = (ys[i + 1] - ys[i]) / Math.max(1e-9, h[i])
  }
  const m = new Array(n).fill(0)
  if (n === 2) {
    m[0] = d[0]
    m[1] = d[0]
    return m
  }
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] > 0) {
      const w1 = 2 * h[i] + h[i - 1]
      const w2 = h[i] + 2 * h[i - 1]
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    }
  }
  let m0 = ((2 * h[0] + h[1]) * d[0] - h[0] * d[1]) / (h[0] + h[1])
  if (m0 * d[0] <= 0) m0 = 0
  else if (d[0] * d[1] <= 0 && Math.abs(m0) > Math.abs(3 * d[0])) m0 = 3 * d[0]
  m[0] = m0

  let mn = ((2 * h[n - 2] + h[n - 3]) * d[n - 2] - h[n - 2] * d[n - 3]) / (h[n - 2] + h[n - 3])
  if (mn * d[n - 2] <= 0) mn = 0
  else if (d[n - 2] * d[n - 3] <= 0 && Math.abs(mn) > Math.abs(3 * d[n - 2])) mn = 3 * d[n - 2]
  m[n - 1] = mn
  return m
}

function evalHermite(x, x0, y0, x1, y1, m0, m1) {
  const dx = Math.max(1e-9, x1 - x0)
  const t = Math.min(1, Math.max(0, (x - x0) / dx))
  const t2 = t * t
  const t3 = t2 * t
  return (2 * t3 - 3 * t2 + 1) * y0
    + (t3 - 2 * t2 + t) * dx * m0
    + (-2 * t3 + 3 * t2) * y1
    + (t3 - t2) * dx * m1
}

export function buildChannelLut256(measDescU8, { topPatchOob = false, yTopOverride = null } = {}) {
  const lut = new Float64Array(256)
  if (!Array.isArray(measDescU8) || measDescU8.length !== 6) {
    for (let i = 0; i < 256; i++) lut[i] = i / 255
    return { lut, droppedTop: false, yTop: 1.0, degenerate: true }
  }

  const xsAll = measDescU8.slice().reverse().map(v => Math.min(1, Math.max(0, Number(v) / 255)))
  const ysAll = CC_REF_SRGB_ASC.slice()
  const keep = [true, true, true, true, true, true]
  let droppedTop = false

  if (topPatchOob) {
    keep[5] = false
    droppedTop = true
  }
  for (const idx of [5, 4]) {
    if (xsAll[idx] >= 252 / 255) {
      keep[idx] = false
      droppedTop = true
    }
  }

  const cleanX = []
  const cleanY = []
  for (let i = 0; i < 6; i++) {
    if (!keep[i]) continue
    const xk = xsAll[i]
    const yk = ysAll[i]
    if (!cleanX.length || xk > cleanX[cleanX.length - 1] + 0.006) {
      cleanX.push(xk)
      cleanY.push(yk)
    } else if (cleanX.length === 1 && xk < 0.15) {
      cleanX[0] = xk
      cleanY[0] = yk
    }
  }

  if (cleanX.length < 3) {
    for (let i = 0; i < 256; i++) lut[i] = i / 255
    return { lut, droppedTop, yTop: 1.0, degenerate: true }
  }

  // Gentle black-floor toe protection for crushed < 9/255 shadows
  if (cleanX[0] < 9 / 255) {
    cleanY[0] = Math.min(cleanY[0], 3.5 * Math.max(cleanX[0], 1 / 255) + 0.06)
  }

  const mIdx = cleanX.length - 1
  const xHi = cleanX[mIdx]
  const yHi = cleanY[mIdx]
  const secHi = (yHi - cleanY[mIdx - 1]) / Math.max(1e-6, xHi - cleanX[mIdx - 1])

  let yTop
  if (yTopOverride !== null && Number.isFinite(yTopOverride)) {
    yTop = Math.min(1, Math.max(yHi, yTopOverride))
  } else if (droppedTop) {
    yTop = Math.max(yHi, CC_REF_SRGB_DESC[0])
  } else {
    yTop = 1.0
  }

  const chordTop = (yTop - yHi) / Math.max(1e-6, 1.0 - xHi)
  const useShoulder = droppedTop || (yHi + secHi * (1.0 - xHi) > yTop + 0.005)
  const activeShoulder = useShoulder && xHi < 0.996 && yTop > yHi + 1e-5

  let kx
  let ky
  if (activeShoulder) {
    const xVirt = Math.min(1.0, xHi + 0.5 * (1.0 - xHi))
    const yVirt = Math.min(yTop - 1e-4, yHi + Math.min(secHi, 1.6 * chordTop) * (xVirt - xHi))
    kx = xVirt < 0.999 ? [0, ...cleanX, xVirt, 1] : [0, ...cleanX, 1]
    ky = xVirt < 0.999 ? [0, ...cleanY, yVirt, yTop] : [0, ...cleanY, yTop]
  } else {
    kx = [0, ...cleanX, 1]
    ky = [0, ...cleanY, yTop]
  }

  const slopes = pchipSlopes(kx, ky)
  const hiKnotIdx = cleanX.length
  const m0Shoulder = Math.min(Math.max(0, slopes[hiKnotIdx]), 2.4 * chordTop)
  const m1Shoulder = Math.min(Math.max(0, Math.min(0.35 * chordTop, secHi)), 0.5 * chordTop)

  let prev = 0
  for (let i = 0; i < 256; i++) {
    const x = i / 255
    let y
    if (activeShoulder && x >= xHi) {
      y = evalHermite(x, xHi, yHi, 1.0, yTop, m0Shoulder, m1Shoulder)
    } else {
      let seg = 0
      while (seg < kx.length - 2 && x > kx[seg + 1]) seg++
      y = evalHermite(x, kx[seg], ky[seg], kx[seg + 1], ky[seg + 1], slopes[seg], slopes[seg + 1])
    }
    y = Math.min(yTop, Math.max(prev, y))
    lut[i] = y
    prev = y
  }
  lut[0] = 0
  lut[255] = Math.min(1, Math.max(lut[254], yTop))
  return { lut, droppedTop, yTop, degenerate: false }
}

export function formatTableValues(lut) {
  const parts = new Array(lut.length)
  for (let i = 0; i < lut.length; i++) {
    parts[i] = lut[i].toFixed(4).replace(/\.?0+$/, '') || '0'
  }
  return parts.join(' ')
}

export function decodeWireEntryToLuts(rawEntry) {
  const entry = parseWireEntry(rawEntry)
  if (!entry) return null
  const bytes = decodeBase6418(entry.p)
  if (!bytes) return null

  const rMeas = []
  const gMeas = []
  const bMeas = []
  for (let k = 0; k < 6; k++) {
    rMeas.push(bytes[k * 3])
    gMeas.push(bytes[k * 3 + 1])
    bMeas.push(bytes[k * 3 + 2])
  }

  const topPatchOob = Boolean(entry.flags & FLAG_TOP_PATCH_OOB)
  // Enforce a shared achromatic Munsell N9.5 white ceiling (0.954109) across all three
  // channels whenever ANY channel's white patch is clipped (>= 252) or top_patch_oob is set,
  // so blown-out pure-white backgrounds stay strictly neutral (never tinted).
  const anyWhiteClipped = topPatchOob
    || Boolean(entry.flags & FLAG_CLIPPED_252)
    || rMeas[0] >= 252 || gMeas[0] >= 252 || bMeas[0] >= 252
    || rMeas[1] >= 252 || gMeas[1] >= 252 || bMeas[1] >= 252
  const yTopOverride = anyWhiteClipped ? CC_REF_SRGB_DESC[0] : null

  const opts = { topPatchOob, yTopOverride }
  const rOut = buildChannelLut256(rMeas, opts)
  const gOut = buildChannelLut256(gMeas, opts)
  const bOut = buildChannelLut256(bMeas, opts)

  if (rOut.degenerate || gOut.degenerate || bOut.degenerate) return null
  return { r: rOut.lut, g: gOut.lut, b: bOut.lut, yTop: rOut.yTop, clipped: anyWhiteClipped }
}

export function decodeWireEntryToSvgTables(rawEntry) {
  const luts = decodeWireEntryToLuts(rawEntry)
  if (!luts) return null
  return {
    r: formatTableValues(luts.r),
    g: formatTableValues(luts.g),
    b: formatTableValues(luts.b),
  }
}
