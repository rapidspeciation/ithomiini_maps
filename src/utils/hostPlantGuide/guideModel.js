// The host-plant guide's data, read from the core file (schema 2.0.0) of build_hostplant_offline_pack.py, whose
// expand_association() is the reference for the keys used here.
import { sanitizeHostPlantNote } from '../hostPlantNotes'
import { DEFAULT_TIERS, tierStrength } from '../hostPlantTiers'

export const RANKS = ['species', 'genus', 'family']
const byName = (a, b) => a.name.localeCompare(b.name)
const unique = list => [...new Set(list.filter(Boolean))]

/** The plant of a merged host that has the most of something, its accepted name first when equal. */
const richest = (plants, amount) => plants.filter(plant => amount(plant) > 0)
  .sort((a, b) => amount(b) - amount(a) || Number(Boolean(a.accepted_name)) - Number(Boolean(b.accepted_name)))[0] || null

/** One host: the plants of the table that are the same taxon today, with all their records. */
function makeHost(name, plants) {
  const { rank, family } = plants[0]
  const genus = rank === 'family' ? null : name.split(' ')[0]
  const photoPlant = richest(plants, plant => (plant.thumb ? 1e6 : 0) + (plant.photos?.total || 0))
  return {
    key: `${rank}:${name}`, name, rank, family, genus, plants, records: [],
    // Aureliana lucida is an Athenaea today, and still covers a record of "Aureliana sp.".
    genera: rank === 'family' ? [] : unique([genus, ...plants.map(plant => plant.genus)]),
    synonyms: unique(plants.map(plant => plant.name)).filter(other => other !== name),
    slugs: plants.map(plant => plant.slug),
    photo: photoPlant && { slug: photoPlant.slug, name: photoPlant.name, thumb: photoPlant.thumb, total: photoPlant.photos?.total || 0 },
  }
}

/** What Mode 2 lists: every host, and every genus and family with all the hosts inside it. */
function makeTargets(hosts) {
  const targets = hosts.filter(host => host.rank === 'species')
    .map(host => ({ key: host.key, name: host.name, rank: 'species', family: host.family, genus: host.genus, own: host, hosts: [host], synonyms: host.synonyms }))
  for (const rank of ['genus', 'family']) {
    for (const name of unique(hosts.map(host => host[rank]))) {
      const own = hosts.find(host => host.rank === rank && host.name === name) || null
      const members = hosts.filter(host => host[rank] === name)
      targets.push({
        key: `${rank}:${name}`, name, rank, family: members[0].family, genus: rank === 'genus' ? name : null,
        own, hosts: members, synonyms: own?.synonyms || [],
      })
    }
  }
  for (const target of targets) {
    // A genus or family without a photo of its own shows the plant inside it that most butterflies use.
    target.photo = target.own?.photo || [...target.hosts].filter(host => host.photo)
      .sort((a, b) => b.records.length - a.records.length)[0]?.photo || null
  }
  return targets
}

export function buildGuideModel(core) {
  if (!String(core?.schema_version).startsWith('2.')) throw new Error(`Unknown host-plant guide version ${core?.schema_version}`)
  const merged = new Map()
  for (const plant of core.plants) {
    const name = plant.accepted_name || plant.name
    const key = `${plant.rank}:${name}`
    if (!merged.has(key)) merged.set(key, { name, plants: [] })
    merged.get(key).plants.push(plant)
  }
  const hosts = [...merged.values()].map(({ name, plants }) => makeHost(name, plants))
  const hostOfSlug = new Map(hosts.flatMap(host => host.slugs.map(slug => [slug, host])))
  const butterflies = core.butterflies.map(b => ({
    id: b.id, name: b.name, genus: b.genus, tribe: b.tribe, aliases: b.aliases || [], countries: b.countries || {},
    records: [],
  }))
  for (const entry of core.associations) {
    const butterfly = butterflies[entry.b]
    const host = hostOfSlug.get(core.plants[entry.h].slug)
    const record = {
      id: entry.id, entry, butterfly, host, tier: core.evidence_tiers[entry.t].key, scope: core.locality_scopes[entry.lo],
    }
    butterfly.records.push(record)
    host.records.push(record)
  }
  return {
    core, hosts, butterflies: butterflies.filter(b => b.records.length).sort(byName), targets: makeTargets(hosts),
    tribes: unique(butterflies.map(b => b.tribe)).sort((a, b) => butterflies.filter(x => x.tribe === b).length - butterflies.filter(x => x.tribe === a).length),
    countries: unique(butterflies.flatMap(b => Object.keys(b.countries))).sort(),
  }
}

