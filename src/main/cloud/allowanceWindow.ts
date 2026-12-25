/**
 * The length of the signed-in account's current allowance window, as the last
 * `my_plan` read reported it (my_plan.period_days, 261224: 1 for free accounts
 * on daily windows, 3 otherwise). Kept here, free of any Supabase import, so
 * synchronous main code (the companion's launch refusal line) can word the
 * reset cadence without a read of its own. null = unknown (no read yet, signed
 * out, or a server without the column), which callers treat as 3 days.
 */
let periodDays: number | null = null;

export function noteAllowancePeriodDays(days: number | null): void {
  periodDays = days;
}

export function lastAllowancePeriodDays(): number | null {
  return periodDays;
}
