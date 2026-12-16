// Pure interaction-state rules for Gallery Panzoom framing.
// Preserves native one-finger vertical phone scrolling and a clickable zoom-in
// cursor at neutral (1x) and automatic "Zoom to wings" framing, switching to
// grab/free-touch panning only once the user manually zooms beyond the base frame.

export const SCALE_EPSILON = 0.05

/**
 * Determine Panzoom options for a photo at `scale` relative to its automatic
 * `baseScale` (1 when unframed, or the wing-crop scale when "Zoom to wings" is ON).
 */
export function panzoomInteractionMode(scale, baseScale = 1) {
  const base = Number.isFinite(baseScale) && baseScale > 1 ? baseScale : 1
  const current = Number.isFinite(scale) ? scale : 1
  if (current > base + SCALE_EPSILON) {
    return { disablePan: false, touchAction: 'none', cursor: 'grab', zoomedBeyondBase: true }
  }
  if (current > 1 + SCALE_EPSILON) {
    // Automatic wing-frame zoom: desktop mouse drag can pan, while touch keeps
    // native vertical scroll (touchAction: 'pan-y') and pointer looks clickable.
    return { disablePan: false, touchAction: 'pan-y', cursor: 'zoom-in', zoomedBeyondBase: false }
  }
  return { disablePan: true, touchAction: 'pan-y', cursor: 'zoom-in', zoomedBeyondBase: false }
}

/**
 * Decide whether Panzoom should capture a pointerdown event.
 * At neutral or automatic wing-frame zoom, single-finger touch gestures are left
 * to the browser so vertical page scrolling works smoothly on phones.
 */
export function shouldPanzoomCapturePointer({ pointerType, scale, baseScale = 1, activeTouchCount = 1 }) {
  if (pointerType !== 'touch') return true
  const { zoomedBeyondBase } = panzoomInteractionMode(scale, baseScale)
  return zoomedBeyondBase || activeTouchCount >= 2
}
