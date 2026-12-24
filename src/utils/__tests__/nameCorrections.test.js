import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import {
  buildAliasesBySpecies,
  canonicalizeSpeciesQuery,
  getAliasesForSpecies,
  nameCorrectionSearchEntries,
} from '../nameCorrections'
import { getCorrectionInfo, normalizeChromosomeRecord } from '../goatHelpers'
import { useDatasetStore } from '../../stores/datasetStore'
import { useFilterStore } from '../../stores/filterStore'

// The shipped read-only search alias table and GoaT genomic lookup.
const shipped = JSON.parse(readFileSync(
  resolve(import.meta.dirname, '../../../public/data/taxonomy_search_aliases.json'),
  'utf8',
))
const goatJson = JSON.parse(readFileSync(
  resolve(import.meta.dirname, '../../../public/data/goat_lepidoptera.json'),
  'utf8',
))

const record = (scientificName, subspecies, extra = {}) => ({
  id: 'R1',
  scientific_name: scientificName,
  genus: scientificName.split(' ')[0],
  species: scientificName.split(' ')[1],
  subspecies,
  ...extra,
})

describe('taxonomy_search_aliases.json (read-only helpers)', () => {
  it('contains non-cyclic aliases with citations and maps key legacy names to canonical species', () => {
    expect(shipped.aliases.length).toBeGreaterThanOrEqual(300)
    const oldNames = new Set(shipped.aliases.map(entry => entry.old_name))
    expect(oldNames.size).toBe(shipped.aliases.length)
    for (const entry of shipped.aliases) {
      expect(oldNames.has(entry.current_name)).toBe(false)
      expect(entry.canonical_species).toBeTruthy()
      expect(entry.reference).not.toBe('')
    }

    expect(canonicalizeSpeciesQuery('Agraulis vanillae', shipped.aliases)).toBe('Dione vanillae')
    expect(canonicalizeSpeciesQuery('Greta oto', shipped.aliases)).toBe('Greta morgane')
    expect(canonicalizeSpeciesQuery('Speyeria nokomis', shipped.aliases)).toBe('Argynnis nokomis')
    expect(canonicalizeSpeciesQuery('Placidina euryanassa', shipped.aliases)).toBe('Pagyris euryanassa')
    expect(canonicalizeSpeciesQuery('Heteroscada reckia', shipped.aliases)).toBe('Scada reckia')
    expect(canonicalizeSpeciesQuery('Mechanitis polymnia', shipped.aliases)).toBe('Mechanitis polymnia')
  })

  it('produces search entries and per-species binomial aliases', () => {
    const entries = nameCorrectionSearchEntries(shipped.aliases)
    expect(entries).toContainEqual(expect.objectContaining({
      oldName: 'Mechanitis messenoides holmgreni',
      currentName: 'Mechanitis messenoides deceptus',
      accepted: 'Mechanitis messenoides',
    }))
    expect(getAliasesForSpecies('Pagyris euryanassa', shipped.aliases)).toEqual(
      expect.arrayContaining(['Placidina euryanassa', 'Placidula euryanassa']),
    )
    expect(buildAliasesBySpecies(shipped.aliases).get('Epityches ferra')).toContain('Aremfoxia ferra')
  })

  it('renders prep-time name_correction provenance via getCorrectionInfo without runtime mutation', () => {
    const untouched = record('Mechanitis polymnia', 'proceriformis')
    expect(getCorrectionInfo(untouched)).toBeNull()

    const prepCurated = record('Melinaea lilis', 'imitata', {
      scientific_name_original: 'Melinaea ethra',
      curation_status: 'synonym_resolved',
      name_correction: {
        recorded_as: 'Melinaea ethra imitata',
        reference: 'van der Heijden et al. 2025',
      },
    })
    expect(getCorrectionInfo(prepCurated)).toMatchObject({
      type: 'Renamed',
      originalName: 'Melinaea ethra',
      recordedAs: 'Melinaea ethra imitata',
      reference: 'van der Heijden et al. 2025',
    })
  })
})

