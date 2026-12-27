-- A fight she cannot run from: she stays beside the player and fights.
-- Run: cd native/dst-mod && LUA_PATH="sei/scripts/?.lua;spec/?.lua" lua5.1 spec/fight_spec.lua
local S = require("stubs")

-- The catch-up writes to the game's log; the runner here reads every line.
local say = print
print = function(line, ...) if not tostring(line):match("^%[sei%] caught up") then say(line, ...) end end

--- She, `away` from the player she follows, with a monster on her.
local function scene(o)
    o = o or {}
    local body = S.Body({ hp = o.hp or 1 })
    if o.hand ~= nil then body.components.inventory:Equip(o.hand) end
    local brain = S.Start(body)
    local mob = S.Ent(o.mob or "hound", 2, 0, { tags = o.tags or { "_combat", "hostile" }, speed = o.speed or 10, max = o.max })
    mob.components.combat.target = body
    if o.away ~= nil then
        body.sei.follow = S.Ent("wendy", 0, o.away, { tags = { "player", "_combat" } })
    end
    return brain, body, mob
end
local function hit(body, mob)
    body.components.combat.lastattacker, body.components.combat.lastwasattackedtime = mob, S.now
end

for _, hp in ipairs({ 1, 0.2 }) do
    S.it("fleeing a hound beside the player, health " .. hp .. ": she stays and fights it", function()
        local brain, body = scene({ away = 3, hp = hp })
        body.sei.flee = S.now + 6
        S.eq(S.Decide(brain), "Attack", "node")
    end)
end

S.it("low health beside the player with nothing ordered: she stays and fights it", function()
    S.eq(S.Decide((scene({ away = 3, hp = 0.2 }))), "Attack", "node")
end)

S.it("far from the player she runs to them first", function()
    local brain, body = scene({ away = 30 })
    body.sei.flee = S.now + 6
    S.eq(S.Decide(brain), "FleeToPlayer", "node")
    S.eq(S.Decide((scene({ away = 30, hp = 0.2 }))), "LowHealthToPlayer", "node")
end)

S.it("with no player around, flee runs", function()
    local brain, body = scene({})
    body.sei.flee = S.now + 6
    S.eq(S.Decide(brain), "Flee", "node")
end)

S.it("a spider is slower: beside the player she still runs from it", function()
    local brain, body = scene({ mob = "spider", speed = 3, away = 3 })
    body.sei.flee = S.now + 6
    S.eq(S.Decide(brain), "Flee", "node")
    S.eq(S.Decide((scene({ mob = "spider", speed = 3, away = 3, hp = 0.2 }))), "LowHealthRunAway", "node")
end)

S.it("two hounds she stands against while well, one while hurt, and never three", function()
    local function node(n, hp)
        S.Reset()
        local brain, body = scene({ away = 3, hp = hp })
        for i = 2, n do
            S.Ent("hound", -2, i, { tags = { "_combat", "hostile" }, speed = 10 }).components.combat.target = body
        end
        body.sei.flee = S.now + 6
        return S.Decide(brain)
    end
    S.eq(node(2, 1), "Attack", "two, well")
    S.eq(node(2, 0.2), "LowHealthRunAway", "two, hurt")
    S.eq(node(3, 1), "Flee", "three, well")
    S.eq(node(3, 0.2), "LowHealthRunAway", "three, hurt")
end)

S.it("one of the pack biting the player still counts", function()
    local brain, body = scene({ away = 3 })
    S.Ent("hound", 2, 1, { tags = { "_combat", "hostile" }, speed = 10 }).components.combat.target = body
    S.Ent("hound", 2, 2, { tags = { "_combat", "hostile" }, speed = 10 }).components.combat.target = body.sei.follow
    body.sei.flee = S.now + 6
    S.eq(S.Decide(brain), "Flee", "node")
end)

S.it("something big that outruns her is not stood against", function()
    local brain, body = scene({ mob = "tallbird", speed = 7, max = 400, away = 3 })
    body.sei.flee = S.now + 6
    S.eq(S.Decide(brain), "Flee", "node")
    S.eq(S.Decide((scene({ mob = "warg", speed = 7, max = 1800, away = 3, hp = 0.2 }))), "LowHealthRunAway", "hurt")
end)

