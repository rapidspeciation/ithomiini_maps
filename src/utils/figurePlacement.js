const overlapArea = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

function touches({ x, y, radius }, box) {
  const dx = x - Math.max(box.x, Math.min(x, box.x + box.width))
  const dy = y - Math.max(box.y, Math.min(y, box.y + box.height))
  return dx * dx + dy * dy < radius * radius
}

/**
 * What the legend boxes hide: drawn markers (`sites`) and their records, and predicted habitat as area weighted by
 * suitability. Overlap with another reserved element counts as fully suitable habitat.
 */
export function legendCover(boxes, { markers, reserved = [], suitability = () => 0, step = 8 }) {
  const covered = markers.filter(marker => boxes.some(box => touches(marker, box)))
  let habitat = 0
  for (const box of boxes) {
    for (let x = box.x + step / 2; x < box.x + box.width; x += step) {
      for (let y = box.y + step / 2; y < box.y + box.height; y += step) habitat += suitability(x, y) * step * step
    }
    for (const other of reserved) habitat += overlapArea(box, other)
  }
  return { sites: covered.length, records: covered.reduce((sum, marker) => sum + marker.records.length, 0), habitat }
}

/** Whether any two elements of the figure lie on top of each other. */
export const anyOverlap = boxes => boxes.some((box, i) => boxes.slice(i + 1).some(other => overlapArea(box, other) > 1))

/**
 * Padding that leaves a free column of `column` pixels beside the records, where the legend goes. `gaps` is
 * the free width now on each side. Null when a side is wide enough already.
 */
export function legendColumn(gaps, column, pad) {
  if (Math.max(gaps.left, gaps.right) >= column) return null
  const side = gaps.right > gaps.left + 1 ? 'right' : 'left'
  const other = side === 'left' ? 'right' : 'left'
  return { [side]: column, [other]: Math.max(pad, gaps.left + gaps.right - column) }
}

/** Smaller is better, most important first; `cut` is 1 when rows are missing or elements overlap. */
export function coversLess(a, b) {
  const key = ['cut', 'sites', 'records', 'habitat'].find(name => a[name] !== b[name])
  return Boolean(key) && a[key] < b[key]
}
