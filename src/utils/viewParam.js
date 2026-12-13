// Shared links reopen the selected view.
// The map is the default and leaves no parameter.

export function linkedView(view) {
  if (view === 'coverage') return 'sequencing'
  return ['table', 'sequencing', 'reports'].includes(view) ? view : 'map'
}

export function searchWithView(search, view) {
  const params = new URLSearchParams(search)
  const canonical = linkedView(view)
  if (canonical !== 'map') params.set('view', canonical)
  else params.delete('view')
  const query = params.toString()
  return query ? `?${query}` : ''
}
