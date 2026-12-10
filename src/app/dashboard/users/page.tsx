import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { sql } from '@/lib/db'
import UsersClient, { type AppUser, type Department } from './UsersClient'

export default async function UsersPage() {
  const session = await auth()
  if (!session || !['super_admin', 'leadership'].includes(session.user.role)) redirect('/dashboard')

  const [usersData, deptsData] = await Promise.all([
    sql<AppUser[]>`
      select
        u.id, u.name, u.email, u.role, u.department_id, u.region, u.is_active,
        case when d.id is null then null
             else json_build_object('id', d.id, 'name', d.name, 'code', d.code) end as departments
      from users u
      left join departments d on d.id = u.department_id
      order by u.name
    `,
    sql<Department[]>`select id, name, code, region, is_active from departments order by name`,
  ])

  const users = [...usersData]
  const departments = [...deptsData]

  return <UsersClient initialUsers={users} departments={departments} />
}
