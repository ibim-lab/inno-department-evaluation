import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import { sql, errorMessage } from '@/lib/db'

// POST /api/results/import
// Body: { period_id, region, overrides: [{dept_id, score}] }
// Requires super_admin or leadership role.
// Deletes existing overrides for this period+region, then inserts the new set.
// Passing an empty overrides array clears all overrides for that region.
export async function POST(req: Request) {
  const user = await getAuthUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const canManageAll = user.role === 'super_admin' || user.role === 'leadership'
  if (!canManageAll) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json()
  const { period_id, region, overrides } = body as {
    period_id: string
    region: string
    overrides: { dept_id: string; score: number }[]
  }

  if (!period_id || !region) {
    return NextResponse.json({ error: 'Missing fields' }, { status: 400 })
  }

  // Scope the delete to only depts in this region
  const regionDepts = await sql<{ id: string }[]>`
    select id from departments where region = ${region}
  `
  const regionDeptIds = regionDepts.map(d => d.id)

  if (regionDeptIds.length > 0) {
    try {
      await sql`
        delete from score_overrides
        where period_id = ${period_id} and dept_id = any(${regionDeptIds}::uuid[])
      `
    } catch (err) {
      return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
    }
  }

  if (overrides.length > 0) {
    try {
      const rows = overrides.map(o => ({
        period_id,
        dept_id: o.dept_id,
        score: o.score,
        imported_by: user.id,
      }))
      await sql`
        insert into score_overrides ${sql(rows, 'period_id', 'dept_id', 'score', 'imported_by')}
      `
    } catch (err) {
      return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
    }
  }

  return NextResponse.json({ success: true, count: overrides.length })
}
