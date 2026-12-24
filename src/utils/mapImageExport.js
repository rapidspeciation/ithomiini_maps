import { withMapExport } from './mapExportQueue'
import { toPng } from 'html-to-image'
import { ASPECT_RATIOS } from './constants'
import { loadImage } from './canvasHelpers'
import { figureColors, figureMillimetres, isFigure, showsLegend } from './figureChrome'

export function imageExportDimensions(settings) {
  const mm = figureMillimetres(settings)
  const size = settings.aspectRatio === 'custom'
    ? settings.customUnit === 'mm' ? {} : { width: settings.customWidth, height: settings.customHeight }
    : ASPECT_RATIOS[settings.aspectRatio] || ASPECT_RATIOS['16:9']
  const scale = Number(settings.dpi) / (mm ? 25.4 : 100)
  const width = Math.round((mm || size).width * scale)
  const height = Math.round((mm || size).height * scale)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 ||
      width > 16384 || height > 16384 || width * height > 64_000_000) {
    throw new Error('Choose export dimensions between 1 and 16,384 pixels, with at most 64 million pixels in total.')
  }
  return { width, height }
}

// Keep the entire current view when export preview is off. Padding is preferable
// to stretching coordinates or silently cropping the user's selected extent.
export function containImage(sourceWidth, sourceHeight, width, height) {
  const scale = Math.min(width / sourceWidth, height / sourceHeight)
  const drawWidth = sourceWidth * scale
  const drawHeight = sourceHeight * scale
  return { x: (width - drawWidth) / 2, y: (height - drawHeight) / 2, width: drawWidth, height: drawHeight }
}

export function includeExportNode(node, settings) {
  const classes = node.classList
  if (!classes) return true
  if (classes.contains('maplibregl-ctrl-top-right') || classes.contains('export-info-badge') ||
      classes.contains('legend-toolbar') || classes.contains('resize-zone')) return false
  if ((!settings.includeLegend || !showsLegend(settings)) && (classes.contains('legend-container') || classes.contains('density-legend'))) return false
  if (!settings.includeScaleBar && classes.contains('maplibregl-ctrl-scale')) return false
  if (!settings.includeAttribution && classes.contains('maplibregl-ctrl-attrib')) return false
  return true
}

export function waitForMapIdle(map, timeoutMs = 15000) {
  if (map.loaded()) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer)
      map.off('idle', onIdle)
      if (error) reject(error)
      else resolve()
    }
    const onIdle = () => finish()
    const timer = setTimeout(() => finish(new Error('The map is still loading. Wait for the map tiles to finish, then try exporting again.')), timeoutMs)
    map.on('idle', onIdle)
  })
}

const settleLayout = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

export function captureMapImage(map, settings, options) {
  return withMapExport(map, () => captureImage(map, settings, options))
}

