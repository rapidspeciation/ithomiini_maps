import { describe, expect, it } from 'vitest'
import { RECORD_COLUMNS, SPECIES_COLUMNS, getChrTooltip, getGenomeSummary, recordCsvValue } from '../recordsTable'

describe('GoaT chromosome counts', () => {
  it('uses a neutral label in both tables and keeps the separate haploid field', () => {
    expect(RECORD_COLUMNS.find(col => col.key === 'goat_chromosome').label).toBe('Chr')
    expect(SPECIES_COLUMNS.find(col => col.key === 'chromosome_number')).toMatchObject({
      label: 'Chr', title: 'Reported chromosome count (GoaT)',
    })
    expect(SPECIES_COLUMNS.find(col => col.key === 'haploid_number').label).toBe('n')
  })

  it('preserves the reported count in the summary and CSV', () => {
    const species = 'Mechanitis polymnia'
    const count = { value: 18, source: 'direct', count: 1 }
    const store = {
      getChromosomeNumber: () => count,
      getGoatForSpecies: () => ({ chromosome_number: count }),
      hasDirectGoatData: () => true,
    }
    expect(getGenomeSummary(species, store, {}).detail).toBe('Chr 18 (1 source)')
    expect(recordCsvValue({ scientific_name: species }, 'goat_chromosome', store, {})).toBe(18)
  })

  it('describes genus estimates without assuming ploidy', () => {
    const store = { getChromosomeNumber: () => ({ source: 'ancestor' }) }
    const ranges = { Mechanitis: { min: 18, max: 20, count: 2 } }
    expect(getChrTooltip('Mechanitis sp.', store, ranges)).toBe(
      'Estimated (genus). Genus Mechanitis has 18–20 chromosomes from 2 species with direct counts'
    )
  })

  it('exports display source labels in Records CSV (Meier Group, never Sanger Institute)', () => {
    expect(recordCsvValue({ source: 'Sanger Institute' }, 'source', {}, {})).toBe('Meier Group')
    expect(recordCsvValue({ source: 'Dore et al. (2022)' }, 'source', {}, {})).toBe('Doré et al. (2022)')
    expect(recordCsvValue({ source: 'GBIF (Museums & other)' }, 'source', {}, {})).toBe('GBIF (Museums & other)')
    expect(recordCsvValue({ source: 'iNaturalist' }, 'source', {}, {})).toBe('iNaturalist')
  })

  it('exports blank subspecies in Records CSV when loader sentinel equals scientific_name', () => {
    expect(
      recordCsvValue({ id: 'CAM070560', scientific_name: 'Godyris dircenna', subspecies: 'Godyris dircenna' }, 'subspecies', {}, {})
    ).toBe('')
    expect(
      recordCsvValue({ id: 'CAM000001', scientific_name: 'Mechanitis polymnia', subspecies: 'casabranca' }, 'subspecies', {}, {})
    ).toBe('casabranca')
  })
})
