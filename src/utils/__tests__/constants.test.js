import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDatasetStore } from '../../stores/datasetStore'
import { SOURCE_COLORS, displaySourceLabel, displayStatusLabel } from '../constants'
import { COMBINED_GROUP } from '../colorPlan'

describe('data sources and statuses', () => {
  it('gives each of the four sources one label and one color of its own', () => {
    setActivePinia(createPinia())
    const sources = Object.keys(useDatasetStore().sourceConfig)
    expect(sources.map(displaySourceLabel).sort()).toEqual(
      ['Doré et al. (2022)', 'GBIF (Museums & other)', 'Meier Group', 'iNaturalist'])
    const colors = sources.map(source => SOURCE_COLORS[source])
    expect(new Set([...colors, COMBINED_GROUP.color]).size).toBe(5)
    expect(SOURCE_COLORS['GBIF (Museums & other)']).toBe('#59BDF2')
    expect(COMBINED_GROUP.color).toBe('#A89F94')
    expect(Object.keys(SOURCE_COLORS).filter(source => /UNAM|Other Institutions/.test(source))).toEqual([])
  })

  it('never shows the internal name of a specimen without logged tissue', () => {
    expect(displayStatusLabel('Unverified')).toBe('No tube tissue logged')
  })
})
