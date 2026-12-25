import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { hostNames, sequencingText } from '../fieldLookup'

const plant = (name, rank, genus, family) => ({ host_taxon_name: name, host_taxon_rank: rank, host_plant_genus: genus, host_plant_family: family })

it('leaves out a genus or family that a more exact plant already covers', () => {
  const solanum = plant('Solanum', 'genus', 'Solanum', 'Solanaceae')
  expect(hostNames([
    plant('Solanaceae', 'family', null, 'Solanaceae'), solanum, plant('Apocynaceae', 'family', null, 'Apocynaceae'),
    plant('Cyphomandra', 'genus', 'Cyphomandra', 'Solanaceae'), plant('Solanum torvum', 'species', 'Solanum', 'Solanaceae'),
    plant('Solanum acerifolium', 'species', 'Solanum', 'Solanaceae'), plant('Solanum torvum', 'species', 'Solanum', 'Solanaceae'),
  ])).toEqual(['Solanum acerifolium', 'Solanum torvum', 'Cyphomandra', 'Apocynaceae'])
  expect(hostNames([solanum])).toEqual(['Solanum'])
  expect(hostNames([])).toEqual([])
})

it('starts the hosts of Mechanitis polymnia with species', () => {
  const { associations } = JSON.parse(readFileSync('public/data/host_plants/host_plant_associations.json', 'utf8'))
  const names = hostNames(associations.filter(entry => entry.butterfly_taxon === 'Mechanitis polymnia'))
  expect(names.slice(0, 8).every(name => name.includes(' '))).toBe(true)
  for (const covered of ['Solanaceae', 'Solanum', 'Cyphomandra', 'Lycopersicon']) expect(names).not.toContain(covered)
})

it('lists sequencing statuses only, under their display names', () => {
  expect(sequencingText({ 'Museum Specimen': 4168, Observation: 2535, Published: 501, 'Manifest only': 1343, Unverified: 317, Sequenced: 15 }))
    .toBe('Sequenced 15, Manifest only 1,343, No tube tissue logged 317')
  expect(sequencingText({ Observation: 3 })).toBe('')
  expect(sequencingText()).toBe('')
})
