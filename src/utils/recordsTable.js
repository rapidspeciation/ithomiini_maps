import { isSpeciesLevelRecord } from './taxonRank'
import { displaySourceLabel, displayStatusLabel } from './constants'
import { mimicryLabel } from './mimicry'
import { dateOverlaps, parseDate, startOfYear } from './dateHelpers'
import {
  chromosomeOverlapsRange,
  formatChromosomeCount,
  getChromosomeBounds,
  getCorrectionInfo,
} from './goatHelpers'
import { compareValues } from '../composables/useTableSort'
import { matchesColumn } from './tableFilters'

export const RANGE_FILTER_FIELDS = [
  'goat_chromosome_min',
  'goat_chromosome_max',
  'date_year_min',
  'date_year_max',
]

export const DEFAULT_VISIBLE_RECORD_COLUMNS = {
  photo: true,
  id: true,
  scientific_name: true,
  subspecies: true,
  goat_chromosome: true,
  goat_genome: false,
  sex: true,
  mimicry_ring: true,
  sequencing_status: true,
  source: true,
  spatial_check: true,
  curated: true,
  observation_date: true,
  country: true,
  lat: false,
  lng: false,
}

export const RECORD_COLUMNS = [
  { key: 'photo', label: 'Photo', width: '70px' },
  { key: 'id', label: 'ID', width: '120px' },
  { key: 'scientific_name', label: 'Species', width: '200px' },
  { key: 'subspecies', label: 'Subspecies', width: '130px' },
  { key: 'goat_chromosome', label: 'Chr', title: 'Reported chromosome count (GoaT)', width: '100px' },
  { key: 'goat_genome', label: 'GoaT', width: '100px', title: 'Species genome (GoaT) — species-level genomic data, not this individual' },
  { key: 'sex', label: 'Sex', width: '70px' },
  { key: 'mimicry_ring', label: 'Mimicry Ring', width: '120px' },
  { key: 'sequencing_status', label: 'Sequencing / Record type', width: '170px', title: 'Meier Group sequencing stage or other record type' },
  { key: 'source', label: 'Source', width: '130px' },
  { key: 'spatial_check', label: 'Coordinate check', width: '150px', title: 'Automated check flagging coordinates outside the Neotropical study area or over ocean (>5 km from land)' },
  { key: 'curated', label: 'Name updated', width: '135px', title: 'Automated taxonomic name harmonization (synonym, spelling fix, or rename) — does not imply specialist specimen re-identification' },
  { key: 'observation_date', label: 'Date', width: '130px' },
  { key: 'country', label: 'Country', width: '100px' },
  { key: 'lat', label: 'Latitude', width: '90px' },
  { key: 'lng', label: 'Longitude', width: '90px' },
]

export const SPECIES_COLUMNS = [
  { key: 'scientific_name', label: 'Species', width: '200px' },
  { key: 'records', label: 'Records', width: '80px' },
  { key: 'goat_status', label: 'GoaT data basis', width: '130px', title: 'Whether species GoaT metrics are measured directly for this species or estimated from relatives' },
  { key: 'chromosome_number', label: 'Chr', title: 'Reported chromosome count (GoaT)', width: '70px' },
  { key: 'haploid_number', label: 'n', width: '60px' },
  { key: 'genome_size', label: 'Genome Size', width: '120px' },
  { key: 'assembly_level', label: 'Assembly', width: '120px' },
  { key: 'bioproject', label: 'BioProject', width: '130px' },
]

const RECORD_FILTER_PLACEHOLDERS = {
  id: 'Filter ID...',
  scientific_name: 'Filter species...',
  subspecies: 'Filter...',
  goat_chromosome: 'e.g. 30 or 20-40',
  goat_genome: 'measured/est.',
  sex: 'Filter...',
  mimicry_ring: 'Filter...',
  sequencing_status: 'Filter...',
  source: 'Filter...',
  spatial_check: 'Filter...',
  curated: 'Filter...',
  observation_date: 'e.g. 2023',
  country: 'Filter...',
  lat: 'Filter...',
  lng: 'Filter...',
}

export const getRecordFilterPlaceholder = (key) => RECORD_FILTER_PLACEHOLDERS[key] || 'Filter...'

export const displaySubspecies = (row) => (
  row?.subspecies && row.subspecies !== row.scientific_name ? row.subspecies : ''
)

export const getSpatialCheck = (row) => row.spatial_check || 'OK'

