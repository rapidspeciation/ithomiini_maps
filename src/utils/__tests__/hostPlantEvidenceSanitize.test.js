// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { buildGuideModel, describeRecord } from '../hostPlantGuide/guideModel'
import { sanitizeHostPlantNote as clean } from '../hostPlantNotes'

const { associations } = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../public/data/host_plants/host_plant_associations.json'), 'utf8'))
const SHOWN = ['notes_for_web_app', 'audit_note', 'audit_reason', 'caveats', 'evidence_detail', 'evidence_basis', 'page_or_table',
  'verified_quote', 'verified_page_or_table', 'verified_citation']
const urls = text => text.match(/https?:\/\/[^\s"]+/g) || []
// The core file exists only after a build.
const PACKS = resolve(import.meta.dirname, '../../../dist/data/packs')
const coreFile = existsSync(PACKS) && readdirSync(PACKS).find(name => /^hostplant_guide_core\..*\.json\.gz$/.test(name))
const AUDITOR = /HOSTS IDs?\b|raw location|Raw NHM HOSTS lists Location=|Lab Rearing=|merged? (?:in|additional).*ledger|ledger merges|non-independent|No exact same-rank|table cells joined|the host-plant list|local archive|batch metadata|thesis PDF was retrieved|no corroborating row in the table|no contradiction or error flag|in this audit|earlier ['"]captive only['"] label was wrong|Cite Hall \(1996\) for this row|\band row \d+\b/i
const INTERNAL = /\b(?:assoc|hosts|mclellan|acg|primary)_\d+|\.(?:txt|xlsx|csv|json)\b|corroborating_evidence|\b[a-z]+_[a-z0-9_]+/i

describe('sanitizeHostPlantNote', () => {
  it('leaves no record ID, archive file or field name in any note of the table, and keeps every link', () => {
    const leaks = []
    const lost = []
    let notes = 0
    const every = associations.flatMap(row => [...SHOWN.map(key => row[key]), ...Object.values(row.corroborating_evidence || {})])
    for (const note of new Set(every)) {
      if (typeof note !== 'string') continue
      notes++
      const shown = clean(note)
      if (INTERNAL.test(shown.replace(/https?:\/\/\S+/g, ''))) leaks.push(shown)
      if (urls(shown).length < urls(note).length) lost.push(note)
    }
    expect(notes).toBeGreaterThan(3000)
    expect(leaks).toEqual([])
    expect(lost).toEqual([])
  })
  it('keeps the citation, page and quote around what it removes', () => {
    expect(clean('Independently corroborated by Brown & Mielke (1972). The Heliconians of Brazil. Zoologica 57(1): 1-40. (p. 20), stored under corroborating_evidence.'))
      .toBe('Independently corroborated by Brown & Mielke (1972). The Heliconians of Brazil. Zoologica 57(1): 1-40. (p. 20).')
    expect(clean('Alexander (1961, assoc_0257) reports occasional wild use.')).toBe('Alexander (1961) reports occasional wild use.')
    expect(clean('Table S1 (borealis_acg_2025_3tribes.txt), voucher 97-SRNP-872')).toBe('Table S1, voucher 97-SRNP-872')
    expect(clean('The ACG dataset has 24 vouchers (rows acg_0141 and acg_0142).')).toBe('The ACG dataset has 24 vouchers.')
    expect(clean('See hosts_0598 and mclellan_0671.')).toBe('See other records.')
    expect(clean("Aligned with assoc_0315: the sole underlying Trinidad record (Alexander 1961, p. 2) refers to 'Heliconius numata ethilla', now Heliconius ethilla."))
      .toBe("The sole underlying Trinidad record (Alexander 1961, p. 2) refers to 'Heliconius numata ethilla', now Heliconius ethilla.")
  })
  it('drops the line numbers of the archived voucher file, and keeps the voucher', () => {
    expect(clean('Table S1, voucher 93-SRNP-5607 (line 43)')).toBe('Table S1, voucher 93-SRNP-5607')
    expect(clean('Voucher 93-SRNP-5607 (line 43; reared from a wild larva).')).toBe('Voucher 93-SRNP-5607 (reared from a wild larva).')
    expect(associations.flatMap(row => SHOWN.map(key => clean(row[key]))).filter(note => /SRNP[^;]*\blines? \d/.test(note))).toEqual([])
  })
  it('shows none of the auditors\' own sentences, and no doubt mark on a catalogue row', () => {
    expect(associations).toHaveLength(2546)
    const leaks = []
    for (const row of associations) {
      for (const text of [...SHOWN.map(key => row[key]), ...Object.values(row.corroborating_evidence || {})]) {
        const shown = clean(typeof text === 'string' ? text : '')
        if (AUDITOR.test(shown) || (row.evidence_tier === 'catalogue_record' && /doubt mark/i.test(shown))) leaks.push(shown)
      }
    }
    expect(leaks).toEqual([])
  })
  it('keeps the facts of the sentences it shortens', () => {
    expect(clean('NHM HOSTS compiles records without naming the underlying primary publication (HOSTS IDs 88203, 88204; raw location: Brazil; Ecuador). Also listed in Beccaloni et al. (2008) (non-independent catalogue overlap).'))
      .toBe('NHM HOSTS compiles records without naming the underlying primary publication. Also listed in Beccaloni et al. (2008).')
    expect(clean('Ledger merges additional genus-downgraded HOSTS entries: Passiflora X violaceae (HOSTS 82403), Passiflora mansii (HOSTS 82406). No exact same-rank corroborating rows in the published table.'))
      .toBe('Includes the HOSTS entries for Passiflora X violaceae, Passiflora mansii.')
    expect(clean("Table 1, p. 345 (table cells joined with ' | ')")).toBe('Table 1, p. 345')
    expect(clean('Host_plants.xlsx')).toBe('')
    expect(clean('HOSTS records 82225, 82247.')).toBe('HOSTS records 82225, 82247.')
    expect(clean('Drummond & Brown (1987) list this Uruguayan record from Biezanko without a doubt mark, noting that his records need confirmation.'))
      .toBe('Drummond & Brown (1987) list this Uruguayan record from Biezanko, noting that his records need confirmation.')
  })
  it.runIf(coreFile)('names a second source once in every source box of the built guide', () => {
    const core = JSON.parse(gunzipSync(readFileSync(resolve(PACKS, coreFile))))
    const found = buildGuideModel(core).butterflies.flatMap(butterfly => butterfly.records).map(record => describeRecord(core, record))
    expect(found).toHaveLength(2546)
    expect(found.filter(record => record.corroborating)).toHaveLength(100)
    expect(found.filter(record => record.corroborating && record.note.includes(record.corroborating.citation))).toEqual([])
    const shown = found.flatMap(({ tier, note, reason, page, reference, verified, corroborating }) =>
      [note, reason, page, reference, ...Object.values(verified || {}), ...Object.values(corroborating || {})].map(text => ({ tier, text })))
    expect(shown.filter(({ tier, text }) => AUDITOR.test(text) || (tier === 'catalogue_record' && /doubt mark/i.test(text)))).toEqual([])
  })
  it('turns source keys into names and drops the audit rules', () => {
    expect(clean('Authoritative mclellan_montgomery_2024 record citing kozak_2016; kept at catalogue_record under the uniform citation-chain rule because the cited source was not directly verified.'))
      .toBe('Authoritative McLellan & Montgomery 2024 record citing Kozak 2016; the cited source was not checked directly.')
  })
  it('keeps links with brackets, and empty notes empty', () => {
    const url = 'https://images.peabody.yale.edu/lepsoc/jls/1980s/1982/1982-36(2)136-Mallet.pdf'
    expect(clean(`They found it only on one Passiflora (${url}).`)).toBe(`They found it only on one Passiflora (${url}).`)
    expect([clean(null), clean(undefined), clean('')]).toEqual(['', '', ''])
  })
})
