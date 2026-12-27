// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// Side-view A* over tiles for a body one tile wide and three tall. Game-free
// (tiles come through ITileQuery) so NavTests can run it on any machine.
//
// A node (x, y) is the tile the feet occupy; the body fills (x, y-2..y) and
// stands on (x, y+1). Moves: walk, step up one tile, walk off a ledge and fall,
// drop through a platform, and jump (up to MaxJumpUp tiles high, MaxJumpAcross
// tiles across) then land. The body is as wide as a hole one tile wide: it
// walks over those (now and then it drops in, so only over ones it can jump
// back out of) and never plans to go down one. Falls stop at MaxFall, the depth
// a player survives, and no jump goes over lava or lands right beside it.

using System;
using System.Collections.Generic;

namespace SeiCompanion.Body
{
	public interface ITileQuery
	{
		bool InWorld(int x, int y);
		/// <summary>A tile that blocks the body (solid, not actuated, not a platform, not a closed door).</summary>
		bool Solid(int x, int y);
		/// <summary>A closed door: blocks until opened, which the motor does.</summary>
		bool Door(int x, int y);
		/// <summary>Something the body can stand on: solid, or solid-top (platform, table).</summary>
		bool Floor(int x, int y);
		/// <summary>A solid-top tile the body can drop through.</summary>
		bool Platform(int x, int y);
		/// <summary>Lava or a damaging block: never path through or onto it.</summary>
		bool Hazard(int x, int y);
	}

	public enum Move : byte { Start, Walk, Step, Fall, Drop, Jump }

	public struct NavStep
	{
		public int X, Y;
		public Move Move;
		/// <summary>Jump: how many tiles the feet have to rise to clear what is in between.</summary>
		public int Up;
		public NavStep(int x, int y, Move m, int up = 0) { X = x; Y = y; Move = m; Up = up; }
		public override string ToString() => $"{Move}({X},{Y})";
	}

	public static class Nav
	{
		public const int BodyHeight = 3;
		public const int MaxJumpUp = 5;
		public const int MaxJumpAcross = 4;
		public const int MaxFall = 25;
		public const int MaxHole = 4;

		private static bool Clear(ITileQuery q, int x, int y, bool doorsOk) =>
			q.InWorld(x, y) && !q.Solid(x, y) && !q.Hazard(x, y) && (doorsOk || !q.Door(x, y));

		public static bool BodyFits(ITileQuery q, int x, int y, bool doorsOk = true)
		{
			for (int k = 0; k < BodyHeight; k++)
				if (!Clear(q, x, y - k, doorsOk)) return false;
			return true;
		}

		/// <summary>Something holds the body up: a floor, or a shallow hole one tile wide with a floor on both sides.</summary>
		public static bool Support(ITileQuery q, int x, int y)
		{
			if (!q.InWorld(x, y)) return false;
			if (q.Floor(x, y)) return true;
			if (!q.InWorld(x - 1, y) || !q.InWorld(x + 1, y) || !q.Floor(x - 1, y) || !q.Floor(x + 1, y)) return false;
			for (int d = 0; d <= MaxHole; d++)
			{
				if (q.Hazard(x, y + d) || q.Door(x, y + d)) return false;
				if (q.Floor(x, y + d)) return true;
			}
			return false;
		}

		public static bool Standable(ITileQuery q, int x, int y) =>
			BodyFits(q, x, y) && Support(q, x, y + 1) && !q.Hazard(x, y + 1) && !q.Door(x, y + 1);

		/// <summary>Lava within `side` columns that a body sliding on from a landing at (x, y) could end up in.</summary>
		private static bool HazardBeside(ITileQuery q, int x, int y, int side)
		{
			for (int dx = -side; dx <= side; dx++)
				for (int dy = -1; dy <= 3; dy++)
					if (q.InWorld(x + dx, y + dy) && q.Hazard(x + dx, y + dy)) return true;
			return false;
		}

		/// <summary>Walking right beside lava is a last resort.</summary>
		private static float Edge(ITileQuery q, int x, int y) => HazardBeside(q, x, y, 1) ? 6f : 0f;

