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
  return `Quý ${quartersOf(p).join('+')}`
}

/** "Quý 3 · 2026" or "Quý 3+4 · 2026". */
export function periodLabel(p: QuarterSpan & { year: number }): string {
  return `${quarterText(p)} · ${p.year}`
}

/** The quarters a period covers, e.g. [3, 4]. */
export function quartersOf(p: QuarterSpan): number[] {
  const qs: number[] = []
  for (let q = p.quarter; q <= lastQuarter(p); q++) qs.push(q)
  return qs
}

/**
 * Turns ticked quarters into a period range. Returns null unless they are
 * consecutive (a period cannot skip a quarter).
 */
export function toQuarterRange(quarters: number[]): { quarter: number; quarter_end: number | null } | null {
  const qs = [...new Set(quarters)].sort((a, b) => a - b)
  if (qs.length === 0 || qs.some((q, i) => q !== qs[0] + i)) return null
  return { quarter: qs[0], quarter_end: qs.length > 1 ? qs[qs.length - 1] : null }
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
