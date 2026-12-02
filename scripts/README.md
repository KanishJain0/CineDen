# Evidence, rerunnable

PLAN §28 records what the M0 spikes measured, and §28.19 what the first M1 room service was
checked against. This folder holds the things those numbers depended on and that the repository
did not keep: **the ffmpeg recipes for the test files**, **the browser snippets that took each
measurement**, and **one Node script that exercises the room service over a socket**. `Test Files/` is gitignored, so a clean clone
has the recipe, not the 5.3 GiB file; nothing in `apps/web` was touched to produce the numbers, so
the snippets live here instead of in the product.

Nothing here is shipped. The product never calls ffmpeg, and these snippets are console code.

## From a clean clone

```sh
npm install                                  # Node 24, npm 11 (PLAN §27)
npm run companion                            # go build → companion/bin/cineden-companion.exe
scripts/make-test-files.sh big               # ~25 min, ~5.3 GiB, Test Files/big-1080p-4gb.mp4
scripts/make-test-files.sh short             # ~1 min, Test Files/avengers-8min.mp4 (needs the source rip)
npm run dev                                  # http://127.0.0.1:5173
npm run room                                 # room service, workerd on 127.0.0.1:8787 (§28.19)
```

Then, in a second terminal, start the companion on the file it should serve and open the pairing
link it prints. Flags go before the path:

```sh
companion/bin/cineden-companion.exe -site http://localhost:5173 "Test Files/big-1080p-4gb.mp4"
```

With no path argument the companion asks for one; a file dragged into its window pastes in as
text (§28.17). The host page is `/new`; two more tabs join with the room code.

**The `.mp4`/`.mkv` rips named in §27 are not in the repo.** `big-1080p-4gb.mp4` can be generated
from nothing; `avengers-8min.mp4` is cut from a movie you must supply (`CINEDEN_SOURCE_MKV`).

## Pasting a snippet

Each file in `evidence/` is a single IIFE with a comment header saying which PLAN entry it serves,
which tab it goes in and what it printed during M0. Paste the whole file into that tab's DevTools
console — or drive it with `preview_evaluate` — and the returned value tells you what to call next.
Results land on `window.__m0` and come back as a console table or CSV.

Two rules from §28.4 apply to all of them: keep the measured tab **visible**, and prefer
**same-instant** comparisons over "it looks close".

One snippet per tab at a time — they all keep their state on `window.__m0` — except `03a`/`03b`,
which are designed to run in two different tabs at once.

## What reproduces what

| PLAN | Measurement | File | Tab |
|---|---|---|---|
| §28.1 | Heap and received bytes with the 8 MiB window cap | `evidence/01-sw-memory.js` | host |
| §28.13 | Range abandoned at 5000 ms; channel close rejected in ms | `evidence/02-drain-ceiling.js` | host, before connecting |
| §28.12 | Host holds for a dry viewer, resumes on ready or after 3 s | `evidence/03a-host-hold.js` + `03b-viewer-dry.js` | host + viewer |
| §28.15 | Drift between tabs at the same instant | `evidence/04-drift.js`, compared with `04b-compare-drift.mjs` | every tab |
| §28.14 | Audio rate over the 20-minute file | `evidence/05-audio-rate.js` | host, then viewer |
| §28.15 | Seats survive a hidden tab | `evidence/06-presence.js` | every tab, then hide them |
| §28.15 | Host reload → handoff and drift after the hard seek | `evidence/07-handoff.js` | viewer |
| §28.19 | §8's room service: seats, capacity, relay, rate limits, presence | `evidence/08-room-service.mjs` | none — Node, with `npm run room` running (or `CINEDEN_ROOM` set) |
| §28.19 | A movie playing through the room socket in two visible windows, with drift, a chat round trip, and a range failure forced mid-movie | `evidence/09-two-windows.mjs` | two Chrome profiles; `npm run dev`, `npm run room` and the companion must be up |
| §28.19 | Join page says a stopped service is unreachable, and an empty room has ended | `evidence/09b-join-offline.mjs` | same, with `CINEDEN_EXPECT=unreachable\|gone` |
| §28.19 | Dropped room socket: unreachable, then rejoin, movie and chat without a reload — in the lobby, mid-movie, and with one tab offline | `evidence/10-reconnect.mjs` | two Chrome profiles; `npm run dev` and the companion up, **no** other `npm run room` (the script starts and stops 8787 itself) |
| §28.19 | A socket that goes silent without closing: the 12 s watchdog's indicator, and the room coming back | `evidence/11-silent-socket.mjs` | two Chrome profiles; `npm run dev` and the companion up, **no** other `npm run room` (it starts the service on 8788 and a proxy on 8787) |
| §28.20 | Push-to-talk voice: no mic before the first key, audio both ways, silence on release, movie untouched — in a host and two guests, so guest↔guest is heard too | `evidence/12-voice.mjs` | three Chrome profiles with the fake capture device; `npm run dev`, `npm run room` and the companion must be up |
| §28.21 | The relay relays: credentials served, relay-only candidates both sides, a data channel across it | `evidence/13-relay.mjs` | `npm run dev` and a room service with TURN configured and `CINEDEN_TURN_KEY` set (or `CINEDEN_ROOM=<deployed origin>`); no companion, no room, no second machine |
| §28.22 | The relay's cap: a forced-relay movie announces "Relayed", counts its bytes, warns at 80% and stops at 100% | `evidence/14-relay-cap.mjs` | two Chrome profiles; `npm run dev`, `npm run room` with TURN configured, and the companion must be up (a relayed movie is slow: expect a few minutes) |
| §28.25 | §13.6's refusal: a forced-relay room with a 20 MB allowance is refused before it plays, and nothing starts | `evidence/15-preflight.mjs` | same as `14`: two Chrome profiles, `npm run dev`, a room service with TURN, the companion |
| §28.28 | §13.5's `slow` verdict: a 0.6 Mbit/s emulated data channel produces the panel, **Start anyway** appears, and the movie starts only when the host takes it | `evidence/16-preflight-slow.mjs` | two Chrome profiles, `npm run dev`, `npm run room`, the companion (a direct session: TURN is not needed) |

