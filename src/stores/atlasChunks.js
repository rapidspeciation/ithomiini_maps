import { isWbinRow } from '../utils/wbinDecode'
import { createRecordReader, installedProviders, readInstalled, summarizeCoverage } from './recordFiles'

// Keep one flight per chunk. A rapid toggle can invalidate a response even
// after its body has been read, so check identity again before publishing.
// `installed` returns the files of the installed offline packs, used only for a chunk that cannot be fetched.
// `onCoverage` hears which regions the shown records are limited to (none when every chunk is complete).
export function createChunkLoader({ normalize, publish, loading, loaded, progress, failedChunks, onStart, onError,
  readRecords = createRecordReader(), installed = () => [], onCoverage = () => {} }) {
  const chunks = new Map()
  let generation = 0
  let selection = null
  let settled

  return function sync(manifest, sources, tribes, { again = false } = {}) {
    const key = JSON.stringify([sources, tribes])
    // `again` asks once more for the parts that came from a region's pack.
    if (selection === key && !again) return settled
    failedChunks.clear()
    selection = key
    const current = ++generation
    const active = new Set(sources)
    const includes = tribe => !tribes.length || tribes.includes(tribe)
    const wanted = manifest.chunks.filter(c => active.has(c.source) && includes(c.tribe))
    for (const [source, info] of Object.entries(manifest.sources)) {
      if (!info.default && info.file && active.has(source) && includes('Ithomiini')) {
        wanted.push({ source, id: source, path: info.compact_path || info.file, count: info.records })
      }
    }

    const ids = new Set(wanted.map(c => c.id))
    let evicted = false
    for (const [id, entry] of chunks) {
      // A chunk served from a region's pack is asked for again, in case the full one can be fetched now.
      if (ids.has(id) && !entry.coverage) continue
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
    const refresh = () => {
      const shown = [...groups.values()].filter(complete).flat()
      const entries = shown.map(c => chunks.get(c.id))
      onCoverage(summarizeCoverage(entries.map(entry => entry.coverage).filter(Boolean),
        shown.map(({ tribe = 'Ithomiini', source }) => ({ tribe, source }))))
      publish(entries.flatMap(entry => entry.rows))
    }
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
      const { signal } = entry.controller
      let rows
      let coverage = null
      try {
        rows = await readRecords(c, signal)
      } catch (error) {
        for (const file of signal.aborted ? [] : installedProviders(c, installed())) {
          try {
            ({ rows, coverage } = await readInstalled(c, file, signal))
            break
          } catch (packError) {
            if (signal.aborted) break
            onError(packError)
          }
        }
        if (!rows) throw error
      }
      if (chunks.get(c.id) !== entry) return
      // Compact records are normalized once per table, when it is opened.
      if (!isWbinRow(rows[0])) for (const row of rows) normalize(row, c.source)
      Object.assign(entry, { rows, coverage })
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
