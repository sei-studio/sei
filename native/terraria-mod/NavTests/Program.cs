// Game-free checks for the companion's path finder (Body/Nav.cs) on ASCII maps.
//   #  solid      =  platform      D  closed door      L  lava      ~  water
//   S  start (feet)   G  goal (feet)   .  air
// Exit code 0 when every case passes.

using System;
using System.Collections.Generic;
using System.Linq;
using SeiCompanion.Body;

public sealed class Grid : ITileQuery
{
	private readonly string[] _rows;
	public Grid(params string[] rows) { _rows = rows; }
	public int W => _rows[0].Length;
	public int H => _rows.Length;
	private char At(int x, int y) => InWorld(x, y) ? _rows[y][x] : '#';
	public bool InWorld(int x, int y) => x >= 0 && y >= 0 && y < _rows.Length && x < _rows[y].Length;
	public bool Solid(int x, int y) => At(x, y) == '#';
	public bool Door(int x, int y) => At(x, y) == 'D';
	public bool Floor(int x, int y) => At(x, y) is '#' or '=';
	public bool Platform(int x, int y) => At(x, y) == '=';
	public bool Hazard(int x, int y) => At(x, y) == 'L';
	public bool Water(int x, int y) => At(x, y) == '~';
	public (int x, int y) Find(char c)
	{
		for (int y = 0; y < H; y++)
			for (int x = 0; x < _rows[y].Length; x++)
				if (_rows[y][x] == c) return (x, y);
		throw new Exception($"no {c} on the map");
	}
}

internal static class Program
{
	private static int _failed;

	private static void Case(string name, bool expectReach, params string[] rows)
	{
		var g = new Grid(rows.Select(r => r.Replace('S', '.').Replace('G', '.')).ToArray());
		var raw = new Grid(rows);
		var (sx, sy) = raw.Find('S');
		var (gx, gy) = raw.Find('G');
		var path = Nav.Find(g, sx, sy, (x, y) => x == gx && y == gy, (x, y) => Math.Abs(x - gx) + Math.Abs(y - gy), out bool reached) ?? new List<NavStep>();
		bool ok = reached == expectReach;
		if (ok && reached)
		{
			// Every step must stand somewhere the body fits.
			foreach (var s in path)
				if (!Nav.BodyFits(g, s.X, s.Y)) { ok = false; break; }
			var last = path.LastOrDefault();
			if (path.Count > 0 && (last.X != gx || last.Y != gy)) ok = false;
		}
		Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {name}: reached={reached} steps={path.Count} {(path.Count > 0 ? string.Join(" ", path.Take(12)) : "")}");
		if (!ok) _failed++;
	}

	/// <summary>Backing off to the right without looking.</summary>
	private static void Backs(bool want, params string[] rows)
	{
		var (x, y) = new Grid(rows).Find('S');
		bool got = Nav.CanBackOff(new Grid(rows.Select(r => r.Replace('S', '.')).ToArray()), x, y, 1);
		Console.WriteLine($"{(got == want ? "ok  " : "FAIL")} back off: {want}");
		if (got != want) _failed++;
	}

	private static void Says(string want, params string[] rows)
	{
		var (x, y) = new Grid(rows).Find('S');
		string got = Nav.Blocker(new Grid(rows.Select(r => r.Replace('S', '.')).ToArray()), x, y, 1);
		Console.WriteLine($"{(got == want ? "ok  " : "FAIL")} in the way: {got ?? "nothing"}");
		if (got != want) _failed++;
	}

	private static void Check(string name, bool ok, string got = "")
	{
		Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {name}{(got.Length > 0 ? ": " + got : "")}");
		if (!ok) _failed++;
	}