		/// <summary>True when what lies under (x, y), before any floor, is lava.</summary>
		private static bool HazardBelow(ITileQuery q, int x, int y)
		{
			for (int d = 0; d <= MaxFall && q.InWorld(x, y + d); d++)
			{
				if (q.Hazard(x, y + d)) return true;
				if (q.Floor(x, y + d)) return false;
			}
			return false;
		}

		/// <summary>First standable feet row at or below y in column x, falling through clear cells only.</summary>
		public static int Land(ITileQuery q, int x, int y, int maxFall = MaxFall, bool throughPlatforms = false)
		{
			for (int d = 0; d <= maxFall; d++)
			{
				int yy = y + d;
				if (!BodyFits(q, x, yy, doorsOk: false)) return int.MinValue;
				if (Support(q, x, yy + 1) && !(throughPlatforms && d == 0 && q.Platform(x, yy + 1)))
					return q.Hazard(x, yy + 1) ? int.MinValue : yy;
			}
			return int.MinValue;
		}

		private static long Key(int x, int y) => ((long)x << 32) | (uint)y;

		private struct Rec
		{
			public float G;
			public long Parent;
			public Move Move;
			public int X, Y, Up;
		}

		/// <summary>
		/// Path from (sx, sy) to the first node where goal(x, y) holds. Returns
		/// the steps after the start (empty when the start already satisfies the
		/// goal), or a path to the node closest to the goal by `h` when the goal
		/// is out of reach (reached = false), or null when even that is nothing.
		/// </summary>
		public static List<NavStep> Find(ITileQuery q, int sx, int sy, Func<int, int, bool> goal, Func<int, int, float> h, out bool reached, int maxNodes = 6000)
		{
			reached = false;
			if (!Standable(q, sx, sy))
			{
				// Leaning on a lip: the body is wider than its middle column.
				if (Standable(q, sx - 1, sy)) { sx--; goto found; }
				if (Standable(q, sx + 1, sy)) { sx++; goto found; }
				int land = Land(q, sx, sy, maxFall: 200); // already falling: as deep as it goes
				if (land == int.MinValue)
				{
					// Squeezed or mid-air over a pit: try the columns either side.
					foreach (int dx in new[] { 0, -1, 1 })
					{
						for (int dy = -1; dy <= 1; dy++)
						{
							if (Standable(q, sx + dx, sy + dy)) { sx += dx; sy += dy; goto found; }
						}
					}
					return null;
				}
				sy = land;
			}
			found:
			var recs = new Dictionary<long, Rec>();
			var open = new PriorityQueue<long, float>();
			long start = Key(sx, sy);
			recs[start] = new Rec { G = 0, Parent = -1, Move = Move.Start, X = sx, Y = sy };
			open.Enqueue(start, h(sx, sy));
			var closed = new HashSet<long>();
			long best = start;
			float bestH = h(sx, sy);
			int expanded = 0;
			var nbrs = new List<(int x, int y, Move m, float c, int up)>(64);

			while (open.Count > 0 && expanded < maxNodes)
			{
				long k = open.Dequeue();
				if (!closed.Add(k)) continue;
				var cur = recs[k];
				expanded++;
				if (goal(cur.X, cur.Y)) { reached = true; return Build(recs, k); }
				float hh = h(cur.X, cur.Y);
				if (hh < bestH) { bestH = hh; best = k; }

				nbrs.Clear();
				Neighbours(q, cur.X, cur.Y, nbrs);
				foreach (var n in nbrs)
				{
					long nk = Key(n.x, n.y);
					if (closed.Contains(nk)) continue;
					float g = cur.G + n.c;
					if (recs.TryGetValue(nk, out var old) && old.G <= g) continue;
					recs[nk] = new Rec { G = g, Parent = k, Move = n.m, X = n.x, Y = n.y, Up = n.up };
					open.Enqueue(nk, g + h(n.x, n.y));
				}
			}
			if (best == start) return goal(sx, sy) ? new List<NavStep>() : null;
			return Build(recs, best);
		}

		private static List<NavStep> Build(Dictionary<long, Rec> recs, long k)
		{
			var path = new List<NavStep>();
			while (k != -1)
			{
				var r = recs[k];
				if (r.Move != Move.Start) path.Add(new NavStep(r.X, r.Y, r.Move, r.Up));
				k = r.Parent;
			}
			path.Reverse();
			return path;
		}

