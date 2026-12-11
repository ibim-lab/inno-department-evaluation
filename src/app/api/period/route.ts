import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'
import { completionErrorMessage, getEvaluationCompletion } from '@/lib/evaluation-completion'
import { periodLabel } from '@/lib/period-label'

// Readable messages for the period constraints (duplicate or overlapping quarters).
function periodWriteError(err: unknown): string {
  const code = (err as { code?: string })?.code
  if (code === '23505' || code === '23P01') {
    return 'Năm này đã có kỳ đánh giá trùng quý. Hãy chọn quý khác hoặc sửa kỳ đã có.'
  }
  if (code === '23514') return 'Khoảng quý không hợp lệ.'
  return errorMessage(err)
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)

  try {
    if (searchParams.get('all') === 'true') {
      const data = await sql`
        select * from evaluation_periods order by year desc, quarter desc
      `
      return NextResponse.json(data)
    }

    const [data] = await sql`
      select * from evaluation_periods order by year desc, quarter desc limit 1
    `
    return NextResponse.json(data ?? null)
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const user = await getAuthUser(req)
  if (!user || !['super_admin', 'leadership'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()

  let data: { id: string } & Record<string, unknown>
  try {
    const newPeriod = {
      quarter:     body.quarter,
      quarter_end: body.quarter_end ?? null,
      year:        body.year,
      start_date:  body.start_date,
      end_date:    body.end_date,
      status:      body.status ?? 'draft',
      created_by:  user.id,
    }
    const rows = await sql`
      insert into evaluation_periods ${sql(newPeriod, 'quarter', 'quarter_end', 'year', 'start_date', 'end_date', 'status', 'created_by')}
      returning *
    `
    data = rows[0] as { id: string } & Record<string, unknown>
  } catch (err) {
    return NextResponse.json({ error: periodWriteError(err) }, { status: 500 })
  }

  // Copy criteria from a previous period if requested (best effort)
  if (body.copy_criteria_from) {
    try {
      await sql`
        insert into criteria (code, name, notes, weight, input_type, auto_source, display_order, region, period_id)
        select code, name, notes, weight, input_type, auto_source, display_order, region, ${data.id}
        from criteria
        where period_id = ${body.copy_criteria_from}
          ${body.copy_criteria_from_region ? sql`and region = ${body.copy_criteria_from_region}` : sql``}
        order by display_order
      `
    } catch (err) {
      console.error('[period] copy criteria failed:', errorMessage(err))
    }
  }

  return NextResponse.json(data, { status: 201 })
}

export async function DELETE(req: Request) {
  const user = await getAuthUser(req)
  if (!user || user.role !== 'super_admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { searchParams } = new URL(req.url)
  const id = searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

  try {
    await sql`
      delete from evaluation_scores
      where evaluation_id in (select id from evaluations where period_id = ${id})
    `
    await sql`delete from evaluations where period_id = ${id}`
    await sql`delete from evaluation_matrix where period_id = ${id}`
    await sql`delete from criteria where period_id = ${id}`
    await sql`delete from matrix_commits where period_id = ${id}`
    await sql`delete from evaluation_periods where id = ${id}`
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}

export async function PUT(req: Request) {
  const user = await getAuthUser(req)
  if (!user || !['super_admin', 'leadership'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { id, ...fields } = body
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

  // Read previous status to detect transitions
  const [previous] = await sql<{ status: string; quarter: number; year: number }[]>`
    select status, quarter, year from evaluation_periods where id = ${id} limit 1
  `

  // Guard: all matrix assignments and all regional leadership evaluations must be submitted.
  if (fields.status === 'closed' && previous?.status !== 'closed') {
    try {
      const completion = await getEvaluationCompletion(id)
      if (completion.incomplete.length > 0) {
        const pairs = completion.incomplete
          .slice(0, 50)
          .map(task => `${task.evaluatorName} -> ${task.targetName}`)
        return NextResponse.json(
          {
            error: completionErrorMessage(completion.incomplete.length),
            incomplete: pairs,
            totalRequired: completion.totalRequired,
            submittedRequired: completion.submittedRequired,
          },
          { status: 422 }
        )
      }
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Không kiểm tra được tiến độ đánh giá.' },
        { status: 500 }
      )
    }
  }

  // Guard: block closing if any evaluation pair is not yet submitted
  if (fields.status === 'closed' && previous?.status !== 'closed') {
    const [matrix, evaluations, departments] = await Promise.all([
      sql<{ evaluator_id: string; target_id: string }[]>`
        select evaluator_id, target_id from evaluation_matrix where period_id = ${id}
      `,
      sql<{ evaluator_id: string; target_id: string; status: string }[]>`
        select evaluator_id, target_id, status from evaluations where period_id = ${id}
      `,
      sql<{ id: string; name: string }[]>`select id, name from departments`,
    ])

    const deptMap = new Map(departments.map(d => [d.id, d.name]))
    const evalsArr = evaluations

    const incomplete = matrix.filter(m => {
      const match = evalsArr.find(
        e => e.evaluator_id === m.evaluator_id && e.target_id === m.target_id
      )
      return !match || match.status !== 'submitted'
    })

    if (incomplete.length > 0) {
      const pairs = incomplete.map(m =>
        `${deptMap.get(m.evaluator_id) ?? m.evaluator_id} → ${deptMap.get(m.target_id) ?? m.target_id}`
      )
      return NextResponse.json(
        { error: `Chưa thể kết thúc — còn ${incomplete.length} cặp đánh giá chưa hoàn thành.`, incomplete: pairs },
        { status: 422 }
      )
    }
  }

  let data: { quarter: number; year: number } & Record<string, unknown>
  try {
    const columns = Object.keys(fields)
    const rows = await sql<({ quarter: number; year: number } & Record<string, unknown>)[]>`
      ${columns.length > 0
        ? sql`update evaluation_periods set ${sql(fields, columns)} where id = ${id} returning *`
        : sql`select * from evaluation_periods where id = ${id}`}
    `
    if (!rows[0]) return NextResponse.json({ error: 'Period not found' }, { status: 500 })
    data = rows[0]
  } catch (err) {
    return NextResponse.json({ error: periodWriteError(err) }, { status: 500 })
  }

  // Fire broadcast notifications on status transitions
  const prevStatus = previous?.status
  const newStatus  = fields.status
  const label = periodLabel(data as { quarter: number; quarter_end: number | null; year: number })

  const broadcastType =
    prevStatus !== 'open' && newStatus === 'open' ? 'period_started'
    : prevStatus !== 'closed' && newStatus === 'closed' ? 'period_ended'
    : null
  if (broadcastType) {
    try {
      await sql`
        insert into notifications (type, recipient_dept_id, data)
        values (${broadcastType}, null, ${sql.json({ period_id: id, period_label: label })})
      `
    } catch (err) {
      console.error('[period] notification insert failed:', errorMessage(err))
    }
  }

  return NextResponse.json(data)
}
