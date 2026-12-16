// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateArtifact } from '../../../scripts/fetch_gallery_artifacts.mjs'

describe('fetch_gallery_artifacts validateArtifact', () => {
  const validWire = Buffer.from(Array.from({ length: 18 }, (_, i) => i * 10)).toString('base64')

  it('rejects non-base64 24-char strings, invalid versions, and invalid encodings in color_luts.json', () => {
    const res = validateArtifact('color_luts.json', {
      v: 1,
      enc: 'patch6x3_u8_b64',
      p: {
        CAM042001d: validWire,
        CAM042002d: [validWire, 1],
        CAM042003d: '!'.repeat(24),
        CAM042004d: 'short',
        CAM042005d: [validWire, -1],
        BAD_KEY: validWire,
      },
    })
    expect(res.error).toBeUndefined()
    expect(res.kept).toBe(2)
    expect(res.dropped).toBe(4)

    expect(validateArtifact('color_luts.json', { v: 2, p: { CAM042001d: validWire } }).error)
      .toContain('unsupported version')
    expect(validateArtifact('color_luts.json', { v: 1, enc: 'unknown', p: { CAM042001d: validWire } }).error)
      .toContain('unsupported encoding')
  })

  it('retains all entries in the committed public/data/color_luts.json and wing_boxes_app.json', () => {
    const colorDoc = JSON.parse(readFileSync('public/data/color_luts.json', 'utf8'))
    const colorCheck = validateArtifact('color_luts.json', colorDoc)
    expect(colorCheck.error).toBeUndefined()
    expect(colorCheck.dropped).toBe(0)
    expect(colorCheck.kept).toBe(Object.keys(colorDoc.p).length)

    const boxesDoc = JSON.parse(readFileSync('public/data/wing_boxes_app.json', 'utf8'))
    const boxesCheck = validateArtifact('wing_boxes_app.json', boxesDoc)
    expect(boxesCheck.error).toBeUndefined()
    expect(boxesCheck.dropped).toBe(0)
    expect(boxesCheck.kept).toBe(Object.keys(boxesDoc).length)
  })
})
