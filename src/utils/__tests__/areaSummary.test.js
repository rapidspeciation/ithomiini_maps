import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AREA_CSV_COLUMNS, SPECIMEN_STATUSES, activeFilterLabels, areaCells, areaTable, butterfliesByEvidence, filterDescription, nameShortener, parseCoordinates, plantRows, recordsWithin, speciesNames, summarisePlants, summariseSpecimens } from '../areaSummary'
import { haversineDistance } from '../clusterStats'
import { rowsToCsv } from '../tableExport'

const DATA = `${process.cwd()}/public/data/`
const read = name => JSON.parse(readFileSync(DATA + name, 'utf8'))
const specimens = read('map_points_sanger.json')
const taxaBySlug = new Map(read('host_plants/host_plant_layers_manifest.json').taxa.map(taxon => [taxon.slug, taxon]))
const { associations } = read('host_plants/host_plant_associations.json')
const index = read('host_plants/area_cells/index.json')
const plantsNear = (centre, km) => recordsWithin(
  areaCells(centre, km).filter(name => name in index.cells).flatMap(name => plantRows(read(`host_plants/area_cells/${name}.json`))), centre, km)

const CUYABENO = { lat: 0.01013, lng: -76.25932 }
const ALL = ['direct', 'literature', 'needs_check'], DEFAULT = ['direct', 'literature']

describe('the area around Pozo Cuyabeno', () => {
  const here = km => recordsWithin(specimens, CUYABENO, km).map(({ row }) => row)
  const plants = (km, butterflies, evidence) => {
    const { plants, records } = summarisePlants(plantsNear(CUYABENO, km), { associations, taxaBySlug, butterflies, evidence })
    return [plants.length, records]
  }

  it.each([
    [10, 224, [4, 58, 148, 14]],
    [15, 224, [4, 58, 148, 14]],
    [25, 240, [5, 65, 156, 14]],
  ])('counts the specimens within %i km by sequencing status', (km, individuals, statuses) => {
    const summary = summariseSpecimens(here(km))
    expect(summary.individuals).toBe(individuals)
    expect(summary.statuses.map(({ status }) => status)).toEqual(SPECIMEN_STATUSES)
    expect(summary.statuses.map(({ count }) => count)).toEqual(statuses)
    expect(statuses.reduce((sum, count) => sum + count)).toBe(individuals)
  })

  it.each([
    [10, [20, 55], [19, 54], [7, 22], [1, 1], [1, 1]],
    [15, [27, 86], [25, 83], [11, 32], [3, 3], [3, 3]],
    [25, [39, 116], [37, 113], [22, 68], [7, 10], [8, 14]],
  ])('counts the plant species and records within %i km', (km, any, anyDefault, local, pair, pairAll) => {
    const pairNames = ['Mechanitis polymnia', 'Godyris zavaleta']
    expect(plants(km, null, ALL)).toEqual(any)
    expect(plants(km, null, DEFAULT)).toEqual(anyDefault)
    expect(plants(km, speciesNames(here(km)), DEFAULT)).toEqual(local)
    expect(plants(km, pairNames, DEFAULT)).toEqual(pair)
    expect(plants(km, pairNames, ALL)).toEqual(pairAll)
  })

  it('counts a plant reported under two names of one species once', () => {
    const { plants } = summarisePlants(plantsNear(CUYABENO, 25), { associations, taxaBySlug, evidence: ALL })
    expect(plants.find(({ name }) => name === 'Dilkea retusa')).toMatchObject({ reportedAs: ['Dilkea parviflora'], records: { length: 6 } })
    expect(plants.some(({ name }) => name === 'Dilkea parviflora')).toBe(false)
  })

  it('says how far the only nearby host of Godyris zavaleta is, and which records give no uncertainty', () => {
    const { plants } = summarisePlants(plantsNear(CUYABENO, 25), { associations, taxaBySlug, butterflies: ['Godyris zavaleta'], evidence: ALL })
    expect(plants.map(({ name, nearestKm }) => [name, nearestKm.toFixed(1)])).toEqual([['Cestrum nocturnum', '16.9']])
    expect(summarisePlants(plantsNear(CUYABENO, 25), { associations, taxaBySlug, evidence: ALL }).withoutUncertainty).toBe(72)
  })

  it('keeps the evidence of each butterfly on a plant they share', () => {
    const pair = ['Mechanitis mazaeus', 'Mechanitis messenoides']
    const near = plantsNear(CUYABENO, 25)
    const result = summarisePlants(near, { associations, taxaBySlug, butterflies: pair, evidence: ALL })
    const shared = result.plants.filter(({ name }) => name === 'Solanum pedemontanum')
    expect(shared).toHaveLength(1)
    expect(butterfliesByEvidence(shared[0])).toEqual([
      { evidence: 'direct', names: ['Mechanitis mazaeus'] }, { evidence: 'needs_check', names: ['Mechanitis messenoides'] }])
    // The plant and its records count once, whichever of the two is asked for.
    const alone = summarisePlants(near, { associations, taxaBySlug, butterflies: pair.slice(0, 1), evidence: ALL }).plants.find(({ name }) => name === 'Solanum pedemontanum')
    expect(shared[0].records).toHaveLength(alone.records.length)
    expect(new Set(shared[0].records.map(({ gbifID }) => gbifID)).size).toBe(alone.records.length)
    const row = areaTable({ centre: CUYABENO, radius: 25 }, summariseSpecimens([]), result, key => ({ direct: 'Observed', needs_check: 'Needs check' })[key] || key).find(({ name }) => name === 'Solanum pedemontanum')
    expect(row).toMatchObject({ strongest_evidence: 'Observed', host_of: 'Mechanitis mazaeus (Observed); Mechanitis messenoides (Needs check)' })
    // Without that level the weaker pair is gone, not promoted.
    const [plant] = summarisePlants(near, { associations, taxaBySlug, butterflies: pair, evidence: DEFAULT }).plants.filter(({ name }) => name === 'Solanum pedemontanum')
    expect(plant.butterflies).toEqual([{ name: 'Mechanitis mazaeus', evidence: 'direct' }])
  })

  it('exports counts and GBIF records but no specimen ID', () => {
    const near = here(25)
    const table = areaTable({ centre: CUYABENO, radius: 25, place: 'Pozo Cuyabeno, Ecuador' }, summariseSpecimens(near),
      summarisePlants(plantsNear(CUYABENO, 25), { associations, taxaBySlug, evidence: ALL }), key => key)
    const csv = rowsToCsv(AREA_CSV_COLUMNS, table)
    expect(csv).toContain('Host plant,Cestrum nocturnum')
    for (const { id } of near) expect(csv).not.toContain(id)
    expect(csv).not.toMatch(/\b(?:CAM|FS)[_-]?\d{3,}/)
  })
})

