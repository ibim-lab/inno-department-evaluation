import { NextResponse } from 'next/server'
import { SignJWT } from 'jose'
import { sql } from '@/lib/db'

const SECRET = new TextEncoder().encode(process.env.AUTH_SECRET ?? '')

export async function POST(req: Request) {
  const body = await req.json().catch(() => null)
  if (!body?.email || !body?.password) {
    return NextResponse.json({ error: 'email and password required' }, { status: 400 })
  }

  type TokenUser = {
    id: string
    name: string
    email: string
    role: string
    department_id: string | null
    password_hash: string | null
    department_name: string | null
  }

  // NOTE: public.users currently has no password_hash column, so this query
  // errors and the endpoint answers 401 — same behaviour as the Supabase version.
  let user: TokenUser | undefined
  try {
    const rows = await sql<TokenUser[]>`
      select u.id, u.name, u.email, u.role, u.department_id, u.password_hash,
             d.name as department_name
      from users u
      left join departments d on d.id = u.department_id
      where u.email = ${body.email as string} and u.is_active
      limit 1
    `
    user = rows[0]
  } catch {
    user = undefined
  }

  if (!user || user.password_hash !== (body.password as string)) {
    return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
  }

  const token = await new SignJWT({
    name: user.name,
    email: user.email,
    role: user.role,
    departmentId: user.department_id ?? null,
    departmentName: user.department_name ?? null,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(SECRET)

  return NextResponse.json({ token, token_type: 'Bearer', expires_in: 604800 })
}
