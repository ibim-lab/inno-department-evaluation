import NextAuth from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import { sql } from '@/lib/db'
import type { User } from 'next-auth'

export type UserRole = 'super_admin' | 'leadership' | 'department'

declare module 'next-auth' {
  interface Session {
    user: {
      id: string
      name: string
      email: string
      role: UserRole
      departmentId: string | null
      departmentName: string | null
    }
  }
  interface User {
    role?: UserRole
    departmentId?: string | null
    departmentName?: string | null
  }
  interface JWT {
    role: UserRole
    departmentId: string | null
    departmentName: string | null
  }
}

const isDev = process.env.NODE_ENV === 'development' || process.env.NEXT_PUBLIC_ENABLE_DEV_LOGIN === 'true'

const SESSION_REFRESH_MS = 60_000

async function fetchDbUser(email: string): Promise<User | null> {
  const [user] = await sql<{
    id: string
    name: string
    email: string
    role: UserRole
    department_id: string | null
    department_name: string | null
  }[]>`
    select u.id, u.name, u.email, u.role, u.department_id, d.name as department_name
    from users u
    left join departments d on d.id = u.department_id
    where u.email = ${email} and u.is_active
    limit 1
  `
  if (!user) return null
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    departmentId: user.department_id ?? null,
    departmentName: user.department_name ?? null,
  }
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  providers: [
    // Email OTP login
    Credentials({
      id: 'otp-credentials',
      name: 'Email OTP',
      credentials: {
        email: { label: 'Email', type: 'email' },
        code:  { label: 'Code',  type: 'text'  },
      },
      async authorize(credentials): Promise<User | null> {
        if (!credentials?.email || !credentials?.code) return null
        const email = (credentials.email as string).toLowerCase().trim()
        const code  = (credentials.code  as string).trim()

        const [otp] = await sql<{ id: string; code: string }[]>`
          select id, code
          from otp_codes
          where email = ${email} and used = false and expires_at > now()
          order by created_at desc
          limit 1
        `

        if (!otp || otp.code !== code) return null

        // Consume the OTP so it cannot be reused
        await sql`update otp_codes set used = true where id = ${otp.id}`

        return fetchDbUser(email)
      },
    }),

    // Dev-only bypass (no OTP needed)
    ...(isDev ? [Credentials({
      id: 'dev-credentials',
      name: 'Dev Login',
      credentials: { email: { label: 'Email', type: 'email' } },
      async authorize(credentials): Promise<User | null> {
        if (!credentials?.email) return null
        return fetchDbUser((credentials.email as string).toLowerCase().trim())
      },
    })] : []),
  ],

  callbacks: {
    async signIn({ account }) {
      return account?.provider === 'otp-credentials' || account?.provider === 'dev-credentials'
    },

    async jwt({ token, account, user }) {
      if (
        (account?.provider === 'otp-credentials' || account?.provider === 'dev-credentials')
        && user
      ) {
        token.sub = user.id
        token['role'] = user.role!
        token['departmentId'] = user.departmentId ?? null
        token['departmentName'] = user.departmentName ?? null
        token['refreshedAt'] = Date.now()
        return token
      }

      // Re-read the account at most once a minute so a role/unit change or a
      // locked account takes effect without waiting for the session to expire.
      const refreshedAt = Number(token['refreshedAt'] ?? 0)
      if (token.sub && Date.now() - refreshedAt > SESSION_REFRESH_MS) {
        const [row] = await sql<{
          role: UserRole
          department_id: string | null
          department_name: string | null
          is_active: boolean
        }[]>`
          select u.role, u.department_id, d.name as department_name, u.is_active
          from users u
          left join departments d on d.id = u.department_id
          where u.id = ${token.sub}
          limit 1
        `
        if (!row || !row.is_active) return null
        token['role'] = row.role
        token['departmentId'] = row.department_id ?? null
        token['departmentName'] = row.department_name ?? null
        token['refreshedAt'] = Date.now()
      }
      return token
    },

    session({ session, token }) {
      session.user.id = token.sub!
      session.user.role = token['role'] as UserRole
      session.user.departmentId = (token['departmentId'] as string | null) ?? null
      session.user.departmentName = (token['departmentName'] as string | null) ?? null
      return session
    },
  },

  pages: { signIn: '/login' },
  session: { strategy: 'jwt' },
})
