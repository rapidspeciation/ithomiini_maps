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
  filterHostPlantEvidenceRows,
  groupHostPlantAssociations,
  hostDisplayTitle,
  hostEvidenceCsvValue,
  hostPlantsByHostIdLevel,
  hostRankLabel,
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

  it('shows how many places GBIF has, not the limited number of map points', () => {
    const plant = { slug: 'solanum torvum', canonical_name: 'Solanum torvum', rank: 'species', occurrence_count: 2000 }
    expect(taxonRows([association('a', 'Solanum torvum')], [{ ...plant, gbif_record_count: 4160 }])[0])
      .toMatchObject({ gbif_records: 4160, mapped: true })
    expect(taxonRows([association('a', 'Solanum torvum')], [plant])[0].gbif_records).toBe(2000)
    expect(taxonRows([association('a', 'Solanum torvum')])[0]).toMatchObject({ gbif_records: 0, mapped: false })
  })

  it('says "Genus only" once and counts the points on a genus map', () => {
    const genus = { slug: 'echites', canonical_name: 'Echites', rank: 'genus', occurrence_count: 2000, gbif_record_count: 2355 }
    const [row] = taxonRows([association('a', 'Echites', { host_taxon_rank: 'genus', host_id_level: 'genus' })], [genus])
    expect(row.gbif_records).toBe(2000)
    expect(hostEvidenceCsvValue(row, 'host_rank')).toBe('Genus only')
    const title = hostDisplayTitle({ ...row, rank: row.host_rank })
    expect(title).toMatch(/^Genus only; /)
    expect(title).toContain('2,000 map points')
    expect(title).not.toContain('GBIF records')
    expect([hostRankLabel('species', 'species'), hostRankLabel('species', 'genus')]).toEqual(['Species', 'species / genus'])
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
      evidence_display: 'Primary literature (verified)',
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

  it('labels a source by the paper its URL belongs to', () => {
    const beccaloni = 'Beccaloni et al. 2008'
    const catalogue = { source_citation: `${beccaloni}, Catalogue`, doi_or_url: 'https://example.org/catalogue' }
    const rows = taxonRows([
      association('a', 'Solanum torvum', { ...catalogue, citation_for_ui: beccaloni }),
      // Another paper's DOI under the catalogue's label.
      association('b', 'Solanum hayesii', { citation_for_ui: beccaloni, source_citation: 'Muriel et al. 2011, Actualidades' }),
      // One label on two URLs: the catalogue's page takes the catalogue's name, the paper's own page keeps its name.
      association('c', 'Solanum asperum', { ...catalogue, citation_for_ui: 'Carvalho 2021' }),
      association('d', 'Solanum hirtum', { ...catalogue, citation_for_ui: 'Carvalho 2021', doi_or_url: 'https://example.org/carvalho' }),
      // A label with a single URL is left alone.
      association('e', 'Solanum rugosum', { ...catalogue, citation_for_ui: 'Tavares et al. 2014' }),
    ])
    expect(Object.fromEntries(rows.map(row => [row.id, row.source]))).toEqual({
      a: beccaloni, b: 'Muriel et al. 2011', c: beccaloni, d: 'Carvalho 2021', e: 'Tavares et al. 2014',
    })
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

    expect(associations).toHaveLength(2546)
    expect(rows).toHaveLength(1764)
    expect(records(rows)).toBe(2546)
    expect(new Set(rows.map(row => row.butterfly)).size).toBe(193)
    const tribeOf = new Map(associations.map(a => [a.butterfly_taxon, { tribe: a.butterfly_tribe }]))
    expect(countBy([...tribeOf.values()], 'tribe')).toEqual({ Ithomiini: 120, Heliconiini: 67, Haeterini: 6 })
    expect([covered('genus').length, records(covered('genus'))]).toEqual([129, 157])
    expect([covered('family').length, records(covered('family'))]).toEqual([47, 61])
    expect(kept).toHaveLength(1588)
    expect(countBy(kept, 'host_id_level')).toEqual({ species: 1537, genus: 49, family: 2 })
    expect(countBy(rows, 'evidence_level')).toEqual({ direct: 526, literature: 1035, needs_check: 203 })

    const polymnia = rowsFor(kept, 'Mechanitis polymnia')
    expect(records(rowsFor(rows, 'Mechanitis polymnia'))).toBe(98)
    expect(countBy(polymnia, 'host_id_level')).toEqual({ species: 55, family: 1 })
    expect(countBy(polymnia, 'evidence_level')).toEqual({ direct: 27, literature: 27, needs_check: 2 })
    const loreta = rowsFor(kept, 'Dircenna loreta')
    expect(records(rowsFor(rows, 'Dircenna loreta'))).toBe(6)
    expect(countBy(loreta, 'host_id_level')).toEqual({ species: 5 })
    expect(countBy(loreta, 'evidence_level')).toEqual({ direct: 4, literature: 1 })
    expect(countBy(rowsFor(kept, 'Heliconius charithonia'), 'evidence_level')).toEqual({ direct: 8, literature: 29 })
    expect(countBy(rowsFor(kept, 'Haetera piera'), 'evidence_level')).toEqual({ direct: 3, needs_check: 1 })
    expect(countBy(rowsFor(kept, 'Yramea cytheris'), 'evidence_level')).toEqual({ literature: 1 })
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
        for (const name of (byId.get(id).host_plant_name_verbatim || '').split('; ')) expect(row.reported_as).toContain(name)
      }
      expect(new Set(names).size).toBe(names.length)
    }
    expect(JSON.stringify([...raw, ...rows])).not.toMatch(/Exact butterfly-host-rank|current CSV/)
  })

  it.each([false, true])('counts exactly the host plants it lists (with covered ones: %s)', (includeOverlapping) => {
    const rows = buildHostPlantButterflyRows(taxonRows(associations, taxa), { includeOverlapping })
    expect(rows).toHaveLength(193)
    for (const row of rows) {
      const drawer = hostPlantsByHostIdLevel(row.hostPlants)
      expect(row.counts).toEqual({ species: drawer.species.length, genus: drawer.genus.length, family: drawer.family.length })
      expect(row.host_count).toBe(row.counts.species + row.counts.genus + row.counts.family)
    }
    const polymnia = rows.find(row => row.butterfly === 'Mechanitis polymnia')
    expect(polymnia.counts).toEqual({ species: 55, genus: includeOverlapping ? 3 : 0, family: includeOverlapping ? 2 : 1 })
    expect(polymnia.source_record_count).toBe(98)
    if (includeOverlapping) {
      expect(polymnia.consolidation).toBe('60 host names from 98 source records (see Evidence rows for individual citations). '
        + 'Dashed: already covered by a more precise host of this butterfly.')
      expect(rows.some(row => row.hides_stronger_genus_record)).toBe(false)
      return
    }
    expect(rows.filter(row => row.hides_stronger_genus_record).map(row => row.butterfly).sort())
      .toEqual(['Aeria eurimedia', 'Dircenna adina', 'Greta andromica', 'Haetera piera', 'Hypoleria ocalea', 'Ithomia iphianassa',
        'Ithomia salapia', 'Pseudoscada timna', 'Pteronymia artena', 'Pteronymia vestilla', 'Scada karschina', 'Scada zibia'])
    expect(polymnia.consolidation)
      .toBe('Consolidated from 98 source records (36 additional records for listed hosts, 5 overlapping genus-only records, 1 overlapping family-only record)')
    expect(rows.find(row => row.butterfly === 'Dircenna loreta').consolidation)
      .toBe('Consolidated from 6 source records (1 overlapping genus-only record)')
  })

  it('cites the same source for a record in both modes, also under the Source filter', () => {
    const merged = taxonRows(associations, taxa)
    const raw = buildHostPlantEvidenceRows(new Set(associations.map(a => a.butterfly_taxon)), store)
    const muriel = 'https://doi.org/10.17533/udea.acbi.14326'
    const labelsAt = (rows, url) => new Set(rows.flatMap(row => row.sourceLinks).filter(link => link.url === url).map(link => link.label))
    expect(labelsAt(raw, muriel)).toEqual(new Set(['Muriel et al. 2011']))
    expect(labelsAt(merged, muriel)).toEqual(new Set(['Muriel et al. 2011']))

    const mergedOf = new Map(merged.flatMap(row => row.source_ids.map(id => [id, row])))
    for (const row of raw) expect(mergedOf.get(row.id).sourceLinks).toContainEqual(row.sourceLinks[0])
    for (const source of ['muriel', 'beccaloni', 'costa 1999', 'carvalho']) {
      const found = filterHostPlantEvidenceRows(raw, { source })
      expect(found.length).toBeGreaterThan(0)
      expect(new Set(filterHostPlantEvidenceRows(merged, { source }).map(row => row.id)))
        .toEqual(new Set(found.map(row => mergedOf.get(row.id).id)))
    }
    expect(filterHostPlantEvidenceRows(raw, { source: 'muriel' }).filter(row => row.sourceLinks[0].url === muriel)).toHaveLength(10)
  })

  it('gives the sidebar picker the same counts as the default table', () => {
    const table = buildHostPlantButterflyRows(taxonRows(associations, taxa))
    const options = new Map(store.getButterflyOptionsForHostPlants().map(option => [option.value, option]))
    expect(options.size).toBe(193)
    for (const row of table) expect(options.get(row.butterfly).hostIdCounts).toEqual(row.counts)
    expect(options.get('Mechanitis polymnia').meta)
      .toBe('27 observed · 27 reported · 2 needs check')
    // The map's genus overlay still finds the covered genera.
    expect(store.getTaxaForButterflies(['Mechanitis polymnia'], {
      hostIdLevels: ['genus'], evidenceLevels: ['direct', 'literature', 'needs_check'],
    }).map(taxon => taxon.canonical_name)).toContain('Solanum')
  })

  it('groups without a taxon list', () => {
    expect(groupHostPlantAssociations(associations).filter(group => !group.overlap)).toHaveLength(1588)
  })
})

