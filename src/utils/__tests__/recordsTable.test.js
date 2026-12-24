import { describe, expect, it } from 'vitest'
import {
  RECORD_COLUMNS,
  SPECIES_COLUMNS,
  buildGenusDirectRanges,
  buildSpeciesRows,
  filterRecordRows,
  filterSpeciesRows,
  getChrTooltip,
  getGenomeSummary,
  recordCsvValue,
} from '../recordsTable'
import {
  chromosomeOverlapsRange,
  formatAssemblyAutosomes,
  formatAssemblyAutosomesTooltip,
  formatChromosomeCount,
  normalizeChromosomeRecord,
} from '../goatHelpers'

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

  it('normalizes direct haploid ranges, builds genus summaries from range bounds, and filters by overlap without merging assemblies', () => {
    const speciesDb = {
      'Dryas iulia': {
        chromosome_number: { value: 62, min: 31, max: 62, source: 'direct', count: 2 },
        haploid_number: { value: 31, source: 'direct', count: 1 },
      },
      'Argynnis aphrodite': {
        chromosome_number: { value: 54, min: 27, max: 58, source: 'direct', count: 2 },
        haploid_number: { value: 27, min: 27, max: 29, source: 'direct', count: 1 },
      },
      'Melinaea ludovica': {
        chromosome_number: { value: 17, min: 17, max: 23, source: 'direct', count: 1 },
        haploid_number: { value: 29, min: 29, max: 39, source: 'ancestor', aggregation_rank: 'subfamily' },
        assembly_chromosomes: {
          min: 21,
          max: 23,
          assemblies: [
            { accession: 'GCA_965234865.1', haplotype: 'primary', subspecies: null, autosomes: 21, sex_chromosomes: ['Z'] },
            { accession: 'GCA_965234875.1', haplotype: 'alternate', subspecies: null, autosomes: 23, sex_chromosomes: ['Z'] },
          ],
        },
      },
      'Mechanitis mazaeus': {
        chromosome_number: { value: 18, source: 'ancestor', aggregation_rank: 'genus' },
        assembly_chromosomes: {
          min: 12,
          max: 12,
          assemblies: [
            { accession: 'GCA_959347365.2', haplotype: 'hap2', subspecies: null, autosomes: 12, sex_chromosomes: [] },
            { accession: 'GCA_959347395.2', haplotype: 'hap1', subspecies: null, autosomes: 12, sex_chromosomes: ['W', 'W2', 'Z', 'Z2'] },
          ],
        },
      },
    }

    const store = {
      getGoatForSpecies: name => speciesDb[name] || null,
      getChromosomeNumber: name => normalizeChromosomeRecord(speciesDb[name]),
      hasDirectGoatData: name => normalizeChromosomeRecord(speciesDb[name])?.source === 'direct',
      hasGoatData: name => Boolean(speciesDb[name]),
    }

    expect(formatChromosomeCount(store.getChromosomeNumber('Dryas iulia'))).toBe('31')
    expect(formatChromosomeCount(store.getChromosomeNumber('Argynnis aphrodite'))).toBe('27–29')
    expect(formatChromosomeCount(store.getChromosomeNumber('Melinaea ludovica'))).toBe('17–23')
    expect(formatChromosomeCount(store.getChromosomeNumber('Mechanitis mazaeus'))).toBe('18')

    // Genus direct ranges use full [min, max] bounds of direct species
    const genusRanges = buildGenusDirectRanges(['Melinaea ludovica', 'Melinaea mothone'], store)
    expect(genusRanges.Melinaea).toEqual({ min: 17, max: 23, count: 1, species: ['Melinaea ludovica'] })

    // Overlap filtering includes Melinaea ludovica (17-23) when filtering 20-21,
    // and NEVER matches Mechanitis mazaeus (est. 18, assembled autosomes 12) when filtering 11-13!
    expect(chromosomeOverlapsRange(store.getChromosomeNumber('Melinaea ludovica'), 20, 21)).toBe(true)
    expect(chromosomeOverlapsRange(store.getChromosomeNumber('Mechanitis mazaeus'), 11, 13)).toBe(false)

    const rawRows = [
      { id: '1', scientific_name: 'Melinaea ludovica', taxon_rank: 'SPECIES' },
      { id: '2', scientific_name: 'Mechanitis mazaeus', taxon_rank: 'SPECIES' },
      { id: '3', scientific_name: 'Dryas iulia', taxon_rank: 'SPECIES' },
    ]
    expect(filterRecordRows(rawRows, [['goat_chromosome', '20-21']], {}, store).map(r => r.scientific_name))
      .toEqual(['Melinaea ludovica'])
    expect(filterRecordRows(rawRows, [['goat_chromosome', '11-13']], {}, store)).toEqual([])

    const spRows = buildSpeciesRows(rawRows, store)
    expect(filterSpeciesRows(spRows, [['goat_chromosome', '20-21']]).map(r => r.scientific_name))
      .toEqual(['Melinaea ludovica'])
    expect(filterSpeciesRows(spRows, [['goat_chromosome', '11-13']])).toEqual([])

    // Separate assembly autosome formatting (range vs constant + per-assembly tooltip)
    expect(formatAssemblyAutosomes(speciesDb['Melinaea ludovica'].assembly_chromosomes)).toBe(
      'Assembled autosomes: 21–23 (2 assemblies; sex chromosomes listed separately)'
    )
    expect(formatAssemblyAutosomes(speciesDb['Mechanitis mazaeus'].assembly_chromosomes)).toBe(
      'Assembled autosomes: 12 (2 assemblies; sex chromosomes listed separately)'
    )
    expect(formatAssemblyAutosomesTooltip(speciesDb['Mechanitis mazaeus'].assembly_chromosomes)).toContain(
      'GCA_959347395.2 (hap1): 12 autosomes; sex: W, W2, Z, Z2'
    )
  })
})
