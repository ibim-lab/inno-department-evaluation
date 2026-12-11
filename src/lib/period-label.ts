// Labels for evaluation periods. A period normally covers one quarter; a
// combined period (e.g. Quý 3+4) covers `quarter` through `quarter_end`.
// Client-safe: no database imports.

export interface QuarterSpan {
  quarter: number
  quarter_end?: number | null
}

export function lastQuarter(p: QuarterSpan): number {
  return p.quarter_end && p.quarter_end > p.quarter ? p.quarter_end : p.quarter
}

/** Number of quarters a period covers; used as its weight in the year score. */
export function quarterCount(p: QuarterSpan): number {
  return lastQuarter(p) - p.quarter + 1
}

/** "Quý 3" or "Quý 3+4". */
export function quarterText(p: QuarterSpan): string {
  const qs: number[] = []
  for (let q = p.quarter; q <= lastQuarter(p); q++) qs.push(q)
  return `Quý ${qs.join('+')}`
}

/** "Quý 3 · 2026" or "Quý 3+4 · 2026". */
export function periodLabel(p: QuarterSpan & { year: number }): string {
  return `${quarterText(p)} · ${p.year}`
}

/** Quarter choices offered when creating or editing a period. */
export const QUARTER_CHOICES: { value: string; quarter: number; quarter_end: number | null }[] = [
  { value: '1',   quarter: 1, quarter_end: null },
  { value: '2',   quarter: 2, quarter_end: null },
  { value: '3',   quarter: 3, quarter_end: null },
  { value: '4',   quarter: 4, quarter_end: null },
  { value: '1-2', quarter: 1, quarter_end: 2 },
  { value: '3-4', quarter: 3, quarter_end: 4 },
]

export function quarterChoiceValue(p: QuarterSpan): string {
  return p.quarter_end && p.quarter_end > p.quarter ? `${p.quarter}-${p.quarter_end}` : String(p.quarter)
}

export function parseQuarterChoice(value: string): { quarter: number; quarter_end: number | null } {
  const c = QUARTER_CHOICES.find(c => c.value === value)
  return c ? { quarter: c.quarter, quarter_end: c.quarter_end } : { quarter: Number(value) || 1, quarter_end: null }
}

/**
 * Options for a quarter filter of one year: quarters 1–4, where a combined
 * period shows as one option (value = its first quarter) and hides the
 * quarters it absorbs. `exists` is false for quarters with no period.
 */
export function quarterFilterOptions(
  periods: (QuarterSpan & { year: number })[],
  year: number,
): { value: number; label: string; exists: boolean }[] {
  const ofYear = periods.filter(p => p.year === year)
  const options: { value: number; label: string; exists: boolean }[] = []
  for (let q = 1; q <= 4; q++) {
    if (ofYear.some(p => q > p.quarter && q <= lastQuarter(p))) continue
    const p = ofYear.find(p => p.quarter === q)
    options.push({ value: q, label: p ? quarterText(p) : `Quý ${q}`, exists: !!p })
  }
  return options
}
