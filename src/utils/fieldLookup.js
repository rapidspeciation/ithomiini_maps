// What the Field lookup says about a species, in words.
import { displayStatusLabel } from './constants'
import { evidenceTypes } from './statusFilters'

/** Sequencing statuses only: the counts also hold record types such as "Museum Specimen". */
export const sequencingText = (counts = {}) => evidenceTypes.filter(status => counts[status])
  .map(status => `${displayStatusLabel(status)} ${counts[status].toLocaleString('en')}`).join(', ')

/** A species' mimicry rings, with the sex after a ring recorded for that sex only. */
export function mimicryText({ mimicry_rings: rings, mimicry_rings_by_sex: bySex = {} }) {
  const sexOf = ring => ['male', 'female'].find(sex => bySex[sex]?.includes(ring))
  return rings.map(ring => (sexOf(ring) ? `${ring} (${sexOf(ring)})` : ring)).join(', ')
}

const RANKS = ['species', 'genus', 'family']

/**
 * The host plants of some associations, species first, each once. A genus or a family is left out when one of its
 * plants is named more exactly.
 */
export function hostNames(associations) {
  const byName = new Map(associations.map(entry => [entry.host_taxon_name, entry]))
  const finer = ({ host_taxon_rank: rank, host_taxon_name: name }) => [...byName.values()].some(other =>
    (rank === 'genus' && other.host_taxon_rank === 'species' && other.host_plant_genus === name) ||
    (rank === 'family' && other.host_taxon_rank !== 'family' && other.host_plant_family === name))
  return [...byName.values()].filter(entry => !finer(entry))
    .sort((a, b) => RANKS.indexOf(a.host_taxon_rank) - RANKS.indexOf(b.host_taxon_rank) || a.host_taxon_name.localeCompare(b.host_taxon_name))
    .map(entry => entry.host_taxon_name)
}
