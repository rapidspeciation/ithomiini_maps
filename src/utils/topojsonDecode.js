// A small TopoJSON reader for the offline basemaps: https://github.com/topojson/topojson-specification

/** Every arc in map coordinates. A quantized topology stores each arc as steps from the point before. */
function decodeArcs({ arcs, transform }) {
  if (!transform) return arcs
  const { scale: [kx, ky], translate: [dx, dy] } = transform
  return arcs.map(arc => {
    let x = 0
    let y = 0
    return arc.map(([stepX, stepY]) => [(x += stepX) * kx + dx, (y += stepY) * ky + dy])
  })
}

function geometryReader(topology) {
  const arcs = decodeArcs(topology)
  const { transform } = topology
  const point = ([x, y]) => (transform
    ? [x * transform.scale[0] + transform.translate[0], y * transform.scale[1] + transform.translate[1]] : [x, y])
  // ~i means arc i backwards. Consecutive arcs share the point where they meet.
  const line = indexes => {
    const out = []
    for (const index of indexes) {
      const arc = index < 0 ? arcs[~index].slice().reverse() : arcs[index]
      for (let i = out.length ? 1 : 0; i < arc.length; i++) out.push(arc[i])
    }
    return out
  }
  const ring = indexes => {
    const out = line(indexes)
    // A ring needs four points, also when quantization merged some of them.
    while (out.length && out.length < 4) out.push(out[0])
    return out
  }
  const polygon = rings => rings.map(ring)
  const readers = {
    Point: g => point(g.coordinates),
    MultiPoint: g => g.coordinates.map(point),
    LineString: g => line(g.arcs),
    MultiLineString: g => g.arcs.map(line),
    Polygon: g => polygon(g.arcs),
    MultiPolygon: g => g.arcs.map(polygon),
  }
  return function read(geometry) {
    if (geometry.type === 'GeometryCollection') return { type: geometry.type, geometries: geometry.geometries.map(read) }
    if (geometry.type === null) return null
    const reader = readers[geometry.type]
    if (!reader) throw new Error(`Unknown TopoJSON geometry: ${geometry.type}`)
    return { type: geometry.type, coordinates: reader(geometry) }
  }
}

/**
 * One object of a topology as a GeoJSON FeatureCollection.
 * @param {object} topology
 * @param {string} name key of `topology.objects`
 */
export function topojsonFeatures(topology, name) {
  if (topology?.type !== 'Topology') throw new Error('Not a TopoJSON topology')
  const object = topology.objects?.[name]
  if (!object) throw new Error(`The topology has no "${name}"`)
  const read = geometryReader(topology)
  const members = object.type === 'GeometryCollection' ? object.geometries : [object]
  return {
    type: 'FeatureCollection',
    features: members.map(member => ({
      type: 'Feature',
      ...(member.id !== undefined && { id: member.id }),
      properties: member.properties || {},
      geometry: read(member),
    })),
  }
}
