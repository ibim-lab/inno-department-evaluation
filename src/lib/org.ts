import { sql } from '@/lib/db'

/**
 * Which departments and leaders take part in a period.
 *
 * The organisation changes over time (Q3/2026: phòng ban → trung tâm). Old
 * units are kept with is_active = false so their history survives. A period
 * that is still running uses the current (active) structure; a closed period
 * shows the units that actually took part in it.
 */

export const DEFAULT_REGION = 'Miền Bắc'

export type OrgDepartment = {
  id: string
  name: string
  code: string | null
  region: string | null
  display_order: number
}

export type OrgLeader = {
  id: string
  name: string
  region: string | null
}

type PeriodRef = { id: string; status: string }

export function activeDepartments() {
  return sql<OrgDepartment[]>`
    select id, name, code, region, display_order
    from departments
    where is_active
    order by name
  `
}

export function activeLeaders() {
  return sql<OrgLeader[]>`
    select id, name, region from users
    where role = 'leadership' and is_active
  `
}

/** Departments that have any recorded data in one of the given periods. */
export function departmentsWithData(periodIds: string[]) {
  return sql<OrgDepartment[]>`
    select id, name, code, region, display_order
    from departments d
    where exists (select 1 from evaluations e where e.period_id = any(${periodIds}::uuid[]) and (e.target_id = d.id or e.evaluator_id = d.id))
       or exists (select 1 from auto_scores a where a.period_id = any(${periodIds}::uuid[]) and a.dept_id = d.id)
       or exists (select 1 from score_overrides o where o.period_id = any(${periodIds}::uuid[]) and o.dept_id = d.id)
    order by name
  `
}

export async function departmentsForPeriod(period: PeriodRef): Promise<OrgDepartment[]> {
  if (period.status !== 'closed') return [...await activeDepartments()]
  const withData = await departmentsWithData([period.id])
  return withData.length > 0 ? [...withData] : [...await activeDepartments()]
}

/**
 * Leaders of a period. A closed period lists the people who evaluated as
 * leaders then, even if their account has since moved to a unit.
 */
export async function leadersForPeriod(period: PeriodRef): Promise<OrgLeader[]> {
  if (period.status !== 'closed') return [...await activeLeaders()]
  const rows = await sql<OrgLeader[]>`
    select u.id, u.name, u.region from users u
    where exists (
      select 1 from evaluations e
      where e.period_id = ${period.id} and e.evaluator_id = u.id
    )
  `
  return rows.length > 0 ? [...rows] : [...await activeLeaders()]
}