	/// <summary>Walk the real Walker and Motor from S to G. `each` runs before every tick: true = a fight has the legs in this one.</summary>
	private static void Walks(string name, Func<int, Companion, bool> each, bool wantArrive, params string[] rows)
	{
		var raw = new Grid(rows);
		var (sx, sy) = raw.Find('S');
		var (gx, gy) = raw.Find('G');
		char under = rows.Any(r => r.Contains("~S") || r.Contains("S~")) ? '~' : '.', at = rows.Any(r => r.Contains("~G") || r.Contains("G~")) ? '~' : '.';
		var g = new Grid(rows.Select(r => r.Replace('S', under).Replace('G', at)).ToArray());
		WorldTiles.Instance.Map = g;
		var c = new Companion { Trace = new List<string>() };
		c.Npc.position = new Microsoft.Xna.Framework.Vector2(sx * 16, (sy + 1) * 16 - c.Npc.height);
		c.Walker.Begin((x, y) => Math.Abs(x - gx) <= 1 && Math.Abs(y - gy) <= 1, (x, y) => Math.Abs(x - gx) + Math.Abs(y - gy));
		var st = Walker.St.Running;
		bool fought = false;
		int t = 0;
		for (; t < 60 * 60 && st == Walker.St.Running; t++)
		{
			c.Npc.Sense(g);
			bool fight = each?.Invoke(t, c) == true;
			if (fought && !fight) FightOver(c);
			fought = fight;
			if (!fight) st = c.Walker.Tick(c);
			if (c.Motor.Active)
			{
				c.Motor.Tick(c.Npc, out _, out bool stuck);
				if (stuck) c.Walker.NoteStuck();
			}
			else if (!fight) Motor.Brake(c.Npc);
			c.Npc.Move(g, c.Motor.DropTicks > 0);
		}
		Check(name, st == Walker.St.Arrived == wantArrive, $"{st} at ({Motor.FeetX(c.Npc)},{Motor.FeetY(c.Npc)}) after {t} ticks{(c.Walker.Fail == null ? "" : ", says: " + c.Walker.Fail)}");
	}

	/// <summary>What Companion.Tick does when a fight hands the legs back.</summary>
	private static void FightOver(Companion c)
	{
		c.Motor.Stop();
		c.Walker.Excuse();
	}

	/// <summary>120 ticks of work on G (a tree: reach 3, stand within 2), from S. `each` as in Walks. want: Arrived = done, Failed = she gave up; never from out of reach.</summary>
	private static void Works(string name, Func<int, int, Companion, bool> each, Walker.St want, int mostWalking, params string[] rows)
	{
		var raw = new Grid(rows);
		var (sx, sy) = raw.Find('S');
		var (gx, gy) = raw.Find('G');
		var g = new Grid(rows.Select(r => r.Replace('S', '.').Replace('G', '.')).ToArray());
		WorldTiles.Instance.Map = g;
		var c = new Companion { Trace = new List<string>() };
		c.Npc.position = new Microsoft.Xna.Framework.Vector2(sx * 16, (sy + 1) * 16 - c.Npc.height);
		bool Reach(int x, int y) => Math.Abs(x - gx) <= 3 && Math.Abs(y - gy) <= 3;
		var spot = new WorkSpot();
		spot.Set(c, Reach, (x, y) => Math.Abs(x - gx) <= 2 && Math.Abs(y - gy) <= 1, (x, y) => Math.Abs(x - gx) + Math.Abs(y - gy));
		var st = Walker.St.Running;
		int done = 0, away = 0, walked = 0;
		bool fought = false;
		for (int t = 0; t < 60 * 60 && done < 120 && st != Walker.St.Failed; t++)
		{
			c.Npc.Sense(g);
			bool fight = each?.Invoke(t, done, c) == true;
			if (fought && !fight) FightOver(c);
			fought = fight;
			if (!fight)
			{
				st = spot.Tick(c);
				if (st == Walker.St.Running && done > 0) walked++;
				if (st == Walker.St.Arrived) { done++; if (!Reach(Motor.FeetX(c.Npc), Motor.FeetY(c.Npc))) away++; }
			}
			if (c.Motor.Active)
			{
				c.Motor.Tick(c.Npc, out _, out bool stuck);
				if (stuck) c.Walker.NoteStuck();
			}
			else if (!fight) Motor.Brake(c.Npc);
			c.Npc.Move(g, c.Motor.DropTicks > 0);
		}
		Check(name, away == 0 && walked <= mostWalking && (want == Walker.St.Failed ? st == want : done >= 120), $"{done} ticks of work, {away} of them from out of reach, {walked} walking back, {st}");
	}