S.it("bitten by one of a pack she runs, unless she is armed and well", function()
    local function node(n, hand)
        S.Reset()
        local brain, body, mob = scene({ away = 3, hand = hand })
        for i = 2, n do
            S.Ent("hound", 2, i, { tags = { "_combat", "hostile" }, speed = 10 }).components.combat.target = body
        end
        hit(body, mob)
        body.tick()
        return S.Decide(brain)
    end
    S.eq(node(2), "Attack", "two")
    S.eq(node(3), "Flee", "three")
    S.eq(node(3, S.Item("spear", "hands", { damage = 34 })), "Attack", "three, with a spear")
end)

S.it("the flee result says what the body does", function()
    local function text(n, away)
        S.Reset()
        local _, body = scene({ away = away })
        if body.sei.follow ~= nil then body.sei.follow.name = "Mika" end
        for i = 2, n do
            S.Ent("hound", 2, i, { tags = { "_combat", "hostile" }, speed = 10 }).components.combat.target = body
        end
        return S.Send(body, { kind = "flee", seconds = 4 })
    end
    S.eq(text(1, 3), "you are beside Mika already; the hound runs as fast as you or faster, so your body stays here and fights it", "beside them")
    S.eq(text(1, 30), "running to Mika; the hound runs as fast as you or faster, so it keeps after you while you run, and beside Mika your body turns and fights it", "far from them")
    S.eq(text(3, 3), "running from danger; the hound runs as fast as you or faster, so it keeps after you while you run", "three")
    S.eq(text(1, nil), "running from danger; the hound runs as fast as you or faster, so it keeps after you while you run", "alone")
end)

S.it("with fighting back turned off she runs", function()
    local brain, body = scene({ away = 3 })
    body.sei.fight, body.sei.flee = false, S.now + 6
    S.eq(S.Decide(brain), "Flee", "node")
end)

S.it("a hound that is after somebody else does not make her stand", function()
    local brain, body, mob = scene({ away = 3 })
    mob.components.combat.target, body.sei.flee = body.sei.follow, S.now + 6
    S.eq(S.Decide(brain), "Flee", "node")
end)

S.it("bitten while standing around: she hits back", function()
    for _, mob in ipairs({ "hound", "spider" }) do
        S.Reset()
        local brain, body, m = scene({ mob = mob, speed = mob == "hound" and 10 or 3, away = 9 })
        hit(body, m)
        body.tick()
        S.eq(body.components.combat.target, m, mob .. " target")
        S.eq(S.Decide(brain), "Attack", mob .. " node")
    end
end)

S.it("she does not hit back at a giant, at peaceful animals, on a walk she was sent on, or when told not to", function()
    local function targetAfter(o, set)
        S.Reset()
        local _, body, m = scene(o)
        hit(body, m)
        if set ~= nil then set(body) end
        body.tick()
        return body.components.combat.target
    end
    S.eq(targetAfter({ mob = "deerclops", speed = 3, tags = { "_combat", "hostile", "epic" } }), nil, "giant")
    S.eq(targetAfter({ mob = "beefalo", speed = 3, tags = { "_combat" } }), nil, "beefalo")
    S.eq(targetAfter({ away = 30 }, function(b) b.sei.cmd = { kind = "goto", x = 9, z = 9, state = { deadline = math.huge } } end), nil, "walk")
    S.eq(targetAfter({ away = 30 }, function(b) b.sei.fight = false end), nil, "off")
end)

S.it("the fight goes on after a punch clears the target, and ends with it", function()
    local brain, body, mob = scene({ mob = "spider", speed = 3 })
    body.components.combat.target = mob
    S.eq(S.Decide(brain), "Attack", "first")
    body.components.combat.target = nil
    S.eq(S.Decide(brain), "Attack", "after the punch")
    body.components.combat.target, mob.valid = nil, false
    S.eq(S.Decide(brain), "stand", "after the kill")
end)

S.it("sent somewhere in the middle of a fight, she goes", function()
    local brain, body, mob = scene({ away = 3 })
    body.components.combat.target = mob
    S.eq(S.Decide(brain), "Attack", "first")
    body.components.combat.target, body.sei.cmd = nil, { kind = "goto", x = 30, z = 0, state = { deadline = math.huge } }
    S.eq(S.Decide(brain), "GoTo", "node")
end)

