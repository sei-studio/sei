// Sei companion for tModLoader. MIT License, see native/terraria-mod/LICENSE.
//
// The mod's world-side glue: the companion registry, the game-thread drain,
// chat in, world events, and per-companion bag persistence in the world file.
//
// Where game-thread work runs:
//   single player / client  PostUpdateEverything, and UpdateUI while paused
//   dedicated server        PostUpdateEverything while a client is connected,
//                           and Main.OnTickForThirdPartySoftwareOnly always.
// A dedicated server only runs Main.Update while a client is connected
// (Main.DedServ loop: `if (Netplay.HasClients) Update(...)`), so NPC AI and
// every per-tick mod hook stop with nobody joined. The bridge still answers
// then; bodies simply stand still. The dev-only HeadlessTick setting runs
// Main.Update anyway so the test harness can play without a client.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Microsoft.Xna.Framework;
using SeiCompanion.Body;
using SeiCompanion.Link;
using Terraria;
using Terraria.Chat;
using Terraria.ID;
using Terraria.ModLoader;
using Terraria.ModLoader.IO;

namespace SeiCompanion.Systems
{
	public class SeiSystem : ModSystem
	{
		private static readonly Dictionary<string, Companion> BySession = new();
		/// <summary>What companions who are not in the world right now left with it (saved with the world).</summary>
		private static readonly List<StoredBag> StoredBags = new();

		private sealed class StoredBag
		{
			public string Id, Name;
			public List<Item> Items = new();
			/// <summary>Where in Items the worn head, body and leg armor and the equipped weapon are; -1 for none.</summary>
			public int[] Worn = { -1, -1, -1, -1 };
			/// <summary>She had her starting tools in this world.</summary>
			public bool Kitted;

			public static StoredBag Of(Companion c, bool copy)
			{
				var items = c.Bag.Items.Where(i => i != null && !i.IsAir).ToList();
				return new StoredBag
				{
					Id = c.CharacterId,
					Name = c.Name,
					Kitted = c.Kitted,
					Worn = new[] { c.Armor[0], c.Armor[1], c.Armor[2], c.EquippedWeapon }.Select(w => w == null ? -1 : items.IndexOf(w)).ToArray(),
					Items = copy ? items.Select(i => i.Clone()).ToList() : items,
				};
			}
		}

		/// <summary>Replaced whole (never mutated) so the bridge's socket threads can read it.</summary>
		public static volatile Dictionary<string, object> WorldInfo = new() { ["loaded"] = false };

		private static bool _worldLoaded;
		private static MethodInfo _mainUpdate;
		private static long _rawTicks;
		public static ulong Ticks;

		public static IEnumerable<Companion> All => BySession.Values;

		public static Companion ForSession(string sessionId) =>
			sessionId != null && BySession.TryGetValue(sessionId, out var c) ? c : null;

		public static Companion ForNpc(int whoAmI)
		{
			foreach (var c in BySession.Values)
				if (c.NpcIndex == whoAmI) return c;
			return null;
		}

		public static string Role()
		{
			switch (Main.netMode)
			{
				case NetmodeID.Server: return "server";
				case NetmodeID.MultiplayerClient: return "client";
				default: return "single";
			}
		}

		// ── Hooks ─────────────────────────────────────────────────────────
		public override void Load()
		{
			Main.OnTickForThirdPartySoftwareOnly += RawTick;
			On_ChatCommandProcessor.ProcessIncomingMessage += OnIncomingChat;
		}

		public override void Unload()
		{
			Main.OnTickForThirdPartySoftwareOnly -= RawTick;
			On_ChatCommandProcessor.ProcessIncomingMessage -= OnIncomingChat;
		}

		public override void OnWorldLoad()
		{
			_worldLoaded = true;
			_toldPaused = false;
			RefreshWorldInfo();
		}

		public override void OnWorldUnload()
		{
			_worldLoaded = false;
			foreach (var c in BySession.Values.ToList())
			{
				StoreBag(c);
				c.Session?.SendEvent("despawned", new Dictionary<string, object> { ["reason"] = "world closed" });
			}
			BySession.Clear();
			StoredBags.Clear();
			Events.Reset();
			WorldInfo = new Dictionary<string, object> { ["loaded"] = false };
		}

		public static void ClearAll()
		{
			BySession.Clear();
			StoredBags.Clear();
			WorldInfo = new Dictionary<string, object> { ["loaded"] = false };
		}

