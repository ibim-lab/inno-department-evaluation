import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'

// POST /api/data-sync
// Body: { periodId, source: 'noi_quy'|'timesheets', scores: [{deptId, score}] }
// Writes auto scores globally per department — no dependency on existing evaluations.
export async function POST(req: Request) {
  const user = await getAuthUser(req)
  if (!user || user.role !== 'super_admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { periodId, source, scores } = body as {
    periodId: string
    source: string
    scores: Array<{ deptId: string; score: number }>
  }

  if (!periodId || !source || !Array.isArray(scores) || scores.length === 0) {
    return NextResponse.json({ error: 'Missing fields' }, { status: 400 })
  }

  // Find auto criteria for this source and period
  let criteriaData: { id: string; weight: number }[]
  try {
    criteriaData = await sql<{ id: string; weight: number }[]>`
      select id, weight from criteria
      where period_id = ${periodId} and auto_source = ${source}
    `
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  if (criteriaData.length === 0) {
    return NextResponse.json(
      { error: `Không tìm thấy tiêu chí loại "${source}" trong kỳ này` },
      { status: 404 },
    )
  }

  const now = new Date().toISOString()

  // Upsert one row per (dept × auto_criteria) — global, independent of evaluators
  const rows = scores.flatMap(({ deptId, score }) =>
    criteriaData.map(c => ({
      period_id:   periodId,
      dept_id:     deptId,
      criteria_id: c.id,
      source,
      raw_score:   Math.max(0, Math.min(100, score)),
      updated_at:  now,
    }))
  )

  try {
    await sql`
      insert into auto_scores ${sql(rows, 'period_id', 'dept_id', 'criteria_id', 'source', 'raw_score', 'updated_at')}
      on conflict (period_id, dept_id, criteria_id) do update set
        source     = excluded.source,
        raw_score  = excluded.raw_score,
        updated_at = excluded.updated_at
    `
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }

  return NextResponse.json({ updated: rows.length })
}