--- What the body does during a bite: "steps back" or "fights".
local function duringBite(o)
    local brain, body, mob = scene(o)
    mob.sg.tags.attack = true
    mob.sg.GetTimeInState = function() return o.t or 0.1 end
    body.sg.GetTimeInState = function() return 0 end
    body.components.combat.target = mob
    local name, node = S.Decide(brain)
    S.eq(name, "Attack", "node")
    return node.child.visited == nil and body.components.locomotor.ran ~= nil and "steps back" or "fights"
end

S.it("unarmed, she steps out of a hound's bite and goes back in once it landed", function()
    S.eq(duringBite({ away = 3 }), "steps back", "at the start of a bite")
    S.Reset()
    S.eq(duringBite({ away = 3, t = 0.7 }), "fights", "after it")
end)

S.it("armed and well she trades blows; armed and hurt she steps back", function()
    local function spear() return S.Item("spear", "hands", { damage = 34 }) end
    S.eq(duringBite({ away = 3, hand = spear() }), "fights", "well")
    S.Reset()
    S.eq(duringBite({ away = 3, hand = spear(), hp = 0.45 }), "steps back", "hurt")
end)

S.it("a spider's bite is not stepped out of", function()
    S.eq(duringBite({ mob = "spider", speed = 3 }), "fights", "spider")
end)

-- ── when a fight ends (review of T814) ──────────────────────────────────────

local function more(body, prefab, n, o)
    for i = 1, n do
        local e = S.Ent(prefab, o and o.x or -2, (o and o.z or 0) + i * 0.3,
            { tags = o and o.tags or { "_combat", "hostile" }, speed = o and o.speed or (prefab == "hound" and 10 or 3), max = o and o.max })
        e.components.combat.target = o and o.target or body
    end
end

S.it("stop, or another job, ends the fight an attack order began", function()
    local function after(cmd)
        S.Reset()
        local brain, body, mob = scene({ mob = "beefalo", speed = 7, tags = { "_combat" }, max = 1000, away = 3 })
        mob.components.combat.target = nil
        S.Send(body, { kind = "attack", guid = mob.GUID })
        S.eq(S.Decide(brain), "Attack", "ordered")
        S.Send(body, cmd)
        S.eq(body.components.combat.target, nil, cmd.kind .. ": target")
        S.now = S.now + 0.5
        body.tick()
        return S.Decide(brain)
    end
    S.eq(after({ kind = "stop" }), "Follow", "stop")
    S.eq(after({ kind = "goto", x = 30, z = 0, range = 2 }), "GoTo", "goto")
    S.eq(after({ kind = "action", name = "CHOP", guid = 1 }) ~= "Attack", true, "a job")
end)

S.it("after a stop she still answers a hound that is on her", function()
    local brain, body, mob = scene({ away = 3 })
    S.Send(body, { kind = "attack", guid = mob.GUID })
    S.Send(body, { kind = "stop" })
    body.tick()
    S.eq(S.Decide(brain), "Attack", "node")
end)

S.it("a goto in a fight lasts: the monster she left is not gone back to until it hits her again", function()
    local brain, body, mob = scene({ mob = "spider", speed = 3, away = 3 })
    hit(body, mob)
    body.tick()
    S.eq(S.Decide(brain), "Attack", "bitten")
    S.Send(body, { kind = "goto", x = 0, z = 0, range = 2 })
    S.eq(S.Decide(brain), "GoTo", "on the way")
    body.tick()
    S.eq(body.sei.cmd, nil, "arrived")
    S.now = S.now + 0.5
    body.tick()
    S.eq(S.Decide(brain), "Follow", "there")
    hit(body, mob)
    body.tick()
    S.eq(S.Decide(brain), "Attack", "bitten again")
end)

S.it("the player walks away from a spider fight: she goes after them", function()
    local brain, body, mob = scene({ mob = "spider", speed = 3, away = 9 })
    hit(body, mob)
    body.tick()
    S.eq(S.Decide(brain), "Attack", "near")
    body.sei.follow.z = 40
    S.eq(S.Decide(brain), "FightNearPlayer", "far")
    -- An ordered hunt is hers to finish.
    S.Send(body, { kind = "attack", guid = mob.GUID })
    S.eq(S.Decide(brain), "Attack", "ordered")
end)

