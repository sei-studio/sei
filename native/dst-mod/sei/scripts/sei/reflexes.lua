-- scripts/sei/reflexes.lua: the body's survival habits (mod 0.3.0).
--
-- Everything a DST player does without thinking, run at frame rate by the
-- behaviour tree (brains/seibrain.lua) so it never waits on the LLM:
--
--   light     in the dark: hold a light you carry, craft a torch when you
--             can, walk to a light you can see, or build a campfire; keep
--             held lights and nearby fires awake (see the light section)
--   fire      at dusk/night, feed a nearby fire that is running low
--   torch     put the torch away in daylight (it burns fuel for nothing)
--   gear      before a fight, hold the best weapon and wear armor you carry
--   defend    a monster going for a player you are with is your fight too
--             (hostile, or it actually hit them; never shadow creatures)
--   eat       pick food that does not hurt you, soonest-to-spoil first
--   heal      patch yourself up when hurt and nothing is attacking
--   warm      when freezing, walk to a fire you can see
--
-- Each habit reports what it did through sei/events.lua (kind "survival"),
-- so the external brain can mention it. Only "defend" is meant to wake the
-- brain; the rest are notes it reads in the next snapshot.

local Events = require("sei/events")
local Survivors = require("sei/survivors")
local Bag = require("sei/bag")
local Util = require("sei/util")

local Reflexes = {}

local EXCLUDE = { "INLIMBO", "NOCLICK", "CLASSIFIED", "FX" }
-- Items that light the holder. The torch carries the "lighter" tag; the
-- others are matched by prefab.
local LIGHT_ITEMS = { torch = true, lantern = true, minerhat = true }
-- Fuel the fire habit prefers, most burn time per item first. Grass and
-- twigs are torch material, so they are fed only from a surplus.
local GOOD_FUEL = { "log", "charcoal", "boards", "pinecone", "twiggy_nut", "acorn", "rottenegg", "spoiled_food", "manure", "poop" }
local TORCH_SPARE = 2
local FIRE_LOW_PCT = 0.35
local DEFEND_RADIUS = 12
-- A non-hostile creature counts as a threat once it hit a player this recently.
local DEFEND_RECENT_S = 6
local HEAL_PCT = 0.4
local HEAL_SAFE_DIST = 10

-- ── small helpers ───────────────────────────────────────────────────────────

local function inv(inst) return inst.components.inventory end

local function hands(inst)
    local i = inv(inst)
    return i ~= nil and i:GetEquippedItem(EQUIPSLOTS.HANDS) or nil
end

local function countOf(inst, prefab)
    local i = inv(inst)
    if i == nil then return 0 end
    local _, n = i:Has(prefab, 1)
    return n or 0
end

local function isLightItem(item)
    if item == nil then return false end
    if item:HasTag("lighter") and item.components.fueled ~= nil then return true end
    return LIGHT_ITEMS[item.prefab] == true
end

local function hasFuelLeft(item)
    return item.components.fueled == nil or not item.components.fueled:IsEmpty()
end

--- Is the body holding (or wearing) something that lights it?
function Reflexes.HoldsLight(inst)
    local i = inv(inst)
    if i == nil then return false end
    for _, slot in pairs({ EQUIPSLOTS.HANDS, EQUIPSLOTS.HEAD }) do
        local it = i:GetEquippedItem(slot)
        if it ~= nil and isLightItem(it) and hasFuelLeft(it) then return true end
    end
    return false
end

local function nearest(inst, radius, pred, musttags)
    local x, y, z = inst.Transform:GetWorldPosition()
    local ents = TheSim:FindEntities(x, y, z, radius, musttags, EXCLUDE)
    local best, bestd = nil, math.huge
    for _, v in ipairs(ents) do
        if v ~= inst and pred(v) then
            local d = Util.DistXZ(inst, v)
            if d < bestd then best, bestd = v, d end
        end
    end
    return best, bestd
end

local function isBurningFire(v)
    return v:HasTag("campfire") and v.components.burnable ~= nil and v.components.burnable:IsBurning()
end

--- The nearest burning campfire/firepit within radius, and its distance.
function Reflexes.BurningFire(inst, radius)
    return nearest(inst, radius, isBurningFire, { "campfire" })
end

-- Night (not a full moon) or a cave: Charlie's hours.
local function dark()
    if TheWorld:HasTag("cave") then return true end
    return TheWorld.state.phase == "night" and not TheWorld.state.isfullmoon
end
Reflexes.IsDark = dark

-- ── recipes and placement ───────────────────────────────────────────────────

local function canMake(inst, name)
    local b = inst.components.builder
    local recipe = GetValidRecipe ~= nil and GetValidRecipe(name) or nil
    if b == nil or recipe == nil then return nil end
    if not b:KnowsRecipe(recipe) or not b:HasIngredients(recipe) then return nil end
    return recipe
end

--- A deployable spot for `recipe` near the body (or `around`): tries rings of
--- increasing radius so a campfire is not dropped into a tree or the ocean.
function Reflexes.PlacementPoint(inst, recipe, around, minR, maxR)
    local cx, _, cz = (around or inst).Transform:GetWorldPosition()
    local map = TheWorld.Map
    local r = minR or 2
    local rmax = maxR or 6
    while r <= rmax do
        local steps = 8
        local off = math.random() * 2 * math.pi
        for k = 0, steps - 1 do
            local ang = off + k * 2 * math.pi / steps
            local pt = Vector3(cx + r * math.cos(ang), 0, cz + r * math.sin(ang))
            local ok
            if map.CanDeployRecipeAtPoint ~= nil then
                local good, res = pcall(function() return map:CanDeployRecipeAtPoint(pt, recipe, 0, inst) end)
                ok = good and res and true or false
            else
                ok = map:IsPassableAtPoint(pt.x, 0, pt.z)
            end
            if ok then return pt end
        end
        r = r + 1
    end
    return nil
end

local function buildAction(inst, recipe, pt, onok)
    local b = BufferedAction(inst, nil, ACTIONS.BUILD, nil, pt or inst:GetPosition(), recipe.name, recipe.build_distance)
    if onok ~= nil then b:AddSuccessAction(onok) end
    return b
end

-- ── what the LLM equipped ───────────────────────────────────────────────────
--
-- An explicit equip command holds that item: the habits (stow the torch,
-- gear up, tools) leave it where it is until the LLM equips something else,
-- the item leaves the slot, or the body is in the dark with no light (the
-- one emergency allowed to override it, Reflexes.LightAction).

--- Record an item the equip command put on the body.
function Reflexes.Hold(inst, item)
    local s = inst.sei
    local eq = item ~= nil and item.components.equippable or nil
    if s == nil or eq == nil then return end
    s.hold = s.hold or {}
    s.hold[eq.equipslot] = item
end

--- The item the LLM put in `slot`, while it is still there; nil otherwise.
function Reflexes.CommandHeld(inst, slot)
    local s = inst.sei
    if s == nil or s.hold == nil then return nil end
    local it = s.hold[slot]
    if it == nil then return nil end
    local i = inv(inst)
    if i ~= nil and it:IsValid() and i:GetEquippedItem(slot) == it then return it end
    s.hold[slot] = nil
    return nil
