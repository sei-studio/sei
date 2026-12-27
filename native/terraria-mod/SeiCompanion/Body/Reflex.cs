// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// The rules behind her reflexes that need no game: whom she fights by herself
// and where "the player" is while they are off the ground. Game-free, so
// NavTests can run them (Companion.cs and Companion.Combat.cs feed them).

namespace SeiCompanion.Body
{
	public static class Reflex
	{
		/// <summary>Whether an enemy is one she takes on by herself. Distances in tiles; toOwner null = no player here.</summary>
		public static bool Engages(bool aggressive, float d, float? toOwner, bool trailing)
		{
			if (d > (aggressive ? 22 : 9) && !(toOwner <= (aggressive ? 14 : 9))) return false;
			// Not off after something far from the player. What is on her she fights wherever they are.
			return !(toOwner > 35 && d > (trailing ? 4 : 9));
		}

		/// <summary>
		/// Whether she goes after an enemy she cannot hit from where she is. Not out of
		/// the house for one behind the wall, and not for ever after one there is no way
		/// to (over her head, across a gap): 4 s, then back to what she was doing for 5 s.
		/// </summary>
		public static bool GoesAfter(bool aggressive, bool sees, int ticksOutOfReach) =>
			(sees || aggressive) && ticksOutOfReach % (9 * 60) < 4 * 60;
	}

	/// <summary>
	/// Where to walk to be with the player: the ground they stand on, or the ground
	/// under them in a jump (six tiles high), on a rope or in flight. Over a pit or
	/// lava it is where they last stood.
	/// </summary>
	public sealed class PlayerGround
	{
		private bool _seen;
		private int _x, _y;

		/// <summary>From the tile the player's feet are in. False: no ground there, and none seen before.</summary>
		public bool Find(ITileQuery q, int x, int y, out int gx, out int gy)
		{
			if (Under(q, x, y, out gx, out gy))
			{
				_seen = true;
				_x = gx;
				_y = gy;
				return true;
			}
			gx = _x;
			gy = _y;
			return _seen;
		}

		private static bool Under(ITileQuery q, int x, int y, out int gx, out int gy)
		{
			// A player is wider than a tile (an edge holds them up with their middle over
			// air), and on a slope or a half block the feet are in the tile that carries them.
			foreach (int dx in new[] { 0, -1, 1 })
				for (int dy = 0; dy <= 1; dy++)
					if (Nav.Standable(q, x + dx, y - dy)) { gx = x + dx; gy = y - dy; return true; }
			gx = x;
			gy = Nav.Land(q, x, y);
			return gy != int.MinValue;
		}
	}
}
