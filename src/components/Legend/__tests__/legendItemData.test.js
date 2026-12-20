// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { useLegendBaseData, useLegendDisplayData } from '../useLegendItemData'

// The legend's own counts and species groups, from the composable Legend.vue uses (replaces legendLogic.test.js,
// which tested copies of these functions written inside the test).
const record = (scientific_name, subspecies) => ({ properties: { scientific_name, subspecies } })
const features = [
  record('Mechanitis polymnia', 'casabranca'),
  record('Mechanitis polymnia', 'casabranca'),
  record('Mechanitis polymnia', 'veritabilis'),
  record('Mechanitis menapis', 'isthmia'),
  record('Methona confusa', 'lysimnia'),
  record('Methona confusa', 'lysimnia'),
  record('Methona confusa', 'Unknown'),
  record('Methona confusa', 'NA'),
]

function legend(hiddenItems = []) {
  const dataStore = { displayGeoJSON: { features }, colorBy: 'subspecies', colorByAttribute: 'subspecies' }
  const legendStore = { hiddenItems, effectiveGroupBy: 'species', isGrouped: true }
  return useLegendBaseData(dataStore, legendStore, false)
}

describe('legend counts and groups (useLegendBaseData)', () => {
  it('counts the records of each subspecies, leaving Unknown and NA out', () => {
    expect(legend().legendCounts.value).toEqual({ casabranca: 2, veritabilis: 1, isthmia: 1, lysimnia: 2 })
  })

  it('a hidden legend item is not counted, in the list or within its species group', () => {
    const { legendCounts, getGroupItemCount } = legend(['lysimnia'])
    expect(legendCounts.value).toEqual({ casabranca: 2, veritabilis: 1, isthmia: 1 })
    expect(getGroupItemCount('Methona confusa', 'lysimnia')).toBe(0)
    expect(getGroupItemCount('Mechanitis polymnia', 'casabranca')).toBe(2)
  })

  it('groups each subspecies under its species, without an Unknown row', () => {
    const { itemGroupMap, getGroupForItem, getGroupsForItem } = legend()
    expect(Object.fromEntries(Object.entries(itemGroupMap.value).map(([group, items]) => [group, [...items].sort()])))
      .toEqual({
        'Mechanitis polymnia': ['casabranca', 'veritabilis'],
        'Mechanitis menapis': ['isthmia'],
        'Methona confusa': ['lysimnia'],
      })
    expect(getGroupsForItem('casabranca')).toEqual(['Mechanitis polymnia'])
    expect(getGroupForItem('isthmia')).toBe('Mechanitis menapis')
    expect(getGroupForItem('Unknown')).toBeNull()
  })

  it('has no counts or groups before data is loaded', () => {
    const base = useLegendBaseData({ displayGeoJSON: null, colorByAttribute: 'subspecies' },
      { hiddenItems: [], effectiveGroupBy: 'species', isGrouped: true }, false)
    expect(base.legendCounts.value).toEqual({})
    expect(base.itemGroupMap.value).toEqual({})
  })

  it('sums only truncated colored species in morePointCount without double-counting Other or Unknown rows', () => {
    const colored = Array.from({ length: 12 }, (_, i) => `Sp ${i + 1}`)
    const speciesFeatures = [
      ...colored.flatMap((name, i) => Array.from({ length: 20 - i }, () => record(name, 'sub'))),
      ...Array.from({ length: 50 }, () => record('Rare species', 'sub')),
      ...Array.from({ length: 7 }, () => record('Unknown', 'Unknown')),
    ]
    const activeColorMap = Object.fromEntries(colored.map((name, i) => [name, `#${String(i).padStart(6, '0')}`]))
    const dataStore = {
      displayGeoJSON: { features: speciesFeatures },
      colorBy: 'species',
      colorByAttribute: 'scientific_name',
      activeColorMap,
      baseColorMap: activeColorMap,
      coloredLabels: new Set(colored),
      colorPlan: { hasOther: true, otherCount: 1, otherColor: '#94a3b8' },
    }
    const legendStore = {
      hiddenItems: [],
      effectiveGroupBy: 'none',
      isGrouped: false,
      showCounts: true,
      sortBy: 'abundance',
      sortOrder: 'desc',
      customLabels: {},
      customColors: {},
      collapsedSpecies: [],
      isItemVisible: () => true,
      getSpeciesDisplayName: () => '',
      displayNameFormat: 'full',
      groupingSettings: { showHeaders: true },
      isNonTaxonomyGroupBy: false,
    }
    const base = useLegendBaseData(dataStore, legendStore, false)
    const display = useLegendDisplayData(base, dataStore, legendStore, () => 10, ref(true))
    // 12 colored species with maxVisible=10 -> 2 truncated species (Sp 11 = 10, Sp 12 = 9 -> sum = 19)
    // Other (50) and Unknown (7) are rendered as separate rows and MUST NOT be added to morePointCount!
    expect(display.moreCount.value).toBe(2)
    expect(display.morePointCount.value).toBe(19)
  })
})
