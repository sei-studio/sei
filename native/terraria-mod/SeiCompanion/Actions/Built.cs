// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// Is this block part of something a player built? The jobs that break or place
// blocks ask here, and leave it alone until the player says otherwise (`theirs`).
// Yes when: a player was seen placing it; it is a crafted block or a door; a
// house wall is behind it or next to it; furniture or a torch rests on it; or
// it closes in a room with furniture or a door. A world the player built in
// before the mod was added has only the last four to go by.

using System;
using System.Collections.Generic;
using System.Linq;
using SeiCompanion.Body;
using SeiCompanion.Systems;
using Terraria;
using Terraria.ID;

namespace SeiCompanion.Actions
{
	/// <summary>One look around: rooms are worked out once and kept, so make a new one when the tiles changed.</summary>
	public sealed class Built
	{
		private const int WallReach = 2, RoomReach = 2, RoomMax = 750; // the game's own limit for a house
		private static bool[] _crafted, _furniture;
		private readonly Dictionary<long, Room> _rooms = new();
		private sealed class Room { public bool Open, Lived; }

		private static long Key(int x, int y) => ((long)x << 32) | (uint)y;

		/// <summary>Why it is not hers to break, or null for natural ground.</summary>
		public string Why(int x, int y)
		{
			var t = Main.tile[x, y];
			if (!t.HasTile) return null;
			int type = t.TileType;
			if (PlacedTiles.ByPlayer(x, y)) return "a player put it there";
			if (IsDoor(type)) return "it is a door";
			if (Crafted(type)) return "it is a crafted block";
			if (Carries(x, y)) return "something rests on it";
			for (int dx = -WallReach; dx <= WallReach; dx++)
				for (int dy = -WallReach; dy <= WallReach; dy++)
					if (HouseWall(Main.tile[x + dx, y + dy].WallType)) return "it is part of a building";
			for (int dx = -RoomReach; dx <= RoomReach; dx++)
				for (int dy = -RoomReach; dy <= RoomReach; dy++)
					if (InRoom(x + dx, y + dy)) return "it is part of a building";
			return null;
		}

		/// <summary>A wall the ground does not come with. The clouds of a sky island do.</summary>
		public static bool HouseWall(int wall) => Main.wallHouse[wall] && wall != WallID.Cloud;

		public static bool IsDoor(int type) => type is TileID.ClosedDoor or TileID.OpenDoor or TileID.TallGateClosed or TileID.TallGateOpen or TileID.TrapdoorClosed or TileID.TrapdoorOpen;

		/// <summary>Furniture stands on it or against it, or a torch hangs on it.</summary>
		private static bool Carries(int x, int y)
		{
			if (Torch(x, y - 1, true) || Torch(x - 1, y, false) || Torch(x + 1, y, false)) return true;
			for (int dx = -1; dx <= 1; dx++)
				for (int dy = -1; dy <= 1; dy++)
					if (Furniture(x + dx, y + dy)) return true;
			return false;
		}

		private static bool Torch(int x, int y, bool standing)
		{
			var t = Main.tile[x, y];
			return t.HasTile && TileID.Sets.Torch[t.TileType] && t.TileFrameX % 66 == 0 == standing;
		}

		private static bool Furniture(int x, int y)
		{
			var t = Main.tile[x, y];
			if (!t.HasTile) return false;
			if (_furniture == null) Learn();
			return _furniture[t.TileType];
		}

		/// <summary>Made by a recipe and no kind of ground: planks, bricks, glass, furniture.</summary>
		public static bool Crafted(int type)
		{
			if (_crafted == null) Learn();
			return _crafted[type];
		}

