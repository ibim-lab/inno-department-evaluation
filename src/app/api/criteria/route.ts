import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-helpers'
import type { ParameterOrJSON } from 'postgres'
import { sql, errorMessage } from '@/lib/db'

// Writable columns of public.criteria (unknown keys in the request body are ignored)
const CRITERIA_COLUMNS = [
  'id', 'period_id', 'code', 'name', 'weight', 'input_type', 'auto_source',
  'auto_config', 'display_order', 'notes', 'region',
] as const

type CriteriaInput = Record<string, unknown>
type CriteriaRow = Record<string, ParameterOrJSON<string | number>>

// Keep only known columns that are present in the payload (absent keys fall back
// to column defaults, like PostgREST did). jsonb values are wrapped explicitly.
function pickCriteriaFields(input: CriteriaInput): CriteriaRow {
  const row: CriteriaRow = {}
  for (const col of CRITERIA_COLUMNS) {
    if (!(col in input) || input[col] === undefined) continue
    const value = input[col]
    row[col] = (col === 'auto_config' && value !== null ? sql.json(value as never) : value) as ParameterOrJSON<string | number>
  }
  return row
}

async function insertCriteria(input: CriteriaInput, tx: typeof sql = sql) {
  const row = pickCriteriaFields(input)
  const cols = Object.keys(row)
  const [inserted] = cols.length
    ? await tx`insert into criteria ${tx(row, cols)} returning *`
    : await tx`insert into criteria default values returning *`
  return inserted
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const periodId = searchParams.get('periodId')
  const region   = searchParams.get('region')
  if (!periodId) return NextResponse.json({ error: 'Missing periodId' }, { status: 400 })

  try {
    const data = await sql`
      select * from criteria
      where period_id = ${periodId}
      ${region ? sql`and region = ${region}` : sql``}
      order by display_order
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

  try {
    if (Array.isArray(body)) {
      const data = await sql.begin(async (tx) => {
        const rows = []
        for (const item of body as CriteriaInput[]) {
          rows.push(await insertCriteria(item, tx as unknown as typeof sql))
        }
        return rows
      })
      return NextResponse.json(data, { status: 201 })
    }

    const data = await insertCriteria(body as CriteriaInput)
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
  const { id, ...fields } = body
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

  const row = pickCriteriaFields(fields as CriteriaInput)
  const cols = Object.keys(row)

  try {
    const [data] = cols.length
      ? await sql`update criteria set ${sql(row, cols)} where id = ${id} returning *`
      : await sql`select * from criteria where id = ${id}`
    if (!data) return NextResponse.json({ error: 'Criteria not found' }, { status: 500 })
    return NextResponse.json(data)
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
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
    await sql`delete from criteria where id = ${id}`
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
