// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  boxKeyFromName,
  buildChannelLut256,
  CC_REF_SRGB_DESC,
  decodeWireEntryToLuts,
  decodeWireEntryToSvgTables,
  filterIdForKey,
  FLAG_CLIPPED_252,
  FLAG_TOP_PATCH_OOB,
  parseWireEntry,
} from '../colorCalibration'
import {
  ensureColorLuts,
  hasColorLut,
  releaseColorFilter,
  resetColorCalibrationForTest,
  retainColorFilter,
  useColorCalibration,
} from '../../composables/useColorCalibration'

function encodePatches(rgb6) {
  let bin = ''
  for (const [r, g, b] of rgb6) {
    bin += String.fromCharCode(r, g, b)
  }
  return btoa(bin)
}

// Realistic 6-step neutral ramp (warm slight underexposure)
const SAMPLE_WIRE = encodePatches([
  [235, 224, 210],
  [196, 188, 176],
  [156, 150, 140],
  [116, 112, 105],
  [78, 76, 72],
  [44, 43, 41],
])

// Overexposed / clipped white patch in red channel
const CLIPPED_WIRE = [
  encodePatches([
    [255, 240, 225],
    [210, 200, 190],
    [168, 160, 152],
    [126, 120, 114],
    [84, 80, 76],
    [46, 44, 42],
  ]),
  FLAG_CLIPPED_252,
]

afterEach(() => {
  resetColorCalibrationForTest()
})

describe('colorCalibration', () => {
  it('decodes 18-byte wire entries into strictly monotone 256-node sRGB LUTs', () => {
    const luts = decodeWireEntryToLuts(SAMPLE_WIRE)
    expect(luts).not.toBeNull()
    expect(luts.clipped).toBe(false)
    for (const ch of ['r', 'g', 'b']) {
      const arr = luts[ch]
      expect(arr).toHaveLength(256)
      expect(arr[0]).toBe(0)
      expect(arr[255]).toBeCloseTo(1, 5)
      for (let i = 1; i < 256; i++) {
        expect(arr[i]).toBeGreaterThanOrEqual(arr[i - 1])
        expect(arr[i]).toBeLessThanOrEqual(1)
      }
    }

    const tables = decodeWireEntryToSvgTables(SAMPLE_WIRE)
    expect(tables.r.split(' ')).toHaveLength(256)
    expect(tables.g.split(' ')).toHaveLength(256)
    expect(tables.b.split(' ')).toHaveLength(256)
  })

  it('enforces a shared achromatic white ceiling when any channel clips or top patch is OOB', () => {
    const clipped = decodeWireEntryToLuts(CLIPPED_WIRE)
    expect(clipped).not.toBeNull()
    expect(clipped.clipped).toBe(true)
    expect(clipped.r[255]).toBeCloseTo(CC_REF_SRGB_DESC[0], 5)
    expect(clipped.g[255]).toBeCloseTo(CC_REF_SRGB_DESC[0], 5)
    expect(clipped.b[255]).toBeCloseTo(CC_REF_SRGB_DESC[0], 5)

    const oob = decodeWireEntryToLuts([SAMPLE_WIRE, FLAG_TOP_PATCH_OOB])
    expect(oob.clipped).toBe(true)
    expect(oob.r[255]).toBeCloseTo(CC_REF_SRGB_DESC[0], 5)
    expect(oob.b[255]).toBeCloseTo(CC_REF_SRGB_DESC[0], 5)
  })

  it('rejects malformed or degenerate entries gracefully', () => {
    expect(parseWireEntry(null)).toBeNull()
    expect(decodeWireEntryToLuts('not-18-bytes')).toBeNull()
    expect(decodeWireEntryToLuts(encodePatches([[10, 10, 10], [10, 10, 10], [10, 10, 10], [10, 10, 10], [10, 10, 10], [10, 10, 10]]))).toBeNull()
    expect(buildChannelLut256([1, 2]).degenerate).toBe(true)
    expect(boxKeyFromName('CAM042001d.JPG')).toBe('CAM042001d')
    expect(boxKeyFromName('CAM042001v (2).JPG')).toBe('CAM042001v_2')
    expect(filterIdForKey('CAM042001d')).toBe('atlas-cc-CAM042001d')
  })

  it('reports unusable calibration as unavailable without mounting an empty SVG filter', () => {
    resetColorCalibrationForTest({ CAM042001d: encodePatches(Array(6).fill([10, 10, 10])) })
    expect(hasColorLut('CAM042001d')).toBe(false)
    expect(retainColorFilter('CAM042001d')).toBeNull()
    expect(Object.keys(useColorCalibration().activeDefs)).toEqual([])
  })

  it('ref-counts active SVG filter defs and retries cleanly after a transient fetch error', async () => {
    const { lutStatus, activeDefs } = useColorCalibration()
    let failFirst = true
    const loader = async () => {
      if (failFirst) {
        failFirst = false
        throw new Error('network error')
      }
      return { CAM042001d: SAMPLE_WIRE }
    }

    ensureColorLuts(loader)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(lutStatus.value).toBe('error')

    // Retry succeeds cleanly without needing a page reload
    ensureColorLuts(loader)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(lutStatus.value).toBe('ready')

    const id1 = retainColorFilter('CAM042001d')
    const id2 = retainColorFilter('CAM042001d.JPG')
    expect(id1).toBe('atlas-cc-CAM042001d')
    expect(id2).toBe(id1)
    expect(activeDefs[id1]).toBeTruthy()

    releaseColorFilter(id1)
    expect(activeDefs[id1]).toBeTruthy()
    releaseColorFilter(id2)
    expect(activeDefs[id1]).toBeUndefined()
  })
})