		private bool InRoom(int x, int y)
		{
			if (!Air(x, y)) return false;
			if (_rooms.TryGetValue(Key(x, y), out var known)) return known.Lived && !known.Open;
			var room = new Room();
			var todo = new Queue<(int x, int y)>();
			todo.Enqueue((x, y));
			_rooms[Key(x, y)] = room;
			for (int n = 0; todo.Count > 0 && !room.Open; n++)
			{
				if (n > RoomMax) { room.Open = true; break; }
				var (cx, cy) = todo.Dequeue();
				if (Furniture(cx, cy) && !Main.tileContainer[Main.tile[cx, cy].TileType]) room.Lived = true; // many a cave has a chest
				foreach (var (nx, ny) in new[] { (cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1) })
				{
					if (!WorldGen.InWorld(nx, ny, 10)) { room.Open = true; break; }
					if (_rooms.TryGetValue(Key(nx, ny), out var other))
					{
						if (other != room && other.Open) { room.Open = true; break; }
						continue;
					}
					if (!Air(nx, ny))
					{
						if (Main.tile[nx, ny].HasTile && IsDoor(Main.tile[nx, ny].TileType)) room.Lived = true;
						continue;
					}
					_rooms[Key(nx, ny)] = room;
					todo.Enqueue((nx, ny));
				}
			}
			return room.Lived && !room.Open;
		}

		/// <summary>Room to move in: doors and platforms close a room as they do for the game's own house check.</summary>
		private static bool Air(int x, int y)
		{
			var t = Main.tile[x, y];
			return !t.HasTile || !IsDoor(t.TileType) && !TileID.Sets.Platforms[t.TileType] && !WorldTiles.Instance.Solid(x, y);
		}

		private static void Learn()
		{
			int n = Terraria.ModLoader.TileLoader.TileCount;
			_crafted = new bool[n];
			_furniture = new bool[n];
			foreach (var set in new[] { TileID.Sets.RoomNeeds.CountsAsChair, TileID.Sets.RoomNeeds.CountsAsTable, TileID.Sets.RoomNeeds.CountsAsDoor })
				foreach (int t in set) if (!TileID.Sets.Platforms[t]) _furniture[t] = true;
			for (int t = 0; t < n; t++)
				if (Main.tileContainer[t] || Main.tileTable[t] && Main.tileFrameImportant[t] && !TileID.Sets.Platforms[t]) _furniture[t] = true;
			foreach (int t in new[] { TileID.Beds, TileID.PiggyBank, TileID.Safes, TileID.DefendersForge, TileID.VoidVault, TileID.Campfire, TileID.Signs, TileID.Bathtubs, TileID.Bookcases, TileID.GrandfatherClocks, TileID.Lamps, TileID.Lampposts, TileID.Sinks, TileID.Toilets, TileID.PlanterBox, TileID.ClayPot, TileID.Mannequin, TileID.Womannequin, TileID.DisplayDoll, TileID.HatRack, TileID.TargetDummy })
				_furniture[t] = true;
			for (int i = 0; i < Recipe.numRecipes; i++)
			{
				var r = Main.recipe[i];
				if (r == null || r.createItem.IsAir) continue;
				if (r.createItem.createTile >= 0) _crafted[r.createItem.createTile] = true;
				foreach (int t in r.requiredTile) if (t >= 0) _furniture[t] = true; // stations
			}
			foreach (int t in Ground) _crafted[t] = _furniture[t] = false;
			for (int t = 0; t < n; t++)
				if (TileID.Sets.Ore[t] || TileID.Sets.Stone[t] || TileID.Sets.Conversion.Grass[t] || TileID.Sets.Conversion.Sand[t] || TileID.Sets.Conversion.Sandstone[t] || TileID.Sets.Conversion.HardenedSand[t] || TileID.Sets.Conversion.Ice[t])
					_crafted[t] = false;
			// Bought or found, never crafted, and still nothing the ground is made of.
			foreach (int t in new[]
			{
				TileID.WoodBlock, TileID.GrayBrick, TileID.RedBrick, TileID.Glass, TileID.Asphalt, TileID.BoneBlock, TileID.WoodenSpikes, TileID.Teleporter, TileID.PineTree, TileID.Bubble,
				TileID.AmethystGemsparkOff, TileID.TopazGemsparkOff, TileID.SapphireGemsparkOff, TileID.EmeraldGemsparkOff, TileID.RubyGemsparkOff, TileID.DiamondGemsparkOff, TileID.AmberGemsparkOff,
				TileID.RedDynastyShingles, TileID.BlueDynastyShingles, TileID.ConveyorBeltLeft, TileID.ConveyorBeltRight, TileID.TeamBlockRed, TileID.TeamBlockGreen, TileID.TeamBlockBlue,
				TileID.TeamBlockYellow, TileID.TeamBlockPink, TileID.TeamBlockWhite, TileID.GolfHole, TileID.AntiPortalBlock, TileID.GrateClosed, TileID.GreenMossBrick, TileID.BrownMossBrick, TileID.RedMossBrick,
				TileID.BlueMossBrick, TileID.PurpleMossBrick, TileID.LavaMossBrick, TileID.KryptonMossBrick, TileID.XenonMossBrick, TileID.ArgonMossBrick, TileID.VioletMossBrick, TileID.RainbowMossBrick,
			}) _crafted[t] = true;
		}

