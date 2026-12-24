/** Short, plain wording for the facts on a record's popup card. */
import { countryIsoCode } from './clusterStats'
import { PHOTO_CREDITS } from './photoCredits'

const fold = text => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
const LANGUAGES = ['en', 'es', 'pt', 'fr', 'de']

/** True when `text` is this country, in one of the languages localities are written in, or as its ISO code. */
function namesCountry(text, country) {
  if (fold(text) === fold(country)) return true
  const code = countryIsoCode(country)
  if (!code) return false
  return text.trim().toUpperCase() === code ||
    LANGUAGES.some(language => fold(new Intl.DisplayNames(language, { type: 'region' }).of(code)) === fold(text))
}

/**
 * A place with its country named once, in English: "Vila Jaraguá, São Paulo - SP, Brasil" in Brazil is
 * "Vila Jaraguá, São Paulo, Brazil".
 */
export function placeLabel(locality, country) {
  const known = country && country !== 'Unknown' ? country : null
  const parts = String(locality ?? '').split(',').map(part => part.trim())
  while (parts.length && (!parts.at(-1) || (known && namesCountry(parts.at(-1), known)))) parts.pop()
  // Brazilian addresses repeat the state as its two letters.
  const place = known === 'Brazil' ? parts.map(part => part.replace(/\s+-\s+[A-Z]{2}$/, '')) : parts
  return [...place, known].filter(Boolean).join(', ')
}

/** Who took a record's photo and under which licence; where the source page says so, that is what we point to. */
export function photoCredit(record) {
  const photoId = /inaturalist[^/]*\/photos\/(\d+)\//.exec(record?.image_url ?? '')?.[1]
  const credit = record?.photographer ? { photographer: record.photographer, license: record.photo_license } : PHOTO_CREDITS[photoId]
  if (credit) return ['Photo: ' + credit.photographer, credit.license].filter(Boolean).join(' · ')
  if (record?.source === 'iNaturalist') return 'See iNaturalist for credit'
  return /gbif\.org/.test(record?.observation_url ?? '') ? 'See GBIF for credit' : null
}

/** "Mechanitis polymnia polymnia" or "polymnia" under Mechanitis polymnia: "polymnia". Null when none is recorded. */
export function subspeciesEpithet(subspecies, species) {
  if (!subspecies || !species || subspecies === 'No subspecies' || subspecies === species) return null
  return subspecies.startsWith(`${species} `) ? subspecies.slice(species.length + 1) : subspecies
}

/** A genome fact as a phrase: "≈284 Mbp" is "284 Mbp est.", "Chr 18" is "18 chromosomes". */
export function genomeFactLabel(fact) {
  const estimated = fact.includes('≈')
  const chromosomes = /^Chr (.+)$/.exec(fact.replace('≈', ''))?.[1]
  const plain = fact.replace('≈', '')
  const label = chromosomes ? `${chromosomes} ${chromosomes === '1' ? 'chromosome' : 'chromosomes'}`
    : /^(chromosome|scaffold|contig|complete genome)$/.test(plain) ? `${plain[0].toUpperCase()}${plain.slice(1)} assembly` : plain
  return estimated ? `${label} est.` : label
}
