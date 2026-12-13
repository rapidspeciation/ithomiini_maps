// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { useGalleryData } from '../useGalleryData'
import { usePointGrouping } from '../../stores/dataPointGrouping'

describe('useGalleryData rank-aware counts', () => {
  it('excludes higher-rank, placeholder, and legacy higher_rank_only rows from species/subspecies totals while keeping all photos accessible', () => {
    const records = [
      {
        id: 'SP1', scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe',
        subspecies: 'eupompe', taxon_rank: 'SPECIES', image_url: 'https://example.org/sp1.jpg',
      },
      {
        id: 'SP2', scientific_name: 'Ithomia salapia', genus: 'Ithomia', species: 'salapia',
        subspecies: 'derasa', taxon_rank: 'SUBSPECIES', image_url: 'https://example.org/sp2.jpg',
      },
      {
        id: 'SP2_NOIMG', scientific_name: 'Ithomia salapia', genus: 'Ithomia', species: 'salapia',
        subspecies: 'travella', taxon_rank: 'SUBSPECIES', image_url: null,
      },
      {
        id: 'SP3_UNK_SSP', scientific_name: 'Dircenna dero', genus: 'Dircenna', species: 'dero',
        subspecies: 'Unknown', taxon_rank: null, image_url: 'https://example.org/sp3.jpg',
      },
      {
        id: 'GEN1', scientific_name: 'Epityches sp.', genus: 'Epityches', species: 'sp.',
        subspecies: 'Epityches sp.', taxon_rank: 'GENUS', image_url: 'https://example.org/gen1.jpg',
      },
      {
        id: 'FAM1', scientific_name: 'Nymphalidae', genus: 'Unknown', species: '(family)',
        subspecies: 'Nymphalidae', taxon_rank: 'FAMILY', tribe: null, image_url: 'https://example.org/fam1.jpg',
      },
      {
        id: 'LEG_HR', scientific_name: "Epityches d'Almeida, 1938", genus: 'Epityches', species: "d'Almeida,",
        subspecies: "Epityches d'Almeida, 1938", curation_status: 'higher_rank_only',
        image_url: 'https://example.org/leg1.jpg',
      },
    ]

    const filteredGeoJSON = ref({
      type: 'FeatureCollection',
      features: records.map(properties => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-77, -1] },
        properties,
      })),
    })
    const { groupPointsBySpecies, getSpeciesWithPhotos } = usePointGrouping(filteredGeoJSON)
    const store = {
      get filteredGeoJSON() { return filteredGeoJSON.value },
      groupPointsBySpecies,
      getSpeciesWithPhotos,
    }

    const gallery = useGalleryData(store)

    // Species & subspecies totals count only species-level taxa (and valid subspecies)
    expect(gallery.totalSpecies.value).toBe(3)
    expect(gallery.totalSubspeciesCount.value).toBe(3)

    // Total photo & filtered observation counts preserve every observation
    expect(gallery.totalIndividuals.value).toBe(6)
    expect(gallery.allFilteredTotal.value).toBe(7)
    expect(gallery.allFilteredWithoutImages.value).toBe(1)

    // All 6 photographed groups (including higher-rank & legacy rows) remain accessible in thumbnails and navigation
    expect(Object.keys(gallery.groupedBySpecies.value)).toHaveLength(6)
    expect(gallery.speciesList.value).toHaveLength(6)
    expect(gallery.groupedThumbnails.value.map(g => g.name).sort()).toEqual([
      'Dircenna dero',
      "Epityches d'Almeida, 1938",
      'Epityches eupompe',
      'Epityches sp.',
      'Ithomia salapia',
      'Nymphalidae',
    ])
  })
})
