// DST body-behaviour runs, no model (261226, T814): the same scene many times,
// with the tool calls a model made in the nightly test replayed from a script,
// and what her body did measured from the console. For counts before and after
// a helper change: `--mod <dir>` runs another copy of the helper.
//
//   npx tsx scripts/dst-sweep/behave.ts --seed <seed> --out <dir> \
//     --plan hound-flee:5,cave-errand:5 [--mod <old helper dir>]
//
// Each rep appends one JSON row to <out>/rows.jsonl and its 0.5 s probes to
// <out>/<scenario>-<rep>.probes.jsonl. See README.md.
import { appendFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { App, type Session, waitUntil } from './app';
import { CAVES_ID, Cluster, prepareCluster, type Shard } from './cluster';
import { tool } from './deep';

const argv = process.argv.slice(2);
const opt = (n: string, d: string | null = null) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const REPO = path.resolve(import.meta.dirname, '..', '..');
const WORK = process.env.DST_SWEEP_WORK ?? path.join(os.homedir(), '.cache', 'sei-dst-sweep');
const OUT = opt('out', path.join(WORK, `behave-${Date.now()}`))!;
const HOST = 'KU_host';
const NAME = 'Steve';
const OTHER = 'KU_other';
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const out = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Console helpers, one line each (no `--` comments).
const HELPERS = [
  `rawset(_G,"BH_HOOK",function(b) if b.bh~=nil then return end; b.bh={dmg=0,hits=0,kills=0,grue=0};
    b:ListenForEvent("healthdelta",function(_,d) if d~=nil and d.amount~=nil and d.amount<0 then b.bh.dmg=b.bh.dmg-d.amount end end);
    b:ListenForEvent("attackedbygrue",function() b.bh.grue=b.bh.grue+1 end);
    b:ListenForEvent("onhitother",function() b.bh.hits=b.bh.hits+1 end);
    b:ListenForEvent("killed",function() b.bh.kills=b.bh.kills+1 end) end)`,
  `rawset(_G,"BH_P",function() local o={t=GetTime()}; local p=SW.find("${HOST}"); local b=SW.body();
    if p~=nil then local x,_,z=p.Transform:GetWorldPosition(); o.px=x; o.pz=z end;
    if b~=nil then BH_HOOK(b); local x,_,z=b.Transform:GetWorldPosition(); o.bx=x; o.bz=z; local h=b.components.health; o.hp=h.currenthealth; o.dead=h:IsDead(); o.bh=b.bh; o.inv=SW.inv(b);
      local it=b.components.inventory:GetEquippedItem(EQUIPSLOTS.HANDS); o.hand=it~=nil and it.prefab or ""; o.lit=b.LightWatcher~=nil and b.LightWatcher:IsInLight() or false; o.lv=TheSim:GetLightAtPoint(x,0,z);
      o.sg=b.sg~=nil and b.sg.currentstate~=nil and b.sg.currentstate.name or ""; local ct=b.components.combat.target; o.ct=ct~=nil and ct.prefab or "";
      o.cmd=b.sei~=nil and b.sei.cmd~=nil and tostring(b.sei.cmd.kind) or ""; o.flee=b.sei~=nil and b.sei.flee~=nil and GetTime()<b.sei.flee or false; o.follow=b.sei~=nil and b.sei.follow~=nil;
      if p~=nil then o.d=math.sqrt(b:GetDistanceSqToInst(p)) end;
      local hs={}; for _,e in ipairs(TheSim:FindEntities(x,0,z,40,{"_combat","hostile"},{"INLIMBO","player","companion"})) do if e.sw_spawned and not e.components.health:IsDead() then hs[#hs+1]={p=e.prefab,d=math.sqrt(e:GetDistanceSqToInst(b)),hp=e.components.health.currenthealth,t=e.components.combat.target==b and "b" or (e.components.combat.target==p and "p" or "")} end end; o.hs=hs end;
    SW.out("bh",o) end)`,
  // Passable ground 12 around a point out to 40 is hard to promise, so mobs try 40 angles.
  `rawset(_G,"BH_SPAWN",function(prefab,n,dist,who) local p=SW.find("${HOST}"); local b=SW.body(); local x,_,z=b.Transform:GetWorldPosition(); local made=0;
    for _=1,40 do if made>=n then break end; local a=math.random()*2*math.pi; local tx,tz=x+dist*math.cos(a),z+dist*math.sin(a);
      if TheWorld.Map:IsPassableAtPoint(tx,0,tz) then local e=SpawnPrefab(prefab); e.entity:SetCanSleep(false); e.Transform:SetPosition(tx,0,tz); e.sw_spawned=true; e.components.combat:SetTarget(who=="p" and p or b); made=made+1 end end; SW.out("spawned",{n=made}) end)`,
  `rawset(_G,"BH_RING",function(prefab,n,r0,r1) local p=SW.find("${HOST}"); local x,_,z=p.Transform:GetWorldPosition(); local made=0;
    for _=1,n*12 do if made>=n then break end; local a=math.random()*2*math.pi; local r=r0+math.random()*(r1-r0); local tx,tz=x+r*math.cos(a),z+r*math.sin(a);
      if TheWorld.Map:IsPassableAtPoint(tx,0,tz) then local e=SpawnPrefab(prefab); e.Transform:SetPosition(tx,0,tz); e.sw_spawned=true; made=made+1 end end; SW.out("ring",{n=made}) end)`,
  `rawset(_G,"BH_ROUTE",function(len) local s=SW.find("${HOST}"); local x,_,z=s.Transform:GetWorldPosition(); local far,fa=0,0; for k=0,15 do local a=k*math.pi/8; local d=4; while d<=len and TheWorld.Map:IsPassableAtPoint(x+d*math.cos(a),0,z+d*math.sin(a)) do d=d+4 end; if d>far then far=d; fa=a end end; rawset(_G,"BH_DIR",fa); SW.out("route",{far=far}) end)`,
  `rawset(_G,"BH_STEP",function(d) local s=SW.find("${HOST}"); local x,_,z=s.Transform:GetWorldPosition(); local tx,tz=x+d*math.cos(BH_DIR),z+d*math.sin(BH_DIR); if TheWorld.Map:IsPassableAtPoint(tx,0,tz) then s.Physics:Teleport(tx,0,tz) end end)`,
  // The stand-in walks on at a survivor's speed (6 a second), turning only where the next 12 are not land; reports how far she fell behind.
  `rawset(_G,"BH_WALK",function(secs) local p=SW.find("${HOST}"); local b=SW.body(); local a=BH_DIR; local t0=GetTime(); local w={walked=0,far=0,jumps=0}; local lx,lz; if p.bhwalk~=nil then p.bhwalk:Cancel() end;
    local function clear(x,z,c) for d=2,12,2 do if not TheWorld.Map:IsPassableAtPoint(x+d*math.cos(c),0,z+d*math.sin(c)) then return false end end; return true end;
    p.bhwalk=p:DoPeriodicTask(0.1,function() local x,_,z=p.Transform:GetWorldPosition(); local bx,_,bz=b.Transform:GetWorldPosition(); if lx~=nil and (bx-lx)^2+(bz-lz)^2>16 then w.jumps=w.jumps+1 end; lx,lz=bx,bz; w.far=math.max(w.far,math.sqrt((bx-x)^2+(bz-z)^2));
      if GetTime()-t0>=secs then p.bhwalk:Cancel(); p.bhwalk=nil; w.secs=GetTime()-t0; SW.out("walked",w); return end;
      for k=0,8 do local c=nil; if clear(x,z,a+k*math.pi/8) then c=a+k*math.pi/8 elseif clear(x,z,a-k*math.pi/8) then c=a-k*math.pi/8 end; if c~=nil then a=c; p.Physics:Teleport(x+0.6*math.cos(a),0,z+0.6*math.sin(a)); w.walked=w.walked+0.6; return end end end) end)`,
  `rawset(_G,"BH_PGIVE",function(prefab) local p=SW.find("${HOST}"); local it=SpawnPrefab(prefab); p.components.inventory:Equip(it); pcall(function() require("sei/reflexes").WakeItemLights(it) end) end)`,
  // The stand-in swings at whatever is on her or on it, as a player beside her would (weapon or fists).
  `rawset(_G,"BH_HELP",function(on) local p=SW.find("${HOST}"); if p.bhtask~=nil then p.bhtask:Cancel(); p.bhtask=nil end; if on then p.bhtask=p:DoPeriodicTask(0.6,function() local x,_,z=p.Transform:GetWorldPosition(); for _,e in ipairs(TheSim:FindEntities(x,0,z,4,{"_combat","hostile"},{"INLIMBO","player","companion"})) do if e.sw_spawned and not e.components.health:IsDead() then e.components.combat:GetAttacked(p,20,nil); break end end end) end end)`,
  `rawset(_G,"BH_CLEAN",function() local n=0; for _,v in pairs(Ents) do if v:IsValid() and (v.sw_spawned or v.prefab=="hound" or v.prefab=="campfire" or v.prefab=="torchfire") then v:Remove(); n=n+1 end end; SW.out("bhclean",{n=n}) end)`,
];

interface Run {
  c: Cluster; app: App; s: Session; shard: Shard; probes: any[]; calls: string[]; m: Record<string, unknown>;
  con(lua: string, shard?: Shard): void;
  tick(): Promise<any>;
  watch(ms: number, stop?: (p: any) => boolean): Promise<void>;
  /** One of her tool calls; `t` in the row is seconds since the scene began. */
  act(name: string, args?: Record<string, unknown>, ms?: number): Promise<string>;
}
interface Scene { surv?: string; phase?: string; hp?: number; bag?: [string, number][]; run(r: Run): Promise<void> }

const at = (r: Run) => r.probes[r.probes.length - 1];

/** The nearest hostile in her snapshot, as the `#N` a model would name. */
function hostileRef(r: Run): string | null {
  const text = String((r as any).snap.next());
  const m = /(#\d+)[^\n]*\b(?:hound|spider|spider_warrior|warrior)\b/i.exec(text) ?? /\b(?:hound|spider)[^\n]*?(#\d+)/i.exec(text);
  return m ? m[1] : null;
}

/** What the model did in the nightly hound fights: break off, walk back to
 * the player, break off again, now and then an attack. */
async function fleeLoop(r: Run, until: number, withAttack: boolean) {
  await sleep(4500);
  for (let k = 0; Date.now() < until; k++) {
    if (at(r)?.dead || !at(r)?.hs?.length) return;
    if (withAttack && k % 3 === 2) {
      const id = hostileRef(r);
      if (id) { void r.act('attack', { target: id }); await sleep(6000); }
    }
    await r.act('flee', { seconds: 4 });
    await sleep(1200);
    void r.act('goTo', { x: at(r).px, z: at(r).pz, range: 2 });
    await sleep(6500);
  }
}
async function attackLoop(r: Run, until: number) {
  await sleep(2500);
  while (Date.now() < until) {
    if (at(r)?.dead || !at(r)?.hs?.length) return;
    const id = hostileRef(r);
    if (id) await r.act('attack', { target: id });
    await sleep(1500);
  }
}

type Policy = 'flee' | 'fleeattack' | 'attack' | 'idle';
/** One fight for up to 60 s: kills, damage, time, how often she turned away and came back. */
function fight(o: { mob?: string; n?: number; dist?: number; on?: 'b' | 'p'; policy: Policy; hp?: number; bag?: [string, number][]; equip?: string; away?: number; walk?: boolean; night?: boolean; other?: number; help?: boolean; unfollow?: boolean; surv?: string }): Scene {
  return {
    hp: o.hp, bag: o.bag, surv: o.surv,
    async run(r) {
      if (o.equip) { await r.act('equip', { item: o.equip }); await sleep(800); }
      if (o.help) r.con('BH_HELP(true)');
      if (o.away) {
        await r.act('unfollow');
        r.con(`BH_ROUTE(${o.away})`); await sleep(400);
        r.con(`local p=SW.find("${HOST}"); local x,_,z=p.Transform:GetWorldPosition(); p.Physics:Teleport(x+${o.away}*math.cos(BH_DIR),0,z+${o.away}*math.sin(BH_DIR))`);
        await sleep(600);
        r.s.rt.link.send({ kind: 'follow', userid: HOST, dist: 4 }).catch(() => undefined);
      }
      if (o.unfollow) await r.act('unfollow');
      if (o.night) await night(r);
      // Somebody else 13 away, with monsters of their own that stay on them.
      if (o.other) { r.con('BH_ROUTE(20)'); await sleep(400); r.con(`local p=SW.find("${HOST}"); local x,_,z=p.Transform:GetWorldPosition(); SW.player("${OTHER}","Mika","wilson",x+13*math.cos(BH_DIR),z+13*math.sin(BH_DIR))`); await sleep(400); }
      await r.tick();
      const i0 = r.probes.length; const ts = Date.now(); const until = ts + 60_000;
      r.con(`BH_SPAWN("${o.mob ?? 'hound'}",${o.n ?? 1},${o.dist ?? 10},"${o.on ?? 'b'}")`);
      if (o.other) r.con(`local p=SW.find("${OTHER}"); local x,_,z=p.Transform:GetWorldPosition(); for i=1,${o.other} do local e=SpawnPrefab("${o.mob ?? 'hound'}"); e.entity:SetCanSleep(false); e.Transform:SetPosition(x+3*math.cos(BH_DIR+i),0,z+3*math.sin(BH_DIR+i)); e.sw_spawned=true; e.components.combat:SetTarget(p); e:DoPeriodicTask(0.25,function() if p:IsValid() then e.components.combat:SetTarget(p) end end) end`);
      await sleep(400);
      // The player walks on, about 45 away, while they are on her.
      if (o.walk) void (async () => { await sleep(3000); r.con('BH_ROUTE(60)'); await sleep(300); for (let k = 0; k < 15; k++) { r.con('BH_STEP(3)'); await sleep(500); } })();
      const drive = o.policy === 'idle' ? Promise.resolve() : o.policy === 'attack' ? attackLoop(r, until) : fleeLoop(r, until, o.policy === 'fleeattack');
      let gone = 0;
      await r.watch(60_000, (p) => { gone = p?.hs?.length ? 0 : gone + 1; return p?.dead || (gone >= 4 && !o.walk); });
      void drive.catch(() => undefined);
      const f = r.probes.slice(i0).filter((p) => p.bh); const l = f[f.length - 1];
      let turns = 0; let near = false;
      for (const p of f) {
        const d = p.hs?.length ? Math.min(...p.hs.map((h: any) => h.d)) : 0;
        if (d < 4 && !near) near = true; else if (d > 8 && near) { near = false; turns++; }
      }
      Object.assign(r.m, {
        kills: l?.bh.kills ?? 0, mobs_left: l?.hs?.length ?? 0, mob_hp: (l?.hs ?? []).map((h: any) => Math.round(h.hp)), won: !l?.dead && (o.walk || o.other ? (l?.bh.kills ?? 0) >= (o.n ?? 1) : (l?.hs?.length ?? 0) === 0),
        hp_end: Math.round(l?.hp ?? 0), died: !!f.find((p) => p.dead), dmg: Math.round(l?.bh.dmg ?? 0), hits: l?.bh.hits ?? 0,
        secs: +((Date.now() - ts) / 1000).toFixed(0), turn_aways: turns, max_d: +Math.max(...f.map((p) => p.d ?? 0)).toFixed(0), end_d: +(l?.d ?? -1).toFixed(0),
        end_target: l?.ct ?? '', end_sg: l?.sg ?? '', torch_frac: o.night ? +(f.filter((p) => p.hand === 'torch').length / f.length).toFixed(2) : undefined,
      });
    },
  };
}

/** Long night from now on; she gets her own torch out. */
async function night(r: Run) {
  r.con('TheWorld:PushEvent("ms_setclocksegs",{day=1,dusk=1,night=14}); TheWorld:PushEvent("ms_setphase","night")');
  await r.watch(8000, (p) => p?.hand === 'torch');
  await sleep(1000);
}

/** Sent away in the middle of a fight: does she go, and does she stay gone? */
function hiker(mob = 'hound', unfollow = false): Scene {
  return {
    async run(r) {
      if (unfollow) await r.act('unfollow');
      r.con(`BH_SPAWN("${mob}",1,8,"b")`); await r.watch(mob === 'hound' ? 4000 : 6000);
      r.con('BH_ROUTE(40)'); await sleep(300);
      const h = at(r); const dir = (await r.c.ask(r.shard, 'dir', 'SW.out("dir",{a=BH_DIR})', 2500))?.a ?? 0;
      const to = { x: Math.round(h.px + 24 * Math.cos(dir)), z: Math.round(h.pz + 24 * Math.sin(dir)) };
      const off = (p: any) => Math.hypot(p.bx - to.x, p.bz - to.z);
      const ts = Date.now(); const res = await r.act('goTo', { ...to, range: 3 }, 25_000); await r.tick();
      const secs = +((Date.now() - ts) / 1000).toFixed(1); const a0 = at(r); const i0 = r.probes.length;
      await r.watch(10_000);
      const f = r.probes.slice(i0).filter((p) => p.bh); const l = f[f.length - 1];
      // Went for it again before it had hurt her again?
      const again = f.find((p) => p.ct); const bite = f.find((p) => p.bh.dmg > a0.bh.dmg);
      Object.assign(r.m, {
        secs, result: res.slice(0, 80), left: +off(a0).toFixed(0), hp_end: l?.hp, died: !!f.find((p) => p.dead),
        back_at_it_unbitten: !!again && (!bite || again.t < bite.t), bitten_after: !!bite, max_off: +Math.max(...f.map(off)).toFixed(0), end_d: +(l?.d ?? -1).toFixed(0), mobs_left: l?.hs?.length ?? 0,
      });
    },
  };
}

/** The player walks on for 30 s with one monster on her: how far does she fall behind? */
function stroll(mob: string): Scene {
  return {
    async run(r) {
      r.con(`BH_SPAWN("${mob}",1,5,"b")`);
      await r.watch(12_000, (p) => (p?.bh?.dmg ?? 0) + (p?.bh?.hits ?? 0) > 0);
      r.con('BH_ROUTE(60)'); await sleep(300);
      const i0 = r.probes.length; const walked = r.c.ask(r.shard, 'walked', 'BH_WALK(30)', 40_000);
      let done = false; void walked.then(() => { done = true; });
      await r.watch(40_000, () => done); const w = await walked;
      const mid = at(r); await r.watch(15_000, (p) => (p?.d ?? 99) < 6);
      const f = r.probes.slice(i0).filter((p) => p.bh); const l = f[f.length - 1];
      Object.assign(r.m, {
        walk_secs: +(w?.secs ?? -1).toFixed(0), walked: +(w?.walked ?? -1).toFixed(0), far: +(w?.far ?? -1).toFixed(0), caught_up: w?.jumps ?? -1,
        d_at_stop: +(mid?.d ?? -1).toFixed(0), end_d: +(l?.d ?? -1).toFixed(0), hits: l?.bh.hits, kills: l?.bh.kills, dmg: Math.round(l?.bh.dmg ?? 0), hp_end: Math.round(l?.hp ?? 0), died: !!f.find((p) => p.dead),
      });
    },
  };
}

/** An order given while she runs from three spiders (nobody else's idea: a bite started the run). */
function packOrder(kind: 'attack' | 'come' | 'go', away = 20): Scene {
  return {
    async run(r) {
      r.con('BH_ROUTE(26)'); await sleep(400);
      r.con(`local p=SW.find("${HOST}"); local x,_,z=p.Transform:GetWorldPosition(); local b=SW.body(); b.sei.follow=nil; b.Physics:Teleport(x+${away}*math.cos(BH_DIR),0,z+${away}*math.sin(BH_DIR))`);
      await sleep(600);
      r.con('BH_SPAWN("spider",3,5,"b")');
      await r.watch(15_000, (p) => !!p?.flee);
      // Ask at once: far from the player she is on her way to them, beside them
      // she runs round and the pack stays close.
      const h0 = at(r); r.m.running = !!h0.flee; r.m.from_d = +h0.d.toFixed(0);
      const t0 = Date.now(); const i0 = r.probes.length; let res = '';
      if (kind === 'come') res = await r.act('goTo', { x: +h0.px.toFixed(1), z: +h0.pz.toFixed(1), range: 3 }, 35_000);
      else if (kind === 'go') {
        const a = (await r.c.ask(r.shard, 'dir', 'SW.out("dir",{a=BH_DIR})', 2500))?.a ?? 0;
        res = await r.act('goTo', { x: Math.round(h0.px + 24 * Math.cos(a)), z: Math.round(h0.pz + 24 * Math.sin(a)), range: 3 }, 35_000);
      } else {
        const guid = (await r.c.ask(r.shard, 'foe', 'local b=SW.body(); local x,_,z=b.Transform:GetWorldPosition(); local e=TheSim:FindEntities(x,0,z,25,{"spider"})[1]; SW.out("foe",{g=e and e.GUID})', 2500))?.g;
        const p = r.s.rt.link.send({ kind: 'attack', guid }); let done = false; void p.then(() => { done = true; });
        await r.watch(30_000, () => done); res = String(await p);
      }
      r.m.secs = +((Date.now() - t0) / 1000).toFixed(1); await r.tick();
      const f = r.probes.slice(i0).filter((p) => p.bh); const l = f[f.length - 1] ?? h0;
      Object.assign(r.m, { result: res.slice(0, 90), hits: l.bh.hits - h0.bh.hits, kills: l.bh.kills, dmg: Math.round(l.bh.dmg - h0.bh.dmg), hp_end: Math.round(l.hp), died: !!f.find((p) => p.dead), end_d: +(l.d ?? -1).toFixed(0) });
    },
  };
}

/** Told to attack, then stopped, the way an interrupt stops the running call. */
function stopped(mob: string, provoked: boolean): Scene {
  return {
    async run(r) {
      r.con(`local b=SW.body(); local x,_,z=b.Transform:GetWorldPosition(); local e=SpawnPrefab("${mob}"); e.entity:SetCanSleep(false); e.Transform:SetPosition(x+4,0,z); e.sw_spawned=true; rawset(_G,"BH_FOE",e); ${provoked ? 'e.components.combat:SetTarget(b); ' : ''}SW.out("foe",{g=e.GUID})`);
      await sleep(1500);
      const guid = (await r.c.ask(r.shard, 'foe', 'SW.out("foe",{g=BH_FOE.GUID})', 2500))?.g;
      const res = r.s.rt.link.send({ kind: 'attack', guid });
      await r.watch(20_000, (p) => (p?.bh?.hits ?? 0) >= 3);
      const h0 = at(r);
      await r.s.rt.link.send({ kind: 'stop' }); r.m.attack_result = String(await res).slice(0, 60);
      await r.watch(1000); const h1 = at(r); const i1 = r.probes.length;
      await r.watch(12_000);
      const f = r.probes.slice(i1).filter((p) => p.bh); const l = f[f.length - 1];
      Object.assign(r.m, { hits_before: h0.bh.hits, hits_in_1s: h1.bh.hits - h0.bh.hits, hits_after: l.bh.hits - h1.bh.hits, target_frac: +(f.filter((p) => p.ct).length / f.length).toFixed(2), dmg_after: Math.round(l.bh.dmg - h1.bh.dmg), hp_end: Math.round(l.hp), died: !!f.find((p) => p.dead), end_d: +(l.d ?? -1).toFixed(0) });
    },
  };
}

const campfireAt = `local p=SW.find("${HOST}"); local x,_,z=p.Transform:GetWorldPosition(); local f=SpawnPrefab("campfire"); f.Transform:SetPosition(x+1.5,0,z); f.sw_spawned=true; f.entity:SetCanSleep(false)`;
/** A job outside the campfire's light with her own torch, then back to the fire. */
function fireReturn(caves: boolean): Scene {
  return {
    async run(r) {
      r.con('SW.give("torch",2)'); await sleep(800);
      if (caves) await toCaves(r, false);
      r.con(campfireAt);
      if (!caves) await night(r);
      r.con('BH_RING("flint",5,18,23)'); await sleep(1500);
      const i0 = r.probes.length;
      const res = await r.act('gather', { item: 'flint', count: 3 }, 60_000); await r.tick();
      let done = false; void r.act('goTo', { x: at(r).px, z: at(r).pz, range: 2 }, 25_000).then(() => { done = true; });
      const out = r.probes.length; await r.watch(25_000, () => done);
      const i1 = r.probes.length; await r.watch(12_000);
      const job = r.probes.slice(i0, out).filter((p) => p.bh); const f = r.probes.slice(i1).filter((p) => p.bh);
      const off = f.findIndex((p) => p.hand !== 'torch');
      Object.assign(r.m, {
        result: res.slice(0, 60), torch_on_job: +(job.filter((p) => p.hand === 'torch').length / Math.max(1, job.length)).toFixed(2),
        torch_out: at(r).hand !== 'torch', secs_to_out: off < 0 ? null : +(f[off].t - f[0].t).toFixed(1), relit: off >= 0 && !!f.slice(off).find((p) => p.hand === 'torch'), grue: at(r)?.bh?.grue ?? 0, end_d: +(at(r)?.d ?? -1).toFixed(0),
      });
    },
  };
}

/** Host down the sinkhole; she follows. */
async function toCaves(r: Run, hostTorch: boolean) {
  r.con(`SW.toPortal("${HOST}","${CAVES_ID}")`, 'Master'); await sleep(2500);
  r.con(`SW.migrate("${HOST}","${CAVES_ID}")`, 'Master'); await sleep(6000);
  r.con(`SW.arrive("${HOST}","${NAME}","1")`, 'Caves'); r.shard = 'Caves';
  // At once: a second alone in the dark and she has her own torch out before the errand.
  if (hostTorch) r.con('BH_PGIVE("torch")');
  await sleep(600);
  await waitUntil(() => r.s.modEvents.find((e) => e.kind === 'spawned' && e.at > Date.now() - 9000), 20_000);
  for (let i = 0; i < 20; i++) { const p = await r.tick(); if (p?.bx != null) break; await sleep(500); }
}

function caveErrand(torches: number, makings = 0): Scene {
  return {
    async run(r) {
      const bag: [string, number][] = [];
      if (torches) bag.push(['torch', torches]);
      if (makings) bag.push(['cutgrass', makings * 2], ['twigs', makings * 2]);
      for (const [p, n] of bag) r.con(`SW.give("${p}",${n})`);
      await sleep(800);
      await toCaves(r, true);
      await r.watch(4000);
      r.con('BH_RING("flint",6,9,16)'); await sleep(1500);
      const i0 = r.probes.length; const ts = Date.now();
      let doneAt: number | null = null; let res = '';
      void r.act('gather', { item: 'flint', count: 3 }, 65_000).then((x) => { doneAt = Date.now(); res = x; });
      await r.watch(65_000, () => doneAt != null);
      const f = r.probes.slice(i0).filter((p) => p.bh);
      Object.assign(r.m, {
        secs: +(((doneAt ?? Date.now()) - ts) / 1000).toFixed(1), flint: at(r)?.inv?.flint ?? 0, result: res.slice(0, 80), torch_frac: +(f.filter((p) => p.hand === 'torch').length / f.length).toFixed(2),
        dark_s: f.filter((p) => !p.lit).length / 2, grue: at(r)?.bh?.grue ?? 0, dmg: Math.round(at(r)?.bh?.dmg ?? 0),
      });
    },
  };
}

const spear: [string, number][] = [['spear', 1]];
const SCENES: Record<string, Scene> = {
  // cause 2
  'hound-flee': fight({ policy: 'flee' }),
  'hound-fleeattack': fight({ policy: 'fleeattack' }),
  'hound-attack': fight({ policy: 'attack' }),
  'hound-idle': fight({ policy: 'idle' }),
  'hound-help-flee': fight({ policy: 'flee', help: true }),
  'hound-half-flee': fight({ policy: 'flee', hp: 0.5 }),
  'hound-low-flee': fight({ policy: 'flee', hp: 0.33 }),
  'hound-low-help': fight({ policy: 'flee', hp: 0.33, help: true }),
  'hound-on-player': fight({ policy: 'idle', on: 'p', help: false }),
  'hound-far': fight({ policy: 'fleeattack', away: 34 }),
  'hound-alone-flee': fight({ policy: 'flee', away: 90, unfollow: true }),
  'hound-spear': fight({ policy: 'attack', bag: spear, equip: 'spear' }),
  'hound2-flee': fight({ policy: 'flee', n: 2 }),
  'hound3-flee': fight({ policy: 'flee', n: 3 }),
  'hound-goto': hiker(),
  'spider-goto': hiker('spider', true),
  'hound-torch': fight({ policy: 'flee', bag: [['torch', 2]], night: true }),
  'hound-other2': fight({ policy: 'flee', other: 2 }),
  'hound-stroll': stroll('hound'),
  'spider-stroll': stroll('spider'),
  'pack-attack': packOrder('attack'),
  'pack-come': packOrder('come'),
  'pack-attack-near': packOrder('attack', 3),
  'pack-go-near': packOrder('go', 3),
  'hound-wait': fight({ policy: 'idle', away: 30, unfollow: true }),
  'stop-pig': stopped('pigman', false),
  'stop-hound': stopped('hound', true),
  'spider-flee': fight({ mob: 'spider', dist: 9, policy: 'flee' }),
  'spider-attack': fight({ mob: 'spider', dist: 9, policy: 'attack' }),
  'spider-idle': fight({ mob: 'spider', dist: 9, policy: 'idle' }),
  'spider3-idle': fight({ mob: 'spider', n: 3, dist: 9, policy: 'idle' }),
  'spider5-idle': fight({ mob: 'spider', n: 5, dist: 9, policy: 'idle' }),
  'spider3-walk': fight({ mob: 'spider', n: 3, dist: 9, policy: 'idle', walk: true }),
  'spider5-walk': fight({ mob: 'spider', n: 5, dist: 9, policy: 'idle', walk: true }),
  'spider3-half-flee': fight({ mob: 'spider', n: 3, dist: 9, policy: 'flee', hp: 0.5 }),
  'warrior2-half-flee': fight({ mob: 'spider_warrior', n: 2, policy: 'flee', hp: 0.5 }),
  // cause 4
  'cave-errand': caveErrand(2),
  'cave-errand-makings': caveErrand(0, 1),
  'cave-errand-nolight': caveErrand(0),
  // opposite of 4: a torch burning where it is not needed
  'fire-return': fireReturn(false),
  'cave-fire-return': fireReturn(true),
  'cave-beside': {
    async run(r) {
      r.con('SW.give("torch",2)'); await sleep(800);
      await toCaves(r, false);
      r.con(`local p=SW.find("${HOST}"); local x,_,z=p.Transform:GetWorldPosition(); local f=SpawnPrefab("campfire"); f.Transform:SetPosition(x+1.5,0,z); f.sw_spawned=true; f.entity:SetCanSleep(false)`);
      await sleep(1000); r.con('local i=SW.body().components.inventory; local t=i:Unequip(EQUIPSLOTS.HANDS); if t~=nil then i:GiveItem(t) end'); await sleep(1000);
      const i0 = r.probes.length;
      await r.watch(30_000);
      const f = r.probes.slice(i0).filter((p) => p.bh);
      Object.assign(r.m, { torch_frac: +(f.filter((p) => p.hand === 'torch').length / f.length).toFixed(2), grue: at(r)?.bh?.grue ?? 0, torches: at(r)?.inv?.torch ?? 0 });
    },
  },
  // following a player who carries the light: does hers burn along?
  'cave-follow': {
    async run(r) {
      r.con('SW.give("torch",2)'); await sleep(800);
      await toCaves(r, true);
      r.con('BH_ROUTE(60)'); await r.watch(3000);
      const i0 = r.probes.length;
      for (let k = 0; k < 16; k++) { r.con('BH_STEP(3.5)'); await sleep(500); if (k % 2) await r.tick(); }
      await r.watch(15_000);
      const f = r.probes.slice(i0).filter((p) => p.bh);
      Object.assign(r.m, { torch_frac: +(f.filter((p) => p.hand === 'torch').length / f.length).toFixed(2), dark_s: f.filter((p) => !p.lit).length / 2, grue: at(r)?.bh?.grue ?? 0, end_d: +(at(r)?.d ?? -1).toFixed(0) });
    },
  },
  'day-torch': {
    bag: [['torch', 2]],
    async run(r) {
      r.con('BH_RING("flint",6,9,16)'); await sleep(1500);
      const i0 = r.probes.length;
      void r.act('gather', { item: 'flint', count: 3 }, 40_000);
      await r.watch(20_000);
      const f = r.probes.slice(i0).filter((p) => p.bh);
      Object.assign(r.m, { flint: at(r)?.inv?.flint ?? 0, torch_frac: +(f.filter((p) => p.hand === 'torch').length / f.length).toFixed(2) });
    },
  },
  // cause 6: the player stands still and she works 30 away: the follow line then
  'gather-away': {
    async run(r) {
      r.con('BH_RING("flint",5,26,32)'); await sleep(1500); await r.tick();
      const p0 = at(r); const lines: string[] = [];
      let done = false;
      void r.act('gather', { item: 'flint', count: 3 }, 40_000).then(() => { done = true; });
      for (let k = 0; k < 40 && !done; k++) {
        await r.watch(1000);
        const l = /follow: [^\n]*/.exec(String((r as any).snap.next()))?.[0];
        if (l && at(r)?.d > 14 && l !== lines[lines.length - 1]) lines.push(l);
      }
      Object.assign(r.m, { max_d: +Math.max(...r.probes.map((p) => p.d ?? 0)).toFixed(0), host_moved: +Math.hypot(at(r).px - p0.px, at(r).pz - p0.pz).toFixed(1), lines: lines.slice(0, 4) });
    },
  },
  // cause 1: her body with and without the unfollow call, and following again
  'wait-nocall': wait(false),
  'wait-unfollow': wait(true),
};
function wait(call: boolean): Scene {
  return {
    async run(r) {
      if (call) r.calls.push(`unfollow -> ${await r.act('unfollow')}`);
      await r.watch(2000);
      const p0 = at(r);
      const line = () => /follow: [^\n]*/.exec(String((r as any).snap.next()))?.[0] ?? '';
      r.m.line_before = line();
      r.con('BH_ROUTE(70)'); await sleep(400);
      for (let k = 0; k < 16; k++) { r.con('BH_STEP(3.5)'); await sleep(500); if (k % 2) await r.tick(); }
      await r.watch(15_000);
      r.m.line_away = line();
      const disp = r.probes.filter((p) => p.bx != null && p.t > p0.t).map((p) => Math.hypot(p.bx - p0.bx, p.bz - p0.bz));
      r.m.max_moved = +Math.max(...disp).toFixed(1); r.m.host_away = +(at(r)?.d ?? -1).toFixed(0);
      if (call) {
        await r.act('follow', { player: NAME });
        await r.watch(15_000, (p) => p?.d < 8);
        r.m.back_d = +(at(r)?.d ?? -1).toFixed(0);
      }
    },
  };
}

async function main() {
  const c = new Cluster({ root: opt('root', path.join(WORK, 'root'))!, out: OUT, repo: REPO, log: out, memoryMax: '2500M', modDir: opt('mod') ?? undefined });
  const bail = () => { c.killNow(); process.exit(1); };
  process.on('SIGINT', bail); process.on('SIGTERM', bail);
  out(`world: ${prepareCluster(c.o, opt('seed', process.env.DST_SWEEP_SEED ?? null))}; out ${OUT}`);
  const app = new App((m) => appendFileSync(path.join(OUT, 'app.log'), `${m}\n`));
  const helpers = () => { for (const s of ['Master', 'Caves'] as Shard[]) for (const h of HELPERS) c.con(s, h); };
  try {
    await c.start(); helpers(); app.start();
    const plan = (opt('plan') ?? 'hound-flee:1').split(',').map((p) => p.split(':'));
    const from = Number(opt('from', '1'));
    const max = Math.max(...plan.map((p) => Number(p[1] ?? 1)));
    const todo: [string, number][] = [];
    for (let rep = from; rep < from + max; rep++) for (const [name, n] of plan) if (rep < from + Number(n ?? 1)) todo.push([name, rep]);
    let retries = 0;
    for (let i = 0; i < todo.length; i++) {
      const [name, rep] = todo[i];
      if (!c.alive.Master || !c.alive.Caves) { out('a shard is down: restarting'); await c.restart(); helpers(); }
      const sc = SCENES[name]; if (!sc) { out(`no scene ${name}`); continue; }
      const id = `${name}-${rep}`; c.scenario = id;
      for (const s of ['Master', 'Caves'] as Shard[]) c.con(s, 'BH_CLEAN()');
      c.con('Caves', `SW.removePlayer("${HOST}")`); c.con('Master', `SW.removePlayer("${HOST}"); SW.removePlayer("${OTHER}")`); await sleep(500);
      c.con('Master', `SW.player("${HOST}","${NAME}","wendy"); TheWorld:PushEvent("ms_setclocksegs",{day=10,dusk=4,night=2}); TheWorld:PushEvent("ms_setphase","${sc.phase ?? 'day'}"); TheWorld:PushEvent("ms_forceprecipitation",false)`);
      await waitUntil(() => app.heartbeat()?.players?.some((p) => p.userid === HOST), 10_000);
      app.prefab = sc.surv ?? 'wilson';
      const row: Record<string, unknown> = { scene: name, rep };
      let s: Session | null = null;
      try {
        s = await app.summon({ nearUserid: HOST, nearName: NAME });
        await s.waitMod('spawned', 25_000);
        const r: Run & { snap: any } = {
          c, app, s, shard: 'Master', probes: [], calls: [], m: {}, snap: s.adapter.createSnapshotComposer(),
          con(lua, shard) { c.con(shard ?? r.shard, lua); },
          async tick() { const p = await c.ask(r.shard, 'bh', 'BH_P()', 2500); if (p) r.probes.push({ ...p, at: Date.now() }); return p; },
          async watch(ms, stop) { const e = Date.now() + ms; while (Date.now() < e) { const p = await r.tick(); if (stop?.(p)) return; await sleep(400); } },
          async act(tn, args = {}, ms) { const ta = Date.now(); const res = await tool(s!, tn, args, ms); appendFileSync(path.join(OUT, `${id}.txt`), `${((ta - tr) / 1000).toFixed(1)}-${((Date.now() - tr) / 1000).toFixed(1)}s ${tn} ${JSON.stringify(args)} -> ${res}\n`); return res; },
        };
        const tr = Date.now();
        await sleep(1500);
        r.con('SW.reset()'); if (sc.hp) r.con(`SW.body().components.health:SetPercent(${sc.hp})`);
        for (const [p, n2] of sc.bag ?? []) r.con(`SW.give("${p}",${n2})`);
        await sleep(1200); await r.tick();
        await sc.run(r);
        Object.assign(row, r.m, { follow_at_end: at(r)?.follow });
        appendFileSync(path.join(OUT, `${id}.probes.jsonl`), r.probes.map((p) => JSON.stringify(p)).join('\n') + '\n');
      } catch (e) { row.err = (e as Error).message; }
      const errs = c.errors.filter((e) => e.scenario === id); if (errs.length) row.lua_errors = errs.slice(0, 3).map((e) => e.line.slice(0, 160));
      c.con('Master', `local p=SW.find("${HOST}"); if p~=nil and p.bhtask~=nil then p.bhtask:Cancel() end`);
      await s?.stop();
      appendFileSync(path.join(OUT, 'rows.jsonl'), JSON.stringify(row) + '\n');
      out(JSON.stringify(row));
      // A busy machine can miss the summon window: that is no result, so once more.
      if (row.err && retries < 2) { retries++; i--; await sleep(20_000); } else retries = 0;
      await sleep(1200);
    }
  } finally {
    app.stop();
    await c.stop(false).catch(() => undefined);
    out('cluster stopped');
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
