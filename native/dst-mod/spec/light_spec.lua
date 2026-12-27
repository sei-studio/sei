-- The light habit: her own torch the moment work takes her out of the light.
-- Run: cd native/dst-mod && LUA_PATH="sei/scripts/?.lua;spec/?.lua" lua5.1 spec/light_spec.lua
local S = require("stubs")

--- Beside a lit player in the caves with a torch in the bag; the habit has
--- just checked and found nothing to do.
local function besideLitPlayer(cmd, items)
    TheWorld.tags.cave = true
    local body = S.Body({ items = items or { S.Item("torch", "hands", { tags = { "lighter" } }) } })
    local brain = S.Start(body)
    local player = S.Ent("wendy", 3, 0, { tags = { "player" } })
    local flame = S.Ent("torchfire", 3, 0, { tags = { "lightsource" } })
    flame.Light = { IsEnabled = function() return true end }
    body.sei.follow = player
    body.sei.cmd = cmd
    S.light = 1
    S.Decide(brain)
    S.eq(body.components.inventory.equipslots.hands, nil, "torch in hand while lit")
    return brain, body
end

local GATHER = { kind = "goto", x = 30, z = 0, state = { deadline = math.huge } }

S.it("an errand out of the player's light: her torch at once, and she walks on", function()
    local brain, body = besideLitPlayer(GATHER)
    S.now, S.light = S.now + 0.2, 0
    S.eq(S.Decide(brain), "GoTo", "node")
    S.eq(body.components.inventory.equipslots.hands.prefab, "torch", "in hand")
end)

S.it("an errand inside the light: the torch stays in the bag", function()
    local brain, body = besideLitPlayer(GATHER)
    S.now = S.now + 5
    S.eq(S.Decide(brain), "GoTo", "node")
    S.eq(body.components.inventory.equipslots.hands, nil, "in hand")
end)

S.it("no errand: she walks back into the player's light and saves the torch", function()
    local brain, body = besideLitPlayer(nil)
    S.now, S.light = S.now + 0.2, 0
    S.eq(S.Decide(brain), "FindLight", "node")
    S.eq(body.components.inventory.equipslots.hands, nil, "in hand")
end)

S.it("an errand without a torch: back to the light, not on into the dark", function()
    local brain = besideLitPlayer(GATHER, {})
    S.now, S.light = S.now + 0.2, 0
    S.eq(S.Decide(brain), "FindLight", "node")
end)

S.it("by day on the surface nothing is lit", function()
    local brain, body = besideLitPlayer(GATHER)
    TheWorld.tags.cave = nil
    S.now, S.light = S.now + 5, 0
    S.eq(S.Decide(brain), "GoTo", "node")
    S.eq(body.components.inventory.equipslots.hands, nil, "in hand")
end)

S.it("back at a campfire in the dark, the torch is put away; beside a player's torch it is not", function()
    local function handAfter(o)
        S.Reset()
        local _, body = besideLitPlayer(nil)
        local bag = body.components.inventory
        function bag:Unequip(slot) local it = self.equipslots[slot]; self.equipslots[slot] = nil; return it end
        function bag:GiveItem(it) self.items[#self.items + 1] = it end
        bag:Equip(bag.items[1])
        if o.fire then
            local fire = S.Ent("campfire", 6, 0, { tags = { "campfire" } })
            fire.components.burnable = { IsBurning = function() return true end }
        end
        if o.model then require("sei/reflexes").Hold(body, (function() local t = bag.equipslots.hands; t.components.equippable.equipslot = "hands"; return t end)()) end
        S.light = o.light or 1
        body.tick()
        local first = bag.equipslots.hands ~= nil
        for _ = 1, 6 do S.now = S.now + 0.5; body.tick() end
        return (first and "" or "at once, ") .. (bag.equipslots.hands ~= nil and "in hand" or "put away")
    end
    S.eq(handAfter({ fire = true }), "put away", "fire")
    S.eq(handAfter({}), "in hand", "player's torch")
    S.eq(handAfter({ fire = true, light = 0 }), "in hand", "a fire that lights nothing here")
    S.eq(handAfter({ fire = true, model = true }), "in hand", "she was told to hold it")
end)

S.Done()