		public override void PostUpdateEverything()
		{
			GameThread.Drain();
			Ticks++;
			if (Ticks % 60 == 0) RefreshWorldInfo();
			if (Main.netMode != NetmodeID.MultiplayerClient)
			{
				Events.Tick();
				foreach (var c in BySession.Values.ToList()) c.SystemTick();
			}
		}

		public override void UpdateUI(GameTime gameTime)
		{
			// Single player pauses the world under the inventory / menu; the
			// bridge still answers (observe, say) while paused.
			if (Main.gamePaused) GameThread.Drain();
			TellPause();
		}

		/// <summary>
		/// Single player stops the whole world while the window is not in front
		/// (always, whatever the autopause setting says), in the settings menu,
		/// and with autopause on also under the inventory. The bridge keeps
		/// answering, so without this the app cannot tell a stopped world from a
		/// companion that is stuck. A hosted world never pauses.
		/// </summary>
		public static bool WorldPaused =>
			_worldLoaded && Main.netMode == NetmodeID.SinglePlayer && !Main.gameMenu && Main.gamePaused;

		private static bool _toldPaused;

		private static void TellPause()
		{
			bool now = WorldPaused;
			if (now == _toldPaused) return;
			_toldPaused = now;
			foreach (var c in BySession.Values.ToList())
				c.Session?.SendEvent("world_paused", new Dictionary<string, object> { ["paused"] = now });
		}

		/// <summary>Dev harness: world ticks per server tick on a headless server (devSpeed).</summary>
		public static int DevSpeed = 1;

		private static void RawTick()
		{
			if (!Main.dedServ) return;
			_rawTicks++;
			GameThread.Drain();
			if (SeiMod.Config?.HeadlessTick == true && _worldLoaded && !Netplay.HasClients)
			{
				try
				{
					_mainUpdate ??= typeof(Main).GetMethod("Update", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public, null, new[] { typeof(GameTime) }, null);
					for (int i = 0; i < Math.Clamp(DevSpeed, 1, 16); i++) _mainUpdate?.Invoke(Main.instance, new object[] { new GameTime() });
				}
				catch (Exception e)
				{
					if (_rawTicks % 600 == 0) SeiMod.Log?.Warn($"[Sei] headless tick failed: {e.InnerException?.Message ?? e.Message}");
				}
			}
			else if (_rawTicks % 60 == 0)
			{
				RefreshWorldInfo();
			}
		}

		private static void OnIncomingChat(On_ChatCommandProcessor.orig_ProcessIncomingMessage orig, ChatCommandProcessor self, ChatMessage message, int clientId)
		{
			string text = message?.Text;
			orig(self, message, clientId);
			try
			{
				if (string.IsNullOrWhiteSpace(text) || text.StartsWith("/")) return;
				if (clientId < 0 || clientId >= Main.maxPlayers) return;
				var p = Main.player[clientId];
				if (p == null || !p.active) return;
				var fields = new Dictionary<string, object>
				{
					["from"] = p.name,
					["text"] = text.Trim(),
					["kind"] = "player",
				};
				// Who could hear it: each session gets its own "nearby" flag.
				foreach (var s in SeiMod.Bridge?.Sessions() ?? new List<Session>())
				{
					var c = ForSession(s.Id);
					var f = new Dictionary<string, object>(fields);
					if (c?.Npc != null) f["dist"] = (int)(Vector2.Distance(c.Npc.Center, p.Center) / 16f);
					s.SendEvent("chat", f);
				}
			}
			catch (Exception e)
			{
				SeiMod.Log?.Warn($"[Sei] chat hook: {e.Message}");
			}
		}

		// ── World info for /hello ────────────────────────────────────────
		public static void RefreshWorldInfo()
		{
			if (!_worldLoaded || Main.gameMenu && !Main.dedServ)
			{
				WorldInfo = new Dictionary<string, object> { ["loaded"] = false };
				return;
			}
			var players = new List<string>();
			for (int i = 0; i < Main.maxPlayers; i++)
			{
				var p = Main.player[i];
				if (p != null && p.active && !string.IsNullOrEmpty(p.name)) players.Add(p.name);
			}
			string uid = "";
			try { uid = Main.ActiveWorldFileData?.UniqueId.ToString() ?? ""; } catch { }
			WorldInfo = new Dictionary<string, object>
			{
				["loaded"] = true,
				["name"] = Main.worldName ?? "",
				["uniqueId"] = uid,
				["worldId"] = Main.worldID,
				["hardmode"] = Main.hardMode,
				["players"] = players,
				["companions"] = BySession.Values.Select(c => c.Name).ToList(),
			};
		}

