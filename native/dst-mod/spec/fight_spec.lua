-- A fight she cannot run from: she stays beside the player and fights.
-- Run: cd native/dst-mod && LUA_PATH="sei/scripts/?.lua;spec/?.lua" lua5.1 spec/fight_spec.lua
local S = require("stubs")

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

S.Done()
