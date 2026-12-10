import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'

type UserRow = {
  id: string
  name: string
  email: string
  role: string
  department_id: string | null
  region: string | null
  is_active: boolean
  departments: { id: string; name: string; code: string | null } | null
}

function adminOnly(user: Awaited<ReturnType<typeof getAuthUser>>) {
  return !user || !['super_admin', 'leadership'].includes(user.role)
}

// Same shape as the former PostgREST select:
// 'id, name, email, role, department_id, region, departments(id, name, code)'
function selectUsers(where: ReturnType<typeof sql>) {
  return sql<UserRow[]>`
    select
      u.id, u.name, u.email, u.role, u.department_id, u.region, u.is_active,
      case when d.id is null then null
           else json_build_object('id', d.id, 'name', d.name, 'code', d.code)
      end as departments
    from users u
    left join departments d on d.id = u.department_id
    ${where}
    order by u.name
  `
}

export async function GET(req: Request) {
  const user = await getAuthUser(req)
  if (adminOnly(user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  try {
    const data = await selectUsers(sql``)
    return NextResponse.json(data)
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const user = await getAuthUser(req)
  if (adminOnly(user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json()
  const { name, email, role, department_id, region } = body

  if (!name || !email || !role) {
    return NextResponse.json({ error: 'Thiếu thông tin bắt buộc' }, { status: 400 })
  }

  try {
    const [created] = await sql<{ id: string }[]>`
      insert into users (name, email, role, department_id, region)
      values (${name}, ${email}, ${role}, ${department_id || null}, ${region || 'Miền Bắc'})
      returning id
    `
    const [data] = await selectUsers(sql`where u.id = ${created.id}`)
    return NextResponse.json(data, { status: 201 })
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
}

export async function PUT(req: Request) {
  const user = await getAuthUser(req)
  if (adminOnly(user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json()
  const { id, name, email, role, department_id, region, is_active } = body
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  if (is_active === false && user!.id === id) {
    return NextResponse.json({ error: 'Không thể khóa tài khoản đang đăng nhập' }, { status: 400 })
  }

  try {
    const [updated] = await sql<{ id: string }[]>`
      update users
      set name = ${name}, email = ${email}, role = ${role},
          department_id = ${department_id || null}, region = ${region || 'Miền Bắc'},
          is_active = ${typeof is_active === 'boolean' ? is_active : sql`is_active`}
      where id = ${id}
      returning id
    `
    if (!updated) return NextResponse.json({ error: 'User not found' }, { status: 500 })
    const [data] = await selectUsers(sql`where u.id = ${updated.id}`)
    return NextResponse.json(data)
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
}

export async function DELETE(req: Request) {
  const user = await getAuthUser(req)
  if (adminOnly(user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { searchParams } = new URL(req.url)
  const id = searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

  if (user!.id === id) {
    return NextResponse.json({ error: 'Không thể xóa tài khoản đang đăng nhập' }, { status: 400 })
  }

  try {
    await sql`delete from users where id = ${id}`
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
