// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { mapTaxa, sourceTaxa, summarize, SANGER, referenceSelection, NO_GENUS } from '../sequencing'
import { linkedView, searchWithView } from '../viewParam'

describe('Sequencing coverage', () => {
  it('groups the current Sanger selection and never counts another source as unverified', () => {
    const features = [
      ['Greta annette', 'Sequenced'], ['Greta andromica', 'Manifest only'],
      ['Ithomia salapia', 'Tissue only'], ['Ithomia salapia', 'Unverified'],
      ['Ithomia salapia', 'Published', 'Dore et al. (2022)'],
    ].map(([scientific_name, sequencing_status, source = SANGER]) =>
      ({ properties: { scientific_name, sequencing_status, source } }))
    const items = mapTaxa(features)
    expect(summarize(items, '', false).totals).toEqual([1, 1, 1, 1])
    expect(summarize(items, 'greta', true).groups[0].counts).toEqual([1, 1, 0, 0])
    expect(summarize(items, 'annette', false).totals).toEqual([1, 0, 0, 0])
    expect(mapTaxa(features.slice(-1))).toEqual([])
  })

  it('separates higher ranks from genera and resolves complete binomials', () => {
    const features = [
      ['Riodinidae', 'NOT_FOUND', 'sp.'], ['Haeterini (tribe)', 'Unknown', '(tribe)'],
      ['Riodinidae (family)', 'Riodinidae', '(family)', 'family'],
      ['Eresia quintilla', 'NOT_FOUND', 'quintilla'], ['Greta sp.', 'Greta', 'sp.', 'GENUS'],
    ].map(([scientific_name, genus, species, taxon_rank]) =>
      ({ properties: { scientific_name, genus, species, taxon_rank, source: SANGER, sequencing_status: 'Unverified' } }))
    const { groups } = summarize(mapTaxa(features), '', true)
    expect(groups.map(row => row.label)).toEqual(['Eresia', 'Greta', NO_GENUS])
    expect(groups.at(-1).counts).toEqual([0, 0, 0, 3])
  })

  it('includes all reference taxa with a complete Sanger layer and matches filtered Doré names', () => {
    const sanger = { properties: { source: SANGER, scientific_name: 'Ithomia salapia' } }
    const dore = { properties: { source: 'Dore et al. (2022)', scientific_name: 'Genus2 annette' } }
    expect(referenceSelection([sanger, dore], 1)).toBeNull()
    expect(referenceSelection([sanger], 2)).toEqual(new Set(['Ithomia salapia']))
    expect(referenceSelection([dore], 1)).toEqual(new Set(['Genus2 annette', 'Greta annette']))
    expect(referenceSelection([], 0)).toEqual(new Set())
  })

  it('matches whole taxa and keeps missing IDs separate from confirmed map records', () => {
    const data = {
      'Godyris duillia': { manifest: 5, missing: 3, matched: 2, absent: ['ilG3'], aliases: 1 },
      'Ithomia salapia': { manifest: 4, missing: 2, matched: 1, absent: [] },
    }
    expect(summarize(sourceTaxa(data, null), '', false).totals).toEqual([9, 5, 4, 1])
    expect(sourceTaxa(data, new Set(['Godyris duillia']))[0].counts).toEqual([5, 3, 3, 1])
    expect(sourceTaxa(data, new Set())).toEqual([])
  })

  it('normalizes coverage links to sequencing without losing filter selections', () => {
    expect(linkedView('coverage')).toBe('sequencing')
    expect(linkedView('sequencing')).toBe('sequencing')
    expect(searchWithView('?view=coverage&status=Manifest+only,Published', 'coverage'))
      .toBe('?view=sequencing&status=Manifest+only%2CPublished')
  })

  it('retains filter parameters when sharing and leaving each view', () => {
    const current = '?source=dore&mim=Sex-dependent'
    for (const view of ['sequencing', 'reports']) {
      const link = searchWithView(current, view)
      expect(link).toBe(current + '&view=' + view)
      expect(searchWithView(link, 'map')).toBe(current)
    }
  })
})
