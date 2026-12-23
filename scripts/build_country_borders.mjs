#!/usr/bin/env node
// World country outlines for the map's Country Borders layer, served with the app.
//
// Input: Natural Earth 1:50m admin 0 countries (public domain), e.g.
//   https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson
// Usage: node scripts/build_country_borders.mjs <ne_50m_admin_0_countries.geojson> public/geo/countries.json
//
// Two decimals (about 1 km) are finer than a 1:50m outline. Neighbours round the same way, so they keep
// sharing their border exactly, which is how a figure finds it (sharedBorders in useCountryBoundaries.js).

import { readFileSync, writeFileSync } from 'node:fs'

const [input, output] = process.argv.slice(2)
if (!input || !output) {
  console.error('Usage: node scripts/build_country_borders.mjs <ne_50m_admin_0_countries.geojson> <output.json>')
  process.exit(1)
}

const ringOf = ring => {
  const out = []
  for (const position of ring) {
    const point = position.slice(0, 2).map(value => Number(value.toFixed(2)))
    if (String(out.at(-1)) !== String(point)) out.push(point)
  }
  return out.length >= 4 ? out : null
}

const { features } = JSON.parse(readFileSync(input, 'utf8'))
const countries = features.map(({ geometry }) => {
  const polygons = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates)
    .map(polygon => polygon.map(ringOf).filter(Boolean)).filter(polygon => polygon.length)
  return { type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: polygons } }
}).filter(({ geometry }) => geometry.coordinates.length)

writeFileSync(output, JSON.stringify({
  type: 'FeatureCollection',
  source: 'Natural Earth 1:50m Admin 0 countries (public domain), https://www.naturalearthdata.com/',
  features: countries,
}))
console.log(`${countries.length} countries -> ${output}`)
