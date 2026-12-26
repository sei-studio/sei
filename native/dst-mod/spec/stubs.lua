-- native/dst-mod/spec/stubs.lua: just enough of the game to load the real
-- brains/seibrain.lua and sei/reflexes.lua in a plain Lua 5.1 and ask them
-- what the body does next. No physics and no animation: a spec sets up one
-- moment and reads the decision. Whether a decision works out in the world is
-- the dedicated-server runner's business (scripts/dst-sweep/behave.ts).

local S = { now = 100, light = 0, ents = {}, posted = {} }

SUCCESS, FAILED, READY, RUNNING = "SUCCESS", "FAILED", "READY", "RUNNING"
FRAMES = 1 / 30
DEGREES = math.pi / 180
EQUIPSLOTS = { HANDS = "hands", BODY = "body", HEAD = "head" }
ACTIONS = setmetatable({}, { __index = function(_, k) return { id = k } end })
TUNING = setmetatable({}, { __index = function() return 1 end })

function GetTime() return S.now end
function Vector3(x, y, z) return { x = x, y = y, z = z } end
function BufferedAction(doer, target, action) return { doer = doer, target = target, action = action, AddSuccessAction = function() end } end

--- Klei's Class(base, ctor), without the property machinery.
function Class(base, ctor)
    if ctor == nil then base, ctor = nil, base end
    local c = setmetatable({}, { __index = base, __call = function(cls, ...)
        local o = setmetatable({}, { __index = cls })
        cls._ctor(o, ...)
        return o
    end })
    c._ctor, c._base = ctor, base
    return c
end

BehaviourNode = Class(function(self, name) self.name, self.status = name, READY end)
function BehaviourNode:Sleep(t) self.sleep = t end
function BehaviourNode:Reset() self.status = READY end
Brain = Class(function(self, inst) self.inst = inst end)
function BT(inst, root) return { inst = inst, root = root } end
function PriorityNode(children) return { children = children } end
function WhileNode(cond, name, child) return { cond = cond, name = name, child = child } end
IfNode = WhileNode
function ActionNode(fn) return { fn = fn } end
function DoAction(_, fn, name) return { act = fn, name = name } end
local function leaf(kind) return function(_, ...) return { kind = kind, args = { ... } } end end
Panic, RunAway, Follow, StandStill = leaf("panic"), leaf("runaway"), leaf("follow"), leaf("stand")
ChaseAndAttack = Class(BehaviourNode, function(self, inst) BehaviourNode._ctor(self, "ChaseAndAttack"); self.inst = inst end)
function ChaseAndAttack:Visit() self.visited = (self.visited or 0) + 1; self.status = RUNNING end

for _, b in ipairs({ "wander", "follow", "runaway", "chaseandattack", "doaction", "panic", "standstill" }) do
    package.loaded["behaviours/" .. b] = true
end
package.loaded["sei/net"] = { ReportError = function(m) S.err = S.err or m end, Post = function() end,
    IsConfigured = function() return true end,
    Get = function(_, _, done) done({ cmds = S.cmds or {} }, true) end }
