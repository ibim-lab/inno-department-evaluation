import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { sql } from '@/lib/db'
import DepartmentsClient, { type Department } from './DepartmentsClient'

export default async function DepartmentsPage() {
  const session = await auth()
  if (!session || !['super_admin', 'leadership'].includes(session.user.role)) redirect('/dashboard')

  const [deptsData, userCounts] = await Promise.all([
    sql<{ id: string; name: string; code: string | null; region: string | null; is_active: boolean }[]>`
      select id, name, code, region, is_active from departments order by name
    `,
    sql<{ department_id: string }[]>`select department_id from users where department_id is not null and is_active`,
  ])

  const countMap = new Map<string, number>()
  for (const u of userCounts) {
    if (u.department_id) countMap.set(u.department_id, (countMap.get(u.department_id) ?? 0) + 1)
  }

  const departments: Department[] = deptsData.map(d => ({
    ...d,
    userCount: countMap.get(d.id) ?? 0,
  }))

  return <DepartmentsClient initialDepartments={departments} />
}
