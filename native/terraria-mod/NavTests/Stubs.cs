// Just enough of the game for Body/Walker.cs and Body/Motor.cs to walk a body
// over an ASCII map: names and types as in Terraria, and the way it moves an
// NPC (gravity, then tile collision; half speed in water). No slopes, no
// doors. It is a stand-in: what passes here still has to pass on a real server
// (scripts/terraria-nav-bench.mjs).

using System;
using System.Collections.Generic;

namespace Microsoft.Xna.Framework
{
	public struct Vector2 { public float X, Y; public Vector2(float x, float y) { X = x; Y = y; } }
	public struct Point { public int X, Y; public Point(int x, int y) { X = x; Y = y; } }
}

namespace Terraria.ID
{
	public static class TileID { public const ushort ClosedDoor = 10; }
	public static class NetmodeID { public const int Server = 2; }
	public static class MessageID { public const int ToggleDoorState = 19; }
}

namespace Terraria
{
	using Microsoft.Xna.Framework;

	public struct Tile { public ushort TileType; }
	public static class Main { public static int netMode; public static Tile[,] tile = new Tile[1, 1]; }
	public static class NetMessage { public static void SendData(int a, int b, int c, object d, int e, int f, int g, int h) { } }
	public static class WorldGen
	{
		public static bool OpenDoor(int x, int y, int dir) => false;
		public static bool CloseDoor(int x, int y, bool forced) => false;
	}

	public class NPC
	{
		public Vector2 position, velocity, oldVelocity;
		public int width = 16, height = 40, direction, spriteDirection;
		public bool wet, honeyWet, collideX;
		public float gravity = 0.3f, waterMovementSpeed = 0.5f, honeyMovementSpeed = 0.25f;
		public Vector2 Center => new(position.X + width / 2f, position.Y + height / 2f);

		/// <summary>Before AI: the pull where the body is.</summary>
		public void Sense(Grid g)
		{
			wet = g.Water((int)(Center.X / 16), (int)(Center.Y / 16)) || g.Water((int)(Center.X / 16), (int)((position.Y + height - 1) / 16));
			gravity = wet ? 0.2f : 0.3f;
		}

		/// <summary>After AI: fall, collide, move.</summary>
		public void Move(Grid g, bool through)
		{
			velocity.Y = Math.Min(velocity.Y + gravity, wet ? 7f : 10f);
			oldVelocity = velocity;
			var v = Collide(g, velocity, through, out bool head);
			collideX = v.X != velocity.X;
			bool hitY = v.Y != velocity.Y;
			velocity = v;
			if (head) velocity.Y = 0.01f;
			float slow = wet ? waterMovementSpeed : 1f;
			position.X += collideX ? velocity.X : velocity.X * slow;
			position.Y += hitY ? velocity.Y : velocity.Y * slow;
		}

		private Vector2 Collide(Grid g, Vector2 v, bool through, out bool head)
		{
			head = false;
			var r = v;
			float nx = position.X + v.X, ny = position.Y + v.Y;
			for (int x = (int)Math.Floor(Math.Min(nx, position.X) / 16) - 1; x <= (int)((Math.Max(nx, position.X) + width) / 16) + 1; x++)
				for (int y = (int)Math.Floor(Math.Min(ny, position.Y) / 16) - 1; y <= (int)((Math.Max(ny, position.Y) + height) / 16) + 1; y++)
				{
					if (!g.Floor(x, y) && !g.Solid(x, y)) continue;
					float l = x * 16, t = y * 16;
					if (nx + width <= l || nx >= l + 16 || ny + height <= t || ny >= t + 16) continue;
					if (position.Y + height <= t) { if (!(g.Platform(x, y) && through)) r.Y = Math.Min(r.Y, t - (position.Y + height)); }
					else if (g.Platform(x, y)) continue;
					else if (position.X + width <= l) r.X = Math.Min(r.X, l - (position.X + width));
					else if (position.X >= l + 16) r.X = Math.Max(r.X, l + 16 - position.X);
					else if (position.Y >= t + 16) { head = true; r.Y = Math.Max(r.Y, t + 16 - position.Y); }
				}
			return r;
		}
	}
}

namespace SeiCompanion.Body
{
	public sealed class WorldTiles : ITileQuery
	{
		public static readonly WorldTiles Instance = new();
		public Grid Map;
		public bool InWorld(int x, int y) => Map.InWorld(x, y);
		public bool Solid(int x, int y) => Map.Solid(x, y);
		public bool Door(int x, int y) => Map.Door(x, y);
		public bool Floor(int x, int y) => Map.Floor(x, y);
		public bool Platform(int x, int y) => Map.Platform(x, y);
		public bool Hazard(int x, int y) => Map.Hazard(x, y);
		public bool Sunken(int x, int y) => Solid(x, y);
	}

	public sealed class Companion
	{
		public Terraria.NPC Npc = new();
		public readonly Motor Motor = new();
		public readonly Walker Walker = new();
		public List<string> Trace;
		public void Note(string line) => Trace?.Add(line);
	}
}
