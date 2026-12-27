// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// Which blocks a player put down. Dirt a player stacked into a hut is the same
// tile as the dirt of a hill, so the mod remembers what it sees being placed
// and saves it with the world. What stood there before the mod was added is
// not known here; Built looks at the walls and the rooms for that.

using System.Collections.Generic;
using System.IO;
using System.Linq;
using SeiCompanion.Body;
using Terraria;
using Terraria.ID;
using Terraria.ModLoader;
using Terraria.ModLoader.IO;

namespace SeiCompanion.Systems
{
	public class PlacedTiles : ModSystem
	{
		private const int Modded = -1; // mod tile ids change between loads
		private static readonly Dictionary<int, int> _placed = new();
		/// <summary>What the companion placed since the world was opened (she may take her own mistakes down again).</summary>
		private static readonly Dictionary<int, int> _hers = new();

		private static int Key(int x, int y) => x | y << 16; // the largest world is 8400 by 2400
		private static int Kind(int type) => type < TileID.Count ? type : Modded;

		public static void Note(int x, int y, int type) { lock (Bag.Gate) _placed[Key(x, y)] = Kind(type); }
		public static void NoteHers(int x, int y, int type) => _hers[Key(x, y)] = Kind(type);

		/// <summary>Broken: what grows or is put there next is something else.</summary>
		public static void Forget(int x, int y) { lock (Bag.Gate) if (ByPlayer(x, y)) _placed.Remove(Key(x, y)); }

		public static bool ByPlayer(int x, int y) => Still(_placed, Key(x, y));
		public static bool ByHer(int x, int y) => Still(_hers, Key(x, y));

		public static bool Sapling(int type) => type == TileID.Saplings || type == TileID.GemSaplings || type == TileID.VanityTreeSakuraSaplings || type == TileID.VanityTreeWillowSaplings;

		/// <summary>The noted block is still there: grass may have grown on it, and a sapling may be a tree by now.</summary>
		private static bool Still(Dictionary<int, int> of, int key)
		{
			if (!of.TryGetValue(key, out int was)) return false;
			var t = Main.tile[key & 0xffff, key >> 16];
			if (!t.HasTile) return false;
			int now = t.TileType;
			if (Kind(now) == was) return true;
			if (was == TileID.Dirt) return TileID.Sets.Conversion.Grass[now];
			if (was == TileID.Mud) return now is TileID.JungleGrass or TileID.MushroomGrass or TileID.CorruptJungleGrass or TileID.CrimsonJungleGrass;
			if (Sapling(was))
				return Actions.ChopJob.IsTreeTile(key & 0xffff, key >> 16);
			return false;
		}

		public override void Load() => On_WorldGen.ReplaceTile += Replaced;
		public override void Unload() => On_WorldGen.ReplaceTile -= Replaced;

		// Swapping one block for another: only players do that, here or over the network.
		private static bool Replaced(On_WorldGen.orig_ReplaceTile orig, int x, int y, ushort targetType, int targetStyle)
		{
			bool ok = orig(x, y, targetType, targetStyle);
			if (ok) Note(x, y, targetType);
			return ok;
		}

		/// <summary>A server hears of a client's block in message 17 (action 1 = place), or 79 for a sapling or furniture, and places it itself.</summary>
		public override bool HijackGetData(ref byte messageType, ref BinaryReader reader, int playerNumber)
		{
			if (messageType != MessageID.TileManipulation && messageType != MessageID.PlaceObject || Main.netMode != NetmodeID.Server) return false;
			long at = reader.BaseStream.Position;
			try
			{
				int action = messageType == MessageID.PlaceObject ? 1 : reader.ReadByte();
				int x = reader.ReadInt16(), y = reader.ReadInt16(), type = reader.ReadInt16();
				if (action == 1 && WorldGen.InWorld(x, y, 3) && type >= 0 && (!Main.tile[x, y].HasTile || Main.tileCut[Main.tile[x, y].TileType])) Note(x, y, type);
			}
			finally { reader.BaseStream.Position = at; }
			return false;
		}

		public override void ClearWorld() { lock (Bag.Gate) { _placed.Clear(); _hers.Clear(); } }

		public override void SaveWorldData(TagCompound tag)
		{
			List<KeyValuePair<int, int>> now;
			lock (Bag.Gate) now = _placed.Where(kv => Still(_placed, kv.Key)).ToList();
			if (now.Count == 0) return;
			tag["placedAt"] = now.Select(kv => kv.Key).ToArray();
			tag["placedType"] = now.Select(kv => kv.Value).ToArray();
		}

		public override void LoadWorldData(TagCompound tag)
		{
			int[] at = tag.GetIntArray("placedAt"), type = tag.GetIntArray("placedType");
			lock (Bag.Gate)
				for (int i = 0; i < at.Length && i < type.Length; i++)
					if (WorldGen.InWorld(at[i] & 0xffff, at[i] >> 16, 3)) _placed[at[i]] = type[i];
		}
	}

	public class PlacedByHand : GlobalTile
	{
		public override void KillTile(int i, int j, int type, ref bool fail, ref bool effectOnly, ref bool noItem)
		{
			// Growing can clear the sapling away, and the tree is still the one the player planted.
			if (!fail && !effectOnly && !PlacedTiles.Sapling(type)) PlacedTiles.Forget(i, j);
		}

		/// <summary>Single player: the game tells mods about each block the player places.</summary>
		public override void PlaceInWorld(int i, int j, int type, Item item)
		{
			if (Main.netMode == NetmodeID.SinglePlayer) PlacedTiles.Note(i, j, type);
		}
	}
}
