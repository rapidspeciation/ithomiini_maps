import { inject, provide } from 'vue'

const COLUMN_RESIZE_KEY = Symbol('tableColumnResize')
const COLUMN_FILTERS_KEY = Symbol('tableColumnFilters')

export function provideTableColumnResize(context) {
  provide(COLUMN_RESIZE_KEY, context)
}

export function useTableColumnResize() {
  return inject(COLUMN_RESIZE_KEY)
}

export function provideTableColumnFilters(context) {
  provide(COLUMN_FILTERS_KEY, context)
}

export function useTableColumnFilters() {
  return inject(COLUMN_FILTERS_KEY)
}
