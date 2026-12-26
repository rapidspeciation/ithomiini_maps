// The audited host-plant table is published with its working notes. They hold real citations and quotes next to
// references that only the data pipeline understands: record IDs, archive files, field names, status keys.
// sanitizeHostPlantNote() keeps the first and removes the second, for every place that shows a note.

const CSV_TODO_NOTE = /\s*Exact butterfly-host-rank key appears \d+ times in current CSV; UI should merge citations or deduplicate display\.?/gi
const RECORD_ID = /\b(?:assoc|hosts|mclellan|acg|primary)_\d{3,6}\b(?!_)/
const FILE = /[\w./-]+\.(?:txt|xlsx?|csv|tsv|json|md|pdf|py|html?|zip)\b/

const SOURCE_NAMES = {
  nhm_hosts: 'NHM HOSTS',
  mclellan_montgomery_2024: 'McLellan & Montgomery 2024',
  drummond_brown_1987: 'Drummond & Brown 1987',
  freitas_brown_2002: 'Freitas & Brown 2002',
  desilva_2011: 'De-Silva 2011',
  barao_moreira_2010: 'Barão & Moreira 2010',
}
const STATUS_WORDS = {
  field_vouchered: 'field-vouchered', primary_verified: 'verified in the primary literature', catalogue_record: 'catalogue record',
  captive_experimental: 'captive or experimental', needs_verification: 'needs verification', needs_check: 'needs checking',
}
const capital = word => word.charAt(0).toUpperCase() + word.slice(1)

/** "benson_et_al_1976" as "Benson et al. 1976", "mallet_pc_1995" as "Mallet, pers. comm. 1995". */
function citationKey(key) {
  if (SOURCE_NAMES[key]) return SOURCE_NAMES[key]
  if (key.endsWith('_in_press')) return `${key.slice(0, -9).split('_').map(capital).join(' & ')}, in press`
  const [, names, year] = /^([a-z_-]+?)_((?:1[6-9]|20)\d\d[a-z]?)(?:_\w+)?$/.exec(key) || []
  if (!names) return null
  if (names === 'borealis_acg') return `Área de Conservación Guanacaste (ACG) rearing records ${year}`
  const personal = names.endsWith('_pc')
  const etAl = names.endsWith('_et_al')
  const people = names.replace(/_(?:pc|et_al)$/, '').split('_').map(capital)
  const author = people.length > 1 ? `${people.slice(0, -1).join(', ')} & ${people.at(-1)}` : people[0]
  return `${author}${etAl ? ' et al.' : ''}${personal ? ', pers. comm.' : ''} ${year}`
}

