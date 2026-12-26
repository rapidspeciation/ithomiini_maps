// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sanitizeHostPlantNote as clean } from '../hostPlantNotes'

const { associations } = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../public/data/host_plants/host_plant_associations.json'), 'utf8'))
const SHOWN = ['notes_for_web_app', 'audit_note', 'audit_reason', 'caveats', 'evidence_detail', 'evidence_basis', 'page_or_table',
  'verified_quote', 'verified_page_or_table', 'verified_citation']
const urls = text => text.match(/https?:\/\/[^\s"]+/g) || []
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
