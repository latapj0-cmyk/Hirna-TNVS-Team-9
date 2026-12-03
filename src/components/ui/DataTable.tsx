import { useState, type ReactNode } from 'react'
import { Button } from './Button.tsx'
import { FilterSelect, SearchField } from './Field.tsx'
import { EmptyState } from './StateViews.tsx'
import { filterColumnIndex, filterRows, paginate, type TableRow } from './tableLogic.ts'

type Props = {
  caption: string
  columns: string[]
  rows: TableRow[]
  /** Records that exist at the source; may exceed the number loaded. */
  total: number
  selectedId?: string | null
  onSelect?: (row: TableRow) => void
  renderCell?: (column: string, value: string) => ReactNode
  /** Column names to offer as filters. By default the first recognised column. */
  filters?: string[]
}

export function DataTable({ caption, columns, rows, total, selectedId, onSelect, renderCell, filters }: Props) {
  const [search, setSearch] = useState('')
  const [chosen, setChosen] = useState<Record<number, string>>({})
  const [page, setPage] = useState(1)

  const filterable = (filters?.map((name) => columns.indexOf(name)) ?? [filterColumnIndex(columns)]).filter((index) => index >= 0)
  const selects = filterable.map((column) => {
    const options = [...new Set(rows.map((row) => row.cells[column]))].sort()
    // A refresh can remove the filtered value; fall back to all rows rather than hiding everything.
    return { column, options, value: options.includes(chosen[column]) ? chosen[column] : '' }
  })
  const matches = selects.reduce((found, { column, value }) => filterRows(found, '', column, value), filterRows(rows, search, -1, ''))
  const view = paginate(matches, page)

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 p-3">
        <SearchField label={`Search ${caption.toLowerCase()}`} value={search} onChange={(value) => { setSearch(value); setPage(1) }} />
        {selects.map(({ column, options, value }) => options.length > 1 && (
          <FilterSelect key={column} label={columns[column]} value={value} options={options} onChange={(next) => { setChosen({ ...chosen, [column]: next }); setPage(1) }} />
        ))}
      </div>

      {total > rows.length && (
        <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          {rows.length} of {total} records are loaded. Search and filters cover only the loaded records.
        </p>
      )}

      {matches.length === 0 ? (
        <EmptyState message="No records match your search or filter." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{caption}</caption>
            <thead className="bg-slate-50">
              <tr>
                {columns.map((name) => (
                  <th key={name} scope="col" className="border-b border-slate-200 px-4 py-2.5 text-xs font-semibold tracking-wide whitespace-nowrap text-slate-600 uppercase">{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.map((row) => {
                const selected = row.id === selectedId
                return (
                  <tr
                    key={row.id}
                    onClick={onSelect && (() => onSelect(row))}
                    className={`border-b border-slate-100 last:border-0 ${onSelect ? 'cursor-pointer' : ''} ${selected ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
                  >
                    {row.cells.map((cell, index) => {
                      const content = renderCell ? renderCell(columns[index], cell) : cell
                      return (
                        <td key={columns[index]} className={`px-4 py-2.5 align-top ${index === 0 ? 'whitespace-nowrap' : ''}`}>
                          {index === 0 && onSelect
                            // The button gives keyboard users the same action as clicking the row.
                            ? <button type="button" aria-pressed={selectedId === undefined ? undefined : selected} className="rounded text-left font-medium text-slate-900 underline-offset-2 hover:underline">{content}</button>
                            : content}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-2.5">
        <p role="status" className="text-xs text-slate-500">Showing {view.first}–{view.last} of {matches.length}</p>
        {view.pages > 1 && (
          <nav aria-label="Pagination" className="flex items-center gap-2">
            <Button variant="secondary" disabled={view.page === 1} onClick={() => setPage(view.page - 1)}>Previous</Button>
            <span className="text-xs text-slate-600">Page {view.page} of {view.pages}</span>
            <Button variant="secondary" disabled={view.page === view.pages} onClick={() => setPage(view.page + 1)}>Next</Button>
          </nav>
        )}
      </div>
    </div>
  )
}
