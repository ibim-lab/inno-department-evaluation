import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'

// POST /api/departments/reorder
// Body: [{ id: string, display_order: number }, ...]
export async function POST(req: Request) {
  const user = await getAuthUser(req)
  if (!user || !['super_admin', 'leadership'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  if (!Array.isArray(body) || body.length === 0) {
    return NextResponse.json({ error: 'Expected array of { id, display_order }' }, { status: 400 })
  }

  const updates = body as Array<{ id: string; display_order: number }>

  try {
    await sql.begin(async (tx) => {
      for (const { id, display_order } of updates) {
        await tx`update departments set display_order = ${display_order} where id = ${id}`
      }
    })
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