export const getSpatialCheckTooltip = (row) => {
  const status = getSpatialCheck(row)
  if (status === 'OK') {
    return 'Coordinates fall on land within the Neotropical study area'
  }
  if (status.startsWith('Not checked')) {
    return '0.25° (~28 km) published grid-cell centroid; point-level ocean screening is not applied'
  }
  return 'Flagged by automated coordinate check (outside Neotropical study area or >5 km offshore)'
}

export function filterRecordRows(data, activeFilters, columnFilters, store) {
  if (!activeFilters.length) return data

  return data.filter(row =>
    activeFilters.every(([col, val]) => {
      if (col === 'mimicry_ring') return matchesColumn(row.mimicry_ring, val, true)
      if (col === 'photo') {
        const hasPhoto = !!store.getPhotoForItem(row)
        return val === 'has' ? hasPhoto : !hasPhoto
      }

      if (col === 'goat_chromosome') {
        const chr = store.getChromosomeNumber(row.scientific_name)
        if (!chr) return false
        if (val.includes('-')) {
          const [minRaw, maxRaw] = val.split('-')
          const min = minRaw !== '' ? Number(minRaw) : null
          const max = maxRaw !== '' ? Number(maxRaw) : null
          return chromosomeOverlapsRange(chr, min, max)
        }
        return formatChromosomeCount(chr).includes(val) || String(chr.value).includes(val)
      }

      if (col === 'goat_genome') {
        const hasDirect = store.hasDirectGoatData(row.scientific_name)
        const hasData = store.hasGoatData(row.scientific_name)
        const status = hasDirect ? 'direct' : hasData ? 'estimated' : 'none'
        return status === val
      }

      if (col === 'observation_date') {
        const dateStr = row.observation_date || ''
        if (val === '__year_range__' || val === '__year_min__' || val === '__year_max__') {
          // The years as a window [1 Jan min, 1 Jan max+1): a GBIF range is kept when any of its days is inside.
          const minYear = parseInt(columnFilters.date_year_min)
          const maxYear = parseInt(columnFilters.date_year_max)
          const from = Number.isFinite(minYear) ? startOfYear(minYear) : null
          const to = Number.isFinite(maxYear) ? startOfYear(maxYear + 1) : null
          return dateOverlaps(dateStr, from, to)
        }
        return dateStr.toLowerCase().includes(val)
      }

      if (col === 'curated') {
        const info = getCorrectionInfo(row)
        const type = info ? info.type.toLowerCase() : ''
        return type.includes(val)
      }

      if (col === 'spatial_check') {
        return matchesColumn(getSpatialCheck(row), val, true)
      }

      if (col === 'subspecies') {
        return matchesColumn(displaySubspecies(row), val)
      }

      return matchesColumn(row[col], val)
    })
  )
}

export function compareRecordRows(a, b, column, direction, store) {
  let valA = a[column] || ''
  let valB = b[column] || ''

  if (column === 'lat' || column === 'lng') {
    valA = parseFloat(valA) || 0
    valB = parseFloat(valB) || 0
  } else if (column === 'curated') {
    const infoA = getCorrectionInfo(a)
    const infoB = getCorrectionInfo(b)
    valA = infoA ? infoA.type : ''
    valB = infoB ? infoB.type : ''
  } else if (column === 'observation_date') {
    const dateA = parseDate(valA)
    const dateB = parseDate(valB)
    if (!dateA && !dateB) return 0
    if (!dateA) return 1
    if (!dateB) return -1
    valA = dateA.getTime()
    valB = dateB.getTime()
  } else if (column === 'goat_chromosome') {
    const chrA = store.getChromosomeNumber(a.scientific_name)
    const chrB = store.getChromosomeNumber(b.scientific_name)
    valA = getChromosomeBounds(chrA)?.min ?? -1
    valB = getChromosomeBounds(chrB)?.min ?? -1
  } else if (column === 'goat_genome') {
    valA = store.hasDirectGoatData(a.scientific_name) ? 2 : store.hasGoatData(a.scientific_name) ? 1 : 0
    valB = store.hasDirectGoatData(b.scientific_name) ? 2 : store.hasGoatData(b.scientific_name) ? 1 : 0
  } else if (column === 'subspecies') {
    valA = displaySubspecies(a).toLowerCase()
    valB = displaySubspecies(b).toLowerCase()
  } else {
    valA = String(valA).toLowerCase()
    valB = String(valB).toLowerCase()
  }

  return compareValues(valA, valB, direction)
}

