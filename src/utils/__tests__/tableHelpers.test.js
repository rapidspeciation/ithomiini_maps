// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useTableSort } from '../../composables/useTableSort'
import { activeColumnFilters, matchesColumn } from '../tableFilters'
import { downloadCsv, rowsToCsv } from '../tableExport'

afterEach(() => {
  vi.restoreAllMocks()
})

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

it('escapes CSV labels and cells, supports CRLF/LF newlines, and toggles UTF-8 BOM', async () => {
  const columns = [{ label: 'Name, ID', value: row => row.name }, { label: 'N', value: row => row.count }]
  expect(rowsToCsv(columns, [{ name: 'Doré "A"', count: 0 }, { name: 'x\ny' }]))
    .toBe('"Name, ID",N\r\n"Doré ""A""",0\r\n"x\ny",')
  expect(rowsToCsv(columns, [{ name: 'Greta oto', count: 2 }], { newline: '\n' }))
    .toBe('"Name, ID",N\nGreta oto,2')

  const blobSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  downloadCsv('excel.csv', 'id,name\r\n1,Greta')
  downloadCsv('r_export.csv', 'id,name\n1,Greta', { bom: false })

  const excelBytes = new Uint8Array(await blobSpy.mock.calls[0][0].arrayBuffer())
  const rBytes = new Uint8Array(await blobSpy.mock.calls[1][0].arrayBuffer())
  expect([...excelBytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  expect([...rBytes.slice(0, 2)]).toEqual([0x69, 0x64]) // "id" without BOM
})
