import { computed, ref, watch } from 'vue'

/**
 * Compute page button list with ellipsis gaps for a pagination bar.
 * @param {number} current
 * @param {number} total
 * @returns {(number | '...')[]}
 */
export function buildVisiblePages(current, total) {
  const pages = []
  if (total <= 7) {
    for (let i = 1; i <= total; i++) pages.push(i)
    return pages
  }

  pages.push(1)
  if (current > 3) pages.push('...')

  const start = Math.max(2, current - 1)
  const end = Math.min(total - 1, current + 1)
  for (let i = start; i <= end; i++) pages.push(i)

  if (current < total - 2) pages.push('...')
  pages.push(total)
  return pages
}

/**
 * Shared client-side pagination state for table views.
 * @param {import('vue').Ref<any[]> | import('vue').ComputedRef<any[]>} rows
 * @param {{ defaultPageSize?: number, resetOn?: any[] }} [options]
 */
export function useTablePagination(rows, options = {}) {
  const pageSize = ref(options.defaultPageSize ?? 50)
  const currentPage = ref(1)

  const totalCount = computed(() => rows.value?.length ?? 0)
  const totalPages = computed(() => Math.ceil(totalCount.value / pageSize.value))

  const paginatedRows = computed(() => {
    const list = rows.value ?? []
    const start = (currentPage.value - 1) * pageSize.value
    return list.slice(start, start + pageSize.value)
  })

  const visiblePages = computed(() => buildVisiblePages(currentPage.value, totalPages.value))

  function resetPage() {
    currentPage.value = 1
  }

  function setPage(page) {
    const maxPage = Math.max(1, totalPages.value)
    currentPage.value = Math.min(Math.max(1, page), maxPage)
  }

  watch(totalPages, (nextTotal) => {
    const maxPage = Math.max(1, nextTotal)
    if (currentPage.value > maxPage) currentPage.value = maxPage
  })

  watch(pageSize, resetPage)

  if (options.resetOn?.length) {
    watch(options.resetOn, resetPage)
  }

  return {
    pageSize,
    currentPage,
    totalCount,
    totalPages,
    paginatedRows,
    visiblePages,
    setPage,
    resetPage,
  }
}

/**
 * Shared progressive "Show more" slice limits keyed by group label.
 * @param {number} [step]
 */
export function useIncrementalLimits(step = 20) {
  const limits = ref({})

  const getLimit = (key) => limits.value[key] ?? step

  const showMore = (key) => {
    limits.value = {
      ...limits.value,
      [key]: getLimit(key) + step,
    }
  }

  const resetLimits = () => {
    limits.value = {}
  }

  return {
    limits,
    getLimit,
    showMore,
    resetLimits,
  }
}