end

-- ── light ───────────────────────────────────────────────────────────────────
--
-- One test decides "am I lit" for every habit (light, tools, gear):
-- Reflexes.LitByOthers, the engine's own light level at the body's feet
-- (TheSim:GetLightAtPoint, the value the Grue checks) with the body's held
-- lights switched off for the reading, plus hysteresis so a body standing
-- at the edge of a fire does not flip between "lit" and "dark" (and the
-- torch and the axe between hands) every tick.
--
-- Entities sleep when no real player is near, and a sleeping light lights
-- nothing (measured headless 260926: a campfire beside the body, and a torch
-- in its hand, both read 0 while asleep). Setting SetCanSleep(false) on an
-- entity that is already asleep does not wake it; setting it in the frame
-- the entity is spawned does. So:
--   - held lights: the "equip" listener (Reflexes.Attach) keeps the light
--     entities of what the body just equipped awake, in the same frame;
--   - fires: Reflexes.KeepFiresAwake respawns the fire FX of a burning fire
--     near the body whose light is asleep, awake, and lets it sleep again
--     once the body leaves or day comes.
-- Near the host everything is awake already and none of this does anything.

-- Light level thresholds, on the scale of LightWatcher (player_common.lua:
-- in light above .075, dark below .05). A light counts once it gives
-- LIT_ENTER at the body's feet and keeps counting until it drops under
-- LIT_STAY.
local LIT_ENTER = 0.2
local LIT_STAY = 0.1
-- Past this fraction of dusk the body gets its light ready.
local DUSK_PREP_AT = 0.4
-- How long a held light may leave the watcher saying "dark" before the
-- habit stops trusting it and goes to a fire.
local HELD_LIGHT_GRACE_S = 4
-- Fires within this range are kept awake at dusk/night; they sleep again
-- past FIRE_RELEASE_DIST.
local FIRE_WAKE_DIST = 24
local FIRE_RELEASE_DIST = 32

