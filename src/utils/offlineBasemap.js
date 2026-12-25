// The map without a connection: land and borders from the files the app keeps on the device
// (scripts/build_compact_data.py), drawn by two inline MapLibre styles. No tiles, sprites or glyph files.
import { fetchLocal } from './connectivity'
import { readGzipJson } from './gzipPayload'
import { topojsonFeatures } from './topojsonDecode'

const PROTOCOL = 'atlas-offline'
const BASE = import.meta.env?.BASE_URL || '/'
const EMPTY = { type: 'FeatureCollection', features: [] }

let manifest = null
const topologies = new Map() // url -> decoded file

async function currentUrl(name) {
  manifest ??= fetchLocal(`${BASE}data/data_manifest.json`)
    .then(response => {
      if (!response.ok) throw new Error(`data_manifest.json returned ${response.status}`)
      return response.json()
    })
    .catch(error => { manifest = null; throw error })
  const path = (await manifest).basemaps?.[name]?.path
  if (!path) throw new Error(`This build has no ${name}`)
  return path
}

function readTopology(url) {
  if (!topologies.has(url)) {
    topologies.set(url, (async () => {
      const response = await fetchLocal(BASE + url, { what: 'The offline map' })
      if (!response.ok) throw new Error(`${url} returned ${response.status}`)
      return readGzipJson(await response.arrayBuffer())
    })().catch(error => { topologies.delete(url); throw error }))
  }
  return topologies.get(url)
}

const polygonsOf = ({ geometry }) => (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates)

/** West, south, east, north of one polygon. */
function bounds([outer]) {
  const box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of outer) {
    box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y)
    box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y)
  }
  return box
}

const boxArea = ([west, south, east, north]) => Math.max(0, east - west) * Math.max(0, north - south)
/** Shared part of two boxes, 0 to 1. */
function overlap(a, b) {
  const shared = Math.min(a[2], b[2]) <= Math.max(a[0], b[0]) || Math.min(a[3], b[3]) <= Math.max(a[1], b[1]) ? 0
    : boxArea([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])])
  return shared && shared / (boxArea(a) + boxArea(b) - shared)
}

/**
 * The land of the world file that the finer Americas file does not have, so no coast is drawn twice. The two files share
 * no country codes and divide some countries differently (French Guiana is part of France in one), so land is matched
 * polygon by polygon. In the current files the same land overlaps by 0.65 or more, and any other pair by 0.13 or less.
 */
export function outsideAmericas(world, americas) {
  const known = americas.features.flatMap(polygonsOf).map(bounds)
  const isNew = polygon => {
    const box = bounds(polygon)
    return !known.some(other => overlap(box, other) > 0.4)
  }
  return { ...world, features: world.features.flatMap(feature => {
    const all = polygonsOf(feature)
    const kept = all.filter(isNew)
    if (kept.length === all.length) return [feature]
    return kept.length ? [{ ...feature, geometry: { type: 'MultiPolygon', coordinates: kept } }] : []
  }) }
}

export const loadAmericas = async () => topojsonFeatures(await readTopology(await currentUrl('americas_offline')), 'countries')
const loadWorld = async () => topojsonFeatures(await readTopology(await currentUrl('world_offline')), 'countries')

/** Every country's outline, for the borders overlay when its own file cannot be fetched. */
export async function loadOfflineCountries() {
  const [americas, world] = await Promise.all([loadAmericas(), loadWorld()])
  return { type: 'FeatureCollection', features: [...outsideAmericas(world, americas).features, ...americas.features] }
}

// --- the detail that comes with the basemap pack ---
let detailUrl = null
async function loadDetail(name) {
  if (!detailUrl) return EMPTY
  // The installed file first: after a deploy, or offline, it is the one on this device.
  const topology = await readTopology(detailUrl).catch(async () => readTopology(await currentUrl('neotropics_relief')))
  return topojsonFeatures(topology, name)
}

const SOURCES = {
  land: loadOfflineCountries,
  grid: () => loadDetail('graticule'),
  names: () => loadDetail('country_labels'),
}

/** Teaches MapLibre to read the `atlas-offline://` sources of the styles below. */
export function registerOfflineProtocol(maplibregl) {
  maplibregl.addProtocol?.(PROTOCOL, async ({ url }) => ({ data: await SOURCES[url.slice(PROTOCOL.length + 3)]() }))
}

/** Takes the url of the basemap pack's file on this device, or null, and redraws its detail if the map shows an offline style. */
export function setOfflineDetail(url, map) {
  if (detailUrl === url) return
  detailUrl = url
  for (const name of ['grid', 'names']) map?.getSource?.(`offline-${name}`)?.setData(`${PROTOCOL}://${name}`)
}

const PALETTES = {
  light: { sea: '#cfe0e6', land: '#f6f5ef', border: '#9aa9a4', coast: '#7f9a9f', grid: '#8fb0ba', text: '#3f4f55', halo: '#f6f5ef' },
  dark: { sea: '#111a28', land: '#26313d', border: '#55697a', coast: '#6b8596', grid: '#2f4356', text: '#c3d0d8', halo: '#18212c' },
}

function buildStyle(name, theme) {
  const colour = PALETTES[theme]
  const source = key => ({ type: 'geojson', data: `${PROTOCOL}://${key}` })
  return {
    version: 8,
    name,
    sources: {
      'offline-land': { ...source('land'), attribution: 'Natural Earth', tolerance: 0.2 },
      'offline-grid': source('grid'),
      'offline-names': source('names'),
    },
    layers: [
      { id: 'offline-sea', type: 'background', paint: { 'background-color': colour.sea } },
      // The dark or light rim of the coast; the land covers its inner half.
      { id: 'offline-coast', type: 'line', source: 'offline-land', layout: { 'line-join': 'round' },
        paint: { 'line-color': colour.coast, 'line-width': ['interpolate', ['linear'], ['zoom'], 2, 1.4, 8, 3.2] } },
      { id: 'offline-land', type: 'fill', source: 'offline-land', paint: { 'fill-color': colour.land, 'fill-antialias': false } },
      { id: 'offline-borders', type: 'line', source: 'offline-land', layout: { 'line-join': 'round' },
        paint: { 'line-color': colour.border, 'line-width': ['interpolate', ['linear'], ['zoom'], 2, 0.5, 6, 1, 10, 1.6] } },
      { id: 'offline-grid', type: 'line', source: 'offline-grid',
        filter: ['any', ['==', ['get', 'step'], 10], ['>=', ['zoom'], 5]],
        paint: { 'line-color': colour.grid, 'line-width': 0.7, 'line-opacity': 0.55, 'line-dasharray': [4, 4] } },
      { id: 'offline-names', type: 'symbol', source: 'offline-names',
        layout: {
          'text-field': ['get', 'name'], 'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'], 'text-max-width': 7,
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 11, 7, 16], 'symbol-sort-key': ['-', 0, ['get', 'area_deg2']],
        },
        paint: { 'text-color': colour.text, 'text-halo-color': colour.halo, 'text-halo-width': 1.4 } },
    ],
  }
}

export const OFFLINE_STYLES = {
  'offline-light': buildStyle('Offline Atlas Light', 'light'),
  'offline-dark': buildStyle('Offline Atlas Dark', 'dark'),
}
