import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'

type MatrixEntry = { evaluator_id: string; target_id: string; selected_by: string | null }

function fetchMatrix(periodId: string) {
  return sql<MatrixEntry[]>`
    select evaluator_id, target_id, selected_by
    from evaluation_matrix
    where period_id = ${periodId}
  `
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const periodId = searchParams.get('periodId')
  if (!periodId) return NextResponse.json({ error: 'Missing periodId' }, { status: 400 })

  try {
    const data = await fetchMatrix(periodId)
    return NextResponse.json(data)
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
}

// POST body: { period_id, evaluator_id, target_id, action: 'add'|'remove'|'clear' }
// Upper-triangle only: evaluator must have lower display_order than target.
// add    → inserts ONE direction (evaluator→target), fires chosen_for_evaluation notification
// remove → deletes that single direction
// clear  → admin/leadership only — wipes entire period matrix
export async function POST(req: Request) {
  const user = await getAuthUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const { period_id, evaluator_id, target_id, action } = body

  if (!period_id || !action) {
    return NextResponse.json({ error: 'Missing fields' }, { status: 400 })
  }

  const canManageAll = user.role === 'super_admin' || user.role === 'leadership'

  // Department users cannot act on a locked matrix
  if (!canManageAll && (action === 'add' || action === 'remove')) {
    const [periodRow] = await sql<{ matrix_locked: boolean | null }[]>`
      select matrix_locked from evaluation_periods where id = ${period_id} limit 1
    `
    if (periodRow?.matrix_locked) {
      return NextResponse.json({ error: 'Ma trận đang bị khóa' }, { status: 403 })
    }
  }

  if (action === 'clear') {
    if (!canManageAll) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    try {
      await sql`delete from evaluations where period_id = ${period_id}`
      await sql`delete from evaluation_matrix where period_id = ${period_id}`
      const data = await fetchMatrix(period_id)
      return NextResponse.json({ entries: data })
    } catch (err) {
      return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
    }
  }

  if (!evaluator_id || !target_id) {
    return NextResponse.json({ error: 'Missing evaluator_id or target_id' }, { status: 400 })
  }

  // Dept users can only act on their own evaluator row
  if (!canManageAll && user.departmentId !== evaluator_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Validate upper-triangle: evaluator must have strictly lower display_order than target
  const deptRows = await sql<{ id: string; display_order: number; name: string; is_active: boolean }[]>`
    select id, display_order, name, is_active
    from departments
    where id = any(${[evaluator_id, target_id]}::uuid[])
  `.catch(() => [] as { id: string; display_order: number; name: string; is_active: boolean }[])

  const evaluatorDept = deptRows.find(d => d.id === evaluator_id)
  const targetDept    = deptRows.find(d => d.id === target_id)

  if (!evaluatorDept || !targetDept) {
    return NextResponse.json({ error: 'Invalid department ids' }, { status: 400 })
  }

  if (action === 'add' && (!evaluatorDept.is_active || !targetDept.is_active)) {
    return NextResponse.json({ error: 'Đơn vị đã ngừng hoạt động, không thể thêm vào ma trận.' }, { status: 400 })
  }

  // Use the same sort key as the client: (display_order ASC, name ASC)
  // evaluator must come strictly before target in that ordering
  const evalIsAfter =
    evaluatorDept.display_order > targetDept.display_order ||
    (evaluatorDept.display_order === targetDept.display_order && evaluatorDept.name >= targetDept.name)

  if (evalIsAfter) {
    return NextResponse.json(
      { error: 'Chỉ có thể chọn đơn vị có thứ tự cao hơn trong ma trận' },
      { status: 400 }
    )
  }

  if (action === 'add') {
    // Create both directions: A→B (chosen) and B→A (mirror, so B must evaluate A back)
    try {
      const rows = [
        { period_id, evaluator_id,            target_id,               selected_by: user.id },
        { period_id, evaluator_id: target_id, target_id: evaluator_id, selected_by: user.id },
      ]
      await sql`
        insert into evaluation_matrix ${sql(rows, 'period_id', 'evaluator_id', 'target_id', 'selected_by')}
        on conflict (period_id, evaluator_id, target_id) do nothing
      `
    } catch (err) {
      return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
    }

    // Fire chosen_for_evaluation notification to the target dept (best effort)
    try {
      await sql`
        insert into notifications (type, recipient_dept_id, data)
        values (
          'chosen_for_evaluation',
          ${target_id},
          ${sql.json({
            evaluator_dept_id:   evaluator_id,
            evaluator_dept_name: evaluatorDept.name,
            period_id,
          })}
        )
      `
    } catch (err) {
      console.error('[matrix] failed to create notification', err)
    }

  } else if (action === 'remove') {
    // Remove both directions
    try {
      await sql`
        delete from evaluation_matrix
        where period_id = ${period_id}
          and (
            (evaluator_id = ${evaluator_id} and target_id = ${target_id})
            or (evaluator_id = ${target_id} and target_id = ${evaluator_id})
          )
      `
    } catch (err) {
      return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
    }

  } else {
    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  }

  try {
    const data = await fetchMatrix(period_id)
    return NextResponse.json({ entries: data })
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
}

// PATCH /api/matrix
// Body option 1: { period_id, locked: boolean }       — toggle matrix lock (admin/leadership only)
// Body option 2: { period_id, commit: boolean }        — commit or decommit dept matrix (department only)
export async function PATCH(req: Request) {
  const user = await getAuthUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json() as Record<string, unknown>

  // ── Commit / decommit ──
  if ('commit' in body) {
    if (user.role !== 'department') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const { period_id, commit } = body as { period_id: string; commit: boolean }
    if (!period_id) return NextResponse.json({ error: 'Missing period_id' }, { status: 400 })

    const deptId = user.departmentId
    if (!deptId) return NextResponse.json({ error: 'No department' }, { status: 400 })

    try {
      if (commit) {
        await sql`
          insert into matrix_commits (period_id, dept_id, committed_by)
          values (${period_id}, ${deptId}, ${user.id})
          on conflict (period_id, dept_id) do update set committed_by = excluded.committed_by
        `
      } else {
        await sql`
          delete from matrix_commits
          where period_id = ${period_id} and dept_id = ${deptId}
        `
      }
    } catch (err) {
      return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
    }
    return NextResponse.json({ ok: true })
  }

  // ── Lock / unlock ──
  if (!['super_admin', 'leadership'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { period_id, locked } = body as { period_id: string; locked: boolean }
  if (!period_id || typeof locked !== 'boolean') {
    return NextResponse.json({ error: 'Missing period_id or locked' }, { status: 400 })
  }

  try {
    await sql`update evaluation_periods set matrix_locked = ${locked} where id = ${period_id}`
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  return NextResponse.json({ ok: true, locked })
}
