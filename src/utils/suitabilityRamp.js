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

/**
 * What a raster cell stands for. The core is the 3-degree accessible area each model was trained in. Outside it a
 * climate is analogous when it resembles that area, and novel when MESS < 0 or its Mahalanobis distance is above
 * the 99.9th percentile of the training area.
 */
export const SDM_ZONE = { NODATA: 0, CORE: 1, ANALOG: 2, NOVEL: 3 }
// Opacity of analogous climate relative to the core, so the edge of the 3-degree range shows.
export const ANALOG_OPACITY = 0.55

// Neutral greys that belong to neither ramp: [r, g, b, alpha 0..1].
const NOVEL_COLORS = {
  light: { line: [71, 85, 105, 0.8], tint: [148, 163, 184, 0.22] },
  dark: { line: [203, 213, 225, 0.7], tint: [148, 163, 184, 0.2] },
}
// In raster cells (0.05 degrees). Lines two cells wide survive the downscaling of a continental view.
const HATCH_PERIOD = 12
const HATCH_WIDTH = 2

/**
 * Hatch of a species' novel climate: a cross alone, or '/' for species 1 and '\\' for species 2 when two are drawn,
 * so each stays readable and land novel to both shows the cross.
 */
export const novelHatch = (speciesIndex, speciesCount) => (speciesCount < 2 ? 'x' : speciesIndex ? '\\' : '/')

/** Grey hatch of novel climate at column x, row y (rows run down). It carries no suitability. */
export function novelClimateColor(x, y, dark = false, hatch = 'x') {
  const { line, tint } = NOVEL_COLORS[tone(dark)]
  const down = (((x - y) % HATCH_PERIOD) + HATCH_PERIOD) % HATCH_PERIOD
  const slash = hatch !== '\\' && (x + y) % HATCH_PERIOD < HATCH_WIDTH
  const backslash = hatch !== '/' && down < HATCH_WIDTH
  return slash || backslash ? line : tint
}

/** [r, g, b, alpha 0..1] of a raster cell, before the layer opacity. */
export function zoneColor(ramp, value, zone, x, y, dark = false, hatch = 'x') {
  if (zone === SDM_ZONE.NODATA) return [0, 0, 0, 0]
  if (zone === SDM_ZONE.NOVEL) return novelClimateColor(x, y, dark, hatch)
  const [r, g, b, alpha] = suitabilityColor(ramp, value, dark)
  return [r, g, b, zone === SDM_ZONE.ANALOG ? alpha * ANALOG_OPACITY : alpha]
}

/** Opaque key colours of the three zones as seen on land; core and analog have one colour per species. */
export function zoneKeyColors(speciesCount, { dark = false, opacity = 1 } = {}) {
  const css = rgb => `rgb(${rgb.join(',')})`
  const ramps = SUITABILITY_RAMPS.slice(0, speciesCount)
  const onLand = ([r, g, b, alpha]) =>
    css([r, g, b].map((c, k) => Math.round(c * alpha * opacity + LAND[tone(dark)][k] * (1 - alpha * opacity))))
  const { line, tint } = NOVEL_COLORS[tone(dark)]
  return {
    core: ramps.map(ramp => css(compositedColor(ramp, 0.6, { dark, opacity }))),
    analog: ramps.map(ramp => css(compositedColor(ramp, 0.6, { dark, opacity: opacity * ANALOG_OPACITY }))),
    novel: { line: onLand(line), tint: onLand(tint) },
  }
}

/** Hover text of a cell. Novel climate shows no percentage: the model has nothing comparable to learn from there. */
export function suitabilityLabel({ value, zone }) {
  if (zone === SDM_ZONE.NOVEL) return 'Novel climate (extrapolation)'
  const percent = `${(value * 100).toFixed(0)}%`
  return zone === SDM_ZONE.ANALOG ? `${percent} (outside 3\u00b0 range)` : percent
}