		public static void Neighbours(ITileQuery q, int x, int y, List<(int x, int y, Move m, float c, int up)> outList)
		{
			for (int dir = -1; dir <= 1; dir += 2)
			{
				int nx = x + dir;
				bool walked = false;
				// Walk level.
				if (Standable(q, nx, y)) { outList.Add((nx, y, Move.Walk, 1f + Edge(q, nx, y), 0)); walked = true; }
				// Step up one (needs head room above the current column too).
				else if (Standable(q, nx, y - 1) && Clear(q, x, y - BodyHeight, true)) { outList.Add((nx, y - 1, Move.Step, 1.4f + Edge(q, nx, y - 1), 0)); walked = true; }
				// Walk off a ledge and fall.
				else if (BodyFits(q, nx, y) && !Support(q, nx, y + 1))
				{
					int land = Land(q, nx, y + 1, maxFall: MaxFall - 1);
					if (land != int.MinValue && !HazardBeside(q, nx, land, 1)) outList.Add((nx, land, Move.Fall, 1f + (land - y) * 0.15f, 0));
				}
				// Jumps: rise H, slide across at the apex, then land.
				for (int hgt = 1; hgt <= MaxJumpUp + 1; hgt++)
				{
					int ay = y - hgt;
					// Head room over the take-off column.
					if (!Clear(q, x, ay - (BodyHeight - 1), false)) break;
					for (int dx = 1; dx <= MaxJumpAcross + 1; dx++)
					{
						int tx = x + dir * dx;
						if (!BodyFits(q, tx, ay, doorsOk: false) || HazardBelow(q, tx, ay)) break;
						if (dx == 1 && walked && hgt <= 1) continue;
						int land = Land(q, tx, ay, maxFall: MaxJumpUp + 8);
						if (land == int.MinValue) continue;
						int rise = y - land; // > 0 = landed higher
						if (rise > MaxJumpUp) continue;
						if (rise < -8) continue;
						// Only keep jumps that reach somewhere walking cannot.
						if (dx == 1 && rise <= 1 && walked) continue;
						if (dx == 1 && rise == 0) continue;
						if (rise <= 0 && dx <= 1) continue;
						// Only the lowest apex that works for this landing spot.
						if (rise > 0 && hgt < rise) continue;
						if (hgt > Math.Max(rise, 0) + 2) continue;
						if (HazardBeside(q, tx, land, 2)) continue;
						outList.Add((tx, land, Move.Jump, 2f + hgt * 0.4f + dx + Math.Max(0, -rise) * 0.15f, hgt));
					}
				}
			}
			// Drop through a platform under the feet.
			if (q.InWorld(x, y + 1) && q.Platform(x, y + 1) && (q.Floor(x, y + 2) || !Support(q, x, y + 2)))
			{
				int land = Land(q, x, y + 1);
				if (land != int.MinValue && land > y && !HazardBeside(q, x, land, 1)) outList.Add((x, land, Move.Drop, 2f + (land - y) * 0.15f, 0));
			}
		}

		/// <summary>Whether the next two columns toward dir can be walked without looking: no wall, no drop deeper than a jump back up, no lava.</summary>
		public static bool CanBackOff(ITileQuery q, int x, int y, int dir)
		{
			for (int i = 1; i <= 2; i++)
			{
				x += dir;
				if (!BodyFits(q, x, y, doorsOk: false) && !BodyFits(q, x, --y, doorsOk: false)) return false;
				y = Land(q, x, y, maxFall: MaxJumpUp);
				if (y == int.MinValue || HazardBeside(q, x, y, 2)) return false;
			}
			return true;
		}

		/// <summary>What stops a body at (x, y) from going on toward dir (-1 or 1), in a few words.</summary>
		public static string Blocker(ITileQuery q, int x, int y, int dir)
		{
			for (int i = 1; i <= MaxJumpAcross + 1; i++)
			{
				int cx = x + dir * i;
				if (HazardBelow(q, cx, y - 1)) return "lava";
				int up = 0;
				while (up <= MaxJumpUp && !BodyFits(q, cx, y - up)) up++;
				if (up > MaxJumpUp) return "a wall";
				if (Land(q, cx, y - up) == int.MinValue) return $"a drop of more than {MaxFall} tiles";
			}
			return null;
		}
	}
}
