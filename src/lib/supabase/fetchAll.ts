const PAGE_SIZE = 1000

type Page<Row> = { data: Row[] | null; error: { message: string } | null }

/** Reads every row past the PostgREST page limit. The query must have a stable order. */
export async function fetchAll<Row>(page: (from: number, to: number) => PromiseLike<Page<Row>>): Promise<Row[]> {
  const rows: Row[] = []
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE_SIZE - 1)
    if (error) throw new Error(error.message || 'Request failed')
    if (!data || data.length === 0) return rows
    rows.push(...data)
  }
}
