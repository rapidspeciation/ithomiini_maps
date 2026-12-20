// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  computeClusterStats,
  countUniqueIndividuals,
  dedupePointsByIndividual
} from '../clusterStats'

describe('clusterStats individual counting', () => {
  it('counts duplicate records with the same occurrence id as one individual', () => {
    const points = [
      { id: 'gbif-1', scientific_name: 'Mechanitis polymnia', image_url: 'a.jpg' },
      { id: 'gbif-1', scientific_name: 'Mechanitis polymnia', image_url: 'b.jpg' },
      { id: 'gbif-2', scientific_name: 'Mechanitis polymnia' }
    ]

    expect(countUniqueIndividuals(points)).toBe(2)
    expect(dedupePointsByIndividual(points)).toHaveLength(2)
  })

  it('counts rows with placeholder specimen IDs as separate individuals', () => {
    const points = [
      { id: 'Unknown', scientific_name: 'Mechanitis messenoides' },
      { id: 'Unknown', scientific_name: 'Mechanitis messenoides' },
      { id: 'NOT GIVEN', scientific_name: 'Ithomia salapia' },
      { id: 'NOT GIVEN', scientific_name: 'Ithomia salapia' },
      { id: 'CAM071479', scientific_name: 'Ithomia salapia' },
      { id: 'CAM071479', scientific_name: 'Ithomia salapia' },
    ]

    expect(countUniqueIndividuals(points)).toBe(5)
    expect(dedupePointsByIndividual(points)).toHaveLength(5)
  })

  it('keeps unkeyed records separate to avoid undercounting unknown individuals', () => {
    const points = [
      { scientific_name: 'Mechanitis polymnia' },
      { scientific_name: 'Mechanitis polymnia' },
      { gbifID: '123', scientific_name: 'Mechanitis polymnia' },
      { gbifID: '123', scientific_name: 'Mechanitis polymnia' }
    ]

    expect(countUniqueIndividuals(points)).toBe(3)
    expect(dedupePointsByIndividual(points)).toHaveLength(3)
  })

  it('reports raw records separately from unique individuals in cluster stats', () => {
    const features = [
      {
        geometry: { coordinates: [-78.5, -0.2] },
        properties: { id: 'occ-1', scientific_name: 'Mechanitis polymnia', country: 'Ecuador' }
      },
      {
        geometry: { coordinates: [-78.5, -0.2] },
        properties: { id: 'occ-1', scientific_name: 'Mechanitis polymnia', country: 'Ecuador' }
      },
      {
        geometry: { coordinates: [-78.6, -0.3] },
        properties: { id: 'occ-2', scientific_name: 'Ithomia agnosia', country: 'Ecuador' }
      }
    ]

    const stats = computeClusterStats(features, -0.25, -78.55)

    expect(stats.recordCount).toBe(3)
    expect(stats.individualCount).toBe(2)
    expect(stats.specimenCount).toBe(2)
    expect(stats.locationCount).toBe(2)
  })

  it('excludes genus-only, higher-rank and legacy higher_rank_only observations from speciesCount while keeping record totals', () => {
    const mixedFeatures = [
      {
        geometry: { coordinates: [-75.36, -11.03] },
        properties: { id: 'sp-1', scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe', taxon_rank: 'SPECIES', country: 'Peru' },
      },
      {
        geometry: { coordinates: [-75.36, -11.03] },
        properties: { id: 'gen-1', scientific_name: 'Epityches sp.', genus: 'Epityches', species: 'sp.', taxon_rank: 'GENUS', country: 'Peru' },
      },
      {
        geometry: { coordinates: [-75.37, -11.04] },
        properties: { id: 'ord-1', scientific_name: 'Lepidoptera', genus: 'Unknown', species: 'sp.', taxon_rank: 'ORDER', family: null, tribe: null, country: 'Peru' },
      },
      {
        geometry: { coordinates: [-75.37, -11.04] },
        properties: { id: 'leg-1', scientific_name: "Epityches d'Almeida, 1938", genus: 'Epityches', species: "d'Almeida,", curation_status: 'higher_rank_only', country: 'Peru' },
      },
    ]

    const mixed = computeClusterStats(mixedFeatures, -11.035, -75.365)
    expect(mixed.recordCount).toBe(4)
    expect(mixed.individualCount).toBe(4)
    expect(mixed.speciesCount).toBe(1)
    expect(mixed.speciesMap.size).toBe(4)

    const higherOnly = computeClusterStats(mixedFeatures.slice(1), -11.035, -75.365)
    expect(higherOnly.recordCount).toBe(3)
    expect(higherOnly.individualCount).toBe(3)
    expect(higherOnly.speciesCount).toBe(0)
  })

  it('counts locationCount using the configured site grouping grid', () => {
    const features = [
      { geometry: { coordinates: [0.0001, 0.0001] }, properties: { id: 'a', scientific_name: 'Mechanitis polymnia' } },
      { geometry: { coordinates: [0.0037, 0.0001] }, properties: { id: 'b', scientific_name: 'Mechanitis polymnia' } },
      { geometry: { coordinates: [0.0540, 0.0001] }, properties: { id: 'c', scientific_name: 'Mechanitis polymnia' } },
    ]
    expect(computeClusterStats(features, 0, 0.02, { gridKm: 0 }).locationCount).toBe(3)
    expect(computeClusterStats(features, 0, 0.02, { gridKm: 1 }).locationCount).toBe(2)
    expect(computeClusterStats(features, 0, 0.02, { gridKm: 10 }).locationCount).toBe(1)
  })
})
