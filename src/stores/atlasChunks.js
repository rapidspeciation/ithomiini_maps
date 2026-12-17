// Keep one flight per chunk. A rapid toggle can invalidate a response even
// after its body has been read, so check identity again before publishing.
export function createChunkLoader({ normalize, publish, loading, loaded, progress, failedChunks, onStart, onError }) {
  const chunks = new Map()
  let generation = 0
  let selection = null
  let settled

  return function sync(manifest, sources, tribes) {
    const key = JSON.stringify([sources, tribes])
    if (selection === key) return settled
    failedChunks.clear()
    selection = key
    const current = ++generation
    const active = new Set(sources)
    const includes = tribe => !tribes.length || tribes.includes(tribe)
    const wanted = manifest.chunks.filter(c => active.has(c.source) && includes(c.tribe))
    for (const [source, info] of Object.entries(manifest.sources)) {
      if (!info.default && info.file && active.has(source) && includes('Ithomiini')) {
        wanted.push({ source, id: source, path: info.file, count: info.records })
      }
    }

    const ids = new Set(wanted.map(c => c.id))
    let evicted = false
    for (const [id, entry] of chunks) {
      if (ids.has(id)) continue
      entry.controller.abort()
      chunks.delete(id)
      evicted = true
    }

    const groups = new Map()
    for (const c of wanted) {
      if (!groups.has(c.source)) groups.set(c.source, [])
      groups.get(c.source).push(c)
    }

    // Keep a single publication per selection. Never expose a partial group,
    // including when rows are evicted during a rapid change of selection.
    const complete = group => group.every(c => chunks.get(c.id)?.rows)
    const refresh = () => publish([...groups.values()].filter(complete)
      .flatMap(group => group.flatMap(c => chunks.get(c.id).rows)))
    const pending = wanted.filter(c => !chunks.get(c.id)?.rows)
    onStart(pending)
    loading.clear()
    for (const name of Object.keys(progress)) delete progress[name]
    for (const source of loaded) if (!manifest.sources[source]?.default) loaded.delete(source)
    const update = source => {
      const group = groups.get(source)
      progress[source] = group.filter(c => chunks.get(c.id)?.rows).length / group.length
    }
    for (const source of groups.keys()) {
      loading.add(source)
      update(source)
    }
    if (evicted) refresh()

    async function read(c, entry) {
      const response = await fetch(`${import.meta.env.BASE_URL}data/${c.path}`, {
        signal: entry.controller.signal,
      })
      if (!response.ok) throw new Error(`${c.path} returned ${response.status}`)
      const rows = await response.json()
      if (chunks.get(c.id) !== entry) return
      if (!Array.isArray(rows) || rows.length !== c.count) throw new Error(`Incomplete ${c.path}`)
      for (const row of rows) {
        if ((c.tribe && row.tribe !== c.tribe) || (row.source && row.source !== c.source)) {
          throw new Error(`Unexpected classification in ${c.path}`)
        }
        normalize(row, c.source)
      }
      entry.rows = rows
    }

    settled = Promise.all(wanted.map(async c => {
      let entry = chunks.get(c.id)
      if (!entry) {
        entry = { controller: new AbortController() }
        chunks.set(c.id, entry)
        entry.promise = read(c, entry)
      }
      try {
        await entry.promise
      } catch (error) {
        if (current !== generation) return
        chunks.delete(c.id)
        failedChunks.set(c.id, c.source)
        onError(error)
      }
      if (current === generation) update(c.source)
    })).then(() => {
      if (generation !== current) return
      refresh()
      for (const [source, group] of groups) {
        if (complete(group)) loaded.add(source)
        delete progress[source]
      }
      loading.clear()
      if (failedChunks.size) selection = null
    })
    return settled
  }
}