// Whole phrases first, so what is left still reads as a sentence.
const REWRITES = [
  [CSV_TODO_NOTE, ''],
  [/[,;]?\s*(?:and\s+)?(?:is\s+|are\s+)?stored under corroborating_evidence\b/gi, ''],
  [/;?\s*kept at catalogue_record under the uniform citation-chain rule because the cited source was not directly verified/gi, '; the cited source was not checked directly'],
  [/;\s*the old needs_check flag[^.;]*/gi, ''],
  [/,? so locality_scope is set to \w+/gi, ''],
  [/;\s*reclassified to captive_experimental/gi, ''],
  [/\bkept in catalogue_record as\b/gi, 'kept as'],
  [/\b(corroborated) in (?:the )?(?:live |host-plant )?table by:?/gi, '$1 by'],
  [/\bin (?:the )?live table\b/gi, 'in this table'],
  // What the auditors wrote for each other: catalogue numbers, merges, and searches that found nothing.
  [/\s*\(HOSTS IDs? \d[^()]*\)/g, ''],
  [/\bLedger merges additional genus-downgraded HOSTS entr(?:y|ies): ([^.]*)\./g, (_, names) => `Includes the HOSTS entries for ${names.replace(/ \(HOSTS \d+\)/g, '')}.`],
  [/\b(?:merged )?HOSTS IDs? \d+(?:, \d+)*/g, 'HOSTS'],
  [/\s*\(non-independent catalogue overlap\)/gi, ''],
  [/\bAdditional same-source synonym\/variant entry merged in ledger\.?/gi, ''],
  [/\bNo exact same-rank corroborating rows in the published table\.?/gi, ''],
  [/\s*\(table cells joined with ' \| '\)/gi, ''],
  [/\bRaw NHM HOSTS location: '[^']*'\./g, ''],
  [/\bRaw NHM HOSTS lists Location='([^']+)'(?:,\s*Lab Rearing='([^']+)')?/g, (_, loc, lab) => (lab ? `NHM HOSTS lists ${loc} (lab rearing: ${lab})` : `NHM HOSTS lists ${loc}`)],
  [/\s*\(Lab Rearing='[^']+'(?:,\s*HOSTS)?\)/g, ''],
  [/;\s*reclassified from needs checking to captive or experimental/gi, ''],
  [/,?\s*and no corroborating row in the table supplies a country/gi, ''],
  [/\s*Note:\s*merged secondary HOSTS record \d+[^.]+\./gi, ''],
  [/The cited Kozak \(2016\) thesis PDF was retrieved \((doi:[^)]+)\) and states wild records were compiled from .*?, but its species-pair association appendix is not bundled in the PDF\./g, 'Cites Kozak (2016, $1), whose species-pair appendix is not available online.'],
  [/;\s*no contradiction or error flag in Beccaloni \(2008\)/gi, ' in Beccaloni (2008)'],
  [/\bcould not be downloaded in this audit: the publisher's page, listed as free to read, refused automated access\./gi, 'was not accessible online for direct verification.'],
  [/,?\s*so the earlier 'captive only' label was wrong\.\s*Cite Hall \(1996\) for this row\./gi, '.'],
  [/\band row \d+\b/gi, 'and another entry'],
  [/\s*\(grouped under Heliconiini in batch metadata\)/g, ''],
  [/[;,] local archive(?=\))|\s*\(local archive\)| or in local archive\b/g, ''],
  [/\bin local archive copy of\b/g, 'in'],
  [/ is (not freely|a copyrighted monograph not freely) retrievable in the local archive; retained as an authoritative Passifloraceae catalogue record/g, ' is $1 available'],
  // A catalogue row without the catalogue's question mark is just a row of that catalogue.
  [/,?\s*with(?:out a| no) doubt mark/gi, ''],
  [/\b(?:Host_plants|Panama_data)(?:\.xlsx)?\s+(?=omits|does not|gives|lists)/g, 'The source table '],
]
const RECORD_IDS = `${RECORD_ID.source}(?:(?:, and |, | and | & |; | \\/ |\\/)${RECORD_ID.source})*`
// References to files and records, with the brackets or the "in" that carried them.
const REFERENCES = [
  [new RegExp(`\\bverified (?:visually )?in (?:the )?local (?:archive )?${FILE.source}`, 'gi'), 'checked in the original'],
  [new RegExp(`\\s*\\((?:see |in |from )?${FILE.source}(?:[,;]? (?:rows?|lines?) [\\d, –-]+(?:and \\d+)?)?\\)`, 'gi'), ''],
  [new RegExp(`,\\s*${FILE.source}(?:[,;]? (?:rows?|lines?) [\\d, –-]*\\d)?(?=[,;)])`, 'gi'), ''],
  [new RegExp(`\\s+(?:in|from|at|via|per)\\s+(?:the )?${FILE.source}(?:[,;]? (?:rows?|lines?) [\\d, –-]*\\d)?`, 'gi'), ''],
  [new RegExp(`\\s*\\((?:records? |rows? |see |cf\\. )?${RECORD_ID.source}(?:(?:, | and |; | \\/ |\\/)${RECORD_ID.source})*\\)`, 'gi'), ''],
  [new RegExp(`,\\s*(?:e\\.g\\.,? )?${RECORD_IDS}(?=[,;)])`, 'gi'), ''],
  [new RegExp(`\\(${RECORD_IDS}\\s*[/,;:]\\s*`, 'gi'), '('],
  // The line of a voucher in the archived data file: "93-SRNP-5607 (line 43; as Mechanitis isthmia)".
  [/\s*[([]lines? \d[\d, –-]*[)\]]/g, ''],
  [/([([])lines? \d[\d –-]*[;,]\s*/g, '$1'],
  [/,\s*lines? \d[\d –-]*(?=[)\]])/g, ''],
  // "Aligned with assoc_0315: the sole record..." says the same without its opening.
  [new RegExp(`\\b(?:Aligned|Consistent) with ${RECORD_IDS}:\\s*(.)`, 'gi'), (_, first) => first.toUpperCase()],
  // Elsewhere the sentence holds a fact, so only the ID goes.
  [new RegExp(RECORD_IDS, 'gi'), ids => (ids.match(new RegExp(RECORD_ID.source, 'gi')).length > 1 ? 'other records' : 'another record')],
  // The spreadsheets of McLellan & Montgomery (2024), when the sentence is about them.
  // On its own it is no page to look up.
  [/^\s*(?:Host_plants|Panama_data)(?:\.xlsx)?(?: rows? \d[\d, –-]*)?\s*$/, ''],
  [/(^|[.!?]\s+)Host_plants(?:\.xlsx)?(?: rows? \d[\d, –-]*\d)?/g, '$1The published host list'],
  [/\bHost_plants(?:\.xlsx)?(?: rows? \d[\d, –-]*\d)?/g, 'the published host list'],
  [/\bPanama_data(?:\.xlsx)?(?: rows? \d[\d, –-]*\d)?/g, 'the Panama data'],
]
// A link may hold balanced brackets: ".../1982-36(2)136-Mallet.pdf".
const URLS = /(?:https?:\/\/|\b10\.\d{4,9}\/)(?:[^\s()\]}>"]|\([^\s()]*\))+/g
const MACHINERY = new RegExp([
  RECORD_ID.source, FILE.source, '\\b(?:locality_scope|evidence_tier|evidence_level|corroborating_evidence)\\b',
  '\\b[A-Za-z]+(?:_[A-Za-z0-9]+)+\\b', '\\b(?:uniform|citation-chain) rule\\b',
].join('|'), 'i')