		// ── Spawn / despawn ───────────────────────────────────────────────
		public static string Spawn(Session session, string name, Appearance look, string ownerName, string characterId, out Companion spawned)
		{
			spawned = null;
			if (!_worldLoaded) return "NO_WORLD";
			if (Main.netMode == NetmodeID.MultiplayerClient) return "NOT_HOST";
			name = CleanName(name);
			// Re-spawn on a live session (or adopt the body a reconnecting bot left behind).
			var mine = ForSession(session.Id);
			if (mine != null) { spawned = mine; mine.ApplyLook(look); return null; }
			foreach (var kv in BySession.ToList())
			{
				if (!string.Equals(kv.Value.Name, name, StringComparison.OrdinalIgnoreCase)) continue;
				if (kv.Value.Session != null && kv.Value.Session.IsOpen) return "NAME_TAKEN";
				// Adopt: the previous socket closed inside its grace window.
				BySession.Remove(kv.Key);
				kv.Value.Session = session;
				kv.Value.SessionId = session.Id;
				kv.Value.CharacterId = characterId ?? kv.Value.CharacterId;
				kv.Value.ApplyLook(look);
				BySession[session.Id] = kv.Value;
				spawned = kv.Value;
				return null;
			}
			var stored = FindStored(characterId, name);
			var c = new Companion(session, name, look, ownerName, new Bag(stored?.Items)) { CharacterId = characterId };
			if (stored != null)
			{
				Item At(int i) => i >= 0 && i < stored.Items.Count ? stored.Items[i] : null;
				for (int i = 0; i < 3; i++) c.Armor[i] = At(stored.Worn[i]);
				c.EquippedWeapon = At(stored.Worn[3]);
			}
			if (stored?.Kitted != true)
			{
				// What every new character of the game starts with (Player.DropItems_GetDefaults), once in each
				// world. After that her tools are hers to lose: whoever took them knows, and she says what she lacks.
				if (!c.Bag.Items.Any(i => i.damage > 0 && i.pick <= 0 && i.axe <= 0 && i.ammo <= 0)) c.Bag.Add(ItemID.CopperShortsword, 1);
				if (c.Bag.BestPickaxe() == null) c.Bag.Add(ItemID.CopperPickaxe, 1);
				if (c.Bag.BestAxe() == null) c.Bag.Add(ItemID.CopperAxe, 1);
			}
			c.Kitted = true;
			string err = c.CreateBody();
			if (err != null) return err;
			lock (Bag.Gate)
			{
				if (stored != null) StoredBags.Remove(stored);
				BySession[session.Id] = c;
			}
			spawned = c;
			RefreshWorldInfo();
			return null;
		}

		public static void Despawn(string sessionId, string reason)
		{
			var c = ForSession(sessionId);
			if (c == null) return;
			lock (Bag.Gate)
			{
				BySession.Remove(sessionId);
				StoreBag(c);
			}
			c.RemoveBody();
			c.Session?.SendEvent("despawned", new Dictionary<string, object> { ["reason"] = reason });
			RefreshWorldInfo();
		}

		private static string CleanName(string name)
		{
			name = (name ?? "").Trim();
			if (name.Length == 0) name = "Sei";
			if (name.Length > 24) name = name.Substring(0, 24);
			return name;
		}

		private static void StoreBag(Companion c)
		{
			if (c?.Bag == null) return;
			lock (Bag.Gate) StoredBags.Add(StoredBag.Of(c, copy: false));
		}

		/// <summary>
		/// Her own bag: by her id, so a new name keeps it, else by name when either side
		/// has no id (a world from before ids). Another character of the same name has her own.
		/// </summary>
		private static StoredBag FindStored(string id, string name) =>
			StoredBags.FirstOrDefault(b => id != null && b.Id == id)
			?? StoredBags.FirstOrDefault(b => (id == null || b.Id == null) && string.Equals(b.Name, name, StringComparison.OrdinalIgnoreCase));