describe('read-only aliases in stores & GoaT synonym fallback', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    window.history.replaceState({}, '', '/')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    window.history.replaceState({}, '', '/')
  })

  it('does NOT mutate record names at load time (zero load-time mutations)', async () => {
    const rows = [
      record('Agraulis vanillae', null, { id: 'D1', source: 'Dore et al. (2022)' }),
      record('Mechanitis polymnia', 'proceriformis', { id: 'D2', source: 'Dore et al. (2022)' }),
    ]
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).endsWith('map_points_dore.json')) {
        return { ok: true, headers: { get: () => null }, body: null, text: async () => JSON.stringify(rows) }
      }
      return { ok: false, status: 404 }
    }))

    const dataset = useDatasetStore()
    dataset.setSearchAliases(shipped.aliases)
    await dataset.loadSource('Dore et al. (2022)')
    // Records keep their exact prep-time scientific_name; no runtime rename happens on load.
    expect(dataset.allFeatures.map(item => item.scientific_name)).toEqual([
      'Agraulis vanillae',
      'Mechanitis polymnia',
    ])
    expect(dataset.allFeatures[0].name_correction).toBeUndefined()
  })

  it('finds canonical species when old synonyms are searched in species autocomplete', () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
    const dataset = useDatasetStore()
    const filters = useFilterStore()
    dataset.setSearchAliases(shipped.aliases)
    dataset.allFeatures = [
      record('Mechanitis messenoides', 'deceptus', { family: 'Nymphalidae', tribe: 'Ithomiini', source: 'Sanger Institute' }),
      record('Dione vanillae', 'vanillae', { family: 'Nymphalidae', tribe: 'Heliconiini', source: 'Sanger Institute' }),
      record('Greta morgane', 'oto', { family: 'Nymphalidae', tribe: 'Ithomiini', source: 'Sanger Institute' }),
      record('Pagyris euryanassa', null, { family: 'Nymphalidae', tribe: 'Ithomiini', source: 'Sanger Institute' }),
      record('Scada reckia', 'reckia', { family: 'Nymphalidae', tribe: 'Ithomiini', source: 'Sanger Institute' }),
    ]
    const search = query => filters.filterSpeciesOptions(filters.speciesFilterOptions, query)

    expect(search('holmgreni')).toEqual([
      expect.objectContaining({
        value: 'Mechanitis messenoides',
        synonymMeta: 'old name: Mechanitis mazaeus holmgreni, now Mechanitis messenoides deceptus (+1 more)',
      }),
    ])
    expect(search('Agraulis vanillae')).toEqual([
      expect.objectContaining({ value: 'Dione vanillae', synonym: 'Agraulis vanillae' }),
    ])
    expect(search('Greta oto')).toEqual([
      expect.objectContaining({ value: 'Greta morgane', synonym: 'Greta oto' }),
    ])
    expect(search('Placidina euryanassa')).toEqual([
      expect.objectContaining({ value: 'Pagyris euryanassa', synonym: 'Placidina euryanassa' }),
    ])
    expect(search('Heteroscada reckia')).toEqual([
      expect.objectContaining({ value: 'Scada reckia', synonym: 'Heteroscada reckia' }),
    ])
  })

  it('canonicalizes legacy ?sp= URL params both eagerly and when aliases load asynchronously', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
    const dataset = useDatasetStore()
    const filters = useFilterStore()

    // Case 1: restoreFiltersFromURL() runs BEFORE aliases arrive, then aliases load
    window.history.replaceState({}, '', '/?sp=Agraulis+vanillae,Greta+oto,Speyeria+nokomis')
    filters.restoreFiltersFromURL()
    expect(filters.filters.species).toEqual(['Agraulis vanillae', 'Greta oto', 'Speyeria nokomis'])

    dataset.setSearchAliases(shipped.aliases)
    await nextTick()
    expect(filters.filters.species).toEqual(['Dione vanillae', 'Greta morgane', 'Argynnis nokomis'])

    // Case 2: aliases already loaded before restoreFiltersFromURL()
    window.history.replaceState({}, '', '/?sp=Agraulis+vanillae,Dione+vanillae')
    filters.restoreFiltersFromURL()
    expect(filters.filters.species).toEqual(['Dione vanillae'])
  })

  it('falls back to known binomial synonyms in GoaT for the 4 old-name-only species', () => {
    const dataset = useDatasetStore()
    dataset.setSearchAliases(shipped.aliases)
    dataset.goatSpecies = goatJson.species
    dataset.goatLoaded = true

    for (const [canonical, oldBinomial] of [
      ['Epityches ferra', 'Aremfoxia ferra'],
      ['Hyalenna perasippa', 'Hyalenna perasippe'],
      ['Ollantaya olerioides', 'Oleria olerioides'],
      ['Pagyris euryanassa', 'Placidina euryanassa'],
    ]) {
      expect(goatJson.species[canonical]).toBeUndefined()
      expect(goatJson.species[oldBinomial]).toBeDefined()
      expect(dataset.hasGoatData(canonical)).toBe(true)
      expect(dataset.getGoatForSpecies(canonical)).toEqual(goatJson.species[oldBinomial])
      expect(dataset.getChromosomeNumber(canonical)).toEqual(normalizeChromosomeRecord(goatJson.species[oldBinomial]))
    }

    // Direct match always wins over any synonym fallback
    expect(dataset.getGoatForSpecies('Mechanitis polymnia')).toEqual(goatJson.species['Mechanitis polymnia'])
  })
})
