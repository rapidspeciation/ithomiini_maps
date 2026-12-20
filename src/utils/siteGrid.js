/**
 * Configurable latitude-corrected geodesic grid binning for map site markers.
 * Pure leaf module (zero internal imports) re-exported by `sites.js`.
 */

export const SITE_GRID_OPTIONS = Object.freeze([
  Object.freeze({ value: 0, label: 'Exact', param: 'exact', desc: 'Original coordinates (~1 m)' }),
  Object.freeze({ value: 1, label: '1 km', param: '1', desc: '1 km grid (default)' }),
  Object.freeze({ value: 2.5, label: '2.5 km', param: '2.5', desc: '2.5 km grid' }),
  Object.freeze({ value: 10, label: '10 km', param: '10', desc: '10 km grid' }),
])

export const DEFAULT_SITE_GRID_KM = 1

const KM_PER_DEG_LAT = 111.32

function fmt5(value) {
  const formatted = value.toFixed(5)
  return formatted === '-0.00000' ? '0.00000' : formatted
}

/**
 * Fast O(1) per-point latitude-corrected grid key.
 * - `gridKm === 0` (`Exact`): 5-decimal coordinate key (~1.1 m).
 * - `gridKm > 0`: equal-width (~gridKm × gridKm) cell using `cos(centerLat)`.
 */
export function siteKeyFor([lng, lat], gridKm = DEFAULT_SITE_GRID_KM) {
  const size = Number.isFinite(gridKm) && gridKm > 0 ? gridKm : 0
  if (size === 0) {
    return `exact:${fmt5(lat)},${fmt5(lng)}`
  }
  const dLat = size / KM_PER_DEG_LAT
  const row = Math.floor(lat / dLat)
  const centerLat = (row + 0.5) * dLat
  const cosLat = Math.max(0.15, Math.cos((centerLat * Math.PI) / 180))
  const dLng = size / (KM_PER_DEG_LAT * cosLat)
  const col = Math.floor(lng / dLng)
  return `g:${size}:${row}:${col}`
}

/** Parse a `grid` URL param (`exact`, `1`, `2.5`, `10`) to its numeric gridKm, or null if invalid. */
export function parseSiteGridParam(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  const match = SITE_GRID_OPTIONS.find(opt => opt.param === normalized)
  return match ? match.value : null
}

/** Coerce a stored or user-provided grid value to one of the valid presets, falling back to DEFAULT_SITE_GRID_KM. */
export function normalizeSiteGridKm(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_SITE_GRID_KM
  if (typeof value === 'string') {
    const parsed = parseSiteGridParam(value)
    if (parsed !== null) return parsed
  }
  const num = Number(value)
  if (!Number.isFinite(num)) return DEFAULT_SITE_GRID_KM
  const match = SITE_GRID_OPTIONS.find(opt => opt.value === num)
  return match ? match.value : DEFAULT_SITE_GRID_KM
}

/** URL query param token for a gridKm value (`exact`, `1`, `2.5`, `10`). */
export function siteGridParamFor(gridKm) {
  const match = SITE_GRID_OPTIONS.find(opt => opt.value === gridKm)
  return match ? match.param : '1'
}

/** Display label for a gridKm value (`Exact`, `1 km`, `2.5 km`, `10 km`). */
export function siteGridLabelFor(gridKm) {
  const match = SITE_GRID_OPTIONS.find(opt => opt.value === gridKm)
  return match ? match.label : `${gridKm} km`
}
