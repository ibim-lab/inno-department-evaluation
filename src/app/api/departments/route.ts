import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'

type Department = { id: string; name: string; code: string | null; region: string | null; is_active: boolean }

export async function GET() {
  try {
    const data = await sql<Department[]>`
      select id, name, code, region, is_active from departments order by name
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
  if (!name?.trim()) return NextResponse.json({ error: 'Tên đơn vị là bắt buộc' }, { status: 400 })

  try {
    const [data] = await sql<Department[]>`
      insert into departments (name, code, region)
      values (${name.trim()}, ${code?.trim() || null}, ${region || 'Miền Bắc'})
      returning id, name, code, region, is_active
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
  const { id, name, code, region, is_active } = body
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  if (!name?.trim()) return NextResponse.json({ error: 'Tên đơn vị là bắt buộc' }, { status: 400 })

  try {
    const [data] = await sql<Department[]>`
      update departments
      set name = ${name.trim()}, code = ${code?.trim() || null}, region = ${region || 'Miền Bắc'},
          is_active = ${typeof is_active === 'boolean' ? is_active : sql`is_active`}
      where id = ${id}
      returning id, name, code, region, is_active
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
        { error: `Không thể xóa: có ${count} tài khoản đang thuộc đơn vị này` },
        { status: 409 }
      )
    }

    // Deleting cascades to every score of the unit, so a unit with history
    // must be retired (is_active = false) instead.
    const [{ has_history }] = await sql<{ has_history: boolean }[]>`
      select exists (select 1 from evaluations where target_id = ${id} or evaluator_id = ${id})
          or exists (select 1 from auto_scores where dept_id = ${id})
          or exists (select 1 from score_overrides where dept_id = ${id})
          or exists (select 1 from converted_scores where dept_id = ${id}) as has_history
    `
    if (has_history) {
      return NextResponse.json(
        { error: 'Không thể xóa: đơn vị đã có dữ liệu đánh giá. Hãy chuyển sang "Ngừng hoạt động" để giữ lịch sử điểm.' },
        { status: 409 }
      )
    }

    await sql`delete from departments where id = ${id}`
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
