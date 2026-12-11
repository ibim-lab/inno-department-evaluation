import { cookies } from 'next/headers'
import { sql } from '@/lib/db'

export async function getSelectedPeriod() {
  const store = await cookies()
  const id = store.get('selected_period_id')?.value ?? null

  const list = await sql<{ id: string; quarter: number; quarter_end: number | null; year: number; status: string }[]>`
    select id, quarter, quarter_end, year, status
    from evaluation_periods
    order by year desc, quarter desc
  `
  if (!list.length) return null

  return id ? (list.find(p => p.id === id) ?? list[0]) : list[0]
}
