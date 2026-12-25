"""Small TopoJSON writer and reader (standard library only) for the offline basemaps.

Borders two polygons share are stored once. Coordinates are kept on a fixed grid of `scale` degrees.
"""
from __future__ import annotations


def _rings(polygons, scale):
    """Integer rings without repeated points; a polygon whose outer ring collapses is dropped."""
    out = []
    for polygon in polygons:
        kept = []
        for ring in polygon:
            points = []
            for x, y, *_ in ring:
                point = (round(x / scale), round(y / scale))
                if not points or points[-1] != point:
                    points.append(point)
            if len(points) > 1 and points[0] == points[-1]:
                points.pop()
            if len(points) >= 3:
                kept.append(points)
            elif not kept:
                break
        if kept:
            out.append(kept)
    return out


def _junctions(rings) -> set:
    """Points where a border starts or stops being shared: their neighbours differ between rings."""
    neighbours, junctions = {}, set()
    for ring in rings:
        for i, point in enumerate(ring):
            pair = frozenset((ring[i - 1], ring[(i + 1) % len(ring)]))
            if neighbours.setdefault(point, pair) != pair:
                junctions.add(point)
    return junctions


def build_topology(objects: dict[str, list[dict]], *, scale: float) -> dict:
    """`objects` maps a layer name to GeoJSON features (Polygon, MultiPolygon, LineString or Point)."""
    prepared, every_ring = {}, []
    for name, features in objects.items():
        prepared[name] = []
        for feature in features:
            geometry = feature["geometry"]
            kind, coordinates = geometry["type"], geometry["coordinates"]
            if kind in ("Polygon", "MultiPolygon"):
                coordinates = _rings([coordinates] if kind == "Polygon" else coordinates, scale)
                every_ring += [ring for polygon in coordinates for ring in polygon]
            prepared[name].append((kind, coordinates, feature))
    junctions = _junctions(every_ring)
    arcs, known = [], {}

    def arc_index(points) -> int:
        points = tuple(points)
        if points in known:
            return known[points]
        if points[::-1] in known:
            return ~known[points[::-1]]
        known[points] = len(arcs)
        x = y = 0
        deltas = []
        for px, py in points:
            deltas.append([px - x, py - y])
            x, y = px, py
        arcs.append(deltas)
        return known[points]

    def ring_arcs(ring) -> list[int]:
        cuts = [i for i, point in enumerate(ring) if point in junctions]
        start = cuts[0] if cuts else ring.index(min(ring))
        closed = ring[start:] + ring[:start + 1]
        ends = [i - start for i in cuts[1:]] + [len(ring)]
        out, previous = [], 0
        for end in ends:
            out.append(arc_index(closed[previous:end + 1]))
            previous = end
        return out

    layers = {}
    for name, features in prepared.items():
        geometries = []
        for kind, coordinates, feature in features:
            geometry = {"type": kind, "properties": feature.get("properties") or {}}
            if feature.get("id") is not None:
                geometry["id"] = feature["id"]
            if kind == "Point":
                geometry["coordinates"] = [round(value / scale) for value in coordinates]
            elif kind == "LineString":
                geometry["arcs"] = [arc_index([(round(x / scale), round(y / scale)) for x, y in coordinates])]
            elif coordinates:
                polygons = [[ring_arcs(ring) for ring in polygon] for polygon in coordinates]
                geometry["type"] = "Polygon" if len(polygons) == 1 else "MultiPolygon"
                geometry["arcs"] = polygons[0] if len(polygons) == 1 else polygons
            else:
                continue
            geometries.append(geometry)
        layers[name] = {"type": "GeometryCollection", "geometries": geometries}
    return {"type": "Topology", "transform": {"scale": [scale, scale], "translate": [0, 0]},
            "objects": layers, "arcs": arcs}


def topology_features(topology: dict, name: str) -> list[dict]:
    """One layer as GeoJSON features. Raises when an arc is missing or a ring does not close."""
    (sx, sy), (tx, ty) = topology["transform"]["scale"], topology["transform"]["translate"]
    cache = {}

    def arc(index):
        if index not in cache:
            x = y = 0
            points = []
            for dx, dy in topology["arcs"][~index if index < 0 else index]:
                x, y = x + dx, y + dy
                points.append((x, y))
            cache[index] = points[::-1] if index < 0 else points
        return cache[index]

    def line(indexes, closed):
        points = []
        for index in indexes:
            part = arc(index)
            if points and points[-1] != part[0]:
                raise ValueError(f"Broken arcs in layer {name}")
            points += part[1:] if points else part
        if closed and (len(points) < 4 or points[0] != points[-1]):
            raise ValueError(f"Open ring in layer {name}")
        return [[round(x * sx + tx, 6), round(y * sy + ty, 6)] for x, y in points]

    def polygon(rings):
        return [line(ring, True) for ring in rings]

    read = {
        "Point": lambda g: [round(g["coordinates"][0] * sx + tx, 6), round(g["coordinates"][1] * sy + ty, 6)],
        "LineString": lambda g: line(g["arcs"], False),
        "Polygon": lambda g: polygon(g["arcs"]),
        "MultiPolygon": lambda g: [polygon(rings) for rings in g["arcs"]],
    }
    return [{"type": "Feature", "properties": g.get("properties", {}),
             "geometry": {"type": g["type"], "coordinates": read[g["type"]](g)}}
            for g in topology["objects"][name]["geometries"]]
