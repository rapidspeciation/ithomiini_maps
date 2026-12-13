// @vitest-environment node
import { expect, it } from 'vitest'
import { ref } from 'vue'
import { useTableSort } from '../../composables/useTableSort'
import { activeColumnFilters, matchesColumn } from '../tableFilters'
import { rowsToCsv } from '../tableExport'

it('sorts the first numeric column without mutating the source and ignores disabled columns', () => {
  const data = ref([[2], [11], [1]])
  const { sortedData, sortDirection, toggleSort } = useTableSort(data, {
    defaultSortKey: 0, unsortableColumns: ['photo'],
  })
  expect(sortedData.value).toEqual([[1], [2], [11]])
  expect(toggleSort('photo')).toBe(false)
  expect(sortDirection.value).toBe('asc')
  toggleSort(0)
  expect(sortedData.value).toEqual([[11], [2], [1]])
  expect(data.value).toEqual([[2], [11], [1]])
  data.value = [[1], [4]]
  expect(sortedData.value).toEqual([[4], [1]])
})

it('normalizes active filters, excluding auxiliary ranges and distinguishing partial and exact matches', () => {
  const active = activeColumnFilters({ genus: '  GrEtA ', yearMin: 2021, id: ' ', count: 0 }, ['yearMin'])
  expect(active).toEqual([['genus', 'greta'], ['count', '0']])
  expect(matchesColumn('Greta oto', 'greta')).toBe(true)
  expect(matchesColumn('Greta oto', 'greta', true)).toBe(false)
  expect(matchesColumn('Greta', 'greta', true)).toBe(true)
  expect(matchesColumn(0, '0')).toBe(true)
  expect(matchesColumn(null, 'null')).toBe(false)
})

it('escapes CSV labels and cells and preserves zero, UTF-8 and row order', () => {
  const columns = [{ label: 'Name, ID', value: row => row.name }, { label: 'N', value: row => row.count }]
  expect(rowsToCsv(columns, [{ name: 'Doré "A"', count: 0 }, { name: 'x\ny' }]))
    .toBe('"Name, ID",N\r\n"Doré ""A""",0\r\n"x\ny",')
})
