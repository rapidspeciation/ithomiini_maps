import { describe, expect, it, vi } from 'vitest'
import { withPrintDensity, captureMapImage, imageExportDimensions, containImage, includeExportNode, waitForMapIdle } from '../mapImageExport'

describe('image export composition', () => {
  it('fits the complete view without stretching when output aspect differs', () => {
    const rect = containImage(1100, 900, 800, 600)
    expect(rect.width / rect.height).toBeCloseTo(1100 / 900)
    expect(rect.x).toBeCloseTo(100 / 3)
    expect(rect.y).toBe(0)
    expect(rect.height).toBe(600)
  })
  it('rejects invalid or excessive output dimensions before allocating canvas', () => {
    expect(() => imageExportDimensions({ aspectRatio: 'custom', customWidth: 0, customHeight: 600, dpi: 100 })).toThrow(/dimensions/)
    expect(() => imageExportDimensions({ aspectRatio: 'custom', customWidth: 50000, customHeight: 50000, dpi: 300 })).toThrow(/dimensions/)
  })
  it('honors legend, scale and attribution settings using actual DOM classes', () => {
    const node = document.createElement('div')
    for (const name of ['legend-container', 'maplibregl-ctrl-scale', 'maplibregl-ctrl-attrib']) {
      node.className = name
      expect(includeExportNode(node, { includeLegend: false, includeScaleBar: false, includeAttribution: false })).toBe(false)
      expect(includeExportNode(node, { includeLegend: true, includeScaleBar: true, includeAttribution: true })).toBe(true)
    }
    node.className = 'maplibregl-ctrl-top-right'
    expect(includeExportNode(node, {})).toBe(false)
  })
  it('times out and removes idle listeners when the map never finishes loading', async () => {
    vi.useFakeTimers()
    const map = { loaded: () => false, on: vi.fn(), off: vi.fn() }
    const pending = waitForMapIdle(map, 100)
    const assertion = expect(pending).rejects.toThrow(/still loading/)
    await vi.advanceTimersByTimeAsync(100)
    await assertion
    expect(map.off).toHaveBeenCalledWith('idle', expect.any(Function))
    vi.useRealTimers()
  })
  it('restores pixel ratio, preview border and collapsed credits when capture fails', async () => {
    const container = document.createElement('div')
    container.className = 'map-export-preview'
    container.innerHTML = '<details class="maplibregl-ctrl-attrib"></details>'
    Object.defineProperties(container, { clientWidth: { value: 800 }, clientHeight: { value: 600 } })
    const map = { loaded: () => true, getContainer: () => container, getPixelRatio: () => 1,
      setPixelRatio: vi.fn(), triggerRepaint: vi.fn(), on: vi.fn(), off: vi.fn() }
    await expect(captureMapImage(map, { aspectRatio: 'custom', customWidth: 800, customHeight: 600, dpi: 100, includeAttribution: true }, {
      capture: async () => { expect(container.querySelector('details').open).toBe(true); throw new Error('capture failed') },
      settle: async () => {},
    })).rejects.toThrow('capture failed')
    expect(map.setPixelRatio).toHaveBeenLastCalledWith(1)
    expect(container.classList.contains('map-export-preview')).toBe(true)
    expect(container.querySelector('details').open).toBe(false)
  })
  it('hides the live preview border and shadow during capture and restores them afterwards', async () => {
    const container = document.createElement('div')
    container.className = 'map map-export-preview'
    container.style.borderColor = 'rgb(1, 2, 3)'
    container.style.boxShadow = '0 0 30px red'
    Object.defineProperties(container, { clientWidth: { value: 800 }, clientHeight: { value: 600 } })
    const map = { loaded: () => true, getContainer: () => container, getPixelRatio: () => 1,
      setPixelRatio: vi.fn(), triggerRepaint: vi.fn(), on: vi.fn(), off: vi.fn() }
    const seen = []
    const settings = { aspectRatio: 'custom', customWidth: 800, customHeight: 600, dpi: 100 }
    for (const fail of [true, false]) {
      let captured
      const restored = new Promise(resolve => { captured = resolve })
      const attempt = captureMapImage(map, settings, {
        onCaptured: async () => captured(),
        settle: async () => {},
        onSettled: async () => { seen.push(['settled', container.style.borderColor, container.style.boxShadow, map.setPixelRatio.mock.lastCall[0]]) },
        capture: async (node, options) => {
          seen.push(['capture', node.style.borderColor, node.style.boxShadow])
          expect(options.style).toBeUndefined()
          if (fail) throw new Error('capture failed')
          return 'data:image/png;base64,'
        },
      })
      // Decoding the stub image is outside this test (some DOM shims never answer it); only the frame state
      // matters, and it is restored right after onCaptured (or the failed capture).
      const settled = attempt.catch(() => {})
      await Promise.race([settled, restored.then(() => new Promise(resolve => setTimeout(resolve, 0)))])
      expect(container.style.borderColor).toBe('rgb(1, 2, 3)')
      expect(container.style.boxShadow).toBe('0 0 30px red')
    }
    expect(seen).toEqual([
      ['settled', 'transparent', 'none', 1], ['capture', 'transparent', 'none'],
      ['settled', 'transparent', 'none', 1], ['capture', 'transparent', 'none'],
    ])
  })
})

