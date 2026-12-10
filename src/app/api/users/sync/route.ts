import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { sql, errorMessage } from '@/lib/db'
import { fetchUsersFromSheet } from '@/lib/google-sheets'

export async function POST() {
  const session = await auth()
  if (!session || session.user.role !== 'super_admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const sheetUsers = await fetchUsersFromSheet()

  // Upsert departments first
  const deptNames = [...new Set(sheetUsers.map((u) => u.departmentName).filter(Boolean))]
  if (deptNames.length) {
    await sql`
      insert into departments ${sql(deptNames.map((name) => ({ name })), 'name')}
      on conflict (name) do nothing
    `
  }

  const departments = await sql<{ id: string; name: string }[]>`select id, name from departments`
  const deptMap = new Map(departments.map((d) => [d.name, d.id]))

  // Upsert users
  // NOTE: the old Supabase version also sent `password_hash`, but public.users has
  // no such column (that request always failed), so it is no longer written.
  const usersToUpsert = sheetUsers.map((u) => ({
    sheet_row_id: u.sheetRowId,
    name: u.name,
    email: u.email,
    role: u.role,
    department_id: u.departmentName ? (deptMap.get(u.departmentName) ?? null) : null,
  }))

  if (usersToUpsert.length) {
    try {
      await sql`
        insert into users ${sql(usersToUpsert, 'sheet_row_id', 'name', 'email', 'role', 'department_id')}
        on conflict (email) do update set
          sheet_row_id  = excluded.sheet_row_id,
          name          = excluded.name,
          role          = excluded.role,
          department_id = excluded.department_id
      `
    } catch (err) {
      return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
    }
  }

  return NextResponse.json({ synced: usersToUpsert.length })
}
