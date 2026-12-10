import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'

type Department = { id: string; name: string; code: string | null; region: string | null }

export async function GET() {
  try {
    const data = await sql<Department[]>`
      select id, name, code, region from departments order by name
    `
    return NextResponse.json(data)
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
  const { name, code, region } = body
  if (!name?.trim()) return NextResponse.json({ error: 'Tên phòng ban là bắt buộc' }, { status: 400 })

  try {
    const [data] = await sql<Department[]>`
      insert into departments (name, code, region)
      values (${name.trim()}, ${code?.trim() || null}, ${region || 'Miền Bắc'})
      returning id, name, code, region
    `
    return NextResponse.json(data, { status: 201 })
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
}

export async function PUT(req: Request) {
  const user = await getAuthUser(req)
  if (!user || !['super_admin', 'leadership'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { id, name, code, region } = body
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  if (!name?.trim()) return NextResponse.json({ error: 'Tên phòng ban là bắt buộc' }, { status: 400 })

  try {
    const [data] = await sql<Department[]>`
      update departments
      set name = ${name.trim()}, code = ${code?.trim() || null}, region = ${region || 'Miền Bắc'}
      where id = ${id}
      returning id, name, code, region
    `
    if (!data) return NextResponse.json({ error: 'Department not found' }, { status: 500 })
    return NextResponse.json(data)
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
}

export async function DELETE(req: Request) {
  const user = await getAuthUser(req)
  if (!user || !['super_admin', 'leadership'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { searchParams } = new URL(req.url)
  const id = searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

  try {
    // Check if any users belong to this department
    const [{ count }] = await sql<{ count: number }[]>`
      select count(*)::int as count from users where department_id = ${id}
    `

    if (count > 0) {
      return NextResponse.json(
        { error: `Không thể xóa: có ${count} tài khoản đang thuộc phòng ban này` },
        { status: 409 }
      )
    }

    await sql`delete from departments where id = ${id}`
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
