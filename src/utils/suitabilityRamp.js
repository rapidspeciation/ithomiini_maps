/**
 * The one definition of how SDM habitat suitability is coloured: map raster, sidebar key and figure colorbar.
 */
// Values below this are transparent on the map. It is a display cut, not a presence threshold.
export const SUITABILITY_MIN = 0.05
// Opacity fades in up to this value, so faint predictions have no hard edge against the basemap.
export const SUITABILITY_FADE_END = 0.3
// Species 1 is orange and species 2 blue: a colourblind-safe pair (Wong 2011, Nature Methods).
export const SUITABILITY_RAMPS = ['warm', 'cool']

// Single-hue ramps that move steadily away from the basemap's land colour: darker on light land, brighter on dark.
export const RAMP_STOPS = {
  light: {
    warm: [[0, [255, 245, 224]], [0.3, [253, 192, 134]], [0.6, [230, 140, 0]], [1, [140, 60, 0]]],
    cool: [[0, [222, 235, 247]], [0.3, [140, 190, 224]], [0.6, [0, 114, 178]], [1, [8, 48, 107]]],
  },
  dark: {
    warm: [[0, [70, 34, 10]], [0.3, [150, 72, 12]], [0.6, [236, 138, 32]], [1, [255, 236, 184]]],
    cool: [[0, [12, 38, 72]], [0.3, [24, 92, 152]], [0.6, [78, 168, 224]], [1, [214, 241, 255]]],
  },
}

// Land colours of the paired basemaps (Carto Positron and Dark Matter).
const LAND = { light: [250, 250, 248], dark: [14, 14, 14] }

const tone = dark => (dark ? 'dark' : 'light')

/** [r, g, b, alpha 0..1] of a suitability value, before the layer opacity. */
export function suitabilityColor(ramp, value, dark = false) {
  if (!(value >= SUITABILITY_MIN)) return [0, 0, 0, 0]
  const stops = RAMP_STOPS[tone(dark)][ramp]
  const v = Math.min(1, value)
  const i = Math.max(1, stops.findIndex(([at]) => v <= at))
  const [t0, c0] = stops[i - 1]
  const [t1, c1] = stops[i]
  const t = (v - t0) / (t1 - t0)
  const alpha = v < SUITABILITY_FADE_END
    ? 0.35 + 0.65 * (v - SUITABILITY_MIN) / (SUITABILITY_FADE_END - SUITABILITY_MIN)
    : 1
  return [...c0.map((c, k) => Math.round(c + (c1[k] - c) * t)), alpha]
}

/** The colour the reader sees on land: ramp, fade and layer opacity over the basemap. */
export function compositedColor(ramp, value, { dark = false, opacity = 1 } = {}) {
  const [r, g, b, alpha] = suitabilityColor(ramp, value, dark)
  const a = alpha * opacity
  return [r, g, b].map((c, k) => Math.round(c * a + LAND[tone(dark)][k] * (1 - a)))
}

/** Opaque colorbar stops from 0 to 1, with the hard step where the map starts drawing. */
export function colorbarStops(ramp, options) {
  const stop = (offset, value) => ({ offset, color: `rgb(${compositedColor(ramp, value, options).join(',')})` })
  const stops = [stop(0, 0), stop(SUITABILITY_MIN, 0)]
  // The fade makes the visible colour curved between ramp stops, so sample it.
  for (let i = 1; i <= 20; i++) stops.push(stop(i / 20, i / 20))
  return stops
}

export function colorbarGradient(ramp, options) {
  return `linear-gradient(to right, ${colorbarStops(ramp, options).map(s => `${s.color} ${s.offset * 100}%`).join(', ')})`
}