describe('the circle', () => {
  it('includes a record exactly on its edge', () => {
    const centre = { lat: 0, lng: -76 }, row = { lat: 0.1, lng: -76 }
    const edge = haversineDistance(0, -76, 0.1, -76)
    expect(recordsWithin([row], centre, edge)).toHaveLength(1)
    expect(recordsWithin([row], centre, edge - 1e-9)).toHaveLength(0)
  })

  it('finds across four cells what a scan of every cell finds, reading at most four', () => {
    const everything = readdirSync(`${DATA}host_plants/area_cells/`).filter(name => name !== 'index.json')
      .flatMap(name => plantRows(read(`host_plants/area_cells/${name}`)))
    const ids = near => near.map(({ row }) => `${row.slug} ${row.gbifID}`).sort()
    for (const centre of [{ lat: 0, lng: -78 }, { lat: 10.02, lng: -84.01 }, { lat: -22.98, lng: -43.02 }]) {
      expect(areaCells(centre, 25)).toHaveLength(4)
      const near = plantsNear(centre, 25)
      expect(near.length).toBeGreaterThan(0)
      expect(ids(near)).toEqual(ids(everything.map(row => ({ row, km: haversineDistance(centre.lat, centre.lng, row.lat, row.lng) })).filter(({ km }) => km <= 25)))
    }
    for (let lat = -60; lat <= 35; lat += 0.37) for (const lng of [-119.99, -77, -76.5, -30.1]) expect(areaCells({ lat, lng }, 25).length).toBeLessThanOrEqual(4)
  })

  it('names cells by their south-west corner', () => {
    expect(areaCells({ lat: 0.5, lng: -76.5 }, 10)).toEqual(['N00_W077'])
    expect(areaCells({ lat: 0, lng: -77 }, 10)).toEqual(['S01_W078', 'S01_W077', 'N00_W078', 'N00_W077'])
  })
})

