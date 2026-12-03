export type TableRow = { id: string; cells: string[] }

export const PAGE_SIZE = 25

const FILTERABLE = ['Status', 'State', 'Service tier', 'Service', 'Document']

/** The first column worth offering as a filter, or -1. */
export function filterColumnIndex(columns: readonly string[]): number {
  for (const name of FILTERABLE) {
    const index = columns.indexOf(name)
    if (index >= 0) return index
  }
  return -1
}

export function filterRows(rows: readonly TableRow[], search: string, column: number, value: string): TableRow[] {
  const needle = search.trim().toLowerCase()
  return rows.filter((row) =>
    (value === '' || row.cells[column] === value)
    && (needle === '' || row.cells.some((cell) => cell.toLowerCase().includes(needle))))
}

/** Clamps the page so a shrinking result set never shows an empty page. */
export function paginate<Row>(rows: readonly Row[], page: number, size = PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const current = Math.min(Math.max(page, 1), pages)
  const start = (current - 1) * size
  return { rows: rows.slice(start, start + size), page: current, pages, first: rows.length ? start + 1 : 0, last: Math.min(start + size, rows.length) }
}