export function buildSpeciesRows(rawData, store) {
  const speciesMap = new Map()
  for (const row of rawData) {
    const name = row.scientific_name
    if (!isSpeciesLevelRecord(row)) continue
    const existing = speciesMap.get(name)
    if (existing) {
      existing.records++
      continue
    }

    const goat = store.getGoatForSpecies(name)
    const chr = store.getChromosomeNumber(name)
    const chrBounds = getChromosomeBounds(chr)
    const haploidRecord = chr?.source === 'direct' ? chr : goat?.haploid_number ?? null
    const hasDirect = store.hasDirectGoatData(name)
    const hasData = store.hasGoatData(name)

    speciesMap.set(name, {
      scientific_name: name,
      records: 1,
      chromosome_number: chr?.value ?? null,
      chromosome_min: chrBounds?.min ?? null,
      chromosome_max: chrBounds?.max ?? null,
      chromosome_display: chr ? formatChromosomeCount(chr) : null,
      chr_source: chr?.source ?? null,
      genome_size: goat?.genome_size?.value ?? null,
      genome_size_source: goat?.genome_size?.source ?? null,
      haploid_number: haploidRecord ? formatChromosomeCount(haploidRecord) : null,
      haploid_source: haploidRecord?.source ?? null,
      assembly_level: goat?.assembly_level?.value ?? null,
      assembly_chromosomes: goat?.assembly_chromosomes ?? null,
      bioproject: goat?.bioproject?.value ?? null,
      goat_status: hasDirect ? 'Measured' : hasData ? 'Estimated' : 'No data',
      taxon_id: goat?.taxon_id ?? null,
    })
  }

  return [...speciesMap.values()]
}

export function filterSpeciesRows(data, activeFilters) {
  const active = activeFilters.filter(([key]) => key !== 'photo')
  if (!active.length) return data

  return data.filter(sp =>
    active.every(([col, val]) => {
      if (col === 'goat_status') {
        const status = sp.goat_status.toLowerCase()
        if (val === 'direct') return status === 'measured' || status === 'direct'
        if (val === 'estimated') return status === 'estimated'
        if (val === 'none') return status === 'no data'
        return status.includes(val)
      }
      if (col === 'chromosome_number' || col === 'goat_chromosome') {
        if (sp.chromosome_number == null) return false
        const chrObj = {
          value: sp.chromosome_number,
          min: sp.chromosome_min ?? sp.chromosome_number,
          max: sp.chromosome_max ?? sp.chromosome_number,
          source: sp.chr_source || 'direct',
        }
        if (val.includes('-')) {
          const [minRaw, maxRaw] = val.split('-')
          const min = minRaw !== '' ? Number(minRaw) : null
          const max = maxRaw !== '' ? Number(maxRaw) : null
          return chromosomeOverlapsRange(chrObj, min, max)
        }
        return (sp.chromosome_display || String(sp.chromosome_number)).includes(val)
          || String(sp.chromosome_number).includes(val)
      }
      if (col === 'genome_size') {
        if (val === 'has') return sp.genome_size != null
        if (val === 'none') return sp.genome_size == null
        return sp.genome_size != null
      }
      if (col === 'assembly_level') {
        if (!val) return true
        return (sp.assembly_level || '').toLowerCase() === val.toLowerCase()
      }
      if (col === 'bioproject') {
        if (val === 'has') return !!sp.bioproject
        if (val === 'no' || val === 'none') return !sp.bioproject
        return String(sp.bioproject || '').toLowerCase().includes(val)
      }
      return matchesColumn(sp[col], val)
    })
  )
}

export function compareSpeciesRows(a, b, col, direction) {
  let valA, valB

  if (col === 'goat_chromosome' || col === 'chromosome_number') {
    valA = a.chromosome_min ?? a.chromosome_number ?? -1
    valB = b.chromosome_min ?? b.chromosome_number ?? -1
  } else if (col === 'genome_size') {
    valA = a.genome_size ?? -1
    valB = b.genome_size ?? -1
  } else if (col === 'records') {
    valA = a.records
    valB = b.records
  } else {
    valA = String(a[col] || '').toLowerCase()
    valB = String(b[col] || '').toLowerCase()
  }

  return compareValues(valA, valB, direction)
}