	private static void Rules()
	{
		// Engages(aggressive, tiles to her, tiles to the player, she is trailing them); GoesAfter(aggressive, she sees it, ticks out of reach)
		Check("fights what is close to her", Reflex.Engages(false, 5, 6, true));
		Check("fights what is close to the player", Reflex.Engages(false, 15, 5, true));
		Check("lets a far one be", !Reflex.Engages(false, 15, 20, true));
		Check("aggressive goes further", Reflex.Engages(true, 15, 20, true));
		Check("does not run off after one far from the player", !Reflex.Engages(true, 15, 40, true));
		Check("fights back when the player is far away and she works alone", Reflex.Engages(false, 3, 60, false));
		Check("fights back when she fell behind the player", Reflex.Engages(false, 2, 50, true));
		Check("but catches up first when it is not on her yet", !Reflex.Engages(false, 7, 50, true));
		Check("goes for one she sees", Reflex.GoesAfter(false, true, 0));
		Check("stays in when it is behind a wall (defensive)", !Reflex.GoesAfter(false, false, 0));
		Check("aggressive goes around the wall", Reflex.GoesAfter(true, false, 0));
		Check("keeps going after one for a few seconds", Reflex.GoesAfter(false, true, 60 * 3));
		Check("and tries again later", Reflex.GoesAfter(false, true, 60 * 9));
		Check("stops going after one she cannot get to", !Reflex.GoesAfter(true, true, 60 * 6));

		var flat = new Grid(Enumerable.Repeat("............", 14).Concat(new[] { "############" }).ToArray());
		void Ground(string name, Grid g, int x, int y, (int, int)? want, PlayerGround p = null)
		{
			bool ok = (p ?? new PlayerGround()).Find(g, x, y, out int gx, out int gy);
			Check(name, want == null ? !ok : ok && (gx, gy) == want.Value, ok ? $"({gx},{gy})" : "nowhere");
		}
		Ground("the player on the ground is where they stand", flat, 6, 13, (6, 13));
		Ground("in the middle of a jump: the ground under them", flat, 6, 7, (6, 13));
		var ledge = new Grid("......", "......", "......", "###...", "###...", "######");
		Ground("on the very edge, their middle over air: still up there", ledge, 3, 2, (2, 2));
		var pit = new Grid(Enumerable.Repeat("..........", 5).Concat(Enumerable.Repeat("####....##", 40)).ToArray());
		var seen = new PlayerGround();
		Ground("before a pit", pit, 2, 4, (2, 4), seen);
		Ground("over a pit too deep to follow: where they last stood", pit, 6, 2, (2, 4), seen);
		Ground("over a pit and never seen on the ground: nowhere", pit, 6, 2, null);
	}

