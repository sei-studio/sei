/**
 * A hard money limit for the KTANE evals (261227). Every paid request first
 * reserves the most it could cost; when that would take the run over its
 * limit, nothing is sent and the run stops. So the total can end under the
 * limit, never over it.
 */
export class BudgetStop extends Error {
  constructor(spent: number, limit: number) {
    super(`stopped at the cost limit: ${spent.toFixed(4)} of ${limit} used, and the next request could go over it`);
    this.name = 'BudgetStop';
  }
}

export class Budget {
  spent = 0;
  private held = 0;
  readonly by: Record<string, number> = {};
  stopped = false;
  constructor(readonly limit: number) {
    if (!(limit > 0)) throw new Error('the cost limit must be a number above 0');
  }

  /**
   * Run one paid request. `worst` is the most it can cost, `actual` reads the
   * real cost off its result. A request that failed is booked at its worst:
   * it may have been billed.
   */
  async pay<T>(what: string, worst: number, send: () => Promise<T>, actual: (r: T) => number): Promise<T> {
    if (this.stopped || !Number.isFinite(worst) || this.spent + this.held + worst > this.limit) {
      this.stopped = true;
      throw new BudgetStop(this.spent, this.limit);
    }
    this.held += worst;
    let cost = worst;
    try {
      const r = await send();
      cost = actual(r);
      return r;
    } finally {
      this.held -= worst;
      this.spent += cost;
      this.by[what] = (this.by[what] ?? 0) + cost;
    }
  }
}