Drift, end to end:

```sh
# paste 04-drift.js in the host tab and in each viewer tab, play for a while, then:
#   __m0.dump()   in each tab, saving the printed CSV
node scripts/evidence/04b-compare-drift.mjs host.csv sam.csv kim.csv
```

The comparator drops samples taken while either tab was hidden and reports median, p10–p90 and the
worst offset, in ms, positive meaning the viewer is behind the host.

## The room service

`evidence/08-room-service.mjs` is not a browser snippet: it opens raw WebSockets against the room
service and asserts what PLAN §8 promises, so it needs no account, no deployment and no tabs.

```sh
npm run room                                              # terminal 1
node scripts/evidence/08-room-service.mjs                 # terminal 2 — 25 assertions, exit 0 or 1
CINEDEN_ROOM=https://<deployed-origin> node scripts/evidence/08-room-service.mjs   # once deployed
```

It refuses to leave a room behind: every socket is closed at the end, and a room with no seats and
no sockets deletes its own storage on the next alarm (§8.4).

## The two-window proof

`evidence/09-two-windows.mjs` is the product over the room socket, driven without touching the
mouse: it starts two Chrome profiles with remote debugging on free ports, places them side by side
as real visible windows, and drives both through the DevTools protocol (`evidence/cdp.mjs` holds the
shared helpers). The host creates a room from `/new` with the companion's file, the viewer joins
with the code, the host starts the movie, and the script samples both playheads for 20 s before
sending a chat line from the viewer and reading it on the host's side. It then makes one bulk frame
fail under the host — by replacing `RTCDataChannel.prototype.send` from the test, which no product
code bends for it — and checks that the viewer re-requests the range from where it stopped, that the
element reports no media error, and that the playhead keeps moving (**27 assertions**).

```sh
CINEDEN_PAIR=<port>.<token> node scripts/evidence/09-two-windows.mjs   # 27 assertions, exit 0 or 1
CINEDEN_CODE=<code> CINEDEN_EXPECT=unreachable node scripts/evidence/09b-join-offline.mjs
CINEDEN_CODE=<code> CINEDEN_EXPECT=gone node scripts/evidence/09b-join-offline.mjs
```

The companion's pair token is on its startup line; `CINEDEN_CDP_PORT` picks the first debug port if
the default is busy. `09b` wants `npm run room` stopped for the `unreachable` run and running with
an empty room for the `gone` run.

## The reconnect proof

`evidence/10-reconnect.mjs` puts a host and a viewer in a lobby, kills the room service's whole
process tree under them, watches both pages say "Can't reach the room service" while keeping their
documents, starts the service again, and then checks that the same tabs are back in the same room,
that the host can start the movie over the new socket, and that chat still goes both ways. It then
kills the service a second time mid-movie and checks the player's own "Room service unreachable,
reconnecting…" pill appears, that the picture keeps playing, and that the pill goes when the
socket does. Last, it takes the viewer tab offline through the DevTools protocol and checks the tab
really is offline, that the indicator still needs the socket to be lost (Chrome does not close an
open WebSocket when a page goes offline), and that the same tab is back in the room chat afterwards.