		/// <summary>For the observation: whose bags are in the world without them, and what is in those.</summary>
		public static List<Dictionary<string, object>> LeftBehind() =>
			StoredBags.Where(b => b.Items.Count > 0).TakeLast(3)
				.Select(b => new Dictionary<string, object> { ["name"] = b.Name, ["items"] = new Bag(b.Items).Summary(6), ["more"] = Math.Max(0, b.Items.Select(i => i.type).Distinct().Count() - 6) }).ToList();

		/// <summary>Move what an absent companion left (all of it, or one kind) into this one's bag. Returns an error line, or null.</summary>
		public static string TakeOver(Companion c, string from, int type, int count, out string took)
		{
			took = null;
			var b = StoredBags.LastOrDefault(s => s.Items.Count > 0 && string.Equals(s.Name, from.Trim(), StringComparison.OrdinalIgnoreCase));
			if (b == null)
			{
				if (BySession.Values.Any(o => o != c && string.Equals(o.Name, from.Trim(), StringComparison.OrdinalIgnoreCase))) return $"{from} is here and has the bag; ask them";
				var names = StoredBags.Where(s => s.Items.Count > 0).Select(s => s.Name).Distinct().ToList();
				return $"{from} left no bag in this world" + (names.Count == 0 ? "" : $"; there is one of {string.Join(", ", names)}");
			}
			var got = new Dictionary<int, int>();
			bool full = false;
			lock (Bag.Gate)
			{
				foreach (var it in b.Items.ToList())
				{
					if (type > 0 && it.type != type || count <= 0) continue;
					var part = it.Clone();
					part.stack = Math.Min(it.stack, count);
					int moved = part.stack - c.Bag.Add(part);
					if (moved < part.stack) full = true;
					if (moved <= 0) continue;
					it.stack -= moved;
					count -= moved;
					got[it.type] = got.GetValueOrDefault(it.type) + moved;
				}
				// The worn list points into Items: keep it right while entries go.
				var worn = b.Worn.Select(i => i >= 0 && i < b.Items.Count && b.Items[i].stack > 0 ? b.Items[i] : null).ToArray();
				b.Items.RemoveAll(i => i.stack <= 0);
				b.Worn = worn.Select(w => w == null ? -1 : b.Items.IndexOf(w)).ToArray();
			}
			if (got.Count == 0) return full ? "my bag is full" : $"{b.Name} left no {ItemNames.Name(type)}";
			took = $"took from {b.Name}'s bag: {string.Join(", ", got.Select(kv => $"{ItemNames.Name(kv.Key)} x{kv.Value}"))}" + (full ? "; my bag is full, the rest stays there" : "");
			return null;
		}

		// ── Persistence ───────────────────────────────────────────────────
		public override void SaveWorldData(TagCompound tag)
		{
			// Single player autosaves on another thread: copy first, with nothing changing meanwhile.
			List<StoredBag> all;
			lock (Bag.Gate)
				all = StoredBags.Select(b => new StoredBag { Id = b.Id, Name = b.Name, Kitted = b.Kitted, Worn = b.Worn, Items = b.Items.Select(i => i.Clone()).ToList() })
					.Concat(BySession.Values.Select(c => StoredBag.Of(c, copy: true))).Where(b => b.Items.Count > 0 || b.Kitted).ToList();
			var list = all.Select(b =>
			{
				var t = new TagCompound { ["name"] = b.Name, ["items"] = b.Items.Select(ItemIO.Save).ToList(), ["worn"] = b.Worn };
				if (b.Id != null) t["id"] = b.Id;
				if (b.Kitted) t["kitted"] = true;
				return t;
			}).ToList();
			if (list.Count > 0) tag["bags"] = list;
		}

		public override void LoadWorldData(TagCompound tag)
		{
			StoredBags.Clear();
			if (!tag.ContainsKey("bags")) return;
			foreach (var t in tag.GetList<TagCompound>("bags"))
			{
				string name = t.GetString("name");
				if (string.IsNullOrEmpty(name)) continue;
				int[] worn = t.GetIntArray("worn");
				StoredBags.Add(new StoredBag
				{
					Id = t.ContainsKey("id") ? t.GetString("id") : null,
					Name = name,
					Kitted = t.ContainsKey("kitted"),
					Items = t.GetList<TagCompound>("items").Select(ItemIO.Load).Where(i => i != null && !i.IsAir).ToList(),
					Worn = worn.Length == 4 ? worn : new[] { -1, -1, -1, -1 },
				});
			}
		}
	}
}