describe('the five evidence tiers of the audited table', () => {
  const data = readData('host_plant_associations.json').associations
  let store
  beforeEach(() => {
    setActivePinia(createPinia())
    store = useHostPlantStore()
    store.associations = data
    store.taxa = readData('host_plant_layers_manifest.json').taxa
  })
  const rowsFor = names => buildHostPlantEvidenceRows(new Set(names), store)
  const all = () => rowsFor(data.map(row => row.butterfly_taxon))

  it('gives every record its tier and locality', () => {
    const rows = all()
    const count = (key, value) => rows.filter(row => row[key] === value).length
    expect(store.evidenceTiers.map(({ key }) => count('evidence_tier', key))).toEqual([307, 279, 1709, 52, 199])
    expect(store.localityScopes.map(({ key }) => count('locality_scope', key))).toEqual([2129, 235, 117, 15, 50])
    expect(rows.every(row => row.locality_display)).toBe(true)
  })
  it('filters by tier, by locality and by the older evidence value', () => {
    const rows = all()
    expect(filterHostPlantEvidenceRows(rows, { confidence: 'captive_experimental' })).toHaveLength(52)
    expect(filterHostPlantEvidenceRows(rows, { confidence: 'needs_check' })).toHaveLength(251)
    expect(filterHostPlantEvidenceRows(rows, { locality_scope: 'nearctic_only' })).toHaveLength(15)
  })
  it('shows the three Datura stramonium records as plain catalogue records', () => {
    const datura = data.filter(row => row.host_taxon_name === 'Datura stramonium')
    const rows = rowsFor(datura.map(row => row.butterfly_taxon)).filter(row => row.host === 'Datura stramonium')
    expect(rows.map(row => row.id).sort()).toEqual(['assoc_0500', 'assoc_0572', 'assoc_0714'])
    for (const row of rows) {
      expect(row).toMatchObject({ evidence_tier: 'catalogue_record', evidence_display: 'Authoritative catalogue', evidence_level: 'literature' })
      expect([row.evidence_display, row.evidence, row.notes, row.locality_display].join(' ')).not.toMatch(/doubtful|needs check|needs verif/i)
    }
  })
  it('says why a doubted record is doubted', () => {
    const doubted = all().filter(row => row.evidence_tier === 'needs_verification')
    expect(doubted.filter(row => !row.noteItems.length)).toEqual([])
  })
})