	private static void Walking()
	{
		string wide(string s, int n) => string.Concat(Enumerable.Repeat(s, n));
		string air = wide(".", 60);
		string[] plain = { air, air, air, air, air, air, ".S" + wide(".", 50) + "G" + wide(".", 7), wide("#", 60) };
		Walks("flat", null, true, plain);
		Walks("eight fights on the way do not use up the tries", (t, c) =>
		{
			if (t < 40 || t > 40 + 8 * 60 || (t - 40) % 60 >= 45) return false;
			c.Motor.Stop();
			c.Motor.Steer(c.Npc, -100f); // she backs off from it
			return true;
		}, true, plain);
		Walks("a fight that left a path to the enemy behind", (t, c) =>
		{
			if (t is < 60 or > 100) return false;
			if (t == 60) c.Motor.SetPath(new List<NavStep> { new(1, 6, Move.Walk) });
			return true;
		}, true, plain);
		Walks("hit off the path in the middle of a jump", (t, c) =>
		{
			if (t % 50 != 20 || t > 600) return false;
			c.Npc.velocity = new Microsoft.Xna.Framework.Vector2(-4f, -3f);
			c.Walker.Excuse(); // Companion.OnDamaged
			return false;
		}, true, air, air, air, air, air, air, ".S........................G" + wide(".", 33), wide("#", 12) + "..." + wide("#", 45), wide("#", 60));
		Walks("stopped in the middle of a jump, then sent on", (t, c) =>
		{
			if (t is < 85 or > 115) return false;
			if (t == 85) Check("  (she is in the air then)", !Motor.OnGround(c.Npc));
			c.Motor.Stop();
			return true;
		}, true, air, air, air, air, air, air, ".S........................G" + wide(".", 33), wide("#", 12) + "...." + wide("#", 44), wide("#", 12) + "...." + wide("#", 44), wide("#", 60));
		string w(int l, int n) => wide("#", l) + wide("~", n) + wide("#", 60 - l - n);
		Walks("through a pond four deep", null, true, air, air, air, air, air, air, ".S........................G" + wide(".", 33), w(8, 12), w(8, 12), w(9, 10), w(10, 8), wide("#", 60));
		Walks("out of a pond with a steep side", null, true, air, air, air, air, air, air, ".S........................G" + wide(".", 33), w(8, 12), w(8, 12), w(8, 12), w(8, 12), wide("#", 60));
		Walks("out of deep water she is standing in", null, true, air, air, air, air, air, air, wide(".", 26) + "G" + wide(".", 33), w(8, 12), w(8, 12), w(8, 12), "########~~~S~~~~~~~~" + wide("#", 40), wide("#", 60));
		Walks("up three platforms", null, true, "............", "............", "......G.....", "...======...", "............", "............", "............", "...======...", "............", "............", "............", "...======...", "............", "............", "............", ".S..........", "############");
		Walks("down three platforms", null, true, "............", "............", ".....S......", "...======...", "............", "............", "............", "...======...", "............", "............", "............", "...======...", "............", "............", ".....G......", "############");
		Walks("down through platforms under water", null, true, "............", "............", "............", ".....S......", "...======...", "~~~~~~~~~~~~", "~~~~~~~~~~~~", "~~~~~~~~~~~~", "...======...", "~~~~~~~~~~~~", "~~~~~~~~~~~~", "~~~~~G~~~~~~", "############");
		string wall = wide(".", 20) + "##" + wide(".", 38);
		Walks("a wall is still a wall", null, false, wall, wall, wall, wall, wall, wall, wall, ".S" + wide(".", 18) + "##" + wide(".", 8) + "G" + wide(".", 29), wide("#", 60));
	}

	private static void Working()
	{
		string wide(string s, int n) => string.Concat(Enumerable.Repeat(s, n));
		string air = wide(".", 60);
		string[] flat = { air, air, air, air, air, air, ".S" + wide(".", 25) + "G" + wide(".", 32), wide("#", 60) };
		// A fight: from the 40th tick of work she is driven `dir` for `n` ticks.
		Func<int, int, Companion, bool> Driven(float dir, int n)
		{
			int from = -1;
			return (t, done, c) =>
			{
				if (from < 0 && done == 40) from = t;
				if (from < 0 || t >= from + n) return false;
				c.Motor.Stop();
				c.Motor.Steer(c.Npc, dir);
				return true;
			};
		}
		Works("work in peace: no walking once she is there", null, Walker.St.Arrived, 0, flat);
		Works("a fight took her ten tiles off: she walks back first", Driven(-100f, 70), Walker.St.Arrived, 300, flat);
		Works("the same, off to the other side", Driven(100f, 70), Walker.St.Arrived, 300, flat);
		Works("a nudge that leaves her in reach: she works on", Driven(100f, 6), Walker.St.Arrived, 0, flat);
		Works("driven down a step of four: she climbs back", Driven(-100f, 70), Walker.St.Arrived, 600,
			air, air, air, air, air, air, wide(".", 24) + "SG" + wide(".", 34), wide(".", 20) + wide("#", 40), wide(".", 20) + wide("#", 40), wide(".", 20) + wide("#", 40), wide(".", 20) + wide("#", 40), wide("#", 60));
		Works("driven into a hole she cannot leave: she stops", Driven(-100f, 90), Walker.St.Failed, 60 * 60,
			new[] { air, air, air, air, air, air, wide(".", 24) + "SG" + wide(".", 34) }.Concat(Enumerable.Repeat(wide("#", 14) + wide(".", 6) + wide("#", 40), 9)).Append(wide("#", 60)).ToArray());
	}

