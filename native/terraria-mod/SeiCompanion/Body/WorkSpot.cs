// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// The spot a job works from (chop, mine, place). Game-free but for the body it
// walks, so NavTests can run it.

using System;

namespace SeiCompanion.Body
{
	public sealed class WorkSpot
	{
		private Func<int, int, bool> _reach, _stand;
		private Func<int, int, float> _h;
		private bool _walking;

		/// <summary>`reach`: from which tiles her arm gets to it. `stand`: where to walk to for that (all of it within reach).</summary>
		public void Set(Companion c, Func<int, int, bool> reach, Func<int, int, bool> stand, Func<int, int, float> h)
		{
			_reach = reach;
			_stand = stand;
			_h = h;
			_walking = false;
			if (!InReach(c)) Walk(c);
		}

		/// <summary>Arrived = she can work this tick. Failed = there is no way (Walker.Fail says why).</summary>
		public Walker.St Tick(Companion c)
		{
			// A fight, a hit or a fall can take her off it. No work from a distance: back first.
			if (!_walking && !InReach(c)) Walk(c);
			if (_walking)
			{
				var st = c.Walker.Tick(c);
				if (st != Walker.St.Arrived) return st;
				_walking = false;
			}
			return Walker.St.Arrived;
		}

		private bool InReach(Companion c) => _reach(Motor.FeetX(c.Npc), Motor.FeetY(c.Npc));

		private void Walk(Companion c)
		{
			_walking = true;
			c.Walker.Begin(_stand, _h, 5000);
		}
	}
}
