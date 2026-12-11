import { auth } from '@/auth'
import { periodLabel } from '@/lib/period-label'
import { redirect } from 'next/navigation'
import { sql } from '@/lib/db'
import { getSelectedPeriod } from '@/lib/selected-period'
import EvaluateClient from './EvaluateClient'
import type { Criterion, Department, MatrixEntry, EvaluationRow, ScoreRow, AutoScoreRow } from './EvaluateClient'

export default async function EvaluatePage() {
  const session = await auth()
  if (!session) redirect('/login')

  const role = session.user.role as 'super_admin' | 'leadership' | 'department'
  const myDeptId = session.user.departmentId ?? null
  const isLeader = role === 'leadership'
  const leaderId = session.user.id

  const period = await getSelectedPeriod()

  if (!period) {
    return (
      <div className="period-status-msg">
        Chưa có kỳ đánh giá nào được thiết lập.
      </div>
    )
  }

  if (period.status === 'closed') {
    return (
      <div className="period-status-msg">
        Kỳ đánh giá {periodLabel(period)} đã kết thúc. Xem kết quả tại trang Kết quả.
      </div>
    )
  }

  if (period.status === 'draft' && role === 'department') {
    return (
      <div className="period-status-msg">
        Kỳ đánh giá chưa bắt đầu. Vui lòng cấu hình ma trận và chờ quản trị viên mở kỳ đánh giá.
      </div>
    )
  }

  // Determine region for criteria filtering (dept/leadership see only their region)
  let myRegion: string | null = null
  if (isLeader) {
    const [ldr] = await sql<{ region: string | null }[]>`select region from users where id = ${leaderId} limit 1`
    myRegion = ldr?.region ?? 'Miền Bắc'
  } else if (role === 'department' && myDeptId) {
    const [dept] = await sql<{ region: string | null }[]>`select region from departments where id = ${myDeptId} limit 1`
    myRegion = dept?.region ?? 'Miền Bắc'
  }

  const [criteriaResult, deptsResult] = await Promise.all([
    sql<Criterion[]>`
      select id, code, name, weight, input_type, auto_source, display_order, region
      from criteria
      where period_id = ${period.id}
        ${myRegion ? sql`and region = ${myRegion}` : sql``}
      order by display_order
    `,
    sql<Department[]>`select id, name, code, region from departments where is_active order by name`,
  ])

  const depts = [...deptsResult]

  // Matrix: leaders evaluate all departments as themselves
  let matrix: MatrixEntry[] = []
  if (isLeader) {
    matrix = depts
      .filter(d => !myRegion || (d.region ?? 'Miền Bắc') === myRegion)
      .map(d => ({ evaluator_id: leaderId, target_id: d.id }))
  } else if (role === 'department' && myDeptId) {
    matrix = [...await sql<MatrixEntry[]>`
      select evaluator_id, target_id from evaluation_matrix
      where period_id = ${period.id} and evaluator_id = ${myDeptId}
    `]
  } else {
    // super_admin: all matrix entries
    matrix = [...await sql<MatrixEntry[]>`
      select evaluator_id, target_id from evaluation_matrix
      where period_id = ${period.id}
    `]
  }

  // Evaluations: leaders fetch by their user ID
  let evaluations: EvaluationRow[] = []
  if (isLeader) {
    evaluations = [...await sql<EvaluationRow[]>`
      select id, evaluator_id, target_id, status, total_score from evaluations
      where period_id = ${period.id} and evaluator_id = ${leaderId}
    `]
  } else if (role === 'department' && myDeptId) {
    evaluations = [...await sql<EvaluationRow[]>`
      select id, evaluator_id, target_id, status, total_score from evaluations
      where period_id = ${period.id} and evaluator_id = ${myDeptId}
    `]
  } else {
    evaluations = [...await sql<EvaluationRow[]>`
      select id, evaluator_id, target_id, status, total_score from evaluations
      where period_id = ${period.id}
    `]
  }

  const evalIds = evaluations.map(e => e.id)
  let scores: ScoreRow[] = []
  if (evalIds.length > 0) {
    scores = [...await sql<ScoreRow[]>`
      select evaluation_id, criteria_id, raw_score, note from evaluation_scores
      where evaluation_id = any(${evalIds}::uuid[])
    `]
  }

  // Fetch auto_scores for target departments
  const allTargetIds = [...new Set(matrix.map(m => m.target_id))]
  let autoScores: AutoScoreRow[] = []
  if (allTargetIds.length > 0) {
    autoScores = [...await sql<AutoScoreRow[]>`
      select dept_id, criteria_id, raw_score from auto_scores
      where period_id = ${period.id} and dept_id = any(${allTargetIds}::uuid[])
    `]
  }

  return (
    <EvaluateClient
      periodId={period.id}
      periodLabel={periodLabel(period)}
      periodStatus={period.status as 'draft' | 'open' | 'closed'}
      criteria={[...criteriaResult]}
      depts={depts}
      matrix={matrix}
      initialEvaluations={evaluations}
      initialScores={scores}
      role={role}
      myDeptId={myDeptId}
      isLeader={isLeader}
      myRegion={myRegion}
      autoScores={autoScores}
    />
  )
}