S.it("a monster that has turned to something else is let go", function()
    local brain, body, mob = scene({ mob = "spider", speed = 3, away = 9 })
    hit(body, mob)
    body.tick()
    mob.components.combat.target = S.Ent("pigman", 5, 5, {})
    S.eq(S.Decide(brain), "Follow", "node")
    S.eq(body.components.combat.target, nil, "target")
end)

S.it("a monster that lost interest is let go after a few seconds, not at once", function()
    local brain, body, mob = scene({ mob = "spider", speed = 3, away = 9 })
    hit(body, mob)
    body.tick()
    S.Decide(brain)
    mob.components.combat.target = nil
    S.now = S.now + 1
    S.eq(S.Decide(brain), "Attack", "one second")
    S.now = S.now + 6
    S.eq(S.Decide(brain), "Follow", "later")
end)

S.it("the low-health retreat ends the fight: she does not turn round once the spider is 10 away", function()
    local brain, body, mob = scene({ mob = "spider", speed = 3, away = 9, hp = 0.2 })
    body.components.combat.target = mob
    hit(body, mob)
    body.tick()
    S.eq(body.components.combat.target, nil, "target")
    mob.x = 12
    body.tick()
    S.eq(S.Decide(brain), "Follow", "node")
end)

S.it("hurt, with idle spiders between her and the player: she goes round them to the player", function()
    local body, mob
    local function node(o)
        S.Reset()
        local brain
        brain, body, mob = scene({ mob = "spider", speed = 3, away = 40, hp = 0.2 })
        mob.components.combat.target = nil
        mob.x, mob.z = o.x or 0, o.z or 9
        TheWorld.Map.IsPassableAtPoint = o.land or function() return true end
        return S.Decide(brain)
    end
    S.eq(node({}), "LowHealthGoRound", "in the way")
    -- Walking that way does not come nearer than it stands now.
    local x, z = require("sei/reflexes").WayRound(body, mob)
    S.eq(x ^ 2 + (z - 9) ^ 2 >= 81, true, "keeps off it")
    S.eq(node({ land = function(_, px) return px > 0 end }), "LowHealthGoRound", "water on one side")
    S.eq(node({ land = function() return false end }), "LowHealthRunAway", "water on both")
    S.eq(node({ z = 5 }), "LowHealthRunAway", "close by")
    S.eq(node({ x = 9, z = 0 }), "LowHealthToPlayer", "not in the way")
end)

S.it("bitten by one of five spiders she runs; by one of two she hits back", function()
    local function node(n)
        S.Reset()
        local brain, body, mob = scene({ mob = "spider", speed = 3, away = 3 })
        more(body, "spider", n - 1)
        hit(body, mob)
        body.tick()
        return S.Decide(brain)
    end
    S.eq(node(2), "Attack", "two")
    S.eq(node(5), "Flee", "five")
end)

S.it("she keeps running while the pack is close behind her, and no longer", function()
    local function later(gone, cmd)
        S.Reset()
        local brain, body, mob = scene({ mob = "spider", speed = 3, away = 3 })
        more(body, "spider", 2)
        hit(body, mob)
        for _ = 1, 18 do
            body.tick()
            S.now = S.now + 0.5
        end
        if gone then
            for _, e in pairs(S.ents) do if e.prefab == "spider" then e.x = 14 end end
        end
        if cmd ~= nil then S.Send(body, cmd) end
        for _ = 1, 6 do
            body.tick()
            S.now = S.now + 0.5
        end
        return S.Decide(brain)
    end
    S.eq(later(false), "Flee", "close")
    S.eq(later(true), "Follow", "left behind")
    S.eq(later(false, { kind = "stop" }), "Follow", "told to stop")
end)

S.it("an order to attack or to go somewhere ends the run from a pack, and a bite does not start it again", function()
    local function under(prefab, order)
        S.Reset()
        local speed = prefab == "hound" and 10 or 3
        local brain, body, mob = scene({ mob = prefab, speed = speed, away = 30 })
        more(body, prefab, 2)
        hit(body, mob)
        body.tick()
        S.eq(S.Decide(brain), "FleeToPlayer", "bitten")
        S.Send(body, order == "attack" and { kind = "attack", guid = mob.GUID } or { kind = "goto", x = 0, z = 30 })
        local seen
        for i = 1, 12 do
            hit(body, mob)
            body.tick()
            local node = S.Decide(brain)
            seen = seen == nil and node or seen == node and node or "a change to " .. node
            body.x = i % 2
            S.now = S.now + 0.5
        end
        S.eq(body.sei.cmd ~= nil, true, prefab .. ": the order stands")
        return seen
    end
    S.eq(under("spider", "attack"), "Attack", "attack")
    S.eq(under("spider", "goto"), "GoTo", "spiders, goto")
    S.eq(under("hound", "goto"), "GoTo", "hounds, goto")
end)

