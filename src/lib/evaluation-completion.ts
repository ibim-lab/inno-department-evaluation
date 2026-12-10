import { sql } from '@/lib/db'

const DEFAULT_REGION = 'Miền Bắc'

type DepartmentRow = {
  id: string
  name: string
  code: string | null
  region: string | null
}

type LeaderRow = {
  id: string
  name: string
  region: string | null
}

type MatrixRow = {
  evaluator_id: string
  target_id: string
}

type EvaluationRow = {
  evaluator_id: string
  target_id: string
  status: string
}

export type RequiredEvaluationTask = {
  evaluatorId: string
  targetId: string
  evaluatorName: string
  targetName: string
  type: 'matrix' | 'leadership'
}

function labelDept(dept: DepartmentRow | undefined, fallback: string) {
  return dept ? (dept.code ?? dept.name) : fallback
}

export async function getEvaluationCompletion(periodId: string) {
  const [departments, leaders, matrix, evaluations] = await Promise.all([
    sql<DepartmentRow[]>`select id, name, code, region from departments where is_active`,
    sql<LeaderRow[]>`select id, name, region from users where role = 'leadership' and is_active`,
    sql<MatrixRow[]>`select evaluator_id, target_id from evaluation_matrix where period_id = ${periodId}`,
    sql<EvaluationRow[]>`select evaluator_id, target_id, status from evaluations where period_id = ${periodId}`,
  ])

  const deptById = new Map(departments.map(dept => [dept.id, dept]))
  const submitted = new Set(
    evaluations
      .filter(evaluation => evaluation.status === 'submitted')
      .map(evaluation => `${evaluation.evaluator_id}:${evaluation.target_id}`)
  )

  const required = new Map<string, RequiredEvaluationTask>()

  for (const row of matrix) {
    const evaluator = deptById.get(row.evaluator_id)
    const target = deptById.get(row.target_id)
    required.set(`${row.evaluator_id}:${row.target_id}`, {
      evaluatorId: row.evaluator_id,
      targetId: row.target_id,
      evaluatorName: labelDept(evaluator, row.evaluator_id),
      targetName: labelDept(target, row.target_id),
      type: 'matrix',
    })
  }

  for (const leader of leaders) {
    const leaderRegion = leader.region ?? DEFAULT_REGION
    for (const dept of departments) {
      if ((dept.region ?? DEFAULT_REGION) !== leaderRegion) continue
      required.set(`${leader.id}:${dept.id}`, {
        evaluatorId: leader.id,
        targetId: dept.id,
        evaluatorName: leader.name,
        targetName: labelDept(dept, dept.id),
        type: 'leadership',
      })
    }
  }

  const requiredTasks = [...required.values()]
  const incomplete = requiredTasks.filter(task => !submitted.has(`${task.evaluatorId}:${task.targetId}`))

  return {
    totalRequired: requiredTasks.length,
    submittedRequired: requiredTasks.length - incomplete.length,
    incomplete,
  }
}

export function completionErrorMessage(incompleteCount: number) {
  return `Chưa thể kết thúc kỳ đánh giá - còn ${incompleteCount} phiếu bắt buộc chưa hoàn thành.`
}
