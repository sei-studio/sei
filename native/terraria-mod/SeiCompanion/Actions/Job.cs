// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// A verb that takes time (walk, mine, chop, craft at a station...). Start and
// Tick return null while running, or a result whose Detail becomes the tool
// result the brain reads. Every job has a wall-clock budget.

using SeiCompanion.Body;

namespace SeiCompanion.Actions
{
	public struct JobResult
	{
		public bool Ok;
		public string Detail;
		public JobResult(bool ok, string detail) { Ok = ok; Detail = detail; }
	}

	public abstract class Job
	{
		public string CmdId;
		public string Name;
		protected int Ticks;
		protected virtual int TimeoutTicks => 60 * 90;

		/// <summary>False for jobs that carry the player's intent (come, goTo, give): combat may swing but never takes the legs.</summary>
		public virtual bool YieldsToCombat => true;

		public abstract JobResult? Start(Companion c);

		public JobResult? Tick(Companion c)
		{
			if (++Ticks > TimeoutTicks) return Timeout(c);
			return Step(c);
		}

		protected abstract JobResult? Step(Companion c);

		/// <summary>Test harness: the time is up on the next tick.</summary>
		public void Expire() => Ticks = TimeoutTicks;

		/// <summary>Out of time. What was done by then counts: ok when it is something.</summary>
		protected virtual JobResult? Timeout(Companion c)
		{
			string done = SoFar();
			return done == null ? Fail($"gave up after {TimeoutTicks / 60}s") : Ok($"{done}; then ran out of time after {TimeoutTicks / 60}s");
		}

		/// <summary>What is done already ("chopped 2 of 5 trees (got Wood x18)"), or null for nothing. Told when the job ends early.</summary>
		public virtual string SoFar() => null;

		/// <summary>The result line of a job that somebody or something stopped.</summary>
		public string Stopped(string reason) => SoFar() is string done ? $"{reason}; before that I {done}" : reason;

		public virtual void Abort(Companion c, string reason) { }

		protected static JobResult Ok(string detail) => new(true, detail);
		protected static JobResult Fail(string detail) => new(false, detail);
	}
}