const hideUrls = text => {
  const urls = []
  return { urls, text: text.replace(URLS, url => `\u0001${urls.push(url) - 1}\u0002`) }
}
/** Sentences, without cutting after "et al." or an initial. */
const sentences = text => text.split(/(?<=[^.\s][.!?][")’”]?)(?<!\b(?:al|cf|pp?|vol|ssp|subsp|spp?|var|comm|pers|no|fig|Dr|St|ca|e\.g|i\.e|[A-Z]|Jr|eds?)\.)\s+(?=["“(]?[A-ZÁÉÍÓÚ¿\u0001])/u)

/** A note as a reader should see it: no record IDs, archive files or field names. Citations, quotes, pages and links stay. */
export function sanitizeHostPlantNote(note) {
  if (!note) return ''
  const hidden = hideUrls(String(note))
  let text = hidden.text
  for (const [pattern, replacement] of [...REWRITES, ...REFERENCES]) text = text.replace(pattern, replacement)
  text = text.replace(/\b[a-z]+(?:_[a-z0-9]+)+\b/g, key => STATUS_WORDS[key] || citationKey(key) || key)
    .replace(/^checked in the original/, 'Checked in the original')
  // Anything still written for the pipeline goes with its clause, or with its sentence when the clause is all of it.
  text = sentences(text).map(sentence => {
    if (!MACHINERY.test(sentence)) return sentence
    const kept = sentence.split(/;\s+/).filter(clause => !MACHINERY.test(clause))
    return kept.length ? `${capital(kept.join('; ')).replace(/[.;,\s]+$/, '')}.` : ''
  }).filter(Boolean).join(' ')
  return text
    .replace(/\u0001(\d+)\u0002/g, (_, index) => hidden.urls[index])
    .replace(/\(\s*[,;]?\s*\)/g, '')
    .replace(/\s+([,;:)]|\.(?!\.))/g, '$1').replace(/([,;:])(?:\s*[,;:])+/g, '$1').replace(/[,;:]\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim()
}
