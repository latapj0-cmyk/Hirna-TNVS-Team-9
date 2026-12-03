import type { Ref } from 'react'
import { Button } from '../../../components/ui/Button.tsx'
import { Card } from '../../../components/ui/Card.tsx'
import { EmptyState } from '../../../components/ui/StateViews.tsx'
import type { TableRow } from '../../../components/ui/tableLogic.ts'

type Props = { columns: string[]; row: TableRow | undefined; onClear: () => void; ref?: Ref<HTMLDivElement> }

/** Shows only the fields the queue already loaded; it is not a full record profile. */
export function RecordInspector({ columns, row, onClear, ref }: Props) {
  return (
    <div ref={ref} className="min-w-0 scroll-mt-16 xl:sticky xl:top-20">
      <Card title="Record summary" action={row && <Button variant="secondary" onClick={onClear}>Clear</Button>}>
        {!row && <EmptyState message="Select a record to see its summary." />}
        {row && (
          <>
            <dl className="divide-y divide-slate-100">
              {columns.map((column, index) => (
                <div key={column} className="flex justify-between gap-4 py-2 text-sm">
                  <dt className="text-slate-500">{column}</dt>
                  <dd className="min-w-0 text-right font-medium break-words">{row.cells[index]}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-xs text-slate-500">Fields from this queue only. Full record profiles are not built yet.</p>
          </>
        )}
      </Card>
    </div>
  )
}
