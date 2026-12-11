import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { departmentsForPeriod } from '@/lib/org'

const DEFAULT_REGION = 'Miền Bắc'

type Criterion = { id: string; weight: number; input_type: string; region?: string | null }
type Evaluation = { id: string; target_id: string; total_score?: number | null }
type Score = { evaluation_id: string; criteria_id: string; raw_score: number | null }

function criteriaForRegion(criteria: Criterion[], region: string) {
  const regional = criteria.filter(c => (c.region ?? DEFAULT_REGION) === region)
  return regional.length > 0 ? regional : criteria.filter(c => !c.region)
}

function computeScore(
  criteria: Criterion[],
  received: Evaluation[],
  scores: Score[],
  autoScores: Map<string, number> | undefined
) {
  const scoreMap = new Map(scores.map(s => [`${s.evaluation_id}:${s.criteria_id}`, s]))
  let weightedSum = 0
  let hasAnyScore = false

  for (const c of criteria) {
    if (c.input_type === 'auto') {
      const raw = autoScores?.get(c.id) ?? null
      if (raw !== null) {
        hasAnyScore = true
        weightedSum += raw * Number(c.weight)
      }
      continue
    }

    const values = received
      .map(e => scoreMap.get(`${e.id}:${c.id}`)?.raw_score)
      .filter((raw): raw is number => raw != null)
      .map(Number)
    if (values.length === 0) continue

    const avgRaw = values.reduce((sum, raw) => sum + raw, 0) / values.length
    hasAnyScore = true
    weightedSum += avgRaw * Number(c.weight)
  }

  const totalWeight = criteria.reduce((sum, c) => sum + Number(c.weight), 0)
  return totalWeight > 0 && hasAnyScore ? weightedSum / totalWeight : null
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)

  if (searchParams.get('periods') === 'true') {
    const data = await sql<{ id: string; quarter: number; quarter_end: number | null; year: number; status: string }[]>`
      select id, quarter, quarter_end, year, status
      from evaluation_periods
      order by year desc, quarter desc
    `.catch(() => [])
    return NextResponse.json(data)
  }

  const periodId = searchParams.get('periodId')
  if (!periodId) return NextResponse.json({ error: 'Missing periodId' }, { status: 400 })

  const [period] = await sql<{ id: string; status: string }[]>`
    select id, status from evaluation_periods where id = ${periodId} limit 1
  `
  if (!period) return NextResponse.json({ error: 'Period not found' }, { status: 404 })

  const [depts, criteriaRows, submitted, autoScores, overrides] = await Promise.all([
    departmentsForPeriod(period),
    sql<Criterion[]>`
      select id, weight, input_type, region from criteria where period_id = ${periodId}
    `,
    sql<Evaluation[]>`
      select id, target_id, total_score from evaluations
      where period_id = ${periodId} and status = 'submitted'
    `,
    sql<{ dept_id: string; criteria_id: string; raw_score: number }[]>`
      select dept_id, criteria_id, raw_score from auto_scores where period_id = ${periodId}
    `,
    sql<{ dept_id: string; score: number }[]>`
      select dept_id, score from score_overrides where period_id = ${periodId}
    `,
  ])

  const criteria: Criterion[] = criteriaRows.map(c => ({ ...c, weight: Number(c.weight) }))

  const evalIds = submitted.map(e => e.id)
  let rawScores: Score[] = []
  if (evalIds.length > 0) {
    rawScores = await sql<Score[]>`
      select evaluation_id, criteria_id, raw_score
      from evaluation_scores
      where evaluation_id = any(${evalIds}::uuid[])
    `
  }

  const autoScoreMap = new Map<string, Map<string, number>>()
  for (const row of autoScores) {
    if (!autoScoreMap.has(row.dept_id)) autoScoreMap.set(row.dept_id, new Map())
    autoScoreMap.get(row.dept_id)!.set(row.criteria_id, Number(row.raw_score))
  }

  const overrideMap = new Map(overrides.map(o => [o.dept_id, Number(o.score)]))

  const results = depts.map(dept => {
    if (overrideMap.has(dept.id)) {
      return { id: dept.id, name: dept.name, code: dept.code, region: dept.region ?? DEFAULT_REGION, rank: 0, avgScore: overrideMap.get(dept.id)! }
    }

    const region = dept.region ?? DEFAULT_REGION
    const deptCriteria = criteriaForRegion(criteria, region)
    const received = submitted.filter(e => e.target_id === dept.id)
    const avgScore = computeScore(deptCriteria, received, rawScores, autoScoreMap.get(dept.id))

    return { id: dept.id, name: dept.name, code: dept.code, region, rank: 0, avgScore }
  })

  let rank = 1
  results
    .filter(r => r.avgScore != null)
    .sort((a, b) => (b.avgScore ?? 0) - (a.avgScore ?? 0))
    .forEach(r => { r.rank = rank++ })

  results.sort((a, b) => {
    if (a.avgScore != null && b.avgScore != null) return a.rank - b.rank
    if (a.avgScore != null) return -1
    if (b.avgScore != null) return 1
    return a.name.localeCompare(b.name)
  })

  return NextResponse.json(results)
}