-- The light entities an equipped item carries: a torch's flame FX and their
-- light children (torchfire_common.lua), a lantern's or miner hat's _light.
local function itemLights(item)
    local out = {}
    if item == nil then return out end
    if item.fires ~= nil then
        for _, fx in ipairs(item.fires) do
            out[#out + 1] = fx
            if fx._light ~= nil then out[#out + 1] = fx._light end
        end
    end
    if item._light ~= nil then out[#out + 1] = item._light end
    return out
end

local function equippedItems(inst)
    local i = inv(inst)
    local out = {}
    if i == nil then return out end
    for _, it in pairs(i.equipslots) do out[#out + 1] = it end
    return out
end

--- Keep the light entities of an item the body just equipped awake. Must
--- run in the frame they were spawned (the "equip" event).
function Reflexes.WakeItemLights(item)
    for _, e in ipairs(itemLights(item)) do
        if e:IsValid() then e.entity:SetCanSleep(false) end
    end
end

--- Hook the body's equip event. Called once at spawn (companion.lua).
function Reflexes.Attach(inst)
    inst:ListenForEvent("equip", function(_, data)
        if data ~= nil and data.item ~= nil then Reflexes.WakeItemLights(data.item) end
    end)
end

local function fireLights(fire)
    local out = {}
    local b = fire.components.burnable
    if b == nil or b.fxchildren == nil then return out end
    for _, fx in ipairs(b.fxchildren) do
        out[#out + 1] = fx
        if fx.components.firefx ~= nil and fx.components.firefx.light ~= nil then
            out[#out + 1] = fx.components.firefx.light
        end
    end
    return out
end

local function fireLightAsleep(fire)
    for _, e in ipairs(fireLights(fire)) do
        if e:IsValid() and e.Light ~= nil and not e.entity:IsAwake() then return true end
    end
    return false
end

local function releaseFire(fire)
    if fire:IsValid() then
        for _, e in ipairs(fireLights(fire)) do
            if e:IsValid() then e.entity:SetCanSleep(true) end
        end
    end
end

--- Every brain tick: wake the burning fires near the body whose light is
--- asleep (dusk, night, caves, or the body freezing: the heat comes from
--- the same flame), let go of the ones it left behind.
function Reflexes.KeepFiresAwake(inst)
    local s = inst.sei
    if s == nil then return end
    s.wokeFires = s.wokeFires or {}
    local wanted = TheWorld:HasTag("cave") or TheWorld.state.phase ~= "day" or inst:IsFreezing()
    for fire in pairs(s.wokeFires) do
        if not fire:IsValid() or not isBurningFire(fire) or not wanted or Util.DistXZ(inst, fire) > FIRE_RELEASE_DIST then
            releaseFire(fire)
            s.wokeFires[fire] = nil
        end
    end
    if not wanted then return end
    local x, y, z = inst.Transform:GetWorldPosition()
    for _, v in ipairs(TheSim:FindEntities(x, y, z, FIRE_WAKE_DIST, { "campfire" }, EXCLUDE)) do
        if isBurningFire(v) and fireLightAsleep(v) then
            -- Respawn the flame (same level) and keep the new one awake in
            -- the frame it exists. The old one is asleep and would only be
            -- removed after its extinguish animation, which never plays.
            local old = {}
            for _, fx in ipairs(v.components.burnable.fxchildren or {}) do old[#old + 1] = fx end
            v.components.burnable:SpawnFX(true)
            for _, fx in ipairs(old) do
                if fx:IsValid() then fx:Remove() end
            end
            for _, e in ipairs(fireLights(v)) do e.entity:SetCanSleep(false) end
            s.wokeFires[v] = true
        end
    end
end

--- Let every fire this body kept awake sleep again (despawn, brain stop).
function Reflexes.ReleaseFires(inst)
    local s = inst ~= nil and inst.sei or nil
    if s == nil or s.wokeFires == nil then return end
    for fire in pairs(s.wokeFires) do releaseFire(fire) end
    s.wokeFires = {}
end

--- The engine light level at the body's feet from everything but its own
--- held lights.
function Reflexes.LightFromOthers(inst)
    local off = {}
    for _, it in ipairs(equippedItems(inst)) do
        for _, e in ipairs(itemLights(it)) do
            if e:IsValid() and e.Light ~= nil and e.Light:IsEnabled() then
                e.Light:Enable(false)
                off[#off + 1] = e
            end
        end
    end
    local x, y, z = inst.Transform:GetWorldPosition()
    local ok, v = pcall(function() return TheSim:GetLightAtPoint(x, y, z) end)
    for _, e in ipairs(off) do e.Light:Enable(true) end
    return ok and type(v) == "number" and v or 0
end

--- Is the body lit by something other than what it holds? The one "am I
--- lit" test for every habit, with hysteresis (LIT_ENTER / LIT_STAY).
--- Cached per frame.
function Reflexes.LitByOthers(inst)
    local s = inst.sei
    if s == nil then return Reflexes.LightFromOthers(inst) >= LIT_ENTER end
    local now = GetTime()
    if s.litAt == now then return s.lit == true end
    local v = Reflexes.LightFromOthers(inst)
    s.lit = v >= (s.lit and LIT_STAY or LIT_ENTER)
    s.litAt = now
    return s.lit
end

--- Holding a light at night, and the game still says the body is dark
--- after HELD_LIGHT_GRACE_S: the light is not doing its job (asleep, or
--- something vanilla does not expect); the light habit then goes to a fire.
function Reflexes.HeldLightFailing(inst)
    local s = inst.sei
    if s == nil then return false end
    if not dark() or not Reflexes.HoldsLight(inst) then
        s.heldLightAt = nil
        return false
    end
    local now = GetTime()
    s.heldLightAt = s.heldLightAt or now
    if now - s.heldLightAt <= HELD_LIGHT_GRACE_S then return false end
    return inst.LightWatcher ~= nil and not inst.LightWatcher:IsInLight()
end

--- Does the body need light right now? Night (not a full moon) or a cave,
--- not lit by anything else, and not holding a light that works.
function Reflexes.NeedsLight(inst)
    if not dark() then return false end
    if Reflexes.LitByOthers(inst) then return false end
    if Reflexes.HoldsLight(inst) then return Reflexes.HeldLightFailing(inst) end
    return true
end

--- Does the light habit still have to wait before its next try? A wait set
--- while she was lit only spaces out the checks that find nothing to do. Once
--- a job takes her out of the light it would hold her own torch back for up
--- to a second, and in that second the walk back to the light won: she
--- stepped out, turned round, and never got to the job, with two torches in
--- the bag (DST nightly 261226: about 60 s at the edge of the player's
--- light). Without a job the wait stands: following the player back into
--- their light is what saves her torches.
function Reflexes.LightWaits(inst, now, onJob)
    local s = inst.sei
    if s.lightNext == nil or now >= s.lightNext then return false end
    return not (onJob and s.lightIdle and Reflexes.NeedsLight(inst))
end

--- The nearest awake, burning light that is not the body's own, within
--- radius: where the seek-light node walks. A player's ghost glows but
--- lights nobody: standing beside one at night kept the seek-light node
--- succeeding forever (no torch made, every order starved).
function Reflexes.NearestLight(inst, radius)
    local x, y, z = inst.Transform:GetWorldPosition()
    local best, bestd = nil, math.huge
    for _, v in ipairs(TheSim:FindEntities(x, y, z, radius, { "lightsource" }, { "playerghost" })) do
        local own = v == inst or v.entity:GetParent() == inst
        if not own and v.Light ~= nil and v.Light:IsEnabled() and v.entity:IsAwake() then
            local d = Util.DistXZ(inst, v)
            if d < bestd then best, bestd = v, d end
        end
    end
    return best, bestd
end

local function carriedLight(i)
    return i:FindItem(function(it) return isLightItem(it) and hasFuelLeft(it) and it.components.equippable ~= nil end)
end

-- What a torch needs (recipe: 2 cutgrass + 2 twigs) and where each comes from.
local TORCH_MAKINGS = { cutgrass = 2, twigs = 2 }
-- How far the light habit goes for them on its own (0.3.2). Charlie hits
-- 5-10 s after dark and every 5-11 s after (components/grue.lua), two hits
-- kill most survivors, and one LLM turn takes 4-6 s, so a body summoned (or
-- respawned) into the dark with an empty bag died before the brain's gather
-- landed. A few steps is what fits inside that clock.
local MAKINGS_RADIUS = 12

--- The nearest loose item or pickable plant that gives a torch ingredient
--- she is still short of, within MAKINGS_RADIUS, as a PICKUP/PICK action.
local function makingsAction(inst)
    local x, y, z = inst.Transform:GetWorldPosition()
    local short = {}
    local any = false
    for prefab, n in pairs(TORCH_MAKINGS) do
        if countOf(inst, prefab) < n then short[prefab] = true; any = true end
    end
    if not any then return nil end
    local best, bestd, act = nil, math.huge, nil
    for _, v in ipairs(TheSim:FindEntities(x, y, z, MAKINGS_RADIUS, nil, EXCLUDE)) do
        local a = nil
        local ii = v.components.inventoryitem
        if short[v.prefab] and ii ~= nil and ii.canbepickedup and ii:GetGrandOwner() == nil then
            a = ACTIONS.PICKUP
        elseif v:HasTag("pickable") and v.components.pickable ~= nil and short[v.components.pickable.product] then
            a = ACTIONS.PICK
        end
        if a ~= nil then
            local d = Util.DistXZ(inst, v)
            if d < bestd then best, bestd, act = v, d, a end
        end
    end
    if best == nil then return nil end
    local b = BufferedAction(inst, best, act)
    local what = act == ACTIONS.PICK and best.components.pickable.product or best.prefab
    b:AddSuccessAction(function()
        Events.Post("survival", { what = "light", did = "picked", item = what })
    end)
    return b
end

--- The light habit's next step, or nil when it has nothing to do (the brain
--- then falls through to the seek-light node, which walks to a light it can
--- see). Order: equip a carried light, craft a torch, (walk to a light),
--- build a campfire, pick the torch makings within a few steps (0.3.2; the
--- second return value is true for that pick, so the caller retries at once
--- and crafts the torch the moment the bag has them). Only runs when
--- NeedsLight: dark with no light is the one case allowed to replace what
--- the LLM put in the body's hands.
function Reflexes.LightAction(inst, seeDist)
    local i = inv(inst)
    if i == nil then return nil end
    -- A held light that is not doing its job: skip straight to a fire.
    local holding = Reflexes.HoldsLight(inst)
    local carried = not holding and carriedLight(i) or nil
    if carried ~= nil then
        if i:Equip(carried) then
            Events.Post("survival", { what = "light", did = "equipped", item = carried.prefab })
        end
        return nil
    end
    local torch = not holding and canMake(inst, "torch") or nil
    if torch ~= nil then
        return buildAction(inst, torch, nil, function()
            -- Equip at once: the next brain tick would, but a tick is time.
            local made = carriedLight(i)
            if made ~= nil then i:Equip(made) end
            Events.Post("survival", { what = "light", did = "crafted", item = "torch" })
        end)
    end
    if Reflexes.NearestLight(inst, seeDist) ~= nil then return nil end
    local fire = canMake(inst, "campfire") or canMake(inst, "firepit")
    if fire ~= nil then
        local pt = Reflexes.PlacementPoint(inst, fire, nil, 1.5, 4)
        if pt ~= nil then
            return buildAction(inst, fire, pt, function()
                Events.Post("survival", { what = "light", did = "built", item = fire.name })
            end)
        end
    end
    if holding then return nil end
    local pick = makingsAction(inst)
    if pick ~= nil then return pick, true end
    return nil
end

--- Late in dusk, get the night's light ready while there is still time: a
--- torch in the bag if none is carried, else (no torch possible, no fire in
--- sight) a campfire. Nothing when a light is already carried or a fire
--- burns within seeDist. Returns an action or nil.
function Reflexes.DuskPrep(inst, seeDist)
    if TheWorld:HasTag("cave") or TheWorld.state.phase ~= "dusk" or TheWorld.state.isfullmoon then return nil end
    if (TheWorld.state.timeinphase or 0) < DUSK_PREP_AT then return nil end
    local i = inv(inst)
    if i == nil or Reflexes.HoldsLight(inst) or carriedLight(i) ~= nil then return nil end
    local torch = canMake(inst, "torch")
    if torch ~= nil then
        return buildAction(inst, torch, nil, function()
            Events.Post("survival", { what = "light", did = "prepared", item = "torch" })
        end)
    end
    if Reflexes.NearestLight(inst, seeDist) ~= nil then return nil end
    local fire = canMake(inst, "campfire") or canMake(inst, "firepit")
    if fire ~= nil then
        local pt = Reflexes.PlacementPoint(inst, fire, nil, 1.5, 4)
        if pt ~= nil then
            return buildAction(inst, fire, pt, function()
                Events.Post("survival", { what = "light", did = "built", item = fire.name })
            end)
        end
    end
    return nil
end

-- In the dark: how close to a burning fire whose light reaches her
-- (Reflexes.LitByOthers; she stands 5 or 6 from it when the player sits
-- there), and how long, before the torch goes back in the bag. A job on the
-- edge of the light would otherwise take it out and put it away at every
-- step.
local STOW_FIRE_DIST = 10
local STOW_FIRE_S = 2

--- In the light of a fire for a moment now, with no fight on? A player's torch
--- does not count: it walks off with them.
local function settledByFire(inst)
    local s, c = inst.sei, inst.components.combat
    if s == nil then return false end
    if (c ~= nil and c.target ~= nil) or Reflexes.BurningFire(inst, STOW_FIRE_DIST) == nil or not Reflexes.LitByOthers(inst) then
        s.byFireAt = nil
        return false
    end
    s.byFireAt = s.byFireAt or GetTime()
    return GetTime() - s.byFireAt >= STOW_FIRE_S
end

--- Put a torch away while it is not needed (day, dusk, a full-moon night, and
--- in the dark beside a fire). Crafting auto-equips into an empty hand, so this
--- also stows the torch the dusk habit makes. A torch the LLM equipped stays.
--- Called from the brain tick.
function Reflexes.StowTorch(inst)
    if dark() and not settledByFire(inst) then return end
    local h = hands(inst)
    if h == nil or not h:HasTag("lighter") then return end
    if Reflexes.CommandHeld(inst, EQUIPSLOTS.HANDS) ~= nil then return end
    local i = inv(inst)
    local item = i:Unequip(EQUIPSLOTS.HANDS)
    if item ~= nil then
        i:GiveItem(item)
        Events.Post("survival", { what = "light", did = "stowed", item = item.prefab })
    end
end

-- ── fire tending ────────────────────────────────────────────────────────────

local function pickFuel(inst, fire)
    local i = inv(inst)
    local fueled = fire.components.fueled
    for _, prefab in ipairs(GOOD_FUEL) do
        local it = i:FindItem(function(x) return x.prefab == prefab and fueled:CanAcceptFuelItem(x) end)
        if it ~= nil then return it end
    end
    for _, prefab in ipairs({ "cutgrass", "twigs" }) do
        if countOf(inst, prefab) > TORCH_SPARE then
            local it = i:FindItem(function(x) return x.prefab == prefab and fueled:CanAcceptFuelItem(x) end)
            if it ~= nil then return it end
        end
    end
    return nil
end

--- Feed a nearby fire that is running low, at dusk or night.
function Reflexes.FuelAction(inst, radius)
    local phase = TheWorld.state.phase
    if phase ~= "night" and phase ~= "dusk" then return nil end
    local fire = nearest(inst, radius, function(v)
        return isBurningFire(v) and v.components.fueled ~= nil and v.components.fueled:GetPercent() < FIRE_LOW_PCT
    end, { "campfire" })
    if fire == nil then return nil end
    local fuel = pickFuel(inst, fire)
    if fuel == nil then return nil end
    local b = BufferedAction(inst, fire, ACTIONS.ADDFUEL, fuel)
    local name = fuel.prefab
    b:AddSuccessAction(function()
        Events.Post("survival", { what = "fuel", item = name, fire = fire.prefab,
            pct = Util.Round1(fire.components.fueled ~= nil and fire.components.fueled:GetPercent() or 0) })
    end)
    return b
end

-- ── gear ────────────────────────────────────────────────────────────────────

local function damageOf(item, inst, target)
    if item == nil or item.components.weapon == nil then return 0 end
    local ok, d = pcall(function() return item.components.weapon:GetDamage(inst, target) end)
    if ok and type(d) == "number" then return d end
    return 0
end

local function armorValue(item)
    if item == nil or item.components.armor == nil then return 0 end
    return item.components.armor.absorb_percent or 0
end

--- Hold the best weapon and wear armor before a fight. Keeps a torch in hand
--- in the dark (the dark kills faster than any spider), and anything the LLM
--- equipped. Returns what changed.
function Reflexes.GearUp(inst, target)
    local i = inv(inst)
    if i == nil then return nil end
    local changed = {}
    local h = hands(inst)
    local keepTorch = h ~= nil and isLightItem(h) and dark() and not Reflexes.LitByOthers(inst)
    if not keepTorch and Reflexes.CommandHeld(inst, EQUIPSLOTS.HANDS) == nil then
        local best, bestd = nil, damageOf(h, inst, target)
        for _, it in ipairs(Bag.Items(inst)) do
            if it.components.weapon ~= nil and it.components.equippable ~= nil and not it:HasTag("projectile")
                and not isLightItem(it) and it.components.equippable.equipslot == EQUIPSLOTS.HANDS then
                local d = damageOf(it, inst, target)
                if d > bestd + 1 then best, bestd = it, d end
            end
        end
        if best ~= nil and i:Equip(best) then changed[#changed + 1] = best.prefab end
    end
    for _, slot in ipairs({ EQUIPSLOTS.BODY, EQUIPSLOTS.HEAD }) do
        local worn = i:GetEquippedItem(slot)
        -- Never swap out a backpack (its contents) or a hat that is not armor
        -- (warmth, light); only fill an empty slot or upgrade armor.
        if (worn == nil or worn.components.armor ~= nil) and Reflexes.CommandHeld(inst, slot) == nil then
            local best, bestv = nil, armorValue(worn)
            for _, it in ipairs(Bag.Items(inst)) do
                if it.components.armor ~= nil and it.components.equippable ~= nil and it.components.equippable.equipslot == slot then
                    local v = armorValue(it)
                    if v > bestv then best, bestv = it, v end
                end
            end
            if best ~= nil and i:Equip(best) then changed[#changed + 1] = best.prefab end
        end
    end
    if #changed > 0 then
        Events.Post("survival", { what = "equip", items = changed, target = target and target.prefab or nil })
        return changed
    end
    return nil
end

--- The best tool for a work action (CHOP, MINE, DIG, HAMMER) the body
--- carries, equipped. Returns the tool in hand, or nil and why: "dark" (the
--- torch stays in hand: dark, and nothing else lights this spot; the same
--- LitByOthers test that decides NeedsLight, so the torch and the tool
--- never trade places) or "none" (no tool for it).
function Reflexes.EquipTool(inst, action)
    local i = inv(inst)
    if i == nil or action == nil then return nil, "none" end
    local h = hands(inst)
    if h ~= nil and h.components.tool ~= nil and h.components.tool:CanDoAction(action) then return h end
    local tool = i:FindItem(function(it)
        return it.components.tool ~= nil and it.components.equippable ~= nil and it.components.tool:CanDoAction(action)
    end)
    if tool == nil then return nil, "none" end
    if dark() and not Reflexes.LitByOthers(inst) and (Reflexes.HoldsLight(inst) or carriedLight(i) ~= nil) then
        return nil, "dark"
    end
    if i:Equip(tool) then return tool end
    return nil, "none"
end

-- ── defend the player ───────────────────────────────────────────────────────

local function isPlayer(v)
    return v ~= nil and v:IsValid() and v:HasTag("player") and not v:HasTag("sei_companion")
end

-- Never defend against these: shadow creatures only exist for an insane
-- player (the body cannot see or hit them), and the rest are not real fights.
local DEFEND_EXCLUDE = { "INLIMBO", "player", "companion", "wall", "structure", "shadowcreature", "shadow",
    "notarget", "noattack", "invisible", "playerghost", "FX", "NOCLICK" }

--- Did `v` hit this player within DEFEND_RECENT_S?
local function hitPlayerRecently(v, player)
    local pc = player.components.combat
    return pc ~= nil and pc.lastattacker == v and GetTime() - (pc.lastwasattackedtime or 0) < DEFEND_RECENT_S
end

--- A creature within DEFEND_RADIUS of the body that is going for a player
--- (not us) and is a real threat: a hostile monster, or one that actually hit
--- that player in the last few seconds. A pig or bunnyman that merely
--- targets the player (a village the player angered, a guard) does not pull
--- the body into the fight until it lands a hit. Nil when there is none.
function Reflexes.ThreatToPlayer(inst)
    local x, y, z = inst.Transform:GetWorldPosition()
    local ents = TheSim:FindEntities(x, y, z, DEFEND_RADIUS, { "_combat" }, DEFEND_EXCLUDE)
    local mycombat = inst.components.combat
    local best, bestd = nil, math.huge
    for _, v in ipairs(ents) do
        local c = v.components.combat
        if c ~= nil and isPlayer(c.target) and v.components.health ~= nil and not v.components.health:IsDead()
            and (v:HasTag("hostile") or hitPlayerRecently(v, c.target))
            and (mycombat == nil or mycombat:CanTarget(v)) then
            local d = Util.DistXZ(inst, v)
            if d < bestd then best, bestd = v, d end
        end
    end
    return best
end

-- ── eating ──────────────────────────────────────────────────────────────────

local function stat(item, fn, eater)
    local ok, v = pcall(function() return item.components.edible[fn](item.components.edible, eater) end)
    if ok and type(v) == "number" then return v end
    return 0
end

--- The food the body should eat now, or nil. Skips food that costs health or
--- a lot of sanity (monster meat, durian) unless starving, and eats what will
--- spoil soonest first.
function Reflexes.ChooseFood(inst, starving)
    local i, eater = inv(inst), inst.components.eater
    if i == nil or eater == nil then return nil end
    local prefab = inst.sei and inst.sei.prefab or nil
    local s = Survivors.Get(prefab)
    local best, bestScore = nil, -math.huge
    for _, it in ipairs(Bag.Items(inst)) do
        if it.components.edible ~= nil and eater:CanEat(it) and Survivors.DietAllows(prefab, it) then
            local hunger = stat(it, "GetHunger", inst)
            local health = stat(it, "GetHealth", inst)
            local sanity = stat(it, "GetSanity", inst)
            local fresh = it.components.perishable ~= nil and it.components.perishable:GetPercent() or 1
            local okFresh = s.eatsSpoiled or fresh > 0.2
            local harmless = health >= 0 and sanity >= -10
            if (okFresh and harmless) or starving then
                local score = hunger + health * 0.5 + sanity * 0.5 - fresh * 10
                if s.souls and it:HasTag("soul") then score = score + 1000 end
                if s.needsCrockpot and it:HasTag("preparedfood") then score = score + 500 end
                if not harmless then score = score - 200 end
                if hunger <= 0 and not (s.souls and it:HasTag("soul")) then score = score - 100 end
                if score > bestScore then best, bestScore = it, score end
            end
        end
    end
    return best
end

-- ── sleeping ────────────────────────────────────────────────────────────────

--- Why she cannot sleep in `bed` right now, as the result text the LLM
--- reads; nil when she can. The game refuses inside the stategraph and only
--- says why in a speech line no one hears from this body, and it leaves
--- "never sleeps" (Wickerbottom) to the client's action picker, which this
--- body does not have (0.3.5).
function Reflexes.CannotSleep(inst, bed)
    if inst:HasTag("insomniac") then return "this survivor never sleeps: a tent or bedroll does nothing for her" end
    if bed == nil then return nil end
    local name = bed.prefab or "bed"
    if bed:HasTag("hassleeper") then return "someone is already sleeping in the " .. name end
    if bed.components.burnable ~= nil and bed.components.burnable:IsBurning() then return "the " .. name .. " is on fire" end
    local siesta = bed:HasTag("siestahut")
    if siesta ~= (TheWorld.state.isday and true or false) then
        if siesta then return "the " .. name .. " is for daytime naps only; at night use a tent or a bedroll" end
        return "it is day: a " .. name .. " only works at dusk or night"
    end
    local ok, danger = pcall(function() return inst.IsNearDanger ~= nil and inst:IsNearDanger() end)
    if ok and danger then return "cannot sleep with danger this close: deal with it or move away first" end
    local hunger = inst.components.hunger
    if hunger ~= nil and hunger.current < TUNING.CALORIES_MED then return "too hungry to sleep: eat first" end
    return nil
end

--- Is she asleep in a tent or bedroll?
function Reflexes.Asleep(inst)
    return inst.sleepingbag ~= nil
end

--- Get her out of the tent or bedroll (a command she has to act on).
function Reflexes.WakeUp(inst)
    local bag = inst.sleepingbag
    if bag ~= nil and bag.components.sleepingbag ~= nil then
        pcall(function() bag.components.sleepingbag:DoWakeUp() end)
    end
end

-- ── healing ─────────────────────────────────────────────────────────────────

--- Should the body patch itself up now? Hurt, and nothing hostile close.
function Reflexes.WantsHeal(inst, hostileNear)
    local h = inst.components.health
    if h == nil or h:IsDead() then return false end
    local pct = h:GetPercent()
    local floor = math.max(HEAL_PCT, Survivors.FleeHealthPct(inst.sei and inst.sei.prefab or nil) + 0.05)
    if pct >= floor then return false end
    return hostileNear(inst, HEAL_SAFE_DIST) == nil
end

--- The heal step: a healing item (salve, spider gland, bandage) on yourself,
--- else a food that restores real health.
function Reflexes.HealAction(inst)
    local i = inv(inst)
    if i == nil then return nil end
    local healer = i:FindItem(function(it) return it.components.healer ~= nil end)
    if healer ~= nil then
        local name = healer.prefab
        local b = BufferedAction(inst, inst, ACTIONS.HEAL, healer)
        b:AddSuccessAction(function()
            Events.Post("survival", { what = "heal", item = name,
                healthpct = Util.Round1(inst.components.health:GetPercent()) })
        end)
        return b
    end
    local eater = inst.components.eater
    local prefab = inst.sei and inst.sei.prefab or nil
    if eater == nil then return nil end
    local best, bestv = nil, 7
    for _, it in ipairs(Bag.Items(inst)) do
        if it.components.edible ~= nil and eater:CanEat(it) and Survivors.DietAllows(prefab, it) then
            local v = stat(it, "GetHealth", inst)
            if v > bestv and stat(it, "GetSanity", inst) >= -10 then best, bestv = it, v end
        end
    end
    if best == nil then return nil end
    local name = best.prefab
    local b = BufferedAction(inst, best, ACTIONS.EAT)
    b:AddSuccessAction(function()
        Events.Post("survival", { what = "heal", item = name,
            healthpct = Util.Round1(inst.components.health:GetPercent()) })
    end)
    return b
end

-- ── danger: who to run to, and can it be outrun (0.3.8) ────────────────────
--
-- The low-health retreat and the flee command used to run AWAY from the
-- threat, wherever that led, while the brain said "pulling back to you" and
-- sent goTo the player: the body ran one way, the order pointed the other,
-- and a hound (faster than any survivor) followed her both ways, biting
-- (DST nightly 261221: 4/5 hound fights in/out without a hit, ending 20-81
-- units from the player). Now both run TO the player she follows when that
-- player can help (alive, on land, within RESCUE_DIST, the threat not
-- standing in the way); beside them she dodges as before, and only heads
-- back once she is RESCUE_LEAVE away again (no flip-flop at one distance).

-- 64, not 40: fix run 3 lost 2 of 4 hound fights that started 33-45 away
-- (the fight drifted past 40, the leash let go and she ran off to 160).
local RESCUE_DIST = 64
local RESCUE_BESIDE = 5
local RESCUE_LEAVE = 12

--- How fast `e` runs (world units a second), 0 when it cannot move.
function Reflexes.RunSpeed(e)
    local l = e ~= nil and e.components ~= nil and e.components.locomotor or nil
    if l == nil then return 0 end
    local ok, v = pcall(function() return l:GetRunSpeed() end)
    if ok and type(v) == "number" then return v end
    return l.runspeed or 0
end

--- Is `threat` at least as fast as `inst`, so running cannot shake it?
function Reflexes.Outpaces(threat, inst)
    if threat == nil or inst == nil then return false end
    local mine = Reflexes.RunSpeed(inst)
    return mine > 0 and Reflexes.RunSpeed(threat) >= mine * 0.95
end

--- The player to run to while in danger, or nil (run away instead).
--- `threat` is the nearest hostile, if any.
--- The player she follows (or last followed: `sei.ally`, kept through an
--- unfollow), when they can help: alive, on land, within RESCUE_DIST. nil
--- otherwise. Fix run 5: she reached the player, unfollowed to fight, and
--- the next low-health retreat ran her 65 away from them.
function Reflexes.HelpfulLeader(inst)
    local sei = inst.sei
    local f = sei ~= nil and sei.follow or nil
    if f == nil and sei ~= nil and sei.ally ~= nil then
        if sei.ally:IsValid() and sei.ally:HasTag("player") then f = sei.ally else sei.ally = nil end
    end
    if f == nil or not f:IsValid() or f == inst or f:IsInLimbo() or f:HasTag("playerghost") then return nil end
    if f.components.health ~= nil and f.components.health:IsDead() then return nil end
    if f.GetCurrentPlatform ~= nil and f:GetCurrentPlatform() ~= nil then return nil end
    if inst:GetDistanceSqToInst(f) > RESCUE_DIST * RESCUE_DIST then return nil end
    return f
end

function Reflexes.RescueLeader(inst, threat)
    local sei = inst.sei
    local f = Reflexes.HelpfulLeader(inst)
    if f == nil then return nil end
    local d = math.sqrt(inst:GetDistanceSqToInst(f))
    if d <= RESCUE_BESIDE then sei.rescueBeside = true end
    if d > RESCUE_DIST or d <= (sei.rescueBeside and RESCUE_LEAVE or RESCUE_BESIDE) then return nil end
    -- A threat standing between her and the player: that way runs into it.
    -- Not for one that outruns her: it is on her whichever way she runs
    -- (3 hounds kept her running away from the player for 140 units, T767
    -- fix run 1), so the player is still the place to go.
    if threat ~= nil and threat:IsValid() and not Reflexes.Outpaces(threat, inst) then
        local bx, _, bz = inst.Transform:GetWorldPosition()
        local lx, _, lz = f.Transform:GetWorldPosition()
        local hx, _, hz = threat.Transform:GetWorldPosition()
        local hd = math.sqrt((hx - bx) ^ 2 + (hz - bz) ^ 2)
        if hd > 0 and hd < d then
            local dot = ((lx - bx) * (hx - bx) + (lz - bz) * (hz - bz)) / (d * hd)
            if dot > 0.8 then return nil, f end
        end
    end
    return f
end

-- Closer than this to the monster in the way she runs straight from it: with a
-- spider 5 behind her the turn let it catch up and bite.
local ROUND_MIN = 8
local ROUND_STEP = 6

--- A slower monster stands between her and the player she would run to
--- (RescueLeader): the next step of the way round it, as x, z, or nil. Without
--- it she stood off 40 away for good, hurt, turning back at each step toward
--- the player with three idle spiders in between (behave.ts spider3-walk).
function Reflexes.WayRound(inst, threat)
    local free, f = Reflexes.RescueLeader(inst, threat)
    if free ~= nil or f == nil then return nil end
    local bx, _, bz = inst.Transform:GetWorldPosition()
    local lx, _, lz = f.Transform:GetWorldPosition()
    local hx, _, hz = threat.Transform:GetWorldPosition()
    local ux, uz = hx - bx, hz - bz
    local hd = math.sqrt(ux * ux + uz * uz)
    if hd < ROUND_MIN then return nil end
    ux, uz = ux / hd, uz / hd
    -- Sideways, on the player's side of it, and a little outward; the other
    -- side when that is water.
    local side = ux * (lz - bz) - uz * (lx - bx) >= 0 and 1 or -1
    for _, k in ipairs({ side, -side }) do
        local x, z = bx + ROUND_STEP * (-uz * k - 0.3 * ux), bz + ROUND_STEP * (ux * k - 0.3 * uz)
        if TheWorld.Map:IsPassableAtPoint(x, 0, z) then return x, z end
    end
    return nil
end

-- A fight with something that is after HER and outruns her pulls her
-- toward the player she follows: past LEASH_FAR she breaks off and runs to them (the monster
-- follows her, so the fight carries on beside them), and fights again once
-- within LEASH_NEAR. ChaseAndAttack alone chased a hound around the map, up
-- to 120 units from the player (T767 fix run 1). A hunt she was sent on (the
-- target is not after her) is never pulled back.
local LEASH_FAR = 12
local LEASH_NEAR = 5
-- Armed and above this share of health, she fights where she is: the leash
-- broke off spear fights she was winning (review hound_far: kills took
-- 7-16 s on the branch against 3-4 s on dev).
local LEASH_ARMED_HP = 0.5

local function armedAndWell(inst)
    local inv = inst.components.inventory
    local hand = inv ~= nil and inv:GetEquippedItem(EQUIPSLOTS.HANDS) or nil
    -- A torch hits for half of what a spear does: nothing to trade blows with.
    if hand == nil or hand.components.weapon == nil or isLightItem(hand) then return false end
    local h = inst.components.health
    return h == nil or h:GetPercent() > LEASH_ARMED_HP
end

-- Any other fight she was not sent into ends up beside the player as well once
-- they are this far away: the distance at which she would walk after them
-- anyway (seibrain's FOLLOW_MAX). Without it one of five spiders kept her
-- while the player walked on (review of T814).
local LEASH_FOLLOW = 14
-- On the spot for this long on the way: water in between. (Not "no nearer":
-- a player who walks on is not getting nearer either.) She fights where she is for a
-- while, except from LEASH_CATCHUP on, where the catch-up (sei/leader.lua)
-- brings her over.
local LEASH_STUCK_S = 4
local LEASH_OFF_S = 15
local LEASH_CATCHUP = 30

--- The player to fight beside, or nil (fight where she is).
function Reflexes.FightLeash(inst)
    local sei = inst.sei
    if sei == nil then return nil end
    local c = inst.components.combat
    local t = c ~= nil and c.target or nil
    local ordered = sei.cmd ~= nil and sei.cmd.kind == "attack"
    local f, far = nil, LEASH_FAR
    if t ~= nil and t:IsValid() and not t:HasTag("player") and t.components.combat ~= nil then
        if t.components.combat.target == inst and Reflexes.Outpaces(t, inst) then
            if not armedAndWell(inst) then f = Reflexes.HelpfulLeader(inst) end
            -- Told to wait somewhere: one enemy she fights there.
            if f ~= nil and sei.follow == nil and not ordered and select(2, Reflexes.Pursuer(inst)) <= 1 then f = nil end
        elseif not ordered and sei.follow ~= nil and Reflexes.HelpfulLeader(inst) == sei.follow then
            f, far = sei.follow, LEASH_FOLLOW
        end
    end
    if f == nil then
        sei.leashing = nil
        return nil
    end
    local d, now = math.sqrt(inst:GetDistanceSqToInst(f)), GetTime()
    if not sei.leashing and d > far and now >= (sei.leashOff or 0) then
        sei.leashing, sei.leashX, sei.leashAt = true, nil, now
    end
    local x, _, z = inst.Transform:GetWorldPosition()
    if sei.leashing and (sei.leashX == nil or (x - sei.leashX) ^ 2 + (z - sei.leashZ) ^ 2 > 4) then
        sei.leashX, sei.leashZ, sei.leashAt = x, z, now
    end
    if sei.leashing and d < LEASH_CATCHUP and now - sei.leashAt > LEASH_STUCK_S then
        sei.leashing, sei.leashOff = nil, now + LEASH_OFF_S
    end
    if sei.leashing and d <= LEASH_NEAR then sei.leashing = nil end
    return sei.leashing and f or nil
end

-- ── a fight she cannot run from (0.3.9) ────────────────────────────────────
--
-- Beside the player, with something on her that outruns her, there is
-- nowhere left to run to. Running from it anyway took her in circles that
-- neither lost it nor hurt it: away, back to the player, away again, 0 of 10
-- unarmed hound fights won (DST nightly 261226). So there she stays and
-- fights, stepping out of its bite and hitting back in between, whether the
-- fight came from an order, from being hit, or from a flee that has reached
-- the player. Slower monsters (spiders) are still run from: that works. They
-- count all the same: a hound among five spiders is a pack.
-- So is a pack: while one bites she cannot step out of the next one's bite,
-- and standing among three hounds killed her in 6 fights of 7 where running
-- from them did in 6 of 12 (behave.ts hound3-flee, 261227).
local STAND_MAX = 2
local STAND_MAX_HURT = 1
-- And so is anything her fists would take minutes to bring down: a tallbird
-- (400), a varg, a bearger. A hound has 150.
local STAND_FOE_HP = 300

-- How long after its last hit or target on her a monster still counts as
-- after her (a hound drops its target for a moment in one bite of three).
local PURSUE_S = 4
local PURSUE_DIST = 14
-- From the start of a bite to the moment it lands (SGhound: frame 16).
local BITE_S = 0.55
local BITE_REACH = 5.5
-- Her own punch lands on frame 8: one about to land is finished first.
local PUNCH_S = 8 * FRAMES
local PUNCH_REST_S = 0.12

local function lives(v)
    return v ~= nil and v:IsValid() and not v:IsInLimbo() and v.components.combat ~= nil
        and v.components.health ~= nil and not v.components.health:IsDead()
end

--- Is monster `v` after her, and is it after her or `leader`: going for them
--- now, or a few seconds ago?
local function after(inst, v, leader)
    local s, now = inst.sei, GetTime()
    s.pursuers, s.pack = s.pursuers or {}, s.pack or {}
    local t = v.components.combat.target
    if t == inst then s.pursuers[v] = now end
    if t ~= nil and (t == inst or t == leader) then s.pack[v] = now end
    local function lately(seen) return seen[v] ~= nil and now - seen[v] < PURSUE_S end
    return t == inst or (t == nil and lately(s.pursuers)), lately(s.pack)
end

-- Shadow creatures are after an insane player and nobody else can touch them.
local NOT_PURSUERS = { "INLIMBO", "player", "companion", "shadowcreature" }

--- The nearest monster after her that outruns her, or nil, and how many
--- monsters of any speed are after her or the player she is with (a big one
--- counts as a pack). The one biting that player this moment is on her in the
--- next; what is after somebody else is not hers to count.
function Reflexes.Pursuer(inst)
    if inst.sei == nil then return nil, 0 end
    for _, seen in ipairs({ inst.sei.pursuers or {}, inst.sei.pack or {} }) do
        for v in pairs(seen) do
            if not lives(v) then seen[v] = nil end
        end
    end
    local leader = Reflexes.HelpfulLeader(inst)
    local x, y, z = inst.Transform:GetWorldPosition()
    local best, bestd, n = nil, math.huge, 0
    for _, v in ipairs(TheSim:FindEntities(x, y, z, PURSUE_DIST, { "_combat", "hostile" }, NOT_PURSUERS)) do
        if lives(v) then
            local hers, near = after(inst, v, leader)
            if near then n = n + ((v.components.health.maxhealth or 0) > STAND_FOE_HP and STAND_MAX + 1 or 1) end
            local d = Util.DistXZ(inst, v)
            if hers and d < bestd and Reflexes.Outpaces(v, inst) then best, bestd = v, d end
        end
    end
    return best, n
end

--- Too hurt to fight on: below the share of health at which she retreats.
local function tooHurt(inst)
    local h = inst.components.health
    return h ~= nil and h:GetPercent() <= Survivors.FleeHealthPct(inst.sei.prefab)
end

--- The monster she would stand against beside the player rather than run
--- from, or nil: it is after her and outruns her, and at most two monsters are
--- on her and that player (one when her health is low), none of them big. Not
--- with fighting back turned off.
function Reflexes.WouldStand(inst)
    local sei = inst.sei
    if sei == nil or not sei.fight then return nil end
    local v, n = Reflexes.Pursuer(inst)
    return n <= (tooHurt(inst) and STAND_MAX_HURT or STAND_MAX) and v or nil
end

--- The same, when she is beside that player now.
function Reflexes.StandAgainst(inst)
    local f = inst.sei ~= nil and Reflexes.HelpfulLeader(inst) or nil
    if f == nil or inst:GetDistanceSqToInst(f) > RESCUE_LEAVE * RESCUE_LEAVE then return nil end
    return Reflexes.WouldStand(inst)
end

--- Is a monster within `dist` after her right now?
function Reflexes.Hunted(inst, dist)
    local x, y, z = inst.Transform:GetWorldPosition()
    for _, v in ipairs(TheSim:FindEntities(x, y, z, dist, { "_combat", "hostile" }, NOT_PURSUERS)) do
        if lives(v) and v.components.combat.target == inst then return true end
    end
    return false
end

--- More of them after her than she stands against, and she is not armed and
--- well: hitting back at one of them is standing among the others.
function Reflexes.Outnumbered(inst)
    if armedAndWell(inst) then return false end
    local _, n = Reflexes.Pursuer(inst)
    return n > STAND_MAX
end

--- What hit her just now and is still close, when it is a monster she can
--- answer: a hostile one, not a giant, that has not turned to something else.
--- Hits from before she was sent elsewhere (Reflexes.EndFight) are settled.
function Reflexes.HitBy(inst)
    local c = inst.components.combat
    local v = c ~= nil and c.lastattacker or nil
    local when = c ~= nil and c.lastwasattackedtime or 0
    if not lives(v) or GetTime() - when > PURSUE_S or when <= (inst.sei.settled or 0) or tooHurt(inst) then return nil end
    if v:HasTag("player") or v:HasTag("companion") or not v:HasTag("hostile") or v:HasTag("epic") or v:HasTag("shadowcreature") then return nil end
    local at = v.components.combat.target
    if at ~= nil and at ~= inst and not isPlayer(at) then return nil end
    if Util.DistXZ(inst, v) > PURSUE_DIST or not c:CanTarget(v) then return nil end
    return v
end

--- She lets go of whoever she was fighting. `settled`: also of what has hit
--- her so far; it takes a new hit to start again (a walk she was sent on).
function Reflexes.EndFight(inst, settled)
    local sei, c = inst.sei, inst.components.combat
    if sei == nil then return end
    sei.foe = nil
    if settled then sei.settled = GetTime() end
    if c ~= nil and c.target ~= nil then c:SetTarget(nil) end
end

--- Who she is fighting without an order: her target, or the one she had. The
--- game's own attack state clears the target after every single punch; until
--- the next brain tick put it back she stood there, up to half a second a
--- punch. The fight is over, and the target let go, when the monster has been
--- after neither her nor a player for a few seconds, or when her health calls
--- for the retreat and she does not make a stand: with the target kept she
--- turned back to it each time she had got 10 away (review of T814).
function Reflexes.Foe(inst)
    local sei, c = inst.sei, inst.components.combat
    if sei == nil or c == nil then return nil end
    local t = c.target
    if t ~= nil and t:HasTag("player") then return nil end
    local foe = t or sei.foe
    if foe == nil then return nil end
    if lives(foe) and c:CanTarget(foe) and Util.DistXZ(inst, foe) <= PURSUE_DIST
        and (not tooHurt(inst) or Reflexes.StandAgainst(inst) ~= nil) then
        local at, now = foe.components.combat.target, GetTime()
        if foe ~= sei.foe or at == inst or isPlayer(at) then sei.foeAt = now end
        sei.foe = foe
        if at == nil and now - sei.foeAt < PURSUE_S or at == inst or isPlayer(at) then return foe end
    end
    Reflexes.EndFight(inst)
    return nil
end

--- Mid-bite and close: the direction (an angle) to step out of it, or nil.
--- Only in a fight her health does not carry: armed and well she trades
--- blows, which is faster. She steps away from the biter, turning toward
--- the player when that leaves room, never into water.
function Reflexes.StepBack(inst, foe)
    if armedAndWell(inst) or not Reflexes.Outpaces(foe, inst) then return nil end
    local x, y, z = inst.Transform:GetWorldPosition()
    local biter = nil
    for _, v in ipairs(TheSim:FindEntities(x, y, z, BITE_REACH, { "_combat", "hostile" }, { "INLIMBO", "player", "companion" })) do
        if lives(v) and v.sg ~= nil and v.sg:HasStateTag("attack") and v.sg:GetTimeInState() < BITE_S and after(inst, v) then
            biter = v
            break
        end
    end
    if biter == nil then return nil end
    if inst.sg ~= nil and inst.sg:HasStateTag("abouttoattack") and PUNCH_S - inst.sg:GetTimeInState() < PUNCH_REST_S then return nil end
    local bx, _, bz = biter.Transform:GetWorldPosition()
    local base = math.atan2(z - bz, x - bx)
    local f = Reflexes.HelpfulLeader(inst)
    local best, bestScore = nil, math.huge
    for _, turn in ipairs({ 0, 35, -35, 70, -70 }) do
        local a = base + turn * DEGREES
        local px, pz = x + 3 * math.cos(a), z + 3 * math.sin(a)
        if TheWorld.Map:IsPassableAtPoint(px, 0, pz) then
            local score = math.abs(turn) / 35
            if f ~= nil then
                local fx, _, fz = f.Transform:GetWorldPosition()
                score = score + math.max(0, math.sqrt((px - fx) ^ 2 + (pz - fz) ^ 2) - 5)
            end
            if score < bestScore then best, bestScore = Vector3(px, 0, pz), score end
        end
    end
    return best ~= nil and inst:GetAngleToPoint(best) or nil
end

--- Out of danger: the next retreat may head for the player again.
function Reflexes.ClearRescue(inst)
    if inst.sei ~= nil then inst.sei.rescueBeside = nil end
end

--- Danger right now: a hostile near, a fight on, or running. Crafting then
--- happens on the spot (Commands: a weapon mid-fight), as a player crafts
--- from the menu while dodging.
function Reflexes.InDanger(inst, radius)
    local sei = inst.sei
    if sei ~= nil and sei.flee ~= nil and GetTime() < sei.flee then return true end
    local c = inst.components.combat
    if c ~= nil and c.target ~= nil and c.target:IsValid() and not c.target:HasTag("player") then return true end
    local x, y, z = inst.Transform:GetWorldPosition()
    for _, v in ipairs(TheSim:FindEntities(x, y, z, radius or 10, { "_combat", "hostile" }, { "INLIMBO", "player", "companion" })) do
        if v.components.health ~= nil and not v.components.health:IsDead() then return true end
    end
    return false
end

return Reflexes
