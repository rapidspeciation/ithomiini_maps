// Search over the guide's names. It runs in the page, so it also works without a connection.

/** Lower case, no accents, punctuation as spaces: "Curaçao" and "curacao" compare equal. */
export const normalizeText = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim()

/** Typing mistakes between two words, two swapped letters counting as one. Stops above `max`. */
export function editDistance(a, b, max = 2) {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  let beforeLast = []
  let last = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, beforeLast[j - 2] + 1)
      row.push(best)
    }
    if (Math.min(...row) > max) return max + 1
    beforeLast = last
    last = row
  }
  return last[b.length]
}
// Short words match exactly or by their beginning only.
const allowedTypos = length => (length >= 7 ? 2 : length >= 4 ? 1 : 0)

const FIELD_COST = { name: 0, synonym: 4, genus: 8, group: 20 }
const term = (label, field) => {
  const text = normalizeText(label)
  return { label, field, text, words: text.split(' ') }
}

/** Each word typed starts a word of the name, in order: "m pol" finds Mechanitis polymnia. */
function wordsInOrder(query, words) {
  let next = 0
  for (const word of words) if (next < query.length && word.startsWith(query[next])) next++
  return next === query.length
}
function directScore(query, queryWords, { text, words }) {
  if (text === query) return 100
  if (text.startsWith(query)) return 90
  if (wordsInOrder(queryWords, words)) return 80
  return query.length >= 3 && text.includes(query) ? 60 : null
}
/** 40 less 5 for each mistake, or null when a word has too many. The last letters may still be missing. */
function fuzzyScore(_query, queryWords, { words }) {
  let mistakes = 0
  let from = 0
  for (const typed of queryWords) {
    const max = allowedTypos(typed.length)
    let best = max + 1
    let at = -1
    for (let i = from; i < words.length; i++) {
      const distance = words[i].startsWith(typed) ? 0
        : Math.min(editDistance(typed, words[i], max), words[i].length > typed.length ? editDistance(typed, words[i].slice(0, typed.length), max) : max + 1)
      if (distance < best) [best, at] = [distance, i]
    }
    if (at < 0) return null
    mistakes += best
    from = at + 1
  }
  return 40 - 5 * mistakes
}

/** `terms(item)` gives [label, field] pairs. The search returns { item, via, fuzzy }: `via` is the old name that matched. */
export function createIndex(items, terms, tieBreak) {
  const index = items.map(item => ({ item, terms: terms(item).filter(([label]) => label).map(pair => term(...pair)) }))
  return rawQuery => {
    const query = normalizeText(rawQuery)
    if (!query) return items.map(item => ({ item, via: null, fuzzy: false }))
    const words = query.split(' ')
    const collect = (score, fuzzy) => {
      const hits = []
      for (const entry of index) {
        let best = null
        for (const candidate of entry.terms) {
          const value = score(query, words, candidate)
          if (value === null) continue
          const total = value - FIELD_COST[candidate.field]
          if (!best || total > best.score) best = { item: entry.item, score: total, fuzzy, via: candidate.field === 'synonym' ? candidate.label : null }
        }
        if (best) hits.push(best)
      }
      return hits.sort((a, b) => b.score - a.score || tieBreak(a.item, b.item))
    }
    // Look-alikes only when nothing matches as typed.
    const direct = collect(directScore, false)
    return direct.length ? direct : collect(fuzzyScore, true)
  }
}

const RANK_ORDER = { genus: 0, family: 1, species: 2 }
export function createGuideSearch(model) {
  const targets = [...model.targets].sort((a, b) => RANK_ORDER[a.rank] - RANK_ORDER[b.rank] || a.name.localeCompare(b.name))
  const butterflies = createIndex(model.butterflies,
    b => [[b.name, 'name'], ...b.aliases.map(alias => [alias, 'synonym']), [b.tribe, 'group']], (a, b) => a.name.localeCompare(b.name))
  const plants = createIndex(targets, t => [
    [t.name, 'name'], ...t.synonyms.map(name => [name, 'synonym']),
    ...(t.rank === 'species' ? [[t.genus, 'genus']] : []), ...(t.rank === 'family' ? [] : [[t.family, 'group']]),
  ], (a, b) => RANK_ORDER[a.rank] - RANK_ORDER[b.rank] || b.hosts.length - a.hosts.length || a.name.localeCompare(b.name))
  const findButterfly = name => {
    const wanted = normalizeText(name)
    return model.butterflies.find(b => normalizeText(b.name) === wanted)
      || model.butterflies.find(b => b.aliases.some(alias => normalizeText(alias) === wanted)) || null
  }
  return { butterflies, plants, findButterfly }
}