		/// <summary>What the world itself is made of, although a recipe can make some of it too.</summary>
		private static readonly int[] Ground =
		{
			TileID.Dirt, TileID.Stone, TileID.Mud, TileID.ClayBlock, TileID.Sand, TileID.Silt, TileID.Slush, TileID.Ash, TileID.SnowBlock, TileID.IceBlock,
			TileID.Marble, TileID.Granite, TileID.Hive, TileID.Obsidian, TileID.Cloud, TileID.RainCloud, TileID.SnowCloud, TileID.LivingWood, TileID.LeafBlock,
			TileID.LivingMahogany, TileID.LivingMahoganyLeaves, TileID.Cactus, TileID.DesertFossil, TileID.FossilOre, TileID.Coralstone, TileID.CrispyHoneyBlock,
			TileID.Sapphire, TileID.Ruby, TileID.Emerald, TileID.Topaz, TileID.Amethyst, TileID.Diamond, TileID.Pots, TileID.ShadowOrbs, TileID.DemonAltar,
			TileID.Cobweb, TileID.Spikes, TileID.BreakableIce, TileID.AmberStoneBlock, TileID.GreenMoss, TileID.BrownMoss, TileID.RedMoss, TileID.BlueMoss, TileID.PurpleMoss,
			 TileID.Crystals, TileID.CrystalBlock, TileID.MushroomGrass, TileID.JungleGrass, TileID.AshGrass, TileID.ShellPile,
		};

		// ── Placing ──────────────────────────────────────────────────────
		/// <summary>Why a block of this type should not go here: it would shut a door or crush a plant somebody grows.</summary>
		public static string PlaceProblem(int x, int y, int tileType)
		{
			var t = Main.tile[x, y];
			if (t.HasTile && Main.tileCut[t.TileType])
			{
				var below = Main.tile[x, y + 1];
				if (below.HasTile && below.TileType is TileID.PlanterBox or TileID.ClayPot) return "a plant grows there in a pot";
			}
			if (TileID.Sets.Platforms[tileType] || TileID.Sets.Torch[tileType] || IsDoor(tileType)) return null;
			// A door needs a tile to swing into, and whoever comes through needs a place to stand.
			int reach = Main.tileSolid[tileType] && !Main.tileSolidTop[tileType] ? 2 : 1;
			for (int dx = -reach; dx <= reach; dx++)
			{
				var d = Main.tile[x + dx, y];
				if (dx != 0 && d.HasTile && d.TileType is TileID.ClosedDoor or TileID.OpenDoor or TileID.TallGateClosed or TileID.TallGateOpen) return $"it would block the door at ({x + dx},{y})";
			}
			return null;
		}

		/// <summary>The blocks she passed over, in one line with the way to be allowed.</summary>
		public sealed class Left
		{
			private readonly HashSet<long> _at = new();
			private string _first;
			public int Count => _at.Count;
			public void Add(int x, int y, string why)
			{
				if (!_at.Add(Key(x, y))) return;
				_first ??= $"({x},{y}): {why}";
			}
			public string Line(string verb) => $"left {_at.Count} alone that look{(_at.Count == 1 ? "s" : "")} built, not natural ({_first}). If the player says that is fine, {verb} with theirs true";
		}
	}
}