	private static int Main()
	{
		Working();
		Rules();
		Walking();
		Case("flat walk", true,
			"..........",
			"..........",
			".S......G.",
			"##########");
		Case("one-block step", true,
			"..........",
			"..........",
			"......G...",
			".S....#...",
			"##########");
		Case("jump onto a ledge 4 up", true,
			"..........",
			"..........",
			"..........",
			"......G...",
			"......#...",
			"......#...",
			"......#...",
			".S....#...",
			"##########");
		Case("wall too high to jump", false,
			"......#...",
			"......#...",
			"......#...",
			"......#...",
			"......#...",
			"......#...",
			"......#...",
			".S....#.G.",
			"##########");
		Case("gap jump", true,
			"..........",
			"..........",
			"..........",
			"..........",
			".S......G.",
			"####...###",
			"####...###");
		Case("drop down a hole", true,
			"..........",
			"..........",
			".S........",
			"####..####",
			"....G.....",
			"##########");
		Case("a hole as wide as the body is walked over", true,
			"..........",
			"..........",
			".S......G.",
			"####.#####",
			"####.#####");
		Case("one too deep to climb out of is jumped", true,
			"..........",
			"..........",
			"..........",
			"..........",
			".S......G.",
			"####.#####",
			"####.#####",
			"####.#####",
			"####.#####",
			"####.#####",
			"####.#####",
			"####.#####");
		Case("and is no way down", false,
			"..........",
			"..........",
			".S........",
			"####.#####",
			"####.#####",
			"####.#####",
			"....G.....",
			"##########");
		Case("a fall a player would not survive", false,
			new[] { "......", "......", ".S....", "###...", }.Concat(Enumerable.Repeat("###...", 26)).Concat(new[] { "###.G.", "######" }).ToArray());
		Case("a fall within bounds", true,
			new[] { "......", "......", ".S....", "###...", }.Concat(Enumerable.Repeat("###...", 20)).Concat(new[] { "###.G.", "######" }).ToArray());
		Case("no jump over a narrow lava pool", false,
			"..........",
			"..........",
			"..........",
			"..........",
			".S......G.",
			"####LL####",
			"##########");
		Case("no jump that lands right beside lava", false,
			"...........",
			"...........",
			"...........",
			"...........",
			".S....G....",
			"###..##LL##",
			"###..######",
			"###..######");
		Case("lava one tile past the goal does not stop a walk to it", true,
			"..........",
			"..........",
			".S....G...",
			"#######LL#",
			"##########");
		Case("platform: up through it and stand on it", true,
			"..........",
			"..........",
			"....G.....",
			"..=====...",
			"..........",
			".S........",
			"##########");
		Case("drop through a platform", true,
			"..........",
			"..........",
			"..S.......",
			"..=====...",
			"..........",
			"....G.....",
			"##########");
		Case("closed door is passable", true,
			"....#.....",
			"....D.....",
			"....D.....",
			".S..D...G.",
			"##########");
		Case("lava is never crossed", false,
			"..........",
			"..........",
			".S..LLLL..",
			"####LLLL.G",
			"##########");
		Case("tunnel two tall is too low", false,
			"..........",
			"..........",
			"..........",
			".S.#######",
			"..........",
			"........G.",
			"##########");
		Case("tunnel three tall", true,
			"##########",
			"..........",
			"..........",
			".S......G.",
			"##########");
		Backs(true, "......", "......", "..S...", "######");
		Backs(true, "......", "......", "......", "..S#..", "######");
		Backs(false, "...#..", "...#..", "..S#..", "######");
		Backs(false, "......", "......", "..S...", "###...", "###...", "###...", "###...", "###...", "###...", "###...", "######");
		Backs(false, "......", "......", "..S...", "####LL", "######");
		Says("lava", "......", "......", ".S....", "###LL#", "######");
		Says("a wall", "...#", "...#", "...#", "...#", "...#", "...#", "...#", ".S.#", "####");
		Says("a drop of more than 25 tiles", new[] { ".....", ".....", "S....", "#....", }.Concat(Enumerable.Repeat("#....", 40)).ToArray());
		Says(null, "...........", "...........", ".S.........", "###########");
		Console.WriteLine(_failed == 0 ? "all passed" : $"{_failed} failed");
		return _failed == 0 ? 0 : 1;
	}
}
