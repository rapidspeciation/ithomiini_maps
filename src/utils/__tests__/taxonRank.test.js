// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  countDistinctSpecies,
  getSingleSpeciesName,
  isSpeciesLevelRecord,
  normalizeTaxonRank,
} from '../taxonRank'

describe('taxonRank helpers', () => {
  it('normalizes explicit Darwin Core taxon_rank values and nulls missing tokens', () => {
    expect(normalizeTaxonRank('genus')).toBe('GENUS')
    expect(normalizeTaxonRank('  SubSpecies ')).toBe('SUBSPECIES')
    expect(normalizeTaxonRank('FAMILY')).toBe('FAMILY')
    for (const missing of [null, undefined, '', '  ', 'Unknown', 'NA', 'nan', 'None', 'null']) {
      expect(normalizeTaxonRank(missing)).toBeNull()
    }
  })

  it('distinguishes species-level records from explicit higher ranks and legacy placeholders', () => {
    // Explicit species/infraspecific ranks
    expect(isSpeciesLevelRecord({
      scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe', taxon_rank: 'SPECIES',
    })).toBe(true)
    expect(isSpeciesLevelRecord({
      scientific_name: 'Ithomia salapia', genus: 'Ithomia', species: 'salapia', subspecies: 'derasa', taxon_rank: 'SUBSPECIES',
    })).toBe(true)

    // Legacy unranked valid species (Dore, Sanger, old GBIF JSON)
    expect(isSpeciesLevelRecord({
      scientific_name: 'Dircenna dero', genus: 'Dircenna', species: 'dero', taxon_rank: null,
    })).toBe(true)
    expect(isSpeciesLevelRecord({
      type: 'Feature',
      properties: { scientific_name: 'Mechanitis polymnia' },
    })).toBe(true)

    // Explicit higher ranks (matching process_data.py HIGHER_TAXON_RANKS)
    for (const [rank, rec] of [
      ['GENUS', { scientific_name: 'Epityches sp.', genus: 'Epityches', species: 'sp.', taxon_rank: 'GENUS' }],
      ['SUBGENUS', { scientific_name: 'Epityches sp.', genus: 'Epityches', species: 'sp.', taxon_rank: 'SUBGENUS' }],
      ['SUBTRIBE', { scientific_name: 'Godyridina', genus: 'Unknown', species: '(tribe)', taxon_rank: 'SUBTRIBE' }],
      ['TRIBE', { scientific_name: 'Ithomiini', genus: 'Unknown', species: '(tribe)', taxon_rank: 'TRIBE' }],
      ['SUBFAMILY', { scientific_name: 'Danainae', genus: 'Unknown', species: '(family)', taxon_rank: 'SUBFAMILY', tribe: null }],
      ['FAMILY', { scientific_name: 'Nymphalidae', genus: 'Unknown', species: '(family)', taxon_rank: 'FAMILY', tribe: null }],
      ['ORDER', { scientific_name: 'Lepidoptera', genus: 'Unknown', species: 'sp.', taxon_rank: 'ORDER', family: null, tribe: null }],
    ]) {
      expect(isSpeciesLevelRecord(rec), rank).toBe(false)
    }

    // Legacy unranked placeholders and curation_status === 'higher_rank_only'
    expect(isSpeciesLevelRecord({
      scientific_name: "Epityches d'Almeida, 1938",
      genus: 'Epityches',
      species: "d'Almeida,",
      curation_status: 'higher_rank_only',
    })).toBe(false)
    expect(isSpeciesLevelRecord({ scientific_name: 'Epityches sp.', genus: 'Epityches' })).toBe(false)
    expect(isSpeciesLevelRecord({ scientific_name: 'Hesperiidae (family)', genus: 'Unknown', species: '(family)', tribe: null })).toBe(false)
    expect(isSpeciesLevelRecord({ scientific_name: 'Riodinidae', genus: 'NOT_FOUND', species: 'sp.' })).toBe(false)
    expect(isSpeciesLevelRecord({ scientific_name: 'Unknown species', genus: 'Unknown', species: 'species', family: null, tribe: null })).toBe(false)
  })

  it('uses a complete binomial when the collection genus lookup failed', () => {
    const row = { genus: 'NOT_FOUND', scientific_name: 'Eresia quintilla', species: 'quintilla' }
    expect(isSpeciesLevelRecord(row)).toBe(true)
    expect(isSpeciesLevelRecord({ ...row, scientific_name: 'NOT_FOUND quintilla' })).toBe(false)
    expect(isSpeciesLevelRecord({ ...row, scientific_name: 'Genus2 annette', genus: 'Genus2', species: 'annette' })).toBe(false)
  })

  it('counts distinct species across plain records and GeoJSON features without counting higher ranks', () => {
    const records = [
      { scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe', taxon_rank: 'SPECIES' },
      { type: 'Feature', properties: { scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe', taxon_rank: null } },
      { scientific_name: 'Ithomia salapia', genus: 'Ithomia', species: 'salapia', taxon_rank: 'SUBSPECIES' },
      { scientific_name: 'Epityches sp.', genus: 'Epityches', species: 'sp.', taxon_rank: 'GENUS' },
      { scientific_name: 'Nymphalidae', genus: 'Unknown', species: '(family)', taxon_rank: 'FAMILY', tribe: null },
      { scientific_name: 'Lepidoptera', genus: 'Unknown', species: 'sp.', taxon_rank: 'ORDER', family: null, tribe: null },
      { scientific_name: "Epityches d'Almeida, 1938", genus: 'Epityches', species: "d'Almeida,", curation_status: 'higher_rank_only' },
    ]
    expect(countDistinctSpecies(records)).toBe(2)
  })

  it('selects the sole species regardless of record order and returns null for zero or multiple species', () => {
    const genusFirst = [
      { type: 'Feature', properties: { scientific_name: 'Epityches sp.', genus: 'Epityches', species: 'sp.', taxon_rank: 'GENUS' } },
      { type: 'Feature', properties: { scientific_name: 'Nymphalidae', genus: 'Unknown', species: '(family)', taxon_rank: 'FAMILY', tribe: null } },
      { type: 'Feature', properties: { scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe', taxon_rank: 'SPECIES' } },
      { type: 'Feature', properties: { scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe', taxon_rank: 'SPECIES' } },
    ]
    expect(getSingleSpeciesName(genusFirst)).toBe('Epityches eupompe')
    expect(getSingleSpeciesName([...genusFirst].reverse())).toBe('Epityches eupompe')

    // Zero species (higher ranks + legacy higher_rank_only)
    expect(getSingleSpeciesName([
      genusFirst[0],
      genusFirst[1],
      { properties: { scientific_name: "Epityches d'Almeida, 1938", genus: 'Epityches', species: "d'Almeida,", curation_status: 'higher_rank_only' } },
    ])).toBeNull()

    // Two species
    expect(getSingleSpeciesName([
      genusFirst[2],
      { properties: { scientific_name: 'Ithomia salapia', genus: 'Ithomia', species: 'salapia', taxon_rank: 'SPECIES' } },
    ])).toBeNull()

    // Legacy unranked valid species
    expect(getSingleSpeciesName([{ scientific_name: 'Dircenna dero', genus: 'Dircenna', species: 'dero', taxon_rank: null }])).toBe('Dircenna dero')
    expect(getSingleSpeciesName([])).toBeNull()
  })
})
