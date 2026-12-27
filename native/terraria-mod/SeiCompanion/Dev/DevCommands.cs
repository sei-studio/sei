// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// Developer frames for the headless test harness (scripts/fake + eval). Only
// answered when link.json sets devCommands; the app never does.
//   devState                     server tick counters, clients, headless flag
//   devAnchor {x?, y?}           a point that stands in for the player (none = world spawn surface)
//   devGive {item, count}        put items in her bag
//   devSpawn {npc, dx?, dy?}     spawn an NPC near her (name or id)
//   devDrop {item, count, dx}    drop an item on the ground near her
//   devHp {hp}                   set her health
//   devTake {item}               remove every stack of an item from her bag
//   devTime {day, time}          set the clock (time in ticks)
//   devTeleport {x, y}           move her
//   devTiles {r?}                ASCII map around her (# solid, = platform, D door, ~ water, L lava, T tree, o ore)
//   devFakePlayer / devFakePlayerCheck   fake-player-slot experiment (does a Player in an empty slot survive?)
//   devChat {from, text, dist?}  a chat line from a pretend player, sent to every session
//   devFill {x0, x1, y0, y1}     put dirt in every empty tile of the box (undo a test's digging)
//   devClear                     remove every hostile NPC (between test runs)
//   devStrip                     take off her armor and weapon (they are not put in the bag)
//   devKillTile {x, y, x1?, y1?, keep?}  remove a tile or a box, no drop (undo a test's placing)
//   devTree {x}                  grow a tree on the surface at x (replace what tests chopped)
//   devReflex {retreatAt?, retreatEvery?, retreatTicks?}   retreat-reflex tuning for A/B runs
//   devSpeed {n}                 world ticks per server tick on a headless server
//   devTrace {on, every?}              start or stop recording walks; answers with what was recorded so far
//   devDropAt {item, count, x, y, by?}   drop an item at a tile (by: "player" = as a client's throw arrives, "playerSp" = a throw in single player)
//   devItems / devClearItems     the items on the ground; remove them all
//   devSet {x0, y0, x1, y1, item?, liquid?}  fill a box with the tile an item places ("none" = air), or a liquid
//   devSum {x0, y0, x1, y1}      a checksum of the tiles in a box (did anything get dug or placed?)
//   devNav {x0, y0, x, y, tx?, ty?, nodes?}  can the path finder get from one tile to another
//   devTile {x, y}               what one tile is
//   devSurface {x}               feet row of the surface at x
// Any frame may carry {companion: name} to act on another session's companion,
// so a driver connection can steer the body a real bot session spawned.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Xna.Framework;
using SeiCompanion.Actions;
using SeiCompanion.Body;
using SeiCompanion.Link;
using SeiCompanion.Systems;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;

namespace SeiCompanion.Dev
{
	public static class DevCommands
	{
		private static int _fakeSlot = -1;
		private static ulong _fakeAt;

