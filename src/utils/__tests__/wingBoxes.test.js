// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  buildFileIdBoxIndex,
  computeWingFrameTransform,
  resolveSpecimenWingInfo,
  unionBox,
} from '../wingBoxes'
import {
  panzoomInteractionMode,
  shouldPanzoomCapturePointer,
} from '../photoInteraction'

describe('wingBoxes and photoInteraction', () => {
  const sampleBoxMap = {
    CAM036744d: [{ box: [0.094, 0.139, 0.637, 0.61], conf: 0.948, file: 'FILE_DORSAL_1' }],
    CAM036744v: [{ box: [0.12, 0.18, 0.66, 0.64], conf: 0.961, file: 'FILE_VENTRAL_1' }],
    CAM099000d: [{ box: [0.1, 0.1, 0.5, 0.5], conf: 0.9 }],
  }

  it('matches Sanger photos by exact Drive file ID (distinguishing dorsal vs ventral)', () => {
    const idx = buildFileIdBoxIndex(sampleBoxMap)

    const ventral = resolveSpecimenWingInfo(
      {
        id: 'CAM036744',
        image_url: 'https://wsrv.nl/?url=https://drive.google.com/uc?id=FILE_VENTRAL_1&w=400&output=webp',
      },
      sampleBoxMap,
      idx
    )
    expect(ventral.photoKey).toBe('CAM036744v')
    expect(ventral.boxes).toHaveLength(1)
    expect(ventral.boxes[0].box).toEqual([0.12, 0.18, 0.66, 0.64])

    // Also matches R2 URLs via extractGoogleDriveFileId
    const dorsalR2 = resolveSpecimenWingInfo(
      {
        id: 'CAM036744',
        image_url: 'https://wings-media.ithomiini-ikiam.com/v1/roi/FILE_DORSAL_1.webp',
      },
      sampleBoxMap,
      idx
    )
    expect(dorsalR2.photoKey).toBe('CAM036744d')
  })

  it('rejects stale box entries for replaced files and returns empty for non-Drive photos', () => {
    const idx = buildFileIdBoxIndex(sampleBoxMap)

    // Replaced Drive file ID for CAM036744 does NOT reuse a stale box tied to another file
    const replaced = resolveSpecimenWingInfo(
      { id: 'CAM036744', image_url: 'https://drive.google.com/uc?id=DIFFERENT_FILE_ID' },
      sampleBoxMap,
      idx
    )
    expect(replaced).toEqual({ photoKey: null, boxes: [] })

    // Entry without file lock falls back cleanly by CAM ID
    const unlocked = resolveSpecimenWingInfo(
      { id: 'CAM099000', image_url: 'https://drive.google.com/uc?id=ANY_FILE_ID' },
      sampleBoxMap,
      idx
    )
    expect(unlocked.photoKey).toBe('CAM099000d')

    // iNaturalist / host-plant / non-Drive photos return empty gracefully
    const inat = resolveSpecimenWingInfo(
      { id: '5062913340', image_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/442585012/original.jpeg' },
      sampleBoxMap,
      idx
    )
    expect(inat).toEqual({ photoKey: null, boxes: [] })
  })

  it('computes centered wing framing transform and respects maxScale & close-up fallback', () => {
    const u = unionBox(sampleBoxMap.CAM036744d, { padding: 0, aspect: null })
    expect(u).toEqual({ x1: 0.094, y1: 0.139, x2: 0.637, y2: 0.61 })

    const frame = computeWingFrameTransform({
      boxes: sampleBoxMap.CAM036744d,
      imgWidth: 900,
      imgHeight: 600,
      containerWidth: 1000,
      containerHeight: 620,
      maxScale: 8,
      fit: 0.88,
    })
    expect(frame).not.toBeNull()
    expect(frame.scale).toBeCloseTo(1.8007, 3)
    expect(frame.x).toBeCloseTo(900 * (0.5 - (0.094 + 0.637) / 2), 2)
    expect(frame.y).toBeCloseTo(600 * (0.5 - (0.139 + 0.61) / 2), 2)

    // Full-frame close-up does not needlessly zoom
    const closeup = computeWingFrameTransform({
      boxes: [{ box: [0.02, 0.02, 0.98, 0.98] }],
      imgWidth: 900,
      imgHeight: 600,
      containerWidth: 900,
      containerHeight: 600,
    })
    expect(closeup).toBeNull()

    // Tiny wing box caps extreme automatic upscale cleanly (<= 3.5 and bounded by source pixels)
    const tiny = computeWingFrameTransform({
      boxes: [{ box: [0.45, 0.45, 0.55, 0.55], conf: 0.95 }],
      imgWidth: 920,
      imgHeight: 615,
      naturalWidth: 2000,
      containerWidth: 1000,
      containerHeight: 640,
    })
    expect(tiny).not.toBeNull()
    expect(tiny.scale).toBeLessThanOrEqual(2.7)
    expect(tiny.scale).toBeGreaterThanOrEqual(2.4)
  })

  it('rejects low-confidence wing boxes (< 0.5) while keeping photoKey for ColorChecker calibration', () => {
    const mapWithLowConf = {
      CAM055000d: [{ box: [0.2, 0.2, 0.5, 0.5], conf: 0.32, file: 'LOW_CONF_FILE' }],
      CAM055001d: [{ box: [0.2, 0.2, 0.5, 0.5], conf: 0.85, file: 'HIGH_CONF_FILE' }],
    }
    const idx = buildFileIdBoxIndex(mapWithLowConf)

    const low = resolveSpecimenWingInfo(
      { id: 'CAM055000', image_url: 'https://drive.google.com/uc?id=LOW_CONF_FILE' },
      mapWithLowConf,
      idx
    )
    expect(low.photoKey).toBe('CAM055000d')
    expect(low.boxes).toEqual([])
    expect(unionBox(mapWithLowConf.CAM055000d)).toBeNull()

    const high = resolveSpecimenWingInfo(
      { id: 'CAM055001', image_url: 'https://drive.google.com/uc?id=HIGH_CONF_FILE' },
      mapWithLowConf,
      idx
    )
    expect(high.photoKey).toBe('CAM055001d')
    expect(high.boxes).toHaveLength(1)
  })

  it('preserves native one-finger touch scroll at neutral and automatic wing frame', () => {
    const neutral = panzoomInteractionMode(1, 1)
    expect(neutral.touchAction).toBe('pan-y')
    expect(neutral.disablePan).toBe(true)
    expect(neutral.cursor).toBe('zoom-in')

    // At automatic wing framing (scale == baseScale == 2.0): keep pan-y & zoom-in cursor
    const autoWing = panzoomInteractionMode(2.0, 2.0)
    expect(autoWing.touchAction).toBe('pan-y')
    expect(autoWing.cursor).toBe('zoom-in')
    expect(autoWing.zoomedBeyondBase).toBe(false)
    expect(shouldPanzoomCapturePointer({ pointerType: 'touch', scale: 2.0, baseScale: 2.0, activeTouchCount: 1 })).toBe(false)
    expect(shouldPanzoomCapturePointer({ pointerType: 'touch', scale: 2.0, baseScale: 2.0, activeTouchCount: 2 })).toBe(true)
    expect(shouldPanzoomCapturePointer({ pointerType: 'mouse', scale: 2.0, baseScale: 2.0, activeTouchCount: 1 })).toBe(true)

    // Manually zoomed beyond wing frame: capture single-finger touch for panning
    const manualZoom = panzoomInteractionMode(2.8, 2.0)
    expect(manualZoom.touchAction).toBe('none')
    expect(manualZoom.cursor).toBe('grab')
    expect(manualZoom.zoomedBeyondBase).toBe(true)
    expect(shouldPanzoomCapturePointer({ pointerType: 'touch', scale: 2.8, baseScale: 2.0, activeTouchCount: 1 })).toBe(true)
  })
})
