import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useHostPlantStore } from '../../stores/hostPlants'
import {
  buildHostPlantButterflyRows,
  buildHostPlantEvidenceRows,
  buildHostPlantTaxonRows,
  cleanHostNote,
  compactSourceLabel,
  groupHostPlantAssociations,
  hostDisplayTitle,
  hostPlantsByHostIdLevel,
  nonOverlappingHostRows,
} from '../hostPlantTable'

const TODO = 'Exact butterfly-host-rank key appears 2 times in current CSV; UI should merge citations or deduplicate display.'
const readData = (file) => JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/host_plants', file), 'utf8'))

const association = (id, host, overrides = {}) => ({
  id,
  butterfly_taxon: 'Greta oto',
  host_taxon_name: host,
  host_taxon_rank: 'species',
  host_taxon_slug: host.toLowerCase(),
  host_id_level: 'species',
  host_plant_family: 'Solanaceae',
  host_plant_name_verbatim: host,
  evidence_level: 'literature',
  evidence_detail: `Detail ${id}`,
  confidence: 'medium',
  citation_for_ui: `Paper ${id}`,
  doi_or_url: `https://example.org/${id}`,
  ...overrides,
})

let store
beforeEach(() => {
  setActivePinia(createPinia())
  store = useHostPlantStore()
})

const taxonRows = (associations, taxa = []) => {
  store.associations = associations
  store.taxa = taxa
  return buildHostPlantTaxonRows(new Set(associations.map(a => a.butterfly_taxon)), store)
}

const countBy = (rows, key) => rows.reduce((counts, row) => ({ ...counts, [row[key]]: (counts[row[key]] || 0) + 1 }), {})

describe('host plant rows', () => {
  it('strips the pipeline reminder and keeps the rest of the note', () => {
    expect(cleanHostNote(`Colombian Andes.  ${TODO}`)).toBe('Colombian Andes.')
    expect(cleanHostNote(TODO)).toBe('')
    expect(cleanHostNote('Reared in the lab.')).toBe('Reared in the lab.')
    expect(cleanHostNote(null)).toBe('')
  })

  it('merges records of one butterfly, host and rank without losing a source', () => {
    const [row, ...rest] = taxonRows([
      association('a', 'Solanum torvum', { evidence_level: 'needs_check', notes_for_web_app: `Andes.  ${TODO}` }),
      association('b', 'solanum  torvum', {
        evidence_level: 'direct', confidence: 'high', host_plant_name_verbatim: 'Solanum torvum?', evidence_basis: TODO,
        notes_for_web_app: TODO, caveats: 'Captive.',
      }),
      association('c', 'Solanum torvum', { evidence_detail: 'Detail a', citation_for_ui: 'Paper a', doi_or_url: 'https://example.org/a' }),
    ])
    expect(rest).toEqual([])
    expect(row).toMatchObject({
      host_id_level: 'species',
      evidence_level: 'direct',
      evidence_display: 'Observed',
      confidence: 'high',
      source_record_count: 3,
      source_ids: ['b', 'c', 'a'],
      reported_as: 'Solanum torvum?; Solanum torvum',
      evidence: 'Detail b; Detail a',
      source: 'Paper b; Paper a',
      sourceLinks: [
        { label: 'Paper b', url: 'https://example.org/b' },
        { label: 'Paper a', url: 'https://example.org/a' },
      ],
      notes: 'Captive.; Andes.',
    })
  })

  it('names each source when one label covers two URLs', () => {
    const [row] = taxonRows([
      association('a', 'Solanum torvum', { citation_for_ui: 'Beccaloni et al. 2008', source_citation: 'Beccaloni et al. 2008, Catalogue' }),
      association('b', 'Solanum torvum', { citation_for_ui: 'Beccaloni et al. 2008', source_citation: 'Muriel et al. 2011, Actualidades' }),
    ])
    expect(row.sourceLinks).toEqual([
      { label: 'Beccaloni et al. 2008', url: 'https://example.org/a' },
      { label: 'Muriel et al. 2011', url: 'https://example.org/b' },
    ])
    expect(compactSourceLabel('Giraldo et al. 2012; Beccaloni et al. 2008')).toBe('Giraldo et al. 2012')
  })

  it('finds genus and family rows covered by a finer host of the same butterfly only', () => {
    const genus = { host_id_level: 'genus', host_taxon_rank: 'genus' }
    const family = { host_id_level: 'family', host_taxon_rank: 'family' }
    const rows = taxonRows([
      association('sp', 'Solanum torvum'),
      association('covered', 'SOLANUM', genus),
      association('novel', 'Cestrum', genus),
      association('fam', 'Solanaceae', family),
      association('other', 'Solanum', { ...genus, butterfly_taxon: 'Ithomia salapia' }),
      association('otherFam', 'Solanaceae', { ...family, butterfly_taxon: 'Ithomia salapia' }),
      association('lone', 'Apocynaceae', { ...family, host_plant_family: 'Apocynaceae' }),
    ])
    expect(Object.fromEntries(rows.map(row => [row.id, row.overlap]))).toEqual({
      sp: null, covered: 'species', novel: null, fam: 'species', other: null, otherFam: 'genus', lone: null,
    })
    expect(hostDisplayTitle(rows.find(row => row.id === 'covered'))).toContain('Already covered by a named species in this genus')
  })

  it('uses the taxon genus when the reported name starts differently', () => {
    const rows = taxonRows([
      association('sp', '× torvum', { host_taxon_slug: 'x' }),
      association('gen', 'Solanum', { host_id_level: 'genus', host_taxon_rank: 'genus' }),
    ], [{ slug: 'x', genus: 'Solanum' }])
    expect(rows.find(row => row.id === 'gen').overlap).toBe('species')
  })
})

