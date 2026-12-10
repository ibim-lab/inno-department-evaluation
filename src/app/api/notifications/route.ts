import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'
import type { AuthUser } from '@/lib/auth-helpers'

// Recipient filter: admin/leadership see everything; departments see their own + broadcasts
function recipientFilter(user: AuthUser) {
  const canManageAll = user.role === 'super_admin' || user.role === 'leadership'
  if (canManageAll) return sql``
  return user.departmentId
    ? sql`and (recipient_dept_id = ${user.departmentId} or recipient_dept_id is null)`
    : sql`and recipient_dept_id is null`
}

async function visibleNotificationIds(user: AuthUser): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select id from notifications where true ${recipientFilter(user)}
  `
  return rows.map(n => n.id)
}

// GET /api/notifications
// Returns notifications visible to the current user, with per-user is_read derived
// from notification_reads table.
export async function GET(req: Request) {
  const user = await getAuthUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const canManageAll = user.role === 'super_admin' || user.role === 'leadership'

  // Fetch user creation date so new accounts don't see historical notifications
  const [userData] = await sql<{ created_at: string | null }[]>`
    select created_at from users where id = ${user.id} limit 1
  `

  // Types visible to each role
  const visibleTypes = canManageAll
    ? ['report_submitted', 'period_started', 'period_ended']
    : ['chosen_for_evaluation', 'evaluation_submitted', 'period_started', 'period_ended', 'report_resolved', 'report_request']

  type NotificationRow = {
    id: string
    type: string
    recipient_dept_id: string | null
    data: unknown
    created_at: string
  }
  let items: NotificationRow[]
  try {
    items = await sql<NotificationRow[]>`
      select id, type, recipient_dept_id, data, created_at
      from notifications
      where type = any(${visibleTypes}::text[])
        ${userData?.created_at ? sql`and created_at >= ${userData.created_at}` : sql``}
        ${recipientFilter(user)}
      order by created_at desc
      limit 50
    `
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }

  if (items.length === 0) return NextResponse.json([])

  // Fetch read/dismissed state for current user
  const reads = await sql<{ notification_id: string; dismissed: boolean }[]>`
    select notification_id, dismissed
    from notification_reads
    where user_id = ${user.id} and notification_id = any(${items.map(n => n.id)}::uuid[])
  `

  const readSet      = new Set(reads.filter(r => !r.dismissed).map(r => r.notification_id))
  const dismissedSet = new Set(reads.filter(r => r.dismissed).map(r => r.notification_id))

  const visible = items.filter(n => !dismissedSet.has(n.id))
  return NextResponse.json(visible.map(n => ({ ...n, is_read: readSet.has(n.id) })))
}

// PATCH /api/notifications
// Body: { ids: string[] } — mark specific notifications as read for the current user
// Body: { all: true }    — mark all visible notifications as read
export async function PATCH(req: Request) {
  const user = await getAuthUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()

  let ids: string[] = []

  if (body.all === true) {
    // Fetch all visible notification IDs for this user
    ids = await visibleNotificationIds(user)
  } else {
    ids = body.ids as string[]
    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'Missing ids' }, { status: 400 })
    }
  }

  if (ids.length === 0) return NextResponse.json({ ok: true })

  try {
    await sql`
      insert into notification_reads ${sql(ids.map(id => ({ user_id: user.id, notification_id: id })), 'user_id', 'notification_id')}
      on conflict (user_id, notification_id) do nothing
    `
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}

async function dismiss(userId: string, ids: string[]) {
  await sql`
    insert into notification_reads ${sql(ids.map(id => ({ user_id: userId, notification_id: id, dismissed: true })), 'user_id', 'notification_id', 'dismissed')}
    on conflict (user_id, notification_id) do update set dismissed = excluded.dismissed
  `
}

// DELETE /api/notifications?id=xxx — dismiss one notification for the current user
// DELETE /api/notifications?all=true  — dismiss all visible notifications
export async function DELETE(req: Request) {
  const user = await getAuthUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(req.url)

  if (searchParams.get('all') === 'true') {
    const ids = await visibleNotificationIds(user)
    if (ids.length === 0) return NextResponse.json({ ok: true })
    try {
      await dismiss(user.id, ids)
    } catch (err) {
      return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
    }
    return NextResponse.json({ ok: true })
  }

  const id = searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

  try {
    await dismiss(user.id, [id])
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}

// POST /api/notifications
// Body: { notification_id, reason } — submit a report about a notification
export async function POST(req: Request) {
  const user = await getAuthUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const { notification_id, reason } = body as { notification_id: string; reason: string }

  if (!notification_id) {
    return NextResponse.json({ error: 'Missing notification_id' }, { status: 400 })
  }

  // Verify this notification belongs to this user's dept
  if (user.role === 'department' && user.departmentId) {
    const [notif] = await sql<{ recipient_dept_id: string | null }[]>`
      select recipient_dept_id from notifications where id = ${notification_id} limit 1
    `

    if (!notif || notif.recipient_dept_id !== user.departmentId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  }

  let data: { id: string }
  try {
    ;[data] = await sql<{ id: string }[]>`
      insert into evaluation_reports (notification_id, reporter_dept_id, reason)
      values (${notification_id}, ${user.departmentId ?? null}, ${reason ?? null})
      returning *
    `
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }

  // Notify admin/leadership about this report
  const [[notif], [reporterDept]] = await Promise.all([
    sql<{ data: Record<string, string> | null }[]>`
      select data from notifications where id = ${notification_id} limit 1
    `,
    user.departmentId
      ? sql<{ name: string }[]>`select name from departments where id = ${user.departmentId} limit 1`
      : Promise.resolve([] as { name: string }[]),
  ])

  // Notify the evaluator (dept A) first — they decide whether to accept or reject.
  // Only if they reject does the report escalate to admin.
  const evalDeptId = notif?.data?.evaluator_dept_id
  if (evalDeptId) {
    const requestData = {
      ...(notif?.data ?? {}),
      reporter_dept_id: user.departmentId,
      reporter_dept_name: reporterDept?.name ?? '',
      reason: reason ?? '',
      report_id: data.id,
    }
    try {
      await sql`
        insert into notifications (type, recipient_dept_id, data)
        values ('report_request', ${evalDeptId}, ${sql.json(requestData)})
      `
    } catch (err) {
      console.error('[notifications] report_request insert failed:', errorMessage(err))
    }
  }

  return NextResponse.json({ ok: true })
}