export function buildGenusDirectRanges(datasetSpecies, store) {
  const ranges = {}

  for (const name of datasetSpecies) {
    const genus = name.split(' ')[0]
    if (ranges[genus]) continue

    let min = Infinity
    let max = -Infinity
    const directSpp = []
    for (const sp of datasetSpecies) {
      if (!sp.startsWith(genus + ' ')) continue
      const cn = store.getChromosomeNumber(sp)
      if (cn?.source === 'direct' && cn.value != null) {
        const bounds = getChromosomeBounds(cn)
        if (bounds.min < min) min = bounds.min
        if (bounds.max > max) max = bounds.max
        directSpp.push(sp)
      }
    }

    ranges[genus] = directSpp.length >= 1 && min !== max
      ? { min, max, count: directSpp.length, species: directSpp }
      : null
  }
  return ranges
}

export function getChrTooltip(scientificName, store, genusDirectRanges) {
  const chr = store.getChromosomeNumber(scientificName)
  if (!chr) return ''
  if (chr.source === 'direct') {
    const isRange = chr.min != null && chr.max != null && chr.min !== chr.max
    if (isRange) {
      const rangeText = `Direct literature haploid (n) range: ${chr.min}–${chr.max}`
      return chr.count > 1 ? `${rangeText} (${chr.count} sources)` : rangeText
    }
    return chr.count > 1 ? `Direct measurement (${chr.count} sources)` : 'Direct measurement'
  }
  const genus = scientificName.split(' ')[0]
  const range = genusDirectRanges[genus] || null
  if (range) {
    return `Estimated (${chr.aggregation_rank || 'genus'}). Genus ${genus} has ${range.min}–${range.max} chromosomes from ${range.count} species with direct counts`
  }
  return `Estimated from ${chr.aggregation_rank || 'relatives'}`
}

export function getGenomeSummary(scientificName, store, genusDirectRanges) {
  const goat = store.getGoatForSpecies(scientificName)
  if (!goat) return null
  const hasDirect = store.hasDirectGoatData(scientificName)
  const parts = []
  if (goat.genome_size) {
    let gs = store.formatGenomeSize(goat.genome_size.value)
    if (goat.genome_size.source !== 'direct' && goat.genome_size.aggregation_rank) {
      gs += ` (est. from ${goat.genome_size.aggregation_rank})`
    }
    parts.push(gs)
  }
  const cn = store.getChromosomeNumber(scientificName)
  if (cn) {
    let chr = `Chr ${formatChromosomeCount(cn)}`
    if (cn.source === 'direct') {
      if (cn.count) chr += ` (${cn.count} source${cn.count > 1 ? 's' : ''})`
    } else {
      const genus = scientificName.split(' ')[0]
      const range = genusDirectRanges[genus] || null
      if (range) chr += ` (est., genus: ${range.min}–${range.max})`
      else chr += ` (est. from ${cn.aggregation_rank || 'relatives'})`
    }
    parts.push(chr)
  }
  if (goat.busco_completeness?.source === 'direct') {
    parts.push(`BUSCO ${goat.busco_completeness.value}%`)
  }
  if (goat.assembly_level?.source === 'direct') {
    parts.push(goat.assembly_level.value)
  }
  return {
    hasDirect,
    label: hasDirect ? 'Measured' : 'Est.',
    detail: parts.join(' · '),
  }
}

export function recordCsvValue(row, key, store, genusDirectRanges) {
  switch (key) {
    case 'subspecies': return displaySubspecies(row)
    case 'goat_chromosome': {
      const chr = store.getChromosomeNumber(row.scientific_name)
      if (!chr) return ''
      return chr.source === 'direct' && chr.min != null && chr.max != null && chr.min !== chr.max
        ? formatChromosomeCount(chr)
        : (chr.value ?? '')
    }
    case 'goat_genome': return getGenomeSummary(row.scientific_name, store, genusDirectRanges)?.label ?? ''
    case 'mimicry_ring': return mimicryLabel(row)
    case 'sequencing_status': return row.sequencing_status ? displayStatusLabel(row.sequencing_status) : ''
    case 'source': return displaySourceLabel(row.source)
    case 'spatial_check': return getSpatialCheck(row)
    case 'curated': return getCorrectionInfo(row)?.type ?? ''
    case 'lat': return row.lat ?? ''
    case 'lng': return row.lng ?? ''
    default: return row[key] ?? ''
  }
}

export function speciesCsvValue(sp, key, store) {
  if (key === 'genome_size') return sp.genome_size != null ? store.formatGenomeSize(sp.genome_size) : ''
  if (key === 'chromosome_number') return sp.chromosome_display ?? sp.chromosome_number ?? ''
  if (key === 'haploid_number') {
    if (sp.haploid_number == null) return ''
    return sp.haploid_source === 'ancestor' ? `${sp.haploid_number} (est.)` : sp.haploid_number
  }
  return sp[key] ?? ''
}