const webLink = value => (/^https?:\/\//i.test(value || '') ? value : /^10\.\d{4,9}\//.test(value || '') ? `https://doi.org/${value}` : null)

/** Everything a reader may see of one record. Every text that comes from the table is cleaned here. */
export function describeRecord(core, record) {
  const { entry } = record
  const raw = (key, holder = entry) => (holder[key] == null ? '' : core.texts[holder[key]])
  const text = (key, holder) => sanitizeHostPlantNote(raw(key, holder))
  const source = id => {
    const { label, citation, url } = core.sources[id]
    return { label, citation: citation || label, url: webLink(url) }
  }
  const proof = holder => {
    const found = { citation: text('vc', holder), page: text('vp', holder), quote: text('vq', holder), url: webLink(raw('vu', holder)) }
    return found.citation || found.quote || found.url || found.page ? found : null
  }
  // The butterfly's published name has its own line (butterflyAs), so the note need not say it again.
  const verified = proof(entry)
  const corroborating = entry.ce ? proof(entry.ce) : null
  // So does the second source, which has a box with its page.
  const second = corroborating && `Independently corroborated by ${corroborating.citation}`
  const note = [`Recorded as ${entry.vb}.`, `Recorded in source as ${entry.vb}.`, ...(second ? [`${second} (${corroborating.page}).`, second] : [])]
    .reduce((left, repeated) => left.replace(repeated, ''), text('n')).trim()
  const doubtful = record.tier === 'needs_verification'
  const asPrinted = (value, name) => (value && value !== name ? sanitizeHostPlantNote(value) : '')
  return {
    id: record.id, tier: record.tier, scope: record.scope,
    source: source(core.source_ids[entry.s]),
    also: (entry.also || []).map(place => source(core.source_ids[place])),
    // Why a record is in its tier matters to a reader only when the record is in doubt.
    note: doubtful ? '' : note || text('d'),
    reason: doubtful ? text('ar') || note : '',
    verified, corroborating,
    place: entry.co === undefined ? '' : core.regions[entry.co].name,
    captive: entry.cx === 'captive', stage: entry.ls || '', page: text('p'), reference: text('r'),
    plantAs: asPrinted(entry.vh === undefined ? core.plants[entry.h].name : entry.vh, record.host.name),
    butterflyAs: asPrinted(entry.vb, record.butterfly.name),
  }
}

// --- filters ---------------------------------------------------------------------------------------------------------

export const recordPasses = (record, { tiers, scope }) => tiers.includes(record.tier) && (!scope || record.scope === scope)
export const butterflyPasses = (butterfly, { tribe, country }) =>
  (!tribe || butterfly.tribe === tribe) && (!country || Boolean(butterfly.countries[country]))

const byStrength = (a, b) => tierStrength(b.tier) - tierStrength(a.tier)
const strongest = records => [...records].sort(byStrength)[0].tier

const isCovered = ({ host }, groups) => (host.rank === 'genus'
  ? groups.some(other => other.host.rank === 'species' && other.host.genera.some(genus => host.genera.includes(genus)))
  : host.rank === 'family' && groups.some(other => other.host.rank !== 'family' && other.host.family === host.name))

/** The hosts of a butterfly, one per plant with all its sources, best evidence first. */
export function hostGroups(butterfly, { tiers, scope = '', rank = '' }) {
  const groups = new Map()
  for (const record of butterfly.records) {
    if (!recordPasses(record, { tiers, scope })) continue
    if (!groups.has(record.host)) groups.set(record.host, [])
    groups.get(record.host).push(record)
  }
  const all = [...groups].map(([host, records]) => ({ host, records: records.sort(byStrength), tier: strongest(records) }))
  // "Solanum sp." says nothing new next to a named Solanum.
  return all.map(group => ({ ...group, covered: isCovered(group, all) }))
    .filter(group => !rank || group.host.rank === rank)
    .sort((a, b) => byStrength(a, b) || RANKS.indexOf(a.host.rank) - RANKS.indexOf(b.host.rank) || byName(a.host, b.host))
}

/** The hosts on a butterfly's page. "Solanum sp." waits behind its button when a named Solanum is there. */
export const shownHosts = (butterfly, filters) => hostGroups(butterfly, filters).filter(group => filters.rank || !group.covered)

/** The evidence a link opens a butterfly with: the usual kinds, and the others too when those would leave it empty. */
export const openingTiers = butterfly => (butterfly.records.some(record => DEFAULT_TIERS.includes(record.tier)) ? [...DEFAULT_TIERS]
  : unique([...DEFAULT_TIERS, ...butterfly.records.map(record => record.tier)]))

/** The butterflies on a plant, genus or family. `ownOnly` keeps the records that name just the genus or family. */
export function butterflyRows(target, filters, ownOnly = false) {
  const rows = new Map()
  for (const host of ownOnly ? [target.own].filter(Boolean) : target.hosts) {
    for (const record of host.records) {
      if (!recordPasses(record, filters) || !butterflyPasses(record.butterfly, filters)) continue
      if (!rows.has(record.butterfly)) rows.set(record.butterfly, [])
      rows.get(record.butterfly).push(record)
    }
  }
  return [...rows].map(([butterfly, records]) => ({
    butterfly, records: records.sort((a, b) => byStrength(a, b) || byName(a.host, b.host)), tier: strongest(records),
    hosts: unique(records.map(record => record.host)).sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank) || byName(a, b)),
  })).sort((a, b) => byStrength(a, b) || byName(a.butterfly, b.butterfly))
}

/**
 * The plant to show on the map, or null. Only a species with map points: a whole genus or family would put more than
 * 200,000 points on it. `liveCount(slug)` is the map's own count when it is loaded.
 */
export function mapSlug(host, liveCount = () => undefined) {
  if (host?.rank !== 'species') return null
  return richest(host.plants, plant => liveCount(plant.slug) ?? plant.occ_total ?? 0)?.slug || null
}
