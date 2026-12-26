// The five evidence tiers of the audited host-plant table and, separately, where each record is from.
// `level` is the older three-way value that the map filters and shared links still use. `esShort` is for the filter
// buttons: the Spanish names in full need a second row on a laptop.
export const EVIDENCE_TIERS = [
  { key: 'field_vouchered', level: 'direct', defaultOn: true, en: 'Field-observed / Vouchered', es: 'Observado en campo / Voucher', esShort: 'Campo / Voucher', enHint: 'Wild eggs, larvae or oviposition, with a voucher or a checked field record.', esHint: 'Huevos, larvas u oviposición silvestres, con voucher o registro de campo comprobado.' },
  { key: 'primary_verified', level: 'direct', defaultOn: true, en: 'Primary literature (verified)', es: 'Literatura primaria (verificada)', esShort: 'Lit. primaria', enHint: 'Read in the original publication.', esHint: 'Leído en la publicación original.' },
  { key: 'catalogue_record', level: 'literature', defaultOn: true, en: 'Authoritative catalogue', es: 'Catálogo autorizado', enHint: 'Listed as a larval host in a reference catalogue or a published synthesis.', esHint: 'Planta hospedera según un catálogo de referencia o una síntesis publicada.' },
  { key: 'captive_experimental', level: 'needs_check', defaultOn: false, en: 'Captive / Experimental', es: 'Cautiverio / Experimental', esShort: 'Cautiverio / Lab.', enHint: 'Larvae fed on it in an insectary, greenhouse or trial.', esHint: 'Las larvas la comieron en insectario, invernadero o ensayo.' },
  { key: 'needs_verification', level: 'needs_check', defaultOn: false, en: 'Needs verification / Doubtful', es: 'Requiere verificación / Dudoso', esShort: 'Por verificar', enHint: 'The plant or the butterfly may be misidentified, or the source is in doubt.', esHint: 'La planta o la mariposa puede estar mal identificada, o la fuente es dudosa.' },
]
export const DEFAULT_TIERS = EVIDENCE_TIERS.filter(tier => tier.defaultOn).map(tier => tier.key)

export const LOCALITY_SCOPES = [
  { key: 'neotropical_confirmed', en: 'Neotropics, place given', es: 'Neotrópico, con localidad' },
  { key: 'neotropical_inferred', en: 'Neotropics, inferred', es: 'Neotrópico, inferido' },
  { key: 'new_world_unlocalized', en: 'Americas, no exact place', es: 'América, sin localidad exacta' },
  { key: 'nearctic_only', en: 'North America only', es: 'Solo Norteamérica' },
  { key: 'captive_no_locality', en: 'Captive, no wild place', es: 'Cautiverio, sin localidad' },
]

const byKey = new Map(EVIDENCE_TIERS.map((tier, index) => [tier.key, { ...tier, strength: EVIDENCE_TIERS.length - index }]))
// Rows written before the audit have only the older level.
const TIER_OF_LEVEL = { direct: 'primary_verified', literature: 'catalogue_record', needs_check: 'needs_verification' }

export const evidenceTier = key => byKey.get(key) || byKey.get('needs_verification')
export const tierStrength = key => byKey.get(key)?.strength || 0
export const tierLevel = key => byKey.get(key)?.level || 'needs_check'
export const tierOf = association => (byKey.has(association?.evidence_tier) ? association.evidence_tier
  : TIER_OF_LEVEL[association?.evidence_level]
    || { high: 'primary_verified', medium: 'catalogue_record' }[association?.confidence] || 'needs_verification')
export const tierClass = key => `tier-${String(evidenceTier(key).key).replace('_', '-')}`