it('captures a figure as its whole paper, so nothing outside it reaches the picture', async () => {
  const wrapper = document.createElement('div') // holds the top bar clearance on a phone
  wrapper.innerHTML = '<div class="figure-paper"><div class="map print-dark"></div></div>'
  const paper = wrapper.firstChild
  const container = paper.firstChild
  Object.defineProperties(paper, { clientWidth: { value: 374 }, clientHeight: { value: 249 } })
  Object.defineProperties(container, { clientWidth: { value: 353 }, clientHeight: { value: 228 } })
  const map = { loaded: () => true, getContainer: () => container, getPixelRatio: () => 2,
    setPixelRatio: vi.fn(), triggerRepaint: vi.fn(), on: vi.fn(), off: vi.fn() }
  const capture = vi.fn(async () => { throw new Error('stop here') })
  const settings = { enabled: true, aspectRatio: 'two-column', dpi: 300 }
  await expect(captureMapImage(map, settings, { capture, settle: async () => {} })).rejects.toThrow('stop here')
  const [node, options] = capture.mock.calls[0]
  expect(node).toBe(paper)
  expect(options.pixelRatio).toBeCloseTo(2126 / 374, 1)
  expect(options.backgroundColor).toBe('#12161f')
  // ?export=1 keeps capturing the map alone.
  await expect(captureMapImage(map, { ...settings, scripted: true }, { capture, settle: async () => {} })).rejects.toThrow('stop here')
  expect(capture.mock.calls[1][0]).toBe(container)
})

it('rounds each journal dimension only once at the requested print density', () => {
  expect(imageExportDimensions({ aspectRatio: 'one-column', dpi: 300 })).toEqual({ width: 1004, height: 886 })
  expect(imageExportDimensions({ aspectRatio: 'half-page', dpi: 300 })).toEqual({ width: 1039, height: 862 })
  expect(imageExportDimensions({ aspectRatio: 'custom', customUnit: 'mm', customWidthMm: 120, customHeightMm: 100, dpi: 300 })).toEqual({ width: 1417, height: 1181 })
  expect(imageExportDimensions({ aspectRatio: 'two-column', dpi: 300 })).toEqual({ width: 2126, height: 1417 })
  expect(imageExportDimensions({ aspectRatio: 'two-column', dpi: 150 })).toEqual({ width: 1063, height: 709 })
})

it('writes a single PNG density in pixels per metre even when replacing an old density', async () => {
  const header = new Uint8Array(45)
  header.set([73, 68, 65, 84], 37) // IDAT after signature and IHDR
  const first = await withPrintDensity(new Blob([header]), 150)
  const png = await withPrintDensity(first, 300)
  const bytes = new DataView(await png.arrayBuffer())
  expect(bytes.byteLength).toBe(header.length + 21)
  expect(bytes.getUint32(37)).toBe(0x70485973)
  expect(bytes.getUint32(41)).toBe(11811)
  expect(bytes.getUint32(45)).toBe(11811)
  expect(bytes.getUint8(49)).toBe(1)
})
