import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'

// GET /api/evaluate?periodId=&evaluatorId=
export async function GET(req: Request) {
  const user = await getAuthUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  const periodId = searchParams.get('periodId')
  if (!periodId) return NextResponse.json({ error: 'Missing periodId' }, { status: 400 })

  const requestedEvaluatorId = searchParams.get('evaluatorId')
  const canManageAll = user.role === 'super_admin' || user.role === 'leadership'
  const evaluatorId = canManageAll ? requestedEvaluatorId : user.departmentId

  let evaluations: { id: string }[]
  try {
    evaluations = await sql<{ id: string }[]>`
      select id, evaluator_id, target_id, status, total_score, submitted_at
      from evaluations
      where period_id = ${periodId}
        ${evaluatorId ? sql`and evaluator_id = ${evaluatorId}` : sql``}
    `
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }

  const evalIds = evaluations.map(e => e.id)
  let scores: object[] = []
  if (evalIds.length > 0) {
    scores = await sql`
      select evaluation_id, criteria_id, raw_score, note
      from evaluation_scores
      where evaluation_id = any(${evalIds}::uuid[])
    `
  }

  return NextResponse.json({ evaluations, scores })
}

// POST /api/evaluate — save draft or submit
// Body: { period_id, evaluator_id, target_id, scores: [{criteria_id, raw_score, note, weight}], submit: boolean }
export async function POST(req: Request) {
  const user = await getAuthUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const { period_id, evaluator_id, target_id, scores, submit } = body as {
    period_id: string
    evaluator_id: string
    target_id: string
    scores: Array<{ criteria_id: string; raw_score: number | null; note: string | null; weight: number }>
    submit: boolean
  }

  if (!period_id || !evaluator_id || !target_id) {
    return NextResponse.json({ error: 'Missing fields' }, { status: 400 })
  }

  if (user.role === 'department' && user.departmentId !== evaluator_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (user.role === 'leadership' && user.id !== evaluator_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Block writes on closed periods
  const [periodCheck] = await sql<{ status: string }[]>`
    select status from evaluation_periods where id = ${period_id} limit 1
  `
  const [targetCheck] = await sql<{ is_active: boolean }[]>`
    select is_active from departments where id = ${target_id} limit 1
  `
  if (!targetCheck?.is_active && periodCheck?.status !== 'closed') {
    return NextResponse.json({ error: 'Đơn vị này đã ngừng hoạt động, không thể đánh giá.' }, { status: 403 })
  }

  if (user.role === 'department') {
    const [assignment] = await sql<{ id: string }[]>`
      select id from evaluation_matrix
      where period_id = ${period_id} and evaluator_id = ${evaluator_id} and target_id = ${target_id}
      limit 1
    `
    if (!assignment) {
      return NextResponse.json({ error: 'Đơn vị chỉ được đánh giá các nhóm trong ma trận đã phân công.' }, { status: 403 })
    }
  }

  if (user.role === 'leadership') {
    const [[leader], [targetDept]] = await Promise.all([
      sql<{ region: string | null }[]>`select region from users where id = ${user.id} limit 1`,
      sql<{ region: string | null }[]>`select region from departments where id = ${target_id} limit 1`,
    ])
    const leaderRegion = leader?.region ?? 'Miền Bắc'
    const targetRegion = targetDept?.region ?? 'Miền Bắc'
    if (!targetDept || leaderRegion !== targetRegion) {
      return NextResponse.json({ error: 'Lãnh đạo chỉ được đánh giá các nhóm thuộc miền của mình.' }, { status: 403 })
    }
  }
  if (periodCheck?.status === 'closed') {
    return NextResponse.json({ error: 'Kỳ đánh giá đã tổng kết, không thể chỉnh sửa.' }, { status: 403 })
  }

  // Compute total_score: Σ(raw * weight) / Σ(weight)  →  0–100 scale
  let total_score: number | null = null
  if (submit && Array.isArray(scores)) {
    const totalWeight = scores.reduce((sum, s) => sum + (s.weight ?? 1), 0)
    const weightedSum = scores.reduce((sum, s) => sum + (s.raw_score ?? 0) * (s.weight ?? 1), 0)
    total_score = totalWeight > 0 ? weightedSum / totalWeight : 0
  }

  let evaluation: { id: string } & Record<string, unknown>
  try {
    const row = {
      period_id,
      evaluator_id,
      target_id,
      submitted_by: user.id,
      status: submit ? 'submitted' : 'draft',
      total_score: submit ? total_score : null,
      submitted_at: submit ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    }
    const rows = await sql`
      insert into evaluations ${sql(row, 'period_id', 'evaluator_id', 'target_id', 'submitted_by', 'status', 'total_score', 'submitted_at', 'updated_at')}
      on conflict (period_id, evaluator_id, target_id) do update set
        submitted_by = excluded.submitted_by,
        status       = excluded.status,
        total_score  = excluded.total_score,
        submitted_at = excluded.submitted_at,
        updated_at   = excluded.updated_at
      returning *
    `
    evaluation = rows[0] as { id: string } & Record<string, unknown>
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }

  if (Array.isArray(scores) && scores.length > 0) {
    const scoreRows = scores
      .filter(s => s.criteria_id)
      .map(s => ({
        evaluation_id: evaluation.id,
        criteria_id: s.criteria_id,
        raw_score: s.raw_score ?? null,
        weighted_score: s.raw_score != null ? s.raw_score * (s.weight ?? 1) : null,
        note: s.note ?? null,
        updated_at: new Date().toISOString(),
      }))

    if (scoreRows.length > 0) {
      try {
        await sql`
          insert into evaluation_scores ${sql(scoreRows, 'evaluation_id', 'criteria_id', 'raw_score', 'weighted_score', 'note', 'updated_at')}
          on conflict (evaluation_id, criteria_id) do update set
            raw_score      = excluded.raw_score,
            weighted_score = excluded.weighted_score,
            note           = excluded.note,
            updated_at     = excluded.updated_at
        `
      } catch (err) {
        return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
      }
    }
  }

  return NextResponse.json({ evaluation })
}
