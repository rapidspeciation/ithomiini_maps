// Normalize once per active filter, before walking large record sets.
export const filterText = value => String(value ?? '').trim().toLowerCase()

export function matchesColumn(value, query, exact = false) {
  const text = String(value ?? '').toLowerCase()
  return exact ? text === query : text.includes(query)
}

export function activeColumnFilters(filters, skip = []) {
  return Object.entries(filters)
    .filter(([key]) => !skip.includes(key))
    .map(([key, value]) => [key, filterText(value)])
    .filter(([, query]) => query)
}
