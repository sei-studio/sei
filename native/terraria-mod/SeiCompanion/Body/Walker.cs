// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// "Walk until this holds": plans with Nav, hands the path to the Motor, and
// re-plans when the motor reports stuck or a partial path runs out. Jobs use
// it for every walk; it gives up after MaxReplans with a reason. It plans and
// arrives only with the feet on the ground and the body at rest, so a jump or
// a slide does not end a walk somewhere she is about to leave.

using System;
using Microsoft.Xna.Framework;
using Terraria;

namespace SeiCompanion.Body
{
	public sealed class Walker
	{
		public enum St { Running, Arrived, Failed }
		public const int MaxReplans = 5;

		private Func<int, int, bool> _goal;
		private Func<int, int, float> _h;
		private int _maxNodes;
		private int _replans;
		private bool _planned;
		private bool _reached;
		private bool _stuck;
		private bool _excused;
		private int _air;
		private Point? _to;
		private int _bestH = int.MaxValue;
		public string Fail;

		public void Reset()
		{
			_goal = null;
			_planned = false;
			_replans = 0;
			_stuck = false;
			_excused = false;
			_air = 0;
			_to = null;
			_bestH = int.MaxValue;
			Fail = null;
		}

		/// <summary>`to`: the tile this walk is about, for the reason when there is no way.</summary>
		public void Begin(Func<int, int, bool> goal, Func<int, int, float> h, int maxNodes = 6000, Point? to = null)
		{
			Reset();
			_goal = goal;
			_h = h;
			_to = to;
			_maxNodes = maxNodes;
		}

		public void NoteStuck() => _stuck = true;

		/// <summary>A fight took her off the path: planning again is not one more failed try.</summary>
		public void Excuse() => _excused = true;

		public bool ConsumeStuck()
		{
			bool s = _stuck;
			_stuck = false;
			return s;
		}

		public St Tick(Companion c)
		{
			var npc = c.Npc;
			if (npc == null || _goal == null) { Fail = "no body"; return St.Failed; }
			int fx = Motor.FeetX(npc), fy = Motor.FeetY(npc);
			if (_goal(fx, fy) && Motor.OnGround(npc))
			{
				c.Motor.Stop();
				_stuck = false;
				return Math.Abs(npc.velocity.X) < 0.3f ? St.Arrived : St.Running;
			}
			bool needPlan = !_planned || _stuck || !c.Motor.Active;
			if (!needPlan) return St.Running;
			if (!Motor.OnGround(npc) && ++_air < 90) { c.Motor.Stop(); return St.Running; } // let her land first
			_air = 0;
			if (_planned && !_excused)
			{
				// A partial path ran out, or the motor stalled: count it, unless it got closer.
				int hNow = (int)_h(fx, fy);
				if (hNow < _bestH - 2) _bestH = hNow;
				else _replans++;
			}
			_stuck = false;
			_excused = false;
			if (_replans > MaxReplans)
			{
				Fail = $"stuck at ({fx},{fy}); could not find a way{Why(fx, fy)}";
				return St.Failed;
			}
			var path = Nav.Find(WorldTiles.Instance, fx, fy, _goal, _h, out bool reached, _maxNodes);
			if (c.Trace != null) c.Note($"plan #{_replans} reached={reached} {(path == null ? "none" : string.Join(" ", path))}");
			if (path == null || path.Count == 0)
			{
				if (_goal(fx, fy)) { c.Motor.Stop(); return St.Arrived; }
				Fail = $"no way to get there from ({fx},{fy}){Why(fx, fy)}";
				return St.Failed;
			}
			_planned = true;
			_reached = reached;
			c.Motor.SetPath(path);
			return St.Running;
		}

		/// <summary>What is between her and the target, as far as the tiles show: ": lava is in the way, 6 tiles short".</summary>
		private string Why(int fx, int fy)
		{
			if (_to == null) return "";
			int dx = _to.Value.X - fx, dy = _to.Value.Y - fy;
			if (Math.Abs(dx) <= 3)
			{
				if (dy < -2) return $": it is {-dy} tiles above me and I cannot climb there";
				if (dy > 2) return $": it is {dy} tiles below me and I see no safe way down";
			}
			string what = Nav.Blocker(WorldTiles.Instance, fx, fy, Math.Sign(dx));
			return $": {(what == null ? "I see no way on" : $"{what} is in the way")}, {Math.Abs(dx)} tiles short";
		}

		public bool PlannedFullPath => _planned && _reached;
	}
}