package.loaded["sei/events"] = { Post = function(kind, data) S.posted[#S.posted + 1] = { kind = kind, data = data } end }
package.loaded["sei/speak"] = {}

TheWorld = { state = { phase = "day", isfullmoon = false, timeinphase = 0 }, tags = {}, HasTag = function(self, t) return self.tags[t] == true end,
    DoTaskInTime = function() return { Cancel = function() end } end }
TheSim = {
    GetLightAtPoint = function() return S.light end,
    FindEntities = function(_, x, _, z, r, must, no)
        local out = {}
        for _, e in ipairs(S.ents) do
            local ok = (e.x - x) ^ 2 + (e.z - z) ^ 2 <= r * r
            for _, t in ipairs(must or {}) do ok = ok and e:HasTag(t) end
            for _, t in ipairs(no or {}) do ok = ok and not e:HasTag(t) end
            if ok then out[#out + 1] = e end
        end
        return out
    end,
}

--- An entity at x, z. `o`: tags, run speed, health, damage, and anything else
--- to set on it.
function S.Ent(prefab, x, z, o)
    o = o or {}
    local e = { prefab = prefab, x = x, z = z, tags = {}, components = {}, valid = true, GUID = #S.ents + 1 }
    for _, t in ipairs(o.tags or {}) do e.tags[t] = true end
    function e:HasTag(t) return self.tags[t] == true end
    function e:IsValid() return self.valid end
    function e:IsInLimbo() return false end
    function e:GetPhysicsRadius() return 0.5 end
    function e:GetDistanceSqToInst(v) return (v.x - self.x) ^ 2 + (v.z - self.z) ^ 2 end
    function e:GetPosition() return Vector3(self.x, 0, self.z) end
    function e:GetPositionAdjacentTo(v) return v:GetPosition() end
    function e:GetAngleToPoint() return 0 end
    function e:GetCurrentPlatform() end
    e.Transform = { GetWorldPosition = function() return e.x, 0, e.z end }
    e.entity = { IsAwake = function() return true end, SetCanSleep = function() end, GetParent = function() end }
    e.sg = { tags = {}, HasStateTag = function(self, t) return self.tags[t] == true end }
    e.components.locomotor = { GetRunSpeed = function() return o.speed or 0 end, Stop = function(self) self.ran = nil end,
        GoToPoint = function(self, pt) self.ran = pt end, RunInDirection = function(self, a) self.ran = a end }
    local hp = o.hp or 1
    e.components.health = { currenthealth = 100 * hp, maxhealth = o.max or 150, GetPercent = function() return hp end, IsDead = function() return hp <= 0 end }
    e.components.combat = { target = nil, SetTarget = function(self, t) self.target = t end, CanTarget = function() return true end,
        InCooldown = function() return false end, ValidateTarget = function() end }
    function e:ListenForEvent() end
    function e:RemoveEventCallback() end
    S.ents[#S.ents + 1] = e
    return e
end

--- The body: a survivor with a bag, the given orders, and a brain that has
--- started.
function S.Body(o)
    o = o or {}
    o.tags = { "player", "companion", "sei_companion", "_combat" }
    o.speed = 6
    local e = S.Ent("wilson", 0, 0, o)
    local bag = { equipslots = {}, items = o.items or {} }
    function bag:GetEquippedItem(slot) return self.equipslots[slot] end
    function bag:FindItem(fn) for _, it in ipairs(self.items) do if fn(it) then return it end end end
    function bag:Has() return false, 0 end
    function bag:Equip(it)
        for i, v in ipairs(self.items) do if v == it then table.remove(self.items, i) end end
        self.equipslots[it.slot] = it
        return true
    end
    e.components.inventory = bag
    e.components.hunger = { GetPercent = function() return 1 end }
    function e:IsFreezing() return false end
    function e:DoTaskInTime() return { Cancel = function() end } end
    function e:ClearBufferedAction() end
    function e:DoPeriodicTask(_, fn) self.tick = fn; return { Cancel = function() end } end
    e.sei = { prefab = "wilson", fight = true }
    return e
end

--- A carried item for S.Body's `items`.
function S.Item(prefab, slot, o)
    o = o or {}
    local it = { prefab = prefab, slot = slot, tags = {}, components = { equippable = {} } }
    for _, t in ipairs(o.tags or {}) do it.tags[t] = true end
    function it:HasTag(t) return self.tags[t] == true end
    function it:IsValid() return true end
    if o.damage ~= nil then it.components.weapon = { damage = o.damage, GetDamage = function() return o.damage end } end
    if it.tags.lighter then it.components.fueled = { IsEmpty = function() return false end } end
    return it
end

--- The name of the node that gets the body now: the first whose condition
--- holds and that has something to do. "stand" when none has.
function S.Decide(brain)
    for _, n in ipairs(brain.bt.root.children) do
        if n.kind == "stand" then return "stand", n end
        if n.act ~= nil then
            if n.act() ~= nil then return n.name, n end
        elseif n.cond ~= nil and n.cond() then
            local c = n.child
            if c.act ~= nil then
                if c.act() ~= nil then return n.name, n end
            elseif c.Visit ~= nil then
                c.status = READY
                c:Visit()
                if c.status ~= FAILED then return n.name, n end
            else
                return n.name, n
            end
        end
    end
end

function S.Start(body)
    local brain = require("brains/seibrain")(body)
    brain:OnStart()
    return brain
end

--- Send the body a command as the app does; the text of its result.
function S.Send(body, cmd)
    local Commands = require("sei/commands")
    cmd.id, S.cmds = "c", { cmd }
    Commands.Start(body)
    Commands.Poll()
    for i = #S.posted, 1, -1 do
        local d = S.posted[i].data
        if S.posted[i].kind == "result" and d.id == "c" then return d.text end
    end
end

--- A new moment: everything from the last spec is gone.
function S.Reset()
    S.now, S.light, S.ents, S.posted, S.err = S.now + 1000, 0, {}, {}, nil
    TheWorld.state.phase, TheWorld.tags = "day", {}
    Ents = S.ents
    TheWorld.Map = { IsPassableAtPoint = function() return true end }
end

-- ── a tiny runner ───────────────────────────────────────────────────────────

local failed, ran = 0, 0
function S.it(name, fn)
    S.Reset()
    local ok, err = pcall(fn)
    -- The mod's tick swallows its own errors (Util.Guard) and reports them.
    if ok and S.err ~= nil then ok, err = false, S.err end
    ran = ran + 1
    if not ok then failed = failed + 1 end
    print((ok and "ok " or "not ok ") .. name .. (ok and "" or " :: " .. tostring(err)))
end
function S.eq(got, want, what)
    if got ~= want then error((what or "value") .. ": expected " .. tostring(want) .. ", got " .. tostring(got), 2) end
end
function S.Done()
    print(ran .. " specs, " .. failed .. " failed")
    os.exit(failed == 0 and ran > 0 and 0 or 1)
end

return S