describe('host plant rows on the published data', () => {
  const { associations } = readData('host_plant_associations.json')
  const { taxa } = readData('host_plant_layers_manifest.json')
  const rowsFor = (rows, butterfly) => rows.filter(row => row.butterfly === butterfly)

  it('matches the audited totals', () => {
    const rows = taxonRows(associations, taxa)
    const kept = nonOverlappingHostRows(rows)
    const covered = level => rows.filter(row => row.overlap && row.host_id_level === level)
    const records = list => list.reduce((sum, row) => sum + row.source_record_count, 0)

    expect(associations).toHaveLength(863)
    expect(rows).toHaveLength(769)
    expect(records(rows)).toBe(863)
    expect(new Set(rows.map(row => row.butterfly)).size).toBe(112)
    expect([covered('genus').length, records(covered('genus'))]).toEqual([84, 127])
    expect([covered('family').length, records(covered('family'))]).toEqual([22, 37])
    expect(kept).toHaveLength(663)
    expect(countBy(kept, 'host_id_level')).toEqual({ species: 644, genus: 19 })
    expect(countBy(rows, 'evidence_level')).toEqual({ direct: 303, literature: 427, needs_check: 39 })

    const polymnia = rowsFor(kept, 'Mechanitis polymnia')
    expect(records(rowsFor(rows, 'Mechanitis polymnia'))).toBe(61)
    expect(countBy(polymnia, 'host_id_level')).toEqual({ species: 47 })
    expect(countBy(polymnia, 'evidence_level')).toEqual({ direct: 31, literature: 15, needs_check: 1 })
    const loreta = rowsFor(kept, 'Dircenna loreta')
    expect(records(rowsFor(rows, 'Dircenna loreta'))).toBe(6)
    expect(countBy(loreta, 'host_id_level')).toEqual({ species: 5 })
    expect(countBy(loreta, 'evidence_level')).toEqual({ direct: 3, literature: 2 })
  })

  it('keeps every record, source URL and reported name, and shows no pipeline reminder', () => {
    const rows = taxonRows(associations, taxa)
    const raw = buildHostPlantEvidenceRows(new Set(associations.map(a => a.butterfly_taxon)), store)
    expect(raw.map(row => row.id)).toEqual(associations.map(a => a.id))
    expect(rows.flatMap(row => row.source_ids).sort()).toEqual(associations.map(a => a.id).sort())
    const byId = new Map(associations.map(a => [a.id, a]))
    for (const row of rows) {
      const urls = new Set(row.sourceLinks.map(link => link.url))
      const names = row.reported_as.split('; ')
      for (const id of row.source_ids) {
        expect(urls).toContain(byId.get(id).doi_or_url)
        expect(row.reported_as).toContain(byId.get(id).host_plant_name_verbatim || '')
      }
      expect(new Set(names).size).toBe(names.length)
    }
    expect(JSON.stringify([...raw, ...rows])).not.toMatch(/Exact butterfly-host-rank|current CSV/)
  })

  it.each([false, true])('counts exactly the host plants it lists (with covered ones: %s)', (includeOverlapping) => {
    const rows = buildHostPlantButterflyRows(taxonRows(associations, taxa), { includeOverlapping })
    expect(rows).toHaveLength(112)
    for (const row of rows) {
      const drawer = hostPlantsByHostIdLevel(row.hostPlants)
      expect(row.counts).toEqual({ species: drawer.species.length, genus: drawer.genus.length, family: drawer.family.length })
      expect(row.host_count).toBe(row.counts.species + row.counts.genus + row.counts.family)
    }
    const polymnia = rows.find(row => row.butterfly === 'Mechanitis polymnia')
    expect(polymnia.counts).toEqual({ species: 47, genus: includeOverlapping ? 3 : 0, family: 0 })
    expect(polymnia.source_record_count).toBe(61)
    expect(polymnia.consolidation)
      .toBe('Consolidated from 61 source records (6 repeated citations, 8 overlapping genus-only records)')
    expect(rows.find(row => row.butterfly === 'Dircenna loreta').consolidation)
      .toBe('Consolidated from 6 source records (1 overlapping genus-only record)')
  })

  it('gives the sidebar picker the same counts as the default table', () => {
    const table = buildHostPlantButterflyRows(taxonRows(associations, taxa))
    const options = new Map(store.getButterflyOptionsForHostPlants().map(option => [option.value, option]))
    expect(options.size).toBe(112)
    for (const row of table) expect(options.get(row.butterfly).hostIdCounts).toEqual(row.counts)
    expect(options.get('Mechanitis polymnia').meta)
      .toBe('47 species · 0 genus · 0 family · 31 observed · 15 reported · 1 needs check')
    // The map's genus overlay still finds the covered genera.
    expect(store.getTaxaForButterflies(['Mechanitis polymnia'], {
      hostIdLevels: ['genus'], evidenceLevels: ['direct', 'literature', 'needs_check'],
    }).map(taxon => taxon.canonical_name)).toContain('Solanum')
  })

  it('groups without a taxon list', () => {
    expect(groupHostPlantAssociations(associations).filter(group => !group.overlap)).toHaveLength(663)
  })
})