```sh
CINEDEN_PAIR=<port>.<token> node scripts/evidence/10-reconnect.mjs   # 28 assertions, exit 0 or 1
```

It owns port 8787: stop any `npm run room` before starting it, or it refuses. It kills by process
tree, because wrangler respawns a child killed on its own.

## The silent-socket proof

`evidence/11-silent-socket.mjs` runs the room service on 8788 behind a TCP proxy on 8787 that can
pause both directions without closing anything, so the pages keep an `OPEN` socket that never speaks
— the shape of a network that vanished. The player's "Room service unreachable" pill has to appear
on the transport's own 12 s silence clock rather than on a close, the movie has to keep playing, and
releasing the proxy has to bring the room back without a reload.

```sh
CINEDEN_PAIR=<port>.<token> node scripts/evidence/11-silent-socket.mjs   # 17 assertions, exit 0 or 1
```

It owns 8787 and 8788: stop any `npm run room` first, or it refuses. Like `10`, it kills its own
service tree.

## The voice proof

`evidence/12-voice.mjs` is §14.1's voice end to end: the same visible windows as `09`, plus a
second guest to fill the room (§15.3), launched with Chrome's fake capture device so `getUserMedia`
resolves without a person (the flags are passed through `cdp.mjs`'s `window()`), then push-to-talk
driven by real key events dispatched into each page. It reads each tab's `window.__cinedenVoice` —
state, connection count and the inbound `audioLevel` from `getStats()` — and checks that no
microphone is opened before the first key, that holding `V` on either side is audible on the other,
that releasing it brings the level back to silence, that both playheads kept moving while two
talked, and — with three seats — that a guest holding `V` is heard by **both** the host and the other
guest, which is §14.1's one-connection-per-pair and not a star through the host.

```sh
CINEDEN_PAIR=<port>.<token> node scripts/evidence/12-voice.mjs   # 38 assertions, exit 0 or 1
```

It needs `npm run room` running (unlike `10` and `11`, it uses the service rather than owning it).

## The relay cap proof

`evidence/14-relay-cap.mjs` is the only run where the movie itself goes through TURN, and the only
one that reaches §10.4's two edges. It forces the relay on both pages (`__cinedenForceRelay`, set
before each document loads so the pairing screen's hand-over cannot drop it) and checks that both
ends report `mode: "relayed"` from `getStats()` and that the page says **Relayed**. Once the movie is
playing it lowers the host's cap to *the bytes already counted plus 1.5 MB* — 1.2 MB of that is
80%, and the rest is the stop — because a real 6 GB cap is hours of relayed playback and an
absolute cap either landed under the viewer's first prefetch or was never reached at all. The run
asserts the warning arrives before the cap, that the warning alone did not stop anything, that the
host pauses at 100%, and that the viewer shows the reason it was told over `ctrl`.

```sh
CINEDEN_PAIR=<port>.<token> node scripts/evidence/14-relay-cap.mjs   # 22 assertions, exit 0 or 1
```

The measured figure is honest but short: this is the mechanism with a lowered cap, not 6 GB of
traffic. Nothing here invents a speedup — the relayed movie ran at roughly a fifth of the file's
bitrate from this machine, which is why the run has minutes of patience.

## The pre-flight's refusal

`evidence/15-preflight.mjs` is the one run that reaches §13.6's `relay-short`. It uses the same
forced relay as `14`, and lowers `__cinedenRelayCap` to **20 MB before either page mounts** — about a
minute of a 2.2 Mbit/s film — so §13.6's thirty-minute rule has to refuse it. It checks the verdict
in `window.__cinedenPreflight`, the projection against 1,800 s, the sentence on screen, that no
**Start anyway** is offered, and that ten seconds later the host's clock has not moved, the viewer's
`<video>` still has no `src`, and the guest has been told why in the room chat.

```sh
CINEDEN_PAIR=<port>.<token> node scripts/evidence/15-preflight.mjs   # 21 assertions, exit 0 or 1
```

The first runs of this script failed for three product reasons, not harness ones — a projection off
by a factor of a million, `unknown` outranking the relay rule, and a refused room still releasing
`stat` — all recorded in §28.25.

## The pre-flight's slow verdict

`evidence/16-preflight-slow.mjs` is the one run that reaches §13.5's `slow` and the **Start anyway**
panel. A real slow connection is not available on one machine, so it emulates the transport's queue
with an init script: `RTCDataChannel.prototype.bufferedAmount` reports bytes sent minus what a
**0.6 Mbit/s** link would have carried, which is what a slow channel shows its sender. The
emulation stops as soon as `window.__cinedenPreflight` exists, so the movie afterwards crosses the
real path. Before opening a window it imports `apps/web/src/engine/preflight.ts` directly (Node 24
strips the types) and checks the two decisions the fix changed: a zero rate with one viewer is
`slow`, with no viewer is `unknown`, and `fmtMbps(0.048)` is `"0.05"`.

```sh
CINEDEN_PAIR=<port>.<token> node scripts/evidence/16-preflight-slow.mjs   # 24 assertions, exit 0 or 1
```

The first two runs failed 22/24 on one product bug: the click on **Start anyway** bubbled into the
stage's click-to-play handler, which paused the movie the button had just started (§28.28).

**What it does not test.** The probe's own arithmetic, deliberately: it measures **0.5993 Mbps** on
the probe as committed and **0.5991** on the simpler probe §28.28's review restored, because
`bytes − queued` cancels the buffer whatever depth the sender picks. So this harness is evidence for
the verdict mapping, the panel and the click — never for the probe's rate, which only a real
connection can settle (§22.2).

## The relay proof

`evidence/13-relay.mjs` is the one thing a direct path cannot test. It asks the room service for the
same ICE servers a tab is given, then puts **two connections in one page with
`iceTransportPolicy: 'relay'`** — a policy that forbids host and server-reflexive candidates, so if
they connect the packets went through TURN and nowhere else. It checks that the credentials are
served, that relay candidates are gathered on both sides, that a data channel opens across the
pair, and that the nominated pair is relay↔relay in `getStats()`. No room, no companion app and no
second machine are involved; nothing leaves the machine except the relayed packets themselves.

```sh
node scripts/evidence/13-relay.mjs                                        # local service, 4 assertions
CINEDEN_ROOM=https://cineden-room.cineden.workers.dev node scripts/evidence/13-relay.mjs   # deployed
```

The TURN credential itself is never printed. A 204 from `/turn` means the service has no relay (no
`TURN_KEY`, or no credential), and a 404 means `CINEDEN_TURN_KEY` did not match it — see §28.30. The
key is a Worker secret: locally it is `TURN_KEY` in `workers/room/.dev.vars`, never in a build. A 204 from `/turn` means the service has no relay
configured, which the script reports as a failure rather than a pass.

## What was and was not checked

- **Checked:** every snippet parses; the `big` ffmpeg recipe was run at 10 s and produced the same
  stream shape as `big-1080p-4gb.mp4` (H.264 Constrained Baseline 1920×1080 30 fps ≈ 38 Mbit/s,
  AAC-LC 48 kHz mono 128 kbit/s, `ftyp` then `moov` at offset 36). A full-length encode settles
  near 36–38 Mbit/s, so the file lands about 5% under the original's 5,707,866,905 bytes
  rather than byte-identically — see §28.18; `co64` appears on its own once the file passes 4 GiB.
- **Checked:** `13-relay.mjs` passed **4/4** twice on 2026-11-30 — against the local `wrangler dev`
  service and against `https://cineden-room.cineden.workers.dev` — with relay-only candidates on
  both sides, a data channel opened across the pair and `getStats()` naming a relay↔relay nominated
  pair. That is the TURN path itself; the app's own movie path was re-run after the client change
  (`09-two-windows.mjs`, **27/27**, median drift 58 ms).
- **Checked:** `14-relay-cap.mjs` passed **22/22** on 2026-12-01 — a movie forced through TURN,
  `mode: "relayed"` on both ends, the 6 GB default in force before the harness lowered it, bytes
  counted as it played, the 80% notice shown with the session still running, and the host's pause at
  100% with `relay-cap` on both pages, the viewer's copy arriving over `ctrl` and its own page holding
  no byte count at all. The relayed movie ran
  at roughly 0.7 Mbit/s against the file's 2.2 Mbit/s, so these runs take minutes, not seconds.
- **Checked:** `15-preflight.mjs` passed **21/21** on 2026-12-01 — a movie forced through TURN with
  `limit: 20000000`, `verdict: "relay-short"`, 61–72 s projected against §13.6's 1,800, no **Start
  anyway**, the host paused at `0:00` ten seconds later, the viewer's `<video>` with no `src`, and the
  reason in the room chat. `09-two-windows.mjs` re-passed **27/27** after the fix, so the ordinary
  start did not change. What it cannot show: a real 6 GB allowance, which needs three hours of
  relayed playback.
- **Checked:** `16-preflight-slow.mjs` passed **24/24** on 2026-12-01 — a 0.6 Mbit/s emulated link
  measured **0.599 Mbps**, `verdict: "slow"` on a direct session with −1.68 Mbps headroom, the
  sentence on screen, **Start anyway** offered and the host paused at `0:00` five seconds later, then
  playing with the guest following after the click. `15-preflight.mjs` re-passed **21/21** and
  `09-two-windows.mjs` **27/27** afterwards. What it cannot show: any real network's capacity — and,
  on the forced-relay path, `15` has now reported **0**, **0.263** and **8.31 Mbps** for the same
  loopback pair across three builds, so that figure is an order of magnitude, not a measurement.
- **Checked:** `12-voice.mjs` passed **38/38** twice on 2026-12-01 with a host and two guests: each tab
  reported `connected: 2`, and with the third guest holding `V` both the host and the *other guest*
  heard it (inbound peak 0.0156 on each, 0 after release), which a host-star topology could not do.
- **Sample drift:** the file on this machine is a re-encode (§28.18), not the one the older §28
  rows read. §28.7 was re-taken against it. If you regenerate the file again, §28.7's offsets and
  hashes have to be re-taken too — `ranges :` on the companion's startup line prints the three it
  picks, and the disk side is `tail -c +<offset + 1> file | head -c 100000 | sha256sum`.
- **Checked:** the companion's path prompt, its argument route and the drain-ceiling figures are
  re-verified by their own notes in §28.13 and §28.17.
- **Checked:** `08-room-service.mjs` passed **25/25** against `npm run room` and **25/25** against
  `https://cineden-room.cineden.workers.dev`, twice each on 2026-11-28. `09-two-windows.mjs` passed
  **22/22** (median drift 94 ms, worst 264 ms over 19.69 s). `09b-join-offline.mjs` passed **3/3**
  for each verdict — unreachable in 1.7 s with the service stopped, gone in 3.5 s without a host.
  `10-reconnect.mjs` passed **28/28** on 2026-11-28 and twice more after the playback fixes below:
  unreachable 7.2 s after the service was killed, both tabs back in the room 13.9 s after the
  restart began, movie and chat working again, no reload; killed again mid-movie, the player's
  indicator appeared in 5.0 s, the picture kept playing, the indicator went 8.9 s after the service
  returned, and chat worked after that rejoin too; with the viewer tab offline its indicator came
  5.1 s after the socket was lost and cleared 10.1 s after the tab was back online, same document,
  chat working. `09-two-windows.mjs` re-passed **22/22** after the engine changes (median drift
  −22 ms, worst 305 ms over 19.83 s). On 2026-11-30 the forced range failure was added and it passed
  **27/27** three times (one other run missed only its startup `readyState` row while the viewer was
  still catching up after the start seek, and passed on the next run), and `11-silent-socket.mjs`
  passed **17/17** twice (indicator 11.0–11.4 s into a silence with no close, cleared 1.1–1.2 s
  after the proxy let go). On 2026-11-30 `12-voice.mjs` passed **27/27** twice: inbound peaks 0.0614
  (host→viewer) and 1.0 / 0.0156 (viewer→host) against a 0.01 threshold, floors back at 0 after
  release, no microphone trace before the first key, and the movie playing throughout. The two runs
  before that failed and each failure was a real defect — a lost offer with no retry, and ICE
  candidates dropped before the remote description existed; §28.20 records both fixes. `09` re-passed
  **27/27** after the voice work (median drift −47 ms, worst 109 ms over 19.95 s), with one earlier
  run failing its startup rows for the same late-start flake noted above and passing on the next run.
- **The engine's mid-playback drop:** the failure those runs showed was traced with
  `window.__cinedenTrace` (`lib/trace.ts`) to a bulk-channel drain timeout firing on a healthy
  channel, and two follow-on defects that made it fatal. §28.19 lists the chain, the three fixes and
  the facts that a trace ring now records here.
  §28.19 lists what each covers and what it does not.
- **Not checked here:** the snippets were not re-run end to end while this folder was written — a
  full pass is ~20 minutes per tab for §28.14, and the three-tab runs need a person driving tabs.
  They are the harness used for the §28 runs, normalised into files and annotated with the numbers
  they produced. Treat the table above as a recipe, not as a fresh certificate.
- **Not reproducible on one machine:** a link that genuinely stalls (§28.13's pinned counter exists
  precisely because loopback cannot do it), real broadband throughput, relay, hotspot and jitter —
  those four are §22.4's second-machine checks.

When a run disagrees with §28, the run wins: amend the entry rather than the snippet.