S.it("a goto that never got the body does not say there is no way", function()
    local brain, body = scene({ away = 3, hp = 0.2 })
    more(body, "spider", 3)
    S.Send(body, { kind = "goto", x = 40, z = 0 })
    for _ = 1, 64 do
        body.tick()
        S.eq(S.Decide(brain) ~= "GoTo", true, "the retreat has the body")
        S.now = S.now + 0.5
    end
    S.eq(body.sei.cmd, nil, "ended")
    S.eq(tostring(body.sei.lastResult):match("^not there yet: your body was busy getting out of danger, and the place is still"), "not there yet: your body was busy getting out of danger, and the place is still", "result")
    -- Kept by something else (a light, a meal): it does not say danger.
    S.Reset()
    brain, body = scene({})
    S.ents[2].components.combat.target = nil
    S.Send(body, { kind = "goto", x = 40, z = 0 })
    for _ = 1, 64 do
        body.tick()
        S.now = S.now + 0.5
    end
    S.eq(tostring(body.sei.lastResult):match("^not there yet: your body was busy with something more urgent"), "not there yet: your body was busy with something more urgent", "kept by something else")
    -- Walking with no way through still does.
    S.Reset()
    brain, body = scene({})
    S.ents[2].components.combat.target = nil
    S.Send(body, { kind = "goto", x = 40, z = 0 })
    for _ = 1, 12 do
        body.tick()
        S.Decide(brain)
        S.now = S.now + 0.5
    end
    S.eq(tostring(body.sei.lastResult):match("^cant_reach"), "cant_reach", "no way")
end)

--- `n` spiders biting her, the player `away` across water: when she is brought
--- over (seconds, or nil within a minute), and how often each node had the body.
local function shore(n, away)
    S.Reset()
    FindWalkableOffset = function() return Vector3(4, 0, 0) end
    local brain, body, mob = scene({ mob = "spider", speed = 3, away = away })
    more(body, "spider", n - 1)
    local p, seen = body.sei.follow, {}
    p.Transform.GetRotation = function() return 0 end
    p.GetPosition = function() return setmetatable({}, { __add = function(_, b) return Vector3(b.x, 0, away + b.z) end }) end
    body.Transform.SetPosition = function(_, x, _, z) body.x, body.z = x, z end
    body.sg.GoToState = function() end
    for i = 1, 120 do
        hit(body, mob)
        body.tick()
        local node = S.Decide(brain)
        seen[node] = (seen[node] or 0) + 1
        for _, e in ipairs(S.posted) do
            if e.kind == "caughtup" then return i / 2, seen end
        end
        S.now = S.now + 0.5
    end
    return nil, seen
end

S.it("water between her and the player: a slow monster does not keep her there", function()
    for _, n in ipairs({ 1, 3 }) do
        local t = shore(n, 40)
        S.eq(t ~= nil and t <= 12, true, n .. " spiders, caught up")
    end
    -- Too near for the catch-up: she fights instead of pushing at the shore.
    local _, seen = shore(1, 20)
    S.eq((seen.Attack or 0) > 60, true, "20 away, fights")
end)

local function step(e, to, v, stop)
    local dx, dz = to.x - e.x, to.z - e.z
    local d = math.sqrt(dx * dx + dz * dz)
    if d > stop then e.x, e.z = e.x + dx / d * v * 0.25, e.z + dz / d * v * 0.25 end