		public static void Handle(Session s, Companion c, string id, string type, JsonObject a)
		{
			string target = Json.Str(a, "companion");
			if (!string.IsNullOrEmpty(target))
				c = SeiSystem.All.FirstOrDefault(x => string.Equals(x.Name, target, StringComparison.OrdinalIgnoreCase));
			switch (type)
			{
				case "devFill":
				{
					int x0 = Math.Clamp(Json.Int(a, "x0"), 1, Main.maxTilesX - 2), x1 = Math.Clamp(Json.Int(a, "x1"), x0, Math.Min(x0 + 80, Main.maxTilesX - 2));
					int y0 = Math.Clamp(Json.Int(a, "y0"), 1, Main.maxTilesY - 2), y1 = Math.Clamp(Json.Int(a, "y1"), y0, Math.Min(y0 + 40, Main.maxTilesY - 2));
					int n = 0;
					for (int x = x0; x <= x1; x++)
						for (int y = y0; y <= y1; y++)
							if (!Main.tile[x, y].HasTile && WorldGen.PlaceTile(x, y, TileID.Dirt, mute: true, forced: true)) n++;
					if (n > 0 && Main.netMode == NetmodeID.Server) NetMessage.SendTileSquare(-1, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
					s.SendResult(id, true, $"filled {n}");
					return;
				}
				case "devClear":
				{
					int n = 0;
					for (int i = 0; i < Main.maxNPCs; i++)
					{
						var npc = Main.npc[i];
						if (!npc.active || npc.friendly || npc.townNPC || SeiSystem.ForNpc(i) != null) continue;
						npc.active = false;
						if (Main.netMode == NetmodeID.Server) NetMessage.SendData(MessageID.SyncNPC, -1, -1, null, i);
						n++;
					}
					s.SendResult(id, true, $"cleared {n}");
					return;
				}
				case "devKillTile":
				{
					// One tile, or a box up to (x1, y1); keep:"trees" leaves tree tiles alone.
					int x0 = Json.Int(a, "x"), y0 = Json.Int(a, "y");
					int x1 = Math.Min(Json.Int(a, "x1", x0), x0 + 60), y1 = Math.Min(Json.Int(a, "y1", y0), y0 + 30);
					bool keepTrees = Json.Str(a, "keep") == "trees";
					if (x0 < 1 || y0 < 1 || x1 >= Main.maxTilesX - 1 || y1 >= Main.maxTilesY - 1) { s.SendResult(id, false, "out of the world"); return; }
					int n = 0;
					for (int x = x0; x <= x1; x++)
						for (int y = y0; y <= y1; y++)
						{
							var t = Main.tile[x, y];
							if (!t.HasTile || keepTrees && (t.TileType == TileID.Trees || t.TileType == TileID.Saplings)) continue;
							WorldGen.KillTile(x, y, noItem: true);
							n++;
						}
					if (n > 0 && Main.netMode == NetmodeID.Server) NetMessage.SendTileSquare(-1, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
					s.SendResult(id, true, $"removed {n}");
					return;
				}
				case "devTree":
				{
					int x = Math.Clamp(Json.Int(a, "x", Main.spawnTileX), 10, Main.maxTilesX - 10);
					int y = Surface(x);
					if (Main.tile[x, y].HasTile && TileID.Sets.IsATreeTrunk[Main.tile[x, y].TileType]) { s.SendResult(id, true, "a tree is already there"); return; }
					var below = Main.tile[x, y + 1];
					if (!below.HasTile) { s.SendResult(id, false, "no ground"); return; }
					// Grass and flowers in the spot keep a sapling out, and a tree wants fit ground beside it too.
					if (Main.tile[x, y].HasTile && Main.tileCut[Main.tile[x, y].TileType]) WorldGen.KillTile(x, y, noItem: true);
					foreach (int gx in new[] { x - 1, x + 1 }) if (Main.tile[gx, y + 1].HasTile && Main.tile[gx, y + 1].TileType == TileID.Dirt) { var g = Main.tile[gx, y + 1]; g.TileType = TileID.Grass; }
					below.TileType = TileID.Grass;
					bool ok = false;
					for (int i = 0; i < 20 && !ok; i++)
					{
						if (!Main.tile[x, y].HasTile) WorldGen.PlaceTile(x, y, TileID.Saplings, mute: true, forced: true);
						ok = WorldGen.GrowTree(x, y);
					}
					if (!ok)
					{
						// GrowTree refused (it is picky about space and walls): stand up a plain trunk.
						if (Main.tile[x, y].HasTile && Main.tile[x, y].TileType == TileID.Saplings) WorldGen.KillTile(x, y, noItem: true);
						for (int k = 0; k < 8; k++)
						{
							var t = Main.tile[x, y - k];
							if (t.HasTile) break;
							t.HasTile = true;
							t.TileType = TileID.Trees;
							t.TileFrameX = 0;
							t.TileFrameY = (short)(22 * (k % 3));
							ok = true;
						}
					}
					if (Main.netMode == NetmodeID.Server) NetMessage.SendTileSquare(-1, x - 2, y - 30, 5, 32);
					s.SendResult(id, ok, ok ? $"tree at ({x},{y})" : $"the tree did not grow (ground {Main.tile[x, y + 1].TileType}, here {(Main.tile[x, y].HasTile ? Main.tile[x, y].TileType : -1)})");
					return;
				}
				case "devTrees":
				{
					// Every tree the chop verb would look at from here, and what keeps her from it.
					if (c?.Npc == null) { s.SendResult(id, false, "not spawned"); return; }
					int cx = c.TileX, cy = c.TileY;
					var trees = new List<string>();
					for (int x = cx - 30; x <= cx + 30; x++)
						for (int y = cy - 30; y <= cy + 30; y++)
						{
							if (!Actions.ChopJob.IsTreeBase(x, y)) continue;
							string why = Math.Abs(y - cy) > 12 ? "higher or lower than she looks (12)" : PlacedTiles.ByPlayer(x, y) ? "planted by the player" : null;
							int spots = 0;
							for (int sx = x - 2; sx <= x + 2; sx++) for (int sy = y - 1; sy <= y + 1; sy++) if (Nav.Standable(WorldTiles.Instance, sx, sy)) spots++;
							bool Way(int nodes) { Nav.Find(WorldTiles.Instance, cx, cy, (px, py) => Math.Abs(px - x) <= 2 && Math.Abs(py - y) <= 1, (px, py) => Math.Abs(px - x) + Math.Abs(py - y), out bool ok, nodes); return ok; }
							if (why == null) why = spots == 0 ? "nowhere to stand by it" : Way(5000) ? "reachable" : Way(60000) ? "reachable, but the search stops too early" : "no way to it";
							trees.Add($"({x},{y}) {TileID.Search.GetName(Main.tile[x, y].TileType)} on {TileID.Search.GetName(Main.tile[x, y + 1].TileType)}: {why}");
						}
					s.SendResult(id, true, $"{trees.Count} trees", new Dictionary<string, object> { ["trees"] = trees });
					return;
				}
				case "devStrip":
				{
					if (c == null) { s.SendResult(id, false, "not spawned"); return; }
					for (int i = 0; i < c.Armor.Length; i++) c.Armor[i] = null;
					c.EquippedWeapon = null;
					if (c.Npc != null) c.Npc.netUpdate = true;
					s.SendResult(id, true, "stripped");
					return;
				}
				case "devReflex":
				{
					if (c == null) { s.SendResult(id, false, "not spawned"); return; }
					if (a.ContainsKey("retreatAt")) c.RetreatAt = Math.Clamp(Json.Int(a, "retreatAt", 25), 0, 90) / 100f;
					c.RetreatEvery = Math.Clamp(Json.Int(a, "retreatEvery", c.RetreatEvery), 30, 60 * 60);
					c.RetreatTicks = Math.Clamp(Json.Int(a, "retreatTicks", c.RetreatTicks), 30, 60 * 30);
					c.Caution = Math.Clamp(Json.Int(a, "caution", (int)(c.Caution * 100)), 0, 100) / 100f;
					s.SendResult(id, true, $"retreat below {(int)(c.RetreatAt * 100)}% for {c.RetreatTicks} ticks, every {c.RetreatEvery}, caution {(int)(c.Caution * 100)}%");
					return;
				}
				case "devChat":
				{
					string text = Json.Str(a, "text");
					if (string.IsNullOrWhiteSpace(text)) { s.SendResult(id, false, "missing text"); return; }
					var fields = new Dictionary<string, object> { ["from"] = Json.Str(a, "from") ?? "Ouen", ["text"] = text.Trim(), ["kind"] = "player" };
					int? dist = Json.IntOrNull(a, "dist");
					if (dist.HasValue) fields["dist"] = dist.Value;
					SeiMod.Bridge?.Broadcast("chat", fields);
					s.SendResult(id, true, "sent");
					return;
				}
				case "devSpeed":
					SeiSystem.DevSpeed = Math.Clamp(Json.Int(a, "n", 1), 1, 16);
					s.SendResult(id, true, $"speed {SeiSystem.DevSpeed}");
					return;
				case "devTrace":
				{
					if (c == null) { s.SendResult(id, false, "not spawned"); return; }
					var had = c.Trace ?? new List<string>();
					c.TraceEvery = Math.Clamp(Json.Int(a, "every", 30), 1, 600);
					c.Trace = Json.Bool(a, "on", true) ? new List<string>() : null;
					s.SendResult(id, true, "ok", new Dictionary<string, object> { ["trace"] = had });
					return;
				}
				case "devDropAt":
				{
					int t = ResolveItem(a);
					if (t <= 0) { s.SendResult(id, false, "unknown item"); return; }
					var pos = new Vector2(Json.Int(a, "x") * 16 + 8, Json.Int(a, "y") * 16 + 8);
					string by = Json.Str(a, "by");
					int count = Math.Max(1, Json.Int(a, "count", 1));
					IEntitySource src = by == "player" ? new EntitySource_Sync() : new EntitySource_Misc(by == "playerSp" ? "ThrowItem" : "SeiDev");
					int idx = Item.NewItem(src, pos, t, count);
					if (by == "player")
					{
						// What MessageBuffer does to the slot after a client's drop arrived.
						Main.item[idx].netDefaults(t);
						Main.item[idx].stack = count;
						Main.item[idx].active = true;
						Main.item[idx].ownIgnore = 0;
						Main.item[idx].ownTime = 100;
					}
					else if (by == "playerSp")
					{
						// What Player.DropSelectedItem does: its own item object goes into the slot.
						var own = new Item(t, count) { position = Main.item[idx].position, velocity = Main.item[idx].velocity, active = true };
						Main.item[idx] = own;
					}
					s.SendResult(id, true, $"dropped item #{idx}", new Dictionary<string, object> { ["item"] = idx });
					return;
				}
				case "devItems":
				{
					var list = new List<Dictionary<string, object>>();
					for (int i = 0; i < Main.maxItems; i++)
					{
						var it = Main.item[i];
						if (it.active && !it.IsAir) list.Add(new Dictionary<string, object> { ["i"] = i, ["name"] = it.Name, ["stack"] = it.stack, ["x"] = Math.Round(it.Center.X / 16, 1), ["y"] = Math.Round(it.Center.Y / 16, 1), ["vy"] = Math.Round(it.velocity.Y, 2) });
					}
					s.SendResult(id, true, "ok", new Dictionary<string, object> { ["items"] = list });
					return;
				}
				case "devClearItems":
				{
					int n = 0;
					for (int i = 0; i < Main.maxItems; i++) if (Main.item[i].active) { Main.item[i].TurnToAir(); Main.item[i].active = false; n++; }
					s.SendResult(id, true, $"cleared {n}");
					return;
				}
				case "devSet":
				{
					if (!Box(a, out int x0, out int y0, out int x1, out int y1)) { s.SendResult(id, false, "bad box"); return; }
					string item = Json.Str(a, "item"), liquid = Json.Str(a, "liquid");
					int tile = -1, style = 0;
					if (item != null && item != "none")
					{
						int t = ResolveItem(a);
						if (t <= 0 || ContentSamples.ItemsByType[t].createTile < 0) { s.SendResult(id, false, $"{item} is not a block"); return; }
						tile = ContentSamples.ItemsByType[t].createTile;
						style = ContentSamples.ItemsByType[t].placeStyle;
					}
					int n = 0;
					for (int y = y1; y >= y0; y--)
						for (int x = x0; x <= x1; x++)
						{
							var t = Main.tile[x, y];
							if (item != null)
							{
								t.ClearTile();
								t.LiquidAmount = 0;
								if (tile >= 0 && WorldGen.PlaceTile(x, y, tile, mute: true, forced: true, style: style)) n++;
							}
							if (liquid != null)
							{
								t.LiquidType = liquid == "lava" ? LiquidID.Lava : LiquidID.Water;
								t.LiquidAmount = 255;
								n++;
							}
						}
					s.SendResult(id, true, $"set {n}");
					return;
				}
				case "devPlaced":
				{
					// Blocks a player on the network places: the same bytes, through the same hook, then the game's own placing.
					if (!Box(a, out int x0, out int y0, out int x1, out int y1)) { s.SendResult(id, false, "bad box"); return; }
					int t = ResolveItem(a);
					if (t <= 0 || ContentSamples.ItemsByType[t].createTile < 0) { s.SendResult(id, false, "not a block"); return; }
					int tile = ContentSamples.ItemsByType[t].createTile, n = 0;
					for (int y = y1; y >= y0; y--)
						for (int x = x0; x <= x1; x++)
						{
							Main.tile[x, y].ClearTile();
							var bytes = new System.IO.MemoryStream();
							var w = new System.IO.BinaryWriter(bytes);
							w.Write((byte)1); w.Write((short)x); w.Write((short)y); w.Write((short)tile); w.Write((byte)0);
							bytes.Position = 0;
							var r = new System.IO.BinaryReader(bytes);
							byte msg = MessageID.TileManipulation;
							Terraria.ModLoader.ModContent.GetInstance<PlacedTiles>().HijackGetData(ref msg, ref r, 0);
							if (bytes.Position != 0) { s.SendResult(id, false, "the hook ate the message"); return; }
							if (WorldGen.PlaceTile(x, y, tile, mute: true, forced: true)) n++;
						}
					s.SendResult(id, true, $"placed {n}");
					return;
				}
				case "devBuiltShare":
				{
					// In a world nobody played in, every "looks built" is a wrong refusal, but for the game's own cabins.
					var rnd = new Random(Json.Int(a, "seed", 1));
					var built = new Built();
					var of = new Dictionary<string, int[]>();
					var why = new Dictionary<string, int>();
					for (int n = 0, tries = 0; n < Json.Int(a, "n", 5000) && tries < 4000000; tries++)
					{
						int x = rnd.Next(60, Main.maxTilesX - 60), y = rnd.Next(60, Main.maxTilesY - 60);
						if (!WorldTiles.Mineable(x, y) || !WorldTiles.Exposed(x, y) || Built.Crafted(Main.tile[x, y].TileType)) continue;
						n++;
						int tt = Main.tile[x, y].TileType;
						string kind = TileID.Sets.Ore[tt] ? "ore" : y < Main.worldSurface ? "surface" : "caves";
						if (!of.TryGetValue(kind, out var k)) of[kind] = k = new int[2];
						k[0]++;
						if (built.Why(x, y) is not string w) continue;
						k[1]++;
						if (w == "it is part of a building")
						{
							var walls = new HashSet<int>();
							for (int dx = -2; dx <= 2; dx++) for (int dy = -2; dy <= 2; dy++) if (Built.HouseWall(Main.tile[x + dx, y + dy].WallType)) walls.Add(Main.tile[x + dx, y + dy].WallType);
							w = walls.Count == 0 ? "lived-in room" : "wall " + string.Join("+", walls.OrderBy(v => v).Select(v => WallID.Search.GetName(v)));
							w = $"{kind} {w}";
						}
						why[w] = why.GetValueOrDefault(w) + 1;
					}
					s.SendResult(id, true, string.Join("; ", of.Select(kv => $"{kv.Key} {kv.Value[1]}/{kv.Value[0]}")) + " | " + string.Join("; ", why.Select(kv => $"{kv.Key} {kv.Value}")));
					return;
				}
				case "devExpire":
					c?.Job?.Expire();
					s.SendResult(id, c?.Job != null, c?.Job?.Name ?? "no job");
					return;
				case "devRefuse":
					DevTile.Refuse = Json.Bool(a, "on");
					s.SendResult(id, true, $"refuse {DevTile.Refuse}");
					return;
				case "devWall":
				{
					if (!Box(a, out int x0, out int y0, out int x1, out int y1)) { s.SendResult(id, false, "bad box"); return; }
					int t = ResolveItem(a), wall = t > 0 ? ContentSamples.ItemsByType[t].createWall : Json.Int(a, "wall");
					for (int y = y0; y <= y1; y++)
						for (int x = x0; x <= x1; x++) { var at = Main.tile[x, y]; at.WallType = (ushort)Math.Max(0, wall); }
					s.SendResult(id, true, $"wall {wall}");
					return;
				}
				case "devPick":
				{
					// The player picks up what lies by them (nobody is there to do it on a headless server).
					int t = ResolveItem(a), n = Json.Int(a, "count", 9999), got = 0;
					for (int i = 0; i < Main.maxItems && got < n; i++)
					{
						var it = Main.item[i];
						if (!it.active || it.type != t) continue;
						int k = Math.Min(it.stack, n - got);
						got += k;
						it.stack -= k;
						if (it.stack <= 0) { it.TurnToAir(); it.active = false; }
					}
					s.SendResult(id, true, $"picked {got}");
					return;
				}
				case "devSaveLoad":
				{
					// What closing and opening the world does to the mod's own data.
					var bytes = new System.IO.MemoryStream();
					var tag = new Terraria.ModLoader.IO.TagCompound();
					var systems = new Terraria.ModLoader.ModSystem[] { Terraria.ModLoader.ModContent.GetInstance<SeiSystem>(), Terraria.ModLoader.ModContent.GetInstance<PlacedTiles>() };
					foreach (var m in systems) m.SaveWorldData(tag);
					Terraria.ModLoader.IO.TagIO.ToStream(tag, bytes);
					bytes.Position = 0;
					foreach (var m in systems) m.ClearWorld();
					var back = Terraria.ModLoader.IO.TagIO.FromStream(bytes);
					foreach (var m in systems) m.LoadWorldData(back);
					s.SendResult(id, true, $"{bytes.Length} bytes");
					return;
				}
				case "devGround":
				{
					// How Built sorts the blocks a pickaxe can break.
					var by = Enumerable.Range(0, TileID.Count).Where(t => Main.tileSolid[t] && !Main.tileSolidTop[t] && !Main.tileAxe[t] && !Main.tileHammer[t]).GroupBy(Built.Crafted).ToDictionary(g => g.Key, g => string.Join(" ", g.Select(t => TileID.Search.GetName(t))));
					s.SendResult(id, true, "ok", new Dictionary<string, object> { ["ground"] = by.GetValueOrDefault(false), ["crafted"] = by.GetValueOrDefault(true) });
					return;
				}
				case "devSum":
				{
					if (!Box(a, out int x0, out int y0, out int x1, out int y1)) { s.SendResult(id, false, "bad box"); return; }
					long sum = 17;
					for (int x = x0; x <= x1; x++)
						for (int y = y0; y <= y1; y++)
							sum = sum * 31 + (Main.tile[x, y].HasTile && !WorldTiles.IsDoorType(Main.tile[x, y].TileType) && Main.tile[x, y].TileType != TileID.OpenDoor && Main.tileSolid[Main.tile[x, y].TileType] ? Main.tile[x, y].TileType + 1 : 0);
					s.SendResult(id, true, sum.ToString());
					return;
				}
				case "devNav":
				{
					int gx = Json.Int(a, "x"), gy = Json.Int(a, "y"), tx = Json.Int(a, "tx", 1), ty = Json.Int(a, "ty", 2);
					var path = Nav.Find(WorldTiles.Instance, Json.Int(a, "x0"), Json.Int(a, "y0"),
						(x, y) => Math.Abs(x - gx) <= tx && Math.Abs(y - gy) <= ty, (x, y) => Math.Abs(x - gx) + Math.Abs(y - gy), out bool reached, Json.Int(a, "nodes", 60000));
					s.SendResult(id, true, "ok", new Dictionary<string, object> { ["reached"] = reached, ["steps"] = path?.Count ?? -1 });
					return;
				}
				case "devTile":
				{
					var t = Main.tile[Json.Int(a, "x"), Json.Int(a, "y")];
					s.SendResult(id, true, $"has={t.HasTile} type={(t.HasTile ? TileID.Search.GetName(t.TileType) : "-")} slope={t.Slope} half={t.IsHalfBlock} solid={Main.tileSolid[t.TileType]} top={Main.tileSolidTop[t.TileType]} liquid={t.LiquidAmount}/{t.LiquidType}");
					return;
				}
				case "devSurface":
					s.SendResult(id, true, "ok", new Dictionary<string, object> { ["y"] = Surface(Json.Int(a, "x")) });
					return;
				case "devState":
					s.SendResult(id, true, "ok", new Dictionary<string, object>
					{
						["ticks"] = SeiSystem.Ticks,
						["hasClients"] = Netplay.HasClients,
						["headless"] = SeiMod.Config?.HeadlessTick ?? false,
						["netMode"] = Main.netMode,
						["spawn"] = new[] { Main.spawnTileX, Main.spawnTileY },
						["pinned"] = Main.npc.Count(n => n.active && !n.townNPC && n.TryGetGlobalNPC<DevNPC>(out var d) && d.Pinned),
						["surface"] = (int)Main.worldSurface,
						["maxTiles"] = new[] { Main.maxTilesX, Main.maxTilesY },
					});
					return;
				case "devAnchor":
				{
					if (c == null) { s.SendResult(id, false, "not spawned"); return; }
					int x = Json.Int(a, "x", Main.spawnTileX);
					int y = Json.IntOrNull(a, "y") ?? Surface(x);
					if (a.ContainsKey("clear")) { c.DevAnchor = null; s.SendResult(id, true, "anchor cleared"); return; }
					c.DevAnchor = new Vector2(x, y);
					s.SendResult(id, true, $"anchor at ({x},{y})", new Dictionary<string, object> { ["x"] = x, ["y"] = y });
					return;
				}
				case "devGive":
				{
					if (c == null) { s.SendResult(id, false, "not spawned"); return; }
					int t = ResolveItem(a);
					if (t <= 0) { s.SendResult(id, false, "unknown item"); return; }
					int n = Math.Max(1, Json.Int(a, "count", 1));
					int left = c.Bag.Add(t, n);
					c.SyncLook();
					s.SendResult(id, left == 0, $"gave her {ItemNames.Name(t)} x{n - left}");
					return;
				}
				case "devDrop":
				{
					if (c?.Npc == null) { s.SendResult(id, false, "not spawned"); return; }
					int t = ResolveItem(a);
					if (t <= 0) { s.SendResult(id, false, "unknown item"); return; }
					int dx = Json.Int(a, "dx", 3);
					var pos = c.Npc.Center + new Vector2(dx * 16, -16);
					int idx = Item.NewItem(new EntitySource_Misc("SeiDev"), pos, t, Math.Max(1, Json.Int(a, "count", 1)));
					s.SendResult(id, true, $"dropped item #{idx}");
					return;
				}
				case "devSpawn":
				{
					if (c?.Npc == null) { s.SendResult(id, false, "not spawned"); return; }
					string npcName = Json.Str(a, "npc", "Green Slime");
					int ntype = int.TryParse(npcName, out int nt) ? nt : NPCID.Search.TryGetId(npcName.Replace(" ", ""), out int sid) ? sid : NpcByName(npcName);
					if (ntype <= 0) { s.SendResult(id, false, $"unknown npc {npcName}"); return; }
					int dx = Json.Int(a, "dx", 10), dy = Json.Int(a, "dy", 0);
					int px = (int)c.Npc.Center.X + dx * 16, py = (int)c.Npc.Bottom.Y + dy * 16;
					int idx = NPC.NewNPC(new EntitySource_Misc("SeiDev"), px, py, ntype);
					if (idx < Main.maxNPCs && Json.Bool(a, "pin", true)) Main.npc[idx].GetGlobalNPC<DevNPC>().Pinned = true;
					s.SendResult(id, idx < Main.maxNPCs, $"spawned {Main.npc[idx].GivenOrTypeName} #{idx}", new Dictionary<string, object> { ["npc"] = idx });
					return;
				}
				case "devHp":
				{
					if (c?.Npc == null) { s.SendResult(id, false, "not spawned"); return; }
					c.Npc.life = Math.Clamp(Json.Int(a, "hp", c.Npc.lifeMax), 1, c.Npc.lifeMax);
					if (Json.Bool(a, "clearCooldown", false))
					{
						c.PotionCooldown = 0;
						for (int i = NPC.maxBuffs - 1; i >= 0; i--) if (c.Npc.buffType[i] > 0) c.Npc.DelBuff(i);
					}
					c.Npc.netUpdate = true;
					s.SendResult(id, true, $"hp {c.Npc.life}/{c.Npc.lifeMax}");
					return;
				}
				case "devTake":
				{
					if (c == null) { s.SendResult(id, false, "not spawned"); return; }
					int t = ResolveItem(a);
					int n = c.Bag.Count(t);
					if (n > 0) c.Bag.Take(t, n);
					s.SendResult(id, true, $"took {n}");
					return;
				}
				case "devTime":
				{
					Main.dayTime = Json.Bool(a, "day", true);
					Main.time = Json.Int(a, "time", 0);
					s.SendResult(id, true, "time set");
					return;
				}
				case "devTeleport":
				{
					if (c?.Npc == null) { s.SendResult(id, false, "not spawned"); return; }
					int x = Json.Int(a, "x"), y = Json.IntOrNull(a, "y") ?? Surface(Json.Int(a, "x"));
					if (Json.Bool(a, "exact", false))
					{
						c.Npc.position = new Vector2(x * 16 + 8 - c.Npc.width / 2f, (y + 1) * 16 - c.Npc.height);
						c.Npc.velocity = Vector2.Zero;
						c.Motor.Stop();
					}
					else c.TeleportNear(new Point(x, y), "dev");
					s.SendResult(id, true, $"at ({c.TileX},{c.TileY})");
					return;
				}
				case "devTiles":
				{
					if (c?.Npc == null) { s.SendResult(id, false, "not spawned"); return; }
					int r = Math.Clamp(Json.Int(a, "r", 12), 3, 30);
					s.SendResult(id, true, "ok", new Dictionary<string, object> { ["map"] = Map(c, r, Json.IntOrNull(a, "x") ?? c.TileX, Json.IntOrNull(a, "y") ?? c.TileY) });
					return;
				}
				case "devFakePlayer":
				{
					// Evidence for the body choice: put a Player into an empty slot and see
					// whether the server keeps it active on the next ticks.
					int slot = -1;
					for (int i = Main.maxPlayers - 2; i > 0; i--) if (!Main.player[i].active) { slot = i; break; }
					if (slot < 0) { s.SendResult(id, false, "no empty slot"); return; }
					var p = new Player { name = "SeiFake" };
					p.position = new Vector2(Main.spawnTileX * 16, (Main.spawnTileY - 3) * 16);
					p.active = true;
					Main.player[slot] = p;
					p.whoAmI = slot;
					_fakeSlot = slot;
					_fakeAt = SeiSystem.Ticks;
					s.SendResult(id, true, $"fake player in slot {slot}", new Dictionary<string, object> { ["slot"] = slot });
					return;
				}
				case "devFakePlayerCheck":
				{
					if (_fakeSlot < 0) { s.SendResult(id, false, "run devFakePlayer first"); return; }
					var p = Main.player[_fakeSlot];
					bool alive = p.active && p.name == "SeiFake";
					s.SendResult(id, true, alive ? "fake player still active" : "fake player was deactivated", new Dictionary<string, object>
					{
						["slot"] = _fakeSlot,
						["active"] = p.active,
						["ticksSince"] = SeiSystem.Ticks - _fakeAt,
					});
					if (!alive || Json.Bool(a, "cleanup")) { Main.player[_fakeSlot].active = false; _fakeSlot = -1; }
					return;
				}
				default:
					s.SendResult(id, false, $"unknown dev frame {type}");
					return;
			}
		}

		private static int ResolveItem(JsonObject a)
		{
			string item = Json.Str(a, "item");
			if (int.TryParse(item, out int t)) return t;
			return ItemNames.Lookup(item);
		}

		private static int NpcByName(string name)
		{
			string q = ItemNames.Norm(name);
			for (int t = 1; t < NPCID.Count; t++)
			{
				try { if (ItemNames.Norm(Lang.GetNPCNameValue(t)) == q) return t; } catch { }
			}
			return 0;
		}

		/// <summary>Feet row of the first standable spot from the top of column x.</summary>
		public static int Surface(int x)
		{
			var q = WorldTiles.Instance;
			for (int y = 50; y < Main.maxTilesY - 50; y++)
				if (Nav.Standable(q, x, y)) return y;
			return Main.spawnTileY - 1;
		}

		private static bool Box(JsonObject a, out int x0, out int y0, out int x1, out int y1)
		{
			x0 = Json.Int(a, "x0"); y0 = Json.Int(a, "y0"); x1 = Json.Int(a, "x1", x0); y1 = Json.Int(a, "y1", y0);
			return x0 > 10 && y0 > 10 && x1 >= x0 && y1 >= y0 && x1 < Main.maxTilesX - 10 && y1 < Main.maxTilesY - 10 && (x1 - x0) * (long)(y1 - y0) < 60000;
		}

		private static List<string> Map(Companion c, int r, int cx, int cy)
		{
			var q = WorldTiles.Instance;
			int fx = c.TileX, fy = c.TileY;
			var rows = new List<string>();
			for (int y = cy - r; y <= cy + r; y++)
			{
				var sb = new StringBuilder();
				for (int x = cx - r * 2; x <= cx + r * 2; x++)
				{
					char ch = '.';
					if (!q.InWorld(x, y)) ch = ' ';
					else
					{
						var t = Main.tile[x, y];
						if (x == fx && y <= fy && y >= fy - 2) ch = '@';
						else if (q.Door(x, y)) ch = 'D';
						else if (q.Platform(x, y)) ch = '=';
						else if (ChopJob.IsTreeTile(x, y)) ch = 'T';
						else if (t.HasTile && TileID.Sets.Ore[t.TileType]) ch = 'o';
						else if (q.Solid(x, y)) ch = t.IsHalfBlock ? '_' : t.Slope == SlopeType.Solid ? '#' : t.Slope is SlopeType.SlopeDownLeft or SlopeType.SlopeUpLeft ? '\\' : '/';
						else if (t.LiquidAmount > 0) ch = t.LiquidType == LiquidID.Lava ? 'L' : '~';
						if (c.DevAnchor.HasValue && (int)c.DevAnchor.Value.X == x && (int)c.DevAnchor.Value.Y == y) ch = 'A';
					}
					sb.Append(ch);
				}
				rows.Add($"{y,5} {sb}");
			}
			return rows;
		}
	}
}
