import { auth } from '@/auth'
import { periodLabel as formatPeriodLabel } from '@/lib/period-label'
import { sql } from '@/lib/db'
import { getSelectedPeriod } from '@/lib/selected-period'
import MatrixClient, { type Department, type MatrixEntry, type CommitEntry, type PeriodOption } from './MatrixClient'

export default async function MatrixPage() {
  const session = await auth()
  const role = (session?.user?.role ?? 'department') as 'super_admin' | 'leadership' | 'department'
  const myDeptId = session?.user?.departmentId ?? null
  const myUserId = session?.user?.id ?? null

  const allPeriods = await sql<{ id: string; quarter: number; quarter_end: number | null; year: number; matrix_locked: boolean | null; status: string }[]>`
    select id, quarter, quarter_end, year, matrix_locked, status
    from evaluation_periods
    order by year desc, quarter desc
  `

  const basePeriod = await getSelectedPeriod()
  const period = basePeriod
    ? (allPeriods.find(p => p.id === basePeriod.id) ?? allPeriods[0] ?? null)
    : (allPeriods[0] ?? null)

  const depts = await sql<Department[]>`
    select id, name, code, display_order, region
    from departments
    where is_active
    order by display_order asc, name asc
  `

  // Derive the user's locked region (null = super_admin, sees tabs)
  let myRegion: string | null = null
  if (role === 'leadership' && myUserId) {
    const [leaderUser] = await sql<{ region: string | null }[]>`
      select region from users where id = ${myUserId} limit 1
    `
    myRegion = leaderUser?.region ?? 'Miền Bắc'
  } else if (role === 'department') {
    const myDept = depts.find(d => d.id === myDeptId)
    myRegion = myDept?.region ?? 'Miền Bắc'
  }

  const entries: MatrixEntry[] = []
  if (period) {
    const data = await sql<MatrixEntry[]>`
      select evaluator_id, target_id, selected_by
      from evaluation_matrix
      where period_id = ${period.id}
    `
    entries.push(...data)
  }

  // Fetch which depts have committed their matrix
  const commits: CommitEntry[] = []
  if (period) {
    const commitsData = await sql<CommitEntry[]>`
      select dept_id, committed_at
      from matrix_commits
      where period_id = ${period.id}
    `
    commits.push(...commitsData)
  }

  const periodLabel = period ? formatPeriodLabel(period) : 'Chưa có kỳ'

  const periods: PeriodOption[] = allPeriods.map(p => ({ id: p.id, quarter: p.quarter, quarter_end: p.quarter_end, year: p.year }))

  return (
    <MatrixClient
      initialDepts={[...depts]}
      initialEntries={entries}
      periodId={period?.id ?? null}
      periodLabel={periodLabel}
      periods={periods}
      role={role}
      myDeptId={myDeptId}
      myUserId={myUserId}
      matrixLocked={period?.matrix_locked ?? false}
      periodStatus={(period?.status ?? 'draft') as 'draft' | 'open' | 'closed'}
      committedDepts={commits}
      myRegion={myRegion}
    />
  )
}