describe('plant records', () => {
  const taxa = new Map([['a', { slug: 'a', rank: 'species', canonical_name: 'Solanum a' }], ['genus_b', { slug: 'genus_b', rank: 'genus', canonical_name: 'Solanum' }]])
  const link = (slug, level, rank = 'species') => ({ butterfly_taxon: 'M. x', host_taxon_slug: slug, evidence_level: level, host_id_level: rank })
  const near = [{ row: { slug: 'a', gbifID: '1', uncertainty: 30000 }, km: 1 }, { row: { slug: 'a', gbifID: '2', uncertainty: 10000 }, km: 2 }, { row: { slug: 'a', gbifID: '3', uncertainty: null }, km: 3 }, { row: { slug: 'genus_b', gbifID: '1', uncertainty: null }, km: 1 }]

  it('keeps plants known to species, with their best chosen evidence', () => {
    const links = [link('a', 'needs_check'), link('a', 'literature'), link('genus_b', 'direct', 'genus')]
    const summary = evidence => summarisePlants(near, { associations: links, taxaBySlug: taxa, evidence }).plants.map(plant => [plant.name, plant.evidence])
    expect(summary(ALL)).toEqual([['Solanum a', 'literature']])
    expect(summary(['needs_check'])).toEqual([['Solanum a', 'needs_check']])
    expect(summary(['direct'])).toEqual([])
  })

  it('hides records less certain than the radius and keeps count of those that do not say', () => {
    const result = summarisePlants(near, { associations: [link('a', 'direct')], taxaBySlug: taxa, evidence: ALL, hideWiderThanKm: 10 })
    expect(result).toMatchObject({ records: 2, withoutUncertainty: 1, hidden: 1 })
    expect(result.plants[0].nearestKm).toBe(2)
  })
})

it('reads typed coordinates', () => {
  expect(parseCoordinates('0.01013, -76.25932')).toEqual({ lat: 0.01013, lng: -76.25932 })
  expect(parseCoordinates(' 0.01013 -76.25932 ')).toEqual({ lat: 0.01013, lng: -76.25932 })
  expect(parseCoordinates('−1.5; −77')).toEqual({ lat: -1.5, lng: -77 })
  for (const text of ['', '12', 'Mindo', '95, 10', '1, 2, 3', '10, 190']) expect(parseCoordinates(text)).toBeNull()
})

it('names the filters behind the counts without repeating a specimen search', () => {
  const none = { family: [], tribe: [], genus: [], species: [], subspecies: [], mimicry: [], status: [], country: [], collectionLocation: [], sex: 'all', camidSearch: '', dateStart: null, dateEnd: null, goatCoverage: 'all', goatDataSource: [], goatChromosomeMin: null, goatChromosomeMax: null }
  expect(activeFilterLabels(none, null)).toEqual([])
  expect(activeFilterLabels({ ...none, species: ['A a', 'B b'], sex: 'male', camidSearch: 'x1' }, null)).toEqual(['A a', 'B b', '2 more'])
  expect(activeFilterLabels({ ...none, camidSearch: 'x1' }, { sw: 1 })).toEqual(['specimen search', 'selected area'])
})

it('describes every filter in the CSV, without quoting a specimen search', () => {
  const none = { family: [], tribe: [], genus: [], species: [], subspecies: [], mimicry: [], status: [], source: [], country: [], collectionLocation: [], sex: 'all', camidSearch: '', dateStart: null, dateEnd: null, goatCoverage: 'all', goatDataSource: [], goatChromosomeMin: null, goatChromosomeMax: null }
  expect(filterDescription(none, null)).toBe('none')
  expect(filterDescription({ ...none, source: ['Sanger Institute'], genus: ['Greta'], species: ['A a', 'B b', 'C c', 'D d'], taxonomyCombinators: { species: 'OR' }, sex: 'male', camidSearch: 'secret-1', dateStart: '2020-01-01' }, {}))
    .toBe('data source: Meier Group; genus: Greta; or species: A a, B b, C c, D d; sex: male; specimen search; dates: 2020-01-01 to any; selected map area')
})

it('shortens a genus only when its initial names one genus', () => {
  const short = nameShortener(['Haetera piera', 'Hyposcada illinissa', 'Heliconius numata', 'Mechanitis polymnia', 'Mechanitis mazaeus'])
  expect(['Haetera piera', 'Heliconius numata', 'Mechanitis polymnia'].map(short)).toEqual(['Haetera piera', 'Heliconius numata', 'M. polymnia'])
})
