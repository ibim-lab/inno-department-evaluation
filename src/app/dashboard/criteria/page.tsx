import { auth } from '@/auth'
import { sql } from '@/lib/db'
import CriteriaClient, { type Period, type Criterion } from './CriteriaClient'

export default async function CriteriaPage({
  searchParams,
}: {
  searchParams: Promise<{ periodId?: string }>
}) {
  const { periodId } = await searchParams
  const session = await auth()
  const role = (session?.user?.role ?? 'department') as 'super_admin' | 'leadership' | 'department'

  const periods: Period[] = [...await sql<Period[]>`
    select * from evaluation_periods
    order by year desc, quarter desc
  `]

  const period = periodId
    ? (periods.find(p => p.id === periodId) ?? periods[0] ?? null)
    : (periods[0] ?? null)

  const criteria: Criterion[] = []
  if (period) {
    const data = await sql<Criterion[]>`
      select * from criteria
      where period_id = ${period.id} and region = 'Miền Bắc'
      order by display_order
    `
    criteria.push(...data)
  }

  return (
    <CriteriaClient
      periods={periods}
      initialPeriod={period}
      initialCriteria={criteria}
      role={role}
    />
  )
}
