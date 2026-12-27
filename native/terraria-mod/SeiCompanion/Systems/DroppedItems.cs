// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// Whose is an item on the ground? Tile drops and enemy loot belong to nobody.
// What a player threw down (or left behind on dying) is theirs, and so is what
// lies right by a chest: the companion leaves those until told it may have them.

using System;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;
using Terraria.ModLoader;

namespace SeiCompanion.Systems
{
	public class DroppedItems : GlobalItem
	{
		/// <summary>An item this close to a chest was put down there on purpose.</summary>
		public const int ChestReach = 3;

		// By slot, not on the item: the game replaces the item in the slot after
		// OnSpawn for a drop in single player, and resets it for one a client sent.
		private static readonly int[] _playerDrop = new int[Main.maxItems + 1];

		public override void OnSpawn(Item item, IEntitySource source)
		{
			int i = Array.IndexOf(Main.item, item);
			if (i >= 0 && i < _playerDrop.Length) _playerDrop[i] = ByPlayer(source) ? item.type : 0;
		}

		// A server hears of a client's drops as synced items; its own drops (tiles, enemies) never are.
		private static bool ByPlayer(IEntitySource s) =>
			s is EntitySource_Sync || s is EntitySource_Death d && d.Entity is Player || s.Context == "ThrowItem";

		/// <summary>Two stacks lying together become one: it stays the player's if either was.</summary>
		public override void OnStack(Item destination, Item source, int numToTransfer)
		{
			int from = Array.IndexOf(Main.item, source);
			if (from < 0 || !PlayerDropped(from)) return;
			int to = Array.IndexOf(Main.item, destination);
			if (to >= 0) _playerDrop[to] = destination.type;
		}

		/// <summary>Mark what she handed over: it is theirs from now on.</summary>
		public static void MarkTheirs(int i)
		{
			if (i >= 0 && i < Main.maxItems) _playerDrop[i] = Main.item[i].type;
		}

		public static bool PlayerDropped(int i) => _playerDrop[i] > 0 && Main.item[i].active && Main.item[i].type == _playerDrop[i];

		public static bool ByChest(int i)
		{
			int cx = (int)(Main.item[i].Center.X / 16), cy = (int)(Main.item[i].Center.Y / 16);
			for (int x = cx - ChestReach; x <= cx + ChestReach; x++)
				for (int y = cy - ChestReach; y <= cy + ChestReach; y++)
				{
					if (!WorldGen.InWorld(x, y, 5) || !Main.tile[x, y].HasTile) continue;
					ushort t = Main.tile[x, y].TileType;
					if (Main.tileContainer[t] || t == TileID.PiggyBank || t == TileID.Safes || t == TileID.DefendersForge || t == TileID.VoidVault) return true;
				}
			return false;
		}

		/// <summary>Why this item is not hers to take ("the player dropped it"), or null when it is nobody's.</summary>
		public static string Theirs(int i) =>
			PlayerDropped(i) ? "the player dropped it" : ByChest(i) ? "it lies by a chest" : null;
	}
}
