import { auth } from '@/auth'
import { periodLabel as formatPeriodLabel } from '@/lib/period-label'
import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'
import { sql } from '@/lib/db'
import { departmentsForPeriod, leadersForPeriod } from '@/lib/org'
import StatusClient from './StatusClient'
import type { DeptStat, OverallStats, LeaderStat, LeaderCriterion, LeaderDeptResult, DeptCriterionScore } from './StatusClient'

export default async function StatusPage() {
  const session = await auth()
  if (!session) redirect('/login')

  const role = session.user.role as 'super_admin' | 'leadership' | 'department'
  const myDeptId = session.user.departmentId ?? null
  const canManageAll = role === 'super_admin' || role === 'leadership'

  let myRegion: string | null = null
  if (role === 'leadership') {
    const [ldr] = await sql<{ region: string | null }[]>`select region from users where id = ${session.user.id} limit 1`
    myRegion = ldr?.region ?? 'Miền Bắc'
  }

  const periods = await sql<{ id: string; quarter: number; quarter_end: number | null; year: number; status: string; end_date: string }[]>`
    select id, quarter, quarter_end, year, status, end_date
    from evaluation_periods
    order by year desc, quarter desc
  `

  const cookieStore = await cookies()
  const selectedId = cookieStore.get('selected_period_id')?.value
  const period = selectedId ? (periods.find(p => p.id === selectedId) ?? periods[0]) : periods[0]

  if (!period) {
    return (
      <div style={{ color: 'rgba(255,255,255,0.25)', fontStyle: 'italic', fontSize: 13, padding: '48px 0' }}>
        Chưa có kỳ đánh giá nào được thiết lập.
      </div>
    )
  }

  const [depts, matrix, evals, rawLeaders] = await Promise.all([
    departmentsForPeriod(period),
    sql<{ evaluator_id: string; target_id: string }[]>`
      select evaluator_id, target_id from evaluation_matrix where period_id = ${period.id}
    `,
    sql<{ evaluator_id: string; target_id: string; status: string }[]>`
      select evaluator_id, target_id, status from evaluations where period_id = ${period.id}
    `,
    leadersForPeriod(period),
  ])

  // Group leaders by region (for incomingTotal computation)
  const leaderIdsByRegion: Record<string, Set<string>> = {}
  for (const l of rawLeaders) {
    const r = l.region ?? 'Miền Bắc'
    if (!leaderIdsByRegion[r]) leaderIdsByRegion[r] = new Set()
    leaderIdsByRegion[r].add(l.id)
  }

  let totalLeaderTasks = 0
  for (const r of ['Miền Bắc', 'Miền Nam'] as const) {
    const regionLeaderIds = leaderIdsByRegion[r] ?? new Set<string>()
    const regionDepts = depts.filter(d => (d.region ?? 'Miền Bắc') === r)
    totalLeaderTasks += regionLeaderIds.size * regionDepts.length
  }

  // Compute per-leader stats
  const leaders: LeaderStat[] = rawLeaders.map(l => {
    const region = l.region ?? 'Miền Bắc'
    const regionDepts = depts.filter(d => (d.region ?? 'Miền Bắc') === region)
    const leaderEvals = evals.filter(e => e.evaluator_id === l.id)
    const submittedEvals = leaderEvals.filter(e => e.status === 'submitted')
    const submittedTargetIds = new Set(submittedEvals.map(e => e.target_id))
    const submittedTargetCodes = regionDepts
      .filter(d => submittedTargetIds.has(d.id))
      .map(d => d.code ?? d.name)
      .sort()
    const pendingTargetCodes = regionDepts
      .filter(d => !submittedTargetIds.has(d.id))
      .map(d => d.code ?? d.name)
      .sort()
    return {
      id: l.id,
      name: l.name,
      region,
      submittedCount: submittedEvals.length,
      draftCount: leaderEvals.filter(e => e.status === 'draft').length,
      totalTasks: regionDepts.length,
      submittedTargetCodes,
      pendingTargetCodes,
    }
  })

  const requiredTaskKeys = new Set(matrix.map(m => `${m.evaluator_id}:${m.target_id}`))
  for (const l of rawLeaders) {
    const region = l.region ?? 'Miền Bắc'
    for (const dept of depts.filter(d => (d.region ?? 'Miền Bắc') === region)) {
      requiredTaskKeys.add(`${l.id}:${dept.id}`)
    }
  }
  const requiredEvals = evals.filter(e => requiredTaskKeys.has(`${e.evaluator_id}:${e.target_id}`))
  const totalTasks = requiredTaskKeys.size
  const submittedCount = requiredEvals.filter(e => e.status === 'submitted').length
  const draftCount = requiredEvals.filter(e => e.status === 'draft').length
  const notStartedCount = Math.max(0, totalTasks - submittedCount - draftCount)

  const overall: OverallStats = { totalTasks, submittedCount, draftCount, notStartedCount }

  const stats: DeptStat[] = depts.map(dept => {
    const outgoing = matrix.filter(m => m.evaluator_id === dept.id)
    const dueCount  = outgoing.length
    const evalMap   = new Map(evals.filter(e => e.evaluator_id === dept.id).map(e => [e.target_id, e.status]))
    const doneCount  = [...evalMap.values()].filter(s => s === 'submitted').length
    const draftCnt   = [...evalMap.values()].filter(s => s === 'draft').length

    const submittedTargetCodes = outgoing
      .filter(m => evalMap.get(m.target_id) === 'submitted')
      .map(m => depts.find(d => d.id === m.target_id)?.code ?? depts.find(d => d.id === m.target_id)?.name ?? m.target_id)
      .sort()

    const pendingTargetCodes = outgoing
      .filter(m => !evalMap.has(m.target_id))
      .map(m => depts.find(d => d.id === m.target_id)?.code ?? depts.find(d => d.id === m.target_id)?.name ?? m.target_id)
      .sort()

    const deptRegion = dept.region ?? 'Miền Bắc'
    const incomingTotal = matrix.filter(m => m.target_id === dept.id).length +
      (leaderIdsByRegion[deptRegion]?.size ?? 0)
    const incomingDone  = evals.filter(e => e.target_id === dept.id && e.status === 'submitted').length

    return {
      id: dept.id, name: dept.name, code: dept.code,
      region: dept.region ?? 'Miền Bắc',
      dueCount, doneCount, draftCount: draftCnt,
      submittedTargetCodes, pendingTargetCodes, incomingDone, incomingTotal,
      isMyDept: dept.id === myDeptId,
    }
  })

  const statusOrder = (s: DeptStat) => {
    if (s.dueCount === 0) return 3
    if (s.doneCount === s.dueCount) return 2
    if (s.doneCount > 0 || s.draftCount > 0) return 1
    return 0
  }
  stats.sort((a, b) => statusOrder(a) - statusOrder(b) || a.name.localeCompare(b.name))

  // Extract the current leader's own stat
  const myLeaderStat: LeaderStat | null = role === 'leadership'
    ? (leaders.find(l => l.id === session.user.id) ?? null)
    : null

  // Compute leader aggregate results (per-dept per-criterion averages)
  let leaderResults: LeaderDeptResult[] = []
  let leaderCriteriaData: LeaderCriterion[] = []

  if (role === 'leadership' && period) {
    for (const region of ['Miền Bắc', 'Miền Nam'] as const) {
      const regionDepts = depts.filter(d => (d.region ?? 'Miền Bắc') === region)
      const regionDeptIds = regionDepts.map(d => d.id)

      const [criteriaRes, submittedEvalsRes] = await Promise.all([
        sql<{ id: string; code: string | null; name: string; weight: number; input_type: string }[]>`
          select id, code, name, weight, input_type
          from criteria
          where period_id = ${period.id} and region = ${region}
          order by display_order
        `,
        regionDeptIds.length > 0
          ? sql<{ id: string; target_id: string }[]>`
              select id, target_id from evaluations
              where period_id = ${period.id} and status = 'submitted'
                and target_id = any(${regionDeptIds}::uuid[])
            `
          : Promise.resolve([] as { id: string; target_id: string }[]),
      ])

      const regionCriteria: LeaderCriterion[] = criteriaRes.map(c => ({
          id: c.id,
          code: c.code ?? null,
          name: c.name,
          weight: Number(c.weight),
          input_type: c.input_type as 'manual' | 'auto',
          region,
        }))
      leaderCriteriaData.push(...regionCriteria)

      const submittedEvals = [...submittedEvalsRes]
      const evalIds = submittedEvals.map(e => e.id)

      let evalScores: { evaluation_id: string; criteria_id: string; raw_score: number | null }[] = []
      if (evalIds.length > 0) {
        evalScores = [...await sql<{ evaluation_id: string; criteria_id: string; raw_score: number | null }[]>`
          select evaluation_id, criteria_id, raw_score
          from evaluation_scores
          where evaluation_id = any(${evalIds}::uuid[])
        `]
      }

      let autoScoresRegion: { dept_id: string; criteria_id: string; raw_score: number | null }[] = []
      if (regionDeptIds.length > 0) {
        autoScoresRegion = [...await sql<{ dept_id: string; criteria_id: string; raw_score: number | null }[]>`
          select dept_id, criteria_id, raw_score from auto_scores
          where period_id = ${period.id} and dept_id = any(${regionDeptIds}::uuid[])
        `]
      }

      const regionResults: LeaderDeptResult[] = []
      for (const dept of regionDepts) {
        const deptEvalIds = new Set(submittedEvals.filter(e => e.target_id === dept.id).map(e => e.id))
        const deptScores = evalScores.filter(s => deptEvalIds.has(s.evaluation_id))

        const criteriaScores = regionCriteria.map(c => {
          if (c.input_type === 'auto') {
            const autoEntry = autoScoresRegion.find(s => s.dept_id === dept.id && s.criteria_id === c.id)
            return { criteriaId: c.id, avgScore: autoEntry?.raw_score ?? null }
          }
          const rawArr = deptScores
            .filter(s => s.criteria_id === c.id && s.raw_score != null)
            .map(s => Number(s.raw_score))
          const avg = rawArr.length > 0 ? rawArr.reduce((a, b) => a + b, 0) / rawArr.length : null
          return { criteriaId: c.id, avgScore: avg != null ? Math.round(avg * 10) / 10 : null }
        })

        const totalWeight = regionCriteria.reduce((sum, c) => sum + c.weight, 0)
        const hasAnyScore = submittedEvals.length > 0 || criteriaScores.some(s => s.avgScore != null)
        const avgTotal = totalWeight > 0 && hasAnyScore
          ? Math.round((regionCriteria.reduce((sum, c) => {
              const score = criteriaScores.find(s => s.criteriaId === c.id)?.avgScore
              return sum + (score ?? 0) * c.weight
            }, 0) / totalWeight) * 10) / 10
          : null

        regionResults.push({ deptId: dept.id, deptName: dept.name, deptCode: dept.code ?? null, criteriaScores, avgTotal, region })
      }

      regionResults.sort((a, b) => {
        if (a.avgTotal == null && b.avgTotal == null) return 0
        if (a.avgTotal == null) return 1
        if (b.avgTotal == null) return -1
        return b.avgTotal - a.avgTotal
      })
      leaderResults.push(...regionResults)
    }
  }

  // Fetch dept avg score and per-criteria scores for department users
  let deptAvgScore: number | null = null
  let deptMaxScore = 0
  let deptCriteriaScores: DeptCriterionScore[] = []
  if (role === 'department' && myDeptId && period) {
    const [myDept] = await sql<{ region: string | null }[]>`select region from departments where id = ${myDeptId} limit 1`
    const myDeptRegion = myDept?.region ?? 'Miền Bắc'
    const [criteriaRes, targetEvalsRes] = await Promise.all([
      sql<{ id: string; code: string | null; name: string; weight: number; input_type: string }[]>`
        select id, code, name, weight, input_type
        from criteria
        where period_id = ${period.id} and region = ${myDeptRegion}
        order by display_order
      `,
      sql<{ id: string; total_score: number | null }[]>`
        select id, total_score from evaluations
        where period_id = ${period.id} and target_id = ${myDeptId} and status = 'submitted'
      `,
    ])
    const crits = criteriaRes
    deptMaxScore = crits.reduce((s, c) => s + Number(c.weight) * 10, 0)
    const submittedEvals = targetEvalsRes

    const evalIds = submittedEvals.map(e => e.id)
    let evalScores: { evaluation_id: string; criteria_id: string; raw_score: number | null }[] = []
    if (evalIds.length > 0) {
      evalScores = [...await sql<{ evaluation_id: string; criteria_id: string; raw_score: number | null }[]>`
        select evaluation_id, criteria_id, raw_score
        from evaluation_scores
        where evaluation_id = any(${evalIds}::uuid[])
      `]
    }

    let autoScoresDept: { criteria_id: string; raw_score: number | null }[] = []
    if (crits.some(c => c.input_type === 'auto')) {
      autoScoresDept = [...await sql<{ criteria_id: string; raw_score: number | null }[]>`
        select criteria_id, raw_score from auto_scores
        where period_id = ${period.id} and dept_id = ${myDeptId}
      `]
    }

    deptCriteriaScores = crits.map(c => {
      if (c.input_type === 'auto') {
        const entry = autoScoresDept.find(s => s.criteria_id === c.id)
        return { id: c.id, code: c.code ?? null, name: c.name, avgScore: entry?.raw_score ?? null, input_type: 'auto' as const }
      }
      const scoreArr = evalScores.filter(s => s.criteria_id === c.id && s.raw_score != null).map(s => Number(s.raw_score))
      const avg = scoreArr.length > 0 ? Math.round((scoreArr.reduce((a, b) => a + b, 0) / scoreArr.length) * 10) / 10 : null
      return { id: c.id, code: c.code ?? null, name: c.name, avgScore: avg, input_type: 'manual' as const }
    })

    const totalWeight = crits.reduce((sum, c) => sum + Number(c.weight), 0)
    const hasAnyScore = submittedEvals.length > 0 || deptCriteriaScores.some(c => c.avgScore != null)
    deptAvgScore = totalWeight > 0 && hasAnyScore
      ? deptCriteriaScores.reduce((sum, c) => {
          const criterion = crits.find(crit => crit.id === c.id)
          return sum + (c.avgScore ?? 0) * Number(criterion?.weight ?? 0)
        }, 0) / totalWeight
      : null
  }

  return (
    <StatusClient
      periodLabel={formatPeriodLabel(period)}
      periodStatus={period.status}
      endDate={period.end_date}
      activePeriodId={period.id}
      periods={periods.map(p => ({ id: p.id, quarter: p.quarter, quarter_end: p.quarter_end, year: p.year, status: p.status }))}
      stats={stats}
      overall={overall}
      canManageAll={canManageAll}
      isSuperAdmin={role === 'super_admin'}
      leaders={leaders}
      deptAvgScore={deptAvgScore}
      deptMaxScore={deptMaxScore}
      myRegion={myRegion}
      myLeaderStat={myLeaderStat}
      leaderResults={leaderResults}
      leaderCriteria={leaderCriteriaData}
      deptCriteriaScores={deptCriteriaScores}
    />
  )
}
