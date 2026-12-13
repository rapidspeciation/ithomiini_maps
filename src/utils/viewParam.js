// Shared links reopen the table or sequencing tracker.
// The map is the default and leaves no parameter.

/** The query string `search` with the view parameter set for `view` ('map', 'table' or 'sequencing'), other parameters kept. */
export function searchWithView(search, view) {
  const params = new URLSearchParams(search)
  if (view === 'table' || view === 'sequencing') params.set('view', view)
  else params.delete('view')
  const query = params.toString()
  return query ? `?${query}` : ''
}
