// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
// Test harness only: play another mod that refuses to let a tile be broken.

using Terraria.ModLoader;

namespace SeiCompanion.Dev
{
	public class DevTile : GlobalTile
	{
		public static bool Refuse;
		public override bool CanKillTile(int i, int j, int type, ref bool blockDamaged) => !Refuse;
	}
}
