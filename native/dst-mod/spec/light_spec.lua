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

S.Done()
