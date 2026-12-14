// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import { buildVisiblePages, useIncrementalLimits, useTablePagination } from '../useTablePagination'

describe('useTablePagination', () => {
  it('slices pages, computes visible page ranges with ellipses, and clamps out-of-range pages', async () => {
    const rows = ref(Array.from({ length: 120 }, (_, i) => i + 1))
    const view = ref('records')
    const {
      pageSize,
      currentPage,
      totalCount,
      totalPages,
      paginatedRows,
      visiblePages,
      setPage,
    } = useTablePagination(rows, { defaultPageSize: 10, resetOn: [view] })

    expect(totalCount.value).toBe(120)
    expect(totalPages.value).toBe(12)
    expect(paginatedRows.value).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(visiblePages.value).toEqual([1, 2, '...', 12])

    setPage(6)
    expect(currentPage.value).toBe(6)
    expect(paginatedRows.value[0]).toBe(51)
    expect(visiblePages.value).toEqual([1, '...', 5, 6, 7, '...', 12])

    // Shrinking rows clamps currentPage within the new page range.
    rows.value = [1, 2, 3]
    await nextTick()
    expect(totalPages.value).toBe(1)
    expect(currentPage.value).toBe(1)

    // Changing pageSize or resetOn source resets back to page 1.
    rows.value = Array.from({ length: 60 }, (_, i) => i + 1)
    await nextTick()
    setPage(4)
    expect(currentPage.value).toBe(4)
    view.value = 'species'
    await nextTick()
    expect(currentPage.value).toBe(1)

    setPage(3)
    pageSize.value = 25
    await nextTick()
    expect(currentPage.value).toBe(1)
    expect(paginatedRows.value).toHaveLength(25)
  })

  it('builds compact page lists without ellipses for small page counts', () => {
    expect(buildVisiblePages(1, 0)).toEqual([])
    expect(buildVisiblePages(2, 5)).toEqual([1, 2, 3, 4, 5])
    expect(buildVisiblePages(10, 12)).toEqual([1, '...', 9, 10, 11, 12])
  })

  it('increments and resets per-group limits in useIncrementalLimits', () => {
    const { getLimit, showMore, resetLimits } = useIncrementalLimits(20)
    expect(getLimit('Sequenced')).toBe(20)
    showMore('Sequenced')
    expect(getLimit('Sequenced')).toBe(40)
    expect(getLimit('Tissue only')).toBe(20)
    resetLimits()
    expect(getLimit('Sequenced')).toBe(20)
  })
})
