import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'

type Json = Record<string, unknown>

// Best-effort notification insert (failures are logged, never block the request)
async function notify(type: string, recipientDeptId: string | null, data: Json) {
  try {
    await sql`
      insert into notifications (type, recipient_dept_id, data)
      values (${type}, ${recipientDeptId}, ${sql.json(data as Parameters<typeof sql.json>[0])})
    `
  } catch (err) {
    console.error('[reports] notification insert failed:', errorMessage(err))
  }
}

async function fetchDepts(ids: string[]) {
  if (ids.length === 0) return []
  return sql<{ id: string; name: string }[]>`
    select id, name from departments where id = any(${ids}::uuid[])
  `
}

async function removeMatrixPair(periodId: string, a: string, b: string) {
  await sql`
    delete from evaluation_matrix
    where period_id = ${periodId}
      and ((evaluator_id = ${a} and target_id = ${b}) or (evaluator_id = ${b} and target_id = ${a}))
  `
}

// GET /api/reports — admin/leadership only
export async function GET(req: Request) {
  const user = await getAuthUser(req)
  if (!user || !['super_admin', 'leadership'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const data = await sql`
      select
        r.id,
        r.reason,
        r.created_at,
        r.reporter_dept_id,
        r.notification_id,
        case when d.id is null then null
             else json_build_object('id', d.id, 'name', d.name, 'code', d.code) end as reporter,
        case when n.id is null then null
             else json_build_object('id', n.id, 'data', n.data) end as notification
      from evaluation_reports r
      left join departments d on d.id = r.reporter_dept_id
      left join notifications n on n.id = r.notification_id
      order by r.created_at desc
    `
    return NextResponse.json(data)
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
}

// PATCH /api/reports
// Called by the evaluator dept (dept A) in response to a report_request notification.
// Body: { notification_id, action: 'accept' | 'reject' }
// accept → remove matrix pair + close the report + notify both parties
// reject → escalate to admin (report_submitted), report stays open
export async function PATCH(req: Request) {
  const user = await getAuthUser(req)
  if (!user || !user.departmentId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { notification_id, action } = body as { notification_id: string; action: 'accept' | 'reject' }

  if (!notification_id || !['accept', 'reject'].includes(action)) {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
  }

  // Fetch the report_request notification to get context
  const [notif] = await sql<{ data: unknown; recipient_dept_id: string | null }[]>`
    select data, recipient_dept_id from notifications where id = ${notification_id} limit 1
  `

  if (!notif || notif.recipient_dept_id !== user.departmentId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const nd = notif.data as Record<string, string>
  const evaluator_id = user.departmentId
  const reporter_id  = nd.reporter_dept_id
  const period_id    = nd.period_id
  const report_id    = nd.report_id

  if (action === 'accept') {
    // Remove both matrix directions between the two departments
    if (evaluator_id && reporter_id && period_id) {
      await removeMatrixPair(period_id, evaluator_id, reporter_id)
    }

    // Delete the report
    if (report_id) {
      await sql`delete from evaluation_reports where id = ${report_id}`
    }

    // Fetch names for notifications
    const depts = await fetchDepts([reporter_id, evaluator_id].filter(Boolean))
    const deptName = (id: string) => depts.find(d => d.id === id)?.name ?? 'Phòng ban'

    if (reporter_id) {
      await notify('report_resolved', reporter_id, { action: 'approve', role: 'reporter', source: 'evaluator', reporter_dept_name: deptName(reporter_id), evaluator_dept_name: deptName(evaluator_id) })
    }
    await notify('report_resolved', evaluator_id, { action: 'approve', role: 'evaluator', source: 'evaluator', reporter_dept_name: deptName(reporter_id ?? ''), evaluator_dept_name: deptName(evaluator_id) })
  } else {
    // Reject: escalate to admin + notify reporter
    await notify('report_submitted', null, { ...nd, escalated: 'true' })

    const depts = await fetchDepts([reporter_id, evaluator_id].filter(Boolean) as string[])
    const deptNameR = (id: string) => depts.find(d => d.id === id)?.name ?? 'Phòng ban'

    if (reporter_id) {
      await notify('report_resolved', reporter_id, { action: 'reject', role: 'reporter', source: 'evaluator', reporter_dept_name: deptNameR(reporter_id), evaluator_dept_name: deptNameR(evaluator_id) })
    }
  }

  return NextResponse.json({ ok: true })
}

// DELETE /api/reports
// Body: { id, action: 'dismiss' | 'approve' }
// dismiss → delete report row, notify both parties
// approve → delete report row + remove matrix pair, notify both parties
export async function DELETE(req: Request) {
  const user = await getAuthUser(req)
  if (!user || !['super_admin', 'leadership'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { id, action } = body as { id: string; action: 'dismiss' | 'approve' }

  if (!id || !['dismiss', 'approve'].includes(action)) {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
  }

  // Fetch report + linked notification data before deleting
  const [report] = await sql<{ reporter_dept_id: string; notification_data: Record<string, string> | null }[]>`
    select r.reporter_dept_id, n.data as notification_data
    from evaluation_reports r
    left join notifications n on n.id = r.notification_id
    where r.id = ${id}
    limit 1
  `

  const notifData: Record<string, string> = report?.notification_data ?? {}
  const evaluator_id: string | undefined = notifData.evaluator_dept_id
  const reporter_id: string | undefined = report?.reporter_dept_id
  const period_id: string | undefined = notifData.period_id

  if (action === 'approve' && evaluator_id && reporter_id && period_id) {
    await removeMatrixPair(period_id, evaluator_id, reporter_id)
  }

  // Fetch dept names for notification text
  const depts = await fetchDepts([reporter_id, evaluator_id].filter(Boolean) as string[])

  const deptName = (id: string | undefined) =>
    depts.find(d => d.id === id)?.name ?? 'Phòng ban'

  const reporterName  = deptName(reporter_id)
  const evaluatorName = deptName(evaluator_id) ?? notifData.evaluator_dept_name ?? 'Phòng ban'

  // Notify reporter
  if (reporter_id) {
    await notify('report_resolved', reporter_id, { action, role: 'reporter', source: 'admin', reporter_dept_name: reporterName, evaluator_dept_name: evaluatorName })
  }

  // Notify evaluator (reportee)
  if (evaluator_id) {
    await notify('report_resolved', evaluator_id, { action, role: 'evaluator', source: 'admin', reporter_dept_name: reporterName, evaluator_dept_name: evaluatorName })
  }

  try {
    await sql`delete from evaluation_reports where id = ${id}`
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
