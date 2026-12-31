# The second way to the Sei cloud

Some internet providers let a connection to Cloudflare open and then stop it
after a few kilobytes. `api.sei.gg` runs through Cloudflare; the same server
also has an address that does not. When the normal address is broken and the
other one works, the app moves over by itself.

**On a line that works** nothing is sent again to the other address and no
answer waits. A request that is still unanswered after 4 s (plus its size at
50 KB/s; from 200 KB at 25 KB/s, 20 s at most), or an answer that goes quiet for 4 s, does start a
check: 40 KB up to the normal address, and to the other one too if that takes
over a second. With a slow model this is a few checks an hour, because the
pause between them grows (2 to 30 min; 1 to 5 min once 10 s went by).

| File | What |
|---|---|
| `src/bot/net/directRoute.js` | Decides: state, checks, timings (`ROUTE_TIMING`, each with its reason) |
| `src/bot/net/directRouteDispatcher.js` | Applies it to every request Node's fetch sends to `api.sei.gg`, watches for stuck ones, sends again where safe |
| `src/main/directRoute.ts` | Main: `cloud-route.json` in userData, analytics, the bots |
| `src/bot/index.js` | Bot: starts from `SEI_CLOUD_ROUTE`, port messages `cloud-route` and `cloud-route-event` |

**It needs the server.** The direct address counts as working only when
`POST /route-check` there reads the whole upload and answers 200 with
`x-sei-route: open`. While the server does not answer that, the checks end in
`other_closed` and every request stays on the normal address.

## Rules

- Keep building URLs from `SEI_PROXY_URL ?? 'https://api.sei.gg'` as every
  caller does. The dispatcher swaps the host, so a new caller is covered
  without a change. Electron's `net.fetch` is not covered (only the region
  check uses it, and that page exists only at Cloudflare).
- Slow is not broken. A request that is late only starts a check; only the
  check moves the route. An HTTP status never does.
- A short hiccup is not a block. A normal address that refuses or drops the
  check is asked a second time; answers cut within 10 s of each other count
  once. The first move is for 20 min. Only if the normal address is then still
  broken does the direct one stay for a day.
- A wrong certificate never moves the route: that is somebody in between, or
  a wrong clock, not a block.
- A request is sent again only when nothing of it was sent, when it is a GET
  or HEAD, or when it is a paid reply (`PAID_WITH_ID`). Never after an answer
  began. Every other POST is left alone (skins, feedback, voice clips, library
  writes): the server cannot tell a second one from a new one.
- An error is held back for the check only if the request can be sent again:
  1 s when the connection broke, 5 s when there never was one.
- Paid replies carry `x-sei-request-id`, the same on both tries, and
  `x-sei-request-repeat: 1` on the second. The server runs and charges them
  once and gives the second try the first one's answer (sei-proxy
  `src/anthropic/sharedTurn.ts`). The first try stays open until the second is
  answered, so the server does not stop it. A new paid route needs this on
  both sides before it goes into `PAID_WITH_ID`; a caller that retries by
  itself (the Anthropic SDK does) makes a new request with a new id.
- The direct address takes only the routes the server lists
  (`src/security/directRoute.ts` there). A route that is missing answers 403
  with `scope: 'path'`; that request then goes to the normal address and the
  rest stays. Add every new cloud route there, or players on the direct
  address cannot use it.
- The login token goes to the two hosts in `directRoute.js` and nowhere else.
  The direct one is written once, as `DIRECT_ORIGIN`. With `SEI_PROXY_URL` set
  to another server the whole thing is off; release builds have it set to the
  normal address, which leaves it on.
- Install it after the system proxy: it sits in front, so the system proxy is
  looked up for the address actually used. `freshDispatcher()` keeps both.
- Signed storage links (`*.supabase.co`) and other companies' servers are not
  covered.

## Analytics

No address, no IP and no text in any of them; `process` is `main` or `bot`.

| Event | When | Props |
|---|---|---|
| `cloud_route_check` | A check ended (one per outcome in 30 min) | `route`, `reason` (`early`, `no_answer`, `answer_quiet`, `connect_failed`, `connection_broke`, `answer_stopped`, `expired`), `result` (`fine`, `switched`, `other_closed`, `other_dead`, `bad_cert`), `current` and `other` (`answer`, `open`, `closed`, `connect`, `cert`, `stalled`, `broke`), `check_ms` |
| `cloud_route_switched` | The route moved | `route` (new), `reason` (as above, or `direct_closed`), `lost_ms` (from the start of the request that raised it) |
| `cloud_route_result` | First request after a move ended | `route`, `ok`, `ms`, `repeated` |

`surface_error` on a Sei-cloud account carries `cloud_route` (`main` or
`direct`).

Tests: `src/bot/net/directRoute.test.js` puts both addresses behind TCP relays
that refuse, stay silent, or go quiet after 16 KB.