// `onSettled(map)` runs once the map is idle at the export pixel ratio, right
// before the capture, so anything it reads describes the captured picture.
// `onCaptured(map)` runs right after the capture, before the live map is restored,
// so it can check that nothing changed in between.
async function captureImage(map, settings, { capture = toPng, settle = settleLayout, onSettled, onCaptured } = {}) {
  const { width, height } = imageExportDimensions(settings)
  const container = map.getContainer()
  // A figure is the whole paper: the map plus the margin with its axes, credit and title.
  const picture = (isFigure(settings) && container.closest?.('.figure-paper')) || container
  if (!container.clientWidth || !container.clientHeight) throw new Error('Open the map view before exporting an image.')
  await waitForMapIdle(map)
  const originalPixelRatio = map.getPixelRatio()
  const attribution = container.querySelector('.maplibregl-ctrl-attrib')
  const attributionWasOpen = attribution?.hasAttribute('open')
  const backgroundColor = picture !== container ? figureColors(container.classList.contains('print-dark')).paper
    : getComputedStyle(container).getPropertyValue('--color-bg-primary').trim() || '#1a1a2e'
  // The preview shadow and any outside border must not reach the
  // picture. html-to-image copies computed styles, so a clone-only style does
  // not remove it; change the live element (border width stays, so the map
  // keeps its size) and restore it below.
  const liveBorderColor = picture.style.borderColor
  const liveBoxShadow = picture.style.boxShadow
  let dataUrl
  try {
    picture.style.borderColor = 'transparent'
    picture.style.boxShadow = 'none'
    // The Include Attribution option means readable credits in the figure,
    // including when the user keeps the interactive control collapsed.
    if (settings.includeAttribution) attribution?.setAttribute('open', '')
    await settle()
    const pixelRatio = Math.min(8, Math.max(width / picture.clientWidth, height / picture.clientHeight))
    map.setPixelRatio(pixelRatio)
    map.triggerRepaint()
    await waitForMapIdle(map)
    if (onSettled) await onSettled(map)
    dataUrl = await capture(picture, {
      pixelRatio, backgroundColor,
      filter: node => includeExportNode(node, settings),
    })
    if (onCaptured) await onCaptured(map)
  } finally {
    picture.style.borderColor = liveBorderColor
    picture.style.boxShadow = liveBoxShadow
    if (attribution && !attributionWasOpen) attribution.removeAttribute('open')
    map.setPixelRatio(originalPixelRatio)
    map.triggerRepaint()
  }
  const image = await loadImage(dataUrl)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('The browser could not create the export image. Try a smaller output size.')
  ctx.fillStyle = backgroundColor
  ctx.fillRect(0, 0, width, height)
  const rect = containImage(image.width, image.height, width, height)
  ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height)
  const format = settings.format === 'jpg' ? 'jpg' : 'png'
  const blob = await new Promise(resolve => canvas.toBlob(resolve, format === 'jpg' ? 'image/jpeg' : 'image/png', 0.95))
  if (!blob) throw new Error('The browser could not encode the image. Try a smaller output size.')
  const output = settings.enabled && format === 'png' ? await withPrintDensity(blob, settings.dpi) : blob
  return { blob: output, width, height, format }
}

/** A panel as a PNG that prints at its screen size at `dpi`. `data-capturing` marks it while the picture is taken. */
export async function elementPng(element, dpi) {
  element.dataset.capturing = ''
  try {
    await settleLayout()
    const backgroundColor = getComputedStyle(element).backgroundColor
    const dataUrl = await toPng(element, { pixelRatio: dpi / 96, backgroundColor, width: element.offsetWidth, height: element.offsetHeight })
    return withPrintDensity(await (await fetch(dataUrl)).blob(), dpi)
  } finally {
    delete element.dataset.capturing
  }
}

// Browser canvas encoders default to 96 DPI. Replace the PNG pHYs chunk
// before IDAT so print software opens the image at the requested size.
export async function withPrintDensity(blob, dpi) {
  const data = new DataView(await blob.arrayBuffer())
  let offset = 33 // signature and IHDR
  while (offset + 12 <= data.byteLength) {
    const type = data.getUint32(offset + 4)
    if (type === 0x70485973 || type === 0x49444154) break
    offset += data.getUint32(offset) + 12
  }
  const chunk = new DataView(new ArrayBuffer(21))
  chunk.setUint32(0, 9)
  chunk.setUint32(4, 0x70485973)
  chunk.setUint32(8, Math.round(dpi / 0.0254))
  chunk.setUint32(12, Math.round(dpi / 0.0254))
  chunk.setUint8(16, 1)
  let crc = -1
  for (let i = 4; i < 17; i++) {
    crc ^= chunk.getUint8(i)
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  chunk.setUint32(17, ~crc)
  const skip = data.getUint32(offset + 4) === 0x70485973 ? 21 : 0
  return new Blob([blob.slice(0, offset), chunk, blob.slice(offset + skip)], { type: 'image/png' })
}
