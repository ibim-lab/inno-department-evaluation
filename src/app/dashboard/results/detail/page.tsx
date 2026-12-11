import { auth } from '@/auth'
import { periodLabel } from '@/lib/period-label'
import { redirect } from 'next/navigation'
import { sql } from '@/lib/db'
import DetailClient from './DetailClient'
import type { CriterionInfo, EvaluatorEntry, TargetData } from './DetailClient'

export default async function ResultsDetailPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; quarter?: string }>
}) {
  const { year: yearParam, quarter: quarterParam } = await searchParams
  const session = await auth()
  if (!session) redirect('/login')

  const role = session.user.role as 'super_admin' | 'leadership' | 'department'
  if (role === 'leadership') redirect('/dashboard/status')
  const myDeptId = session.user.departmentId ?? null
  const myUserId = session.user.id

  const periods = await sql<{ id: string; quarter: number; quarter_end: number | null; year: number; status: string }[]>`
    select id, quarter, quarter_end, year, status
    from evaluation_periods
    order by year desc, quarter desc
  `

  if (periods.length === 0) {
    return (
      <div style={{ color: 'rgba(255,255,255,0.25)', fontStyle: 'italic', fontSize: 13, padding: '48px 0' }}>
        Chưa có kỳ đánh giá nào được thiết lập.
      </div>
    )
  }

  const years = [...new Set(periods.map(p => p.year as number))].sort((a, b) => b - a)

  let activeYear: number
  let activeQuarter: number

  if (yearParam && quarterParam) {
    activeYear = Number(yearParam)
    activeQuarter = Number(quarterParam)
  } else {
    const latest = periods[0]
    activeYear = latest.year
    activeQuarter = latest.quarter
  }

  const period = periods.find(p => p.year === activeYear && p.quarter === activeQuarter) ?? periods[0]
  activeYear = period.year
  activeQuarter = period.quarter

  if (!period) {
    return (
      <div style={{ color: 'rgba(255,255,255,0.25)', fontStyle: 'italic', fontSize: 13, padding: '48px 0' }}>
        Không tìm thấy kỳ đánh giá.
      </div>
    )
  }

  let myRegion: string | null = null

  const [criteriaResult, deptsResult, evalsResult, autoScoresResult, leadersResult] = await Promise.all([
    sql<{ id: string; code: string | null; name: string; weight: number; region: string | null; input_type: string | null }[]>`
      select id, code, name, weight, region, input_type
      from criteria where period_id = ${period.id}
      order by display_order
    `,
    sql<{ id: string; name: string; code: string | null; region: string | null }[]>`
      select id, name, code, region from departments order by name
    `,
    sql<{ id: string; evaluator_id: string; target_id: string; total_score: number | null }[]>`
      select id, evaluator_id, target_id, total_score
      from evaluations
      where period_id = ${period.id} and status = 'submitted'
    `,
    sql<{ dept_id: string; criteria_id: string; raw_score: number | null }[]>`
      select dept_id, criteria_id, raw_score from auto_scores where period_id = ${period.id}
    `,
    // Any user who evaluated in this period as a person (a leader at the time),
    // even if their account has since moved to a unit.
    sql<{ id: string; name: string }[]>`
      select u.id, u.name from users u
      where exists (select 1 from evaluations e where e.period_id = ${period.id} and e.evaluator_id = u.id)
    `,
  ])

  const criteria: CriterionInfo[] = criteriaResult.map(c => ({
    id: c.id, code: c.code, name: c.name, weight: Number(c.weight), region: c.region ?? null,
    input_type: (c.input_type as 'manual' | 'auto') ?? 'manual',
  }))

  // Build auto score map: dept_id → criteria_id → raw_score
  const autoScoreMap = new Map<string, { criteriaId: string; rawScore: number | null }[]>()
  for (const row of autoScoresResult) {
    if (!autoScoreMap.has(row.dept_id)) autoScoreMap.set(row.dept_id, [])
    autoScoreMap.get(row.dept_id)!.push({ criteriaId: row.criteria_id, rawScore: row.raw_score })
  }
  const depts = deptsResult
  const leaderById = new Map(leadersResult.map(l => [l.id, l.name]))

  // Derive department user's region from their dept record
  if (role === 'department' && myDeptId) {
    myRegion = depts.find(d => d.id === myDeptId)?.region ?? 'Miền Bắc'
  }
  const submitted = evalsResult

  // Fetch all scores for submitted evaluations
  const evalIds = submitted.map(e => e.id)
  let rawScores: { evaluation_id: string; criteria_id: string; raw_score: number | null; weighted_score: number | null }[] = []
  if (evalIds.length > 0) {
    rawScores = [...await sql<{ evaluation_id: string; criteria_id: string; raw_score: number | null; weighted_score: number | null }[]>`
      select evaluation_id, criteria_id, raw_score, weighted_score
      from evaluation_scores
      where evaluation_id = any(${evalIds}::uuid[])
    `]
  }

  // Group submitted evaluations by target, then by evaluator
  const targetMap = new Map<string, EvaluatorEntry[]>()
  for (const ev of submitted) {
    if (!targetMap.has(ev.target_id)) targetMap.set(ev.target_id, [])
    const evScores = rawScores.filter(s => s.evaluation_id === ev.id)
    const evaluatorDept = depts.find(d => d.id === ev.evaluator_id)
    const leaderName = evaluatorDept ? null : leaderById.get(ev.evaluator_id)

    targetMap.get(ev.target_id)!.push({
      evaluatorId:   ev.evaluator_id,
      evaluatorCode: evaluatorDept?.code ?? null,
      evaluatorName: evaluatorDept?.name ?? (leaderName ? `${leaderName} (Lãnh đạo)` : ev.evaluator_id),
      totalScore:    ev.total_score,
      scores: evScores.map(s => ({
        criteriaId:    s.criteria_id,
        rawScore:      s.raw_score,
        weightedScore: s.weighted_score,
      })),
    })
  }

  // Departments only see their own result; admins/leadership see all
  const targetFilter = role === 'department' && myDeptId
    ? (d: { id: string }) => d.id === myDeptId && targetMap.has(d.id)
    : (d: { id: string }) => targetMap.has(d.id)

  const targets: TargetData[] = depts
    .filter(targetFilter)
    .map(d => ({
      targetId:   d.id,
      targetName: d.name,
      targetCode: d.code,
      region:     d.region ?? 'Miền Bắc',
      evaluators: (targetMap.get(d.id) ?? []).sort((a, b) =>
        (a.evaluatorName ?? '').localeCompare(b.evaluatorName ?? '')
      ),
      autoScores: autoScoreMap.get(d.id) ?? [],
    }))

  return (
    <DetailClient
      periodLabel={periodLabel(period)}
      criteria={criteria}
      targets={targets}
      role={role}
      myRegion={myRegion}
      periods={periods.map(p => ({ id: p.id, quarter: p.quarter, quarter_end: p.quarter_end, year: p.year, status: p.status }))}
      activeYear={activeYear}
      activeQuarter={activeQuarter}
      years={years}
    />
  )
}