end
--- `secs` with everybody moving: the player walks on at her speed, the mob
--- comes after her and bites. Returns the farthest she fell behind.
local function walk(brain, body, mob, speed, secs)
    local p, far, bite = body.sei.follow, 0, 0
    for i = 1, secs * 4 do
        p.z = p.z + 6 * 0.25
        step(mob, body, speed, 1.5)
        if S.now >= bite and (mob.x - body.x) ^ 2 + (mob.z - body.z) ^ 2 < 6 then hit(body, mob); bite = S.now + 3 end
        if i % 2 == 0 then body.tick() end
        local node = S.Decide(brain)
        if node == "Attack" then step(body, mob, 6, 1.5) elseif node ~= "StandStill" then step(body, p, 6, 4) end
        far = math.max(far, math.sqrt((p.x - body.x) ^ 2 + (p.z - body.z) ^ 2))
        S.now = S.now + 0.25
    end
    return far
end

S.it("the player walks on for 30 s with one monster on her: she keeps up", function()
    for prefab, speed in pairs({ spider = 5, hound = 10 }) do
        S.Reset()
        local brain, body, mob = scene({ mob = prefab, speed = speed, away = 4 })
        local far = walk(brain, body, mob, speed, 30)
        S.eq(far < 16 or far, true, prefab)
        S.eq(far > 11 or far, true, prefab .. ": she was on the leash")
    end
end)

S.it("a fight that ended on the way to the player leaves nothing for the next", function()
    local brain, body, mob = scene({ mob = "spider", speed = 5, away = 16 })
    hit(body, mob)
    body.tick()
    S.eq(S.Decide(brain), "FightNearPlayer", "the first")
    mob.valid, body.components.combat.target = false, nil
    for _ = 1, 120 do body.tick(); S.Decide(brain); S.now = S.now + 0.5 end
    local two = S.Ent("spider", body.x + 1, body.z, { tags = { "_combat", "hostile" }, speed = 5 })
    two.components.combat.target = body
    hit(body, two)
    body.tick()
    S.eq(S.Decide(brain), "FightNearPlayer", "a minute later")
end)

S.it("toward a ghost or a player on a boat she does not break off a spider fight", function()
    for _, what in ipairs({ "ghost", "boat" }) do
        S.Reset()
        local brain, body, mob = scene({ mob = "spider", speed = 3, away = 25 })
        if what == "ghost" then body.sei.follow.tags.playerghost = true
        else body.sei.follow.GetCurrentPlatform = function() return {} end end
        hit(body, mob)
        body.tick()
        S.eq(S.Decide(brain), "Attack", what)
    end
end)

S.it("told to wait, she fights one hound where she is, and goes to the player from more", function()
    local function node(n)
        S.Reset()
        local brain, body, mob = scene({ away = 30 })
        body.sei.ally, body.sei.follow = body.sei.follow, nil
        more(body, "hound", n - 1)
        hit(body, mob)
        body.tick()
        return S.Decide(brain)
    end
    S.eq(node(1), "Attack", "one")
    S.eq(node(2), "FightNearPlayer", "two")
    S.eq(node(3), "FleeToPlayer", "three")
end)

S.it("hounds on another player do not count, nor does a shadow creature", function()
    local function node(prefab, o)
        S.Reset()
        local brain, body = scene({ away = 3 })
        o.target = S.Ent("wilson", 13, 0, { tags = { "player", "_combat" } })
        o.x = 11
        more(body, prefab, 2, o)
        body.sei.flee = S.now + 6
        return S.Decide(brain)
    end
    S.eq(node("hound", {}), "Attack", "two hounds on somebody 13 away")
    S.eq(node("terrorbeak", { tags = { "_combat", "hostile", "shadowcreature" }, speed = 7, max = 400 }), "Attack", "terrorbeak")
    -- Not even when it is after the player she is with.
    S.Reset()
    local brain, body = scene({ away = 3 })
    more(body, "terrorbeak", 1, { tags = { "_combat", "hostile", "shadowcreature" }, speed = 7, max = 400, target = body.sei.follow })
    body.sei.flee = S.now + 6
    S.eq(S.Decide(brain), "Attack", "terrorbeak on her player")
end)

S.it("at low health one hound with spiders on her too is not stood against", function()
    local brain, body = scene({ away = 3, hp = 0.2 })
    more(body, "spider", 5)
    S.eq(S.Decide(brain), "LowHealthRunAway", "node")
end)

S.it("a torch in her hand is no weapon to trade blows with", function()
    local torch = S.Item("torch", "hands", { damage = 17, tags = { "lighter" } })
    S.eq(duringBite({ away = 3, hand = torch }), "steps back", "hound")
end)

S.Done()
