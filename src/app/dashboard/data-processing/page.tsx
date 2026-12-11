import { auth } from '@/auth'
import { periodLabel as formatPeriodLabel } from '@/lib/period-label'
import { redirect } from 'next/navigation'
import { sql } from '@/lib/db'
import { getSelectedPeriod } from '@/lib/selected-period'
import DataProcessingClient from './DataProcessingClient'

export default async function DataProcessingPage() {
  const session = await auth()
  if (!session || session.user.role !== 'super_admin') redirect('/dashboard')

  const [deptsData, periodData] = await Promise.all([
    sql<{ id: string; name: string; code: string }[]>`select id, name, code from departments where is_active order by name`,
    getSelectedPeriod(),
  ])

  const departments = [...deptsData]
  const currentPeriodId = periodData?.id ?? null
  const periodLabel = periodData ? formatPeriodLabel(periodData) : null

  return (
    <DataProcessingClient
      departments={departments}
      currentPeriodId={currentPeriodId}
      periodLabel={periodLabel}
    />
  )
}
