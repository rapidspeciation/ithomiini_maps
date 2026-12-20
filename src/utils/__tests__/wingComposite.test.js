// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  canUseSplitComposite,
  computeSplitCompositeLayout,
  DEFAULT_SEAM_X,
  evaluatePairSplitEligibility,
  HEIGHT_SCALE_MAX,
  HEIGHT_SCALE_MIN,
  pairRequiresMirror,
  resolveSideSplitMeta,
} from '../wingComposite'
import { computePhotoSplitMeta, parseOutlinePathBox } from '../../../scripts/build_wing_split_meta.mjs'

describe('wingComposite geometry and seam solver', () => {
  it('aligns a centered 4-wing specimen seamlessly at seam_x with matched vertical centers', () => {
    const layout = computeSplitCompositeLayout({
      containerWidth: 1000,
      containerHeight: 600,
      dorsal: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: {
          layout: 'lr',
          seam_x: 0.49,
          l_box: [0.37, 0.35, 0.473, 0.597],
          r_box: [0.506, 0.356, 0.622, 0.608],
        },
      },
      ventral: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: {
          layout: 'lr',
          seam_x: 0.485,
          l_box: [0.364, 0.335, 0.466, 0.6],
          r_box: [0.503, 0.327, 0.603, 0.6],
        },
      },
      zoomWings: true,
    })

    expect(layout).not.toBeNull()
    expect(layout.zoomed).toBe(true)
    expect(layout.left.mirror).toBe(false)
    expect(layout.right.mirror).toBe(false)
    expect(layout.left.style.transform).not.toContain('scaleX(-1)')
    expect(layout.right.style.transform).not.toContain('scaleX(-1)')

    // Left seam lands strictly at HW = 500
    expect(layout.left.tx + layout.left.seamX * layout.left.width).toBeCloseTo(500, 1)
    // Right seam lands strictly at x = 0
    expect(layout.right.tx + layout.right.seamX * layout.right.width).toBeCloseTo(0, 1)

    // Vertical centers of dorsal l_box and ventral r_box both land strictly at CH / 2 = 300
    const cyD = (0.35 + 0.597) / 2
    const cyV = (0.327 + 0.6) / 2
    expect(layout.left.ty + cyD * layout.left.height).toBeCloseTo(300, 1)
    expect(layout.right.ty + cyV * layout.right.height).toBeCloseTo(300, 1)

    // Wing heights match via heightScaleRatio
    const renderedH_D = (0.597 - 0.35) * layout.left.height
    const renderedH_V = (0.6 - 0.327) * layout.right.height
    expect(renderedH_V).toBeCloseTo(renderedH_D, 1)

    // Outer wingtips stay inside [0, 500] on both halves
    const leftTipX = layout.left.tx + 0.37 * layout.left.width
    const rightTipX = layout.right.tx + 0.603 * layout.right.width
    expect(leftTipX).toBeGreaterThanOrEqual(45)
    expect(leftTipX).toBeLessThan(500)
    expect(rightTipX).toBeGreaterThan(0)
    expect(rightTipX).toBeLessThanOrEqual(455)
  })

  it('frames an older left-shifted tray (seam_x ~ 0.38) cleanly without clipping wings', () => {
    const layout = computeSplitCompositeLayout({
      containerWidth: 960,
      containerHeight: 540,
      dorsal: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: {
          layout: 'lr',
          seam_x: 0.379,
          l_box: [0.165, 0.243, 0.365, 0.618],
          r_box: [0.393, 0.172, 0.564, 0.622],
        },
      },
      ventral: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: {
          layout: 'lr',
          seam_x: 0.3785,
          l_box: [0.17, 0.222, 0.368, 0.615],
          r_box: [0.389, 0.225, 0.588, 0.611],
        },
      },
      zoomWings: true,
    })

    expect(layout).not.toBeNull()
    expect(layout.left.mirror).toBe(false)
    expect(layout.right.mirror).toBe(false)
    expect(layout.left.tx + 0.379 * layout.left.width).toBeCloseTo(480, 1)
    expect(layout.right.tx + 0.3785 * layout.right.width).toBeCloseTo(0, 1)

    const leftTipX = layout.left.tx + 0.165 * layout.left.width
    const rightTipX = layout.right.tx + 0.588 * layout.right.width
    expect(leftTipX).toBeGreaterThanOrEqual(40)
    expect(rightTipX).toBeLessThanOrEqual(440)

    // Full-tray mode (zoomWings: false) also pins both seams cleanly at 0.379 / 0.3785
    const fullTray = computeSplitCompositeLayout({
      containerWidth: 960,
      containerHeight: 540,
      dorsal: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: { layout: 'lr', seam_x: 0.379, l_box: [0.165, 0.243, 0.365, 0.618] },
      },
      ventral: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: { layout: 'lr', seam_x: 0.3785, r_box: [0.389, 0.225, 0.588, 0.611] },
      },
      zoomWings: false,
    })
    expect(fullTray.zoomed).toBe(false)
    expect(fullTray.left.tx + 0.379 * fullTray.left.width).toBeCloseTo(480, 1)
    expect(fullTray.right.tx + 0.3785 * fullTray.right.width).toBeCloseTo(0, 1)
    expect(fullTray.left.ty + 0.5 * fullTray.left.height).toBeCloseTo(270, 1)
    expect(fullTray.right.ty + 0.5 * fullTray.right.height).toBeCloseTo(270, 1)
  })

  it('mirrors a 2-wing left-only ventral photo (layout === "l") horizontally so wings face outward symmetrically', () => {
    const layout = computeSplitCompositeLayout({
      containerWidth: 1000,
      containerHeight: 600,
      dorsal: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: {
          layout: 'l',
          seam_x: 0.494,
          l_box: [0.343, 0.313, 0.48, 0.599],
        },
      },
      ventral: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: {
          layout: 'l',
          seam_x: 0.502,
          l_box: [0.352, 0.315, 0.488, 0.589],
        },
      },
      zoomWings: true,
    })

    expect(layout).not.toBeNull()
    expect(layout.left.mirror).toBe(false)
    expect(layout.right.mirror).toBe(true)
    expect(layout.left.style.transform).not.toContain('scaleX(-1)')
    expect(layout.right.style.transform).toContain('scaleX(-1)')

    // Under translate(tx, ty) scaleX(-1), normalized x maps to tx - x * width
    const ventralSeamScreenX = layout.right.tx - 0.502 * layout.right.width
    const ventralBaseScreenX = layout.right.tx - 0.488 * layout.right.width
    const ventralTipScreenX = layout.right.tx - 0.352 * layout.right.width

    expect(ventralSeamScreenX).toBeCloseTo(0, 1)
    expect(ventralBaseScreenX).toBeGreaterThan(0)
    expect(ventralBaseScreenX).toBeLessThan(ventralTipScreenX)
    expect(ventralTipScreenX).toBeLessThanOrEqual(455)
  })

  it('mirrors a 2-wing right-only dorsal photo (layout === "r") into the left pane while keeping right-only ventral unmirrored', () => {
    const layout = computeSplitCompositeLayout({
      containerWidth: 800,
      containerHeight: 500,
      dorsal: {
        naturalWidth: 1600,
        naturalHeight: 1200,
        meta: {
          layout: 'r',
          seam_x: 0.495,
          r_box: [0.509, 0.314, 0.648, 0.589],
        },
      },
      ventral: {
        naturalWidth: 1600,
        naturalHeight: 1200,
        meta: {
          layout: 'r',
          seam_x: 0.494,
          r_box: [0.508, 0.311, 0.655, 0.59],
        },
      },
      zoomWings: true,
    })

    expect(layout).not.toBeNull()
    expect(layout.left.mirror).toBe(true)
    expect(layout.right.mirror).toBe(false)
    expect(layout.left.style.transform).toContain('scaleX(-1)')
    expect(layout.right.style.transform).not.toContain('scaleX(-1)')

    // Mirrored dorsal seam maps to HW = 400; wingtip (x=0.648) points left into [0, 400]
    const dorsalSeamScreenX = layout.left.tx - 0.495 * layout.left.width
    const dorsalTipScreenX = layout.left.tx - 0.648 * layout.left.width
    expect(dorsalSeamScreenX).toBeCloseTo(400, 1)
    expect(dorsalTipScreenX).toBeGreaterThanOrEqual(35)
    expect(dorsalTipScreenX).toBeLessThan(400)
  })

  it('handles unequal aspect ratios and clamps extreme height ratios to [0.85, 1.18]', () => {
    const unequalAspect = computeSplitCompositeLayout({
      containerWidth: 900,
      containerHeight: 500,
      dorsal: {
        naturalWidth: 2000,
        naturalHeight: 1500, // 4:3
        meta: { layout: 'lr', seam_x: 0.5, l_box: [0.35, 0.3, 0.48, 0.6] },
      },
      ventral: {
        naturalWidth: 2000,
        naturalHeight: 1000, // 2:1 (much wider aspect)
        meta: { layout: 'lr', seam_x: 0.5, r_box: [0.52, 0.25, 0.65, 0.7] },
      },
      zoomWings: true,
    })
    expect(unequalAspect).not.toBeNull()
    expect(unequalAspect.heightScaleRatio).toBe(1) // (0.3 * 0.75) / (0.45 * 0.5) = 0.225 / 0.225 = 1
    const dh = 0.3 * unequalAspect.left.height
    const vh = 0.45 * unequalAspect.right.height
    expect(vh).toBeCloseTo(dh, 1)

    // Extreme damage ratio clamped to max 1.18
    const clampedHigh = computeSplitCompositeLayout({
      containerWidth: 900,
      containerHeight: 500,
      dorsal: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: { layout: 'lr', seam_x: 0.5, l_box: [0.35, 0.2, 0.48, 0.8] },
      },
      ventral: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: { layout: 'lr', seam_x: 0.5, r_box: [0.52, 0.4, 0.65, 0.6] },
      },
      zoomWings: true,
    })
    expect(clampedHigh.heightScaleRatio).toBe(HEIGHT_SCALE_MAX)

    // Extreme inverse ratio clamped to min 0.85
    const clampedLow = computeSplitCompositeLayout({
      containerWidth: 900,
      containerHeight: 500,
      dorsal: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: { layout: 'lr', seam_x: 0.5, l_box: [0.35, 0.4, 0.48, 0.6] },
      },
      ventral: {
        naturalWidth: 2000,
        naturalHeight: 1333,
        meta: { layout: 'lr', seam_x: 0.5, r_box: [0.52, 0.2, 0.65, 0.8] },
      },
      zoomWings: true,
    })
    expect(clampedLow.heightScaleRatio).toBe(HEIGHT_SCALE_MIN)
  })

  it('supports single-side fallback when one photo has not loaded yet or lacks wing boxes', () => {
    const dorsalOnlyLoaded = computeSplitCompositeLayout({
      containerWidth: 800,
      containerHeight: 500,
      dorsal: {
        naturalWidth: 1600,
        naturalHeight: 1200,
        meta: { layout: 'lr', seam_x: 0.49, l_box: [0.36, 0.34, 0.47, 0.6] },
      },
      ventral: {
        naturalWidth: 0,
        naturalHeight: 0,
        meta: { layout: 'lr', seam_x: 0.49, r_box: null },
      },
      zoomWings: true,
    })
    expect(dorsalOnlyLoaded).not.toBeNull()
    expect(dorsalOnlyLoaded.zoomed).toBe(true)
    expect(dorsalOnlyLoaded.left.tx + 0.49 * dorsalOnlyLoaded.left.width).toBeCloseTo(400, 1)

    const neitherLoaded = computeSplitCompositeLayout({
      containerWidth: 800,
      containerHeight: 500,
      dorsal: { naturalWidth: 0, naturalHeight: 0, meta: {} },
      ventral: { naturalWidth: 0, naturalHeight: 0, meta: {} },
    })
    expect(neitherLoaded).toBeNull()
  })

  it('resolves strict metadata without guessing from union boxes and gates unsplit/field/pending photos', () => {
    const leftTwoWing = resolveSideSplitMeta({ boxes: [{ box: [0.33, 0.3, 0.49, 0.61] }] })
    expect(leftTwoWing.explicit).toBe(false)

    const noBox = resolveSideSplitMeta({ boxes: [] })
    expect(noBox.layout).toBe('u')
    expect(noBox.explicit).toBe(false)

    const explicitLr = resolveSideSplitMeta({
      splitMeta: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
    })
    const explicitL = resolveSideSplitMeta({
      splitMeta: { seam_x: 0.49, layout: 'l', l_box: [0.36, 0.34, 0.47, 0.6] },
    })
    const explicitU = resolveSideSplitMeta({ splitMeta: { seam_x: 0.5, layout: 'u' } })

    expect(canUseSplitComposite(explicitLr, explicitL, { hasDriveFileD: true, hasDriveFileV: true })).toBe(true)
    expect(canUseSplitComposite(explicitLr, explicitU, { hasDriveFileD: true, hasDriveFileV: true })).toBe(false)
    expect(canUseSplitComposite(leftTwoWing, leftTwoWing, { hasDriveFileD: true, hasDriveFileV: true })).toBe(false)
    expect(canUseSplitComposite(explicitLr, explicitL, { hasDriveFileD: false, hasDriveFileV: false })).toBe(false)

    // Unified eligibility gates pending/loading/error status & non-Drive field photos
    const readyD = {
      fileId: 'D1',
      imageUrl: 'https://drive.google.com/uc?id=D1',
      splitMeta: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
    }
    const readyV = {
      fileId: 'V1',
      imageUrl: 'https://drive.google.com/uc?id=V1',
      splitMeta: { seam_x: 0.49, layout: 'lr', l_box: [0.36, 0.34, 0.47, 0.6], r_box: [0.51, 0.34, 0.62, 0.6] },
    }
    expect(evaluatePairSplitEligibility({ dorsalInfo: readyD, ventralInfo: readyV, splitMetaStatus: 'ready' }).eligible).toBe(true)
    expect(evaluatePairSplitEligibility({ dorsalInfo: readyD, ventralInfo: readyV, splitMetaStatus: 'loading' }).eligible).toBe(false)
    expect(evaluatePairSplitEligibility({ dorsalInfo: readyD, ventralInfo: readyV, splitMetaStatus: 'error' }).eligible).toBe(false)
    expect(evaluatePairSplitEligibility({
      dorsalInfo: { ...readyD, fileId: null, imageUrl: 'https://inaturalist-open-data.s3.amazonaws.com/photos/1/medium.jpg' },
      ventralInfo: { ...readyV, fileId: null, imageUrl: 'https://inaturalist-open-data.s3.amazonaws.com/photos/2/medium.jpg' },
      splitMetaStatus: 'ready',
    }).eligible).toBe(false)
  })

  it('never mirrors handwritten tray labels in full-photo mode (zoomWings=false)', () => {
    const dorsalMeta = resolveSideSplitMeta({ splitMeta: { seam_x: 0.49, layout: 'l', l_box: [0.33, 0.31, 0.47, 0.58] } })
    const ventralMeta = resolveSideSplitMeta({ splitMeta: { seam_x: 0.49, layout: 'l', l_box: [0.33, 0.31, 0.47, 0.58] } })
    expect(pairRequiresMirror(dorsalMeta, ventralMeta)).toBe(true)
    const zoomedLayout = computeSplitCompositeLayout({
      containerWidth: 900,
      containerHeight: 600,
      dorsal: { naturalWidth: 1600, naturalHeight: 1200, meta: dorsalMeta },
      ventral: { naturalWidth: 1600, naturalHeight: 1200, meta: ventralMeta },
      zoomWings: true,
    })
    expect(zoomedLayout.right.mirror).toBe(true)
    const trayLayout = computeSplitCompositeLayout({
      containerWidth: 900,
      containerHeight: 600,
      dorsal: { naturalWidth: 1600, naturalHeight: 1200, meta: dorsalMeta },
      ventral: { naturalWidth: 1600, naturalHeight: 1200, meta: ventralMeta },
      zoomWings: false,
    })
    expect(trayLayout.left.mirror).toBe(false)
    expect(trayLayout.right.mirror).toBe(false)
  })

  it('has ZERO seam-containment violations across all 14,356 entries in public/data/wing_split_meta.json', () => {
    const metaPath = resolve(process.cwd(), 'public/data/wing_split_meta.json')
    const raw = JSON.parse(readFileSync(metaPath, 'utf8'))
    const entries = Object.entries(raw.p || {})
    expect(entries.length).toBeGreaterThanOrEqual(14000)

    const violations = []
    for (const [key, row] of entries) {
      const resolved = resolveSideSplitMeta({ splitMeta: row })
      if (resolved.layout === 'u') continue
      if (resolved.l_box && resolved.seam_x < resolved.l_box.x2 - 1e-6) {
        violations.push({ key, side: 'l', seam: resolved.seam_x, box: resolved.l_box })
      }
      if (resolved.r_box && resolved.seam_x > resolved.r_box.x1 + 1e-6) {
        violations.push({ key, side: 'r', seam: resolved.seam_x, box: resolved.r_box })
      }
    }
    expect(violations).toEqual([])

    // Explicitly check the 6 critic-flagged specimens
    const m6285d = resolveSideSplitMeta({ splitMeta: raw.p.M6285d })
    expect(m6285d.layout).toBe('r')
    expect(m6285d.seam_x).toBeLessThanOrEqual(m6285d.r_box.x1 + 1e-6)

    const cam74010d2 = resolveSideSplitMeta({ splitMeta: raw.p.CAM074010d2 })
    expect(cam74010d2.layout).toBe('r')
    expect(cam74010d2.seam_x).toBeLessThanOrEqual(cam74010d2.r_box.x1 + 1e-6)

    for (const overlapKey of ['CAM070049v', 'CAM078520v', 'CAM073666d', 'CAM078581v']) {
      expect(resolveSideSplitMeta({ splitMeta: raw.p[overlapKey] }).layout).toBe('u')
    }
  })

  it('derives accurate split metadata from wing_outlines paths (including flipped 2-wing chirality and 3-wing Y-alignment)', () => {
    expect(parseOutlinePathBox('m350 300l100 0 0 200 -100 0z')).toEqual([0.35, 0.3, 0.45, 0.5])

    // 2-wing ventral turned over on the left white half has anatomical 'r' (base left, wingtip right) -> layout 'r'
    const flippedVentral = computePhotoSplitMeta({
      w: [
        ['fw', 'r', 'm360 320l110 0 0 100 -110 0z'],
        ['hw', 'r', 'm390 460l90 0 0 120 -90 0z'],
      ],
    })
    expect(flippedVentral.layout).toBe('r')
    expect(flippedVentral.r_box).toEqual([0.36, 0.32, 0.48, 0.58])
    expect(flippedVentral.seam_x).toBeCloseTo(0.346, 3)

    // 2-wing ventral with anatomical 'l' (wingtip left, base right) -> layout 'l' (will be mirrored into right pane)
    const leftFacingVentral = computePhotoSplitMeta({
      w: [
        ['fw', 'l', 'm334 310l130 0 0 100 -130 0z'],
        ['hw', 'l', 'm380 460l93 0 0 121 -93 0z'],
      ],
    })
    expect(leftFacingVentral.layout).toBe('l')
    expect(leftFacingVentral.l_box).toEqual([0.334, 0.31, 0.473, 0.581])
    expect(leftFacingVentral.seam_x).toBeCloseTo(0.487, 3)

    // 3-wing lr where right hindwing was missed -> r_box inherits full specimen Y span
    const threeWing = computePhotoSplitMeta({
      w: [
        ['fw', 'l', 'm360 330l100 0 0 110 -100 0z'],
        ['hw', 'l', 'm390 480l70 0 0 120 -70 0z'],
        ['fw', 'r', 'm510 325l100 0 0 105 -100 0z'],
      ],
    })
    expect(threeWing.layout).toBe('lr')
    expect(threeWing.l_box).toEqual([0.36, 0.33, 0.46, 0.6])
    expect(threeWing.r_box).toEqual([0.51, 0.325, 0.61, 0.6])
    expect(threeWing.seam_x).toBeCloseTo(0.485, 3)
  })
})
