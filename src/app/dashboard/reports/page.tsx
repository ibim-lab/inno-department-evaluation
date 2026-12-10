import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { sql } from '@/lib/db'
import ReportsClient, { type Report } from './ReportsClient'

export default async function ReportsPage() {
  const session = await auth()
  const role = session?.user?.role as string | undefined

  if (!role || !['super_admin', 'leadership'].includes(role)) {
    redirect('/dashboard')
  }

  const data = await sql<Report[]>`
    select
      r.id,
      r.reason,
      r.created_at,
      r.reporter_dept_id,
      r.notification_id,
      case when d.id is null then null
           else json_build_object('id', d.id, 'name', d.name, 'code', d.code) end as reporter,
      case when n.id is null then null
           else json_build_object('id', n.id, 'data', n.data) end as notification
    from evaluation_reports r
    left join departments d on d.id = r.reporter_dept_id
    left join notifications n on n.id = r.notification_id
    order by r.created_at desc
  `

  return <ReportsClient initialReports={[...data]} />
}
