# Project plan — authoritative specification

**Product name:** **CineDen** (decided — see §26.1)
**Status:** FROZEN. This document is the build contract. Nothing in it changes except by
explicit instruction from the owner, or when a genuine blocker/bug is found mid-build.
**Companion document:** `RULES.md` holds the invariants. If a design decision here ever
conflicts with `RULES.md`, the rules win and the build stops until the conflict is resolved.

---

## 0. How to use this document

- Sections are numbered so they can be cited: "per §10.4, use 16 KiB chunks".
- Every behaviour that a user can observe is specified, including exact copy strings (§20).
- Anything genuinely undecided is listed in §26 rather than left ambiguous inline.
- No implementation may add a feature that is absent here. Additions are agreed first, then
  written here, then built.
- The product name is **CineDen**, read from one exported constant (§26.1). No component
  hardcodes the name, and it is always written as one word with a capital C and D.

---

## 1. What the product is

A person shares a movie file from their own computer. One or two friends join with a link and
watch it in sync at the original quality, talking over voice and typing in chat. Nothing is
uploaded to storage, nothing is saved, and the room ceases to exist when the movie ends.

One sentence: **two or three people watch the same file, at the same second, at full quality,
without anyone's copy ever leaving their machine.**

### 1.1 Who it is for

Two people who own a movie file and live in different places. They are not pirates in the
product's framing; they are people who already have a file and want to share the experience,
not the file. Notably: the viewer never obtains the file (§10.5), which is a deliberate
property, not an accident.

### 1.2 What it is not

Not a streaming service, not a file-sharing tool, not a media library, not a social network,
not a synchronised "watch party" that streams from our servers. We never hold content.

---

## 2. Glossary

| Term | Meaning |
|---|---|
| **Host** | The person whose computer holds the file. Also the playback authority. |
| **Viewer** | A person watching streamed bytes. |
| **Room** | A temporary session with a 6-character code and up to 3 members. |
| **Companion app** | The small local binary that serves byte ranges of the host's file. |
| **Chunk** | A 16 KiB slice of file data sent over the data channel. |
| **Drift** | Difference between a viewer's playhead and the host's playhead. |
| **Relay** | A TURN server forwarding traffic when a direct connection fails. |
| **Remux** | Repackaging a container without touching the encoded audio/video streams. |

---

## 3. Architecture

Three pieces. Each has exactly one job.

```
┌──────────────────────────┐        ┌───────────────────────────┐
│  WEBSITE (React + Vite)  │◀──WS──▶│  ROOM SERVICE             │
│  all UI, sync, chat,     │        │  Cloudflare Worker +      │
│  voice, camera, WebRTC   │        │  Durable Object (signaling│
│                          │        │  presence, capacity)      │
│  + Service Worker that   │        └───────────────────────────┘
│    answers Range requests│
└───────────┬──────────────┘
            │ WebRTC data channel (original bytes, one way)
            ▼
┌──────────────────────────┐        ┌───────────────────────────┐
│  VIEWER'S BROWSER        │        │  COMPANION APP (Go)       │
│  <video> fed by the      │        │  127.0.0.1 only, token,   │
│  Service Worker          │        │  byte ranges, no other    │
└──────────────────────────┘        │  responsibility           │
                                    └───────────────────────────┘
```

### 3.1 Why a website and not a desktop app for everything

Electron would be ~150MB, need signing, and still re-implement video playback. A website
auto-updates for free and is where all logic lives. The only thing a browser cannot do is read
an arbitrary file from disk by path — that single missing capability is the entire reason the
companion app exists (§6).

### 3.2 Why no server-side storage

Hosting the file would mean paying for bandwidth or storage, which violates §1 of the rules
and would also make us a distributor of the content. Peer-to-peer removes both problems.

### 3.3 The rule that keeps updates free

**All logic lives in the website. The companion app stays dumb.** Anything the companion app
learns is something users must install. Anything the website learns ships itself (§21).

---

## 4. Non-negotiable behaviours

Summarised from `RULES.md`, repeated here because they define the architecture:

1. Original quality — bytes pass through untouched; no transcoding ever (§11).
2. Sync — no viewer more than 1 second from the host; target ≤200ms (§12).
3. Free — no paid service, no card, no trial that becomes paid (§24).
4. Nothing stored — no accounts, no names persisted, no history, no content, no analytics.
5. At most 3 people in a room (§17).
6. Rooms are temporary; every room ends (§15).

---

## 5. Components and repository layout

```
apps/web/            React + Vite site. All UI and client logic.
  src/ui/            components (see §16)
  src/sync/          drift measurement and correction (§12)
  src/transport/     WebRTC, data channel, range protocol (§10)
  src/sw.ts          Service Worker serving /media/<id> (§10.5)
  src/state/         room store, no persistence to localStorage for personal data
workers/room/        Worker + Room Durable Object (§9)
packages/protocol/   shared message types, protocol version constant
companion/           Go binary (§6)
```

Shared protocol types are imported by both the site and the worker so a mismatch cannot
compile. Single source of truth for message shapes and the protocol version.

---

## 6. Companion app

### 6.1 Scope

It does exactly four things:

1. Let the user choose one file.
2. Report that file's name, size and a guessed MIME type.
3. Answer HTTP Range requests for that file, byte-exact.
4. Check for its own updates.

It does not decode, transform, transcode, cache, index, or display media. It has no window of its
own: it prints to the console it was started in, and its only surfaces are that output, a tray
notification when the launch check finds a newer release (§21.2.2, §28.109) and an error dialog.

### 6.2 Lifecycle

1. User launches the app (double-click, or drag-and-drop a file onto it, or a path argument).
2. If no file was given, it asks for one in the window it was started from — drag the file into
   that window, where Windows pastes its path (quoted when it contains spaces), or type it — and
   waits for Enter. There is no native dialog: §26.6 and §28.17 record the decision.
3. It binds `127.0.0.1` on an ephemeral port and mints a 128-bit session token.
4. It opens the default browser at `https://<site>/#pair=<port>.<token>`.
5. The site calls `/health` to confirm, then holds the port and token in memory only.
6. On room end or app exit, the token is destroyed and the port closed.

**Install mode (2026-12-26, §21.2.3, §28.108).** Started with `-install [-- args…]`, the app
serves no file. It copies itself into `%LOCALAPPDATA%\Programs\CineDen\cineden-companion.exe`,
replacing the copy there, and starts that copy again with the arguments after `--`. That
relaunched copy starts detached from the console window that ran the installer, so closing the
old window does not stop it, and it opens its own console window for its lines and pairing links
(§28.117). A user's own `%LOCALAPPDATA%` needs no administrator rights, so the install never
elevates (§21.2.4).

### 6.3 HTTP surface

| Endpoint | Purpose | Notes |
|---|---|---|
| `GET /health` | `{ok, version, protocol, platform}` | No token required; no file information. Adds `update` (the newer release tag) only when the launch check found one (§28.107). |
| `GET /s/<token>/stat` | `{name, size, mime}` | 403 on wrong token. |
| `GET /s/<token>/file` | The bytes; `Range` honoured | 206 with `Content-Range`; 416 when unsatisfiable. |
| `POST /s/<token>/update` | `{tag}` → `{ok:true}` | One-click install (§21.2.3, §28.108). 403 on a wrong token or origin; 409 when no update was offered, the tag differs, an install already runs, or another copy of the installed companion is still running (`{code:"companion-running"}`); 502 when the download or its SHA-256 fails. On success it starts the installer and exits. |

Required headers on data responses:

```
Access-Control-Allow-Origin: https://<site-origin>
Access-Control-Allow-Headers: range, content-type
Access-Control-Expose-Headers: content-range, content-length, accept-ranges
Accept-Ranges: bytes
```

The preflight for private network access must be answered:

```
Access-Control-Allow-Private-Network: true
```

### 6.4 Security rules

- Bind loopback only. Never `0.0.0.0`, never a LAN address.
- Token is 128 bits from a CSPRNG, compared in constant time, valid for one session only.
- Only the single chosen file is reachable. No directory listing, no path parameter, no
  traversal surface — the path is never taken from the request.
- Origin allowlist contains the production site origin and the dev origin. Any other origin
  gets 403, including `null`.
- No request logging that contains file names, paths, or tokens.
- The token appears in the URL fragment (`#`), which is never sent to servers or logged.

### 6.5 Size and shape

Single static binary, ~10–15 MB, no runtime dependencies, no installer required for the app
itself. The release binary doubles as the optional installer for the update flow: with `-install`
it replaces the per-user copy (§21.2.3, §28.108). Must run without admin rights.

---

## 7. Website routes and states

| Route | State | What is on screen |
|---|---|---|
| `/` | `idle` | One action: create a room. Second action: join with a code. |
| `/` + `#pair=` | `paired` | Confirms the companion app connected; then the create flow. |
| `/r/:code` | `naming` | Name prompt (if not already named in this tab). |
| `/r/:code` | `lobby` | Room code, invite link, member list, file status, "Start". |
| `/r/:code` | `watching` | Player (§17.3). |
| `/r/:code` | `ended` | "Room closed." One link: back to start. |
| any | `error` | Specific error from §20. |

Host additionally has `choosing-file` between `paired` and `lobby`. A viewer who arrives
mid-movie joins already positioned at the host's playhead.

---

## 8. Room service

### 8.1 Durable Object responsibilities

- Own the room's member list and enforce capacity (§17) atomically.
- Relay signaling (SDP, ICE) between peers.
- Relay chat and typing events to other members.
- Track presence via heartbeats; clean up via alarm.
- Never store content, never store a durable transcript.

### 8.2 State shape (memory)

```ts
type Member = { id: string; name: string; role: 'host'|'viewer';
                joinedAt: number; lastSeen: number; typingUntil: number|null };
type Room = { code: string; protocolVersion: number; createdAt: number;
              capacity: 3; members: Member[] };
```

`name` exists only in this in-memory object and in peers' tabs. It is never written to
`state.storage`, never sent to any analytics sink, and never included in an error report.

### 8.3 Persistence exception

Durable Object alarms require a stored timestamp, so the only thing ever written to storage is
`{ alarmAt: number }`. No names, no chat, no member list. A Durable Object restart ends the
session, which is acceptable: rooms are temporary by design.

### 8.4 Presence and cleanup

- Client sends `heartbeat` every 10s.
- A member with no heartbeat for 40s is removed and announced.
- Alarm scheduled at `now + 60s` on every activity; on fire, if no members remain, delete the
  room. If members remain but all are stale, remove them and reschedule once.
- Host departure ends the room immediately (§15.4).

### 8.5 Rate limits

Per connection: 10 chat messages per 10s, 1 typing event per 2s, 60 signaling messages per 10s.
Exceeding a limit drops the message silently (no error UI for spam).

Signalling is 90 and not 60 because a full room is **three connections per pair** — movie, voice
(§14.1) and the optional camera (§14.3) — and two pairs per tab, so one tab negotiates six
connections. Measured on 2026-12-01, one connection gathers 9 candidates (2 host, 1 srflx, 6 relay)
from the ICE list the room service serves, and each is its own frame, so the burst is 6 × (1 offer +
9) = 60, plus the viewer repair asks (voice and camera each ask every 3 s for a minute: at most 7 in
a window), and one retried offer adds 10 — 77. 90 leaves a retry in hand. A limit below the burst
silently drops candidates, and a dropped candidate is a pair that never forms (§28.22). This moved
when the camera arrived: at 60 the third connection per pair had no room in the budget (§28.65).

---

## 9. Protocol

### 9.1 Versioning

One integer, `PROTOCOL_VERSION`, in `packages/protocol`. Bumped when a message shape changes
in a way that is not additive. Two peers with different versions must not connect (§21.4).

### 9.2 Client → room service

```jsonc
{ "t":"join",      "name":"Alex", "protocol":1 }
{ "t":"heartbeat" }
{ "t":"signal",    "to":"<memberId>", "data":{ /* SDP or ICE */ } }
{ "t":"chat",      "text":"what did he say", "atMedia":812.4 }
{ "t":"typing" }
{ "t":"leave" }
```

### 9.3 Room service → client

```jsonc
{ "t":"welcome",   "you":"<id>", "code":"K7M2QF", "members":[...], "protocol":1 }
{ "t":"joined",    "member":{...} }
{ "t":"left",      "id":"<id>", "name":"Sam" }
{ "t":"signal",    "from":"<id>", "data":{...} }
{ "t":"chat",      "from":"<id>", "name":"Alex", "text":"...", "atMedia":812.4, "sentAt":0 }
{ "t":"typing",    "from":"<id>", "name":"Alex", "until":0 }
{ "t":"full" }
{ "t":"ended",     "reason":"host-left" }
```

### 9.4 Peer → peer, over the data channel

```jsonc
{ "t":"hello",     "protocol":1, "role":"viewer" }
{ "t":"clockReq",  "id":1, "t1":1712345678901 }
{ "t":"clockRes",  "id":1, "t1":1712345678901, "t2":1712345678906 }
{ "t":"sync",      "position":812.44, "playing":true, "rate":1, "sentAt":1712345678910 }
{ "t":"play",      "position":812.44, "sentAt":1712345678910 }
{ "t":"pause",     "position":818.90, "sentAt":1712345679411 }
{ "t":"buffer",    "buffering":false, "ahead":6.2 }
{ "t":"rangeReq",  "id":17, "start":0, "end":65535 }
{ "t":"rangeCancel","id":17 }
{ "t":"rangeEnd",  "id":17, "ok":true }
{ "t":"rangeErr",  "id":17, "reason":"eof" }
```

Bytes never travel as JSON (§28.2). `bulk` carries `[uint32 little-endian request id][payload,
≤ 16 KiB]` frames of raw bytes; `ctrl` carries the JSON above. Both channels are ordered and
reliable. There is no `rangeRes`: a range is a stream of bulk frames, terminated by exactly one
`rangeEnd` or `rangeErr` on `ctrl`. A range the viewer no longer needs ends silently: it sends
`rangeCancel{id}`, the host stops sending that id's frames and no terminator follows (a seek
cancels every range for the old position).

`play` and `pause` are events, not samples (§12.6). The host sends one from each of the video
element's own `play` and `pause` handlers, carrying the position at that moment and a `sentAt`,
so the viewer starts and stops when the host does and needs no debounce on its side. `sync`
remains the 500 ms heartbeat of §12.3 and carries `playing` only so that a viewer which missed an
event reconciles on the next beat; it is never the source of a transport decision, and a paused
host never re-seeks a paused viewer.

---

## 10. Transport

### 10.1 Connection setup

1. Both peers join the room and exchange `hello`.
2. Host creates one `RTCPeerConnection` per viewer (host↔viewer only; viewers never connect
   to each other).
3. Signaling (offer/answer/ICE) goes through the room service.
4. ICE servers: `stun.cloudflare.com:3478`, `stun:stun.l.google.com:19302`, plus TURN
   credentials obtained from the room service when the site is configured with one.
5. Two data channels per pair: `ctrl` (JSON control, ordered, reliable) and `bulk` (file
   bytes, ordered, reliable). Separate channels stop a large burst of media data delaying a
   pause command.

The ICE servers in step 4 are **required, not a nicety**. A secure page hides its host candidates
behind mDNS names, and where those names do not resolve, a connection created with no ICE servers
never leaves `new` — even between two tabs of one browser on one machine (§28.8). Every
`RTCPeerConnection` is created with `engine/ice.ts`'s `peerConfiguration()`, which returns `ICE_SERVERS`
from `packages/protocol` and appends the TURN entries the room service's `/turn` route hands out.
Those credentials are configured on the service instead of being fetched from the relay's own API
at request time, because that API cannot be reached from a Worker (§28.21); a service with none
configured answers 204 and the tab connects on STUN alone.

### 10.2 Data channel configuration

- Ordered, reliable. `ordered:true`, no `maxRetransmits`.
- Chunk size 16 KiB (well under Chrome's 256 KiB message cap, and small enough to keep
  latency low).
- Backpressure: never send when `bulk.bufferedAmount > 1 MiB`; resume at `bufferedAmountLowThreshold = 512 KiB`.
- Max 4 concurrent range requests in flight, so control traffic is never starved.

### 10.3 Direct vs relayed

- Prefer direct. A relay is used only when ICE selects a relayed candidate pair.
- Detect with `getStats()`: find the selected candidate pair and check the candidate types.
- Relayed sessions are announced in the UI (§20) and are subject to the byte cap (§10.4).

**Built (2026-12-01):** `engine/relay.ts` samples `getStats()` every second, takes the nominated
succeeded candidate pair, and checks the `candidateType` of both ends. A relayed session is labelled
**Relayed** in the player header; a direct one says nothing. Measured in a forced-relay run (§28.22).

### 10.4 Relay byte cap

- Counter maintained from `getStats()` byte totals, in the page, per session.
- Hard cap: **6 GB of relayed traffic per session** (ingress + egress counted by the provider,
  so this is roughly 3 GB of movie).
- **It counts the movie, not the voice.** The counter watches each movie connection to a viewer.
  Voice is a separate `RTCPeerConnection` per pair (§14.1) and is **not counted**, so a relayed
  session's voice sits outside its 6 GB, and a session the header calls **direct** can still relay
  a little voice. That is deliberate and it is the small side: 32 kbps per stream against a 6 GB
  cap is about 0.23 GB over four hours with every mic held down the whole time. Counting it would
  mean every tab counting, because at capacity one voice connection (guest↔guest) never crosses
  the host — the only tab that holds the budget (A3) — and a cap that silently misses traffic is
  worse than a cap that states its scope.
- **It counts the camera (2026-12-08, §28.66).** The camera is a third `RTCPeerConnection` per pair
  (§14.3), and its relayed bytes are part of what the provider meters, so they count against the
  same 6 GB. A guest↔guest camera never crosses the host — the only tab holding the budget (A3) —
  so the guest measures its own camera connections and reports the deltas over `ctrl`, and the
  host's counter adds them. At 1.8 Mbps one camera is about 0.81 GB an hour, two is 1.6 GB/h, and
  three (a full room) 2.4 GB/h: the camera can now spend the session's allowance on its own, which
  is the honest reading of a cap that says it counts the session.
- **A relay the network needed is free for 20 minutes per room**, and three such sessions per visitor
  IP per day (§28.36). The twenty minutes start with the **first relayed byte**, not with the first
  `/turn`: a voice connection or an idle tab ahead of the movie must not spend the window (§28.37).
  The room service names the end time, both ends stop at it, and a six-digit code from the owner's
  authenticator app lifts it and skips the ledger.
- At 80% of the cap, warn once. At 100%, playback pauses and the reason is shown (§20).
- The pre-flight check (§13) reports the relay's remaining allowance when relayed, and refuses
  to start a file whose bitrate would exceed it within 30 minutes.
- Optional monthly counter in the companion app's config with a warning at 16 GB.

**Built (2026-12-01):** the counter lives in `engine/relay.ts` and is fed by the same sample that
§10.3 uses: the nominated pair's `bytesSent + bytesReceived` whenever both ends are on the relay, so
the figure is what the provider meters for that pair. A different pair starts a new baseline instead
of adding a foreign total. At 80% a toast says so once; at 100% the host pauses playback and both
sides show `relay-cap` (§20) — the viewer because the host told it, not because it counted. Full
cap: **6 GB**.
Measured against a lowered cap (§28.22); the pre-flight allowance report (§13) and the companion's
monthly counter are not built.

**Built (2026-12-03): the free session and the code (§28.36).** A relay session the room service grants
is a twenty-minute window, and the page stops at the end time that answer carried — not at a clock it
chose itself, so both ends of the pair stop together. The ledger that grants it, the room-scoped
`/turn`, and the six-digit code live in the room service; `TURN_KEY` is gone, because a key in the
bundle was never a limit. **Corrected 2026-12-04 (§28.37):** the window begins with the first relayed
byte and an expired cached window is never reused, so a room that only talked, or only waited, still
has its twenty minutes when the movie starts.

### 10.5 Service Worker range serving

The viewer's `<video>` requests `/media/<id>` (same origin as the site, so the Service Worker
can intercept). The Service Worker:

1. Receives `fetch(event.request)` with a `Range` header.
2. Sends `{id, start, end}` to the page over a `MessageChannel`.
3. The page forwards `rangeReq` to the host over the data channel.
4. The host fetches the same range from the companion app, streams chunks back.
5. The Service Worker builds a `ReadableStream` from arriving chunks and returns
   `206` with `Content-Range`, `Content-Length`, `Content-Type`, `Accept-Ranges: bytes`.

Rules:
- Serve at most **8 MiB per response** (`MEDIA_WINDOW`), even when the element asks for
  `bytes=N-`. A partial response that ends early is legal and the element asks for the next
  window by itself (§28.1). Without the cap the tab buffers the whole file: measured at **432 MB**
  for a 1.03 GB file, against RULE D6's 200 MB ceiling.
- Never buffer more than the served window; never load the file.
- Timeout a range request at 15s → `503` so the media element can retry.
- On `seek`, cancel in-flight requests for the old position immediately.
- The viewer's disk is never touched; nothing is written anywhere.

Browser support for this pattern: Chrome/Edge/Firefox desktop are the v1 targets. Safari's
Service Worker media streaming is unreliable, so Safari and macOS are out of scope for v1 (§25), and
a browser outside the set is told so before anything loads (§20.4, §28.23).

### 10.6 Throughput reality

The data channel sustains roughly 30–50 Mbps on good connections and 5–20 Mbps on typical
home uploads. This is a hard ceiling independent of connection quality and is why §13 exists.

---

## 11. Media handling

### 11.1 The rule

**Bytes are passed through untouched.** The file on the host's disk is byte-identical to the
bytes the viewer's decoder receives. No transcoding, no re-muxing during playback, no
"optimisation". This is the entire quality promise.

### 11.2 What plays without intervention

| Container | Video | Audio | Chrome/Edge | Firefox |
|---|---|---|---|---|
| MP4 | H.264 | AAC | yes | yes |
| MP4 | H.265 | AAC | often (platform) | no |
| WebM | VP9/AV1 | Opus | yes | yes |
| MKV | H.264/HEVC | AAC/AC3/EAC3 | usually | recent versions |
| MKV | VP9/AV1 | Opus | yes | yes |
| MOV | H.264 | AAC | yes | partial |

### 11.3 When it does not play

Show a specific message (§20.2) naming the codec if it can be identified from the container
header. Never silently degrade. The host may remux offline with `-c copy` (§11.4); the app does
not do this for them in v1.

### 11.4 The 4 GB MP4 problem

Non-fragmented MP4 with 32-bit sample offsets is valid only below 4 GiB. Above that the file
must use 64-bit offsets (`co64`) or be fragmented. Modern encoders write `co64` automatically;
older ones do not. Detect an invalid file by the media element failing with no data, and show
the remux guidance. Fixing it loses nothing: `ffmpeg -i in.mp4 -c copy -movflags +faststart out.mp4`.

Verified in §28.7 on a 5.32 GiB file that ffmpeg had written with `co64`: it plays and seeks past
byte 4 GiB without trouble. The warning above is for the files that lack `co64`, not for size
itself.

### 11.5 Seeking

The media element requests the moov/index region and then ranges near the target. The host
answers whatever is asked; no keyframe logic is needed on our side. Seek latency is bounded by
disk seek plus round trip, typically <300ms on an SSD and <1s on a spinning disk for large files.

---

## 12. Sync engine

### 12.1 Authority

The host is the only authority. Viewers measure and correct themselves. The host never adapts
its own playback to a viewer except by pausing for buffering (§12.5).

### 12.2 Clock synchronisation

NTP-style over the `ctrl` channel:

1. Viewer sends `clockReq{t1 = localNow}`.
2. Host replies `clockRes{t1, t2 = hostNow}`.
3. Viewer records `t3 = localNow` on receipt and computes
   `rtt = t3 - t1`, `offset = (t2 - t1) - rtt/2`.
4. Repeat 5 times at 500ms intervals; keep the sample with the lowest RTT.
5. Refresh every 20s. Accept a sample only if RTT is within 2× the best known.

`offset` converts viewer time to host time with a few milliseconds of error.

### 12.3 Drift measurement

Host broadcasts `sync{position, playing, rate, sentAt}` every 500ms and immediately after any
state change. This message measures and reconciles; the transport itself travels as `play` and
`pause` events (§9.4, §12.6). Viewer computes:

```
expected = position + (playing ? (nowLocal - sentAt - oneWayDelay) * rate : 0)
drift    = expected - viewer.video.currentTime
```

Positive drift means the viewer is behind.

`oneWayDelay` is not a refinement, it is required (§28.3): without §12.2's clock sync the
estimator puts the expectation ahead of the host by the sync delivery delay — 0.6 s measured on
loopback, where delay is negligible, against a 200 ms target. Drift is not measured before the
clock sync exists.

Once §12.2 is implemented the offset **subsumes** `oneWayDelay` and the estimator becomes

```
expected = position + (playing ? (nowLocal + offset - sentAt) * rate : 0)
```

The offset was solved at the instant its reply arrived, so "the host's clock now" already includes
the trip the `sync` frame made; subtracting `oneWayDelay` on top would count that trip twice.
`oneWayDelay` remains the name of the quantity in the pre-sync reading of this section (§28.3), and
M0 implements the form above (§28.9).

### 12.4 Correction bands

| |drift| | Action | Notes |
|---|---|---|
| < 100ms | none | imperceptible |
| 100–300ms | `playbackRate` 1.02–1.03 | settles in seconds |
| 300ms–1s | `playbackRate` 1.05–1.08 | settles in ≤10s |
| > 1s | hard seek to expected position | instant |

Additional rules:
- `preservesPitch` stays true; rate nudges are inaudible and always preferable to a jump.
- Never exceed ±8% rate; never hold a non-1.0 rate for longer than 15s without re-evaluating.
- After a hard seek, reset the rate to 1.0 and the drift counters.
- If soft correction has run for 5s and drift is not shrinking, escalate to a hard seek.
- While paused, drift is applied as a seek on resume, not as a rate change.

### 12.5 Buffering protection

- Viewer reports `buffer{buffering, ahead}` every 500ms.
- If any viewer is buffering, the host pauses within ~100ms and shows "waiting for Sam".
- Host resumes when every viewer reports `ahead >= 3s`.
- This prevents the viewer from missing content, which is worse than a pause.
- Distinguish *buffering* (no data) from *drift* (data flowing, positions differ). Only the
  first pauses the host.

### 12.6 Events the host broadcasts

`play`, `pause`, `seek`, `rate`, `ended` — each with the new position and a `sentAt` timestamp.
Viewers apply immediately; a seek forces a hard resync. An event is a decision, not a sample:
there is no viewer-side debounce, because the message only exists when the host's element
actually changed state. M0 implements `play`, `pause` and host `seek` (§9.4); viewers report
`buffer` for §12.5; `rate` and `ended` as events remain §12.4 work.

### 12.7 Edge cases

| Case | Behaviour |
|---|---|
| Viewer tab hidden | Throttled timers → hard resync on `visibilitychange`. |
| Viewer joins late | Host sends current position; viewer seeks there before playing. |
| Viewer reconnects | New peer connection; resync from host's position; no room restart. |
| Host pauses to wait | All viewers pause; each shows who is being waited for. |
| Movie ends | Viewer's `ended` is ignored; host's `ended` closes the room (§15). |
| Peer silent 10s | Show "connection interrupted" and attempt ICE restart. |
| Both buffers empty | Pause and show the slow-connection message (§20). |

---

## 13. Pre-flight bandwidth check

Run before playback starts, every time.

1. Push 3 seconds of random data through the `bulk` channel and measure goodput.
2. `requiredUpload = movieBitrate × viewerCount` for the host; `requiredDownload` is the same
   number for the viewer.
3. Subtract reservations: camera ≈ 2.0 Mbps if enabled, voice ≈ 0.06 Mbps per voice stream.
4. `movieBitrate` is measured from the actual file: `size × 8 / duration` if duration is
   known, otherwise estimated from the file's average and re-checked after 20s of playback.
5. Verdict thresholds relative to available headroom:
   - ≥ 1.5× required → "Plays smoothly."
   - 1.0–1.5× → "Will play, may stutter at busy moments."
   - < 1.0× → "Needs about X Mbps; this connection gives Y. It will keep buffering." with the
     option to start anyway (the host's choice) or cancel.
6. When relayed, compare against the remaining relay allowance (§10.4) instead, and warn past
30 minutes of playback beyond it.
- The camera (§14.3) is outside the count too: 1.8 Mbps per viewer, up to ~1.6 GB/h at capacity
  (§28.41).
7. Report the split in plain numbers while the camera is on:
   `movie 14 Mbps · camera 2 Mbps · 4 Mbps headroom`.

**Built (2026-12-01):** `engine/preflight.ts` turns two numbers into a verdict; the measurement itself
is `createHost().preflight()` in `engine/host.ts`, because the channels it probes belong to the host.
In order: wait for the element's duration (§13.4 measures the bitrate from the file, not a guess),
wait until every peer the room knows about has its `bulk` channel open, push 16 KiB frames of random
bytes through those channels for three seconds (§13.1), count only the bytes that left the queue, and
judge. Verdicts are §13.5's three bands plus §13.6's refusal plus `unknown` for a room that could not
be measured. The host sees §13.7's split in the header and gets the verdict as a toast when it starts;
a `slow` verdict puts a panel over the stage with **Start anyway** and **Back to start**, and a
`relay-short` one has no start button, because the file is the problem, not the connection.

The probe's number is *what the movie's own channel can push*, not a speed test: it goes through the
same `bulk` channel under the same 1 MiB backpressure rule of §10.2, so it includes the queue policy
the movie will actually be sent under. That has one consequence worth stating — the host holds the
movie's *bytes* until the probe is done. A viewer that may fetch starts filling the channel at
once with 8 MiB windows, and the probe would then measure that backlog draining rather than the
connection (§28.24). The size and the type are not bytes and go out as soon as the companion
answers, so a viewer joining during the pre-flight knows the movie it waits for (§28.44).
`startPlayback` releases the bytes too, so a host that resumed a room without a pre-flight still
hands the file over. A refusal does not: `relay-short` keeps them held, so no viewer prefetches a
movie that will not start (§28.25).

**Built (2026-12-29, §28.121): §13.2's viewer-side half.** The host's probe frames (id 0 on
`bulk`) are now bracketed by `probe` start/end frames on `ctrl`, carrying the movie's bitrate. Each
viewer times and counts the probe bytes it actually receives, judges its own download path with
`judge(..., viewers: 1)` (the same §13.5/§13.6 rule), and shows the same refusal or slow-link
panel as the host; a viewer has Back to start but no Start anyway, because that choice is the
host's. When the host chooses Start anyway its play event clears the viewer's slow panel. The
host's low-water wait in the probe is now bounded (100 ms), so a missing `bufferedamountlow`
event can no longer hang the pre-flight.

**Not verified.** §13.3's camera reservation is 0 in the pre-flight: the host's `judge` call
passes no `camera`, so §13.7's split has no camera term. `rate` and `ended` re-checks (§12.6) are still M3. The loopback figures (§28.24)
are a floor observed with one tab hidden, not a benchmark. §13.6's refusal and §13.5's `slow`
panel are both exercised end to end on both ends (§28.25, §28.28, §28.121; on the live preview
origin, §28.126; on the production origin, §28.127). Nothing here has
measured a real connection whose capacity a film strains, which is what §22.2's pass is for.

---

## 14. Voice and camera

### 14.1 Voice

- One Opus audio track per peer is not needed: voice is a separate peer connection carrying
  only audio, or an additional transceiver on the existing connection. Simplest: a second
  `RTCPeerConnection` per pair dedicated to voice, so media audio is completely independent of
  the file transport.
- ~24–32 kbps mono with DTX.
- **The microphone starts closed.** Holding `V` (configurable) opens it and releasing closes
  it; the button is a click-to-open, click-to-close toggle. Nothing is sent until one of those
  is used, which is what eliminates echo and feedback as the default experience (amended
  2026-12-08 at the owner's request, §28.69 — the toggle used to be push-to-talk only).
- Because the toggle can be left open, the warning that headphones are effectively required
  still applies to it: the microphone button, not the key, is the one that lingers. Built
  2026-12-08 (§28.70): while the microphone is open, this tab's seat tile and the player's header
  both say so rather than leaving it to a rule in this document.
- Constraints: `echoCancellation:true, noiseSuppression:true, autoGainControl:true`.
- Device selection for input; output uses the system device.

**Built (2026-11-30):** a second `RTCPeerConnection` per pair carrying one Opus track each way,
32 kbps, signalled as `voice`-tagged messages on the room socket, with push-to-talk on `V` and on
the mic button. The microphone is not opened until the first hold, and a window that loses focus
releases it. Measured on one machine with Chrome's fake capture device (§28.20), with a full room's
three connections — host↔guest and guest↔guest — since §14.1's "per pair" is three pairs at capacity.
The §14.2 mixing (separate voice volume, ducking, master mute and per-person mute) is built
(§28.106). These voice connections are not counted toward §10.4's relay cap; that cap's scope
is stated there (§28.23).

**Built (2026-12-04): the camera (§14.3).** `engine/camera.ts` gives every pair a second, video-only
connection, tagged `cam`, capped at 1.8 Mbps, at 1280×720 or 640×360 depending on measured headroom,
off until asked for. The tile is a draggable picture-in-picture (§28.41). Camera bytes are counted
against §10.4's relay cap since 2026-12-08 (§28.66). Camera device selection is built and
reopens a live track (§28.71). **Not built:** a self-view.

### 14.2 Mixing

- Movie audio and voice audio are separate elements with **separate volume sliders**.
- Optional "duck the movie while someone talks": movie gain drops 6 dB with a 200ms ramp while
  any remote voice is speaking, restored 400ms after silence. Off by default.
- A master mute and per-person mute.

**Built (2026-12-24, §28.106):** the volume popover has a separate Voice slider, "Mute voices"
and an off-by-default "Duck the movie while someone talks" checkbox; each other seat's tile has
a "Mute {name}'s voice" button. Ducking lowers this tab's movie volume by 6 dB (factor 0.501)
over 200 ms while a voice this tab can hear talks, and ramps it back after 400 ms of silence.
A muted seat or a master mute never ducks.

### 14.3 Camera

- Off by default. When on: 640×360 or 1280×720 depending on measured headroom, 15 fps,
  `contentHint` not set, bandwidth capped at 1.5–2 Mbps.
- The camera tile is a small picture-in-picture, draggable, never covering the movie's
  subtitles area by default.
- If the pre-flight headroom is below 1.3× the movie requirement, the camera toggle is disabled
  with the reason shown.
- Turning the camera on re-runs the headroom calculation and shows the new split.

---

## 15. Rooms, names, capacity

### 15.1 Names

- Asked every time a room is created or joined. 1–24 characters, trimmed, stripped of control
  characters. Empty is refused with a nudge.
- Held only in memory: the room's state object and the peers' tabs.
- Never persisted, never logged, never sent to analytics, never included in error reports.
- Discarded on leave and at room end, along with the chat.
- Duplicate names: the second speaker renders as "Alex (2)".

### 15.2 Codes

- 6 characters from an unambiguous alphabet (`23456789ABCDEFGHJKMNPQRSTUVWXYZ`).
- Shown in monospace, selectable, click-to-copy. Also available as a link and a QR code.

### 15.3 Capacity

- 3 members total including the host.
- Enforced atomically by the Durable Object on `join`; a 4th receives `full` and the UI shows
  the room-full message. No waiting list, no queue, no overflow behaviour.
- A slot frees when a member leaves or is timed out (§8.4).

### 15.4 Ending

The room ends when: the host explicitly leaves, the host's movie ends, or every member has left.
On end: peers close, the Service Worker stops serving, the room object is deleted, the
companion app's token is destroyed. Nothing is written.

---

## 16. Chat and presence

- Sidebar with timestamped messages. Clicking a timestamp seeks the movie there.
- Messages are in-memory only, capped at 500 per room, oldest dropped.
- **Typing indicator:** `typing` sent at most once per 3s while the input contains unsent text;
  displays "Alex is typing…"; auto-expires 4s after the last event or immediately on send or
  clear. Never stored in history. Never shown for a delete-only edit.
- Join/leave notices appear in the message stream, in a muted style.
- Chat is plain text, no markdown, no links auto-expanded, no images, no reactions.
- Max message 500 characters.

---

## 17. UI specification

Reference design rules live in `RULES.md` §F. This section specifies screens and behaviour.

### 17.1 Design principles

Dark, quiet, cinematic. The movie is the brightest thing on screen. Nothing glows, nothing
floats, nothing is decorated for its own sake. If an element does not help someone start
watching, keep watching, or know what is happening, it is removed.

The visual direction below and the screen descriptions of §17.4 were replaced by the owner's
design in §28.10. §17.3's structure, §17.5's keys and §17.6's accessibility rules still stand.

### 17.2 Tokens

```
--bg          #0B0B0D   page background
--surface     #131317   panels, transport bar
--surface-2   #1B1B20   hover, selected
--line         #26262D  1px hairline borders (replaces shadows)
--text        #EDEDEF
--text-dim    #8B8B93
--accent      #E9B44C   the single accent: warm amber
--danger      #E5674F
--ok          #6FBF8B

type: UI  — one neutral grotesk, 14/16px body, 13px labels
      hero — room code in a mono, 40–56px, letter-spaced
      scale — 12 / 13 / 15 / 17 / 21 / 28 / 40
      max two families in the whole product
radius: 6px controls, 10px panels, 2px hairlines
motion: 140–200ms, ease-out, opacity/transform only
```

### 17.3 Player layout

```
┌──────────────────────────────────────────────────────────────┐
│ K7M2QF  ·  Alex hosting          Sam ●  ● you     [mic] [cam]│  top bar, 48px
├───────────────────────────────────────────┬──────────────────┤
│                                           │  chat            │
│              video stage                  │  ─────────       │
│            (16:9, letterboxed)            │  Alex  12:40     │
│                                           │  "wait what"     │
│                                           │                  │
│                                           │  Sam is typing…  │
├───────────────────────────────────────────┴──────────────────┤
│ ▶  ──────────●──────  12:40 / 1:52:03     ⛶   🔊  [resync]   │  transport, 56px
└──────────────────────────────────────────────────────────────┘
        ▲ timeline shows a small marker for each remote viewer
```

- Sidebar is 320px, collapsible, remembered per tab in memory only.
- Transport bar hides after 3s of no pointer movement during playback.
- `⛶` fullscreen, `🔊` volume popover with two sliders (movie / voice), "Mute movie",
  "Mute voices" and "Duck the movie while someone talks" (off by default); each other seat's
  tile has its own voice mute button.
- The remote-position marker is a 2px line with the person's initial.
- A camera tile, when enabled, is 160×90, bottom-right of the stage, draggable, snappable.

### 17.4 Screen-by-screen

**Landing.** CineDen top-left, one line of explanation, the room code input as the primary
element, "Create a room" as the single primary button. No hero image, no feature grid.

**Name prompt.** One field, autofocused, "What should we call you?" and "Continue". Enter submits.

**File chooser (host).** "Choose the file you're showing." Shows file name, size, and the
detected duration and bitrate once known. Warns if the file is over 4 GB or has an unusual codec
before the room opens.

**Lobby.** Room code as the hero element, copy-link and QR, member list with roles and voice
status, file summary, and "Start" disabled until at least one viewer is ready. When the host's
companion found a newer release, the file strip also shows the update line: "Update available:
companion {tag}. Update now or Get it" (§20.5, §28.108).

**Watching.** §17.3.

**Ended.** "Room closed." One button back to the landing screen. No upsell, no summary stats.

### 17.5 Keyboard

`Space` play/pause · `←/→` ±5s · `Shift+←/→` ±30s · `F` fullscreen · `M` mute movie ·
`V` push-to-talk · `C` toggle chat · `Esc` leave fullscreen, then close panels.

### 17.6 Accessibility

- Visible focus rings (2px accent, 2px offset) on every interactive element.
- All controls reachable by keyboard; the transport bar is a proper labelled toolbar.
- Contrast ≥ 4.5:1 for text.
- `prefers-reduced-motion` disables all non-essential animation.
- The typing indicator is announced politely; new chat messages are not announced while
  playback is active (it would interrupt), only a badge count.
- Live region for buffering and sync notices.

**Built (2026-12-24, §28.105):** checked against the current UI and fixed where it
fell short. The focus ring is the one global 2px/2px outline; the transport bar is a
labelled toolbar and the timeline is a keyboard slider; the light theme's red is
darker for 4.5:1; status messages, the typing line and one calm live region exist.
The gaps and checks are in §28.105.

### 17.7 Wake lock

While playing, hold a screen wake lock. Release on pause, on room end, and on tab hide.

**Built (2026-12-23, §28.104):** `Watching.tsx` asks for `navigator.wakeLock.request('screen')`
when the movie `<video>` fires `play` (host or viewer), and releases it on `pause`, on
`ended`, on a media error, on tab hide, and on unmount when the room ends or the tab
leaves. The page asks again when the tab is visible if the movie still plays. An
unsupported browser or a refused request is silent. Checked in one visible Chrome
window for play, pause, resume, minimize/restore and leave.

---

## 18. Limits and known constraints

| Constraint | Value | Consequence |
|---|---|---|
| Members per room | 3 total | Host uploads the movie once per viewer |
| Host upload | 1× bitrate per viewer | 2 viewers need 2× |
| Data channel | ~30–50 Mbps ceiling | High-bitrate 4K remuxes stutter regardless of network |
| Relay allowance | 20 GB/mo, metered both ways | ≈3 GB of relayed movie per session at our cap |
| MP4 without `co64` | 4 GiB | Invalid above it; needs an offline remux |
| Safari | out of scope v1 | MKV and SW media streaming unreliable |
| Unsigned binaries | — | OS "unknown developer" prompts |

---

## 19. Privacy

- No analytics, no telemetry, no third-party scripts, no fonts fetched from third-party CDNs.
- No cookies beyond what the session needs (none for identity).
- No IP-based logging on our side beyond Cloudflare's default request logs, which contain no
  names and no file names.
- The site's only outbound call besides the room service is the companion app check on loopback
  and the GitHub version check made by the app itself.
- Chat and names never reach a server (they pass through the Durable Object in memory only).
- Host and viewer see each other's IP addresses as a consequence of peer-to-peer; this is
  disclosed in the lobby.

---

## 20. Error states and exact copy

Tone: plain, specific, never cute. No exclamation marks. No "Oops".

### 20.1 Connection and room

| Code | Copy |
|---|---|
| `room-full` | "This room is full. It holds three people." |
| `room-missing` | "That room has ended. Rooms close when the movie does." |
| `host-left` | "Alex closed the room." |
| `app-missing` | "The companion app isn't running. Open it, then try again." |
| `app-outdated` | "Your companion app is out of date. Update it to continue." |
| `protocol-mismatch` | "One of you needs to refresh the page." |
| `peer-timeout` | "Connection interrupted. Trying to reconnect." |
| `peer-gone` | "Sam's connection dropped." |
| `no-network` | "You're offline." |

### 20.2 Media

| Code | Copy |
|---|---|
| `codec-unsupported` | "This browser can't play {codec}. Try Chrome or Edge, or convert the file." |
| `mp4-4gb` | "This MP4 was made with an older format and breaks above 4 GB. Repackaging it fixes it without losing quality." |
| `file-missing` | "That file moved or was renamed. Choose it again." |
| `file-unreadable` | "Couldn't read that file. Check permissions." |
| `too-slow` | "This needs about {need} Mbps. The connection is giving {have}. Playback will keep stopping." |
| `relay-cap` | "Relay limit reached for this session. Playback stops here rather than running up a bill." |
| `relay-warn` | "The relay is at 80% of this session's limit. Playback stops at 100%." |
| `relay-short` | "The relay has about {minutes} minutes of this file left. Playback stops at that limit, so it won't start." |
| `preflight-ok` | "Plays smoothly." |
| `preflight-tight` | "Will play, may stutter at busy moments." |
| `preflight-split` | "movie {bitrate} Mbps{ × viewers} · voice {x} · connection {y} Mbps · {z} Mbps headroom" |
| `buffering-long` | "Waiting for Sam's connection." |

A relayed session is labelled **Relayed** in the player header, next to the room code (§10.3). It is
a label and not an error: nothing is wrong, the session is the one that costs.

### 20.3 Voice

| Code | Copy |
|---|---|
| `mic-blocked` | "The microphone is blocked. Allow it in the browser, then hold V again." |
| `hold-to-talk` | "Hold V to talk" (the mic button's tooltip) |

### 20.4 Browser

| Code | Copy |
|---|---|
| `no-webrtc` | "This browser can't make the connection this needs. Use Chrome, Edge or Firefox." |
| `no-sw` | "This browser blocks a feature the player needs. Use Chrome, Edge or Firefox." |
| `safari` | "Safari isn't supported yet." then, smaller: "Open CineDen on a Windows PC in Chrome, Edge or Firefox." |

### 20.5 Companion update

| Code | Copy |
|---|---|
| `update-available` | "Update available: companion {tag}." then the button "Update now" and the link "Get it" to the releases page (§21.2.5). Host only. |
| `update-installing` | "Installing companion {tag}. The room closes while it restarts." |
| `update-failed` | "The update did not install." then "Update now" and "Get it" again. |
| `update-blocked` | "Another copy of the companion is still running. Close it first." then "Update now" and "Get it" again. |
| `update-ended` (host) | "Companion update installing. Open the new link in the companion window to make a room." |
| `update-ended` (viewer) | "{host} closed the room to install a companion update." |

`safari` is not an error a screen recovers from, so it is shown in place of the whole app, before the
router mounts (§28.23). It is said for Safari itself, on the desktop and on an iPhone alike.

An iOS browser that is *not* Safari — CriOS, FxiOS, EdgiOS, OPiOS — is let in with a one-line notice
instead (§28.26), which reserves its own height so no screen's controls sit under it (§28.28):
"iPhone and iPad aren't tested yet — the movie may not play." Every icon on iOS runs
WebKit, so the engine is the same and the notice is not claiming otherwise; it says what is true,
that the app has not been tried on it. Banning the browser someone installed reads as a bug, which
is how the owner met it. The seat that is known to work is still named in the notice.

---

## 21. Updates and versioning

### 21.1 Website

Deployed by the owner. Users receive it on next load. No user action, no version shown except
in a footer.

### 21.2 Companion app

1. On launch, `GET https://api.github.com/repos/KanishJain0/CineDen/releases/latest` (no auth, no
   identifier). Compare against its own version.
2. If newer, a tray notification and a line in the site's lobby: "Update available".
3. One click: download the installer to a temp directory, verify the published SHA-256, launch
   it, exit. The installer replaces the binary and can relaunch it.
4. Per-user install, no elevation.
5. Manual fallback: the releases page, linked from the site's help text.
6. The version check happens on launch only, never during a session, and can be disabled in the
   app's config.

**Built (2026-12-24, §28.107):** the launch check, the console notice and the lobby line. At
that time the companion had no tray (§6.1), so the notice was a line in its console window.
The switch is the `-no-update-check` flag.

**Built (2026-12-27, §28.109):** the tray notification of §21.2.2. When the launch check finds a
newer release, the companion adds a tray icon with a tooltip and shows a notification balloon. The
console line and the lobby line stay as they were. The tray icon has no menu and no click action,
and it is kept while the companion runs.

**Built (2026-12-26, §28.108):** the one-click install (§21.2.3). The lobby's "Update now" sends
`POST /s/<token>/update` to the companion. The companion downloads the release binary and
`SHA256SUMS.txt` to a temp folder, compares the binary's SHA-256 with its published line, starts
the downloaded file with `-install` and exits. The installer copies itself into
`%LOCALAPPDATA%\Programs\CineDen\cineden-companion.exe`, replaces the old copy, and starts it
again with the old arguments. No step asks for administrator rights. The binary is unsigned
(B5, J5), so Windows may show its "unknown publisher" prompt.

### 21.2a What the release it reads looks like

`releases/latest` — public, unauthenticated, one request, no identifier in it (C7) — answers with
the newest release that is neither a draft nor flagged prerelease. Every release carries two
assets under fixed names:

- `cineden-companion-windows-amd64.exe` for the Windows build, and `<os>-<arch>` for any later one.
- `SHA256SUMS.txt`, one `<sha256>  <asset name>` line per binary in that release.

The check compares the version in `tag_name` — `v<major>.<minor>.<patch>[-suffix]`, the same string
the app reports as `appVersion` — with its own, never the release title. The download in 21.2.3 is
the asset whose name matches this machine, and it is hashed and compared against its line in
`SHA256SUMS.txt` before it is run. A release missing either asset, or whose asset does not match
its published digest, counts as no update and is logged; nothing is executed.

The Windows asset is also the installer: the update flow downloads it and runs it with
`-install` (§6.2, §21.2.3), so the release still carries two assets.

**The first release, `v0.0.0-m0`** (published 28 November 2026, tag `v0.0.0-m0`): the M0 spike
build. `cineden-companion-windows-amd64.exe`, 8,864,256 bytes, SHA-256
`8c6a624eef4f095d01d13db00462c14a98ecaaa0911e6b92fcc1758e930df9a7`. Unsigned (B5), not an
installer, no self-update path — it exists so the check has a real target to be built against, and
so a clone can be run against a build that came from a release rather than from `go build`. It is
deliberately **not** flagged prerelease: `releases/latest` skips prereleases and would answer 404,
leaving the check with nothing to compare. The version string carries the `-m0` suffix, and that is
what tells a reader it is a spike build.

**The second release, `v0.0.0-m1`** (published 28 December 2026, tag `v0.0.0-m1`, commit
`b1170b4`, §28.111): the first release with §21.2.3's one-click install.
`cineden-companion-windows-amd64.exe`, 10,993,152 bytes, SHA-256
`7031316fc92cf11eb87d7c3b5ade9c2aef8ef6edd41dc139c9c5f0e4ec33587d`. The binary reports
`0.0.0-m1` and is also the installer; unsigned (B5). It is not flagged prerelease, so
`releases/latest` answers it.

**The third release, `v0.0.0-m2`** (published 29 December 2026, tag `v0.0.0-m2`, commit
`381f6ea`, §28.118): the first release with §28.117's console-close fix. The relaunched companion
starts detached from the installer's console window and opens its own console window, so closing
the old window no longer stops it. `cineden-companion-windows-amd64.exe`, 10,994,688 bytes,
SHA-256 `9058766cfd8813fb5d20e76940984e724b7685337ff8d8c092d3ef5fe99a9fb4`, and
`SHA256SUMS.txt` (102 bytes). The binary reports `0.0.0-m2` and is also the installer; unsigned
(B5). It is not flagged prerelease, so `releases/latest` answers it.

### 21.3 Mid-session rule

Never interrupt a session. If the site has a newer build, show a discreet "New version ready"
notice that applies after the room ends. The page never reloads itself during playback.

**Built (2026-12-29, §28.120).** While a room is open, `useNewVersion` fetches the site's
`index.html` on mount, every 30 s and when the tab becomes visible, and compares the entry
module URL with the one this document loaded (a new build has a new hash in its name). When they
differ, the lobby header, the player header and the ended screen show a quiet status pill
"New version ready". Nothing reloads during the room: the new build is applied when the room is
left (the Back to start / Leave action loads `/` with a full page navigation while a notice is
showing). That fresh load would forget the in-memory companion pairing, so `freshLanding()` puts
the tab's `#pair=…` fragment back in the URL; a host can still start another room afterwards.

### 21.4 Compatibility contract

- The site declares `MIN_APP_PROTOCOL` and `PROTOCOL_VERSION`.
- A companion app below the minimum triggers `app-outdated` with an update link.
- Room protocol stays backward compatible for one release, so a deploy never breaks a session
  that started before it.
- Peers compare protocol versions in `hello`; a mismatch ends that pair with
  `protocol-mismatch`.

**Built (2026-12-29, §28.119).** `MIN_APP_PROTOCOL` sits beside `PROTOCOL_VERSION` in
`packages/protocol`. The host's `/new` check and a reloaded host's room page read the companion's
`/health`; a `protocol` below the minimum shows `app-outdated` ("Your companion app is out of date.
Update it to continue.") with the "Get it" link to the releases page, and the room cannot be
created. Both ends send `hello` with `PROTOCOL_VERSION`; receiving a different number ends that
pair and shows `protocol-mismatch` ("One of you needs to refresh the page.") on the side that saw
it: the host drops that peer and sets `protocol-mismatch` when no other viewer remains (a working
viewer keeps the session going), and the viewer closes the connection and does not reconnect.
The multi-viewer case was run in a browser (§28.123): the host and the matching viewer keep
watching, and only the bad viewer is dropped.

---

## 22. Testing

### 22.1 Spike acceptance (must pass before anything else is built)

| Spike | Pass condition |
|---|---|
| Local range server | An HTTPS page on the real site reads byte ranges from `127.0.0.1` for a 4 GB+ file; playback starts in <2s and seeking works, with no CORS or PNA errors. |
| Bytes-to-video | A data channel feeds `<video>` through the Service Worker; a 20-minute 1080p file plays with working scrubbing, bounded memory (<200 MB), and no audio drift. |

If either fails, stop and report before building further.

### 22.2 Manual matrix (before v1 is called done)

Browsers: Chrome, Edge, Firefox (latest) on Windows 11. macOS is out of scope for v1 (§25).
Files: MP4/H.264/AAC (small and >4 GB), MKV/H.264, WebM/VP9, MP4/HEVC.
Networks: same LAN, home broadband, mobile hotspot, and **forced relay** (block UDP so TURN is
required).
Sessions: 2 people, 3 people, 4th refused, viewer joins late, viewer tab hidden 60s, viewer
disconnects and reconnects, host seeks rapidly, movie ends.
Quality: host's file hash equals what the viewer's decoder received (sample the first, middle
and last 1 MB).

### 22.3 Definition of done for a feature

Runs on the matrix above where applicable, has no console errors, and every new user-visible
string is listed in §20 or §17.

### 22.4 Single-machine harness

Most of the product must be verifiable on one computer, because the second machine is only
occasionally available. Design the tests that way.

- **Two windows, one machine:** a normal window and an incognito window join the same room as
  separate members, sharing one companion app. Covers capacity, chat, typing, presence,
  per-viewer sync, drift correction, and most error states.
- **Loopback WebRTC** needs no network, so signaling, ICE, and the range protocol are testable
  offline.
- **Both windows stay visible.** A hidden tab freezes its timers and pauses its media, so a host
  tab behind the viewer tab stops reporting and "drift" measures the pause instead (§28.4). Put
  the two windows side by side, or drive both headlessly; discard drift figures taken with a tab
  hidden.
- **Fake-clock drift test:** a debug page drives the sync engine at 10× speed against a
  synthetic clock, exercising every correction band (100 ms, 300 ms, 1 s, hard seek) in seconds.
- **Only these need the second machine:** real broadband throughput, forced-relay behaviour,
  hotspot and jitter recovery, and a genuine third person. Batch them into one session; no
  change may depend on them being available.

---

## 23. Milestones

**M0 — spikes — done (2026-11-28).** §22.1 passes in full: both spikes, and the loopback range
server re-measured from a public HTTPS origin (§28.7). Every M0 claim has a rerunnable recipe in
`scripts/`, release `v0.0.0-m0` carries the companion build, and no M0 gate is left open.

**M1 — usable over a tunnel — started.** Room create/join, names, chat with typing indicator,
companion app, sync engine, player UI. One file, two people, real movie. *Built and deployed:* the
room service (§8, §28.19) at `https://cineden-room.cineden.workers.dev`, the site's transport onto
it, and the join page's unreachable-versus-gone distinction. A movie played through that socket in
two windows at 94 ms median drift (22/22, §28.19), and a dropped room socket recovered without a
reload: unreachable in 7.2 s, back in the room in 13.9 s, and the player says so mid-movie, including with
one tab offline (28/28, §28.19). *Left:* the §22.2 pass
over a real network — two machines, a real path — which the loopback runs cannot stand in for.

**M2 — direct connection.** Data channel + Service Worker range serving, reconnect, voice with
push-to-talk (all three built and measured on one machine: §28.19, §28.20), and a relay: Metered's
TURN server is offered by every peer connection and a relay-only connection was proven over it,
locally and against the deployed room service (§28.21). §10.3's announcement and §10.4's cap are
built and measured with a forced-relay movie run (§28.22), so a relayed session now says so and stops
itself at 6 GB instead of running up a 20 GB/month bill. §13's pre-flight is built too (§28.24): the
host measures the channel before anything plays, reports the split in plain numbers, refuses a file
that would spend a relayed session's allowance inside 30 minutes, and lets the host start anyway past
a "will keep stopping" verdict. Each viewer measures its own download path from the same probe and
shows the same refusal or slow-link panel (§13.2, §28.121). *Left:* §22.2's pass over a real network — the direct legs and a forced-relay run — because the
pre-flight has not seen a link whose capacity is actually tested by a movie, and the relay's panel has
not been clicked. The relay itself is now deployed and measured (§28.38), the end of its free window is
observed (§28.39), and the companion's optional monthly counter is the only unbuilt item, still
optional.

**M3 — three people and polish.** Capacity enforcement, per-viewer sync, optional camera,
installer, update check, keyboard shortcuts, wake lock, error states, accessibility pass. *Built
before the milestone:* three-seat capacity (§15.3), per-viewer sync (§12), keyboard shortcuts (§17.5),
the camera (§14.3, §28.41) and most of §20's error states. *Built after:* wake lock (§17.7, §28.104),
the accessibility pass (§17.6, §28.105), §14.2's mixing (voice volume, ducking, master mute,
per-person mute; §28.106), the update check (§21.2, §28.107), its tray notification (§21.2.2,
§28.109), the installer with the one-click install step (§21.2.3, §28.108), the compatibility
contract (§21.4, §28.119) and the mid-session "New version ready" notice (§21.3, §28.120).
*Left:* every one of these seen on a real connection. One install from a published release is now
done on this machine: a `0.0.0-a0` test build installed `v0.0.0-m1` with one `Update now` click
on the preview origin (§28.114) and again on the production origin with a viewer joined (§28.115).
No Windows publisher prompt appeared in either run; how Windows behaves for a machine that does
show one is still unproven. The tray icon is gone after the update (§28.116). The relaunched
companion keeps serving after the console window that started the old copy is closed: it opens its
own console window (§28.117). That check ran against a local release server, because the
`v0.0.0-m1` asset did not carry the fix. Release `v0.0.0-m2` now carries the fix (§28.118) and is
what `releases/latest` answers. The fix in the published asset was seen through an `Update now`
click on a real machine, on the production origin (§28.128).

---

## 24. Cost model

| Item | Cost |
|---|---|
| Site hosting, Workers, Durable Objects | 0 within free tier |
| STUN | 0 |
| TURN | 0 within 20 GB/mo, hard-capped so it cannot bill |
| Distribution | 0 (GitHub Releases) |
| Code signing | **not purchased** — the only real cost, accepted as a documented wart |

---

## 25. Out of scope for v1

Accounts, friend lists, history, recommendations, playlists, reactions, avatars, themes,
recordings, screen sharing, embedded subtitle tracks, external subtitles, 4+ viewers, mobile
apps, macOS, Safari, Linux, re-encoding, cloud storage of any kind, public broadcast links.

---

## 26. Decisions record

### Decided

1. **Name — CineDen.** Written as one word, capital C and D, never "Cine Den" with a space. The
   site reads it from one exported constant (`APP_NAME` in `packages/protocol`) so it is never
   hardcoded in a component; the constant holds `"CineDen"`. The informal nickname "the Den"
   may appear in copy, never as a wordmark.
2. **Capacity — 3 people total** (host + 2 viewers). Confirmed. §15.3 stands as written; at full
   occupancy the host's upload requirement is 2× the movie's bitrate.
3. **Platforms — Windows only for v1**, for the companion app and the tested browser set
   (§22.2). macOS is out of scope, not "supported but untested" (§25), and is revisited only
   after v1.
4. **Test setup — one machine at a time is the norm.** The second machine exists but is only
   occasionally available, so §22.4 defines the harness that makes verification
   single-machine by default.
5. **Toolchain** — npm workspaces, TypeScript strict, Vite, Vitest, Go for the companion app,
   one public GitHub repository.
6. **Companion app file picker — a path, not a native dialog.** Windows' `IFileOpenDialog` is COM
   vtable code whose whole result is one string, cannot be exercised without a person clicking it,
   and would pull cgo or `x/sys` into a binary that has to stay a single static build (§6.5). A
   file dragged into a console window is pasted in as text, so the picker is one read from stdin
   and costs no dependency (§28.17). Accepted cost: a double-click shows a console prompt, not a
   dialog, so the first-run instruction has to read clearly in text.

### Remaining

7. **QR code in the lobby.** Included by default; remove if it crowds the layout.
8. **Setup prerequisites.** Tracked in §27; none of them changes the design.

---

## 27. Setup prerequisites

| Need | Status | Notes |
|---|---|---|
| Node 24, npm 11, git | present | 24.19.0, 11.17.0, 2.56.0 on the build machine |
| Go toolchain | present | Go 1.27.4, with `C:\Program Files\Go\bin` on the user `PATH` (one entry, no duplicates, `REG_EXPAND_SZ` intact), so `go version` and `go vet` work in a newly opened Git Bash with no manual export. Built and ran the companion app for both spikes |
| ffmpeg | present | ffmpeg 9.1 full build via winget, used only to create test files and to run remux checks; never shipped and never called by the product. A newly opened shell has it on `PATH`; an already-running one needs the full path |
| Public GitHub repo `cineden` | exists, pushed, three releases | `https://github.com/KanishJain0/CineDen` is public; the whole history is on `main`, from the first M0 commit onward, with `origin` tracking it — the count is deliberately not written down here, because it goes stale with every commit. Sources and these two documents only: `Test Files/`, `companion/bin/`, `node_modules/`, `apps/web/dist/` and `*.log` are ignored, so no media, binaries or machine logs are in it. Tag `v0.0.0-m0` sits on `44b5fd2`, the last M0 commit, and carries release **M0 spike — companion build 0.0.0-m0** with `cineden-companion-windows-amd64.exe` (8,864,256 bytes, SHA-256 `8c6a624e…df9a7`) and `SHA256SUMS.txt`. Tag `v0.0.0-m1` sits on `b1170b4` and carries release **Companion build 0.0.0-m1 — one-click update** with `cineden-companion-windows-amd64.exe` (10,993,152 bytes, SHA-256 `7031316f…3587d`) and `SHA256SUMS.txt` (§28.111). Tag `v0.0.0-m2` sits on `381f6ea` and carries release **Companion build 0.0.0-m2 — console-close fix** with `cineden-companion-windows-amd64.exe` (10,994,688 bytes, SHA-256 `9058766c…9fb4`) and `SHA256SUMS.txt` (§28.118); `releases/latest` resolves to it, which is what §21.2 uses |
| Deployed site | temporary preview, published | `https://cineden-m0-spike-nle2u2-preview.freebuff.site` — this repository built and deployed to Freebuff Sites' **preview** environment to give §28.7 an HTTPS origin. It serves the app and the two spike pages, holds no data, has no custom domain and needs no login; it is a measurement harness, not a release, and nothing depends on it staying up. Republished once the M1 room service landed, built with `VITE_ROOM_ORIGIN` pointing at it (§28.19), so a room can be created on it and chat works; the movie still comes from the host's companion, which is why playback is proven on loopback. Republished again on 2026-12-01 from a bundle with §10.3/§10.4's relay cap and the three-seat voice (§28.22) — the deployed chunk carries the relay module and the page loads clean. Unpublishing it is Sites → Unpublish, one action, and its slot is the only thing that frees. Republished again on 2026-12-04 (§28.39) from a bundle carrying §28.37's `/turn/start` and the panel's new wording, so the phone that joins for the §22.2 pass loads the same code the PC runs. Republished again on 2026-12-09 (§28.71.2) with the headphones warning and the device switching, for the owner's phone. Republished again on 2026-12-28 (§28.110) from the `index-CMIUmZD-.js` bundle that carries §28.108's "Update now" lobby flow, so the live preview shows the one-click install UI |
| Production site | **published** | `https://cineden-m0-spike-nle2u2.freebuff.site` — deployed 2026-12-28 11:56 UTC (§28.112) from the same `sites.manifest.json` and the same `apps/web/dist` bundle the preview serves (`index-CMIUmZD-.js`, SHA-256 `73a2782a…ded6d`). `sites inspect` shows `published: true`; the preview under "Deployed site" stays up too |
| Room service (Durable Object) | **deployed** | `workers/room` implements §8 (see §28.19) and runs at `https://cineden-room.cineden.workers.dev`, published with `wrangler deploy` after the owner's one `wrangler login`. `scripts/evidence/08-room-service.mjs` passes **25/25** against both `wrangler dev` and that origin (`CINEDEN_ROOM=…`), twice each on 2026-11-28, and a movie played between two windows through it. It could not go through Sites' managed deployer, which takes one Worker plus static assets and no custom Durable Object classes, so it is its own Worker and the site points at it with `VITE_ROOM_ORIGIN`. Redeployed on 2026-12-04 (version `881e4093`) with §28.36/§28.37's relay: `TURN_UNLOCK` is a Worker secret, `TURN_KEY` is not deployed, and `/turn`, `/turn/start` and `/unlock` answer on that origin exactly as they do locally (§28.38) |
| wrangler | present | 4.169.0 as a root dev dependency, with `@cloudflare/workers-types` for the worker's typecheck. Runs the room service locally (`npm run room`, workerd on `127.0.0.1:8787`). Never shipped and never in the site's bundle |
| Cloudflare account | free plan, **in use** | SQLite-backed Durable Objects are free-tier eligible (~100k requests and ~13k GB-s per day), which covers §15.3's capacity at this scale. The account holds one Worker and its `Room` namespace (`cineden-room`, §28.19), created after `wrangler login` on 2026-11-28 and nothing else. That login is still the only setup step that needs a person; it is done, and deployments from here run unattended under the stored auth |
| TURN account | M2 | Metered Open Relay, free signup, email only, no card; 20 GB/mo, metered both ways (§10.4 caps a session below it) |
| Sample media (recipes: `scripts/make-test-files.sh`) | chosen, one gap | `WhatsApp Video …mp4` (0.85 MB) for fast iteration, `Ramaiya_Vastavaiya_(2013)_720p_BluRay.mp4` (1.03 GB) and `The.Avengers.2012.1080p…mkv` (3.11 GB) for real playback, plus `big-1080p-4gb.mp4` (**5.32 GiB**, 20 min 1080p30, `co64`), generated with ffmpeg to close §11.4 (§28.7). `big-1080p-4gb.mp4` has since been regenerated — 5,423,803,397 bytes, SHA-256 `03b2b9ba…c8fa3f4` — and is not the byte-identical file these runs used (§28.18). Still no 20 GB file, so throughput at that size is untested |
| Second machine | occasional | only for the four checks listed in §22.4 |

---

## 28. Amendments from M0 (2026-11-25)

Both spikes in §22.1 passed. What they measured, what running the three-seat player then turned
up, what porting the owner's design forced, settling §6.2's file picker, the first piece of
M1 and M2's voice have changed **twenty** things in this document. Each entry names the section it amends and
the measurement behind it: **§28.1–§28.9** come from the two spikes, **§28.10–§28.17** from the
product UI, from playing a real movie with three people, and from the companion's own build,
**§28.18** from the evidence itself changing under the log, **§28.19** from building §8's room
service, and **§28.20** from voice over its own connection. The ffmpeg recipes for
the test files and the browser snippets behind each measurement are in `scripts/`
(`scripts/README.md` says which snippet produces which number), so a clone can rerun them rather
than take them on trust. Owner-approved on this date; the naming rule in §26.1 and everything in `RULES.md` are
untouched.

### 28.1 §10.5 — the Service Worker serves windows, not open-ended ranges

A media element asks for `bytes=N-`, meaning "everything from here on". Answering that literally
buffered the whole file in the viewer's tab: **432 MB of JS heap and 421 MB received for a
1.03 GB file**, against RULE D6's 200 MB ceiling.

The Service Worker now answers at most `MEDIA_WINDOW` (8 MiB) per response, carrying a correct
`Content-Range` for the bytes it actually sent. Ending a partial response early is legal and the
element asks for the next window on its own. Measured afterwards: **23 MB at playback start,
3–19 MB during steady playback**, and seeks still work (a host seek to 3600 s was followed by the
viewer to 3609.8 s).

### 28.2 §9.4 — bytes never travel as JSON, and `rangeRes` does not exist

The old `rangeRes` frame implied a JSON message carrying binary data "in multiple frames". M0
built the simpler shape: `bulk` carries `[uint32 little-endian request id][payload ≤ 16 KiB]`
frames of raw bytes, and `ctrl` carries `rangeReq` / `rangeEnd` / `rangeErr` only. A range is a
stream of bulk frames terminated by one control message. 16 KiB chunks (D9) are unchanged; data
traffic stays off the control channel; the Service Worker never parses JSON for bytes.

### 28.3 §12.3 — `oneWayDelay` is mandatory

Measuring drift without the §12.2 clock sync put the viewer's expectation ahead of the host by
the sync delivery delay — about **0.6 s** on loopback, where the delay is microscopic. On a real
connection that error alone is larger than the whole 200 ms target of RULE A2. Drift is not
measured before §12.2 exists; its samples supply `oneWayDelay`.

### 28.4 §22.4 — both windows have to stay visible

A hidden tab in Chromium freezes its timers and pauses its media. With the host tab behind the
viewer tab, the host stopped reporting position and "drift" measured that pause: the playheads
separated by 10 s while the computed drift stayed at 317 ms. That is a property of the harness,
not the transport, but it makes a two-tab drift test meaningless.

The single-machine harness runs its two windows side by side, both visible, or drives both
headlessly. Drift figures taken with a tab hidden are discarded.

### 28.5 §7 — a wrong cross-reference

The route table pointed at "§16.3" for the player. Player layout is §17.3; §16 is chat and
presence. Corrected in place.

### 28.6 §6.3 / §17.4 — loopback access from a public origin

Two facts, measured against the deployed HTTPS origin:

- A `fetch` and a `<video src>` to `http://127.0.0.1:<port>` from an `https://` page **work**,
  because loopback is a potentially trustworthy origin. Chromium still logs a *mixed content*
  warning naming the loopback media element. That warning is expected and harmless: a clean
  console is not a requirement, and nobody should "fix" it by proxying media.
- No Local Network Access permission prompt appeared in the tested build. If a browser ships one
  enabled, loopback access waits on a user gesture, and the lobby gains exactly one explicit
  action — "Connect to the companion app" — before `app-missing` can be decided. Nothing else in
  the flow changes.

Also recorded: the companion app's origin allowlist must include the **deployed preview origin**,
not only the production and dev origins, because spikes run against a preview URL.

### 28.7 §11.4 / §27 — a file over 4 GiB with `co64` plays, and ffmpeg is present

§11.4 was the last media claim with no evidence behind it, because no file that large was on the
machine. ffmpeg 9.1 (winget, full build) generated one: `big-1080p-4gb.mp4`, 20 minutes of
1080p30 H.264/AAC — **5,423,803,397 bytes (5.05 GiB)**, 36 Mbps, SHA-256
`03b2b9bae1cc6c2fbfb9117c0117cc68d4249dd6882573b513c4a8b36c8fa3f4`. The container is
non-fragmented MP4 with `ftyp`, `moov` at offset 36 (`-movflags +faststart`) and **`co64`** in both
sample tables, no `stco`.

This is the re-encode described in §28.18, and **every row below was taken on it**: the witness
table from the page's own `Range` fetches, the timings from five fresh elements per row.

| Check | Result |
|---|---|
| Witness ranges, SHA-256 from disk vs the bytes the page received | **3/3 match** (offsets and hashes below) |
| Unsatisfiable range | **416** with `bytes */5423803397` |
| First frame / `canplay` | **119 ms / 119 ms** (median of 5, 97–150 ms; metadata at 45 ms) |
| Seek to 300 s / 600 s / 900 s | landed exactly, **380 / 215 / 281 ms** (median of 5) |
| Console errors | none |
| The witnesses and a playback pass re-run from a **public HTTPS page** | **3/3 byte-exact**, 416, first frame 287 ms, no CORS or Private Network Access error — measured block below |

How the timings were taken, because it changes what they mean: a bare `<video preload="auto">` on
the dev origin, `src` pointed at the companion's range endpoint, `performance.now()` from `src`
assignment to `loadeddata`/`canplay` and from `currentTime` assignment to `seeked`. Five elements
per row, medians reported; the spread is real and worth reading before quoting a number — `canplay`
97–150 ms, 300 s 277–435 ms, 600 s 139–249 ms, 900 s 166–342 ms. That is "about a third of a
second", not a stable figure, and each element benefits from the OS file cache the last one warmed.
The app's own player component was not exercised in this re-take.

**The HTTPS origin, measured.** §22.1's first pass condition is "an HTTPS page **on the real
site** reads byte ranges from `127.0.0.1`", and the half of it that loopback cannot exercise is
Private Network Access: a page at `http://127.0.0.1:5173` is in the same address space as the
companion, so Chrome neither preflights it nor sends an `Origin` the app could refuse. So this
repository was deployed as a temporary preview —
`https://cineden-m0-spike-nle2u2-preview.freebuff.site` (§27) — the companion was restarted with
`-site` that origin, and `/spike1` was opened from it with the pairing fragment in the URL.

| Check, from the public `https://` page | Result |
|---|---|
| Three witness ranges, hashed in the page against hashes taken from disk | **3/3 byte-exact** — 1 MiB each at the same three offsets, hashes below |
| Unsatisfiable range | **416**, `Content-Range: bytes */5423803397` |
| CORS preflight | **204** on `/file`, `/stat` and `/health`, before every ranged read |
| CORS or Private Network Access errors in the console | **none** |
| A permission prompt for local network access | **none appeared** in this Chromium |
| First frame / `canplay` | **287 ms / 287 ms**, one element |
| Seeks to 300 s / 600 s / 900 s | landed exactly, **245 / 141 / 152 ms** |
| Console | one *mixed content* warning per media element, exactly as §28.6 predicts; no errors |

The 287 ms is a single element on a cold page, against the 119 ms median of five on loopback; the
seek figures came from the same run and landed at 300.0016 s, 600.0005 s and 900.0005 s. A second
run after redeploying the same build gave 234 ms and 216/424/424 ms, so these are "a quarter to a
third of a second", not a stable figure — same reason §28.7 records the spread of the loopback
pass. The
witness hashes for this run, 1 MiB from offset 0, 2,711,901,698 and 5,422,754,821, are
`c8584b4236cf36e1f16dc677f2d45a6d5d663a3bf4ec0ea60d8857a9fa0a4d50`,
`dcdd68b17dfbdac768eb44bf51d739bee99bed1f180c62033849ab47b286aab4` and
`410bd97448a4edffad4800e97377420cde3c26896350aa5965048e4254eb4617`; each equals
`tail -c +<offset + 1> file | head -c 1048576 | sha256sum`. The witness *length* is the companion's
own choice and has since grown from 100,000 bytes to 1 MiB, which is why these three differ from the
three in the table below while sitting at the same offsets.

One limit of this record: the run captures response status, not request headers. The companion adds
`Access-Control-Allow-Private-Network: true` only when a preflight asks for it, and every preflight
was answered `204`, so whatever this browser asked for was answered — but "Chrome sent
`Access-Control-Request-Private-Network`" is inferred from that, not observed directly. The
observable claim is the one that matters for §6.3 and §22.1: **a public HTTPS page read byte-exact
ranges from `127.0.0.1` with no CORS error and no prompt, and played and sought past 4 GiB.**

The three witnesses are the ones the companion picks itself — the start, the middle, and 1 MiB
before the end — 100,000 bytes each, fetched by the page from the dev origin
`http://127.0.0.1:5173` with a `Range` header (206 on all three), hashed with `crypto.subtle`, and
compared against `tail -c +<offset + 1> file | head -c 100000 | sha256sum`:

| Offset | SHA-256 (disk = page) | Page received |
|---|---|---|
| 0 | `a9192fccdec9e04204226aa02e2a37ca64d61c13bf03b193eda282d5dd72fa4c` | 100,000, `bytes 0-99999/5423803397` |
| 2,711,901,698 | `9524b9def8710731346381f7d0b0e5cae9d02f2001066224bf889acd6e1b9d01` | 100,000, `bytes 2711901698-2712001697/5423803397` |
| 5,422,754,821 | `dc2f1e20f44a591f45fa3b42a9b721a79d6593488b3effb6231335639f10a592` | 100,000, `bytes 5422754821-5422854820/5423803397` |

The 900 s seek reads past byte 4,294,967,296, so the 32-bit boundary is crossed both in the
headless range check and in the media element's own index lookups, and the third witness sits
1.05 GiB beyond that boundary and is served byte-exact. §11.4 stands as written for files that
lack `co64`; a modern encoder's output needs neither the warning nor the remux.

ffmpeg is not shipped and never called by the product. It exists on the build machine only to
create test files.

### 28.8 §10.1 / §10.5 / §22.1 — the data channel and Service Worker path past 4 GiB

Spike 2 ran against `big-1080p-4gb.mp4` as it was then (5,707,866,905 bytes — the encode §28.18
replaced; the figures here do not depend on those bytes) with the companion app
serving it from loopback: one host tab and one viewer tab on the deployed preview origin, no room
service, no TURN.

**A finding before any number.** A `RTCPeerConnection` created with no ICE servers did not connect
on this machine. Signaling completed normally — join → offer → answer → ICE in about **6 ms** —
but every candidate was an mDNS `host` candidate, no candidate pair was ever nominated, and the
data channel closed without opening. Two peer connections inside a *single* tab timed out the same
way, in a fresh tab as well, so the cause is mDNS resolution on this machine and not the two-tab
harness. With `stun.cloudflare.com:3478` and `stun:stun.l.google.com:19302` (§10.1) ICE completes
on `srflx` and the session connects. That is why §10.1 now says the ICE servers are required.

| Measurement | Result |
|---|---|
| File as reported to the viewer | **5,707,866,905 bytes**, `video/mp4` (that encode — §28.18) |
| Playback from 0 | 12 ranges, 98 MB received, heap **17.7 MB** |
| Steady window at 1,063 s (≈5.1 GB) | 7.67 s advanced, **0 resyncs**, 30.3 MB, heap **17.6 MB** |
| Host seek → 1,000 s (≈4.86 GB) | host landed 1,001.5 s, viewer followed, 8 resyncs, drift peak **1,359 ms** |
| Host seek → 1,150 s (≈5.56 GB) | host landed 1,151.7 s, viewer followed, 1 more resync |
| Same-instant sample at 1,169 s | viewer **0.90 s behind**, reported drift **878 ms** |
| Pause at 1,177 s | viewer paused, **0.000 s** of movement, one pause event, no seek |
| Forced `play()` while the host was paused | paused again after **0.06 s** |
| Resume | 2.98 s in 2.6 s, drift **648 ms** |
| Session totals | **95 ranges**, **746 MB received** (766 MB sent), heap peak **27.7 MB** |
| Console | no errors |

What this does and does not prove:

- The byte path works past 4 GiB. The viewer played from offsets above 5.6 GB through the data
  channel and the Service Worker's 8 MiB windows — average **7.9 MB per range** — with heap an
  order of magnitude below RULE D6's 200 MB ceiling.
- Byte-exactness past 4 GiB is §28.7's result, not this one: playing at 1,187 s only implies those
  offsets were served correctly.
- Drift stayed between **0.45 s and 0.9 s**, not the 200 ms of RULE A2. The spike has no §12.2
  clock sync and no §12.4 rate correction, only the hard seek past 1 s, which is why resyncs settle
  near 9 (§28.3). This run proves the transport, not the sync engine.
- Post-seek readings overshoot for 2–4 s before settling, so only same-instant samples are quoted
  here. The same caution applies to any two-tab drift figure (§28.4).

### 28.9 §12.2 / §12.3 / §12.4 — clock sync and rate correction put drift near 0.1 s

§28.8 left one question open: the viewer trailed by **0.45–0.9 s** because the spike hard-seeked
past a second and corrected nothing below it. M0 now has §12.2's clock sync and §12.4's bands.

Clock sync is NTP-style on `ctrl` (`clockReq{t1}` → `clockRes{t1,t2}`): five samples 500 ms apart,
the lowest RTT kept, refreshed every 20 s, later samples refused past 2× the best RTT. Timestamps
come from `performance.timeOrigin + performance.now()`, because `Date.now()`'s 1 ms quantum is
wider than the whole loopback round trip. Drift uses the offset form of §12.3, and correction is
§12.4's table — 1.02–1.03 below 300 ms, up to 1.08 to a second, a seek past that — with
`preservesPitch`, a ±8% cap, a 5 s no-progress escalation to a seek, and a paused gap settled by a
seek on resume rather than a rate change.

Spike 2, two tabs on the local dev origin, companion app serving one viewer, no room service and
no TURN:

| Measurement | Result |
|---|---|
| Clock offset / RTT | **−0.05 … −0.75 ms / 0.8–1.1 ms** |
| Steady drift, 20 s window (viewer visible) | **81–122 ms**, median ~98 ms |
| Drift max | **307 ms**, join transient only |
| Hard seeks in ~90 s of playback | **0** |
| Injected 500 ms lag | closed to ~90 ms in ~5 s at rate ≤1.028, **0 seeks** |
| Injected 2.0 s lag | **1 seek**, rate reset, 48 ms after |
| Pause / resume | viewer held at 113.242 s (host 113.284 s), resumed without a click, 87 → 27 ms |
| Audio | AAC-LC 48 kHz stereo decoded at **24.1 kB/s = 1.005×** nominal |
| Video | **24.0 fps** presented, **0 dropped frames** over 22.5 s |
| Independent cross-check | viewer **110 ms** behind by paired clock reads, against **113 ms** reported |
| Session totals | 6 ranges, 46 MB received, heap 24 MB |

What this does and does not prove:

- RULE A2's 200 ms is met with room: 81–122 ms steady against 450–900 ms before, and the estimator
  is not self-confirming — paired clock reads taken independently of it agree within 3 ms of the
  reported drift.
- The bands do what §12.4 says. A 500 ms lag is closed by rate alone, never by a seek; only a gap
  past a second is seeked, and the rate returns to 1.0 afterwards.
- **Two defects the measurement exposed, both fixed.** The host broadcast a `play` event every time
  the browser paused and resumed its hidden tab, so viewers applied play events carrying no new
  position; and the viewer stayed paused until the next heartbeat when the browser paused it. Both
  cost hard seeks — resyncs climbed to 9 and drift sat at 0.45–0.9 s with them, and 0 resyncs in
  ~90 s without them.
- The audio question is answered as far as a single machine can answer it. One media clock drives
  both tracks, so audio and video cannot separate inside the element; the measurable risk was a
  seek or stall mid-playback, and the window above had neither, with audio decoding at 1.005× of
  its nominal bitrate and no dropped frames. **Nobody listened to it**: pitch-preserved nudges were
  never auditioned, and this is a 480 s clip rather than the whole feature.
- The quoted window had the viewer tab visible and the host tab hidden. A hidden host still loses a
  few milliseconds to each browser pause; across one 20 s window that appeared as **−133 ms** of
  negative drift, which the bands corrected without a seek. Figures taken with the *measured* tab
  hidden are not quoted (§28.4).
- The only 1080p movie on the machine is **HEVC Main 10 in Matroska**, which Chromium cannot decode,
  so the run used 480 s of it re-encoded to 8-bit H.264 High plus AAC-LC (1920×1040, 23.976 fps).
  Real content, browser-legible codec; a product path for 10-bit HEVC is not claimed by this result.

### 28.10 §17 — the owner's Lovable design becomes the product UI

The owner supplied `CineDen UI Codebase/` — a Lovable project on TanStack Start — and instructed
that its design be the product UI. The design is ported into `apps/web` as a client-side Vite app
with `@tanstack/react-router`; the Lovable SSR/nitro layer is **not** adopted, because §3 keeps the
site a static React + Vite build with no server of its own.

Ported: the lavender page / cherry action / forest ink palette, the display–sans–mono type scale,
the cover illustration, the landing hero, the join strip, the two file/companion steps, the lobby
with its illustrated sofa, the cinema player (top bar, chat, transport), and the ended screen.

Layout now in the tree, replacing §5's `src/ui` and `src/sync`:

```
apps/web/src/pages/                landing, new, join, room
apps/web/src/components/cineden/   product components, ported from the design
apps/web/src/components/ui/        the Radix primitives the design uses
apps/web/src/room/                 bus.ts (BroadcastChannel) and useRoom
apps/web/src/engine/               M0 transport and sync modules (was src/spike)
apps/web/src/sw.ts                 unchanged
```

Conformances made while porting, each forced by a rule:

| UI as supplied | Change | Rule |
|---|---|---|
| Four families (DM Sans, Bricolage Grotesque, Caveat, JetBrains Mono) served from `fonts.googleapis.com` | Self-hosted Fontsource packages; Caveat dropped, `.font-hand` renders the display face in italic | C5 (no remote fonts), F2 (two families plus the room-code mono) |
| Looping decoration: popcorn sway, tilting TV, 850 ms settle | One 200 ms settle when someone arrives; no looping animation | F6 |
| Hash-derived "QR", "Use a sample", "Demo: pretend the app is connected", "Plays smoothly · 14 Mbps", a public BigBuckBunny URL, an auto-joining "Sam", a 5 s auto-start | Removed: the file comes from `/stat`, presence from the room bus, playback from the engine | G3, F15, A1, A3 |
| Lovable error reporting and its script | Not ported | C5, C9 |
| 2.85 MB cover PNG | 187 KB WebP of the same image | page weight, not D6 |

What the port left real, rather than mocked: the room code is the hero element, presence is live,
both viewers appear on the sofa, chat and typing travel between tabs, and the host's play and pause
move every viewer.

Two gaps the port left, recorded so they are not silently missing:

- Not in this UI: voice and camera (§14), the pre-flight check (§13), and §15.2's QR code. Their
  controls were removed rather than left inert; the invite link is shown as text.
- §17.4 said the landing has no hero image. By the owner's instruction it now has one, with the
  join strip below it.

### 28.11 §17.3 / §20 — the player says what the host just did

- **Transport decisions are visible in the chat.** The host posts a system line for the decisions
  that move everyone: "Alex paused at 4:12.", "Alex skipped forward 5 seconds.", "Alex skipped
  back 5 seconds.", "Alex jumped to 3:59." Join and leave notices already came from the room bus.
  The player has ±5 s buttons beside play/pause for the same jumps, and a host seek now travels as
  its own `seek` event (§12.6) instead of waiting for the next heartbeat to be corrected.
- **A seat that arrives mid-movie joins the movie.** The host answers a new viewer's `hello` with a
  targeted `start`, so a reconnecting guest lands in the player at the host's position instead of
  on the couch waiting for a start that already happened. Measured: a viewer reloaded at 53.9 s
  went straight to the player, three seats in the header, and stayed within ~100 ms.

### 28.12 §12.5 — the movie waits for a viewer that has nothing to play

- **The buffering pause is implemented.** A viewer reports `buffer{buffering, ahead}` every
  500 ms, and at once on `waiting`, `playing` and `pause`. The first viewer with no data stops the
  host, which shows who it is holding the movie for. Measured on one machine as the movie started:
  the host held at **15.51 s for 4.8 s**, showing "Waiting for Sam." and then "Waiting for Kim.",
  and resumed at 15.68 s once both were playable. A viewer forced 40 s past its buffer paused the
  host on the next report.
- **Resumption cannot depend on the viewer alone.** §12.5's "resume when every viewer has 3 s
  ahead" is not the only way out: pausing the host also pauses the viewer, and a stopped element
  does not keep fetching — measured at 2.5 s ahead, held forever. The host therefore also resumes
  after **3 s of patience** once no viewer reports `buffering`. A viewer that is still dry never
  counts as ready, however long the wait.

### 28.13 §10.5 — a dead range stops in five seconds

The host used to wait up to 15 s for a full bulk buffer to drain, which is how long one range could
hold a viewer up after the host had gone away. The ceiling is now **5 s**, and a closing `bulk`
channel rejects the range immediately instead of waiting out that clock. 1 MiB in 5 s is
~1.7 Mbit/s, below what this movie needs to play at all, so the shorter limit cannot cut off a
connection that was working.

**Correction (2026-11-28).** The wait had a race this run did not reach: the listener was added
*after* the water-mark check, so a buffer that fell below the low mark in between fired its event
once, with nobody listening, and the range was abandoned five seconds later while the channel was
perfectly healthy (§28.19 has the trace). A slow consumer and a dead one are not the same thing. The
wait now re-checks `bufferedAmount` after subscribing, and — separately — a range that does fail is
resumed from the last byte the viewer received instead of ending the movie.

Both halves were then exercised against a live `bulk` channel, timestamping every rejection: with
the counter held above the water mark, five ranges in a row were abandoned at **5000, 5001, 5017,
5016 and 5005 ms**, and closing the peer 4 ms into a sixth wait rejected it with "viewer
disconnected" **10 ms** later, with no timer fire at all. The honest version — a link that
genuinely stalls — is not obtainable on one machine: the receiver's browser accepts the whole
1 MiB into its own queue immediately, so a page reading one message every 250 ms still drains
`bufferedAmount` to 0 within ~1.1 s. Under that real slow consumer the longest wait was **4.7 s**,
and startup produced **36** waits at ~1.05 MiB that every one ended on `bufferedamountlow` with
**no** timer firing — the half that matters in normal operation: the ceiling is not trigger-happy.

### 28.14 §22.1 — the 20-minute file plays end to end

§22.1's bytes-to-video row asks for a 20-minute 1080p file with no audio drift, and only 22.5 s of
audio had ever been measured. The 5.32 GiB, 1200 s file was played start to finish by a host and a
viewer, sampled every 10 s: 120 and 119 samples, none paused, both ending on "That's the end."
Audio (`webkitAudioDecodedByteCount` against the container's 127,964 b/s = 15,995.5 B/s) ran at
**1.00004×** media time on the host — the accumulated audio position moved **0.053 s** across
19.8 minutes, every 10 s window between 0.997 and 1.0026 — and **1.0006×** on the viewer, where
the entire 0.7 s excess came from one 10 s window at t≈1010 s decoding 1.068×; every other window
was nominal. The viewer's audio otherwise sits ~2.5 s of decode-ahead from its playhead, which is
buffering, not drift. This bounds the audio *rate*; it is not a lipsync measurement, because the
browser exposes no audio clock, only decoded bytes, so a constant A/V offset would be invisible.

### 28.15 §7 / §10.1 — three seats, and a host that can come back

- **The transport carries two viewers** (§10.1, §15.3): each gets its own `RTCPeerConnection`
  with its own `ctrl` and `bulk` channels, addressed by peer id on the signaling channel. A third
  arrival is told "This room is full. It holds three people." Nothing is shared between viewer
  channels, so one viewer's stall or stop cannot delay the other's ranges; the host reads the file
  once per range per viewer.
- Measured on one machine, host plus two viewer tabs, every tab sampled against `Date.now()`:
  **Sam 70 ms** and **Kim 94 ms** behind the host before a pause; **77–92 ms** and **88–96 ms**
  after resuming. A host pause held the host at 156.508 s and both viewers at 156.426 s and
  156.427 s with **0.000 s** of movement.
- Measured with host and viewer tabs on this machine, sampling both at the same wall-clock instant
  over 5 s: the viewer sat **45 ms behind** the host, and a host pause held both at 89.73 s.
- **Measurement caveat.** Both viewer tabs were background in that three-tab window, and a
  backgrounded tab can suspend its media element. On the first run that appeared as a 5–10 s
  freeze at the first 8 MiB window boundary, which looked like a transport stall. Re-run with a
  viewer tab focused, media advanced **52.011 s over 52.000 s of wall clock** through the same
  boundary with **0 paused samples**, so the freeze was tab suspension, not the transport. As
  §28.4 says, figures taken while a measured tab is suspended are discarded.
- **Presence outlasts a background tab.** A hidden tab's timers are throttled to once a minute, so
  a 12 s staleness window emptied the host's sofa while the guests were still sitting there. Seats
  now go stale at 90 s, a tab announces itself again the moment it becomes visible, and a viewer
  that unloads says goodbye from `pagehide` instead of waiting to be pruned.
- **A host that reloads comes back as the host.** The role rides in the fragment (`&host=1`) beside
  the pairing, so a reload does not turn the host into a guest and disband the room; the file is
  re-read from `/stat`. Viewers are not sent a goodbye by that reload, and a room-wide `bye` from
  the host now has a 4 s grace before it ends the room for everyone.
- **A host that reloads mid-movie rejoins the movie.** The returning host has no room state, so a
  viewer answers its `hello` with a `handoff` carrying the playhead and the host seeks there before
  playing. Measured with three tabs at 44 s: the host reloaded, named itself again and resumed at
  72 s, with both guests back on `connected to host`, `bytesReceived` climbing, and drift at
  **+117 ms** and **+33 ms** after the §12.4 hard seek. The seconds a guest plays from its own
  buffer while the host is away are lost to the handoff, which carries the position as of the
  host's return. Viewers also retry a join that opened nothing and rebuild their peer connection
  when the host's goes away, so a restarted host engine is picked up without a reload.
- **An idle room keeps its seats.** The case that started this — seats vanishing after several
  minutes — was left unverified when the 90 s window was chosen. It has since been run: an idle
  lobby with every room tab hidden behind a fourth tab still showed all three people on the sofa
  on all three tabs at 0 s, 4 min 16 s and 7 min 50 s, with the host's Start button still enabled.
  The run crosses Chromium's five-minute intensive-throttling threshold, which is the threshold
  the 90 s window is sized against.

### 28.16 §8 — the room code is a `BroadcastChannel`, for now

Rooms are found through a `BroadcastChannel` named after the code, so a code works between tabs of
one browser only. §8's room service is still to come; the pages never learn the difference.

### 28.17 §6.2 — the companion is handed a path, not a native dialog

§6.2 planned a Windows `IFileOpenDialog` and named drag-and-drop only as the fallback if the
first half-day spike found the dialog too expensive. It is: the dialog is COM — `CoCreateInstance`,
then `Show` and `GetResult` through hand-built vtable slots — for an answer of one string, and in
a Go binary that must stay a single static build with no runtime dependencies (§6.5) it means cgo
or vendoring `x/sys/windows`. It also cannot be tested by anything but a person clicking it, so a
spike could prove only that it compiles. The fallback became the decision (§26.6).

The picker is therefore the console Windows already provides: a file dragged into a console window
is pasted into it as text, quoted when the path has spaces. With no file argument the companion
prints one prompt on stderr and reads a line from stdin, dropping surrounding quotes. The read is
bounded at 64 KiB, so a paste that is not a path is refused instead of taken into memory; a
dropped file, a typed path, Explorer's `Copy as path` and a path argument all arrive the same way.

Measured with the built binary, piping a quoted path with spaces in it:

- `"C:\…\Test Files\WhatsApp Video 2025-03-23 at 17.45.38_3e0ca89c.mp4"` on stdin printed
  `file : WhatsApp Video …mp4 (852809 bytes, video/mp4)`; `/health` answered, `/s/<token>/stat`
  reported the same size, and `Range: bytes=400000-499999` returned **206 with 100,000 bytes**
  whose SHA-256 matches those 100,000 bytes read off disk (D8).
- An empty line and a closed stdin both print the same prompt and exit **1**, with
  `no file chosen…` on stderr and **0 bytes on stdout** — a failed choice never prints a pairing
  link.
- A path argument behaves exactly as before, and flags still precede the path (`§28.7`'s run used
  that form).

What this costs: a double-clicked executable shows a console prompt rather than a dialog, and a
file dropped onto the executable arrives as the argument with no picker either way — the console
shows the pairing link. That is the trade for a picker that is eighteen lines, dependency-free and
testable without a person in the loop.

### 28.18 §27 / §28.7 — `big-1080p-4gb.mp4` is a fresh encode, not the file those runs read

While the recipes were being moved into `scripts/`, the 10-second smoke test of
`make-test-files.sh` was run before that script had learned to send smoke output to its own
filename, and it wrote to the sample's real path. The 5,707,866,905-byte file (§28.7, §28.8,
§28.14) was replaced. What sits there now is the same recipe encoded again, and it finished:
**5,423,803,397 bytes** (5.05 GiB, 5.0% smaller), 1200.000 s, 36,158,689 b/s total, 1080p30 H.264
Constrained Baseline at 36,021,880 b/s, mono AAC 48 kHz at **127,964 b/s** — the same audio rate as
the file these runs used — and `+faststart` with `co64`, verified at the end of the encode. Its
SHA-256 is `03b2b9bae1cc6c2fbfb9117c0117cc68d4249dd6882573b513c4a8b36c8fa3f4`, which is how a later
re-take can tell whether it is looking at this file or at yet another encode. Same shape,
**different bytes**.

Which entries care:

- **§28.7 has been re-taken on this file and no longer carries a caveat.** Its witnesses are now
  `0`, `2,711,901,698` and `5,422,754,821` — start, middle, and 1 MiB before the end, as the
  companion chooses them — and all three hash identically from disk and from the page, with the
  416 answering `bytes */5423803397`. Its timing rows were re-taken on this file too, and §28.7 now
  records the method and the spread alongside the medians.
- **§28.8 is unaffected.** Its 12 and 95 ranges, 746 MB, 0.90 s, 878 ms and 17.7 MB heap depend
  on the file being past 4 GiB and ~38 Mbit/s, not on which frames encode the bytes.
- **§28.14 stands as it is, which was not a given.** The run divided decoded bytes by the
  container's 127,964 b/s, and the re-encode happens to land on exactly that rate, so the
  denominator still holds — for this file. It is still the container's number, not a constant:
  `ffprobe` on whatever file is played, before comparing. With the old bytes the result was
  1.00004× (host) and 1.0006× (viewer).
- **§28.13's 5000 ms ceiling, §28.15's drift and presence, §28.12's buffering pause and §28.1's
  memory windows do not depend on these bytes** — they measured the transport, the clock or a heap,
  and the three-seat and presence runs used the 8-minute file — so they stand as measured.
- **§28.17's 100,000-byte hash is a different file** — the 0.85 MB clip — and is unaffected.

Recorded rather than tidied away because the whole point of `scripts/` is that these numbers can
be re-taken: a recipe that writes over an artifact while being tried out is exactly how evidence
stops matching its log. The script now refuses to overwrite an existing output without
`CINEDEN_FORCE=1`, and `CINEDEN_SECONDS` smoke tests write `big-<n>s.mp4`.

### 28.19 §8 / §9 — the room service exists, and a room is a relay

M0 found rooms through a `BroadcastChannel` named after the code, so a code worked between tabs of
one browser and nowhere else (§28.16). M1 needs the service, and it is now in the repository:
`workers/room` is a Worker with one `Room` Durable Object per code, `packages/protocol/src/room.ts`
is the single vocabulary both sides import, and `apps/web/src/room/bus.ts` opens a socket instead of
a browser channel. `apps/web/src/engine/signal.ts` rides the same socket, so an SDP offer, an ICE
candidate, a chat line and a "Sam paused at 4:12" notice all travel to the same three people
through §8.1's object. One tab, one socket: the object seats a socket, so a second connection for
the same person would be a second member — the page layer shares one connection per room code and
counts its users.

**Why a relay and not §9.2's verbs.** The pages already speak a peer vocabulary that carries more
than §9.2 lists: a `hello` every 4s that doubles as the heartbeat, `probe`/`here` so a joiner can
ask whether a host exists without taking a seat, `start`, `notice`, `handoff` and `ended`. Three
seats and seven minutes idle were measured on exactly that vocabulary (§28.15). Replacing it with
server-authoritative seats would rewrite the lobby and the presence rules for no change a person
could see (A5, I1). So the object answers precisely what needs one authority in one place —

- `hello`: seats the socket, enforces §15.3's capacity before announcing anyone, records presence,
  and sends §9.3's `welcome` (`you`, `code`, `members`, `protocol`) once;
- `probe`: answered by the room itself — a socket asking whether a host is there is told the
  host's name and stays unseated, so the join page no longer depends on a host tab happening to
  answer;
- `bye` and a closed socket: give the seat back and tell the room;
- `chat` and `typing`: applied to the seat's *name*, never the sender's claim, and rate-limited by
  §8.5 (10 chat frames per 10s, one typing per 2s, 20 signalling frames per 10s);
- everything else: relayed verbatim to the room's other **seated** sockets. That is §8.1's "relay
  signaling" and "relay chat and typing events" line, with the room's own start/stop decisions as
  one more kind of peer message.

If the lobby ever needs the server's member list, §9.2/§9.3's `join`/`left`/`signal` naming is what
this converges to; `welcome` already carries that list.

**Four decisions it forced, each with the case that forced it.**

- **90s staleness, not 40s (§8.4).** Chromium throttles a hidden tab's timers to about once a
  minute, and §28.15 measured three seats surviving 7 min 50s idle with the client's 90s window. A
  40s server sweep would empty a seat its owner is still sitting on. The alarm stays at 60s (§8.4)
  and only prunes; when the last seat is gone and no socket is left it deletes the object's storage.
- **One host, and only a *stale* one can be replaced.** A host that reloads comes back with a new
  id (§28.15) and its old socket is already closed, so the new host takes the room at once instead
  of waiting out the ghost. A host whose socket is still open cannot be evicted: without that check
  any guest could take the room by announcing `role: 'host'`, and a live-takeover was reproducible
  before the check existed.
- **Identities stay client-generated.** `welcome.you` echoes the id the socket gave, and the pages
  keep addressing peers by their own ids (§10.1). Server-assigned identities would touch every peer
  path for no gain in a three-person room; the object still refuses a second live host and cannot be
  made to carry a name it did not see.
- **An unseated socket hears nothing.** The first version broadcast to every connection in the
  room, which meant the fourth person — refused a seat with `full`, socket still open — could sit
  there reading the chat. A refused guest reading the room is a leak, not a membership question.
  Broadcasts now go only to sockets holding a seat; the prober gets its one `here` directly, and
  the check for it was added to the script.
- **Nothing is stored.** The object writes `{alarmAt}` and nothing else (§8.3). Names and chat live
  in its memory and die with it, which is the shape RULES C1/C4 and A4 promise.

**Deployed.** The object runs at `https://cineden-room.cineden.workers.dev` — Worker `cineden-room`,
one `Room` class bound at the `ROOM` Durable Object namespace, SQLite-backed, on the owner's free
tier (account `aivideoworkshop00@gmail.com`, `wrangler deploy` after the owner's one browser login).
It cannot go through Sites' managed deployer, which takes one Worker plus static assets and no
custom Durable Object classes, so it is its own Worker and the site points at it with
`VITE_ROOM_ORIGIN`. The site's `/ws` proxy is still the cleaner long-term shape (§8.1) and is what a
custom domain would want; the env var is what shipped, because a proxied socket would put the site
Worker in the path of every heartbeat for no gain at three people.

**Evidence — `scripts/evidence/08-room-service.mjs`, 25 assertions, `node` only, no account.**
The same 25 pass against `npm run room` (workerd on `127.0.0.1:8787`) and against the deployed origin
(`CINEDEN_ROOM=https://cineden-room.cineden.workers.dev`), two runs each on 2026-11-28. Health
reports protocol 1; a host is seated
and welcomed with its code and one member; a second live host is refused; a viewer is seated beside
it; the host hears the arrival and the viewer receives the host's file in the same `hello`; the
third seat is given out and a fourth socket is refused with `full`; chat reaches the other seats with
the *seat's* name even when the frame claims another; typing is relayed once and not twice; a
15-message flood is cut to exactly 10; an offer and an ICE candidate are relayed verbatim; a probe
is answered with the host and is not seated; neither the prober nor the refused fourth socket
receives the chat; a `bye` frees the seat for a new viewer; a closed socket frees it too; a
heartbeat is relayed as presence; a reloaded host takes a room whose host socket closed; a plain
GET on the socket route is 426 and a malformed code is refused.

**A movie playing through the socket in two windows** — `scripts/evidence/09-two-windows.mjs`,
22/22 on 2026-11-28. Two separate Chrome profiles (`scripts/evidence/cdp.mjs` drives both over the
DevTools protocol, so no OS-level input is synthesised) sit side by side as two visible windows,
960×760 at x=0 and x=980: the host creates a room from `/new` with the 8-minute H.264 file from
the companion, the viewer joins from `/join/<code>`, the lobby counts the seat in, and the host
presses Start movie. Measured over 19.69 s of wall clock and 38 samples in which both playheads were
moving: host 0.29 s → 19.99 s (19.69 s of movie), viewer 0.51 s → 20.08 s (19.57 s), drift median
**94 ms** and worst **264 ms**, viewer `readyState` 4 throughout. That is §28.9's method and §22.1's
A2 bar (≤1 s) on the socket transport, with the peer path removed: no browser channel, no
`RTCPeerConnection`, every start/stop/seek/notice frame through the `Room` object. The chat round
trip is in the same pass — the viewer sends a line, the host's window shows it under the seat's
name.

**A room service that is not there says so.** `PROBE_MS = 1600` in `join.tsx` timed the whole room
probe, and a refused handshake took the full 1.6 s, so a stopped service looked like an ended room:
"That room has ended" for a server that was simply down. The transport now reports a `RoomLink`
(`connecting` | `open` | `unreachable`) separately from what it knows about the room — a close
before the socket ever opened is `unreachable`, a close after an open socket is `connecting` while it
retries — and the join page arms its 1600 ms probe timer only once the link is `open`, re-probing on
every reopen. `room.tsx` gates its `gone` screen on `link === 'open'` for the same reason, and shows
an unreachable screen while the link is down. Checked both ways with
`09b-join-offline.mjs` (`CINEDEN_EXPECT`): with the service stopped the page reads "We can't reach
the room service" in **1.7 s**, 3/3; with the service up and no host in that room it reads "That room
has ended" in **3.5 s**, 3/3 — the two states are now told apart, which the old message could not do.

**A dropped socket, and the room coming back** — `scripts/evidence/10-reconnect.mjs`, **28/28** on
2026-11-28. A host and a viewer sit in a lobby over the socket; the script owns the room service and
kills its whole process tree mid-room (`taskkill /T` on its own `npm run room`), then starts it
again. What the two pages did:

- about **7.2 s** after the kill both showed "Can't reach the room service." — not "That room has
  ended", which is the distinction the join page already made and the room screen now makes too;
- neither document lost the marker it set before the outage (`window.__cinedenMarker`), so nothing
  reloaded — the retry loop reopened the socket in place;
- the service answered again **13.7 s** after the restart began, and **13.9 s** later both pages were
  back in the same room, the viewer on the sofa under the host's name and the host's lobby showing
  the viewer seated again;
- the host then pressed Start movie and the viewer played it (`readyState` 4), and chat went both
  ways — so the recovered socket carries start, signalling and chat, not just presence;
- the service was killed a second time **while the movie was playing**. The lobby's outage screen
  is not on screen then, so the player carries its own: a quiet pill at the top of the picture,
  "Room service unreachable, reconnecting…", which appeared **5.0 s** after the kill on both windows,
  while the movie kept playing (the picture is peer to peer; the socket only carries the room), and
  disappeared **8.9 s** after the service came back. Neither window reloaded, neither said the room
  ended, and chat still went both ways after that second rejoin.

The pill lives in `Watching`, which now receives the link beside the room's members: `room.tsx`
already gates its full-page outage screen on `phase === 'waiting'`, so the two never overlap, and the
pill is `role="status"` with the same sentence in the player's screen-reader line. It says nothing
about the movie because the movie does not depend on the socket — a stalled picture is the engine's
`buffering` state, which is a different thing and still says "Waiting for the connection."

**One tab offline.** The last case is a single tab losing its network mid-movie, through the DevTools
protocol (`Network.emulateNetworkConditions`), with the other window left alone. What that switch
does, measured: it blocks the tab's own requests — a `fetch` to the room origin from that page fails
with "Failed to fetch" — but it does **not** tear down a WebSocket that is already open. The room
socket is not a request, so the page kept chatting while nominally offline, and the indicator never
appeared, correctly: from the socket's point of view nothing was wrong yet. That is a property of
the emulation, not of the transport, and it matches a real machine: a laptop whose Wi-Fi disappears
keeps a TCP socket that looks open until something times it out.

So the test does the offline part for real and then lets the socket die the way it can: the tab goes
offline, the room service stops under it. The offline tab showed the indicator **5.1 s** later; while
the service was still down, coming back online did not clear it; once the service answered, the
indicator went **10.1 s** after the tab came back and the same document was in the room chat again,
without a reload. Two things follow for M1: the indicator is per tab, as it should be, and a tab whose network merely
vanishes without its socket closing was not detected by these runs — the liveness watchdog that now
covers that case is measured below. Killing the service on both tabs (the earlier pass) is what
covers detection here.

A socket that opens and then drops reports `connecting` while it retries, and only after 5 s without
a successful handshake (`LOST_MS`) does it report `unreachable`; the retry itself is every second in
both states, so this changes what a person is told and never how soon the socket comes back. The
room service keeps no state across a restart (it is in memory, §8.3), so the room is rebuilt from
the tabs' own `hello`s: the seats and names return because each page re-announces itself, and the
chat history survives because it lives in the page. (An earlier attempt did not show the viewer
playing within 60 s of the restart; that was the range failure explained below, not the restart. The
seat check that run also failed was a race in the script, fixed with a wait.)

**Why the viewer's movie stopped 18 s in, and the three bugs behind it.** Two reconnect runs ended
with the viewer on "The connection dropped while reading the movie"; a trace ring (`lib/trace.ts`,
read back by `10-reconnect.mjs` as `window.__cinedenTrace`) gave the chain in one run: the control
channel opened, **5.7 s** later the host logged `range 2 failed: bulk channel did not drain in 5s`,
the viewer logged the matching `rangeErr`, and the Service Worker's stream died, which the element
reports as `MEDIA_ERR_NETWORK`. Three defects, none of them in the network:

1. **The five-second ceiling could fire on a healthy channel.** `sendBulk` checks `bufferedAmount`
   and only then adds the `bufferedamountlow` listener; a buffer that crosses the low mark in
   between fires its event once, unheard, and the timer ends a range that was draining fine. That is
   §28.13's ceiling, corrected there. The wait now re-checks after subscribing.
2. **One range error killed the movie.** The viewer closed the Service Worker stream on any
   `rangeErr`, and the element never recovers from that; the retry the transport already does for a
   dropped peer did not exist for a dropped range. A range is now resumed from the byte it stopped
   at, three times, before the stream is failed.
3. **Ranges in flight were not resumed after a peer reconnect.** `openConnection` replaces the
   `RTCPeerConnection` and its channels, but nothing re-asked for the bytes the old one had not
   delivered, so a reconnect mid-range stalled the stream for the Service Worker's 15 s and then
   errored it. Every open channel now re-requests what is left of each active range. The host also
   kept a dead peer in its map and ignored the viewer's retry `join` as a duplicate; a join for a
   peer whose channels are not open now replaces it.

Measured after the fixes: `09-two-windows.mjs` **22/22** twice (38 samples over 19.83 s, drift median
**-22 ms**, worst **305 ms**; then median **-77 ms**, worst **86 ms** over 19.70 s of playback), and
`10-reconnect.mjs` **28/28** three times, with no `rangeErr` in the trace and the movie surviving
both the service stop and the offline tab. The retry path itself was not exercised in those runs — no range failed — so it is measured below,
with a failure forced from the harness.

**Three more defects the same reading pass turned up**, all fixed:

- **A seat could be evicted by its own old socket.** The room worker kept one seat object per id and
  let a newer socket take it over; the old socket's `bye` or close then deleted that seat, because it
  still pointed at the same object. `bye`, close, chat and typing now require `seat.socket === socket`.
- **The join page could still say "that room has ended" for a service outage.** Its 1600 ms probe
  timer was stopped for `unreachable` but not for `connecting`, so a socket that dropped mid-probe
  spent the room's answer time on a link that was down. Any link that is not `open` stops the timer.
- **A blackholed service stayed "Connecting..." forever.** A refused connection closes and reports
  `unreachable`; a dropped one escalates after 5 s; but a handshake that never completes produces no
  close at all. An 8 s handshake ceiling now closes it, which lands in the same `unreachable` state.
- **The invite link 404d on the deployed site.** The Worker only served static assets, so
  `/join/K7M2QF` — the URL the lobby tells people to share — was a 404, and only `/` worked. A
  navigation that misses the assets now falls back to `index.html`; a script or image still 404s.
  Checked on the preview: `/join/ABCDEF` and `/room/ABCDEF` answer 200 with the app, `/assets/nope.js`
  still 404s.

**The retry, measured rather than read.** `09-two-windows.mjs` now fails one bulk frame mid-movie,
and no product code carries a test hook: the harness replaces `RTCDataChannel.prototype.send` in the
host page through the DevTools protocol, so the first frame of a `bulk` range throws in the place
§28.13's ceiling throws, the host's own `serveRange` catches it, and everything after that is the
product. Three runs on 2026-11-30 passed **27/27**, the last of them after the cancelled-range change
below:

- host and viewer traced the same failure in the same millisecond —
  `host: range 3 failed: Error: forced range failure (evidence)` and
  `viewer: range 3 retry 1 from 8470528`;
- the viewer asked for the range again from byte **8,470,528** — a non-zero offset in the file, so
  the stream continued rather than restarting — with `v.error` `null` and `readyState` 4 throughout;
- the playhead crossed the fault and kept moving: 19.66 s of movie over 19.66 s of wall clock in
  that run, drift median **-66 ms**, worst **155 ms** (earlier runs: **-52 ms** / **232 ms** and
  **-20 ms** / **36 ms**, resuming at 17,072,128 and 11,272,192 — the offset is wherever the element
  was reading when the fault landed, which is the point);
- the fault is asserted to fire exactly once, so the rest of the run is the product's normal path.

What it does not prove: that the resumed bytes are byte-exact. The element is the evidence — a
duplicated or skipped byte in an H.264 stream breaks demuxing rather than passing quietly — and a
range that reaches `rangeEnd` is still only read in the engine, not measured. One run of the same
script (the one before the last) missed only its startup `readyState` row: the viewer was still
0.77 s behind the host after its start seek and dipped while it refilled. That is startup, not the
retry — the immediate re-run passed with a 155 ms worst drift — but it is a flake in the harness
worth knowing about.

**A socket that goes silent, and the watchdog that names it.** A dropped connection gives the page a
`close`; a network that vanishes, or a middlebox that drops the flow, gives it nothing at all: the
socket stays `OPEN` and silent, and nothing above it can tell that from a room where nobody is
talking. That was the gap this section recorded, and it is now closed in three pieces:

- `RoomPing`/`RoomPong` live in `packages/protocol/src/room.ts`, and `Room` answers a `ping` itself
  (`workers/room/src/room.ts`) — before the socket holds a seat, so a prober or a refused fourth
  person can ask too, and a `pong` says nothing about the room;
- `bus.ts` remembers the time of the last frame of any kind and, on a 1 s tick, sends a `ping` after
  **4 s** of quiet and gives up after **12 s** (`PING_MS`, `SILENCE_MS`): it reports `unreachable`
  and closes the socket. Closing is the point — nothing can be sent on a silent socket and nothing
  can come back on it — so the existing one-second retry is what recovers it. A `pong` is answered
  and filtered out before the pages see it;
- a hidden tab is not a silent one: Chromium throttles its timers but still delivers socket
  messages, and a delivered frame updates the clock the throttled tick reads.

`scripts/evidence/11-silent-socket.mjs`, **17/17** on 2026-11-30, produces the silence honestly: the
service listens on 8788 behind a TCP proxy on 8787, and the proxy's `hold` pauses both directions of
the open connections without closing either end, so no FIN reaches the page and its socket stays
`OPEN`. Measured with host and viewer in the player:

- the player's pill appeared **11.0 s** after the hold — the 12 s silence window less the second
  since the last frame — on both windows, with nothing closed to trigger it;
- the movie kept playing through it, 1.9 s → 13.0 s of playhead with `v.error` `null`, and neither
  page reloaded or said the room had ended: the picture is peer to peer and does not depend on the
  room socket;
- releasing the proxy cleared the pill in **1.1 s**, the viewer was seated again in the same
  document, chat went both ways over the recovered socket, and the movie never stopped.

The limit is the network: the silence is real at the TCP level, but it is a paused relay on loopback,
not Wi-Fi loss between two machines, and the seat comeback is the same rebuild from `hello`s that
`10-reconnect.mjs` already measures.

**Deployed (2026-11-30).** `wrangler deploy` put this Worker live — Version
`01955fab-c476-484e-8cd7-8db6d48f9065` — so `ping` is answered at
`wss://cineden-room.cineden.workers.dev/ws`, checked from Node
(`{"t":"pong","at":12345}`) and again from the republished preview's own origin. The preview was
built with `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev` and redeployed (site
`d84b8b58-…`, preview, `index-Danjz3ry.js`, `viewer-BqHw6cxc.js` carrying the origin). On that
deployed page a join to a code nobody hosts reached "That room has ended.", which the page only
says once the room socket is `open` and its probe has finished — so the deployed bundle's transport,
watchdog included, is talking to the deployed Worker. The page load reported no console errors.
Playing a movie from the deployed origin is still impossible: the companion answers on loopback
only, which is §22.2's gate, not a regression.

**A cancelled range is not a failed one.** The silent-socket run's trace also showed
`host: range 1 failed: Error: bulk channel did not drain in 5s` at startup, for a range the viewer's
element had already abandoned (`viewer: rangeErr` with no retry line, because its Service Worker had
cancelled it). The 5 s ceiling cannot see a cancel — the channel stops draining precisely because
nobody wants the bytes — so `serveRange` now tells the two apart: a `catch` that finds the id in
`peer.cancelled` returns quietly instead of tracing a failure and sending `rangeErr`. The wait
itself still runs out its five seconds, but the range is abandoned either way.

**Three windows of the product over the socket**, on `http://127.0.0.1:5173` with the room service
on `127.0.0.1:8787`: a room created from `/new` (`Q4NV9A`), a second tab joined from `/join/Q4NV9A`,
a third in the same way, and every lobby showed the same three people in the same roles — Alex
labelled Host on the others' sofas — with the seat counter going 2 spots → 1 spot → "0 spots left on
the sofa". The third join used the room's own probe answer, which is the path §28.15's host-answering
probe did not have.

**Not verified, and why.** The steady-state heartbeat loop was not observed in a browser: the
automation window is off-screen, so both tabs reported `document.hidden === true`, Chromium froze
their timers *and their CSS animations* (an exit animation never finished, so a Radix overlay stayed
on screen and blocked pointer input until the flow was driven by script). That is §28.4's caveat
with a second symptom, not a product finding. `09-two-windows.mjs` sidesteps it by using real,
visible windows with a separate profile each. Also unverified: reconnect after a real network drop,
two machines, and any deployment of the two-window path — the playback proof above is on loopback
because a companion serves `127.0.0.1` and a deployed HTTPS host cannot reach it (mixed content); a
deployed site can create rooms and chat, but its movie still comes from the companion.

**What is left for M1.** Nothing on the service: it is deployed, the site is built with
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev` and republished, and the two-window
movie above played through it. What M1 still owes is §22.2 over a real network — two machines, a
real broadband path, and the companion on the host's own computer — which is the same pass that
would exercise reconnect. The Worker that answers `ping` is deployed and the preview carries the
matching client, so the two are in step; a later transport change still needs
`npm run deploy --workspace @cineden/room` beside the site's own deploy.
`wrangler` and `@cloudflare/workers-types` are root dev dependencies only;
neither reaches the site's bundle or the companion app.

Owner-authorised on 2026-11-28 as part of closing M0 and starting M1; the naming rule in §26.1 and
everything in `RULES.md` are untouched.

## 28.20 Voice on its own connection (2026-11-30)

§14.1's voice, built and measured on one machine. **What was built:** `engine/voice.ts` opens one
`RTCPeerConnection` per pair whose only media is one Opus track in each direction (32 kbps mono,
echo cancellation, noise suppression, automatic gain), so a saturated bulk channel cannot delay a
sentence. The handshake travels the room socket the movie already uses, tagged `voice`, because one
socket per tab is the room's own rule (§8) — a second connection would be a second seat. The host
offers when a viewer's `join` arrives, the viewer answers with `sendrecv` set on the offered
transceiver, and the mic is attached later with `replaceTrack`, which needs no renegotiation and is
what makes the microphone optional. Push-to-talk is on `V` and on the mic button; a released key, a
pointer leaving the button, and a window losing focus all close it. The microphone is opened on the
first hold and never before.

**The measurement.** `12-voice.mjs` drives the same two visible windows `09` uses, with Chrome's
fake capture device (`--use-fake-device-for-media-stream`), and reads the inbound level from
`getStats()`. It passed **27/27** twice. The viewer's inbound peak from the host's tone was 0.0614
and the host's from the guest's was 1.0 and 0.0156 across runs, against a 0.01 threshold, with both
floors back at 0 after release; the microphone traces are empty until the first key press in both
tabs; and the movie kept playing throughout (host 5.4 s → 18.0 s, viewer 5.4 s → 18.0 s in one run,
0.6 s → 14.2 s in the other).

**Two defects the run forced, both fixed at the cause.** The first run left a silent room: the
viewer had no voice connection at all, because the host offers once per `join` and that one frame
was lost in the moment the page mounted. A viewer now asks (`join`, tagged `voice`) every 3 s until
it has a connection, and the host re-offers when its peer is dead or has sat unconnected for 8 s.
The second run connected, but only on the retry: both traces sat in `connecting` for ten seconds
because ICE gathering starts the instant the local description is set, so the first candidates
reached the other side before the offer did and were dropped. Candidates that arrive before a
remote description now wait in a queue and are flushed the moment it exists. After the fix the
first offer connected in both directions with no retry: the host's connection came up 3.2 s after
it offered, and the viewer's 0.3 s after it answered.

**The third seat (2026-12-01).** §14.1 says one connection per pair, and a full room (§15.3) has
three pairs, so the host is not the only peer once a second guest arrives — the guests have to reach
each other. The first build could not: the viewer answered only offers addressed to it and filed
every candidate under `host`, so a guest offering to a guest would have answered into the host's
connection. Offers now carry their sender (`offer{to, from, sdp}`; additive, so `PROTOCOL_VERSION`
does not move), and all three seats run the same rules: a `join` is offered to by whoever is already
in the room, the arrival only answers (which is what keeps two offers from racing for one pair), and
offers, answers and candidates are filed under the seat that sent them. The guest↔guest connection
also had nowhere to fit in `SIGNAL_LIMIT`: four connections per tab (a movie and a voice connection
to each of two other seats) turn ICE gathering into a burst of thirty-odd frames, so §8.5's limit is
60 per 10 s (§28.22).

**The measurement, extended.** `12-voice.mjs` now opens three windows — a host and two guests — and
passed **38/38** twice. The host and both guests each reported `connected: 2`, and the traces show
the first guest
offering to the third's seat id directly, not through the host. With the third guest holding `V`,
the host's inbound peak was 0.0156 and **the other guest's was 0.0156 too** — the pair that never
involves the host carried speech — and both went back to 0 on release. The two-window assertions all
still pass in the same run, so the mesh did not disturb the pair it replaced.

**Reviewed with fresh eyes, one simplification and two corrections.** The remote-audio element had
two ways of being created — `element(id)` at peer setup and a fallback branch in `attachRemote` that
re-parented and re-styled a second one — and the fallback was unreachable, since every peer is built
with its element; it now reuses `peer.audio` or asks for the cached element and does nothing else.
The corrections were the two above: an offer that did not say who sent it, and a viewer's ask loop
that stopped as soon as the host answered, leaving a lost guest↔guest offer unrepaired.

**What was not verified.** The microphone was Chrome's test tone, not a real device, and no relay
was involved: packets never left the machine. Three seats were measured in one browser on one
machine, which is a mesh of three connections but not three networks (§22.2). §14.2's mixing
(separate voice volume, ducking, per-person mute), the open-mic toggle, input device selection and
§14.3's camera are unbuilt, as §14.1 says.

**A note for the dev server.** Vite's hot reload can hand a tab a second copy of a module, and one
run's host trace showed two offers for two different seat ids with only one live viewer in the room.
`openSignal` sharing by room code means one socket either way, but a reloaded module makes a new
seat id; a built bundle cannot. The evidence scripts are run against whichever server is up, so a
`?t=` module instance is a dev-server artefact to be aware of, not a product state.
## 28.21 The relay, wired to a real account (2026-11-30)

§10.1's fourth ICE server, and the piece M2 could not close without it: a TURN account. The relay is
Metered's Open Relay free tier (20 GB/month), and its credential now reaches the app.

**What was built.** The room service answers `GET /turn` with the ICE list a tab should use, and
nothing else. `engine/ice.ts` fetches it once per tab — through the same origin rule the room socket
uses — and returns STUN first, relay second, so the relay stays the fallback it is meant to be. All
four peer connections ask it: the host's movie connection, the viewer's, and both directions of
§14.1's voice connection. A service with no relay configured answers **204** and the tab falls back
to `ICE_SERVERS` alone, which is what the site did before; a failed fetch is *not* cached, so the
next connection asks again instead of staying relay-less for the session. The credential never
reaches the bundle: `TURN_USERNAME` and `TURN_CREDENTIAL` are Worker secrets and `TURN_URLS` is a
Worker var.

**Why the credential is configured and not fetched from Metered.** The first version asked Metered's
own credential API from the Worker. It worked under `wrangler dev` (HTTP 200, five entries) and
failed on the deployed service with **530** — Cloudflare's own edge refusing the request, which
`wrangler tail` showed as `turn: upstream answered 530`. The account's app host carries an
underscore (`cine_den.metered.live`); that host resolves from public resolvers (1.1.1.1 and 8.8.8.8
both return the Azure Front Door CNAME chain) and the same URL answers from this machine, so the
difference is the Worker's egress, not DNS. Rather than keep a path that only works where it is not
needed, the service serves the credential its account issued. The API key secret was deleted from
the Worker afterwards, so nothing dead is left holding it. The relay's own URLs are Metered's global
`relay.metered.ca` hosts — UDP and TCP on 80, UDP on 443, and `turns:` on 443 for a network that
inspects TLS.

**The measurement.** `13-relay.mjs` passes **4/4** twice: once against `wrangler dev` on 8787 and
once against `https://cineden-room.cineden.workers.dev` after the deploy. It builds two connections
in one page with `iceTransportPolicy: 'relay'`, which forbids host and server-reflexive candidates,
so a connection is proof the relay carried it: relay candidates on both sides, the data channel
opened, and `getStats()` naming a nominated **relay ↔ relay** pair. The movie path was re-run against
the changed client and `09-two-windows.mjs` passed **27/27** (median drift 58 ms, worst 59 ms over
19.78 s), so awaiting the ICE list on connection setup costs nothing that the drift figure can see.

**What was not verified, and what is not built.** Nothing measured the relay's *throughput*: the
proof runs a data channel with no payload on it, so a movie over the relay is untested. §10.3's
detection (announce a relayed session in the UI) and §10.4's cap (warn at 80%, stop at 6 GB) are
still unbuilt — the relay is offered and used, but nothing counts the bytes, so today a relayed
session draws on the account's 20 GB without a warning or a floor. That is the next piece of M2, and
it is now measurable because the relay exists. §22.2's forced-relay pass on a real network (block
UDP so TURN is the only path) is still the second machine's job. The published preview site was not
republished at this point, so for a few hours the relay was live on the room service while the
deployed page still ran the old bundle; that was closed the next day (§28.22).

## 28.22 The relay's cap, and a room that talks (2026-12-01)

§10.3's announcement and §10.4's cap, the last of M2, plus the voice the third seat needed.

**What was built.** `engine/relay.ts` samples `getStats()` once a second, takes the *nominated
succeeded* candidate pair, and asks both ends' `candidateType`. Any relayed pair makes the session
relayed, which puts **Relayed** in the player header (§20) and switches the counting on: the bytes
added are the pair's `bytesSent + bytesReceived`, which is what the provider meters for that pair,
because the other end's egress is this end's ingress. A pair change starts a new baseline rather than
adding a foreign total. At 80% of 6 GB the page says so once, with `relay-warn`; at 100% the host
pauses and both sides show `relay-cap`. The budget is the host's (A3): it is where the session's spend
is known, its pause is what the viewers already follow (§12.6), and it tells them the reason with one
`ctrl` frame (`relay{spent, bytes, limit}`, additive) so a viewer is never paused by something it
cannot name. Viewers keep no count of their own: one `relay{mode, spent, bytes, limit}` frame when
the mode changes, again when the allowance runs out, and to each peer that joins late. That was not
the first design — a viewer budget ran in parallel as a backstop — and it was cut after the run
showed the two paths only ever agreed, which is a second timer and a second source of truth for
nothing.

**The harness, and the four things it forced.** `14-relay-cap.mjs` runs a real movie through the
relay: both pages get `iceTransportPolicy: 'relay'`, so nothing but TURN can connect. It passes
**22/22**, twice. Each of the four failures before that was a real defect:

- The cap override was lost on the host. An `evaluate` sets globals in the current document, and the
  pairing screen hands over to the lobby with a full page load, so the host ran with 6 GB while the
  viewer ran with the harness's figure. `cdp.mjs`'s `window()` now takes an init script
  (`Page.addScriptToEvaluateOnNewDocument`), and the run asserts the flags survived the hand-over.
- The "Relayed" label did not read as `Relayed`. It was styled `uppercase`, and `innerText` returns
  text as rendered, so the page said RELAYED while §20's copy says Relayed. The transform is gone.
- A cap under the first prefetch stops the movie before it plays. At 8 MB the viewer's first media
  windows spent the budget during the initial fill, the host paused, and the viewer never reached a
  playing state. The cap is now lowered *after* playback starts, to the bytes already counted plus
  1.5 MB, because the relay's throughput also swung by more than an order of magnitude between runs:
  an absolute figure either landed inside the prefetch or was never reached.
- The viewer could not say why it had stopped. With the host's cap lowered, the viewer's own budget
  stayed at 6 GB, so its overlay never appeared — the pause arrived with no reason. Hence the `relay`
  control frame above; the run asserts the viewer's own cap was *not* the one that fired.

**The measurement.** The host reports `mode: "relayed"` and the 6 GB default before anything is
touched, the viewer shows Relayed from the host's frame, and bytes accrue with playback. The two runs
that carry the result: cap **2,837,736** warned at 2,362,070 (83%) with `spent` false and no stop copy
on screen, then stopped at 3,374,120; cap **6,241,006** had one poll carry the count past both lines
at 6,986,738, which the run accepts only because the count really is past the cap. Both stops paused
the host and put "Relay limit reached for this session…" on both pages, the viewer's copy arriving
over `ctrl`.

The percentages are not tidy because the count moves in whole media windows: a single poll can cross
80% and 100% together, which is what happened in one of the two runs. At the product's 6 GB one
window is 0.13% of the cap, so there the two crossings are minutes apart; the harness tolerates the
fused case only when the count is past the cap.

**What the relayed movie costs.** Through the free tier from this machine the film ran at roughly
0.7 Mbit/s against the file's 2.2 Mbit/s — a single 30 MB cap attempt moved 15.3 MB in three minutes
— so a relayed session is slower as well as metered. That figure is throughput observed at the app's
own range requests, not a controlled benchmark: nothing here varies the path or the window size.

**Also changed, and why.** §8.5's signalling limit is 60 per 10 s instead of 20, and the figure is
measured rather than guessed: one connection created with the ICE list the room service serves gathers
**9 candidates** (2 host, 1 srflx, 6 relay) in this network, each of them its own frame, so a full
room's host spends 4 × (1 offer + 9) = 40 frames in the connection burst and 52 if one offer is
retried, before the viewers' repair asks. 20 provably dropped candidates — and a dropped candidate is
a pair that never forms — while 60 covers that burst with one retry to spare. `12-voice.mjs` grew a
third window for the same reason and passes **38/38** (§28.20). The room service was redeployed
(version `585a4146-d86e-481b-aaa5-f43680545331`, same `/turn` secrets) and the preview site was
republished from a bundle built with `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev`;
the deployed chunk carries the relay module, the page loads with no console errors, and its assets
all answer 200.

**What was not verified, and what is not built.** No session actually spent 6 GB: the run lowers the
cap and exercises the same comparison, not the same number. The voice connections are **not** counted by §10.4, which the first draft of this note claimed they
were: the budget watches the movie connection to each viewer, and voice is a separate
`RTCPeerConnection` per pair (§14.1). §10.4 now says so plainly and sizes what is left out. §13's pre-flight "this file will exceed the relay's remaining allowance
within 30 minutes" and the companion's optional monthly counter are unbuilt, so the cap is a session
floor and not a monthly one. §22.2's forced-relay pass on a real network is still the second
machine's job, and the relayed movie was never driven at a second real network's latency.

## 28.23 Safari says so, and the cap states what it counts (2026-12-01)

Two corrections, both about a claim the product made and did not keep.

**The gate.** RULES J6 requires Safari to say it is unsupported. Until now nothing checked, so an
iPhone that joined a room reached the player, got no `<video>` data through the Service Worker
pattern of §10.5, and failed with no explanation. `lib/platform.ts` answers the question once, before
anything renders, and `main.tsx` renders §20.4's `safari` copy in place of the router instead of the
app. The check is on the engine and not the badge: every browser on iOS is WebKit — Chrome, Firefox
and Edge there are wrappers — so Chrome on an iPhone is the same gap and says the same thing, and
iPadOS 13's desktop-Safari agent is caught by the touch check. Desktop Safari is the only other
engine carrying `Safari` without naming a Chromium or Firefox build. The second line says what to do
instead, because a dead end with no next step is what the rule exists to prevent.

**The count.** §10.4 said the 6 GB cap covers "relayed traffic", and §28.22 said voice "rides the
same budget by intent". Neither was true: the budget watches each movie connection a host opens, and
voice is a separate `RTCPeerConnection` per pair, so voice never entered the figure. The choice was
to count it or to say it is not counted. It is not counted, and §10.4 now says so with the size of
the omission (~0.23 GB over four hours at capacity with every mic open). Counting it properly would
put a counter in every tab: at capacity, the guest↔guest voice connection never crosses the host,
and the host is the only tab holding the session's budget (A3). A cap that misses a third of its
connections is not more honest for trying.

**How it was checked.** Not by a harness and not by a test file — by the deployed page, rendered in
headless Chrome with the agent overridden, which exercises the shipped bundle rather than a copy of
the check. With an iPhone 17.5 Safari agent the DOM holds `Safari isn't supported yet` and the second
line and **no** landing page; with an Android 14 Chrome agent the landing page renders normally, so
the Android seat is not gated by mistake. A desktop Chrome load of the same origin shows the landing
page and logs no console errors. What is **not** verified: a real iPhone and a real Safari, which is
the only test that covers iOS's own engine rather than a spoofed agent string.

**What this does not change.** No behaviour in the relay path moved, so §28.22's 22/22 and the movie
runs stand.

## 28.24 Before anything plays: the pre-flight (2026-12-01)

§13, the last automatic gate before M2 can be called done.

**What it does.** The host's screen enters, and before the movie starts it measures the connection,
reads the film's bitrate, and decides. The measurement is three seconds of random 16 KiB frames pushed
through the same `bulk` channels the movie uses, under the same §10.2 backpressure rule, so the figure
describes the path the movie will actually travel rather than what a speed test says about the ISP.
The judging is pure arithmetic in `engine/preflight.ts`: `need = bitrate × viewers`, headroom is that
and voice subtracted from the measured rate, the bands are §13.5's 1.5× and 1.0×, and §13.6 replaces
the whole question when the session is relayed — remaining allowance ÷ (bitrate × viewers) under 30
minutes is a refusal, not a warning, because a session that stops at the cap stops in the middle of
the film.

**Three defects the first runs found.** All three were silent, and all three would have shipped:

- **The probe measured nothing at all.** `ready` arrives when the companion answers `/stat`, which on
a fresh room is before the first viewer has a channel, and `every()` on an empty peer map is true, so
the wait returned immediately and the verdict was `unknown` with `mbps: 0`. The wait now requires a
non-empty set of open channels and gives up after 10 s.
- **The probe measured the movie, not the connection.** The host sent `stat` the moment `ctrl` opened,
so the viewer started filling the same channel with 8 MiB windows and the probe queued behind that
backlog. Measured on loopback: **4.0 Mbps** before, **7.7 Mbps** after holding `stat` until the probe
finished, with the same film and the same machine. `stat` is now released by the pre-flight or by
`startPlayback`, whichever comes first, and a late joiner gets it on `ctrl` open as before.
- **The probe credited itself with queued bytes.** Bytes still sitting in the channel's buffer have
not crossed the connection; the count now subtracts `bufferedAmount` at the end.

**The measurement.** A two-tab room on this machine, the 480 s / 127 MB film at **2.22 Mbps**, one
viewer: verdict `smooth`, header `movie 2.2 Mbps · voice 0.1 · connection 5.8 Mbps · 3.6 Mbps
headroom`, toast "Plays smoothly.", and the movie playing and in sync 16 s later. A second run of the
same build measured **7.7 Mbps** with the same verdict. Those figures are a floor, not a benchmark:
the viewer tab was hidden behind the host tab, and §22.4 already says a hidden tab stops serving; a
fresh local data channel with the same send loop moved **32.6 MB in 3.0 s (86.7 Mbps, all of it
arriving)**, so the gap is the harness's visibility, not the path. A real number needs the phone
and a real network.

**What was not verified, at the time.** The refusal path: forcing a relayed session with a cap small
enough to fail the 30-minute rule needed the forced-relay harness of §28.22 wired to the pre-flight's
projection, and that was not built. It was built the same day and the refusal is now measured (§28.25),
which is how a defect that stopped the refusal from ever firing was found. The `slow` verdict and its
**Start anyway** panel were reached the same day (§28.28). Still unbuilt at the time: §13.2's
viewer-side half (built later, §28.121), §13.3's camera reservation and §13.7's camera term (§13). Nothing here was measured on a connection whose capacity a movie
actually strains, which is what §22.2's pass is for.

---

## 28.25 §13.6's refusal, and the four defects in the way (2026-12-01)

§28.24 could measure a connection that was fast enough and a connection that was not; it could not
reach the one verdict that stops the movie outright. `scripts/evidence/15-preflight.mjs` reaches it
with nothing new in the product: `__cinedenForceRelay` puts both pages on `iceTransportPolicy: 'relay'`
(§28.22) so the session is relayed and nothing else, and `__cinedenRelayCap` lowers the allowance to
**20 MB** before either page mounts. At the film's 2.22 Mbit/s that is about a minute of playback, so
§13.6's thirty-minute rule has to refuse it.

**It did not, and the run is why.** Three defects and one missing sentence, all of them silent:

- **The projection was off by a million.** `relaySecondsLeft` divided a byte allowance by a bitrate in
  Mbit/s over eight — megabytes per second — and returned the allowance in *seconds* six orders of
  magnitude too large. The first run's projection for 20 MB was **72,162,090 s**, which is two years
  and four months, so `relay-short` could not fire for any allowance a real session would ever reach:
  6 GB projected as 21,600,000 s. The bitrate is now converted to bytes per second in the same line,
  with the conversion written down so it cannot quietly go away again.
- **`unknown` had the first word.** The verdict chain began with "no measurable number means unknown",
  so a relayed room whose probe moved nothing fell through to `unknown` and *started the movie* — the
  one case where the relay question must decide. It can move nothing in three seconds because the
  probe's grain is a 1 MiB chunk under a 1 MiB high-water mark: on a relay carrying 0.7 Mbit/s the
  subtraction of queued bytes leaves zero. §13.6's question is about the allowance, not the rate, so
  `relay-short` is now decided before the probe's number, and `unknown` covers the rest.
- **A refusal handed the viewers the file.** `preflight()` released `stat` on its way out whatever the
  verdict, so a refused room had its viewer open the media source and pull an 8 MiB window through
  the same relay that was too small — 4.9 MB of it in the run that showed this. `stat` is now held on
  `relay-short`; the only bytes the relay carries afterwards are the probe's own and its transport
  overhead.
- **Nobody told the guests.** The host saw the panel; the viewers saw **Following Alex**, `0:00 / 0:00`
  and **Paused**, with no reason. At the time §13.2's viewer-side half was not built, so the refusal
  now goes into the room as a system line: "Alex stopped before starting: The relay has about 1
  minute of this file left. Playback stops at that limit, so it won't start." (the viewer's own
  panel came in §28.121; the chat line stays).

The copy also said "about 1 minutes" for a 67-second projection; the plural now follows the number.

**The measurement.** `15-preflight.mjs`, **21/21**, twice (20/21, 20/21, then 21/21 as the fixes
landed): the harness's allowance in force (`limit: 20000000`), `mode: "relayed"`, `verdict:
"relay-short"` with **61–72 s** of playback left against §13.6's 1,800, the sentence on screen, **no
Start anyway**, the host paused at `0:00` and still paused at `0:00` ten seconds later, the viewer's
`<video>` with no `src` at all, and the room's chat carrying the reason to the guest. `09-two-windows`
re-passed **27/27** afterwards, so the reordering and the held `stat` did not cost the ordinary start.

**What was not verified.** A relay with a real six gigabytes behind it — this is the same code path at
a cap small enough to reach inside one run (§22.4, as §28.22 did for the stop). The `slow` verdict and
the probe's rate were reached the same day (§28.28), on an emulated slow channel rather than a real
one; no run has measured a link whose capacity a film strains.

---

## 28.26 Chrome on iOS is let in (2026-12-01)

§28.23's gate keyed on the engine and refused every browser on iOS, because all of them are WebKit.
The owner's phone is an iPhone, with Chrome, and met §20.4's "Safari isn't supported yet" while using
a browser called Chrome: correct about the engine, wrong about the product, since it turns away an
icon the visitor installed and has no way to say "this has never been tried".

**What was built.** `lib/platform.ts` answers with three states instead of two. Safari — desktop, or
iOS without CriOS/FxiOS/EdgiOS/OPiOS in the agent — is still `blocked` and still gets §20.4's copy in
place of the app. An iOS browser that is not Safari is `untested`: the app loads, and one line sits at
the bottom of the page — "iPhone and iPad aren't tested yet — the movie may not play. A
Windows PC in Chrome, Edge or Firefox is the supported seat." It is `pointer-events-none`, so it
cannot swallow a tap. Everything else is `ok` and unchanged.

**How it was checked.** Ten checks in real Chrome windows with the agent overridden on the command
line, so the shipped check runs rather than a copy of it: an iPhone 17.5 **Safari** agent gets
"Safari isn't supported yet" and no landing page; the same phone with **CriOS/126** gets the landing
page, no Safari copy and the untested notice; desktop Chrome gets the landing page and no notice.
The line sat over the player's controls at phone widths; that was fixed and measured separately
(§28.28).

**What was not verified.** A real iPhone in either app. Whether WebKit's Service Worker will feed a
`<video>` the 206 of §10.5 is exactly what the notice does not promise, and the phone in the owner's
hand is the only thing that can answer it.

---

## 28.27 The room code field says what was typed (2026-12-01)

From the owner's phone test: typing the six-character code on a phone keyboard reset the field on
every keystroke — typing a digit left only that digit. The field was controlled, and its `onChange`
wrote a cleaned value back on each event. A phone keyboard holds a composition (autocorrect,
predictive text) between keystrokes; rewriting the element's value underneath it makes the keyboard
replace the field with the composition it was holding, which is the reported symptom.

**The fix.** The field is uncontrolled — `defaultValue`, and React stops rewriting it — while the
`code` state still carries the cleaned six characters that the **Join room** button and the route
read. `autoCapitalize="characters"`, `autoCorrect="off"` and `spellCheck={false}` keep the keyboard
from composing in the first place, and the text is tidied to upper case on blur, where no composition
is in flight.

**How it was checked.** Six keystrokes fed to the field one at a time in Chrome: the value grows
`k`, `k7`, `k7m`, `k7m2`, `k7m2q`, `k7m2qf` — nothing is replaced — the Join button enables at six
characters, and the field reads `K7M2QF` after blur.

**What was not verified.** The phone keyboard that produced it. The change removes the rewrite that
caused the symptom rather than reproducing the composition, so the confirmation is another phone
run.

---

## 28.28 A slow link is called slow, and the notice stops covering the player (2026-12-01)

§28.25 recorded the `slow` verdict as the one §13 path nothing had reached, and the owner's phone
test showed why it was hard to reach: the panel reported **0 Mbps** on a link that was slow rather
than absent. Two faults produced that symptom; a third change made in the same commit did not, and
was cut on review.

**Zero was read as "nothing measured".** `judge` treated `mbps === 0` as `unknown`, and `unknown`
starts the movie. A zero rate with a viewer on the other end is not an absence of measurement: it is
the worst connection there is, and three seconds crossing nothing is §13.5's `slow`, which the host
may override. `unknown` is now reserved for what it says — no viewer channel, or no bitrate from the
file.

**"0.0" was printed for 0.048 Mbps.** `fmtMbps` kept one decimal below 10, so any link under
50 kbit/s read as zero. Below 1 Mbps it now keeps two decimals, and a figure under 0.005 prints as
`<0.01` rather than a zero that cannot be told from no measurement.

**The probe was changed, then changed back.** The first version of this entry claimed the probe
"erased a slow path's bytes": it queued up to the film's 1 MiB high-water mark and subtracted
whatever was still queued after three seconds, and the claim was that three seconds of a slow link
is smaller than that buffer, so the subtraction could leave nothing. That was wrong, and the fix
rested on it. What is queued was also counted in what was sent, so `bytes − queued` is the bytes
that crossed at *any* queue depth: a shallow queue does not make a slow link measurable and a deep
one does not hide it. A second version gave the probe a 64 KiB queue that doubled with what the path
accepted, plus a 500 ms flush for the tail; both were removed on review, and the probe is the simple
one again.

**Why the evidence could not settle it.** `16-preflight-slow.mjs` passes on either probe: it measured
**0.5993 Mbps** before the review and **0.5991 Mbps** after, because the emulated queue drains at the
same rate whichever depth the sender chooses. The forced-relay path is the only place the two builds
differed, and it is the one place where the figure cannot be trusted: the same loopback TURN pair
measured **0** (the version §28.25 describes), **0.263** with the shallow queue, and **8.31 Mbps**
with the plain probe after the revert — three numbers for one path, none of them validated against a
known rate. The relay's verdict comes from its allowance, not its rate, so nothing in the product
depends on that figure; §22.2's real-network pass is what can say whether the probe is right. Until
then the simpler probe is the one that ships.

**How it was checked.** `scripts/evidence/16-preflight-slow.mjs`, **24/24** (three times, and once
23/24 — see below). No real
slow link exists on this machine, so the harness emulates the transport's queue: `bufferedAmount` is
reported as bytes sent minus what a **0.6 Mbit/s** link would have carried, which is exactly what a
slow `RTCDataChannel` shows its sender, and the emulation ends the moment `__cinedenPreflight` is
recorded so the movie itself crosses the real path. It first asserts the two decisions against the
shipped module — `judge` with a zero rate and one viewer is `slow`, with no viewer is `unknown`, and
`fmtMbps(0.048)` is `"0.05"` — then runs a two-tab room on the local film. What it proves is the
verdict, the panel and the click; the probe's arithmetic is the same before and after the review, so
this harness is not evidence for it. It measured **0.599 Mbps**
against a 0.6 Mbit/s emulated link, `verdict: "slow"`, `mode: "direct"`, need 2.22 Mbps and
**−1.68 Mbps** headroom; the panel read "This needs about 2.2 Mbps. The connection is giving 0.6.
Playback will keep stopping.", **Start anyway** was offered, the host stayed paused at `0:00` five
seconds later with no start behind the panel, and after the host clicked it the movie played and the
guest followed (`at` 1.06 s on both).

**It also found a click bug in the panel.** The stage underneath the panels is the host's
click-to-play area, and the click on **Start anyway** bubbled into it: the button started the movie
and the stage's handler paused it in the same click, so the room chat said "Alex paused at 0:00." and
the panel's decision appeared to do nothing. The stage now ignores clicks that come from a `button`,
`a`, `input` or `textarea`. The first two runs failed 22/24 on exactly this; `15-preflight.mjs`
re-passed **21/21** afterwards and `09-two-windows.mjs` re-passed **27/27**, so neither the reordered
verdict nor the click fix cost the ordinary start. One `16` run failed 23/24 with the *viewer's* own
`<video>` reporting `PIPELINE_ERROR_READ` at 13.7 s — a media pipeline error, not a pre-flight
result — and the next run was clean. It has been seen once and is not explained; it is recorded here
rather than dismissed.

**The `PIPELINE_ERROR_READ`, followed up (2026-12-02).** Three further `16` runs were taken to see
whether it recurs: **two passed 24/24**, and the third failed **14/24** for a different reason — the
probe ran with `viewers: 0` (and so `unknown`, which starts the movie) because **Start movie** was
clicked between the guest's room join and its data channel opening, which is the verdict behaving
as written rather than a fault. The `PIPELINE_ERROR_READ` did not recur. The harness cannot be the
cause of it: the host releases `stat` to the viewers only *after* `__cinedenPreflight` is set
(`host.ts`), and a viewer requests no media before `stat`, so no movie byte ever crossed the
emulated 0.6 Mbit/s queue. What is left is the viewer's Service-Worker-fed range stream itself — a
`start-error` (503), the 15 s stall, or a range that exhausted its three retries — any of which ends
the media response early, which is exactly what the browser reports as `PIPELINE_ERROR_READ`. None
of those three was observed, and the event log that would have named them recorded nothing usable,
so the honest state is: **not reproduced in four further attempts, not ruled out as a real
one-in-many failure**, and the next occurrence should be caught with a page-level recorder rather
than a summary of the final state.

**The iOS notice had nowhere to be.** §28.26's line was fixed to the bottom of the page on the
argument that nothing below it was a target. At phone widths the player's controls are: a 390×844
viewport with an iPhone **CriOS/126** agent and the notice 50 px tall put **Back 5 seconds, Play,
Forward 5 seconds, Volume, Hold to talk and Fullscreen** at `bottom: 822` — underneath the line. The
notice now measures itself into `--untested-bar` and `styles.css` shortens every full-height screen
by that much, so the controls stop above it: the same screen reports `scrollHeight: 844` (no page
scroll added), the notice at `top: 795`, and the lowest control at **778** with the chat open and
**772** with it collapsed — zero overlapping controls either way. Removing the reservation at
runtime brought all six back under the line, which is what makes the fix the thing that moved them.
The landing page and the lobby, scrolled to its bottom, were measured the same way and clear as well.
That check was a temporary script; the numbers above are what it printed.

**What was not verified.** A real slow connection: the 0.6 Mbit/s link is a queue model, so what is
proven is the verdict's mapping, the panel, the click and the notice — not any network's capacity.
The probe's absolute figure on a relayed path has ranged from 0 to 8.31 Mbps across builds of the
same code path and has never been checked against a known rate; that is what §22.2's pass is for, and
until it runs the number should be read as an order of magnitude, not a measurement. The phone
notice was measured in desktop Chrome with the agent and viewport overridden, not on an iPhone, and
the safe-area inset at the bottom of a real screen is still untested. The single
`PIPELINE_ERROR_READ` above is one observation, not a diagnosis.

---

## 28.29 The relay has a hard monthly ceiling, and §22.2 gets one run of it (2026-12-02)

**Superseded in part (§28.32, §28.33):** the ceiling described below was the **500 MB** trial. The
account now holds **TURN FREE · 20 GB** (§28.32), and §28.33's reading — **449 MB** spent,
**≈19.6 GB** left, renewing **Jan 3, 2027** — replaces every figure here. The section is kept as the
reading that shaped the plan; the paragraph that spends the budget is corrected in place.

§22.2's forced-relay leg is the only part of the real-network pass that spends the provider's
quota, and until now the plan called for a run without saying how much of it was left. The
provider's dashboard said, on the free **TURN Trial** plan: **500 MB a month, 449 MB used**, so
about **51 MB** remained, with one credential in use to a `cineden` workspace.

**Running out stops the relay; it does not bill.** The plan is `$0/mo`, the banner says the TURN
service "stops until the next cycle" if the quota is exceeded, and the overage figures read
`$0.00` at `0.0 GB`. A `$30.00` top-up balance sits unused with auto-reload off: buying more is a
decision nobody has taken and this milestone does not need. Exhaustion is therefore free but
unrecoverable inside the cycle — the relay would be dead until the next one, which the dashboard
shows as renewing **Jan 3, 2027** (§28.33). On the 20 GB allowance that state is ~19.6 GB away, so
it is a footnote here and not a constraint on the pass.

**The budget for §22.2.** The trial's own counter puts relayed playback at roughly **33 MB a
minute**. Against **20 GB** less §28.33's 449 MB that is about **ten hours**, so the allowance no
longer shapes the pass: the ~51 MB that forced a single 60 s run is 0.3 % of what the account now
holds. The pass still makes **one** relayed run of **60 s**, because one run is all §22.2 asks for.
It starts with `__cinedenRelayCap` set to **40 MB**, which is now a runaway guard rather than a
spending ceiling, and the direct pairs (§22.2 A1/A1′/A2/A2′) still run first because they use no
relay and cost nothing. The analytics figure is noted before and after (§28.33), so a minute's real
cost is measured instead of assumed. No top-up and no upgrade without a decision recorded here
first.

**What was not verified.** That the allowance really resets to a fresh **20 GB** at no cost when it
renews on Jan 3, 2027: the dashboard says it renews, and that is all that has been seen (§28.33). The 33 MB/minute figure is
arithmetic on the trial's own spend across earlier runs, not a measurement of a single run, and it
is what the before/after reading above exists to check. Also unmeasured: whether the provider counts
each direction or the relayed stream once, which changes the number a budget should be stated in.

---

---

## 28.30 `/turn` is closed by default, and a public deployment has no relay (2026-12-02)

The room service's `/turn` route answered every caller with the account's TURN username and
credential. Measured before the change: `curl https://cineden-room.cineden.workers.dev/turn`
returned **200**, from a machine that had never joined a room, with no key, no origin and no
cookie — the credential is not per-tab, so anyone who asked could relay their own traffic through
the meter this project pays for. Publishing the site in that state would have made the 51 MB
remainder a public allowance, and a funded account a public bill.

**What the service does now.** Serving the relay requires a **`TURN_KEY` Worker secret**. With no
`TURN_KEY` the route answers **204** whatever else is configured, so an unconfigured or public
deployment hands out STUN alone — the state the site had before the relay existed. A wrong key is a
**404**, not a 403, so the route does not confirm that a relay exists. A correct key gets the list
with `Cache-Control: no-store` (it was `public, max-age=3600`, which would have cached a credential
by URL and served it to a caller that never had the key).

**Local testing keeps its relay.** `workers/room/.dev.vars` carries `TURN_KEY` (untracked), the web
dev server reads the same value as `VITE_TURN_KEY` from `apps/web/.env.local` (untracked, ignored by
`.env*.local`), and the evidence scripts take `CINEDEN_TURN_KEY`. None of those values enter a
production build: the deployed bundle has no `VITE_TURN_KEY`, so it sends no key, gets 204, and
falls back to STUN as `ice.ts` already did.

**What is still owed.** The deployed worker runs the old code until `npm run deploy` is run in
`workers/room`, and its `TURN_USERNAME` / `TURN_CREDENTIAL` should then be deleted so a future
misconfiguration cannot re-expose them (leaving them is now harmless: no `TURN_KEY`, no relay). The
phone/PC network pass can run before either step — the direct legs use no relay — but the deployed
`/turn` stays open until the deploy lands.

**What was not verified.** That a browser cannot be made to send someone else's key: the key is a
bearer value in a URL, so any page that learns it can use it, which is why it must never be in a
public bundle. Also unverified: whether Metered meters each direction separately (§28.29 left the
same question open) and any provider-side abuse response to a relayed session.

---

---

## 28.31 The 20 GB Open Relay allowance asks for a card (2026-12-03)

**Superseded in part (§28.32):** the owner later activated the 20 GB plan without one, by a route
this section does not describe, so the allowance below is no longer the account's ceiling. What
follows is what the dashboard showed on the first attempt.

Measured by the owner on the account dashboard: switching the Open Relay app from the free trial to
the **20 GB/month** allowance asks for a credit card. There is no card on this project, so that
switch cannot be made. The account therefore stays on the **500 MB** trial, with the ~51 MB
remainder §28.29 already budgets.

Third-party reporting agrees with what the dashboard showed, which is why no amount of retrying is
worthwhile: the free tier without a card is **0.5 GB/month**, and the 20 GB/month figure quoted on
Open Relay's own page is the amount *after* a card is attached. Metered's pricing page lists the
500 MB tier explicitly as "No credit card required". The 20 GB number in this project's earlier
notes came from the marketing page, which does not state that condition — §28.29's ceiling stands.

**Nothing changes in the code, and nothing needs deploying.** `wrangler.jsonc` already targets
Metered's relay hosts, so a different allowance would have been two secrets with the same names. There is no second set of secrets to paste: the trial credentials already in
the worker are the most this account can hold. The deployed `/turn` stays on **204** (no
`TURN_KEY`), so the public site is STUN-only and cannot spend the remainder at all; the 51 MB stays
reserved for the single 60 s relayed run planned in §28.29.

**What is left open.** A larger zero-card allowance would mean a different provider, not a setting:
Turnix advertises 10 GB/month without a card but hands out short-lived credentials from a REST call
per session, so it needs a minting route inside this worker and an API token as a secret, rather
than the two static secrets `/turn` serves today. That is a design change, deliberately not made
here. Everything in §22.2 is direct-leg work and needs no relay.

**What was not verified.** That the trial really does renew to a fresh 500 MB at no cost (§28.29
left this open too), and whether any card-free provider's advertised volume survives an actual
signup — only the marketing pages have been read.

---

---

## 28.32 The relay serves on `standard.`, and the 20 GB allowance is live (2026-12-03)

§28.31 recorded that the 20 GB Open Relay allowance asked for a card. The owner then activated it
anyway, and the account's ICE array named different hosts from the ones this project had
configured: `stun:stun.relay.metered.ca:80` with `turn(s):standard.relay.metered.ca`. Metered issues
the credential per host, so the `turn:global.relay.metered.ca` entries that `wrangler.jsonc` and
`.dev.vars` carried would have been handed a username the relay does not recognise — a browser would
then gather no relay candidate and say nothing about why. All four TURN entries now name
`standard.relay.metered.ca`; the STUN entry is unchanged. The larger allowance needed no code at
all: it is the same two secrets, a bigger meter.

**Measured, deployed.** `npm run deploy` in `workers/room` → version
`30f29e2a-f69f-4260-a5d2-881b1cf629ed` (100 %, 2026-12-03T11:31Z). Afterwards `/health` **200**,
anonymous `/turn` **204** and `/turn?key=guess` **204**: the deployment still carries no `TURN_KEY`,
so both are the closed, STUN-only shape §28.30 describes, and neither confirms a relay exists.

**Measured, locally.** With `.dev.vars` on the `standard.` hosts and its `TURN_KEY` set: anonymous
`/turn` **404**, `?key=guess` **404**, the matching key **200** with 5 entries — one STUN, four TURN,
on `stun.relay.metered.ca` / `standard.relay.metered.ca` — under `Cache-Control: no-store`.

**The relay really relays.** `13-relay.mjs` against that local pair connection, **4/4**: the room
service handed out 5 entries, both sides gathered relay-only candidates (`local=relay
remote=relay`), the data channel opened, and the nominated pair was `relay ↔ relay`. A connection
under `iceTransportPolicy: 'relay'` cannot use host or server-reflexive candidates, so those frames
crossed Metered's relay on the new hosts with the account's credential. It is a probe, not a movie:
it does not show that the allowance holds a 60 s relayed stream at §22.2's rate (~51 MB by §28.29's
arithmetic), only that the relay answers.

**A note on the check itself.** The owner's `curl` in `cmd.exe` printed `wrongkey:000`. `000` is curl
failing before it sent anything, not a status: `cmd.exe` does not treat `'…'` as quoting, so the URL
arrived wrapped in literal apostrophes. Quote with `"…"` — `-w "code:%{http_code}"` — as the codes
above were taken in Git Bash.

**What is still owed.** The allowance's reset date and what each test costs can only be read on the
owner's dashboard; they are not recorded here. §22.2's direct legs need no relay at all, and the
deployment stays closed, so no public visitor can spend any of the 20 GB. **Read on 2026-12-03
(§28.33):** plan **TURN FREE · 20 GB**, renews **Jan 3, 2027**, **449 MB** relayed in the 30-day
window, **$0.00** charged.

---

---

## 28.33 The allowance is 20 GB a month, and the meter is not a budget gauge (2026-12-03)

Step 8 of the run plan was the one reading only the owner's dashboard can give: the plan, when it
resets, what is left and what has been spent. Read on **2026-12-03** from
`dashboard.metered.ca/v2/turn/dashboard` and `…/turn/analytics?range=30d`.

**The plan.** `TURN FREE · 20 GB`, **`$0/mo`**, renews **Jan 3, 2027** ("in 31 days"). The banner
under it repeats the ceiling in the form that decides spend: *"your TURN service stops when you
reach 20 GB this cycle"* — the allowance **stops**, it does not bill, so no part of §22.2 can turn
into an invoice.

**What has been spent.** The 30-day window says **449 MB** relayed, peak day **365 MB**, **1**
credential in use, all of it under the single project `Standalone`. Overages `0.0 GB`, overage
amount **`$0.00`**, overage rate `$0.00/GB`. The top-up balance reads **`$30.00 USD`**, last top-up
`$0.—`, **auto-reload Off** — a prepaid balance nobody has drawn on, and with a zero overage rate
and a hard stop there is no path from a streamed movie to it.

**The plan ring is not a budget gauge.** The same dashboard reads **`0 GB / 20 GB used`** while the
analytics page reads 449 MB. The ring counts whole gigabytes, so almost a gigabyte can cross it
without the number moving. Budget from **analytics**, not from the ring: the ring will say `0` right
up until it says `1`.

**What the 449 MB is not.** It is not what a probe costs. `13-relay.mjs`'s 4/4 (§28.32) moves a
handful of frames; 365 MB on a single day is the shape of a relayed *session*, not of a probe. The
dashboard does not break a day down by session, so which earlier run produced that peak is not
established here. Also open: whether this 30-day window and the plan cycle are the same window (the
cycle renews Jan 3, so plausibly it is), and which of `449 MB` / `0 GB` a budget should be stated in.

**What it changes for §22.2.** Nothing for the direct legs, which use no relay and cost nothing. For
the single relayed run §28.29 allows, the headroom is **20 GB − 449 MB ≈ 19.6 GB**, which at the
trial's own ~33 MB per minute of relayed playback (§28.29) is around **ten hours** — three orders of
magnitude more than one 60 s run needs. §28.29's before/after reading is now possible in the exact
bytes it asked for: note 449 MB, run, note the new figure, subtract. That measurement is not taken
here; it belongs with the run.

**What was not verified.** That the allowance really renews to a fresh 20 GB at no cost on Jan 3 —
the dashboard says it renews, and that is all that has been seen. Also unverified: whether Metered
counts each direction or the relayed stream once (§28.29 and §28.30 left the same question open),
and whether the free-tier servers' fewer locations and latency (§28.32) hold a 60 s stream.

---

---

## 28.34 The preview carries the room origin, so the phone can join at all (2026-12-03)

The phone leg was blocked on two things at once, and only one of them was the network. The app calls
`crypto.randomUUID()` while its modules load (`engine/signal.ts`), and browsers expose that only in a
**secure context** — so serving the dev server over the LAN as `http://192.168.29.238:5173` throws on
load. The published preview is `https`, which fixes that; but its bundle had been built without
`VITE_ROOM_ORIGIN`, so `roomServiceOrigin()` fell through to `location.origin` and sent `/ws` to the
assets-only preview Worker, which answers 404 whatever runs on the phone. Neither device could have
met.

**Built with the origin baked in.** `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev
npm run build` → exit 0, entry `index-C9nw11Nr.js`, and the literal hostname present in
`assets/viewer-DB25EBT3.js`. Vite inlines it at build time, so this is a rebuild, not a setting: any
later `npm run build` without the variable would revert the phone to `location.origin` — which it
can no longer do quietly, because that build now fails (§28.35).

**Deployed, preview only.** `sites_deploy` → receipt `7cee2a8c-6233-444e-a66f-2c81c6adafff`,
**succeeded**, 2026-12-03T13:43:59Z, environment `preview`, and `published: true` with
`deployed_at` set and `unpublished_at` null. Production was not touched and stays unpublished.

**Measured on the deployment.** `/` → **200** `text/html` naming `index-C9nw11Nr.js`; the previous
bundle `assets/index-CYpkm_L1.js` → **404**; entry chunk, viewer chunk and CSS → **200** with
`text/javascript` / `text/css`; `sw.js` → **200**; `/join/ABCD12` with `Accept: text/html` → **200**
`text/html` through the Worker's navigation fallback, so a deep link is not a 404 on a phone. The
room Worker is unchanged and still closed: `/health` **200**, `/turn` **204**.

**The socket the phone needs.** A handshake against `wss://cineden-room.cineden.workers.dev/ws` with
`Origin: https://cineden-m0-spike-nle2u2-preview.freebuff.site` → **101 Switching Protocols**; a bad
code → **400**; a plain GET → **426**. The Worker has no Origin allowlist (the code checks `Upgrade`
and the room-code pattern only), so a new origin is not refused — worth knowing, because the next
deployment origin would otherwise need a code change before the phone could join.

**The coupling this exposed, and a correction.** Rooms live in a Durable Object keyed by the code
**inside whichever Worker serves `/ws`**. The phone's bundle now hardwires the deployed Worker, so
the PC must point at the same one — `set "VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev"`
before `npm run dev`. The earlier instruction to send the PC to `http://127.0.0.1:8787` puts the two
devices in two different room services that never share a code, which looks exactly like a network
failure and is not one. The companion is unaffected: it talks to the PC's page on `127.0.0.1:5173`,
not to the room service.

**What was not verified.** Anything rendered on the handset — no page on the phone has been seen, so
whether the preview loads and paints there is untested. Also unverified: that STUN-only ICE finds a
path between the two devices, which is what the pass itself exists to measure, and whether the
handset's browser honours the same `iceTransportPolicy` handling as desktop.

---

---

## 28.35 A build without the room origin fails, and the pass has a sheet (2026-12-03)

§28.34's build left the origin's absence as a convention — remember the variable, or ship a bundle
that joins nothing. A convention is what already failed once. `apps/web/vite.config.ts` now carries a
`cineden-room-origin` plugin with two checks, and the §22.2 legs have a sheet to be filled in during
the run.

**What the build refuses.** Without `VITE_ROOM_ORIGIN`, `npm run build` exits **1** before bundling,
with the reason (assets-only Worker, 404 on `/ws`, nothing on screen says why) and the exact command
for Git Bash and for `cmd.exe`. A non-`https` value exits **1** too: an https page cannot open a
socket to an http origin, and a LAN `http` address is not an escape hatch because
`crypto.randomUUID()` throws outside a secure context. Third, if the value is set but never reaches a
chunk, `generateBundle` throws and names the chunks it emitted, so a refactor that stops reading
`roomServiceOrigin()` is caught instead of shipped.

**Measured, all three.** No variable → exit 1 with the message; `VITE_ROOM_ORIGIN=http://127.0.0.1:8787`
→ exit 1 with the https reason; a throwaway config that defines the value as something else → exit 1
naming the chunks (`sw.js, assets/index-…, assets/viewer-…`). With the right value → exit **0**,
`index-C9nw11Nr.js` and `viewer-DB25EBT3.js`, the same two hashes the running preview is serving, and
`npm run typecheck` exit 0. A refused build leaves `dist` untouched: the checks run before Rollup
writes, and the directory still held the deployable bundle afterwards.

**The sheet.** `scripts/evidence/22.2-record-sheet.md` defines the four direct legs (A1/A1′ across the
internet, A2/A2′ on the same Wi-Fi, prime = reversed direction), then tables for ICE pair, time to
first frame, throughput both ways, sync offset and console errors, and a per-leg arithmetic block for
file bitrate, **C = min of the two throughputs**, and the ratio, with one worked example so the units
cannot be read back wrong. It also records the Metered figure before and after, because direct legs
should not move it (§28.33), and it says what to write when a leg produces no pair, a `relay` pair, or
a `host` pair on a leg meant to cross the internet.

**What was not verified.** That the guard survives a future change to how Vite defines
`import.meta.env`: the post-build assertion reads the emitted code, which is the stable signal, but it
has only been exercised against this Vite 7 build. Nothing here replaces the pass itself — the sheet
is empty, and the numbers that decide §22.2 do not exist yet.

## 28.36 The relay is public in slices, and a code lifts the limit (2026-12-03)

Applicant's design, in their words: try without the relay first; if the network really needs it, say so
and offer another network; if the relay is used, twenty minutes; the dev's password lifts the twenty
minutes. That is now what the room service does, on the account's own 20 GB (§28.33).

**"Try without it first" needed no new machinery.** ICE already prefers a host or server-reflexive pair
and only falls back to the relay when the two networks cannot meet (§10.3), so a person on a working
network never spends a byte of the allowance. What was missing was not the attempt but the accounting
and the words.

**The ledger (`workers/room/src/gate.ts`).** One `RelayGate` Durable Object holds every counter, because
the per-address number has to span rooms: `room:<CODE>` is a twenty-minute window from the first
relayed byte, and `ip:<address>` is a count of windows opened that day (§28.37). Three a day per address, eight code attempts
an hour. A second ask for the same room inside its window is the same session and gets the same end
time — the host and the viewer each ask for themselves, and refusing the second would break the
connection the first one paid for. A ledger that cannot answer refuses, so a broken counter cannot spend
the allowance by accident.

**`/turn` is per room now.** `GET /turn?room=CODE[&token=…]` answers `{relay:'free', servers, until}`,
`{relay:'unlocked', servers}`, or `403 {relay:'refused', reason:'room'|'ip'}`; `204` still means this
deployment has no relay. `TURN_KEY` is gone: a key shipped in a bundle was a lock with the key taped to
it, and it gated nothing that mattered. `POST /unlock {room, code}` is the six-digit route.

**The code is TOTP (RFC 6238), and it is local arithmetic.** The "thing provided by Google" is Google
Authenticator, which stores a shared secret and computes a six-digit number from the clock every thirty
seconds. `src/totp.ts` runs the same arithmetic in the Worker: HMAC-SHA1, dynamic truncation, six
digits, one step of drift either way. No Google API, no account link, no cost. Two secrets are accepted
(`TURN_UNLOCK`, `TURN_UNLOCK_BACKUP`) so a device can be rotated without locking the owner out, and what
the code buys is a signed `v1.<expires>.<sig>` token for **that room**, good for twelve hours.

**The panel (`Watching.tsx`).** When a connection is first nominated on a relay pair the page says so
once: the two devices could not find each other directly, the relay is free here for twenty minutes,
and switching to another Wi-Fi or to mobile data and rejoining **might** play without it — the network
may still need the relay, so the promise is never stronger than that (§28.37). Three actions — *Use
the relay for 20 minutes*, *I've switched — rejoin*, *I have a code* — and a code box that reports a
wrong code, a rate limit, or an unreachable service as three different things. At the end time the movie
stops with the same code box, rather than running into a bill.

**Measured, against `wrangler dev` on 8788** with the RFC 6238 test secret and a throwaway ledger: first
ask → `200 free` with `until`; the same room again → the **same** `until`; a wrong code → `401`; the
right code → `200` and a token; that token on its own room → `unlocked`; the same token on another room
→ `free` (the ledger applied, the token ignored); three rooms from one address → three grants, the
fourth → `403 reason:'ip'`; a code that is not a code (4–8 characters is a code, §8) → treated as a
room. Both packages typecheck clean.

**What this cannot do, said plainly.** The credential is the **account's**, not the session's: Metered
issues it once and it never expires, and its credential API is on an underscore host a Worker cannot
resolve (§28.21). So a person who lifts the username and password out of a page can relay outside
CineDen, and no ledger here sees it. What the twenty minutes do make real is the rule for everyone
using the app: when the window closes the room service stops answering with a relay, and a reload asks
the same question and gets the same no. The real expiry would need a provider that mints per session
(Turnix, 10 GB, §28.36's rejected alternative) — the applicant chose the 20 GB they already have.

**What was not verified.** Nothing was deployed: the live worker is still the one without a relay
(§28.30), and deploying this makes the relay public-but-limited, which spends the allowance. No real
relay session was run through the panel, so the stop at twenty minutes is measured in code and in the
ledger, not in a browser; the panel's three branches have not been clicked. The owner's unlock secret is
in `workers/room/.relay-unlock` (gitignored) and in `.dev.vars` for local runs; it must become a Worker
secret before the deployment can check a code at all.

## 28.37 The window starts with the movie, not with the ask (2026-12-04)

Owner's report, after §28.36: the free twenty minutes were claimed by the first `/turn` in a room, and
that ask does not mean a movie is being relayed. Two ways it went wrong. A voice connection or a tab
left open on the waiting screen opened the window, and the movie arrived after it had closed, or with
minutes to spare. And the page cached that answer: a connection made later reused the expired `until`
and stopped the movie the moment it started, having never relayed a byte.

**The ledger now separates "allowed" from "started".** `claim` (`GET /turn`) writes nothing for a room
with no window; it answers `{relay:'free', until: 0}` when the address has sessions left, and the daily
count is untouched. `POST /turn/start {room}` starts the clock, and is idempotent: the second peer of
the room gets the first peer's end time rather than a second window, and a room whose window already
ended is refused, not restarted. `engine/relay.ts` calls it from the tick that finds a **nominated
pair** carrying traffic over the relay, and asks again every five seconds until it is answered, so a
start lost while the network was settling is retried rather than assumed. No movie through the relay,
no window and no session spent.

**Expired answers are not reused.** `iceServers()` drops its cache when the cached answer is a free
window whose `until` has passed, and asks `/turn` again; the answer is then the refusal the room has
earned, and the connection after it carries no relay entry at all instead of starting and stopping.

**The stop's reason travels with it.** The relay frame gained `why` (`'bytes' | 'time' | null`), because
the viewer cannot infer it: the twenty minutes start on the host's relayed connection, so the viewer's
own `until` is still `0` while the host's has run out. The viewer's `spent` also stopped being sticky,
so a code entered on the host actually unblocks the viewer (§28.36's lift).

**The words changed too.** The panel now says the network *has* to use the relay, and that switching
Wi-Fi or mobile data **might** play without it — the relay may still be the only path, and telling
someone it will play without it sets up a rejoin that does not.

**Measured, against `wrangler dev` on 8788** with the RFC 6238 test secret and a fresh ledger: five rooms
asked `/turn` and never started → every answer `200 free` with `until: 0`, and no session spent; `start`
on the first room → an `until`, and its next ask and its second `start` → the **same** `until`; `start`
on the same room from a different address → the same `until` again (the room's window, not a new one);
three rooms started from one address → three windows, a fourth → `403 reason:'ip'`, and its `/turn` after
that → the same `403`. Both packages typecheck clean. Nothing is deployed; the panel has not been
clicked, and the expiry path is read, not observed.

## 28.38 The relay is live, and it answers like the local one (2026-12-04)

The relay went public on the owner's instruction, on the account they already have (§28.33). The
Worker at `https://cineden-room.cineden.workers.dev` was redeployed as version
`881e4093-6876-41e7-8644-4083249dc34e` after `TURN_UNLOCK` was uploaded as a Worker secret from
`workers/room/.relay-unlock`; the secret's value was never printed or committed. `TURN_USERNAME` and
`TURN_CREDENTIAL` were already there, and `TURN_KEY` — the deleted shared key (§28.30) — is not on the
Worker at all.

**Checked live, with `curl` only, against the deployment:** `/health` → `200 {ok:true,protocol:1}`; two
fresh rooms asked `/turn` → `200 relay:'free'` with `until: 0`, so asking still spends no session; the
first `POST /turn/start {room:'ZZZZ'}` → `200 free until:1796375091065`; a second start for the same
room → the **same** timestamp; `/turn` for that room afterwards → the same timestamp; `GET
/turn/start` → `405`, `POST /turn` → `405`, `/turn?room=hi` → `400`; `/unlock` with a wrong six-digit
code → `401 {"error":"wrong code"}`; `/unlock` with the code the setup key produces → `200` with a
`token` and an expiry twelve hours out; `/turn` with that token on its own room → `relay:'unlocked'`;
the same token on another room → `free` with `until: 0`, the ledger applied and the token ignored. Every
answer matches §28.37's `wrangler dev` run, including the shapes.

**What the check cost.** The verifying address spent **1 of its 3** free sessions for the day and room
`ZZZZ` opened its one window (twenty minutes from the start, no media sent, so no relayed bytes and no
GB spent); two of the eight hourly code attempts were used. A deployed ledger has no reset button: a
window is spent when it is started, and the daily count clears with the UTC day.

**What was not verified.** No browser was opened while measuring this (§28.37's panel is still
unclicked), no movie has gone through the relay on this deployment, and nothing here observes the
stop at twenty minutes — that remains §22.2's forced-relay run. The account's public relay password is
still handed to any valid room code (§28.36), so the ledger is a rule, not a wall.

## 28.39 The end of the window, observed (2026-12-04)

The twenty minutes were the one rule nobody had watched end: §28.37's refusal path was read, not run,
because a window cannot be waited out on every change. The fix is a testing seam, and it is one
variable wide. `FREE_RELAY_MS` may shorten the window for a local run; nothing may lengthen it, the
value is read in the Worker (not in the Durable Object, whose `env` did not carry it in `wrangler dev`
— the first attempt still measured 1200 s), and the object clamps whatever arrives: anything outside
1000 ms–20 min becomes the real twenty minutes. A caller cannot pick a window at all; the field is
built by the Worker from its own binding.

**Measured, against `wrangler dev` on 8788 with a fresh ledger:** with no override the window was
**1200 s**; with `--var FREE_RELAY_MS:4000` it was **4 s**; a second `start` in the same room returned
the **same** timestamp; a request that asked for `window: 86400000` got the Worker's 4 s, not its own;
five seconds later `/turn` and `/turn/start` both answered **403 `reason:'room'`**, so an ended window
is refused and never restarted; a different room in the same ledger still answered `free` with
`until: 0`. Both worker packages typecheck clean.

**Also measured against the deployment:** `scripts/evidence/08-room-service.mjs` ran **25/25** against
`https://cineden-room.cineden.workers.dev` after the gate routes landed, so the relay's front door did
not disturb capacity, presence, chat, signalling or the seat rules. The site preview was republished
on 2026-12-04 (deploy `fc5096aa`) from a build whose chunks carry `/turn/start` and §28.37's panel copy
— checked by fetching the page's own `viewer` and `index` chunks and finding those strings — and
`/join/ABCD` still answers `200` through the SPA fallback. That is the build a phone loads for the
next run.

**How the forced-relay leg is forced.** §22.4's switch already existed — `window.__cinedenForceRelay`,
read once when a connection is configured — so Run B needs no browser flag and no firewall rule: the
host sets it in its own console before the room mounts, and the phone joins normally. §10.3 calls a
pair relayed when either candidate is a relay, and a host forced to `relay` offers only relay
candidates, so one side is enough. The first draft of the record sheet named a Chrome flag for this
that does not exist; it now names the switch the code actually reads.

**What was not verified.** Still no browser and no movie through the relay: the panel is unclicked, the
stop at the end of the window has been seen only as a server refusal, and the page's own reaction to
`until` is read. §22.2's forced-relay run is what closes both.

## 28.40 The direct pass is two legs, not four (2026-12-04)

The record sheet asked for A1, A1′, A2 and A2′: a phone→PC direction and a PC→phone direction on each
of two networks. Two of those could never run. The movie only travels host→viewer — §6's companion
serves the file and a viewer has no file of its own — and v1's companion is a Windows binary
(§26.3), so a phone has nothing to serve from. "Phone → PC" was never a leg; it was a direction
this product does not have.

The sheet now lists **L-Internet** and **L-LAN**, both PC host → phone viewer, on mobile data and on
one Wi-Fi, with the same readings per leg (including both throughput directions on the pair), and
with §22.2's forced-relay run kept as Run B. §22.2's network list is unchanged, so the pass still
covers the shapes it names; what it loses is a leg that would have measured a phone's uplink serving
a movie, which no version of this product does. Nothing was measured for this note: it is a
correction to the sheet, not a result.

## 28.41 The camera exists, on its own connection (2026-12-04)

M3's optional camera (§14.3) is built. `engine/camera.ts` opens one `RTCPeerConnection` per pair,
tagged `cam` on the room socket so neither the movie's handshake nor the voice one is disturbed,
and creates the video transceiver **before** the offer, so turning the camera on later is one
`replaceTrack` and no second negotiation. Every sender is capped at **1.8 Mbps**; the constraints
are §14.3's two sizes, 1280×720 at 15 fps when the measured connection has room and 640×360 when it
does not; the camera is off until the button is pressed, and a tab that never turns it on still
holds the transceiver and sends nothing.

The tile is `components/cineden/CameraTile.tsx`: a small picture-in-picture, bottom-right and
lifted by its index so two do not overlap, draggable within the stage and clamped to it, and its
pointer events stop at the tile so a drag never plays or pauses the movie …

§13.3's reservation is now real: `judge` takes `camera`, takes **2.0 Mbps** out of the headroom, and
`preflightLine` names `camera 2 Mbps` in the split. The toggle refuses with its reason when the
verdict is `slow` or `relay-short`, or when the measured connection is under 1.3× what the movie
needs — and turning it on re-runs the pre-flight on the host and shows the new split (§14.3).

**What was not verified.** No camera has been opened: this is typechecked and built, not seen. The
tile's drag, the two sizes, the cap, the gate's wording, and a real call between two machines are
all unmeasured. Nothing here was tested against a movie in flight either, so the claim that a
camera does not disturb playback is a design property, not an observation.

**Accounting, stated plainly.** Camera bytes cross the relay when the pair is relayed, and at the
time this counter watched the movie connection only — the same scope that already excludes voice
(§28.23). At 1.8 Mbps a camera adds roughly 0.8 GB an hour per viewer outside the 6 GB session cap,
up to about 1.6 GB/h at capacity. That gap was written down rather than fixed quietly, and it was
closed on 2026-12-08: camera bytes are now counted (§28.66).

## 28.42 The companion prints the page a host needs (2026-12-04)

The first real run stopped at its first button. Creating a room on the PC said the companion app was
not running, and it was running: the page finds the companion through the `#pair=` fragment (§6.4),
and the companion printed only `spike 1` and `spike 2` links. A host following its console had no
product link at all; the fragment had to be lifted out of a spike URL by hand, which was never
written down anywhere a person reads. The page was right and the app was unhelpful.

The companion now prints `open : <site>/#<fragment>` first, once per `-site`, so the page that reads
the pairing is the page it points at. Nothing else changed: the same token, ranges and hashes, still
in the fragment and still never sent to a server. `gofmt` and `go vet` are clean and
`companion/bin/cineden-companion.exe` is rebuilt from this source.

**Not verified.** No page was loaded from the new line — the change is one `Printf` and the URL shape
is the one `pair.ts` already parses, but it has not been clicked. The record sheet now starts the
companion before the room and opens the printed link, rather than the bare address.

## 28.43 The phone's black frame, and a false "unsupported format" (2026-12-04)

The first phone leg produced two different failures, and neither was the relay: the header said
Relayed and the window stopped on time. Both are in the viewer (§10.5, §12.6).

**Black picture at 0:00 while the host played.** The host sends `play` the instant a viewer's
control channel opens, but holds `stat` — the file's size and type, and so the only reason the
element ever gets a source — until its pre-flight is finished (§13.1). A viewer joining inside that
gap was told to play a movie it had not been given: `applyPlay` set `started`, called `play()` on an
element with no source, swallowed the rejection, and every later heartbeat returns early once
`started` is set. The phone sat black at 0:00 for as long as the room existed, which is what the run
shows, and only leaving the room ever cleared it — hence "rejoining made it work".

**"This browser can't play this file's format."** Not the codec. The test file is H.264 High/4.0,
yuv420p, AAC-LC, which every Android Chrome plays. The movie is only readable through the Service
Worker (§10.5), and when that worker is not yet controlling the page the element's request goes to
the site instead, which answers `/media/…` with **404 and an empty body** — checked against the
deployed preview, not inferred. Chromium reports a 4xx media resource as
`MEDIA_ERR_SRC_NOT_SUPPORTED`, so §20.2's copy blamed the file.

Both are closed in `viewer.ts`: a `play` or `seek` that arrives before the source exists is held and
applied once it does; the element gets no `src` at all until `navigator.serviceWorker.controller` is
set, with the wait named in the status line instead of a blank frame; a `controllerchange` listener
attaches the source if the claim lands later; and the wait for control went from 3 s to 10 s, because
the first visit to a page installs and claims while the page is still starting. Typecheck and build
pass.

**Not verified on a phone.** The failure needs the owner's device to reproduce; what was checked here
is the 404 on the deployed origin, the codec of the test file, and the compile.

## 28.44 The size and type go out before the pre-flight (2026-12-04)

The metadata and the bytes were held together. `stat` — the file's size and type, and the only reason
a viewer's element ever gets a source — was released by `releaseStat` once the pre-flight finished
(§28.24), and a viewer's `play` from `ctrl` open was held against it (§28.43). A phone joining during
that window therefore showed a waiting message and nothing else, with no way to tell a slow start from a
broken player.

The two are now separate. `stat` goes out as soon as the companion answers — to the peers already
connected, and to every viewer on `ctrl` open — and an optional `go` says the bytes may be fetched.
`go` is set only by `releaseBytes`, which the pre-flight and `startPlayback` call, so a `relay-short`
refusal still sends nothing: no viewer prefetches a movie that will not start (§28.25). A viewer with
metadata but no `go` says "waiting for the host's connection check" and names the movie's size in the
waiting panel, instead of a bare 0:00 under "Following …".

Additive on the wire: `stat` gains an optional field and `PROTOCOL_VERSION` does not move (§9.1). An
older viewer ignores the field and, never being told to fetch, waits rather than fetching early — the
probe stays idle, which is the behaviour §28.24 needs.

**Not verified.** Typecheck and build only: no phone joined inside a pre-flight window, and the wording
of the waiting panel has not been seen. The probe's figure has not been re-measured since `stat` moved,
so §28.24's loopback numbers are what §13.1 rests on, not a new reading.

## 28.45 A backgrounded phone was told to rejoin, and rejoining did not work (2026-12-04)

The owner left a room running and came back to "the connection is dropped, rejoining will restore
the connection", again after rejoining, and then "this browser can't play this file's format". Three
separate faults, each one making the next look unrelated.

**A dead viewer answered the worker's question.** `connect()` added a `message` listener and a
`controllerchange` listener to `navigator.serviceWorker` and `stop()` never removed them, so every
viewer in the same page added another pair. The listener that answers the worker's `sw:open` also
creates the range that fetches the bytes, and the *oldest* listener runs first: after leaving and
rejoining without a reload, the stopped viewer answered first, asked the host through a closed
channel, and got nothing. The worker held the stream for its stall timeout and the new element died
with a network error. That is the "same error again", and only a full page reload cleared it.
`stop()` now removes both listeners, closes the ranges the worker is still streaming, and the worker
is answered `start-error` rather than left to time out when the viewer is already stopped.

**An errored element was never reused.** A media element does not read again after any error, and
these are not verdicts on the file: the worker's stream ends when a backgrounded page takes no
chunks, a reconnecting connection stops them for longer than any wait, and a throttled page can miss
the worker's opening question. The element now re-attaches itself at the host's playhead (§12.3)
after a one-second beat, up to three times, with a healthy stretch in between counting as a fresh
failure. `Watching` says "Reconnecting the movie…" instead of the media-error panel while that is
going on, and the panel is cleared when the element plays again. Before this, "rejoining" was the
only remedy the copy could offer, and it was the remedy that did not work.

**The waits were shorter than a phone's sleep.** The worker errored a range after 15 s without a
chunk and the host abandoned a non-draining buffer after 5 s. The stall is now 60 s, the worker's
wait for the page's answer is 30 s, and the host's drain ceiling is 20 s, so a short sleep or a
network handover is a buffer, not a failure. Longer gaps still reach an error, and the element
recovery above picks them up.

**Not verified.** Typecheck and build only. No phone was backgrounded here, no network was switched
mid-session, and no real media error was reproduced with the new recovery; the counts and the
one-second beat are chosen, not measured. The 8 MiB window a re-attach asks from offset zero before
it seeks to the host's position is accepted spending, not a measured one.

## 28.46 A stopped viewer stops listening (2026-12-04)

The listener half of §28.45, recorded separately because it is a plain lifetime bug rather than a
recovery design. `createViewer().connect()` registers `controllerchange` and `message` on
`navigator.serviceWorker` — objects that outlive the engine — and `stop()` closed the peer, the
clock and the signal but not those. `stop()` now removes them (and the claim listener finishes on
either outcome), so one page can host any number of leave/rejoin cycles without an older viewer
answering for the newest one.

## 28.47 A recovery costs a megabyte, not a window (2026-12-04)

§28.45 re-attached an errored element at the host's playhead, but the element still opens with a
request for the start of the file, and that request was answered with a full `MEDIA_WINDOW`: up to
8 MiB of movie that is never watched, fetched again on each attempt and paid by the host's uplink as
well. Three attempts could spend ~24 MiB before the seek to the host's position even began.

Two changes, both in `viewer.ts`:

- The head request of a source that is still being put back is answered with `RECOVERY_HEAD_WINDOW`
  (1 MiB) instead of the full window, and only while `recoverTo` is set: the first range after
  `loadedmetadata` — the seek to the host's playhead — is a normal 8 MiB window. 1 MiB covers a
  faststart MP4's container header many times over; a file whose header sits further in asks for
  another megabyte rather than pulling the movie's start forward.
- `MAX_RECOVERIES` is 2, not 3, and `status.hostPosition` is now updated even while the element is
  dry, so a recovery starts at the host's real playhead rather than at a figure frozen when the tab
  last had a readable element.

The **fresh-eyes pass** over the whole viewer change (§28.43–§28.46) also removed the two hand-kept
listener fields. Every listener the viewer registers — the element's and the service worker's — is
added with one `AbortController`'s signal, and `stop()` aborts it once, instead of removing two named
listeners and remembering to null them. That is §28.46's fix with nothing left to forget, and it
covers the element's `error`, `loadedmetadata`, `play`, `pause`, `waiting` and `playing` handlers
too, which were previously left attached across a leave/rejoin and guarded by a `stopped` flag.

That also closes a latent race in `stop()`: the element's own `pause` handler used to run inside
`stop()`'s `video.pause()` and call `play()` again, because `hostPlaying` was still `true` and the
source was still attached at that moment. Aborting first means the handlers are gone before the
source is.

**Partly verified on one PC.** The recovery path itself was run for real (§28.48). The 1 MiB figure
is still the size chosen for a faststart header, not a measured read: Resource Timing reports 0 bytes
for the Service Worker's responses, so the probe's cost was not observed from the page. No phone and
no second PC have run it; the two-PC leg in `scripts/evidence/22.2-record-sheet.md` is still blank.

## 28.48 A real media error, and what the recovery actually did (2026-12-04)

§28.47's recovery was compile-checked only. This is the first time it ran against a media element
that really failed. Setup: one machine, dev server on `127.0.0.1:5173`, host tab opened from the
companion's `open :` link, viewer tab on `/join/NX893Z`, `avengers-1080p-h264-8min.mp4` (126.9 MB),
direct pair, both elements at `readyState 4` and playing in sync.

The fault was the companion process suspended with `NtSuspendProcess` — the bytes stop, the HTTP
connections stay open, nothing in the app is touched. That is §28.45's "the stream stopped delivering"
without a synthetic `dispatchEvent`.

**First attempt: no media error at all, and a rewind loop instead.** At 55.02 s the host's element
ran dry and paused; its heartbeat kept sending that frozen position, so every ~500 ms the viewer was
hard-seeked back to 55.02, replayed the 1.8 s it had buffered, and was rewound again — a `seeking` /
`waiting` / `playing` cycle every 6 s. Each seek cancelled the open range and opened a fresh one, so
no range ever sat idle for the worker's 60 s stall timeout. `MEDIA_ERR_NETWORK` never fired, and when
the companion was resumed 110 s later the session healed by itself: no error, no recovery, playback
carried on from the frozen position. **A host that keeps a stale playhead turns a dead source into a
picture that loops for ever, and recovery never gets a turn.**

**Second attempt, with the element genuinely dry.** The host was paused at 97.95 s (so no seeks), the
companion suspended again, and the viewer's element scrubbed to 200 s — past its buffered run
(53.1–134 s), on a source that could not answer. The real error arrived **exactly 60.0 s** after the
scrub (738 095 ms → 798 108 ms on the page's own clock): the worker's `STALL_TIMEOUT_MS`, delivered
to the element as a failed response body. No `MediaError` code was readable afterwards because the
recovery had already replaced the source.

**What the recovery did.** One second after the error the element was given a new source (a new
`/media/spike-…` URL) with no reload and no rejoin click. The companion was resumed ~48 s later
(after the probe was already pending), and the element reached `readyState 4` at **97.95 s** — the
host's paused playhead, to the hundredth — and stayed paused because the host was. That is the
behaviour the fix was for: it re-attaches at the host's position, not at offset zero. When the host
resumed, the viewer took ~10–20 s to be fully back in step (it played while ~9.5 s behind, then
hard-seeked); a simultaneous read afterwards gave host 269.43 s and viewer 270.29 s 870 ms apart,
which is no measurable drift.

Three things this run found that the code does not do what §28.45/§28.47 say:

1. **`MAX_RECOVERIES = 2` does not bound anything against a source that stays dead.** During the
   110 s suspension the viewer re-attached about a dozen times — new media URLs 62 s apart — because
each cycle's brief buffered playback updated `healthyAt`, and `recover()` resets the count whenever
30 s have passed since then. The result is roughly one attempt per minute, for ever. The 1 MiB clamp
did its job (each cycle costs ~1 MiB rather than ~8 MiB, which is why this was ~12 MiB over the run
and not ~96 MiB), but the attempt count is fiction.
2. **The error copy outlives the recovery when the host is paused.** After the element was whole
   again at 97.95 s the page still read "The connection dropped while reading the movie. Leaving and
   rejoining picks it up again." — the panel is only cleared by a `play` event, and no play happens
   while the host is paused. A viewer that comes back to a paused room is told to rejoin a movie it
   already has.
3. **The probe's bytes were not measured.** Resource Timing reports `encodedBodySize: 0` for the
   worker's responses; the two full windows after `loadedmetadata` reported 7.83 MB and 7.63 MB, as
   expected, but the 1 MiB head request left no trace to read.

**Not verified.** A phone has not run any of this, and none of it says anything about a slow or
lossy link: the fault was a stalled local process, and the recovery had minutes to complete.

## 28.49 The public page, the path badge, and reactions (2026-12-05)

The second two-machine run was a success, and it produced four changes. All four are in this section
rather than in the sections above because none of them changes a rule: §17's screens and §20's copy
still stand, and RULES F5/F6 are read the way they are written below.

**A public page, `/how`.** The site explained itself only to the people building it. A visitor who
receives a link had no way to learn what the product does, what the companion app is for, how a
room is joined, or what the relay's twenty minutes mean — the landing page carried one line and a
help dialog with three steps. `pages/how.tsx` is a single scrolling page in the product's own
tokens: the idea, what the host needs (the four steps), joining as a guest, the controls and the
chat, **the relay's twenty-minute free window and the three sessions per network per day**
(§10.4/§28.36), what the product deliberately does not do, and the fact that every error names its
next step. It is linked from the landing header, the landing footer and the help dialog. It carries
no feature grid (F9), no testimonial and no hero card (F7); the relay paragraph is the only part of
it that is specific to this deployment's cost model, and it is written as a limit rather than a
warning.

**The path badge (§10.3, §28.49).** A relayed session was labelled **Relayed**; a direct one said
nothing, which left the question a relayed session makes urgent — "is this the path that costs?" —
answerable only by its absence. The header now always states the path once ICE has nominated a
pair: a quiet **Direct** with a green dot, or **Relayed · N min left** in the butter tone when the
free window is running. Both ends of the pair see it: the host from its own budget, the viewer from
the host's `relay` frame, so a guest can answer the question without asking. Clicking is not
required; the title explains the sentence. The countdown re-renders every fifteen seconds and only
while a window is open.

**A start is announced (G1).** The chat carried "Alex paused at 4:12", "Alex skipped back 5
seconds" and "Alex jumped to 6:30", but nothing for the other half of the same decision. Pressing
play now posts "{name} started playing at {time}." The line is written from the playhead the host
started at, after the engine accepted the play, so a refused start says nothing.

**Reactions (§16's chat, extended).** Every room now has an emoji row above the message field.
Tapping one sends `{t:'reaction', emoji}` over the room socket; the room service relays it to the
seated sockets like a `notice` and stores nothing, so it needed no Worker change and no protocol
bump (the frame is additive, §9.1). The sender draws its own copy, because the service broadcasts
to everyone except the sender. `Watching` draws each arrival once — up to fourteen per burst, forty
on screen — as an emoji that climbs the stage from the bottom and fades, with a random lane, drift,
scale and tilt so a spam of the same emoji does not stack into one. The overlay is
`pointer-events-none` and sits above the video, below the panels; RULES F6 is satisfied by
`prefers-reduced-motion`, which replaces the climb with a fade (the global reset would otherwise
hide the reaction entirely). The row is six defaults — 😂 ❤️ 🔥 👏 😮 🎉 — and the pencil turns it
into an editor: remove any, pick one from the same 32-emoji grid the composer uses (at most ten,
the ones already in the row dimmed), or reset — §28.55 replaced the first build's text field. It lives in `Watching`'s state keyed by nothing, persists nowhere (C4), and therefore
returns to the defaults when the room ends, which is exactly what was asked for. F5's "no emoji as
icons" is not touched: these emoji are the message, not chrome, and the buttons around them are
line icons. A smiley button in the composer opens a 32-emoji picker that inserts at the caret.

**The guest's countdown (§28.49).** The badge's minutes need the window's end time, and only the
host ever held it: the `relay` control frame carried the mode, the byte count and the reason for a
stop, but not `until`. A guest could therefore tell that a session was relayed and not how long it
had left — the one number that makes the badge useful before the stop rather than after it. The
frame gained `until` (epoch ms, 0 when there is no window), it is sent to peers that connect later
too, and the host's broadcast key includes it, because the window starts a few seconds *after* the
session is already relayed and would otherwise never be re-sent. `viewer.ts` copies it into
`status.relay`, and the badge in `Watching` does the rest. Additive, so `PROTOCOL_VERSION` stays
at 1; an older host sends nothing and the viewer reads 0, which is exactly "no window".

**Verified:** `npm run typecheck` and `vite build` both exit 0. Not verified: the page in a browser,
the badge against a real relayed pair (including the guest's countdown), and the reaction animation
at a real frame rate — none of these were opened, and this section claims only that the build is
clean.

## 28.50 The waiting room has a chat of its own (2026-12-05)

The lobby was a sofa, a code and a start button, and nothing to say while two people waited for the
third. The player's chat existed the whole time (`useRoom` keeps `msgs` for the room, not for a
screen), so this is a surface, not a transport: `Lobby.tsx` now renders the same message list, the
same typing line and the same composer the player has, in the product's own panel — a `bg-card`
block with a hairline border and a `rounded-md` corner, the player's header with the message icon,
the player's placeholder-and-send layout. Messages have no timestamp here because no movie has
started, so `sendChat` is called with `at: 0`; the player's clickable clock would point at nothing.

**The waiting room's chat does not become the movie's.** PLAN §16's chat is per room and dies with
it (RULES C4); nothing promises that a conversation held on the couch reappears over the film, and
the owner asked for it to be discarded. Both sides clear it when the phase turns `started`: the
host in `start()`, a viewer in the `start` handler — the same moment the screen changes, so nobody
sees their own line jump from lobby to player. The room service keeps nothing either way; its chat
is a broadcast, and the only copy was in the tabs.

**Verified:** `npm run typecheck` and `vite build` exit 0. Not verified: a real two-tab wait, an
actual message crossing to the other seat, and the clear-on-start — the lobby needs a host with the
companion app, which was not run for this change.

## 28.51 The public page describes today, not forever (2026-12-05)

The owner intends to consider accounts later, if there is traffic to justify them. The `/how` page
was written in absolutes — "there are no accounts", "a name is asked every time", "no accounts, no
sign-up, no email, no profile" — and an absolute is a promise about every future build. The page now
says once, under the lede, that it **describes how it works today**, and the three claims that were
about identity were rewritten as present-tense facts instead of permanent ones: joining asks for a
name, that name lives in the room, and the room takes it with it. The retention claims that stay
absolute are the ones the architecture enforces — the movie is never uploaded, never copied to a
guest, never stored, and no history or library exists — because those are properties of how the
bytes travel, not of what a screen offers.

**This does not decide the account question.** RULES A8 ("no accounts, no sign-up, no profile") and
C1/C2 (names asked every time, memory only) still stand, and PLAN §15.1/§19 still specify them. An
account option is a change to those rules and to this plan, agreed before it is built (RULES I3),
not something this copy edit permits. What this edit guarantees is narrower: the public page will
not have promised its absence.

**Note for the owner:** the landing footer still reads "No accounts. Nothing stored." It is not the
page this request named, so it was left alone; it is the same kind of absolute if accounts are ever
built.

**Verified:** `npm run typecheck` and `vite build` exit 0.

## 28.52 The landing footer takes the same scope (2026-12-05)

The footer carried the last public absolute about identity: "No accounts. Nothing stored." It now
reads "Today: no accounts, nothing stored." — the footer-sized form of the scope the `/how` page
spells out in full (§28.51). The retention half is unchanged and stays unconditional: nothing is
stored is a property of how the bytes travel (RULES C1–C4), not of what a screen offers, so it will
hold even if an account option is ever added.

**This does not authorize accounts** any more than §28.51 did. RULES A8 still stands until the owner
changes it (RULES I3).

**Verified:** `npm run typecheck` and `vite build` exit 0; the deployed preview renders the new
line.

## 28.53 The recovery stops when the source does, and its notice leaves (2026-12-05)

§28.48 recorded two viewer faults and left them unfixed. Both were in the recovery path itself.

**The attempt cap counted nothing.** `recover()` reset `recoveries` to zero whenever 30 s had
passed since `healthyAt`, and `healthyAt` was refreshed by any heartbeat that found the element in
band. Every failed cycle began with the couple of seconds still buffered from before the fault,
which counted as healthy; the error then arrived 60 s later (the worker's stall timeout), so 30 s
had passed and the count started over. In the recorded run the element re-attached about a dozen
times, roughly once a minute, with no bound.

The healthy stretch is now **continuous**, and it is measured rather than timestamped. Every
heartbeat that reaches the drift code reports in or out of band (`noteHealth`), where in band means
the host is playing, the element is playing, not seeking, and within `DRIFT_SOFT` of the host's
playhead; a heartbeat with `readyState < 2` is out of band too. A run ends the first time any of
that stops being true and its length is kept. `recover()` then renews the budget only if the run
that just ended — or one still open at the error — lasted longer than `HEALTHY_RESET_MS`. A dead
source's few seconds of buffered replay is a two-second run, not a healthy stretch, so it no longer
buys another attempt. A session that genuinely played for minutes and then failed still gets a
fresh budget, which is what the 30 s was for.

What that looks like now: at most two re-attaches per viewer, then the element is left alone with
"The movie could not be read", and the media-error copy's rejoin is finally the real next step
instead of one of a dozen automatic retries. `recoveries` lives in the viewer instance, so a rejoin
is a new budget — intended, because it is a new page and a new session.

**The media notice outlived the recovery.** The panel was cleared only by a `play` event, and a
viewer whose host is paused gets no play event: §28.48's run came back whole at 97.95 s, paused and
in step, and still told the user to leave and rejoin. A recovered source reaching `loadedmetadata`
is the honest signal that the old failure is over — the element has bytes from the new source and
is positioned at the host's playhead — so the engine clears `status.lastError` there and
`Watching` clears its panel on the same event, for a viewer only. The host has no recovery path, so
its panel keeps saying what went wrong.

**Not verified.** `npm run typecheck` and `vite build` exit 0. Neither change has been run against a
real media error — the fault needs the companion process suspended with the host paused and the
viewer scrubbed past its buffer (§28.48's second attempt), and that has not been repeated. The
counts are reasoned from the recorded timings, not observed: the next run of that fault should show
at most two re-attaches instead of one a minute.

## 28.54 A host's big jump put the viewers in a rejoin loop (2026-12-05)

The owner and a friend watched a movie over the internet. When the host clicked the timeline to
jump far ahead, the friend's screen showed a media error and asked to leave and rejoin; joining
again worked until the next big jump. Nothing in that path is a "seek" problem in the element: it
was the drift correction fighting the seek the seek had started.

**What the element was doing.** `applySync` corrected the viewer every 500 ms from the host's
playhead. A jump of several minutes lands past everything this element has buffered, so its own
seek opens a fresh range and `currentTime` sits at the target while the bytes arrive. The host's
playhead meanwhile keeps advancing, so within two beats the measured drift passes `DRIFT_HARD`
and the heartbeat hard-seeks the element *again* — a second later than the first, cancelling the
range that first seek opened and opening another. The element then reports `waiting`/`seeking`,
the host's §12.5 pause gives it three seconds of quiet, and on resume the same correction starts
the same round. The range a viewer was waiting for is discarded every couple of seconds, so it
never arrives; what finally surfaces is a failed response body (`MEDIA_ERR_NETWORK`), which is the
copy that tells a guest to rejoin. A five-second skip never shows it because that position is
already buffered.

**Measured, not assumed.** A harness page — one real `<video>`, a local range server throttled to
80 KB/s, the same correction rule the engine used — reproduced it in one window: after a 300 s seek
the element sat in `seeking` with `readyState 1` for the whole 25 s window, its `currentTime`
dragged forward by 14 corrections, and it never finished the seek. The same page with the rule
below applied made the seek once (`seeked @300.0`), opened no further ranges, kept filling its
buffer and reported no error. That is a model of the engine, not the engine: the viewer's own path
through the Service Worker and WebRTC was not run.

**The rule now.** A correction may only move an element that can accept one (§28.54 in the code):

- While the element is `seeking`, or below `HAVE_FUTURE_DATA`, the heartbeat publishes and returns.
  It already has a destination, or it has nothing to correct towards; a seek there discards the
  range it is waiting for. Pausing for a dry viewer is §12.5's job, and the host does it.
- A hard seek, from the drift band or from the nudge timeout, happens only if the target is inside
  a buffered run (`hasDataAt`). If the host is ahead and the data is not there yet, waiting is
  right: the element's buffer grows towards the host's playhead and the seek lands inside it a
  beat or two later, instead of throwing the buffer away.
- A resume seek (`applyPlay`) follows the same test, so resuming during a fresh range no longer
  abandons it.
- A `seek` that arrives while the element is already seeking to within `DRIFT_HARD` of the same
  place is ignored: it is the same decision arriving twice, and it would cancel the range the first
  one opened. A host that jumps is followed once.

**A guard that could strand a guest, and the bound put on it.** The first form of the rule called
`hasDataAt` for every hard seek, which is wrong for a guest that is genuinely behind — waking from
a long sleep, coming out of a recovery, or holding a stale position after a drag. A media element
only reads a short run ahead of itself (tens of seconds), so the host's playhead far beyond it is
never "buffered", and the guest would have waited for ever instead of being caught up: the fix for
a loop that errored would have become a guest that silently stayed minutes behind. A gap past
`CATCHUP_DRIFT` (5 s) is now treated as something else — a catch-up — and is taken to the host's
playhead whether or not the bytes are there. It is safe because it runs only when the element is
neither seeking nor short of data, so nothing in flight is discarded to make it, and because in the
recorded loop the drift never passed ~1 s per cycle (the §12.5 pause keeps it there), so a catch-up
cannot re-enter the loop it was meant to end. Every such seek writes `viewer: catch-up seek to N`
to the trace.

**Re-measured on the product's own two-window path.** `scripts/evidence/28.54-far-seek.mjs` seats
a host and a viewer through the room service and the companion, then clicks the host's bar to five
places (55 %, 85 %, 15 %, 70 %, 95 %) of a 20-minute, 5.1 GB file — every jump far outside the
element's buffered run, which is the condition the old build failed under. All 36 checks passed:
the viewer reached the host's playhead every time (0.00–0.13 s off, 4.0–15.2 s after the click),
kept `error === null`, and its trace held no `media error`, no refused range and no rejoin copy. An
earlier run of the same script produced `viewer: catch-up seek to 837.0 (659.0s behind)` on one
jump and settled 0.03 s off, so the catch-up path is exercised in the product and not only in the
harness. Two checks that failed in that run were the script's, not the player's: it read a §12.5
pause for a dry viewer as a fault, and the checks now judge position and error state rather than
`paused`.

**Not verified.** `npm run typecheck` exits 0 and the build is clean. The measurements above are two
windows on one machine, not two physical PCs: the link there is the loopback range server, so a
real uplink's timing and the relay leg are still untested. The two-PC run should repeat the far
jump, and add a guest deliberately put several minutes behind (suspend the guest tab, let the host
play on, wake it) to see the catch-up seek instead of a permanent lag.

## 28.55 The reaction editor is a picker, not a text field (2026-12-05)

§28.49's editor was a text field that asked the owner to type an emoji. That is the one thing an
emoji cannot be asked for: a Windows keyboard has no key for 😂, so the field could only be filled
by pasting from somewhere else, and "add an emoji" read as a task rather than a choice. The field
and its **Add** button are gone. Under the row, next to **Reset**, there is now a **Pick an emoji**
button; it opens the same `Popover` and the same 32-emoji `CHAT_EMOJI` grid the message composer
already uses (circled-plus smiley, eight columns, four rows), so the reaction editor and the
composer offer one list in one look. Choosing a cell calls the same `addQuick`, which appends the
emoji to the row and closes nothing — the panel stays open so several can be added in a row — and
a cell whose emoji is already in the row is dimmed and disabled. The ten-emoji cap and **Reset**
are unchanged, as is the rule that the row lives only in `Watching`'s state (C4). No dependency
was added: the popover and the palette were already in the build, and `SmilePlus` was already
imported for the composer.

### 28.55.1 The panel covered the row it was filling (2026-12-05)

The picker was placed *under* the reaction row. A popover anchored to a trigger at the bottom of
the chat opens upward, so the panel landed exactly over the row it was filling: a picked emoji
appeared behind the panel, and on a phone the 158 px grid covered most of the 287 px chat column.
It never clipped — the panel is portalled and flips/shrinks to stay on screen — but the one thing
the editor exists to show was the one thing it hid.

The trigger line (picker and **Reset**) now comes *above* the row while editing
(`mb-1` instead of `mt-2`). The panel still opens upward, so it covers only the message list, which
is the honest thing for it to cover: messages are scrollable and already pass under every popover
on the screen. The row sits below the trigger and stays visible while emoji are added.

**Measured in the deployed preview**, `emoji-picker-above-row-20261205a-001`, a real room with a
seated guest, driving the same clicks the owner would make:

| viewport | panel | gap to the trigger above | overlaps trigger, row or composer | inside viewport |
| --- | --- | --- | --- | --- |
| 1280×800, 8 reactions (row wraps to 2 lines) | 256×158, `data-side=top`, x 977 | 3.8 px | no | yes |
| 1024×768, 8 reactions | 256×158, x 720.8 | 3.6 px | no | yes |
| 390×844, chat is a 34 vh bottom sheet | 256×158, x 16 | 32 px | no | yes |

At 390 the panel's top edge lands within a pixel of the chat sheet's top edge: the panel is 158 px
and the sheet 287 px, so it fits without being pushed or clipped. Picking a cell adds the emoji to
the row while the panel stays open (😂 ❤️ 🔥 👏 😮 🎉 grew to eight with 🙂 and 🍿), and a cell for an
emoji already in the row is dimmed and disabled; both were exercised in that room. Resizing the
window while the panel was open left the popper at the old anchor for a moment before it re-placed
itself, which is Radix's behaviour and not a change made here.

**Not verified:** a real touch device (the 390 px case was a resized desktop window, so neither the
software keyboard nor a real finger was involved), and the row at its ten-emoji cap on a phone,
where it wraps to three lines inside the 34 vh sheet.

**Verified:** `npm run typecheck` and `vite build` with `VITE_ROOM_ORIGIN` both exit 0, and the
deployed preview (`emoji-picker-20261205a-001`, published) serves `index-BDYEhlaJ.js`, which
contains the new **Pick an emoji** trigger.

## 28.56 The camera preview moves into the chat column (2026-12-05)

The owner's narrow window showed the problem plainly: with the chat open, a guest's camera tile sat
over the bottom-right of the film, and the one thing a movie night must not do is cover the movie
(§14.3's tile was designed to "never cover the subtitles area", which is a weaker promise than it
sounds once someone is watching a face in that corner). The previews now live in the chat column:

* `CameraTile` gained an `inline` mode — an ordinary block with `relative` positioning, no pointer
  handlers and no drag state. Dragging exists because a tile over the film has to be movable; a
  tile in its own column has nowhere to go. The floating mode is unchanged.
* The strip is the first child of the chat's scroll area, so it costs no fixed height. On desktop
  it is `sticky top-0` and stays at the top of the column while messages scroll under it; on a
  phone it scrolls with the list, because the sheet is only a third of the screen tall.
* One tile per person at 320 px wide (the column), two-up on a phone.
* A phone's 34 vh sheet has no room for a preview plus a message field — the first build pushed the
  composer off-screen (measured: composer bottom 882 px in an 844 px window, with the page itself
  scrolling). The sheet now takes 46 vh while a camera is live (`h-[46vh]`), which fits the tile and
  the "No messages yet." line and keeps the composer and send button on screen, at the cost of
  ~100 px of stage.
* With the chat collapsed there is no column to sit in, so the tile falls back to §14.3's draggable
  overlay rather than vanishing; that is the one case where a camera can still sit on the film.

**Measured in the deployed preview** (`camera-sheet-height-20261205a-001`), a real room, a seated
guest and a synthetic 640×360 camera track (this machine's browser has no camera device, so
`getUserMedia` was replaced in the page with a canvas `captureStream`; the app was not modified):

| case | tile | stage | composer | page scroll |
| --- | --- | --- | --- | --- |
| 1280×800, chat open | 279×158 at x 981, sticky in the column, label inside the tile | video ends at x 936, no overlap | on screen | none |
| 390×844, chat open, camera live | 164×93, fully inside the scroll area | stage 397 px tall, unobstructed | bottom 828 ≤ 844 | none |
| 390×844, chat collapsed | 112×64 draggable tile, bottom-right | — | — | none |

**Not verified:** a real webcam and a real phone (the synthetic track has no audio and no permission
story), a second camera at once, and the sticky behaviour with enough messages to scroll on
desktop — the room had none, so `sticky` was read in CSS rather than seen in motion.

## 28.57 "How it works" is legible on the photograph (2026-12-05)

The landing header sits directly on `off-duty-night.webp` with no scrim, and the link inherited the
hero's light ink. Over the bright half of the photograph — the pale sofa, the cream wall — that text
disappeared entirely; the owner's screenshot is the proof. It now uses `text-primary`, the same red
as the wordmark's dot beside it and the **Start a movie night** button below: measured in the
deployed preview, the link and the dot resolve to the same computed colour, `oklch(0.53 0.2 27)`.
Nothing else in the header changed.

**Verified:** the deployed landing page at 600 px and 1280 px wide, link rendered in that red and
readable against the hero. **Not re-checked:** the `/how` page itself, which this only links to, and
the same header when a future hero image is brighter or darker than this one — the colour is a
token, so a different photograph is a different contrast question.

## 28.58 The header link needs a backing, not a brighter red (2026-12-05)

§28.57 chose the hero's red from the owner's screenshot, where the link vanished over the bright
half of the photograph. Measuring the actual pixels showed that the reasoning was one-sided. The
link is right-aligned in a container capped at 1280 px, so the photo slides underneath it as the
window widens, and the background behind it flips:

| window | behind the link | hero red `0.53 0.2 27` | player red `0.78 0.12 27` |
| --- | --- | --- | --- |
| 1280 | dark window pane and moon, median luminance 0.014 | **2.8:1**, below AA | 7.8:1 |
| 1920 | pale cream blind, median luminance 0.73 | 4.4:1, marginal | **1.6:1**, invisible |

Reconstructing the crop (`object-cover`, `object-center`, 550 px cover) rather than opening the
page, because the owner asked for no browser tabs. No single red can pass both: AA for 12 px text
needs a text luminance ≥ 0.213 against the dark pane and ≤ 0.106 against the cream blind, and those
windows do not overlap. The cause is not the hue; it is that header text sits on a photograph with
nothing behind it.

So the link now uses the player's red, `0.78 0.12 27`, exposed as a token (`--primary-bright`, since
`--primary` in the night theme is also the wordmark's dot and the landing button, which were not to
change), on a `bg-background` pill — the same pill the "currently: off duty" chip beside it already
wears. Measured 6.84:1 for that red on the night background. At `≤640 px` the pill is dropped: the
phone cover puts the photograph at the bottom of the section, so the header there sits on solid
green and the bare text is already legible, and a pill would have overflowed a 320 px header.

**Deployed:** `how-link-pill-20261205a-001`, preview published, serving `index-DCQbSWwQ.css` and
`index-Czc6o8hD.js`; the served stylesheet carries `--primary-bright:oklch(78% .12 27)` and the
`sm:bg-background` utility, and the build exited 0.
**Not verified:** the rendered header was not looked at (no browser tab opened, per the owner), so
the pill's spacing beside the chip and the help button at 1280 and 1920 is unconfirmed, and 320 px
header width was reasoned about, not measured.

## 28.59 The camera bundle was already live; the republish changed no bytes (2026-12-05)

The owner asked for a build and deploy so the "still unpublished" camera change would go live.
Before rebuilding, the live chunk was checked against the source: `assets/index-Czc6o8hD.js` on the
preview already contained the camera strip's own classes (`h-[46vh]`, `sticky top-0`) — that is
§28.56's work from `f31fff4`, published at 14:41 in `camera-sheet-height-20261205a-001` and again
with the header pill at 22:23. Nothing camera-related was waiting.

The rebuild was run anyway, from `23bae6b` with `VITE_ROOM_ORIGIN` set, and is reproducible: it
emitted the same `index-Czc6o8hD.js` and `index-DCQbSWwQ.css` as the previous build, so
`camera-bundle-republish-20261205a-001` uploaded identical assets and the entry chunk's SHA-1 is
unchanged (`638741d4…`) before and after.

**Verified:** build exited 0; the published index answers 200 and still names those two assets; the
served chunk answers 200 at 329,427 bytes, carries the camera classes, and hashes the same as the
copies fetched either side of the deploy.
**Not verified:** the camera strip in a running room — this machine's browser has no camera device
and no browser tab was opened (§28.56 already measured the layout in the deployed preview with a
synthetic track; that measurement still stands, it was the same code).

## 28.60 A reload keeps its seat (2026-12-05)

A reload asked for the name again. That is the worst moment for it: the page had
just dropped a person who was already in the room, and the first thing it did was
make them retype what it already knew. The session store was in memory only, so
every refresh — and every crash recovery, which is the case this actually hurts —
started from the name dialog. The reconnect work (§10.6, §28.53) made reloads
common enough that the dialog became the main friction in the spike.

The seat now goes into this tab's `sessionStorage`, keyed per room
(`cineden.seat.<code>`), which is exactly where the relay token already lives
(§28.36) and for the same reason: it dies with the tab, a new tab starts empty,
and it is not `localStorage`. `lib/session.ts` gained `rememberSeat`,
`recallSeat` and `forgetSeat`; `pages/room.tsx` reads the seat in a
`useLayoutEffect` — before the first paint, so the dialog never flashes in front
of someone who has already answered — remembers the seat on arrival whatever
route brought the tab there (landing, `/new`, a code link), and forgets it on
`leave`. A different room in the same tab still asks, because the key is the
room.

RULES changed with it, because the old wording was true and the new behaviour is
not. C1 now names `sessionStorage` as one of the places a name may exist; C2 is
"asked once per tab, per room" instead of "requested every time", and says the
answer is forgotten on leaving and dies with the tab. The change is deliberately
the narrowest that makes a reload free: nothing survives the tab, nothing is
shared with a new tab, and no new storage key exists for anything but a name and
a role. One consequence worth knowing: a duplicated tab copies `sessionStorage`,
so the copy comes back as the same name in the same room with a second id.

## 28.61 The waiting room's chat no longer moves the page (2026-12-05)

Sending a message on the sofa page snapped the whole page back to the top. The
cause was `chatEnd.current?.scrollIntoView({ block: 'end' })`: a call on a node
inside the chat list scrolls *every* scrollable ancestor, and the outermost one
is the window. So each message — and each notice — re-aligned the document, not
just the 11rem list.

Measured, not guessed: `lobby-scroll.html` reproduces the call with the app's
built CSS in headless Chrome, at 390×844 and at 1280×800, and both report
`before=520 after=0`. The list scrolls to its end (225px) and the window lands at
the top in the same frame, which is the reported symptom exactly.

`Lobby` now holds a ref to the list itself and sets `scrollTop = scrollHeight` on
it. That moves the one box it is allowed to move, and nothing else. A harness of
the same card also confirms the other half: typing alone (the composer grows via
`field-sizing: content`) leaves `scrollY` untouched at both widths, so the
composer is not the culprit and is unchanged.

The player's copy of this pattern (`Watching.tsx`) is left alone: the player is
`h-dvh` with no document scroll, so the same call cannot move the window there.

## 28.62 The seat restore, read again (2026-12-05)

§28.60 worked but carried two pieces of state for one question. `Room` held
`asked` next to the session's `name`, only to distinguish "the seat has not been
read yet" from "it was read and there is none", and the dialog wrote the seat to
`sessionStorage` itself while `Session`'s mount effect wrote it again a moment
later. Neither was needed.

The read is now during render — `recallSeat(code)` is a read-only
`sessionStorage` lookup, so it can happen before the first paint — held in one
`useMemo` (`null` once a name exists). A layout effect puts that seat into the
session; while it is there but not yet applied, the room renders nothing, which
is also one frame of nothing, so the dialog still cannot flash. A tab with no
seat renders the dialog on its very first frame instead of after an effect.

There is now exactly one writer: `Session`'s effect, which is mounted however the
tab arrived — landing page, `/new`, a code link, or the dialog — so the dialog
just sets the session and lets that effect remember it.

**Verified:** `tsc --noEmit` clean; build exits 0 with the expected entry chunk.
**Not verified:** a real reload in a browser (no tab was opened, as asked). The
paths are reasoned through: no seat → dialog on frame one; seat → nothing, then
`Session`, which reconnects with the stored id; `leave` still calls `forgetSeat`
before resetting, so walking away still asks in that room.

## 28.63 The simplified restore is on the preview (2026-12-05)

The owner asked for the simplified seat restore to be published. Built from
`030bc2e` with `VITE_ROOM_ORIGIN` set: entry `index-Ba-9-hNl.js` (329,993 bytes),
stylesheet unchanged (`index-DCQbSWwQ.css`). Deploy
`seat-restore-simplified-20261205a-001` succeeded at 23:33:34Z and the preview
reports `published: true` with that `deployed_at`.

**Verified:** `GET /` answers 200 and names `assets/index-Ba-9-hNl.js`; that chunk
answers 200 at 329,993 bytes — the same SHA-1 as the local build — and carries
`cineden.seat.`; the stylesheet answers 200; the previous chunk
(`index-cidp3icm.js`) now answers 404, so nothing is serving the old restore.
**Not verified at deploy time:** a reload on the live preview — the owner made
that check the next thing they asked for, so it has its own account here.

**Then verified end to end, headlessly (2026-12-05):**
`C:/Users/kanis/AppData/Local/Temp/seat-verify.mjs` drives the deployed preview
over the Chrome DevTools Protocol in `--headless=new`, with its own throwaway
profile — no window, and nothing in the owner's browser. Both roles were run,
a `#host=1` room and a plain code link, and both report the same sequence: the
dialog on the first visit; the typed name arrives in the lobby with
`cineden.seat.<code>` holding `{"name":"Buffy","isHost":…}`; after
`Page.reload({ignoreCache:true})` the room comes back with **no dialog** — and a
`MutationObserver` armed before the reload never saw the dialog at any point, so
there was no flash either — with the seat still stored; the header's Leave (with
its confirm) lands on `/` with the key gone; opening that room again shows the
dialog with no key present.

One incidental sighting: the first run reused a room code from a previous probe
and, after its reload, fell to the "Can't reach the room service" page (which
offers "Back to start", the same `leave` handler). The second run used a fresh
code and stayed in the lobby before and after the reload, so that was stale-room
behaviour, not the restore path. Neither run's seat behaviour differed.

## 28.64 The invite link restores the seat too (2026-12-08)

`/join/<code>` asked for the name on every reload. The room page did not, because it restored the
seat §28.60 stores (`cineden.seat.<code>`); the join page read the name only from memory and, worse,
never wrote the seat at all — only `Session` on the room page did, so a tab that had entered its
name on the invite link had nothing to restore.

The restore is now one piece of code, `useRestoredSeat(room)` in `lib/session.ts`: it reads the seat
during render, puts it into the session in a layout effect before the first paint, and reports
`restoring` for the one frame where the name is not in memory yet. The room page uses it instead of
its own copy, and the join page uses it too, rendering nothing for that frame. The join dialog's
`onDone` now writes the seat as a viewer (the invite is the guest path), and "Back to start" forgets
it and resets the session: backing out of an invite is leaving, not reloading, so the next visit asks.
A tab that restores a host seat and then opens the invite is still restored as the host — it was that
tab's seat in that room.

**Verified headlessly on the deployed preview**, the same way as §28.63 — headless Chrome over CDP,
its own throwaway profile, no window and nothing in the owner's browser — at 390×844, on
`/join/SJOINC16`:

| Step | Observed |
|---|---|
| Cold visit | the dialog |
| Name typed | `cineden.seat.SJOINC16` = `{"name":"Buffy","isHost":false}`, dialog gone, page probes and reports "That room has ended" (no host behind the code) |
| `Page.reload({ignoreCache:true})` | **no dialog**; a `MutationObserver` armed before the reload never saw one; key still stored; page back to "Connecting..." |
| "Back to start" | `/`, key `null` |
| The link again | the dialog, no key |

The room page was re-run against the same build and still passes §28.63's six steps, so the shared
hook did not change it.

**Not checked:** a join that actually reaches a host. The probe found no host, so the join page
stopped at "That room has ended"; the restore is the same code on both pages and was measured on
both, but nobody was seen arriving in a lobby through the invite link.

## 28.65 A third connection per pair, and its signalling budget (2026-12-08)

Every place that counted connections assumed two per pair — the movie and voice (§14.1). The camera
adds a third (§14.3), so a tab at capacity negotiates six connections rather than four, and
`SIGNAL_LIMIT` was sized for four.

- `SIGNAL_LIMIT` is **90 per 10 s**, up from 60 (`packages/protocol/src/room.ts`). The arithmetic is
  written at the constant and in §8.5: 6 × (1 offer + 9 candidates) = 60 for the burst, about 7
  viewer repair asks in a window (voice and camera each ask every 3 s), 10 more for one retried
  offer — 77, with 90 leaving a retry in hand.
- The failure this prevents is silent: a dropped frame is a dropped ICE candidate, and a dropped
  candidate is a pair that never forms. The room service drops over-limit frames without an error,
  so a 60 limit would show up as a camera that "does not connect" on some pairs, not as a warning.
- The rest of the count still holds: one socket per tab (§8) and three people, so `VIEWER_CAPACITY`
  and the per-socket limits are unaffected; only the signalling burst grew.

**The limit is server-side.** The page reaches the room service at
`https://cineden-room.cineden.workers.dev` — the origin is baked into the lazy `viewer-*.js` chunk by
`vite.config.ts`'s `roomOrigin` plugin, and a socket to `wss://…/ws?code=…` there answered `pong`
when probed on 2026-12-08. The new 90 only applies once that Worker is deployed (`wrangler deploy` in
`workers/room`), which this change did not do: until then the live service still enforces 60. The
preview's own origin has no `/ws`, so the room socket has always had to be that Worker.

## 28.66 Camera bytes are in the relay allowance (2026-12-08)

§28.41 wrote down that camera bytes crossed the relay outside §10.4's counter. They are counted now.

- `relay.ts` exports `sampleRelayed(connection)`, the one sampler both counters use: the nominated
  succeeded candidate pair, relayed if either end is a relay candidate. The host's budget uses it
  exactly as before.
- The budget gained `addReported(bytes)`, clamped to 2.5 MB per report — about eleven seconds of a
  1.8 Mbps camera — so one wrong or hostile number cannot spend the allowance by itself.
- `camera.ts` measures its own camera connections every second and hands over the deltas: straight
  into the budget on a host, and over the `ctrl` channel on a guest as `{t:'camBytes', bytes}`. The
  host adds them with the same `add()`, so the 80% notice and the 6 GB stop include camera traffic.
- The report exists because of A3: the host holds the only counter, and at capacity one camera pair
  (guest↔guest) never crosses it. A counter that silently misses a third of the camera's traffic is
  the thing §10.4 calls worse than a stated scope.
- `PROTOCOL_VERSION` stays 1: `camBytes` is additive, and a host that has never heard of it counts
  what it counted before (§9.1).
- Voice is unchanged and still outside the cap (§10.4, §28.23).

**Not verified at all.** No camera device exists in this machine's browser, no relayed pair was
measured, and no movie was played. The accounting is typechecked (`tsc --noEmit`, exit 0) and built;
the figures (0.81 GB/h per camera at 1.8 Mbps, 2.4 GB/h for three) are arithmetic, not observation.
What would show it working is a forced-relay pair with a camera on, watching
`window.__cinedenRelay.bytes` rise by the camera's share — §22.2's Run B is where that belongs.

**Deployed.** `join-restore-camera-bytes-20261208b-001` (preview, succeeded 2026-12-08T12:23:14Z;
the first attempt, `…-20261208a-001`, lacked the join page's own `rememberSeat` and was replaced
after the headless run caught it). The preview answers `GET /` 200 naming
`assets/index-BJOAJPRv.js`, which is 330,625 bytes, SHA-1 `7d3ef23c9555fa14c808f9ce8e47222e96b82d3d`
— identical to the local build; `assets/viewer-Bq3yokoV.js` is 29,875 bytes, SHA-1
`720aa2b7c9ec26415ba66dc7116646fccb165d79`, and carries `camBytes` and the room origin; the CSS hash
is unchanged (`index-DCQbSWwQ.css`); the previous chunk `index-Ba-9-hNl.js` now answers 404.

## 28.67 One count per camera byte (2026-12-08)

§28.66 counted a camera connection from both ends: the camera sampler measured
`bytesSent + bytesReceived` on every pair, and a camera pair is held by both tabs, so each
direction was metered twice against §10.4's cap. That is the same mistake the movie's counter
avoids by being per pair and per tab (§10.4), made in the one place where a second tab also
counts.

- The camera sampler now counts only the bytes **this side sends** (`camera.ts`,
  `sampleRelay`). Each end sends one direction of the pair, so the two ends together count
  `A→B + B→A` — every relayed byte exactly once, with no tie-break deciding which end reports.
- Nothing else changes: a guest still reports its half over `ctrl` as `{t:'camBytes', bytes}`
  because the host holds the only budget (A3), and a guest↔guest camera is still covered
  because both of its ends are guests.
- The movie counter is untouched: the host's `sent + received` on one connection is already
  the whole pair.

**Not verified:** no camera device and no relayed pair exist on this machine, so the arithmetic
is typechecked and built, not observed. §22.2's Run B is what would show the figure against a
metered call.

## 28.68 The seat tiles in the chat column (2026-12-08)

The column held only other people's cameras, and only while those cameras were on: with every
camera off the chat had no seats in it at all, and a person talking could not be seen. The
owner asked for the column's video placeholder to carry the camera and microphone buttons and
device settings, to collapse to a name, and to mark who is talking.

- `SeatPanel` renders one tile per seat: this tab's own first (`name (you)`), then every other
  member from `members` whether or not their camera is on. An own tile is mirrored, shows the
  picture from `Camera.local()` once one exists, and carries the controls; another seat's tile
  is the picture, or its name on a quiet surface.
- The control row is the picture from the owner's sketch: camera, microphone, settings, three
  equal cells under a hairline. The microphone is still push-to-talk (§14.1) — hold, not a
  switch — because opening it for the room is what §14.1 refuses to do by default; the tile
  says so on the button ("Hold to talk") instead of pretending to be a mute toggle.
- Settings (`DevicePicker`) lists the microphones, cameras and speakers the browser reports,
  plus "System default". All three take effect on what is already running (§28.71): an open
  microphone reopens on the new input, a camera reopens its live track, and a speaker is applied
  to every voice element through `setSinkId`. RULES C6 allows it: the names are read to offer
  the choice capture needs, and nothing is stored.
- A collapse button on each tile shrinks it to one row: the seat's initial, its name, the
  talking mark and an expand button. The column is 320 px wide, and two previews at 16:9 are
  most of it.
- Who is talking is measured per voice connection, in `voice.ts`: voice is one connection per
  pair (§14.1), so the `audioLevel` of each inbound stream names the person it came from and
  nothing has to be broadcast. `VoiceStatus.talking` is that list; this tab's own talking is
  its `state`. The mark is a ring around the avatar or a dot on the collapsed row — state,
  not decoration (RULES F6), transform and opacity only, with the ring drawn as a static
  border when `prefers-reduced-motion` is set (F16).

**The room service is deployed.** `wrangler deploy --config wrangler.jsonc` in `workers/room`
uploaded `cineden-room` version `2d1221cc-97fe-4d2f-971d-25e55a69cdc7` on 2026-12-08, so
§28.65's 90 is live. Measured, not assumed: two sockets joined a throwaway room
(`LIMITCHK`) as host and viewer on `wss://cineden-room.cineden.workers.dev/ws`, and 85 `ice`
frames sent inside one ten-second window arrived 85 of 85. The old limit of 60 would have
dropped 25 of them.

**Not checked:** no camera, no microphone and no second person exist on this machine, so the
tiles were built and typechecked (`tsc --noEmit`, exit 0) against a passing `vite build`, and
their behaviour was not run: no self preview, no device switch, no talking ring. The web
preview was not redeployed — the phone still loads §28.66's build until it is.

## 28.69 The microphone is a switch, not a hold (2026-12-08)

§28.68 left the microphone button as push-to-talk, because §14.1 says the microphone is not
opened by default. The owner asked for the sketch's behaviour instead: a click opens it, a click
closes it, and it starts closed. That is still "not opened by default" — the click is the
person's choice — so §14.1's wording is amended rather than broken.

- `SeatPanel`'s microphone button is a toggle: `onClick` with `aria-pressed`, "Turn the
  microphone on" / "Turn the microphone off", starting off with the slashed microphone the sketch
  has. The player's microphone button is the same switch, because one microphone with two
  different behaviours is a way to hang up on yourself: opening it on the tile and releasing a
  hold on the player would close it.
- `V` still holds it. Pressing it opens the microphone, letting go closes it, and a window that
  loses focus closes it too — the latch is closed by the same call the hold uses.
- A refused microphone puts the switch back to off, so the button never claims to be sending
  while the browser is blocking it.
- A collapsed tile now starts at its own top edge (`self-start`), which is what makes it a thin
  row: without it the grid stretched the row to a neighbour's height and a "collapsed" tile was
  a tall empty box.

**Checked in a real browser this time** (the owner was done with the device, so the local stack
was run: `npm run dev`, `npm run room`, the companion serving `avengers-1080p-h264-8min.mp4`,
one host tab and one guest tab):

- the tiles render in the chat column — own seat first with the three-cell control row, then the
  guest's seat, both as the sketch's placeholder when no camera is on;
- the microphone starts off ("Turn the microphone on", `aria-pressed=false`), one click opens it
  (`__cinedenVoice.state` went `off` → `talking`, trace `voice: microphone open`), the next click
  closes it (`talking` → `ready`, both buttons back to "on");
- the settings popover lists the real devices ("Microphone 1", "Speaker 1", camera default only);
- collapse gives a 37 px row with the initial, the name and the expand button; expand restores the
  tile.

**Not checked:** there is no camera on this machine, so the camera button, the self preview and
the mirrored picture were not exercised; and nobody spoke, so the talking ring and dot were not
seen. The Room's relay/TURN path and the two-machine legs (§22.2 Run B/C) are untouched.

**The preview is republished** — `sites_deploy` to the preview environment at 13:38 UTC, so the
phone loads this build: `index-D7L23YfP.js`.

## 28.70 The open microphone wears its warning (2026-12-08)

§28.69 made the microphone a switch, so it can now be left open while the movie plays. §14.1
already said headphones are effectively required — echo and feedback are the price of a speaker
playing the film back into an open microphone — but that rule lived only in this document, where
the person about to be told off by their own room would not read it.

- **The seat tile says it.** While this tab's microphone is open, its tile carries a line under
the control row: a headphones mark and "Headphones, or the room hears the echo.", in §28.49's
butter, the colour this screen already uses for "this is the thing that costs". The sentence is
short on purpose — a phone's tile is 164 px wide, and the measured line is two lines (33 px)
there rather than the three a longer copy took. The full reason is the line's tooltip. The tile's
group label gains `, microphone on` for a screen reader.
- **A collapsed tile keeps the mark.** A 38 px row has no room for the sentence, so it shows the
headphones icon alone with the full sentence as its tooltip; the label still carries
`microphone on`.
- **The header says it too.** The player's header gets a `Headphones needed` pill next to the
Direct/Relayed badge, with `role="status"` so it is announced when it appears, and the full
sentence as its tooltip. The tile scrolls with the chat; the header does not, which is why the
warning is in both.
- It appears and disappears with the same state the microphone button reads (`micOpen`), so it
cannot say headphones are needed while the microphone is closed, and a refused microphone —
which resets that state (§28.69) — takes the warning with it.

**Checked in a real browser** (local stack: `npm run room`, the dev server on 5173, the companion
serving `avengers-1080p-h264-8min.mp4`, host tab and one guest tab):

- with the microphone closed nothing on the page says headphones, and the header reads
  `R8VER9 · Direct · …`;
- one click on the tile's microphone: `__cinedenVoice.state` `off` → `talking`, the header gains
  the `Headphones needed` pill (`role="status"`, 21 px tall) and the tile gains the butter line,
  and the tile's group label becomes `Kani (you), talking, microphone on`;
- at 390 px wide the header grows to 89 px and wraps the pill onto the second row without
  overflow (pill ends at 304 px of 390), and the tile's line is two lines (33 px) in a 164 px
  tile;
- collapsed, the row is 38 px, carries the headphones icon with the full sentence as its
  tooltip, and the label keeps `microphone on`;
- the second click closes it: `talking` → `ready`, the pill and the tile line both leave, no
  "Headphones" text remains anywhere on the page, and both microphone buttons read `false`.

**Not checked:** nobody on this machine can hear the echo the warning is about, so the warning's
*claim* was not experienced — only its appearance and its rise and fall with the microphone. The
camera legs and §22.2 Run B/C are as §28.69 left them.

**The preview is republished** at 14:03 UTC (receipt `7ce98dbd-56fb-47d9-a6ae-9af176c7a905`,
`succeeded`, environment `preview`, still `published: true`), so the phone loads this build:

- the root document asks for `assets/index-CVUz2O4W.js`, and that file answers **200**;
- §28.69's `assets/index-D7L23YfP.js` answers **404**, so nothing is falling back to the old build;
- the served bundle contains `Headphones needed`, which is the header pill's text, so the bytes
  the phone downloads are the ones with the warning and not merely a renamed older build.

The warning on the phone itself — whether the two-line tile copy fits beside a real camera tile
in a 320–390 px column — is the owner's check to make, not this document's.

## 28.71 The device picker changes what is already running (2026-12-08)

§28.68 shipped the picker with a promise it did not keep: the settings listed the devices the
browser reports, but a change reached nothing that was already open. Three separate faults, all
now fixed in `voice.ts`, `camera.ts` and `DevicePicker.tsx`:

- **The microphone died instead of moving.** `setInput` stopped the track and set it to `null`,
  while `holding` stayed true — so the tile went on saying "talking, microphone on" over a track
  that had been released, and nothing reopened it until the person toggled the microphone off and
  on again. An open microphone now reopens on the new input at once (`swapMic`), through the same
  `ensureMic` every other open uses, and a reopen that fails says so through §28.69's blocked
  state, which puts the toggle back to off. A **closed** one only remembers the choice, so a
  switch still cannot land mid-sentence.
- **The speaker was set to `''` and nothing checked.** `setOutput` did apply to every element, but
  an empty id is the one value some browsers refuse, so "System default" after a chosen device
  could leave the element on the old speaker with a trace nobody reads. It now falls back to the
  device the browser's own list calls `default`, and says in the trace whether a browser has
  `setSinkId` at all.
- **The camera could be left on the camera just replaced.** `setDevice` did reopen a live track,
  but two quick picks raced: the slower `getUserMedia` could resolve last and be adopted. A
  `generation` counter now decides which open wins and closes the other stream unadopted, a swap
  no longer flickers the state through `starting` (so the button and the tile stay `live`), and a
  swap that fails leaves the camera that was already sending alone instead of blanking the room.
- **A select that could not choose says so.** A page not yet allowed to use the devices gets them
  back with no `deviceId` at all, so every option meant "the system default" and the control was
  a no-op that looked live. Such a select is now disabled, with the reason as its tooltip.

**Checked in a real browser**, host tab and one guest tab in a room on the local room service:

- **microphone:** with the microphone open (`state: talking`), choosing a second microphone
  reopened `getUserMedia` with `deviceId: {exact: mic-b}` and the state stayed `talking`; choosing
  a third reopened on it and the **previous track was `ended`** while the new one was `live`, which
  is the release that used to be missing;
- **speaker:** choosing a device called `setSinkId('spk-b')` on the one voice element already
  playing the guest, and choosing "System default" called `setSinkId('')` on that same element —
  no fallback call was needed, so this Chromium accepts the empty id;
- **camera:** with the camera off, a camera choice only remembered itself (no `getUserMedia`);
  turning it on opened on the chosen device at 1280 wide and `state: live`; choosing another while
  live reopened on it, `state` read `live` **immediately after the change** (no `starting`
  flicker), the first track was `ended`, the second `live`, and turning the camera off ended both;
- **the disabled select:** after reloading with a browser that reports devices without ids, the
  microphone and speaker selects render `disabled` and the list still names them.

**How much of this is real hardware.** The machine has no camera and this browser profile reports
the microphone as blocked (`navigator.permissions.query` says `denied`, `enumerateDevices` returns
no ids and no labels), so the device sources were **stubbed** for the checks above: a
`MediaStreamAudioDestination` for microphones, a canvas `captureStream` for cameras, and an
`enumerateDevices` with invented ids. What that proves is the wiring — React state → `setInput` /
`setOutput` / `setDevice` → the browser API calls, the track release, the state the screen reads —
not that a particular pair of real devices sounds or looks right.

**Not checked:** no second human spoke, so the talking ring and the guest hearing the swapped
microphone were not observed; a real `setSinkId` move to a second physical speaker is unproven,
as is a real camera swap. §22.2's two-machine legs are untouched, and the preview was not
republished for this section.

### 28.71.1 A second look at the same change (2026-12-09)

Reading the committed diff again found two faults the first pass missed, both in the microphone
alone — the speaker and camera parts held up as they were written.

- **Two quick picks lost the second one.** `swapMic` decided whether to reopen from `mic !== null`,
  but the first pick had already set `mic` to `null` while its `getUserMedia` was still pending. A
  second pick therefore read "nothing is open" and only remembered its own id, and the open still
  in flight then adopted the device that had just been replaced. The wish is now read from
  `holding`, which does not depend on a track existing.
- **A closed microphone that still held its track claimed to be waiting.** Closing the microphone
  keeps its muted track for a fast reopen (§28.69), so `state` reads `ready`. A pick on it released
  the track and left `ready` standing with nothing behind it. It now says `off`. No screen reads
  `ready` (the tile and the header read `blocked` and `talking` and the `micOpen` latch), so this
  was a lie in the engine's evidence, not on the page.
- **One open path, one winner.** `ensureMic` was removed. `openMic` is the only way a microphone
  opens, and it carries the same `generation` counter the camera got: a newer open, or a close,
  makes the older answer stop its own track and return unadopted, so a slow prompt can neither win
  nor leak a live microphone. `releaseMic` stops the held track and bumps that counter, and
  `stop()` uses it, so a tab torn down mid-prompt leaves nothing recording.
- **The picker computes its warning once.** `DevicePicker` now names the "the browser is not naming
  its devices" condition `blind` and reads it for both `disabled` and the tooltip, instead of
  evaluating the same two-part test twice. No behaviour changed.

**Checked in a real browser** again, same local stack, host and guest in one room, the device
sources stubbed as above (mic B is slow on purpose, mic C is fast):

- with the microphone **closed**, choosing `mic-a` called no `getUserMedia` at all and `state` read
  `off` with the select showing `mic-a`;
- opening the microphone then asked for `mic-a` — the remembered choice — not the system default,
  and `state` read `talking`;
- choosing `mic-b` and `mic-c` in the same instant ended with `mic-c` **live**, `mic-b` **ended**
  (it lost the race and was closed unadopted), and `state` still `talking` — the leak that would
  have left a live microphone behind the chosen one did not happen.

**The close-then-pick leg, replayed on 2026-12-09** in the same local stack (host and guest in
one room, the same stubs, the first microphone a plain source and mic B the slow one):

- the microphone was opened, so `state` read `talking`, one `getUserMedia` had asked for the
  system default, and that track was `live`;
- closing it left `state: ready` and the same track still `live` — the muted track §28.69 keeps
  for a fast reopen, which is the state this leg needs;
- choosing **Mic B** then called **no `getUserMedia`**: the held track went `ended`, the engine
  said `off`, and the tile went back to "Turn the microphone on". The false `ready` this pass set
  out to remove did not appear, and `mic-b` was only remembered — not opened on a closed mic;
- turning the microphone on again asked for **`mic-b`** and read `talking`, with `mic-b` `live`
  and the earlier track still `ended`. The remembered choice was picked up by the next open, as
  §28.71 promised.

**Not checked:** nobody spoke, so nothing was heard. The speaker and camera legs were not re-run —
they were not touched by this pass. §22.2's two-machine legs are untouched.

### 28.71.2 The preview republished for the phone (2026-12-09)

Built with `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev` (`index-CK-6Y3TR.js`,
the same chunk the local stack served for the checks above) and deployed to the **preview**
environment: operation `5b75a531-2b84-46c1-ae03-89be11ef6105`, request
`b1f6a2d4-7c93-4e15-9a68-2d5b0e7f3c21`, **succeeded**, `deployed_at` 2026-12-09T11:36:55Z, and
`sites inspect` reads `published: true` with `unpublished_at` null. Production stays unpublished.
The page was opened afterwards: it serves that chunk, renders the landing page and logs no console
error. So the phone now loads §28.70's headphones warning **and** §28.71's device switching,
which the last republish did not have. What the phone does with it is still the owner's report.

### 28.72 The three-phone room: what it showed (2026-12-09)

The owner ran a three-device room — one PC on the home Wi-Fi, one iPhone on the same Wi-Fi, one
Android on mobile data — and reported seventeen points. This section answers them. Items that
were already right keep no entry: the microphone, the headphones warning following it, the device
names in the settings, and the microphone closing when the tab closes.

**The camera handshake was landing on the movie's connection.** `viewer.ts` and `host.ts` dropped
`voice`-tagged messages and nothing else, so a `cam` offer addressed to a seat was answered on the
**movie's** peer connection, and a `cam` answer was applied to the movie's own offer. Two effects:
the camera's own answer was then refused (its connection was no longer in `have-local-offer`), so
no remote picture ever arrived, and the movie's connection was given a video answer it had not
asked for. Both files now ignore **every** tagged message; the movie's own handshake is the only
one that carries no tag. That was one cause, and §28.72.2 found the second one — the id the
picture is filed under.

**A camera the room cannot see is now a claim, not a stream.** A `presence` event carries this
seat's `mic` and `cam` (§28.72), sent when either changes and repeated with the 4 s heartbeat, so
a late joiner learns it. Nothing is stored. The chat's seats and the tiles over the movie read it:
a person whose camera is off gets a thin row, not an empty 16:9 box, and only a camera the room
says is on is drawn over the film. That is what produced the stack of black `Guest` tiles: every
reloaded phone left a receiver track behind, and nothing tied it to a person.

**The seats carry the marks.** Each tile and each row shows that person's microphone and camera
with the plain or slashed icon, and the row shows them on the far side from the name; the own
tile keeps the buttons it had. Mic and camera are no longer in the progress bar while the chat is
open — the tile owns them there — and only appear in the bar once the chat is collapsed. `V`
still holds the microphone either way.

**A camera can be put away.** With the chat collapsed the tile may be dragged past the right edge;
letting go there hides it and leaves one tab at the edge per hidden tile, which brings the picture
back. Dragging still cannot lose a tile past the other three edges.

**The movie fills its stage.** The element is now inset in the stage rather than sized by the flex
row, and the stage gives up its padding, so a phone in portrait gets every pixel it has. The
fullscreen button was a no-op on an iPhone, which has no `requestFullscreen` on the document; it
now falls back to the element's own `webkitEnterFullscreen`. A touch (not only a move) brings the
controls back.

**The movie starts with sound.** A guest used to mount muted (§28.72 item 14). It now plays with
sound, and a browser that refuses sound on its own still gets a picture: the first refusal starts
it muted and the next touch turns the sound back on. The voice elements do the same — an iPhone
would not play the room's voices until a microphone prompt happened to be the click that allowed
them, which is exactly the report.

**The talking ring on the other screens.** Safari reports the inbound level as `mediaType`, not
`kind`, so the ring for a guest could never light on a phone. Both are read now.

**Why the relay was used while the badge said Direct.** The badge describes the **movie's**
nominated pair. ICE does not find that pair first: every connection is created with the relay in
its server list, so the browser gathers a relay candidate for it — an allocation the provider
meters — before it tries the direct one and wins. A three-device room has three connections per
pair (movie, voice, camera), so the relay was being asked for six allocations per tab while the
movie went direct. Voice and the camera now ask for no relay at all (`peerConfiguration({ relay:
false })`, §28.72): they are optional, and a room whose only path is the relay keeps the movie.
The movie's connections still gather a relay candidate as the backup §10.3 promises; removing
that would need a second ICE attempt after a direct failure, which is not built.

**What this pass did not fix, and cannot from here.** The iPhone played the movie's sound but not
its picture. That is a decode failure of that file on that phone — Chrome and the Android browser
decoded it — and no camera or layout change touches it; the file's video codec has to be checked
(`ffprobe`), or another file tried on the same iPhone. The audio that "chipped" once the iPhone's
microphone was allowed is most likely the phone's own echo canceller working on the earphone
path; nothing in this pass changes it. Neither was measured here: there is still no iPhone, no
second network and no camera in this workspace.

**Checked:** `npm run typecheck` (both workspaces) and `npm run build`
(`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev`, chunk `index-CpJbUHnr.js`), both
exit 0. Then one room on this machine, a host and a guest tab and the 8-minute file:

- both seats under the chat were one thin row each — `PC (you)` with its three buttons under it,
  and `Phone` without any — where an empty 16:9 box used to be, and each row carried the two
  marks (`microphone is off`, `camera is off`);
- the guest's row for the host said the same, so `presence` crosses the room both ways;
- the progress bar had **no** microphone or camera button while the chat was open, and had both
  once the chat was folded, with no seat rows left on the screen;
- the video element measured exactly the stage it was given (390 × 312 CSS px in a 390 × 844
  window) and the film was centred in it; with the window at 844 × 390 the chat stood as a
  320 px column on the right and the stage took the other 524 px;
- after the tag filter, the guest was still playing the file (readyState 4, 1920 × 1040, its own
  clock running), so the movie's handshake did not lose anything to the stricter filter.

The camera, the hidden-tile tab, the iPhone and the relay spend were **not** observed: they need
three devices, two networks and the provider's dashboard. The cameras could not even be stubbed
here without a stream to hide, so §28.72's tile and its tab are reasoned, not seen.

### 28.72.1 The preview republished with this pass (2026-12-09)

Built with `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev` (`index-DnKGd05c.js`) and
deployed to the **preview** environment: operation `adfc55bc-03f9-4c46-ba41-17b64d662676`,
request `c4f7a1e2-9d63-4b58-8a71-2e5f0d9b3c46`, **succeeded**, `deployed_at`
2026-12-09T14:33:56.861Z, and `sites inspect` reads `published: true` with `unpublished_at` null.
Production stays unpublished. A phone on the preview gets §28.72 from now on; the camera, the
seats and the relay are still to be seen on real devices.

### 28.72.2 The camera proved with two tabs, and the id it was filed under

The stub run found a second, larger cause. `useRoom` made the room's member id with its own
`crypto.randomUUID()`, while every peer connection names itself with `seatId()` — a **different**
random UUID. The camera engine files a remote picture under the peer's signalling name, and the
chat looks it up under the member's room id, so the two never met for a guest. Only the host
worked, because its signalling name is the fixed `host`. The same mismatch is why §28.68's talking
ring lit on the tab whose microphone was open and on no other: `voiceStatus.talking` carries
signalling names too. `useRoom` now takes its id from `seatId()`, so a seat, a voice connection, a
camera connection and a `presence` line all speak of one id.

**Checked in two tabs of this browser**, one local stack, the 8-minute file, and a stubbed camera
in each tab: `getUserMedia` returned `canvas.captureStream(10)` — the host's canvas orange with
`PC CAMERA` painted on it, the guest's blue with `PHONE CAMERA`.

- each tab reported `__cinedenCamera` `state: live`, one connection, and drew its own picture;
- the **host drew the guest's** picture at 640 × 360, and a pixel read from that element was
  `69, 123, 156` — the blue of the guest's canvas;
- the **guest drew the host's** picture, pixel `231, 110, 81` — the orange of the host's canvas;
- the seats agreed: the host saw `Phone, microphone off, camera on`, the guest saw
  `PC, microphone off, camera on`;
- with the chat folded the guest's tile sat over the movie at its default corner; a mouse drag
  from the tile (x 351 → 451, in a stage 475 wide) and a release there removed the tile and left
  one tab, `Show Phone's camera`; pressing the tab put the tile back at 351 with the same blue
  picture and removed the tab;
- the default corner was moved to 84 px above the stage's bottom, because the round Open chat
  button floats in that corner while the chat is folded and was covering the tile's label.

**Not checked:** a real camera, a phone, and a guest↔guest camera (that needs a third tab). The
stubbed tracks are canvas frames, so this proves the connection, the filing and the two gestures —
not the picture quality or the camera's own constraints.

### 28.72.3 The preview republished with the id fix (2026-12-09)

Built with `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev` (`index-g_yGJ0gb.js`) and
deployed to the **preview** environment: operation `5e0fda41-aa33-451b-91eb-f895003a728d`,
request `f2b8c4d6-3a19-4e72-9c05-6d8b2f4a7e13`, **succeeded**, `deployed_at`
2026-12-09T14:44:12.328Z; `sites inspect` reads `published: true` with `unpublished_at` null.
Production stays unpublished. The preview before this one had the id mismatch, so a camera could
only ever appear when the host shared it; this republish is the one the three-device test needs.

### 28.72.4 A second look at the same four areas (2026-12-09)

Read again while the owner tests, with an eye for what is not needed. Four things came out, none
of them behaviour the room promises:

- **This tab's own tile no longer repeats the marks.** It showed a microphone and a camera mark
  beside the buttons that say the same two things. The marks now belong to other people's tiles,
  where nothing else says it; the own tile's `aria-label` still follows the microphone, because a
  screen reader has no buttons to read.
- **A `presence` line for this tab no longer re-renders the room.** `reportMedia` wrote the value
  into the member list and flushed it, but `seats` drops this tab's own member, so nothing ever
  read it. It now only posts, and the heartbeat still repeats it for a late joiner.
- **The camera's `ended` listener is gone.** It was added when a tile was drawn from a stream; the
  room's `cam` flag now decides a tile (§28.72), so a track ending decided nothing.
- **A forced-relay run keeps the relay for voice and camera.** §28.72 took the relay out of those
  two connections; §22.4's all-relay run needs it, or the run that exists to prove the relay has
  no voice or camera in it at all.

Nothing else in the four areas was duplicated: the id change stays one line in `useRoom`, and the
seat tile's three branches (no picture, folded, picture) each own their layout.

**Checked:** `npm run typecheck` (both workspaces) and `npm run build`
(`index-BBghrJqt.js`), both exit 0. The seat panel was **not** looked at in a browser this time:
this build is local only, and the phone test is running against `index-g_yGJ0gb.js` on the preview.
Nothing was republished, so the three devices keep the build §28.72.3 shipped.

### 28.72.5 The seat panel, looked at (2026-12-09)

A local room (`K7J9TK`), host tab `PC` and guest tab `Phone`, with a canvas stub as the guest's
camera (`captureStream(10)`, the §28.72.2 recipe). What the four states showed, read from the DOM
and from two screenshots:

| State | What it showed |
| --- | --- |
| own row, camera off | the name, then the three controls under it. No marks. |
| own tile with a picture | the picture (mirrored), the collapse chevron, the name, the three controls. No marks. |
| other person's row | the name, the microphone mark, the camera mark, nothing else. |
| other person's picture, folded | the name, both marks, the expand chevron. The chevron brought the picture back. |
| other person's picture, unfolded | the two marks in one pill at the top right, the collapse chevron at the top left, the name bar. |

No layout defect. Nothing was changed after the look. The picture over the marks was a dark frame
in the host's screenshot, because the browser hides both tabs and pauses their media: that is not
proof of a bad picture, and §28.72.2 already proved a remote picture arrives and draws.

**One open question, not fixed blind.** After I reloaded the host tab, the guest's tile stayed a row
while the guest's camera was on, `__cinedenCamera.connected` said `1` on both sides, and turning the
guest's camera off and on did not fill the tile. Both tabs were hidden to the browser, which slows
their timers and pauses their media, so this may be that and not the reload. A host reload is not in
the three-device steps; it needs a visible-tab retest before anything changes. §28.72.6 answers it.

### 28.72.6 Does a host reload lose the guest's camera tile? No (2026-12-09)

Room `BXP8KQ`, host tab `PC` and guest tab `Phone`, the guest's camera a canvas stub that redraws
its label ten times a second. The host showed the guest's picture before the reload. Then the host
tab was reloaded twice, and after each reload the panel was read again:

| After | Video element | Picture | Trace |
| --- | --- | --- | --- |
| first reload | present, `readyState` 4, 320×180 | pixel `89,133,159` (the stub's blue `#457b9c`) | `camera: offer to …`, `camera: remote track`, `camera: … connected` |
| second reload | present, `readyState` 4, 320×180 | pixel `88,133,158` | the same three lines |

The tile came back on its own within about eight seconds, both times, because the guest's `join`
triggers the host's camera offer again and the host receives the track. **Nothing was changed:** the
reload does not lose the tile, so there is no bug to fix.

Why §28.72.5 looked like a loss: that check came eight seconds after a reload in a room that had
already been up for minutes, in a browser that hides every tab this panel owns. The two runs here
were also hidden (`document.visibilityState` was `hidden` in both), so hiding is not what decides
it. The state seen once — `connected: 1` with no track — did not come back in two tries and is not
in the code now.

### 28.72.7 The seat column at phone width (2026-12-09)

Room `FV8UX7`, the host tab `PC` in a 390 × 844 window and the guest `Phone` with the canvas stub.
I read every tile's `getBoundingClientRect` and took screenshots.

**What was wrong.** With neither camera on, the own tile was **164 × 74 at x = 20** — one cell of
the two-column grid — and the `Phone` row was **335 × 38** under it. Your own tile sat in half a row
with an empty cell beside it, which reads as a tile that did not load, and a full-width row of the
same rank sat under it. The row branch already spanned both columns for other people; the own tile
was the one tile that did not.

**Two fixes, both in `SeatPanel`:**

- A tile with no picture takes the whole row on the narrow layout, the own tile included. Both rows
  are now 335 wide and stacked, and the own tile's three buttons get 111 px each instead of 54.
- When exactly one picture is in the column it takes the whole row too, because one picture in one
  cell left the same empty cell beside it. Two pictures still split the row. Picture cards also carry
  `self-start` now, so a shorter card no longer gets a strip of empty background under its picture
  when it sits beside a taller one.

**Measured after:** own row 335 × 74 and other row 335 × 38; one picture 335 × 226 with the other
row full width under it; two pictures 164 × 130 (own, with its controls) and 164 × 93 side by side,
top aligned, no gap inside either card.

**Checked:** `npm run typecheck` (both workspaces) and `npm run build` (`index-D36frbVA.js`), both
exit 0. Not republished — the three devices keep the build §28.72.3 shipped.

Also seen, and not a defect: the stub stream has no audio track, so the guest's microphone open
ended in `The microphone is blocked. Allow it in the browser, then hold V again.` The stub answers
the audio request with a video-only stream.

### 28.73 The phone pass: fullscreen, the camera tile, and the file that cannot play (2026-12-14)

Room `DB7X5U`, the host tab `test pc` and the guest `phone` with the canvas stub, in a 390 × 844
window and in the desktop width. The movie was the owner's 3.11 GB `.mkv`.

**Why the iPhone said "this browser can't play this file's format".** Every browser on an iPhone
runs WebKit, and WebKit has no Matroska reader. The `.mkv` that demuxes in Chrome on Android is not a
file an iPhone can open, whatever icon the user tapped; only repackaging it (to MP4) changes that.
The error panel now says so in that one case — Apple engine and a `video/x-matroska` source — instead
of the generic advice to try Chrome, which the iPhone already is.

**Fullscreen is the stage, not the page.** The button used to put `document.documentElement`
fullscreen, so the header, the chat column and the 80 px control bar came along and the film kept a
strip of the screen. The stage column (film + control bar) is the fullscreen element now. While it is
up the bar is `absolute` over the picture, the bar is transparent (`from-background/90` to nothing),
and it fades with the same idle timer as before, so it takes no height from the film and does not
resize it on a tap. The folded chat has its own button inside the stage while fullscreen is up,
because the ordinary one sits outside the fullscreen element; opening the chat leaves fullscreen,
since the chat cannot be drawn over the film.

**The camera tile.** `CameraTile` now keeps its place outside React, per seat, so a re-render or a
remount no longer brings a hidden picture back out of the edge:

- The tile follows the finger anywhere. It is put away on release only when its centre is past an
  edge, or when less than half of it is still on the stage. Releasing it inside the stage leaves it
  exactly where it was dropped; the old 60% rule hid it from the right half of the screen.
- All four edges take a hidden tile, and its tab comes back from the edge it left through.
- Pinching resizes it, and a corner grip resizes it with a mouse. Both are clamped to 96–560 px and
  to the stage's width, and the width is remembered with the place.
- The stream is attached and then `play()` is called, because a phone can leave a black rectangle
  behind a stream that is already live.

**Measured:** drag from (350, 491) to (160, 281) stayed visible at the drop point; a release past the
left edge gave a tab at (0, 330); a release past the bottom edge gave a tab at (200, 612); the tab was
still there after 20 s and after the chat was opened and folded; the grip took the width from 112 to
262 px; a two-finger pinch took it from 262 to 393 px, inside the stage.

**Seat marks.** Each mic and camera mark was drawn at lucide's default 24 px inside a 16 px box, so
the two overlapped and spilled out of the collapsed row. They are 14 px icons in 20 px boxes, 8 px
apart, level with the name (measured at x = 296 and x = 324). The own preview is no longer mirrored.

**Not proved here.** The test browser never entered native fullscreen (`requestFullscreen` did not
settle and `fullscreenElement` stayed null), so the fullscreen layout was checked with the
fullscreen element simulated: the film took the whole column (390 × 780) and the bar sat over it at
(0, 764), 80 px tall, transparent, hidden while idle. A real phone has to confirm it. The black
camera tile the owner saw on both phones did not reproduce: the guest's camera showed on the host as
a tile with one live video track.

### 28.74 The black camera tile: what a loopback test cannot see (2026-12-14)

The owner saw a black camera tile on both phones. §28.73 added `play()` to the tile
and to the own preview, which was a guess: the stream was live in the host tab, so the
test on this machine could not reproduce what the phones do. This pass looks for the
fault in the code instead, and makes a phone able to say what it saw.

**Four things were wrong or unproved, and only one of them was `play()`.**

- *The answer named the wrong seat.* `acceptOffer` sent the answer with
  `from: me`, which is this tab's own random seat id. A guest offers to the host
  under the host's fixed name (`HOST_ID`), so a host answering as a random id is an
  answer nobody filed, and that connection stayed at `have-local-offer` forever. The
  answer now names the seat the offer was addressed to (`identity`), in the camera
  and in the voice engine, which had the same line.
- *A phone pauses a remote picture and never starts it again.* Switching apps to look
  at the other phone is enough: the page is put away, the element is paused, and the
  stream is still live, so the tile comes back black. `play()` on attach cannot cover
  that. The attach logic now lives in one place, `lib/stream.ts`, and it resumes on
  `visibilitychange` and `pageshow`, sets `muted` as a property (a phone reads the
  property, not only the attribute), and retries twice more while a camera is still
  opening.
- *A stream has a size before it has a picture.* `videoWidth > 0` proves nothing, so
  the tile called itself working from metadata alone. `requestVideoFrameCallback`
  fires only when a frame is presented, and it is now what turns the tile from
  "Connecting…" to a picture. A tile with no frame says `Connecting…` instead of
  showing the black box the owner read as a broken camera.
- *The device is the only place with the answer.* `window.__cinedenCamPeers` now
  carries, per camera connection, the connection and ICE state, the nominated path
  (`none`/`direct`/`relay`), whether a remote track was handed over, and the inbound
  bytes, decoded frames and frame size, read every 2 s (§22.4's evidence habit). The
  trace writes one line when a picture first decodes (`camera: picture from … 640x360
  over direct`) and one when 100 KB arrived with no frame (`camera: 480 KB from … and
  no picture, connected direct`). Those two lines separate "no connection" from
  "a connection with nothing in it", which a screenshot cannot.

The duplicate `srcObject`/`play()` code in `CameraTile` and `SeatPanel` is now one
helper, so the two cannot drift again.

**Checked:** `npm run typecheck --workspace apps/web` exit 0 and
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace
apps/web` exit 0 (`index-CzVSmAQ-.js`).

**Republished:** the preview carries §28.73 and §28.74 together, so the phone pass
sees the fullscreen, the tile that stays put, and the camera that admits when it has
no picture.

**Not proved here:** no phone and no camera hardware in this workspace, so the black
tile itself is still unexplained — the fixes remove three ways to get one, and the
next phone pass has to say which way it is. If the tile stays black behind
`Connecting…`, `window.__cinedenCamPeers` and `window.__cinedenTrace` from that phone
are the next step.

### 28.75 The phone viewer never got its bytes: the probe queue and the 20 s range limit (2026-12-15)

The owner played an `.mp4` (H.264 / AAC, which both phones decode). The PC played it;
the iPhone waited, showed "This browser can't play this file's format", and the host
then sat at "Waiting for iPhone". After the iPhone left, the Android did the same
thing after a long wait. The message was wrong: no codec was at fault.

**What happened, and how it was caught.** The host's §13 pre-flight sends three
seconds of probe data down each viewer's `bulk` data channel. Data channels share one
SCTP association with `ctrl`, so when the probe left up to 1 MiB queued, the host's
`stat { go: true }` message and the viewer's first movie request queued behind it. In
a local production build, `host: release to 1 peer(s)` at `…1562656` reached the
viewer at `…1565061`: 2.4 s late on loopback. On a phone uplink the same queue takes
much longer, and the first movie range then hit the host's 20 s bulk drain limit
(`BULK_DRAIN_MS`), failed with `rangeErr`, closed the Service Worker stream, and made
the media element report `MEDIA_ERR_SRC_NOT_SUPPORTED`. The error panel turned that
into "can't play this file's format". While the viewer retried its two recoveries the
host was paused for it; after the last failure the dead `<video src>` kept
`readyState < 3`, so `reportBuffer` kept saying "buffering" and the host waited for
that viewer for ever.

**The fixes.**

- The probe now fills `bulk` only to `PROBE_HIGH_WATER` (256 KiB), drains to 64 KiB
  with `bufferedamountlow`, and restores the movie's low-water threshold afterwards.
  `preflight()` waits for the last probe bytes to leave (`belowWater` with a 20 s
  deadline) before `releaseBytes()` sends `stat { go: true }`. Measured in the local
  production build: probe 3 118 056 bytes in 3 978 ms, 27 672 still queued, drained
  in 0 ms, release at `…2024634`, viewer `stat go=true` at `…2024635` (1 ms), source
  attached the same millisecond, playback at 7.9 s while the host was at 7.2 s.
  Pre-flight verdict stayed `smooth 6.27 Mbps` for a 2.22 Mbps movie.
- A viewer that runs out of recoveries now removes its dead source, stops reporting
  buffering (`gaveUp`), and tells the host it is no longer dry, so the host resumes
  instead of waiting for a viewer that has given up.
- `ViewerStatus.rangeFault` records that a range failed. When the element then
  reports `MEDIA_ERR_SRC_NOT_SUPPORTED`, the panel says "The connection stopped while
  reading the movie. Leaving and rejoining picks it up again." instead of blaming the
  file format. A real codec/container refusal with no range fault keeps the old copy
  and the iPhone `.mkv` sentence.

**Checked:** `npm run typecheck --workspace apps/web` exit 0;
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace
apps/web` exit 0 (`index-KDG3sDNI.js`, `viewer-Cqd01-sL.js`). In the local production
build, host and viewer completed a session on `avengers-1080p-h264-8min.mp4` with
the viewer attached in the same millisecond as release and playing in sync.

**Not proved here:** no phone pass. The probe queue was measured on loopback and in a
local production build, where it delayed the release by 2.4 s before the fix. The
phones still have to confirm that the long wait and the false format error are gone.

### 28.76 The iPhone's black movie and the microphone that kept iOS in call mode (2026-12-15)

After §28.75 the iPhone could play the movie's **audio** but showed **no picture**,
and after the microphone permission prompt the movie audio became chopped. The
probe queue fix itself was sound; a fresh pass simplified it before the new
phone fixes went in.

**Review of §28.75.** `belowWater` was four nested callbacks for what is now one
promise per over-full channel; the measuring loop's comment had drifted onto the
helper; and `gaveUp` was redundant because giving up already removes the
element's `src`, which is what stops `reportBuffer` reporting the viewer dry.
The probe/release timestamp traces and `viewer: source attached` were diagnostic
only and are removed. The behaviour is unchanged: the probe still drains to
`BULK_LOW_WATER` before `stat { go: true }` is sent.

**Why the iPhone picture was missing.** The movie `<video>` itself was
`position: absolute; inset: 0` inside the stage. iOS WebKit has a longstanding
media-layer fault where an absolutely positioned inline `<video>` paints black
while its audio track keeps playing; the documented workaround is to position a
wrapper and let the `<video>` itself stay in normal flow. The stage's
`absolute inset-0` wrapper now takes the positioning and the video is
`block size-full bg-background object-contain`. This also matches §28.72's
"playsinline" requirement; the codec was never the fault (`avengers-1080p-h264-8min.mp4`
is H.264 High@4.0, 4 reference frames, yuv420p, faststart, AAC-LC — all valid
for an iPhone).

**Why the microphone chopped the movie.** The voice engine closed the
microphone by setting `track.enabled = false` and keeping the track live. On
iOS that leaves the page's audio session in `play-and-record` call mode, so all
output stays call-quality (lower sample rate, mono) for the rest of the session;
on iOS 26.2–27.1 with `echoCancellation: true` (WebKit bugs 326286 and 311451)
it also crackles while the track is live. Closing now **stops the track**, and
the Audio Session API is handled explicitly: `play-and-record` before and just
after `getUserMedia`, and `playback` then `auto` after release (WebKit bug
282939's reset), including for a discarded in-flight open and a refusal.
`hold(false)` now leaves the microphone `off`, not holding a muted track. The
now-unreachable `ready` voice state is removed with it.

**Checked:** `npm run typecheck --workspace apps/web` exit 0;
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web`
exit 0 (`index-u1oTc6cZ.js`, `viewer-Beh25Q0Y.js`). A local production two-tab
room played `avengers-1080p-h264-8min.mp4`: the viewer's video element was
`position: static` inside the absolutely positioned wrapper, `readyState 4`,
1920×1040, playing at 11.2 s while the host was at 12.2 s, pre-flight `smooth`.

**Not proved here:** no real iPhone in this workspace. The wrapper change and
the audio-session/release change still need the owner's phone to confirm the
picture and the restored sound after closing the microphone. While the
microphone is deliberately left **on**, iOS still puts the output in call mode
(and iOS 27.0–27.1 can crackle with echo cancellation on; WebKit reports it
fixed in 27.2), so closing the microphone is the way back to full movie audio.

### 28.77 Preview retest and a phone-readable video diagnostic (2026-12-15)

**PC preview pass.** The deployed preview was tested again on this PC with
`avengers-1080p-h264-8min.mp4` (Direct, one viewer). The host pre-flight read
`6.31 Mbps` for a `2.22 Mbps` movie (`smooth`); the viewer's video element was
`position: static` inside the `absolute inset-0` wrapper, `readyState 4`,
1920×1040, not paused, and playing at 10.9 s while the host was at 11.6 s.
The wrapper change and the probe simplification hold on the deployed preview.

**iPhone observation during the test.** An external seat named `Iphone`
joined the preview room while the PC test ran. Its movie connection stayed
active: the host reported `Playing avengers-1080p-h264-8min.mp4 in sync with
Iphone`, and the phone's seat showed its microphone off. This workspace cannot
see the phone's screen or hear its speaker, so the picture and the
microphone-release audio on iOS are still unverified by observation. No iPhone
result is claimed from that host-side view alone.

**The phone-readable diagnostic (§28.77).** The player now has a **Video
details** button (an `i` icon beside Fullscreen). It opens a compact panel over
the stage that refreshes twice a second and shows the values the phone can
read on screen:

- video size, element box and CSS `position`;
- `playing`/`paused`, `readyState`, `networkState`, current time;
- decoded frame count (`webkitDecodedFrameCount` where WebKit provides it) and
  the media error code/message;
- viewer ranges requested, completed, whether a range fault was recorded, the
  last range error, and the last two range failures.

The same state is kept in `window.__cinedenMovie` for a console or a trace
capture. `ViewerStatus` now carries `rangesRequested` and `rangeErrors` (the
last five range failures, including "too many concurrent ranges" and range
open failures) so a failed phone range is visible rather than only a generic
media error.

**Checked:** `npm run typecheck --workspace apps/web` exit 0;
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web`
exit 0 (`index-CH_NxDvp.js`, `viewer-Bl-cQtiX.js`). Preview republished with
the diagnostic.

**Not proved:** the panel has not been opened on an iPhone, and the iPhone
picture/microphone fixes still need the owner's phone result. If the picture is
still missing, open **Video details** on the phone and read the lines shown.

### 28.78 Chrome on iPhone, the hidden phone button, and a phone-fit control bar (2026-12-15)

**The phone is Chrome on iPhone.** The owner's iPhone uses Chrome (CriOS).
No iPhone picture was seen, and the movie sound was chopped as soon as the
microphone permission was granted; it stayed chopped after the microphone was
turned off. Chrome on iPhone does not expose `navigator.audioSession`; WebKit
on iOS does not reset the call-mode audio session without that control. The
§28.76 reset therefore cannot run in Chrome, and a web page cannot restore the
movie's clean audio there. The code now detects the non-Safari iOS browser when
the microphone closes and says so once in a toast. That toast first said to use
Safari, which was wrong because §20.4 blocks Safari; §28.79 replaces it with
"Reopen Chrome to reset the sound."

**Why the Video details button was not visible.** On a 390-px phone the control
bar held a "Following PC" label, the time, a progress bar, Volume, microphone,
camera, Info and Fullscreen at desktop gaps and 36 px buttons. The row needed
more than 390 px; in the closed-chat layout the Info and Fullscreen buttons were
pushed off the right edge. The bar now uses a 1.5 gap and 32 px buttons below
`sm`, hides the Following text (the icon keeps its label), and keeps the time
from shrinking. Measured on the preview at 390×844 with the chat closed: all
buttons fit, Fullscreen ends at x=378, and **Show video details** is visible at
x=308–340. The host's bar also fits at 390 px.

**Video details opens itself when the picture fails.** While a guest plays, the
player now reads the video element twice a second. It opens the details panel
on its own when the media element reports an error, or when the movie has
played past 4 s with no video width or zero decoded frames. This is a §28.77
diagnostic change only; the blank screen's cause is not yet known.

**Checked:** `npm run typecheck --workspace apps/web` exit 0;
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web`
exit 0 (`index-CIuFLJcP.js`, `viewer-Bl-cQtiX.js`); preview republished; local
390×844 preview room (`7X9K43`) played with `readyState 4`, 1920×1040, both
control bars inside the viewport.

**Not proved:** the phone picture, whether the details panel shows there, and
Safari's audio after the microphone closes have not been observed.

### 28.79 The iPhone screenshots: audio plays, picture is 0×0 (2026-12-15)

**Evidence from five iPhone Chrome screenshots (room `C86QH3`).** The phone
showed the bottom `untested` notice. The diagnostic panel read `Video 0×0 · box
440×194 · static`, `playing · ready 4 · net 2 · t 349.5s` (then 353.7, 357.2,
362.3, 365.2), `Frames: n/a · error: none`, and `Ranges: 10 asked / 5 done`
(then 11/6). No range error was shown. Before the microphone was opened, the
movie audio was perfect. The iOS permission dialog appeared after tapping the
phone's microphone; after Allow the audio became chopped and stayed chopped
after the microphone was turned off. The phone is Chrome (CriOS), which lacks
`navigator.audioSession`; the page cannot reset WebKit's `play-and-record`
audio session there. The earlier toast told the owner to use Safari, but §20.4
blocks Safari. The toast now says "Reopen Chrome to reset the sound."

**The picture fault is in the media load, not the layout.** The video element
reports playing at `ready 4` with no error, yet `videoWidth`/`videoHeight` are
0×0, so the box stays empty. The file plays directly in Playwright WebKit at
1920×1040 (`ready 4`), and ffprobe shows H.264 High@4.0 1920×1040 yuv420p with
AAC-LC stereo and a valid faststart layout. Safari is blocked on iOS, and the
Playwright WebKit build on Windows has no `RTCPeerConnection`, so the full app
could not be run there.

**Diagnostic added.** `ViewerStatus.rangesSeen` keeps the last five raw `Range`
header values from the service worker and the byte span sent for each (for
example `bytes=0- → 0-8388607`). The panel shows the last two as `Range lines:`.
The range behaviour itself is unchanged. A second room (`Y748X6`) was opened
with the standard 1280×720 H.264 High@3.1 file
`Ramaiya_Vastavaiya_(2013)_720p_BluRay.mp4` (1.1 GB, 1.0 Mbps) so the owner
can test whether a lower-level, smaller-resolution file shows a picture on
iPhone Chrome.

**Checked:** `npm run typecheck --workspace apps/web` exit 0;
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web`
exit 0 (`index-CI7ApzNe.js`, `viewer-MZ5GdEtW.js`); preview republished; host
room `Y748X6` opened with the 720p file and the auto-start click armed.

**Not proved:** no iPhone screenshot has been taken with the `Range lines:`
build, and no file other than the 1920×1040 MP4 has been tried on the iPhone.

### 28.80 The Android screenshot: movie playing, iPhone camera tile stuck (2026-12-15)

The owner sent a screenshot from the **Android** phone in room `C86QH3`. The
movie is visible there at 3:11 with the controls below it. The only
`Connecting…` on the screen is the **iPhone's camera tile** in Couch chat, not
the movie. That tile renders only when the room says the iPhone's camera is on
and Android holds a stream for it, so the camera track reached Android but no
frame ever drew.

**A guest-to-guest camera glare.** Every camera tab offers to every seat that
announces itself with `join` tagged `cam`. When both guests have cameras on,
each guest both offers to and answers the other; `acceptOffer` closes the
connection its own offer was using, so the answer being sent can never match
the connection that is waiting for it. The host is not in this glare because
hosts never send `join`, so the iPhone camera can show on the PC while the
Android tile stays at `Connecting…`. Guests now offer only to a seat whose id
sorts above their own (the lower id offers, the higher id answers). The host
still offers to every guest. The movie path is untouched.

**Checked:** `npm run typecheck --workspace apps/web` exit 0;
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web`
exit 0 (`index-DOufcp9y.js`); preview republished.

**Not proved:** the glare fix has not been run on two phones. The iPhone movie
blank picture is still unexplained; the next iPhone screenshot must show the
`Range lines:` from the §28.79 build.

### 28.81 The iPhone range lines, the reload de-sync, the slider timeline and its sprite sheet (2026-12-16)

**The new iPhone screenshot (room `76HNA8`, `avengers-1080p-h264-8min.mp4`).**
The details panel read `Video 0×0 · box 440×194 · static`, `playing · ready 4 ·
net 2 · t 20.3s`, `Frames: n/a · error: none`, `Ranges: 12 asked / 7 done`, and
`Range lines: bytes=26034176-133051276 → 26034176-34422783 | bytes=33751040-
133051276 → 33751040-42139647`. The phone had the `untested` notice. The
picture is still blank and the sound is good until the mic is used.

**What the range lines show.** The iOS media loader asks from its read position
to the end of the file (`bytes=26034176-133051276`, then
`bytes=33751040-133051276`) and receives legal 8 MiB `206` windows; the second
window starts 7,716,864 bytes after the first, a 671,744-byte overlap, so the
loader is reading through the bytes as it buffers ahead. The header parsed
(`ready 4`), the audio decodes, no range error was recorded, and the clamp in
`parseRangeHeader` is working as designed. The range path and the Service
Worker are therefore not refusing this file. The blank picture is inside iOS
WebKit's decoding or presentation of this streamed MP4 — the same family of
unreliability that keeps Safari blocked (§20.4, §25). No range or player change
is claimed to fix it. The next test is one room with the 833 KB WhatsApp clip
(one window, H.264 High@3.0 480×848) and one with the 720p file: a picture from
the small clip would point at this 1080p file; a blank one would point at the
iOS streaming path itself.

**Review of §28.80's camera glare fix.** Only the lower seat id offers between
two guests, so each pair has one offerer; the host still offers to every guest.
One hole was found: a viewer's `join` ask loop stops after a minute (`ASKS`),
so a guest who joins later, with a higher seat id, never hears an offer — its
own asks are ignored by the higher-id rule. A higher seat that receives a lower
seat's `join` with no connection to it now sends its own `join` back, which asks
the lower seat to offer. Both ends carry the same rule. Still not run on two
phones.

**Review of §28.79's range diagnostic.** It did its job on the screenshot above:
the raw header and the answered span sit side by side, so the open-ended
request and the 8 MiB clamp are visible without a console. Nothing in the range
behaviour was changed this pass.

**The Chrome sound toast.** The old text told people to reopen Chrome to reset
the sound, which was never tested. The toast now says only what was observed:
"On iPhone, the browser keeps movie sound in call quality after the microphone
is used. This page cannot reset it."

**The reload de-sync (PC, Android and iPhone share this code).** A viewer that
joined or reloaded applied the host's `play` position before the first clock
round trip had finished. `clock.offsetMs()` is 0 until then, so `position +
(localNow() + 0 - sentAt) / 1000` moved the reloaded guest by the difference
between the two devices' clocks — seconds, on a phone. If that put the guest
ahead of the host, its forward-only buffer never contained the host's playhead,
so `maySeekTo` refused the corrective seek every heartbeat and the gap stayed
for the whole session. `hostExpected()` now adds elapsed time only when the
clock is synced, and a target behind the playhead by more than the hard band is
allowed as a sync seek back (logged `viewer: sync seek back to …`). Measured in
a local two-window room (`2KP4ES`) with the viewer's `performance.now()` shifted
by +4000 ms to model a different device clock: host 5.85 s, viewer 5.86 s, worst
gap 0.04 s over six samples, no error. Not run on the owner's three real
devices.

**The timeline is now a slider with a sprite-sheet preview.** `Timeline.tsx`
replaces the click-only progress bar for the host. Pointer capture makes press,
drag and release one seek (a click is the same gesture with no movement), with
the thumb and fill following the pointer while dragging; touch uses
`touch-action: none`. On hover or drag, a box above the bar shows the target
time and the frame for it, taken from a sprite sheet built in the host's page
(`lib/sprite.ts`, RULES D5): a detached muted `<video>` reads the same loopback
file the host plays and draws 100 tiles of 160×90 onto one 1600×900 canvas
(about 5.8 MB, fixed whatever the movie's length; RULES D6). The sheet is never
read back (`toDataURL`/`getImageData` are not used), so it adds no
fingerprinting surface (RULES C6); it runs on the host only (RULES A3, A7), and
no dependency was added (RULES D12). The first tiles build in the background;
a hover before its tile exists says "Preview loading…". Measured on the local
room: the 50% preview showed a real frame from the movie within 1.1 s; dragging
from 20% to 65% moved the host to 312.1 s (65% of 480.06 s = 312.0 s), the
chat said `Alex jumped to …`, and the viewer followed to within 0.09 s.

**Fullscreen controls.** The idle listeners moved from `window` in the bubble
phase to the document in the capture phase and now include `touchstart`,
`mousemove`, `keydown` and `fullscreenchange`, so a tap, key press or entering
fullscreen wakes the bar even when the event lands on the fullscreen element.
On iPhone/iPod the Fullscreen button now calls `webkitEnterFullscreen()`
synchronously from the tap instead of waiting for a `requestFullscreen`
rejection that can lose the gesture. The local Chrome never entered native
fullscreen (§28.73), so the reported disappearance was not reproduced and this
fix is reasoned, not seen.

**Checked:** `npm run typecheck --workspace apps/web` exit 0;
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace
apps/web` exit 0 (`index-D0S3FlN4.js`, `viewer-Bh5A148V.js`, `index-Bk1Abu5m.css`);
preview republished (operation `58c34e0d-5867-48cf-be70-db1b73e35c41`,
2026-12-16T10:03:43.808Z).

**Not proved:** the iPhone picture and the chopped sound after the microphone
opens; the two-phone camera test; the desync and the fullscreen fix on real
phones; and the sprite preview on a long movie (the 8-minute file was the one
measured).

### 28.82 Lazy sprite start, and the PC retest of the deployed preview (2026-12-16)

**The sprite sheet now waits for the host.** §28.81 built the sheet in the
background as soon as the movie was ready, even if nobody touched the bar. Now
`Watching.tsx` holds `spriteOn`, false until the host's first usable
`pointerdown` or hover `pointermove` on the timeline calls `onInteract`
(`Timeline.tsx`, once per mount); `useSpriteSheet` gets no source and stays off
until then. So a session that never touches the bar opens no second video and
reads no extra bytes for previews. On the deployed preview, a host that only
played had video count 1 and no sheet canvas; after the first hover the count
was 2 and the preview showed a real frame in 3.4 s.

**Deployed-preview retest (PC, Chrome 159, two real windows, room `2PN6QE`).**
The viewer's `performance.now()` was shifted by +4000 ms. Passes: host and
viewer connected and playing; initial sync 0.04 s apart; lazy sprite before
hover; hover preview with frame and time; drag to 70% put the host at 336.0 s
(expected 336.0 s) with the chat line and the viewer following; viewer reload
returned to `/room/2PN6QE` and playing, worst gap 0.01 s over samples; real
fullscreen opened from the Fullscreen button by a real user gesture, on a DIV
1536×864 that contains the slider. In fullscreen the bar hides after about 3 s
of stillness (`opacity-0`, `pointer-events-none`, movie still playing), and
comes back with the mouse moved, a key press, a real click in the movie area
(without pausing), or a touch tap; leaving fullscreen restores the page bar.

**Why the earlier run looked like a fullscreen failure.** The first deployed
test reported the bar still visible after idle in fullscreen. It was the test
harness, not the page: the host window was not focused, so the fullscreen
request was refused while the script checked the bar; the plain `.click()` run
failed the same way. With `Page.bringToFront` before the gesture, fullscreen
opened and idle hid the bar. Two test-only facts were also needed: Chrome 159
shows a Local Network Access prompt for a public preview page that fetches the
loopback companion and leaves the fetch pending until answered, so the test
Chrome ran with `--disable-features=LocalNetworkAccessChecks`; and a fullscreen
request needs an active document. No page code changed for either.

**Checked:** previous lazy-sprite edit typecheck and build passed
(`index-DwbueL0x.js`, `viewer-Bh5A148V.js`, `index-Bk1Abu5m.css`); preview
published as operation `85335f6b-1181-453f-af3c-c69b0fd0c971` (2026-12-16,
10:06:56 UTC). Above retest is against that preview.

**Not proved:** no phone was operated in this pass, so the phone reload,
phone timeline drag and hover, phone fullscreen, iPhone native fullscreen and
the "controls disappear and cannot return" report on a real phone are untested
here. On PC the controls hide only on the 3 s idle and every tested input
brought them back; the reported permanent loss was not reproduced. The iPhone
blank picture and the call-quality sound after the microphone remain open
(§28.79–§28.81).

### 28.83 The iPhone test: the small clip plays, the 720p file fails (2026-12-16)

The host was the PC preview page with the companion serving one file at a
time; the owner joined from the iPhone as "Iphone" and reported the screen.

**WhatsApp clip (room `BYVEW5`): a picture.** File: 852,809 bytes, 4.16 s,
480×848 H.264 High@3.0 (~1.51 Mb/s) + AAC-LC 44.1 kHz mono, `moov` before
`mdat`. The lobby showed "Iphone settled in", the host started the movie, the
4-second clip played through, and the owner saw the video playing. iPhone
diagnostic from the screenshot: `Video 480×848 · box 440×194 · static`,
`paused · ready 4 · net 2 · t 1.6s`, `Frames: n/a · error: none`,
`Ranges: 47 asked / 46 done`, `Range lines: bytes=442880-852808 →
442880-852808`. So iPhone streaming and playback work for this file; a blank
picture is not general iPhone failure.

**720p file (room `DTKXZD`): "File format not supported".** File:
`Ramaiya_Vastavaiya_(2013)_720p_BluRay.mp4`, 1,108,432,876 bytes, 2:24:46,
1280×720 H.264 High@3.1 24 fps (~0.89 Mb/s), SAR 27:20, AAC-LC 44.1 kHz mono.
Its top-level boxes are `ftyp`, `free`, `mdat` at 40 (1,101,340,525 bytes),
then `moov` at 1,101,340,565 (7,092,311 bytes) at the **end** of the file, so
it is not faststart. The PC host opened and played it (the video element
reported 1728×720, the SAR-adjusted width, and 2:24:46) and said "in sync with
Iphone". On the iPhone the owner first saw it waiting for the network, then
the page error "This browser can't play this file's format. Try Chrome or
Edge, or repackage it." The iPhone diagnostic: `Video 0×0 · box 440×194 ·
static`, `playing · ready 0 · net 0 · t 0s`, `Frames: n/a · error: none`,
`Ranges: 29 asked / 17 done`, `Last: [object MediaError]`, `Range lines:
bytes=1108410368-1108432875 → 1108410368-1108432875 | bytes=0-1445 →
0-1445`. The host chat logged "Iphone left. Iphone joined. Buffy paused at
0:22".

**What this separates.** This is a second, different iPhone failure: the
Avengers 8-minute 1080p file loaded metadata and played audio with a 0×0 video
(ready 4, §28.79); this 720p file never reached ready 4 and ended in a
MediaError. Both failing files are large and long compared with the clip, but
the 720p file also has its `moov` atom at the end of the file, while both the
playing clip and the Avengers file have `moov` before `mdat` (faststart). So
the 720p error may be about loading a non-faststart file over Range requests,
not about the video codec: all three files are H.264 High, yuv420p with
AAC-LC audio. Not yet tested: a faststart remux of the 720p file (or a short
clip cut from it), which would show whether `moov` placement causes the
MediaError; and a short faststart 1080p clip, which would show whether the
Avengers blank picture follows resolution or duration/size. The owner's
iPhone is the only phone tested; no page or player code changed here.

### 28.84 Faststart remux of the 720p file: the format error is gone, the picture shows, and the picture stutters (2026-12-16)

A remux of the same 720p file was made with ffmpeg stream copy so the codecs
and bitstreams did not change and only box order changed:

    ffmpeg -y -i "Test Files/Ramaiya_Vastavaiya_(2013)_720p_BluRay.mp4" \
      -map 0 -c copy -movflags +faststart "%TEMP%/cd-remux/Ramaiya_720p_faststart.mp4"

Exit 0. The remux is 1,108,432,960 bytes (+84 over the original), duration
8686.458333 s, bit_rate 1,020,837. Box scan: `ftyp@0+32`, `moov@32+7,092,395`
(moved to the start). The original had `ftyp@0+32, free@32+8,
mdat@40+1,101,340,525, moov@1,101,340,565+7,092,311`. The PC companion
served this remux only, and the host was the PC preview page in test
Chrome; the owner joined from the iPhone as "Iphone" in room `RN25BP`
(pair port 59630). The host page showed ready 4, 1728×720, 2:24:46, then
playing (not paused), t 13.87 s, buffered 0–89.37 s, no error, "in sync with
Iphone".

**What the iPhone showed (owner report and 3 screenshots).** The previous
"File format not supported" error did **not** appear; the iPhone reached
`playing · ready 4 · net 2`, `Video 1728×720`, `error: none`, so the `moov`
at the end of the file caused the MediaError. The picture was visible with
subtitles and the timeline moved (t 64.8 s, 88.5 s, 91.8 s) but playback
stuttered badly: a few frames played, the picture stuck, then it skipped
ahead to catch up, again and again. After one reload the picture was black
while audio played smoothly; after another reload the picture returned and
the stutter returned. (So the black picture with smooth audio in §28.79
repeats on a reload here too; cause not tested.)

**Range figures from the iPhone screenshots.**

- Black picture, t 64.8 s: `Range lines: bytes=37617664-1108432959 →
  37617664-46006271 | bytes=45318144-1108432959 → 45318144-53706751`,
  `Ranges: 20 asked / 11 done`.
- Picture, t 88.5 s: `bytes=53542912-1108432959 → 53542912-61931519 |
  bytes=18530304-18546687 → 18530304-18546687`, `Ranges: 182 asked /
  166 done`.
- Picture, t 91.8 s: `bytes=54132736-1108432959 → 54132736-62521343 |
  bytes=54198272-1108432959 → 54198272-62586879`, `Ranges: 186 asked /
  166 done`.

Each answered line is the viewer's 8 MiB window cap on an open-ended
`bytes=X-1108432959` request (end − start + 1 = 8,388,608 bytes). The
player asked for the rest of the file from near the playhead many times
(182–186 asks in ~90 s) and 166 requests were completed. 166 × 8 MiB is
about 1.39 GB transferred in ~90 s, while playback at 1.02 Mb/s needs about
11 MB for the first 90 s. The done count stayed at 166 between t 88.5 s and
t 91.8 s while asked rose from 182 to 186, so 4 asks were still pending. The
PC host, on loopback, played the same stream cleanly, so this is specific
to the phone path.

**Checked:** companion and host room ran from temp scripts, the host page
played the remux, and the owner's screenshots showed the stated values.
The temp remux and scripts were deleted after the test.

**Not proved:** the cause of the stutter and the black-picture-with-smooth-
audio reload are not settled. Candidates not tested: the phone re-asking
from the playhead faster than the 8 MiB windows are served, cancelled
in-flight requests, the viewer's window cap, or the sync logic asking for
new ranges. No page or player code changed here. Next useful tests: a short
faststart cut of the same file (for example the first 60 s, `-c copy`) to
separate file size/network from player range behaviour, and a short
faststart 1080p clip for the Avengers 0×0 issue (§28.79).

### 28.85 The 60-second faststart cut: clean until the host unmutes; and a hover ghost on the timeline (2026-12-18)

**The cut (room `6B2WP7`).** `ffmpeg -i "Test Files/Ramaiya_Vastavaiya_(2013)_720p_BluRay.mp4" -t 60 -map 0 -c copy -movflags +faststart`: 8,920,699 bytes, 60.083 s, 1,187,776 bit/s, 1280×720 H.264 + AAC (same codecs and bitstreams as the source), boxes `ftyp@0+32, moov@32+50,671, free@50,703+8, mdat@50,711+8,869,988`, so the index is at the start. The PC companion served this cut; the host was the PC preview page in test Chrome as "Buffy"; the owner joined from the iPhone as "Iphone". The chat showed "Buffy jumped to 0:03" and "Buffy jumped to 0:20" — host seeks from the owner's clicks on the PC bar while looking at the hover behaviour.

**What the iPhone showed (owner report and 3 screenshots).** At first both audio and video played in sync and did not stick; the owner heard it perfectly. As soon as the owner unmuted from the PC host (the host seat's microphone; the host's movie sound is already on, §28.72), the sound became sticky again (stuck, then skipped), and a page reload did not help. Screenshots all show `Video 1728×720 · box 440×194 · static`, `playing · ready 4 · error: none`:

- t 14.9 s: `net 2`, `Ranges: 94 asked / 90 done`, `Range lines: bytes=8520192-8920698 → 8520192-8920698 | bytes=8520192-8920698 → 8520192-8920698`.
- t 38.7 s: `net 1`, `Ranges: 468 asked / 467 done`, `Range lines: bytes=8917551-8920698 → 8917551-8920698 | bytes=8917551-8920698 → 8917551-8920698` (picture with subtitles).
- t 40.5 s: `net 1`, `Ranges: 468 asked / 467 done`, same range line (picture).

**What this separates.** The 8.5 MB faststart file plays smoothly, so file size and the repeated range asks (468 asks in ~38 s, most of them for the same 3,148 tail bytes) did not make it stutter by themselves. The stutter started only when the host's microphone opened and the host's voice track reached the iPhone. `voice.ts` already records that on iOS a microphone moves the page to call mode and drops movie sound to call quality (§28.76); the new point is that the viewer's iPhone degraded when a **remote** voice track began to play, not only when the iPhone's own microphone opened. A reload rejoins the voice connection and receives the host's voice again, which fits the stutter returning after reload. Not proved: the iPhone's trace and voice status were not read, so remote-voice playback and the audio-session switch cannot be separated from here; no voice code was changed.

**Hover ghost on the timeline (`Timeline.tsx`).** Hovering no longer moves the red fill or the red thumb: they stay on the playing position. A hover shows a translucent ghost at the pointer (fill `bg-butter/40`, thumb `bg-primary/40`, no animation); the red slider follows the pointer only from press to release (click or drag), then seeks on release as before. The preview box and sprite tile still follow the pointer. The slider's ARIA value now stays on the played time during a hover and follows the drag during a press. No dependency added (RULES D12).

**Checked:** `npm run typecheck --workspace apps/web` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web` exit 0 (`index-Beop2jP0.js`, `viewer-Bh5A148V.js`, `index-D-uHb0vO.css`); preview republished as operation `763af39e-cecd-441f-9327-b323fa243e4b` (2026-12-18T11:16:02Z; published true, deployed_at 11:16:05.948Z) and the live page HTML names `index-Beop2jP0.js`. The temp cut, host scripts and profile were deleted; no companion or test Chrome process was left.

**Not proved:** the hover ghost was not viewed in a browser (no screenshot or two-window check), and it was not tried on a touch screen or in fullscreen. The host microphone stutter on the iPhone was not reproduced or traced here.

### 28.86 iPhone voice diagnostics and a voice-off test switch (2026-12-18)

**Owner report:** turning the host's microphone off again did not fix the stutter, without a reload. So the bad state stays once the host's voice has played, which matches a reload not helping (§28.85). The cause is still not proven.

**Two more lines in the details panel (`Watching.tsx`).** The panel that shows `Video …`, `Ranges …` now reads, every 500 ms:

- `Audio session: <type>` from `navigator.audioSession.type`, or `no API` when the browser has none.
- `Voice: <state> · <N> connected · remote audio <P> playing / <E> elements`, where the elements are the hidden voice `<audio data-cineden-voice="true">` nodes and playing means it has a `srcObject` and is not paused.

**The iPhone-only voice-off test switch (viewers only).** In the same panel, on an iPhone or iPad guest (same user-agent/iPad test as §28.73), a role=switch button reads `Voice off (test): ON/off`. While it is ON the page does not create the voice engine at all: it sends no voice `join`, answers no offer, plays no remote voice audio and opens no microphone. Turning it ON stops a live voice channel (peers closed, audio elements removed); turning it back OFF starts a new one. The choice is kept in this tab's `sessionStorage` under `cineden-test-voice-off`, so a reload stays in the same state. The host page and non-Apple devices do not show the switch. Test-only; no voice behaviour changed when the switch is off.

**Checked:** `npm run typecheck --workspace apps/web` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web` exit 0 (`index-DNcTRCIZ.js`, `viewer-Bh5A148V.js`, `index-CZe7WSX1.css`); preview deployed as operation `61a17312-31b0-4974-b0c6-37f708106bf8` (2026-12-18T11:27:34Z; the first try failed with `sites_usage_unavailable`, the same requestId succeeded on retry); the live page HTML names `index-DNcTRCIZ.js`.

**Not proved:** the new lines and the switch were not looked at in a browser or on an iPhone. Whether `navigator.audioSession` exists on the owner's iPhone and what value it shows before and after the host unmutes is not known yet. Turning voice back on after leaving voice may wait up to 8 s for the host to offer again (`OFFER_RETRY_MS` in `voice.ts`).

### 28.87 The iPhone screenshots: the host's voice was fine, the iPhone's mic was not; closing the mic reloads the page (2026-12-21)

**What the owner reported (room `8EUHDP`, 7 screenshots).** On join the music stuttered; many reloads finally made it clear. Turning the iPhone's own microphone on made the sound stutter; one reload made it clear again. Unmuting the PC host (the host seat showed `Buffy` with the microphone on) caused no stutter, and the sound stayed clear after the host muted again. Every screenshot shows `Audio session: auto`, `Voice: off · 1 connected · remote audio 1 playing / 1 element`, `Voice off (test): off`, `Video 1728×720 · box 440×194 · static`, `playing · ready 4 · net 2`, `error: none`. One screenshot showed the old toast: "On iPhone, the browser keeps movie sound in call quality after the microphone is used. This page cannot reset it."

**What this settles.** The browser on this iPhone exposes `navigator.audioSession` and reports `auto`, not `no API`. The host's voice track reached the iPhone (`1 connected`, `remote audio 1 playing`) and did not make the sound stutter in this test. The remaining fault is the iPhone's own microphone: the sound drops and stutters while the mic is on, and `resetAudioSession()` (`playback` then `auto` in `voice.ts`) did not restore it; a reload did. The cause inside WebKit is still not proven.

**Change (`Watching.tsx`).** On an iPhone or iPad guest, opening the microphone shows a toast: "Mic on. On iPhone, turning it off reloads the page to restore movie sound." When the mic closes after being open, the page stores a note in `sessionStorage` (`cineden-voice-reload-note`) and reloads once; after the reload a toast says "The page reloaded to restore movie sound." The guest rejoins the room and the player syncs to the host's position. The host and other devices do not reload. Toggling the test `Voice off` switch clears the mic-used flag so it does not reload. The old "This page cannot reset it" toast is removed. No dependency added (RULES D12).

**Checked:** `npm run typecheck --workspace apps/web` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web` exit 0 (`index-Di5DYejP.js`, `viewer-Bh5A148V.js`, `index-CZe7WSX1.css`); preview deployed on 2026-12-21T10:50:12Z–10:50:15Z and the live page HTML names `index-Di5DYejP.js`. The companion, host script and test Chrome were stopped and the temp files deleted after the owner's test.

**Not proved:** the auto-reload on mic close was not seen on an iPhone. The initial join stutter (clear only after many reloads) is still unexplained; the `Voice off (test)` switch was never ON in these screenshots.

### 28.88 Review of the mic-reload change: one-tap reload instead of an automatic one (2026-12-21)

**The annoyance.** §28.87 reloaded the page every time the iPhone microphone closed after use. A guest who mutes and unmutes often would be reloaded out of the movie each time. The automatic reload is gone. When a used microphone closes on an iPhone or iPad guest, a toast now says "Mic off. On iPhone, movie sound stays in call quality. Reload to restore it." with a **Reload** action button and an 8-second lifetime. The guest keeps their place and chooses when to reload; a guest who toggles the mic often is not interrupted.

**What was cut (`Watching.tsx`).** Removed the mic-on pre-warning toast and its `toldIosAudio` ref, the `RELOAD_NOTE_KEY` `sessionStorage` note, the after-reload toast effect, and the `window.location.reload()` call in the status effect. The status effect is now one block: it sets `usedMic` while `talking`, then only when the state is `off` after a used microphone does it show the toast for `appleTouch && !isHost`. No other component or engine code changed.

**Guards checked by reading the code (not run on a phone):**

- Host: the toast line returns early when `isHost`, so a host page on any device never shows it. `usedMic` is still cleared so the flag cannot leak.
- Test voice switch: `toggleVoiceOff` clears `usedMic` before `setVoiceOff`, so stopping a live test voice channel does not count as the guest ending a call and shows no toast (and no reload, since there is none). With the switch ON, `voiceStatus` is `null` and the effect does nothing.
- A guest whose microphone is refused (`blocked`) never becomes `talking`, so `usedMic` stays false and no toast appears.

**Checked:** `npm run typecheck --workspace apps/web` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web` exit 0 (`index-DepYJLMA.js`, `viewer-Bh5A148V.js`, `index-CZe7WSX1.css`); preview deployed on 2026-12-21T10:55:25Z–10:55:31Z and the live page HTML names `index-DepYJLMA.js`.

**Not proved:** the toast with the Reload button was not seen in a browser or on an iPhone; the guards are from reading the code.

### 28.89 iPhone mic close rebuilds the voice link instead of asking for a reload (2026-12-21)

**The chosen option (option 2).** Instead of a Reload toast, closing a used microphone on an iPhone or iPad guest now rebuilds the voice link and resets the audio session, with no page reload. `Watching.tsx` holds a `voiceEpoch` counter in the voice effect's dependencies; when the voice state goes from `talking` to `off` on an Apple touch guest (`appleTouch && !isHost`), the effect bumps it and shows the toast "Mic off. Voice is reconnecting to restore movie sound." The effect cleanup calls `channel.stop()` (closes every voice peer, removes every hidden voice audio element, releases the mic, closes the socket), then a fresh `createVoice` joins again and the host re-offers voice. `voice.ts`'s `stop()` now calls `resetAudioSession()` after the teardown, so `playback` then `auto` is requested after the peers and audio elements are gone. The movie `<video>` element is never touched, so the picture keeps playing. The host, non-Apple devices, a refused microphone, and the test `Voice off` switch do not trigger the rebuild (`usedMic` is cleared by `toggleVoiceOff` first). The Reload toast is removed.

**Why the reconnect can take a few seconds.** The viewer's new channel sends a voice `join` at once and repeats it every 3 s (`ASK_MS`); the host offers when its old peer is no longer `connected` or its pending offer is older than 8 s (`OFFER_RETRY_MS`), as in §28.86. So voice may stay silent for a few seconds after the rebuild.

**Checked:** `npm run typecheck --workspace apps/web` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web` exit 0 (`index-BdBTSy9S.js`, `viewer-Bh5A148V.js`, `index-CZe7WSX1.css`); preview deployed on 2026-12-21T11:01:57Z–11:02:00Z and the live page HTML names `index-BdBTSy9S.js`.

**Not proved:** not tested on an iPhone yet. Whether closing the voice connection and resetting the audio session restores clean movie sound without a reload is exactly what the owner's next test checks. If the sound stays in call quality, the page still needs a reload and option 1 (chat only on iPhone) is next.

### 28.90 iPhone join stutter after a seek or voice rebuild; a visible host window test; a sound-blocked prompt (2026-12-21)

**Owner test in room `9SW58M` (visible host Chrome, 60 s faststart cut, host mic never opened).** On join the movie audio was clear. The host skipped back to the start (`Host PC jumped to 0:02.`) and the phone audio began to stutter at once. Reloading the phone several times while the movie played did not fix it. The owner then paused the movie on the host, refreshed the phone, waited for the join, and started play again: the sound was clear. Turning the iPhone microphone on switched the sound to call quality (`Audio session: play-and-record`, `Voice: talking`); turning it off returned `Audio session: auto` and the better quality, but the sound stuttered again and stayed that way. The toast `Mic off. Voice is reconnecting to restore movie sound.` appeared and the diagnostics showed `Voice: off · 0 connected · remote audio 0 playing / 0 elements` while the voice link reconnected. Every screenshot showed `playing · ready 4 · net 2`, `error: none`, `Video 1728×720`.

**What this separates.** Two different triggers start the stutter: a seek while the movie is playing (the host skip, and a reload that joins mid-playback because the viewer seeks to the host position), and the voice rebuild after the microphone closes. A paused reload followed by play starts clean. The hidden remote voice audio element is present the whole time (`remote audio 1 playing / 1 element`) although the host microphone never opened; a WebRTC audio element shares the iPhone audio session with the movie, so any restart of the movie audio pipeline (seek) or of the voice link may push the movie sound into a stutter. This is the leading explanation; it is not proven inside WebKit yet. The decisive test is the existing `Voice off (test)` switch: with voice fully off (`0 connected`, `remote audio 0 playing / 0 elements`) a host skip must be tried, then voice switched back on and the skip repeated.

**A visible host window for tests.** The test host helper now runs Chrome without `--headless=new` (`%TEMP%/cd-hostv.mjs`), so the `Host PC` window is visible on the PC desktop and the owner can use the timeline, chat and buttons. It no longer force-resumes a user pause; it only restarts the 60 s clip when it ends. Room `A9KJMA` was opened with that script and the companion serving the same 60 s cut.

**The silent iPhone start is now explained on screen.** On an iPhone the browser refuses `play()` with sound when the host's play message arrives without a user gesture; `viewer.ts` then plays muted (`soundBlocked`) and the next touch anywhere unmutes it, which is why tapping the volume button made the sound appear. `ViewerStatus` now carries `soundBlocked`; it is set by the muted fallback and cleared by the existing pointerdown unlock or any `volumechange` that unmutes. `Watching.tsx` shows a button over the stage for a guest while it is set: **Tap to hear the movie**. It uses the existing `Volume2` icon and has no animation.

**Checked:** `npm run typecheck --workspace apps/web` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web` exit 0 (`index-BeCzFu4C.js`, `viewer-THKGfS4n.js`); preview deployed as operation `1bfdc127-3a5d-46fb-b045-15e7da146ba2` (2026-12-21T12:09:49Z–12:09:51Z) and the live page HTML names `index-BeCzFu4C.js`.

**Not proved:** the stutter's root cause is not confirmed yet and no voice behaviour changed. The `Tap to hear the movie` button was not looked at on an iPhone or in a browser. The voice-off test has not been run.

### 28.91 The iPhone stutter comes from the movie seek, not voice; seek restarts the source and a stuck element is restarted (2026-12-21)

**Owner test in room `A9KJMA` (visible host, 60 s faststart cut, host mic never opened).** With `Voice off (test): ON` (`Voice: off · 0 connected · remote audio 0 playing / 0 elements`, `Audio session: auto`) the sound was clear before the host skipped back, and it stuttered at once after the host skipped back while playing. With voice back on the sound stayed stuttering; pause and reload while the movie played did not clear it. The `Tap to hear the movie` button showed on the iPhone. One screenshot showed `t 15.3s`, `ready 2 · net 2`, `Voice: off · 1 connected · remote audio 1 playing / 1 element`, `Ranges: 162 asked / 146 done` with the same 384 KiB range asked twice (`bytes=1343488-1703935`). Another screenshot at `t 16.1s` with voice off showed `Ranges: 10 asked / 9 done` and two tail ranges (`bytes=8867890-8920698`). The owner also reported that the movie's own progress stopped: the red fill stayed at one point while the host marker moved forward and there was no audio.

**What this settles.** The hidden remote voice audio element is not the cause: the stutter starts on a host seek while the movie plays with voice fully off. The trigger is the seek on the playing iPhone `<video>`: the sound then stutters, and sometimes the element stops moving while the host goes on (red fill stuck, no error, `ready 2`). The cause inside WebKit is still not proven, but the owner's earlier working sequence (host pauses, phone reloads, host plays) is a fresh start with no seek on a playing element, which matches both the seek trigger and the stuck element.

**Change (`viewer.ts`).** On an iPhone or iPad guest only:

- A host seek or a hard sync seek while the element is playing no longer sets `currentTime` on the playing element. `seekRestart` drops the source, closes its ranges, attaches a fresh source after the existing 1 s recovery delay, and the `loadedmetadata` handler moves it to the new spot (while the host plays, the host's current position, not the older target) and plays it. A seek while paused is unchanged.
- A stuck-element watchdog runs on each sync heartbeat: while the host plays and the element is not paused, not seeking and `readyState >= 2`, if `currentTime` does not move for 5 s the source is restarted at the host's position. Automatic stuck restarts are limited to 3 and reset after a 30 s healthy run (the existing §28.53 rule).
- `recover()` now shares `restartSource`. The `pause` listener ignores the pause a restart makes so the old source is not started again.
- On a PC or any non-Apple browser nothing changes: seeks are still set directly.

**Checked:** `npm run typecheck --workspace apps/web` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web` exit 0 (`index-D8YThHG4.js`, `viewer-D0QGVtFC.js`, `index-D-7jfhlS.css`); preview deployed as operation `c081f801-5e7f-45c3-82aa-ac4443a5d19d` (2026-12-21T13:33:58Z–13:34:01Z), preview published true, and the live page HTML names `index-D8YThHG4.js`.

**Not proved:** the change was not tried on an iPhone. Whether a restarted source plays cleanly after a host seek on the owner's iPhone, whether the 1 s restart delay is short enough, and whether the stuck-element watchdog fires and recovers the movie are the next owner test. The cause inside WebKit is still not proven.

### 28.92 Abandoned ranges clogged the movie channel; false "sound blocked"; the reconnect loop (2026-12-21)

**Owner test in room `P3RDQN` (visible host, 60 s faststart cut, §28.91 build).**
On join the sound was clear and the first skips back and forth did not stutter.
After many skips the sound began to stutter, the page tried to reconnect again
and again for some time, and then the sound became correct. Turning the iPhone
microphone on moved the sound to call quality; turning it off restored the
quality but the sound stuttered and the reconnect loop started again. Several
times audio played with a black picture (the §28.76 fault), which cleared after
more reconnects. Every time the page reconnected, the guest had to tap
**Tap to hear the movie** again.

**Two faults found in `viewer.ts`.**

1. **Abandoned ranges were never cancelled on the host.** A restart closed the
element's ranges locally and posted an error to the worker, but sent no
`rangeCancel` to the host. `host.ts` keeps streaming an uncancelled range up to
its 8 MiB window, and the one `bulk` channel therefore carried the abandoned
bytes ahead of the new source. After many skips the channel was clogged, the
fresh source starved, its element errored or stalled, the recovery restarted
it again and abandoned more ranges: the reconnect loop. It ended only when the
backlog drained. `closeRange(range, error)` now sends `rangeCancel` before it
closes the port (the normal end and the worker's own cancel already did).
2. **`playSound()` treated every `play()` rejection as blocked sound.** A
`play()` interrupted by a restart (`AbortError`) or called during the beat
with no source (load error) set `soundBlocked`, muted the element and showed
**Tap to hear the movie**. That is why the prompt came back after every
reconnect even when the browser had never refused sound. It now ignores a
rejection unless its name is `NotAllowedError`, and it returns while the
element has no source.

**Not changed.** The iPhone voice rebuild on microphone close (§28.89) stays:
it is what restored the movie quality to `auto` in the owner's tests. The
source restart on a playing seek (§28.91) stays. The black picture with audio
is the known iOS media-layer fault; fewer restarts mean it is seen less.

**Checked:** `npm run typecheck --workspace apps/web` exit 0;
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web`
exit 0 (`index-XjdaZpjX.js`, `viewer-4mQwQHKx.js`, `index-D-7jfhlS.css`); preview
deployed as operation `b977d967-9f5f-46d5-ab3a-b73422f26665`
(2026-12-21T14:05:14Z–14:05:17Z), preview published true, and the live page
HTML names `index-XjdaZpjX.js`.

**Not proved:** neither fix was tried on an iPhone. Whether the `rangeCancel`
change stops the stutter after many skips and the reconnect loop, whether the
`AbortError` fix removes the extra taps after a restart, and whether the
microphone close still stutters are the next owner test.

### 28.93 Short range answers on the iPhone; a restart loop born from restart startup (2026-12-22)

**Owner test in room `VZNBC8` (visible host, 60 s faststart cut, §28.92 build).**
The `Tap to hear the movie` prompt no longer came back after a reconnect and the
sound returned after a reconnect. The rest matched the earlier test: after a few
skips the sound stuttered and the reconnect loop ran; sometimes the picture was
black while audio played and the red playhead stopped while the host marker went
on. Screenshots (7) showed `Audio session: auto`, `Voice: off · 1 connected ·
remote audio 1 playing / 1 element`, `playing · ready 4 · net 2`, `error:
none`, `Video 1728×720`; `Ranges: 489 asked / 456 done`, then `527 / 494`, then
`740 / 694`; each with the **same range header twice in a row** (`bytes=6111744-
6553599`, `bytes=6144512-6553599`, `bytes=2686976-2949119`). Two screenshots
showed `t 39.6s` frozen while the host marker moved on; another showed
`Reconnecting the movie…` at `t 0:00`. The `Range errors` and `Last` lines were
absent, so no `rangeErr` was sent in this test.

**Fault 1: the worker's stream was closed before its last bytes arrived.**
`host.ts` sends `rangeEnd` on the `ctrl` channel right after the last chunk is
queued on the `bulk` channel. Those are two SCTP streams, so on a phone link
`rangeEnd` can arrive first. `viewer.ts` then closed the worker stream at once
and dropped the chunks that followed; the worker handed the element a 206 whose
body was **shorter than its `Content-Length`**. Safari re-asked the same range
again and again (the duplicate range lines and hundreds of asks), and the gaps
in the byte stream made the decoder stutter, stop moving at `ready 4`, or keep
audio without picture. The fix:

- A range is now complete only when every byte of its span is in the worker
  (`range.next > range.end`). `rangeEnd` just confirms it; the last chunk's
  handler posts `end` and counts the range. No more short 206.
- A retried range (`rangeErr`) gets a fresh request id, so chunks still queued
  from the failed request are dropped by id instead of being counted twice into
  the retried range (which also put duplicate bytes into the stream).
- `host.ts` checks the bytes it sent against the promised range and throws (so
  the viewer retries from where it stopped) instead of sending a short
  `rangeEnd`.

**Fault 2: a seek-restart was also treated as drift on an iPhone.**
On an Apple touch guest, a fresh source needs a second or more of startup and
range fetch, so once it is ready to play the host is already more than the 1 s
seek band ahead. The heartbeat then called `hardSeek`, which on a playing iPhone
is `seekRestart` again: restart, 1 s delay, behind again, restart — the
reconnect loop. While the element plays on Apple touch, only a real catch-up
gap (over `CATCHUP_DRIFT`, 5 s) restarts the source; a gap inside that band is
left to the ±8% rate nudge, and the 5 s nudge escalation no longer seeks there.
The stuck-element watchdog also no longer requires `!video.seeking`: WebKit can
leave its own `seeking` flag set after a short or lost range, which hid a
frozen element (the frozen `t 39.6s` screenshots) from the watchdog.

**Not changed.** The range cancel on restart (§28.92), the seek restart
(§28.91), the voice rebuild on mic close (§28.89) and the sound-blocked guard
(§28.92) stay. The black picture with audio is the known iOS media-layer fault
(§28.76); with the restarts gone it should be seen much less.

**Checked:** `npm run typecheck --workspace apps/web` exit 0;
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace apps/web`
exit 0 (`index-DaIifyYZ.js`, `viewer-DCqV4zeX.js`, `index-D-7jfhlS.css`).

**Not proved:** neither fix was tried on an iPhone or in any browser here: the
cross-channel reordering cannot be forced on loopback, and no iPhone is
available in this workspace.

## §28.94 — Host stop-go loop: stop only for a viewer that stays dry; a shorter wait and a steady rate (2026-12-22)

*Entries §28.94–§28.100 were rebuilt on 2026-12-23 from the code comments and
the uncommitted diff after the working plan text was lost. The original test
notes and build hashes of these entries are not available.*

**Cause (`host.ts`).** A single `buffer` report below `HAVE_FUTURE_DATA` is a
phone crossing a chunk boundary, not a stall. The host paused on it at once and
waited for 3 s of buffer (`BUFFER_RESUME_AHEAD = 3`, §12.5), then paused again
at the next boundary. A phone whose buffer never fills to 3 s got a stop-go
loop that paused and restarted the movie every few seconds.

**Change (`host.ts`).**

- `Peer.drySince` records when the current dry streak began, 0 while the viewer
  is playable. A `buffer` report that is not dry clears it. A viewer now counts
  as waiting only when it has stayed dry for `BUFFER_CONFIRM_MS` (600 ms) and
  its report is fresh; one dip does not pause the movie.
- `BUFFER_RESUME_AHEAD` is 1 s instead of 3 s, and `BUFFER_PATIENCE_MS` is
  1.5 s instead of 3 s: a stopped element does not keep fetching, so a long
  wait was itself the cadence of the loop.

**Change (`viewer.ts`).** For supported seats (outside Apple touch):

- `targetRate(drift, moving)` has hysteresis: once a nudge is running it stops
  below a lower line (`DRIFT_IGNORE * 0.6`) than it starts at (`DRIFT_IGNORE`),
  so a gap sitting on the 100 ms edge does not toggle the rate on and off every
  heartbeat.
- The rate is rounded to whole percent (`Math.round(raw * 100) / 100`). A rate
  write rebuilds the pitch-corrected audio renderer on a phone, and the linear
  target changed value on every few milliseconds of drift. The rounded target
  cuts the writes to a handful over a correction and stays inside §12.4's ±8 %
  bands.

**Not proved:** rebuilt text; no browser run was recorded for this entry.

## §28.95 — iPhone keeps playback rate 1.0 (2026-12-22)

**Owner test on iPhone (voice-off test).** With voice fully off, 43–51 s
buffered and resyncs 0, the movie still stuttered from the first second, and
the sync engine held `playbackRate` at 1.06–1.07 for the whole session. On iOS
a non-1.0 rate is a pitch-preserved time stretch of the sound, and the stutter
went with it.

**Change (`viewer.ts`).** An Apple touch viewer now keeps rate 1.0 whatever its
element is doing; a paused element does not fall into the rate bands either.
The heartbeat has an Apple touch branch that sets rate 1, clears any nudge and
returns before the §12.4 rate bands. This is outside the v1 support matrix
(RULES D11); Chrome, Edge and Firefox keep the §12.4 rate nudge (RULES E2).
`lastRestartAt` records when the source was last put back, for the §28.96
restart cooldown.

**Not proved:** rebuilt text; no iPhone was available in the workspace.

## §28.96 — iPhone: a gap over 5 s restarts the source, with a cooldown (2026-12-22)

**Change (`viewer.ts`).**

- On Apple touch, with rate held at 1.0 (§28.95), a gap over `CATCHUP_DRIFT`
  (5 s) while the host plays closes by a source restart (`seekRestart`), not
  by a seek on the playing element (§28.91). The restart waits
  `RESTART_COOLDOWN_MS` (10 s): a restart lands the viewer a few tenths of a
  second behind the host, and a second restart before the fresh source settles
  is the §28.93 loop.
- A gap inside 5 s is left alone on Apple touch: no rate nudge and no seek.
- The health band for `noteHealth` is `DRIFT_HARD` on Apple touch instead of
  `DRIFT_SOFT`; a viewer that is never nudged is healthy up to the hard band.
  Without this its stuck-restart and recovery budgets would never reset.
- A stuck element still goes to the stuck watchdog (§28.91), which restarts it
  without the cooldown.

**Not proved:** rebuilt text; no iPhone was available in the workspace.

## §28.97 — The free relay clock does not start at `until: 0` (2026-12-22)

**Cause (`relay.ts`).** `until: 0` in a free answer from `/turn` means the room
may relay and its twenty minutes have not started yet (§28.37). The clock
starts with the first relayed byte. A budget tick that landed between the
relayed pair appearing and `/turn/start` answering compared the clock with that
0, saw it expired, and stopped the movie one second before the clock it had
just asked for began.

**Change (`relay.ts`).** In `createRelayBudget`'s refresh, a free answer counts
as live only when `until > 0` and `Date.now() < until`. The spent flag is
lifted only for a non-free answer or a live free window, and is set only when
`until > 0` and the time is past it.

## §28.98 — Fullscreen shows the live camera tiles over the film (2026-12-22)

**Change (`Watching.tsx`).** Fullscreen shows the stage column only, so the
chat column and its camera previews are out of sight. The live camera tiles
(`liveCams`) now go over the film when the theater is on as well as when the
chat is closed (`theater || !chatOpen`), so a guest in fullscreen can still see
the other guests' cameras.

## §28.99 — A chat button in the fullscreen control bar; phones get a compact seat strip (2026-12-22)

**Change (`Watching.tsx`).** Fullscreen hides the chat column and left no way
back to the chat: the old chat button over the stage showed only while the chat
was closed, and the folded-chat button was outside the fullscreen element. The
chat button now sits in the control bar whenever `theater` is on, so it hides
and returns with the bar. A new helper `openChat()` exits browser or in-page
fullscreen, opens the chat and clears the unread count; the fullscreen chat
button and the folded-chat button both use it.

**Change (`SeatPanel.tsx`, `Watching.tsx`).** On a phone the seats are now a
compact one-row strip of thumbnails that scrolls sideways (64 px tall
pictures, fixed card widths, `overflow-x-auto`), not a two-column grid. The old
`wide` single-picture rule is removed. A live camera can no longer fill the
chat sheet and hide the messages; on a wider screen the seats stay the
one-column list.

## §28.100 — Camera previews stay fixed in the chat column; a new message scrolls only the message area (2026-12-22)

**Change (`Watching.tsx`).**

- The camera previews (`SeatPanel`) were the first item in the message scroll
  area, stuck to its top. They now sit in their own fixed header row above the
  message area (`shrink-0 border-b bg-card px-5 py-3`) and the messages scroll
  in their own `div` (`chatScroll`), so the previews stay in one place while
  messages come in.
- Auto-scroll on a new message uses `chatScroll.scrollTop =
  chatScroll.scrollHeight` instead of `scrollIntoView({ block: 'end' })`.
  `scrollIntoView` could also move the page outside the message area, which
  pushed the film up the screen on a phone.

## §28.101 — iPhone fullscreen keeps its stream; a gap over one second is closed at once (2026-12-22)

**Owner report:** in fullscreen on a phone the picture keeps refreshing and
many "Waiting for the connection." pauses come up. Between the devices there is
sometimes a delay of about 2000 ms. The delay must not be more than 1000 ms.

**Cause, fullscreen (`Watching.tsx`).** On an iPhone the Fullscreen button
called `video.webkitEnterFullscreen()` (§28.81). That hands the video to the
iOS system player, which takes the element out of the page and asks for the
stream again. The Service Worker is not part of that player's read path in the
same way, so the element went back to buffering (the waiting panel says
"Waiting for the connection." when `buffering` is set) over and over. The
in-page `theater` flag also stayed false, because `theater` was only
`document.fullscreenElement === screen.current`, which native player fullscreen
never sets.

**Cause, delay (`viewer.ts`).** Rate stays 1.0 on Apple touch (§28.95), so the
§12.4 rate bands cannot close a gap. The only Apple touch correction was a
source restart for a gap over `CATCHUP_DRIFT` (5 s, §28.96), because a restart
for 1 s used to loop: a restart lands 0.7–1.0 s behind. So a gap of 1–5 s (a
stall, a fullscreen reload, a jump landing) was left alone and showed as about
2000 ms of delay. RULES A2 asks for one second.

**Change, fullscreen (`Watching.tsx`).** On iPhone/iPod the button no longer
calls `webkitEnterFullscreen`. It turns on an in-page fullscreen instead
(`inPageFull`): the stage column becomes `fixed inset-0 z-50`, the same stage
that desktop fullscreen shows, so the film, the control bar, the live camera
tiles and the chat button all work as in fullscreen. The video element stays in
the page and its stream is not touched. `theater` is now
`nativeTheater || inPageFull`. The same button leaves in-page fullscreen, and
the chat button (`openChat`) leaves it too. When the browser refuses
`requestFullscreen`, the stage falls back to the same in-page fullscreen in
place of the native video player. Desktop and iPad still use the browser's
element fullscreen.

**Change, delay (`viewer.ts`).** On Apple touch, a gap over `DRIFT_HARD`
(1 s) that is not a full catch-up is now closed by moving the playhead in
place (`video.currentTime = expected`), at most once per
`SPOT_SEEK_COOLDOWN_MS` (2.5 s), and not while the source is recovering. A gap
over `CATCHUP_DRIFT` (5 s) still uses the full source restart when the restart
cooldown has passed. Rate stays 1.0. Supported seats are unchanged: they seek
at the same 1 s hard band.

**Not proved:** no iPhone or real camera here, and native fullscreen cannot be
seen in this test browser. The in-page fullscreen was checked by reading the
code and by the typecheck/build only; it was not opened in a browser for this
entry. The spot seek was not measured on a device; a plain seek while playing
on an iPhone is the action §28.91 avoided because it could stutter sound or
stop the element reading. If the element stops after a spot seek, the next
step is a short restart that starts at the host's position plus the measured
fetch lag, so its landing is inside one second.

**Checked:** `npm run typecheck` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace @cineden/web` exit 0 (`index-CMseGZmL.js`, `viewer-NLLPfswP.js`, `index-BA1zHSbS.css`); preview deployed, operation `2f5bba7d-142c-4d10-81a4-bcebfb84b9e9` (2026-12-23T10:51:54Z–10:51:57Z); a cache-busted request (`CF-Cache-Status: MISS`) names `index-CMseGZmL.js` in the live HTML (an edge HIT still named the old file).

**Proved:** the changes typecheck and build, and the preview serves the new bundle. **Not proved:** the fix was not tried in a browser or on an iPhone. To check: enter fullscreen on the iPhone and look for one continuous picture with no repeated waiting panel; watch `drift` in the video details and confirm it stays under 1000 ms.
## §28.102 — Review of §28.101: one fullscreen state, one cooldown, no spot-seek loop (2026-12-23)

**Review request:** read §28.101 with fresh eyes, simplify it, and check that the
in-page fullscreen leaves no stale state and that the spot seek cannot loop or
fight the source restart.

**Faults found and fixed in `Watching.tsx`.**
1. The key handler was registered in an effect whose deps did not include
   `goFullscreen`, so the `F` key ran the first render's copy with `inPageFull`
   always false. While in-page fullscreen was on, `F` tried the native request
   instead of leaving it. `goFullscreen` and `openChat` now sit above the key
   effect and are in its deps.
2. The `C` key called `setChatOpen((current) => !current)` directly. From
   in-page fullscreen that opened the chat under the fixed stage, so the chat
   opened out of sight. Opening now goes through `openChat`, which leaves
   fullscreen first.
3. `Escape` did nothing in in-page fullscreen (desktop/tablet fallback); it now
   leaves it.
4. The in-page stage now has `h-[100dvh]` with `inset-0`, so its bottom bar sits
   above the phone's own toolbar instead of behind it.

**Faults found and fixed in `viewer.ts`.**
1. The spot seek was an `else if` of the catch-up branch, so a gap over
   `CATCHUP_DRIFT` during the 10 s restart cooldown fell through to a plain
   seek. That seek fought the restart it belonged to. A gap over 5 s is now
   only handled by the restart branch; until its cooldown passes the element
   is left alone.
2. A spot seek moves `currentTime`, which the stuck watchdog reads as progress.
   A frozen element could be seeked every 2.5 s for ever and never reach the
   5 s stuck restart. A spot seek now also needs `stuckSince === 0`, so a
   frozen element goes to the stuck restart as before.
3. One cooldown now covers a restart and an in-place seek
   (`Math.max(lastRestartAt, lastSpotSeekAt)`), so a fresh source is not
   seeked again while it settles.
4. A spot seek now calls `maySeekTo(expected)` first, as the supported seats
   do, so it never cancels the range the element is waiting for. The
   `!recovering` test was removed as dead: a recovering source has
   `readyState < 2` and returns above it.

**Not proved:** no iPhone and no real camera here; nothing was tried in a
browser for this entry either. The `stuckSince` value and the cooldown order
were checked by reading the code only.

**Checked:** `npm run typecheck` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace @cineden/web` exit 0 (`index-vknnuNeA.js`, `viewer-DI913Nab.js`, `index-Bp4Xlcqf.css`); preview deployed, operation `902d7c4b-a090-47fd-9e06-5a13023ebb5f` (2026-12-23T11:04:36Z–11:04:39Z), requestId `3b7e9c2a-5f1d-4a6b-9c8e-1d2f3a4b5c6d`; a cache-busted request (`CF-Cache-Status: MISS`) names `index-vknnuNeA.js` in the live HTML (an edge HIT still named the old file). To check on the iPhone: fullscreen stays one continuous picture; `F`, Escape and the chat button leave it on a tablet or desktop fallback; `drift` stays under 1000 ms; a frozen picture restarts instead of being re-seeked every few seconds.

## §28.103 — iPhone gap correction is a restart that lands ahead; each correction logs its drift (2026-12-23)

**Request:** rework the iPhone gap correction so it cannot stutter sound or land
behind, and log each correction's drift in the viewer status.

**Change, correction (`viewer.ts`).** The §28.101 in-place spot seek is gone:
on an iPhone a seek while the movie plays stutters the sound and can stop the
element reading (§28.91). An Apple touch gap over `DRIFT_HARD` (1 s) now uses
the source restart (`seekRestart`), which drops the source and never seeks the
playing element. It waits for `GAP_RESTART_COOLDOWN_MS` (4 s) and needs
`stuckSince === 0`; a frozen element still goes to the stuck watchdog, and a
catch-up gap over `CATCHUP_DRIFT` (5 s) still uses `RESTART_COOLDOWN_MS` (10 s).
The old `SPOT_SEEK_COOLDOWN_MS` and `lastSpotSeekAt` state are removed.

**Change, no landing behind (`viewer.ts`).** A fresh source starts reading a
beat after it is told where to go (0.7–1.0 s behind, §28.96). On Apple touch
only, `loadedmetadata` aims past the host's playhead by a lead
(`landingLeadMs`, starts at 0.8 s, capped at 900 ms so it stays under RULES
A2's one-second bound), taken from `hostNow()` (last synced `hostPosition` plus
the time since). The first heartbeat where the fresh source plays again reads
the drift, which is the lead's error: one step moves `landingLeadMs` by that
much (`landingLeadMs + drift`), clamped, with no stored lag figure. The lead
is not used while the host is paused, and the target is clamped to
`duration - 0.05`. Supported seats keep `Math.max(position, hostPosition)`.

**Change, status (`viewer.ts`, `Watching.tsx`).** `ViewerStatus` has a new
`corrections` list of `{ kind, driftMs, leadMs }` (last 8, newest last); `kind`
is `gap`, `catch-up` or `stuck`. Each correction adds one entry and one
`resyncs` count, writes a trace line, and appears in `__cinedenMovie`. The
video details panel shows the last three entries under "Corrections:".

**Not proved:** no iPhone here and no browser run for this entry. The lead,
the landing measurement and the cooldown were checked by reading the code and
by the typecheck/build only. If a restart still lands behind (lag over the
900 ms cap), the cooldown stops a loop but the gap stays until the lag falls.

**Follow-up fix, same entry.** `applySeek` stored the raw seek target in
`status.hostPosition` without a time stamp, so `hostNow()` extrapolated it from
the previous sync's time. All three `applySeek` paths now store the
extrapolated target `target` and set `hostPositionAt = localNow()`.
`landingLeadMs` is now cleared on pause (`applyPause` and the paused `sync`
branch), so a stalled element is not measured as landing lag.

**Review, same entry.**
1. The lead and `hostNow()` were applied to every seat in `loadedmetadata`;
   they are now Apple touch only, and supported seats keep the old target.
2. The landing measurement is simpler: one lead figure (`landingLeadMs`) and
   one `landingCheck` flag replace the separate lag figure, the 100 ms margin
   and the 50/50 smooth. One step of `lead + drift` lands the lead on the real
   delay. `LANDING_MARGIN_MS` and `gapLeadMs()` clamping are gone.
3. The pause path also clears `landingCheck` in the element's `pause` event, so
   a browser pause and resume is not measured as a landing. `applySeek` clears
   it at the top, so a host seek while paused is not measured either. The
   measurement also needs `stuckSince === 0`.
4. Cooldowns: the gap branch needs 4 s since the last restart and the catch-up
   branch 10 s; both measure from `restartSource`, so a correction after a
   catch-up restart waits its own cooldown. A stuck restart still bypasses the
   cooldown but needs 5 s without movement, and it clears `landingCheck`.

**Checked:** `npm run typecheck` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace @cineden/web` exit 0 (`index-B8t_1Az1.js`, `viewer-BLoKS8BL.js`, `index-Bp4Xlcqf.css`); preview deployed, operation `7224c4c0-af97-4b29-b3fe-36b7e9f1daa4` (2026-12-23T13:02:13Z–13:02:16Z), requestId `a2d9f0b4-6c17-4e83-9f52-0b8e7d1c3a46`; a cache-busted request (`CF-Cache-Status: MISS`) names `index-B8t_1Az1.js` in the live HTML.

## §28.104 — Screen wake lock while the movie plays (§17.7) (2026-12-23)

**Request:** start §17.7: hold a screen wake lock while the movie plays, release
it on pause, room end and tab hide, check it in one Chrome window, log it in
PLAN.md, update the plan, and deploy the preview.

**Change (`Watching.tsx`).** One new effect follows the movie `<video>` element
on this tab, host or viewer. On `play` it asks for
`navigator.wakeLock.request('screen')`. On `pause` and `ended` it releases the
lock. A room end, or leaving the room, unmounts the view; the effect cleanup
releases the lock there. The browser drops a wake lock by itself when the page
is hidden, so on `visibilitychange` back to visible the page asks again if the
movie still plays. No support (`!navigator.wakeLock`) or a refused request is
silent: the movie plays as before and no text on screen changes (§22.3). Each
step writes a `wake lock:` line to `__cinedenTrace`: `held`, `released` or
`refused`.

**Review, same entry.** Three faults found and fixed:

1. A lock the browser had already released (`sentinel.released`) still blocked the
   next request when its `release` event had not run yet. `hold()` now drops a
   released sentinel first.
2. A synchronous throw from `navigator.wakeLock.request` left `pending` true for
   the rest of the view and was an uncaught error. The call now runs inside the
   promise chain, so a throw becomes a refused request like a rejection.
3. Tab hide release waited for the browser to drop the lock, and a media `error`
   did not release it. `visibilitychange` now releases on hidden itself, and the
   `error` event releases like `pause` and `ended`.

**Checked:** `npm run typecheck` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace @cineden/web` exit 0 (`index-B5nGLu74.js`, `viewer-BLoKS8BL.js`, `index-Bp4Xlcqf.css`); preview deployed, operation `cbea6146-cae1-4a2c-8e1a-38348d018258` (2026-12-23T13:54:53Z–13:54:57Z), requestId `7b1f3c2e-9d4a-4e8b-a6c1-2f5e8d9a0b3c`; a cache-busted request (`CF-Cache-Status: MISS`) names `index-B5nGLu74.js` in the live HTML.

**Checked after the review:** `npm run typecheck` exit 0; the same build command
exit 0 (`index-CO4-p13d.js`, `viewer-BLoKS8BL.js`, `index-Bp4Xlcqf.css`); preview
deployed, operation `a1c8a743-4605-4977-9dfb-8760f5da0848`
(2026-12-23T14:08:24Z–14:08:28Z), requestId `5d8e2a4f-71b6-4c39-9a0d-3e6f1b7c8d2a`;
a cache-busted request (`CF-Cache-Status: MISS`) names `index-CO4-p13d.js` in the live
HTML. The one-window Chrome check was run again with the same steps and gave the
same trace order: `held`, `released` (pause), `held` (play), `released` (hidden),
`held` (visible), `released` (leave).

**Checked in one Chrome window (2026-12-23).** Visible Chrome on the dev site
`http://127.0.0.1:5173` with the local room service and the companion serving
`avengers-1080p-h264-8min.mp4`. A headless guest window joined only to unlock
the host lobby's Start movie button. `'wakeLock' in navigator` was true. The
`wake lock:` trace lines on the host window, in order:

- movie playing: `held`
- Pause button clicked: `released`
- Play button clicked: `held`
- Chrome window minimized (`visibility: hidden`): `released`
- Chrome window restored (`visibility: visible`): `held`
- Leave, then confirm Leave (back at `/`, video element gone): `released`

**Not proved:** the physical screen staying awake was not observed; the check
proves the browser granted, released and re-granted the lock through the real
API. Only Chrome was tried; Edge and Firefox were not tried. The viewer side
uses the same effect but was not measured on its own window. Console messages
were not captured for the run. No iPhone was available. The review fixes were
not forced in the browser: the released-sentinel race and the media-error
release were checked by reading the code only.

## §28.105 — Accessibility pass (§17.6) (2026-12-24)

**Request:** check the current UI against each §17.6 rule, list what is missing,
fix the gaps, and log the work as the next §28 entry.

**What was missing, rule by rule.**

1. *Focus ring (2px, 2px offset) on every interactive element.* `Button`, `Input`,
   `Slider`, `Checkbox` and the dialog Close button replaced the global ring with
   `outline-none`/`outline-hidden` and a 1px `ring`, so the ring was thinner or
   missing. The hero button's `transition-all` animated the ring offset in
   (measured mid-transition at 1px). The timeline's focus ring was removed.
2. *All controls reachable by keyboard; transport bar is a labelled toolbar.*
   The transport bar was a plain `div` with no role or name. The timeline
   (`role="slider"`) had no key handler, so arrow keys only reached the window
   shortcut and Home/End did nothing. The camera tile's resize grip was a
   `span role="button" tabIndex={-1}`: not reachable by Tab. The window key
   handler also ran on Space over a focused button, so Space both clicked the
   button and toggled play/pause.
3. *Contrast ≥ 4.5:1.* The light theme's `--primary` (L 0.53) gave red text on the
   lavender page 4.44:1. The landing code input's placeholder at 60% was 2.03:1.
   The SeatPanel off-talk icon at 70% was 2.46:1. The chat textareas had no
   placeholder colour, so the browser default (half the text colour) applied on
   dark panels.
4. *Reduced motion.* Already covered by the global reset in `styles.css`; no
   change was needed.
5. *Typing indicator is polite; chat messages are not announced; badge count only.*
   The typing line had no `role="status"`. The count was a visual badge only.
   The "video details" debug panel and an unreachable floating banner had
   `role="status"`, which could announce noise.
6. *Live region for buffering and sync notices.* No region carried waiting,
   buffering or sync text. `join.tsx` status/error text, `new.tsx`'s companion
   status and the name dialog error had no live role.
7. *Chat and inputs.* The chat scroll area could not take focus. The player's
   chat textarea had no accessible name. With the idle controls hidden
   (`opacity-0`), keyboard focus did not show them.

**Fixes.** `styles.css`: light `--primary` and `--destructive` L 0.53 → 0.51.
`ui/button.tsx`, `input.tsx`, `slider.tsx`, `checkbox.tsx`, `dialog.tsx`: removed the
local ring overrides so the global `:focus-visible` outline applies; the hero button
uses `transition`, which does not animate the ring offset. `Timeline.tsx`: arrows
±5 s, Shift+arrows ±30 s, Home/End, with the event stopped so the window shortcut
is not run twice. `CameraTile.tsx`: the grip is a real `<button>`; arrows resize by
16 px (Shift 64 px) within the same limits. `Watching.tsx`: transport bar is
`role="toolbar" aria-label="Movie controls"`; idle bar adds
`focus-within:opacity-100`; Space is ignored when the target is a button, link,
select or ARIA button/switch/checkbox; "Open chat" name includes `N unread`;
typing line is `role="status" aria-live="polite"`; chat scroll area is
`role="region" aria-label="Chat messages"` with `tabIndex={0}`; textarea is named
"Message the room"; one `sr-only` `role="status"` paragraph reports unreachable,
blocked, waiting, playing/paused, talking, the file name and "In sync with …";
the two stray status roles are removed. `SeatPanel.tsx`: off icon uses full
`text-muted-foreground`. `Lobby.tsx`: chat region and typing status. `landing.tsx`
and `Watching.tsx` code input: placeholder uses `text-muted-foreground`. `join.tsx`,
`new.tsx`: `role="status"`. `NameDialog.tsx`: `aria-invalid` and `role="alert"`.

**Checked.** `npm run typecheck` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace @cineden/web`
exit 0 (`index-CraxER9-.js`, `viewer-BLoKS8BL.js`, `index-BRA_RGv6.css`).

Headless Chrome on the dev site `http://127.0.0.1:5173`, driven over the DevTools
protocol (real key events, `prefers-reduced-motion` emulated):

- Landing page, 6 Tab stops (wordmark link, How it works, Need a hand?, Start a
  movie night, code input, footer link): each had computed outline
  `solid 2px 2px` and no box-shadow. The code input placeholder resolved to
  `oklch(0.46 0.025 158)` on the card `oklch(0.975 0.008 302)`.
- Reduced motion: `animate-rise` and `animate-talk-ring` read `rise 0.2s` and
  `talk-ring 1.4s` normally, and `none 0s` with `prefers-reduced-motion: reduce`.
- Player (local room service and companion, movie playing on the host, a guest
  in the room): the transport bar had `role="toolbar"` with name "Movie controls"
  and 7 controls; the timeline had `role="slider"`, `tabIndex` 0,
  `aria-valuenow` 0, `aria-valuemax` 480, `aria-valuetext` 0:00. A keyboard walk
  of 6 Tab stops (room code, Leave, Back 5 seconds, Pause, Forward 5 seconds,
  Movie timeline) all had `solid 2px 2px`. ArrowRight on the timeline moved the
  movie from 1.18 s to 7.18 s and `aria-valuenow` became 7. The chat scroll area
  was `role="region"` named "Chat messages" with `tabIndex` 0; the textarea was
  named "Message the room"; the guest's typing showed "Sam is typing..." in a
  `role="status"`; the guest's message arrived; after the host collapsed chat,
  the button name was "Open chat, 1 unread"; that button had a `solid 2px 2px`
  ring and Enter opened the chat. The `sr-only` live region read "Playing.
  avengers-1080p-h264-8min.mp4. In sync with Sam."
- Contrast, computed from the OKLCH tokens: light red text on the page 4.84:1
  (was 4.44), white on red 6.20:1 (was 5.69), `muted-foreground` on the page
  5.34:1; the dark and cinema theme pairs were already at or above 7.4:1.

**Review, same entry (2026-12-24).** Read the whole change again. Three faults
found and fixed:

1. The window shortcut handler skipped text fields only. With the Volume popover
   open, ArrowLeft/Right on the volume slider changed the volume and also seeked
   the movie by 5 s; Space and the arrows on the device list (`<select>`) and an
   editable box did the same. A focused `textarea`, `input`, `select`,
   contenteditable box or `[role="slider"]` now keeps its own keys.
2. The resize grip sat at `right-0.5`: the 2 px ring plus 2 px offset was cut off
   on the right by the tile's `overflow-hidden`. It moved to `right-1.5` (7 px of
   room measured).
3. Dragging a camera tile to move it was still pointer-only. The tile is now a
   focusable group (`tabIndex` 0, name "…'s camera. Use the arrow keys to move
   it."). Arrow keys move it 16 px (Shift 64 px) and keep it inside the stage;
   the grip title says "Drag or use arrow keys to resize".

**Checked after the review.** `npm run typecheck` exit 0; the same build command
exit 0 (`index-C66YUeES.js`, `viewer-BLoKS8BL.js`, `index-Dl_LzcC8.css`).
Headless Chrome on the dev site with the local room service and the companion
served `avengers-1080p-h264-8min.mp4`; fake camera and microphone devices were
passed to Chrome for the camera check:

- Volume slider focused while the movie played: two ArrowLeft presses took the
  volume from 80 to 78 and the movie from 0.17 s to 1.64 s (it played on; no
  jump). The volume thumb had the `solid 2px 2px` ring.
- Space on the "Mute movie" checkbox set it to checked and left the movie
  playing.
- The host turned its camera on; the guest saw the tile on the stage with name
  "Alex's camera. Use the arrow keys to move it.", `tabIndex` 0 and a resize
  button. Two ArrowLeft and two ArrowUp presses moved it from left 698/top 384
  to left 666/top 352 (32 px each way) with the `solid 2px 2px` ring, while the
  movie went from 3.18 s to 4.21 s (no seek). The focused resize grip read
  `solid 2px 2px`, and its right edge sat 7 px inside the tile.

Preview deployed, operation `3200d018-bd91-435a-bcb9-fc5afcb444b9`
(2026-12-24T10:25:06Z–10:25:10Z), requestId `9b6f3a5c-2e7d-4c41-8f0b-6a1d2e9c5b74`;
a cache-busted request (`CF-Cache-Status: MISS`) names `index-C66YUeES.js`,
`viewer-BLoKS8BL.js` and `index-Dl_LzcC8.css` in the live HTML.

**Not proved:** no screen reader was run; the announcements above were read as
text from the DOM, not heard. The Lobby chat region was checked by code and
typecheck only; the player checks used headless Chrome, not Safari, Edge or
Firefox. New chat messages are not announced in the live region by design (the
badge count is in the button name).

## §28.106 — §14.2 mixing: voice volume, ducking, master mute, per-person mute (2026-12-24)

**Request:** build §14.2's mixing as the next M3 item: a separate voice volume, an
off-by-default ducking toggle, a master mute and a per-person mute; prove it in
headless Chrome with the fake microphone; log it here, update the M3 list, and run
typecheck and the web build.

**What was built.**

- `engine/voice.ts`: each remote voice still plays through its own hidden
  `<audio data-cineden-voice="true">` element. New `setVolume(percent)`,
  `setMuted(muted)` and `setSeatMuted(id, muted)` set that element's `volume`
  (0–1) and `muted` (master mute or that seat's mute), so the stream and the movie
  are untouched. `VoiceStatus` and `window.__cinedenVoice` now carry `volume`,
  `muted` and `seatMuted`.
- Ducking: `onSpeech(listener)` polls inbound `audioLevel` every 200 ms, only for
  voices this tab can hear (not master-muted, not a muted seat). It calls
  `listener(true)` on the first loud sample and `listener(false)` after 400 ms
  below the talking threshold (0.02), counted from the last loud sample. One
  poll runs at a time. It runs only while a listener is set.
- `Watching.tsx`: state for voice volume (100), voices muted (false), ducking
  (false) and muted seats; effects send them to the voice channel and re-send them
  when the channel is rebuilt. `rampDuck` moves the movie's duck factor frame by
  frame (`requestAnimationFrame`, 200 ms) and sets `video.volume = (vol/100) ×
  duckGain` (6 dB = factor 0.501). The volume popover has Movie and Voice sliders
  (both named for screen readers), Mute movie, Mute voices and "Duck the movie
  while someone talks".
- `SeatPanel.tsx`: every other seat's tile has a mute button named "Mute {name}'s
  voice" / "Unmute {name}'s voice" with `aria-pressed`, in the row, collapsed and
  picture layouts; the tile group name adds "voice muted".
- `ui/slider.tsx`: optional `label` prop sets `aria-label` on the thumb, which is
  the `role="slider"` element.
- `how.tsx`: the volume paragraph names the two sliders, the per-person mute and
  the ducking option.

**Checked.** `npm run typecheck` exit 0.
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace @cineden/web`
exit 0 (`index-DYW8XeCS.js`, `viewer-BLoKS8BL.js`, `index-X7mZjmrd.css`).

One Chrome window pair on the dev site `http://127.0.0.1:5173` (an already-running
dev server served the new code), local room service, the companion serving
`avengers-1080p-h264-8min.mp4`, and Chrome's fake microphone
(`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`). Host
"Alex" and viewer "Sam" in one room, driven over the DevTools protocol:

- Popover: sliders "Movie volume" and "Voice volume"; labels "Mute movie", "Mute
  voices", "Duck the movie while someone talks"; ducking `aria-checked` "false" at
  start. Host movie volume 0.8 (80%); remote voice element volume 1, unmuted.
- Ducking off, Sam holds V: host hears inbound (peak 0.0156); movie stays 0.8 for
  1.2 s.
- Ducking on while Sam talks: movie drops 0.8 → 0.4008 (min 0.4008); first below
  0.79 at 170 ms, 0.405 at 365 ms (195 ms ramp). The viewer's own movie stayed 0.8.
- Release: movie stayed 0.4008 through the hold (still 0.4008 at 623 ms, rising at
  685 ms); reached 0.795 at 867 ms.
- Voice slider by keyboard: Home → 0 (element and status), End → 1, two ArrowLeft
  → 0.98; movie t 9.17 → 9.40 s with volume 0.8 (no seek).
- Mute voices: voice element muted, movie untouched; unmute restores it.
- Sam's tile: "Mute Sam's voice", `aria-pressed` false; click → "Unmute Sam's
  voice", `aria-pressed` true, only Sam's voice element muted (`seatMuted` has one
  id). A muted Sam talking did not duck the movie (0.8). After unmute, Sam talking
  ducked it to 0.4008 (1456 ms after the press — the fake microphone restarting),
  and after release it came back to 0.8 (1368 ms).
- The movie kept playing throughout (t 30.4 s at the end, not paused).

All 36 checks passed.

**Not proved:** the sound was not heard. The checks read element `volume` and
`muted` and the WebRTC inbound stats in Chrome, not speakers. Only Chrome and the
fake microphone were used; no real device, no Safari/Edge/Firefox, no phone.
Ducking reacted in about 0.2 s on first use, but took up to about 1.5 s right after
Sam's microphone had been closed and reopened. Per-person mute was checked with one
other seat only; a full room has two.

**Review fixes (2026-12-24, same day, fresh-eyes pass).**

- `voice.ts`: `speechTick` is now async-safe. A `speechBusy` flag stops a slow
  `getStats` from overlapping the next tick, and the listener identity is checked
  again after the awaits.
- `voice.ts`: the silence hold now counts from the last loud sample (`lastLoudAt`)
  instead of the first quiet one. The movie starts to return about 200 ms sooner
  and the hold matches the 400 ms in the plan. `silentSince` is gone.
- `voice.ts`: the two copies of the inbound stats reader are now one helper,
  `peakLevel(pc)`, shared by `sampleLevel` and `speechTick`.
- `voice.ts`: `setSeatMuted` returns early when the seat is already in that state,
  and re-applies the mix to that seat's element only.
- `Watching.tsx`: the ducking effect now does nothing when ducking is off; the
  cleanup of the previous run already clears the listener and ramps the volume
  back, so the duplicate reset is gone.
- Checked again after these fixes: `npm run typecheck` exit 0 and the web build
  exit 0 (`index-CG3hRc8j.js`, `viewer-BLoKS8BL.js`, `index-X7mZjmrd.css`).

**Chrome re-check after review fixes (2026-12-24).** One Chrome window pair on the
dev site `http://127.0.0.1:5173` (serving the new code), local room service, the
companion serving `avengers-1080p-h264-8min.mp4`, and the fake microphone flags.
Host "Alex" and viewer "Sam". A test-only probe wrapped `getStats` in the host
page to log each inbound audio level with its time and connection. 26/26 checks
passed:

- Popover controls present; ducking off by default; host movie 0.8; remote voice
  element volume 1, unmuted. Ducking off: Sam talks, movie stays 0.8.
- Ducking on, four press/release trials. Each dropped to 0.4008 and returned to
  0.8. Duck ramps 231/190/195/195 ms; release ramps 196/196/192/193 ms.
- Release hold, from the last loud voice sample in the host's inbound stats to the
  first frame of the rise: 614, 609, 608, 412 ms. The extra 12–214 ms is the
  200 ms poll step: the release fires on the first poll at or after 400 ms after
  that sample. The old rule counted from the first quiet poll, one step later.
- Same-sample comparison on the logged poll samples: in trials 2 and 4 the old
  rule would have released at +878 ms and +688 ms after keyup; the new code
  released at +693 ms and +497 ms (185 ms and 191 ms earlier). Trials 1 and 3
  land on the same poll tick as the old rule, which is expected when no poll
  falls between the two release times.
- Per-person mute: "Mute Sam's voice" muted only Sam's element; Sam talking did
  not duck the movie (0.8). After unmute, Sam ducked it to 0.4008, and it returned
  to 0.8. The viewer's own movie stayed 0.8; the host movie kept playing
  (t 20.8 s).

**Not proved in the re-check:** the sound was not heard; timings come from the
movie element's `volume` and Chrome's inbound `audioLevel` stats, with Chrome and
the fake microphone only. The fake microphone's tone has quiet gaps below the
0.02 threshold, so a long hold can un-duck by design. One earlier trial faded
before keyup and could not measure the release; the four logged trials did not.


## §28.107 — §21.2 update check: launch check, console notice, lobby line (2026-12-24)

**Request:** start the §21.2 update check as recommended: add the launch check in
the companion, the tray notice and the lobby line, keep the install step off
until the installer exists, test it, log it here, update the M3 list, and run
the checks.

**What was built.**

- `companion/update.go`: `latestNewer` makes one unauthenticated
  `GET releases/latest` with a 5 s timeout and no identifier. It reads
  `tag_name`, compares it as `v<major>.<minor>.<patch>[-suffix]` with the app's
  version (three numbers first, then no suffix beats a suffix, then the suffix
  by its text and the number at its end), and counts a newer release only when it carries the machine's
  binary asset (`cineden-companion-windows-amd64.exe`) and `SHA256SUMS.txt`.
  A network error, a non-200 answer, an unreadable tag, or a missing asset
  gives no update and a logged line. Nothing is downloaded or run.
- `companion/main.go`: `appVersion` is now a `var` (default `0.0.0-m0`) so a
  test build can set it with `-ldflags`. The check runs once, on launch only,
  in a goroutine. `-no-update-check` turns it off (§21.2.6). A newer tag prints
  two console lines; `/health` adds `"update":"<tag>"` only when there is one.
- The companion has no tray yet (§6.1 names it as a later item), so the
  "tray notification" is the console line for now.
- `packages/protocol/src/messages.ts`: `CompanionHealth.update?: string`.
- `apps/web/src/pages/room.tsx`: the host asks its companion's `/health` when
  it enters a room and passes `update` to the lobby. `Lobby.tsx` shows one line
  under the file strip: "Update available: companion <tag>. Get it", where
  "Get it" links to the releases page (§21.2.5).
- Install (§21.2.3): not built. The line says nothing about installing and no
  button downloads or runs anything.

**Checks.**

- `go vet ./...` exit 0; `go test ./...` passed (parse, compare, asset name,
  newer/same/older/404/missing-sum/missing-binary/unreadable-tag/network-fail
  cases); `go build` exit 0.
- `npm run typecheck` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev
  npm run build --workspace @cineden/web` exit 0 (`index-BITBl7wq.js`,
  `viewer-BLoKS8BL.js`, `index-X7mZjmrd.css`).
- Real network, real release (`v0.0.0-m0`): the normal build printed
  `update    : up to date (0.0.0-m0)` and `/health` had no `update`. A build
  with `-ldflags "-X main.appVersion=0.0.0-a0"` printed
  `update    : v0.0.0-m0 is available — the install step is off until the installer exists`,
  printed the releases page link, and `/health` returned `"update":"v0.0.0-m0"`.
  `-no-update-check` printed `update    : check disabled` and `/health` had no
  `update`.
- Lobby line: one Chrome window on the dev site `http://127.0.0.1:5173/new`
  with the `0.0.0-a0` companion, host "Alex", room created. The lobby showed
  "Update available: companion v0.0.0-m0. Get it" on the file strip, and the
  link points to `https://github.com/KanishJain0/CineDen/releases`. A
  screenshot was reviewed and deleted.

**Not proved:** the tray notice (no tray exists), the viewer side (viewers
have no companion, so the line stays off for them), and the install step (off
by design). The check was tried against the real release only; the "newer"
branch on the real network used a lower test version, not a newer published
release.

**Review fixes (2026-12-25).** A second read found three things and fixed them:

- Version compare: the suffix compared as plain text, so `0.0.0-m10` read as
  older than `0.0.0-m9`. `suffixNewer` now compares the text and then the
  digits at the end as a number. `parseSemver` also ignored `+build` metadata
  in the wrong place: `1.2.3+sha` was read as a suffix, so it looked older
  than `1.2.3`; it now drops `+…` before it looks for `-`. A trailing `-` with
  no suffix is refused. Test cases cover all three.
- `checkUpdate` had a fallback line for an empty note that `latestNewer` can
  never return. Removed.
- `room.tsx` had tab indentation in the new health effect, unlike the rest of
  the file. Fixed.
- Missing-asset handling and the lobby line were read again and left as they
  are: a newer tag without the binary or `SHA256SUMS.txt` gives no update and
  one logged line, and the lobby line shows the tag as text with a fixed
  releases-page link and no install action.

Checks after the fixes: `go vet ./...`, `go test ./...`, `go build`,
`npm run typecheck` and the web build all passed (2026-12-25).

**Preview deployed (2026-12-25).** Rebuilt with
`VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev` (`index-BITBl7wq.js`)
and republished to the preview site
`https://cineden-m0-spike-nle2u2-preview.freebuff.site`. The page answers 200,
the chunk carries the lobby line, and the site is published. To see the line,
the host's companion must report a lower version than the release (the
`0.0.0-m0` build is up to date and shows no line) and be started with
`-site https://cineden-m0-spike-nle2u2-preview.freebuff.site`.

**Checked on the preview (2026-12-25).** A companion built with
`-ldflags "-X main.appVersion=0.0.0-a0" -site https://cineden-m0-spike-nle2u2-preview.freebuff.site`
printed `update    : v0.0.0-m0 is available` and its `/health` carried
`"update":"v0.0.0-m0"`. A headless Chrome window on the preview opened
`/new#pair=…`, the host "Alex" made the room, and the lobby showed
"Update available: companion v0.0.0-m0. Get it" on the file strip, with
"Get it" pointing to `https://github.com/KanishJain0/CineDen/releases`
(`target=_blank`, `rel=noreferrer`). Screenshot reviewed and deleted.

Chrome 159 blocked the preview's `https://…` page from reaching
`http://127.0.0.1:<port>/health` until local network access was allowed: in
headless it failed with `TypeError: Failed to fetch` and the page said the
companion was not running. The check reran with
`--disable-features=LocalNetworkAccessChecks`, then `/health` answered and the
line appeared. This is the browser's local network access rule, not a change
in this app; a person on the preview must allow the page to reach the companion if Chrome asks.

## §28.108 — §21.2.3 one-click install: the companion installs a verified release (2026-12-26)

**Request:** start work on the companion installer and the one-click install step (§21.2.3, M3):
download, verify the SHA-256, run, exit, per-user with no admin rights; update the plan and run
the checks.

**Shape.** §21.2a fixes every release to two assets: `cineden-companion-windows-amd64.exe` and
`SHA256SUMS.txt`, and names the machine binary as the file §21.2.3 downloads. So the release
binary is also the installer: started with `-install`, it replaces the installed copy and
exits. No third asset and no new dependency (RULES D12).

**What was built.**

- `companion/install.go` (new):
  - `POST /s/<token>/update` (`handleUpdate`): the same 128-bit token check as the other
    `/s/` routes and the same origin allowlist. It accepts only the tag `/health` offered,
    runs one install at a time, and answers `{"ok":false,"error":…}` on refusal (409) or a
    failed download or checksum (502).
  - `fetchSums` reads `SHA256SUMS.txt` (at most 1 MiB); `parseSums` accepts `<hex>  <name>`
    lines (and a `*` binary-mode marker), ignores malformed lines, and maps a name listed
    twice to an empty sum so a lookup fails. `downloadAsset` streams the binary into
    `%TEMP%\cineden-update-<random>\` with a 128 MiB cap and hashes it on the way.
    `downloadVerified` compares that SHA-256 with the asset's line; any failure deletes the
    temp folder and changes nothing.
  - On a match the companion answers `{"ok":true}`, flushes, waits 400 ms, starts the
    downloaded file as `-install -- <its own arguments>` in the same console, and exits 0.
  - `-install` (`runInstall`): copies itself to `%LOCALAPPDATA%\Programs\CineDen\cineden-companion.exe`
    (per-user, no elevation), renames it over the old copy (retrying for up to 15 s while the
    old process closes), prints `installed : …`, and, when the updater passed arguments,
    starts the new copy with them and prints `restarted : …`. A manual `-install` with no
    arguments installs and exits without starting the app.
- `companion/main.go`: `-install` flag; `/s/<token>/update` routed inside `handleSecure`;
  preflight and CORS now allow `POST` and `content-type` (§6.3). `/health` unchanged.
- `companion/update.go`: `releasesLatestURL` is a `var` (like `appVersion`) so a test build can
  point the launch check at a local release server with `-ldflags`. `latestNewer` now returns
  an `updateInfo {tag, assetName, assetURL, sumsURL}` and counts a release with no
  `browser_download_url` on either asset as missing it. The console line now reads
  `update    : <tag> is available — choose Update now in the site's lobby`.
- `apps/web/src/components/cineden/Lobby.tsx`: the update line becomes
  `Update available: companion {tag}. Update now or Get it`, with `Update now` a button and
  `Get it` the releases link. While installing it reads `Installing companion {tag}. The room
  closes while it restarts.`; a failed install reads `The update did not install.` plus the
  two actions again (§20.5).
- `apps/web/src/pages/room.tsx`: `installUpdate` POSTs `{tag}` to `${companionBase(pair)}/update`.
  On `{ok:true}` the host ends the room with the new reason `update` (`room.end('update')`): the
  companion is about to exit, so the room has no file to serve. On any failure the lobby shows
  the failed line and a trace line; the companion stays up.
- `packages/protocol/src/room.ts`: `EndReason` gains `'update'`. `apps/web/src/components/cineden/Ended.tsx`:
  the host sees `Companion update installing. Open the new link in the companion window to make a
  room.`; a viewer sees `{host} closed the room to install a companion update.`.

**Decisions recorded.** Install folder is `%LOCALAPPDATA%\Programs\CineDen`; no Start-menu
shortcut and no registry entry (A5). The downloaded copy stays in `%TEMP%\cineden-update-*`
because Windows cannot delete a running file; Windows temp cleanup removes it. A wrong tag, a
second click while installing, a failed download and a wrong checksum all leave the old
companion running and serving. The whole flow relies on the user's own loopback and outbound
GitHub download only (C7 unchanged).

**Amended:** §6.2 (install mode), §6.3 (`POST /s/<token>/update`, CORS methods and headers),
§6.5 (the binary doubles as the installer), §17.4 (lobby update line), §20.5 (new copy table),
§21.2 (built note), §21.2a (binary is the installer), §23 (M3 list).

**Checks (2026-12-26, all exit 0).**

- `gofmt -l .` clean; `go vet ./...`; `go test ./...` passed (existing parse/semver tests plus
  `installDirFrom`, `parseSums`, `downloadVerified` match/mismatch/missing-line/404,
  `downloadAsset` limit, `installBinary` replace and self no-op, `handleUpdate` refusals and
  token/origin/preflight). `go build` exit 0.
- `npm run typecheck` exit 0; `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev
  npm run build --workspace @cineden/web` exit 0.
- End-to-end on this machine with a fake release server on `127.0.0.1:18080`, an installed old
  build (`0.0.0-a0`) in a temp `%LOCALAPPDATA%`, and a release build (`0.0.0-b0`): 21/21 checks
  passed. Wrong `SHA256SUMS.txt` gave 502 with `the download did not match its published
  SHA-256`, the companion stayed up, the installed copy did not change and the temp folder was
  gone; a wrong tag gave 409; the matching release gave `{"ok":true}`, the old companion exited
  0, the installed copy's SHA-256 equalled the release binary, the installer printed
  `installed : … (0.0.0-b0)` and `restarted : …`, the relaunched copy reported `0.0.0-b0` on a
  new port, the old port was closed, and the new copy served the same movie again
  (`stat` = `avengers-1080p-h264-8min.mp4`).
- Browser check on the dev site with headless Chrome (`scripts/evidence/cdp.mjs`), the old
  companion in a temp `%LOCALAPPDATA%` and the same fake release server: the lobby showed
  `Update available: companion v0.0.0-b0. Update now or Get it`; `Update now` changed it to
  `Installing companion v0.0.0-b0. The room closes while it restarts.`; the binary was
  replaced; the relaunched companion reported `0.0.0-b0`; the page then showed `Companion update
  installing. Open the new link in the companion window to make a room.`. All checks passed.
- All test files and the temp folder were removed afterwards; no companion process was left.

**Review (2026-12-26).** A second read of the installer, the update handler and the lobby
flow found and fixed these:

- `companion/main.go` printed `CineDen companion <version> (M0 spike build)` for every build,
  so the relaunched copy of an installed release would have called itself an M0 spike. The
  label is gone: the line is `CineDen companion <version>`.
- `companion/install.go` built the JSON answer with Go's `%q`, which is not JSON for every
  byte. `writeUpdateJSON` now marshals an `updateAnswer` struct (`{ok, error}`). A failure to
  write the downloaded file used to put the temp path into the HTTP answer; it now says
  `cannot write the download to the temp folder` and the detail stays in the console (C9).
- Simplified: `handleSecure`'s method check no longer repeats the OPTIONS case handled above
  it; `parseSums` checks the digest with `hex.DecodeString` instead of a hand-written hex
  loop; `downloadVerified` no longer removes a file `downloadAsset` has already removed;
  `room.tsx`'s `installUpdate` lists `room.end` in its dependencies, not the whole room
  object.
- Read again and left as they are: the checksum (compared with `hmac.Equal` as lower-case
  hex after the download; a mismatch or an empty file removes the temp folder, answers 502
  and runs nothing); the replace (copy to `cineden-companion.exe.new`, rename retried for
  15 s; the old copy stays until the rename succeeds); the relaunch (the old arguments after
  `--`, the new copy serves the same movie); the lobby flow (`Update now` → POST → the host's
  page ends the room with reason `update` → host and viewer lines §20.5).

**Checks after the review.** `gofmt` clean, `go vet ./...`, `go test ./...`, `go build` exit 0;
`npm run typecheck` exit 0; the web build exit 0. End-to-end rerun with the new binaries:
20/20 checks (adds the banner without the spike label and the exact `{"ok":true}` answer).
Browser rerun with a host window and a viewer window both seated in the lobby: 13/13 checks;
the viewer page showed `Alex closed the room to install a companion update.` after the
install, and the viewer lobby has no update line. Temp files and processes were removed.

**Not proved:** an install from a real published release with this code (`v0.0.0-m0` predates
it, so the first release carrying §28.108 is the first real target); the Windows "unknown
publisher" prompt for the unsigned binary (B5, J5) — no test build was signed and the test runs
were not driven through an interactive shell; that the relaunched process survives a real
closed console window (the test kept the parent console open); no elevation prompt occurred,
and the code never asks for one. Both limits the review found were fixed the same day (below).

**Review follow-up (2026-12-26): the two limits fixed.**

- *Late or reconnecting viewer.* `useRoom.end` now closes the host's room socket right after
  it posts `ended`. The room service ends a room by the host leaving, so a viewer whose seat
  lands after the frame, or that reopens the old invite link, finds no host and is told the
  room ended instead of sitting in a live lobby. On the viewer side a host `bye` no longer
  replaces the reason of a room that already ended, `ended` clears a pending host-gone timer,
  and the socket cleanup runs once. The host's Ended screen still shows.
- *Another installed copy running.* `companion/install_windows.go` (`otherInstances`) counts
  the running processes, other than this one, whose image path equals
  `%LOCALAPPDATA%\Programs\CineDen\cineden-companion.exe` (Toolhelp32 snapshot and
  `QueryFullProcessImageNameW`, stdlib `syscall` only; a non-Windows stub returns 0).
  `handleUpdate` checks the install folder and that count before it downloads: a missing
  `LOCALAPPDATA` gives 500, another copy gives 409 `{"ok":false,"code":"companion-running"}`,
  and the companion keeps serving. The lobby shows `update-blocked` (§20.5) with the two
  actions; clicking Update now again after the other copy closes works.
- Amended: §6.3 (`companion-running`), §20.5 (`update-blocked`).
- Checks after the fix: `gofmt` clean, `go vet ./...`, `go test ./...` (includes
  `TestOtherInstances`, which runs a copy of the test binary as the target exe), `go build`
  exit 0; `npm run typecheck` exit 0; the web build exit 0. End-to-end rerun: 25/25 checks
  (a second installed copy got 409 `companion-running`, the first companion stayed up, the
  installed file did not change, and the retry after closing it went through; checksum,
  replace and relaunch as before). Browser rerun with a host window, a seated viewer window
  and a second installed copy: 17/17 checks (the blocked line, the retry, the install, the
  host and seated-viewer closing lines, a viewer opening the old invite link sees `That room
  has ended.`, and a tab opening the old room directly ends with `That room has ended.`
  instead of waiting in the lobby). Temp files and processes were removed.
- Still open, accepted: a second copy that starts *between* the check and the replace can
  still lock the file; the installer then retries for 15 s and prints its error in the
  console only. A viewer that seats late sees the generic `That room has ended.` and not the
  update wording, because the room service keeps no ended state.

**Second review (2026-12-27): the two fixes read again.** A fresh read of commit `8ba5f93`.

- *Movie-ended flow.* `end` is called for `movie-ended` and `update` only; `Watching`'s
  `onEnded` returns for a viewer (`if (!isHost) return`), so a viewer never closes the host's
  room. The browser sends `ended` before the close frame on the same socket, the room service
  relays `ended` and then the host `bye`, and the viewer's guards keep its `ended` reason and
  clear a pending host-gone timer. The host's Ended screen does not use the socket; `Back to
  start` still forgets the seat and lands on `/`. Verified in two headless Chrome windows on
  the dev site with the deployed room service: 12/12 checks. The host jumped the movie near
  the end; both windows showed `That's the end.`; the viewer still showed it 6 s later (past
  the 4 s host-gone grace) and did not flip to `Alex closed the room.`; a third window on the
  old invite link saw `That room has ended.`; the host's `Back to start` reached `/`.
- *Process check.* Read again and left: own PID is excluded; `PROCESS_QUERY_LIMITED_INFORMATION`
  is the least right that answers `QueryFullProcessImageNameW`; every handle is closed; a
  failed snapshot returns 0 and the installer's 15 s retry is the fallback; the compare is
  case-insensitive through `filepath.Clean` and `strings.EqualFold`.
- *Fixed:* the room heartbeat interval kept ticking after `end` (its posts were already
  no-ops on the closed connection); it now returns at once when this tab no longer owns the
  room.
- *Simplified:* `UpdateState` was written out in both `Lobby.tsx` and `room.tsx`; it is now
  exported once from `Lobby.tsx`. `processImagePath` uses a buffer array with one early
  return instead of a slice with two checks. `TestOtherInstances` also checks that the count
  returns to 0 after the helper exits.
- Checks after this review: `gofmt` clean, `go vet ./...`, `go test -count=1 ./...`,
  `go build` exit 0; `GOOS=linux go vet ./...` exit 0 for the non-Windows stub;
  `npm run typecheck` exit 0; the web build exit 0 (`index-CMIUmZD-.js`).
- Noted limits: a second copy running at a higher integrity level may not open to
  `PROCESS_QUERY_LIMITED_INFORMATION`, and a path reached through 8.3 short names or a
  substituted drive would not match the installed path string; in both cases the check reads
  0 and the installer retry is what happens.

## §28.109 — §21.2.2 tray notification for a newer release (2026-12-27)

**Request:** add the tray notification for a newer companion release (PLAN §21.2.2, §6.1):
keep the console line and the lobby line, update the plan, and run the checks.

**What was built.**

- `companion/tray_windows.go` (new): `notifyUpdate(tag)` creates one hidden window (system class
  `STATIC`), pumps its messages, and adds the tray icon and its balloon in one `Shell_NotifyIconW`
  NIM_ADD call (`NIF_ICON | NIF_TIP | NIF_INFO`, `LoadIconW` with the application icon, `NIIF_INFO`,
  15 s timeout; the shell documentation allows NIM_ADD for the balloon). `removeTrayIcon` sends
  NIM_DELETE before the deliberate exit of the update install. The window is created and its
  message pump runs on one goroutine locked to its OS thread with `runtime.LockOSThread` (a
  Win32 window belongs to the thread that created it); the goroutine never unlocks, so that
  thread serves the window until the companion exits. Go's `syscall` package only, so
  no new dependency (D12). The icon stays while the companion runs; it has no menu and no click
  action. A refusal prints one `tray      : ...` line and changes nothing else, so the
  console line and the lobby line still tell the same thing.
- `companion/tray.go` (new): `updateTrayText(tag)` — tooltip `CineDen companion <version> -
  update <tag> available`, title `CineDen update available`, body `<tag> is available. Choose
  Update now in the lobby, or get it from the releases page.` These are companion and tray
  wording, not site copy (§20.5 is unchanged).
- `companion/tray_other.go` (new): non-Windows stub.
- `companion/update.go`: `checkUpdate` calls `notifyUpdate(info.tag)` after the two existing
  console lines, and only when a newer release is found. `-no-update-check`, an up-to-date answer
  and a failed check show no tray icon. The console line (§28.107) and the lobby line (§28.108)
  are kept as they were.
- `companion/tray_test.go`, `companion/tray_windows_test.go` (new): the wording and lengths fit
  the tray fields (128, 64, 256 UTF-16 units with a null terminator); `putUTF16` truncates and
  stays null-terminated.
- PLAN §6.1 (surfaces), §21.2 (built note), §23 (M3 list).

**Checks.**

- `gofmt -l .` clean; `go vet ./...`, `go test -count=1 ./...`, `go build`,
  `GOOS=linux go vet ./...` exit 0; `npm run typecheck` exit 0; the web build exit 0
  (`index-CMIUmZD-.js`, `viewer-BLoKS8BL.js`), no web file changed.
- Fake `releases/latest` on `127.0.0.1:18080` (tag `v0.0.0-b0`), companion builds with
  `-ldflags "-X main.appVersion=... -X main.releasesLatestURL=http://127.0.0.1:18080/latest"`:
  `0.0.0-a0` printed `update    : v0.0.0-b0 is available — choose Update now in the site's
  lobby`, the releases page link, and `tray      : notification shown for v0.0.0-b0`; `0.0.0-b0`
  printed `update    : up to date (0.0.0-b0)` and no tray line. Each run was stopped after 5 s.
  Temp files and processes were removed.

**Second pass (2026-12-27): thread lock.** The hidden window and its message pump now run on one
OS thread. `go test -count=1 ./...` re-run: pass (exit 0); `gofmt` clean, `go vet ./...`,
`go build`, `GOOS=linux go vet ./...` exit 0. The fake release check was repeated with the
`0.0.0-a0` build: it printed the update line and `tray      : notification shown for
v0.0.0-b0`, and was stopped after 5 s.

**Fresh-eyes review (2026-12-27).** Read `a4e3fb7` again.

- *Hidden window and pump.* Checked and kept: creation runs on the locked goroutine before the
  pump, the caller waits for it, and `close(ready)` gives the handshake without a second copy of
  the result struct. The pump ends on WM_QUIT (0) or an error (negative); `STATIC` is a system
  class, so dispatch reaches its own window procedure without a Go callback. The window is
  never destroyed, on purpose: the icon must live as long as the companion.
- *Icon lifetime.* Found one gap: the companion exited through `os.Exit(0)` after starting the
  update installer without deleting the icon, which can leave a ghost icon in the tray. Fixed:
  `removeTrayIcon` sends NIM_DELETE just before that exit (it does nothing when no icon was
  shown; the owning window is held in an atomic so the update goroutine reads it safely). A
  forced stop (Task Manager, kill) still skips this; Windows clears the icon on its own
  eventually. The icon is not re-added if Explorer restarts; that would need a custom window
  procedure to catch the `TaskbarCreated` message, and is left out.
- *Text handling.* Found one gap: `putUTF16` could cut a surrogate pair in half when the tag
  pushed a string past a tray field. Fixed: the cut backs off one unit when the last copied
  unit is a high surrogate; a string with a NUL or an empty buffer writes an empty text. Tests
  added for the surrogate cut, an empty string and a string with a NUL.
- *Simplified.* NIM_ADD and NIM_MODIFY became one NIM_ADD with `NIF_INFO` (documented by the
  shell); the two error lines became one; the magic `0x1` and the icon id are named constants
  (`niifInfo`, `trayIconID`).
- Checks after this read: `gofmt` clean, `go vet ./...`, `go test -count=1 ./...`,
  `go build`, `GOOS=linux go vet ./...` exit 0. The fake release check was repeated with the
  `0.0.0-a0` build: it printed the update line and `tray      : notification shown for
  v0.0.0-b0`, and was stopped after 5 s.

**Checked by eye (local clock 2026-12-26, 5:44–5:46 PM).** Test build `0.0.0-a0` against the
fake release server (tag `v0.0.0-b0`), desktop screenshots read by eye.

- *Tray icon.* The icon is in the tray overflow area (the `^` panel on the taskbar), not on the
taskbar itself. It is the generic Windows application icon (`LoadIconW(0, 32512)`).
- *Removal.* After the companion was stopped (a forced stop, `Stop-Process -Force`), the
overflow panel had one icon fewer: the companion's icon was gone. It did not stay as a ghost.
- *Balloon.* With Windows "Do not disturb" On, the balloon did not show at all (the Notification
Center said so); it was not in the notification list either. With "Do not disturb" Off (turned
off for the check and turned back On after), the balloon showed above the tray. Title:
`CineDen update available`. Body: `v0.0.0-b0 is available. Choose Update now in the lobby, or
get it from the releases page.` App name above the title: `tray-a0.exe` (the test build's file
name; the release build is `cineden-companion.exe`). Balloon icon: the blue `i` info badge
from `NIIF_INFO`. The balloon was still up when the companion was stopped, and it was gone
right after the stop. The console lines were the same as before.

- *Tooltip.* Seen later with the pointer resting on the companion icon in the overflow area
(the pointer moved there with a desktop scroll call, which also sends one wheel tick; the
flyout stayed open). The tooltip showed `CineDen companion 0.0.0-a0 - update v0.0.0-b0
available` over two lines. It was read both from a screenshot and as a tooltip window
(`PopupHost`) text.

**Not proved:** the removal before the update-install exit (`removeTrayIcon`) was not watched.
There is no click action to check.


## §28.110 — Preview republished with §28.108's "Update now" bundle (2026-12-28)

**Request:** republish the preview site with the current web build, so the live preview has the
"Update now" lobby flow from §28.108. Check that the live HTML names the new bundle, and log it.

**What was done.** The local build in `apps/web/dist` was unchanged since 2026-12-26 16:34
(`index-CMIUmZD-.js`, `viewer-BLoKS8BL.js`, `index-X7mZjmrd.css`; the §28.109 entry names the
same files) and no web or protocol source changed after it, so it was not rebuilt. `sites_deploy`
to the **preview** environment of site "CineDen M0 spike" (manifest `sites.manifest.json`,
receipt `republish-preview-20261228-001`, operation `0f8ec886-9b76-403f-81be-aebb44acdfd4`)
succeeded at 11:25:16 UTC. `sites_inspect` shows the preview published, `deployed_at`
2026-12-28T11:25:16.980Z. Production stays unpublished.

**Verified.**
- `GET /` answers 200 and its HTML names `/assets/index-CMIUmZD-.js`,
  `/assets/loopback-CYGtJCZW.js`, `/assets/viewer-BLoKS8BL.js` and `/assets/index-X7mZjmrd.css`.
  Before this deploy the live HTML named the old `assets/index-BITbl7wq.js`.
- `GET /assets/index-CMIUmZD-.js` answers 200 at 367,418 bytes, SHA-1
  `1b9cc2cae98ab68b510a3272c94decb61be5c328`, the same hash as the local file. The chunk
  contains the string "Update now" once.
- `GET /assets/index-BITbl7wq.js` (the old chunk) answers 404.

**Not verified:** the "Update now" button in a browser on the live preview. It needs a room and
a companion that offers a newer release (no such release exists yet, §21.2a), so only the served
HTML and chunk were read. Now released: §28.111 published `v0.0.0-m1`; the button was later
clicked against it on the preview origin (§28.114) and on the production origin (§28.115).


## §28.111 — First release with §28.108's code: companion build v0.0.0-m1 (2026-12-28)

**Request:** publish the first release with §28.108's code. Before the tag, show the tag name and
the assets that will be attached.

**Approved plan.** Tag `v0.0.0-m1`, release name "Companion build 0.0.0-m1 — one-click update",
not a prerelease (so `releases/latest` answers it). Two assets per §21.2a:
`cineden-companion-windows-amd64.exe` and `SHA256SUMS.txt`. The user approved the tag and the
assets before the tag was made.

**What was done.**
- `companion/main.go`: the `appVersion` default changed from `0.0.0-m0` to `0.0.0-m1`, so the
  released binary reports the same string as the tag (§21.2a). Commit `b1170b4`, pushed to `main`;
  it also carries the pending §28.110 `PLAN.md` entry.
- The Windows asset was built from `b1170b4` with
  `GOOS=windows GOARCH=amd64 go build -buildvcs=false` (Go 1.27.4). `SHA256SUMS.txt` holds the
  `sha256sum` line for it. A second build to another folder gave the same SHA-256.
- Tag `v0.0.0-m1` (annotated, object `869c535`) points at `b1170b4`; the tag is pushed.
- GitHub release `500794133` is published at
  `https://github.com/KanishJain0/CineDen/releases/tag/v0.0.0-m1`. Assets:
  `cineden-companion-windows-amd64.exe` (10,993,152 bytes, SHA-256
  `7031316fc92cf11eb87d7c3b5ade9c2aef8ef6edd41dc139c9c5f0e4ec33587d`) and `SHA256SUMS.txt`
  (102 bytes).

**Checks.**
- Before the commit: `gofmt -l .` clean, `go vet ./...` and `go test -count=1 ./...` exit 0.
- Public `GET /releases/latest` (no auth) answers `tag_name: v0.0.0-m1`, `prerelease: false`,
  `draft: false`, with both assets and their download URLs.
- Both assets downloaded from the public URLs: the sizes match, and `sha256sum` of the downloaded
  exe equals the line in `SHA256SUMS.txt` and the local build
  (`7031316fc92cf11eb87d7c3b5ade9c2aef8ef6edd41dc139c9c5f0e4ec33587d`).
- Real network, real release: the released binary (`0.0.0-m1`) run with a file for 7 s printed
  `update    : up to date (0.0.0-m1)`. A test build with
  `-ldflags "-X main.appVersion=0.0.0-a0"` printed
  `update    : v0.0.0-m1 is available — choose Update now in the site's lobby`, its releases-page
  link, and `tray      : notification shown for v0.0.0-m1`.

**Not proved at release time:** "Update now" clicked in a browser against the real release
(downloads this asset, replaces the installed copy, restarts), and the Windows "unknown
publisher" prompt from this release. Test steps and the still-unverified list: §28.113. Later
done against this release on the preview origin: §28.114 (no publisher prompt appeared).


## §28.112 — Production site published with the same bundle as preview (2026-12-28)

**Request:** publish the production site with the current web build, the same bundle the preview
serves, check that the live HTML names the current bundle, and log it.

**What was done.** The site "CineDen M0 spike" (id `d84b8b58-7d3f-40b2-bb30-30e3e0401545`)
had a production environment that was never deployed (env id
`48e40d0d-755d-4f93-b1e6-d0ece8c23025`, `deployed_at: null`, `published: false`). `sites deploy`
to **production** from `sites.manifest.json` (receipt `publish-production-20261228-001`, operation
`767d45dd-3e7d-4f04-a2a6-d8e086e21c1e`) succeeded at 11:56:22 UTC with result URL
`https://cineden-m0-spike-nle2u2.freebuff.site`. Same local `apps/web/dist` as the preview deploy
in §28.110 (`index-CMIUmZD-.js`), not rebuilt. `sites inspect` shows production `published: true`,
`deployed_at` 2026-12-28T11:56:22.310Z. Preview is unchanged and still published.

**Verified.**
- `GET https://cineden-m0-spike-nle2u2.freebuff.site/` answers 200 (751 bytes); its HTML names
  `/assets/index-CMIUmZD-.js`, `/assets/loopback-CYGtJCZW.js`, `/assets/viewer-BLoKS8BL.js` and
  `/assets/index-X7mZjmrd.css`.
- `GET /assets/index-CMIUmZD-.js` answers 200 at 367,418 bytes, SHA-256
  `73a2782ac4e309a3a10ad6a6f1f703dd455e0fdcd81fc1a923deb0908added6d` (SHA-1
  `1b9cc2cae98ab68b510a3272c94decb61be5c328`). That is the same hash as the preview chunk and the
  local `apps/web/dist/assets/index-CMIUmZD-.js`. The chunk contains "Update now" once.
- The other three referenced assets answer 200: `loopback-CYGtJCZW.js` 228,255 bytes,
  `viewer-BLoKS8BL.js` 34,064 bytes, `index-X7mZjmrd.css` 56,907 bytes.
- `GET /assets/index-BITbl7wq.js` (the old M0 chunk) answers 404.

**Not checked (at publish time):** the app's flows on the production origin in a browser (room
create/join, companion pairing with the production origin allowlisted, the lobby's "Update now"
against a real companion). Only the served HTML and assets were read. Later checked on the
production origin in a browser: §28.115 (room create, viewer join, companion pairing, "Update
now").


## §28.113 — Test steps for "Update now" against the real v0.0.0-m1 release; what is still unverified (2026-12-28)

**Request:** give the exact steps to test the one-click "Update now" from an older test build
against the real `v0.0.0-m1` release on the preview site, and note in PLAN.md what is still
unverified.

**What is still unverified.** These were written from the code and the earlier fake-release
runs (§28.108, `companion/install.go`, `companion/update.go`, `room.tsx`, `Lobby.tsx`,
`Ended.tsx`). None of them was run for this entry.

- "Update now" clicked in a browser against the real `v0.0.0-m1` release: the download of the
  published asset and `SHA256SUMS.txt` from GitHub, the SHA-256 match, the replace of the
  installed copy, and the restart of the new copy. Every §28.108 browser run used a fake release
  server on `127.0.0.1:18080` and a local build. The only real-release runs (§28.111) were the
  console check and the tray line.
- Whether Windows shows an "unknown publisher" or SmartScreen prompt for the unsigned release
  binary when the companion starts it.
- That the relaunched companion keeps serving after the console window that started the old
  build is closed. The installer hands its own console to the new copy, but this was not watched.
- The lobby "Update now" flow on the live preview origin and on the live production origin (both
  serve `index-CMIUmZD-.js`, §28.110, §28.112).
- The tray icon removal before the update-install exit (`removeTrayIcon`; §28.109 not proved).
- `v0.0.0-m0` cannot test this: it has no update check and no update route.

**Steps (cmd.exe, this machine).** The install folder
`C:\Users\kanis\AppData\Local\Programs\CineDen` does not exist yet and no companion is
running (checked 2026-12-28).

1. Build an old-version test build from the current source (it carries the update check and the
   installer; only the version string is old):

   ```
   cd C:\Users\kanis\Desktop\CineDen\companion
   go build -buildvcs=false -ldflags "-X main.appVersion=0.0.0-a0" -o "%TEMP%\cineden-test-a0.exe" .
   ```

2. Install that old test build as the per-user copy, then let it exit (no arguments, so it does
   not start):

   ```
   "%TEMP%\cineden-test-a0.exe" -install
   ```

   Expected line: `installed : C:\Users\kanis\AppData\Local\Programs\CineDen\cineden-companion.exe (0.0.0-a0)`.

3. Start the installed old copy against the preview origin, with a movie file:

   ```
   "%LOCALAPPDATA%\Programs\CineDen\cineden-companion.exe" -site https://cineden-m0-spike-nle2u2-preview.freebuff.site "C:\Users\kanis\Desktop\CineDen\Test Files\avengers-1080p-h264-8min.mp4"
   ```

   (The 3.11 GB `The.Avengers...mkv` works too; the 8-minute file is enough.)

   Expected console lines: `CineDen companion 0.0.0-a0`, the listening port, the file, the
   origins, the ranges, the `open      : https://cineden-m0-spike-nle2u2-preview.freebuff.site/#pair=…`
   link, the two spike links and the viewer link. Then, within about 5 seconds (the check runs
   once on launch):

   ```
   update    : v0.0.0-m1 is available — choose Update now in the site's lobby
             : https://github.com/KanishJain0/CineDen/releases
   tray      : notification shown for v0.0.0-m1
   ```

   If it prints `up to date (0.0.0-a0)` or `check failed: …` instead, stop here: the release
   did not answer as §21.2a expects, and there is nothing to click.

4. Open the printed `open      :` link in Chrome. If Chrome asks to allow local network
   access, allow it. Enter a name and create a room; the host lands in the lobby. Use the
   preview origin in step 3 (`-site`), not production: only origins given to `-site` are allowed
   by the companion.

   Expected lobby line (bottom of the lobby): `Update available: companion v0.0.0-m1. Update now
   or Get it`, with `Update now` a button and `Get it` a link to the releases page.

   Optional: open the invite link in a second Chrome window and join as a viewer. A viewer never
   shows the update line.

5. Click `Update now`. Expected, in this order:

   - Lobby line: `Installing companion v0.0.0-m1. The room closes while it restarts.`
   - Console: `update    : cineden-companion-windows-amd64.exe, SHA-256 matches SHA256SUMS.txt; installing v0.0.0-m1`.
   - Console: the downloaded copy installs itself —
     `installed : C:\Users\kanis\AppData\Local\Programs\CineDen\cineden-companion.exe (0.0.0-m1)`
     and `restarted : C:\Users\kanis\AppData\Local\Programs\CineDen\cineden-companion.exe`.
     Windows may ask about the unsigned file here; no prompt was seen yet.
   - The same console then shows the new copy: `CineDen companion 0.0.0-m1`, a new port and new
     pairing links, and `update    : up to date (0.0.0-m1)`.
   - Host page: `Companion update installing. Open the new link in the companion window to make
     a room.` A seated viewer sees `<host name> closed the room to install a companion update.`

6. Check the installed copy is the release binary. In a new cmd window:

   ```
   certutil -hashfile "%LOCALAPPDATA%\Programs\CineDen\cineden-companion.exe" SHA256
   dir "%TEMP%\cineden-update-*"
   ```

   Expected hash: `7031316fc92cf11eb87d7c3b5ade9c2aef8ef6edd41dc139c9c5f0e4ec33587d`, the
   `v0.0.0-m1` asset (§28.111). The `cineden-update-*` temp folder stays, because Windows cannot
   delete the running file; remove it by hand later. Open the new `open      :` link and create a
   room again to check the new copy serves the same movie.

7. Clean up after the check: close the companion window, delete
   `%LOCALAPPDATA%\Programs\CineDen\cineden-companion.exe` and its folder (this was only a test
   install), and delete `%TEMP%\cineden-update-*` and `%TEMP%\cineden-test-a0.exe`.

**If a step differs.**

- Lobby shows `Another copy of the companion is still running. Close it first.`: a second copy
  of the installed exe is running. Close it and click `Update now` again. The console also prints
  the 409 reason (`another copy of the companion is still running`).
- Lobby shows `The update did not install.`: the console has `update    : install stopped: <reason>`
  (for example a download error or a checksum mismatch). The old companion keeps serving; nothing
  changed on disk.
- The console check line belongs to the installed copy's own launch. The `0.0.0-m0` file in
  `Desktop\companion app\` cannot be used for this test.

When the test passes, mark §23 M3's "one install from a published release" as done and update
§28.111's not-proved list with what was seen. If it fails, log the console and lobby lines here.
Run on 2026-12-28: it passed (§28.114). The remaining list items were run in §28.116.


## §28.114 — "Update now" clicked against the real v0.0.0-m1 release: passed (2026-12-28)

**Request:** perform the one-click update check from §28.113 on this machine, against the real
`v0.0.0-m1` release on the preview origin.

**What was done.** The §28.113 steps were run as written: built a `0.0.0-a0` test build from the
current source (`41ed8f4`) with `go build -buildvcs=false -ldflags "-X main.appVersion=0.0.0-a0"`,
installed it with `-install`, started the installed copy with
`-site https://cineden-m0-spike-nle2u2-preview.freebuff.site` and
`Test Files\avengers-1080p-h264-8min.mp4` from a cmd window whose output went to a log file, then
opened the printed `open` link in Chrome (temporary profile, fresh window). The name dialog was
answered `test`, `Create room` was clicked, and the host landed in room `AB4ASQ`.

**Seen, in order.**
- Start of the old copy: `CineDen companion 0.0.0-a0`, port 61651, the preview origin, and the
  launch check printed `update    : v0.0.0-m1 is available — choose Update now in the site's lobby`,
  the releases link and `tray      : notification shown for v0.0.0-m1`.
- Lobby bottom: `Update available: companion v0.0.0-m1. Update now or Get it`, with `Get it`
  pointing at `https://github.com/KanishJain0/CineDen/releases`.
- After the click on `Update now`: lobby changed to `Installing companion v0.0.0-m1. The room
  closes while it restarts.`
- Console: `update    : downloaded cineden-companion-windows-amd64.exe, SHA-256 matches
  SHA256SUMS.txt; installing v0.0.0-m1`, then
  `installed : C:\Users\kanis\AppData\Local\Programs\CineDen\cineden-companion.exe (0.0.0-m1)`, then
  `restarted : C:\Users\kanis\AppData\Local\Programs\CineDen\cineden-companion.exe`.
- The same console then showed the new copy: `CineDen companion 0.0.0-m1`, port 57650, the same
  file and origin, new pairing links, and `update    : up to date (0.0.0-m1)`.
- No Windows "unknown publisher" or SmartScreen prompt appeared at any point.
- Host page: `Companion update installing. Open the new link in the companion window to make a
  room.`
- Installed copy after the update: 10,993,152 bytes, `certutil -hashfile … SHA256` =
  `7031316fc92cf11eb87d7c3b5ade9c2aef8ef6edd41dc139c9c5f0e4ec33587d`, the `v0.0.0-m1` asset.
- `%TEMP%\cineden-update-497356302\cineden-companion-windows-amd64.exe` (10,993,152 bytes) stayed
  after the install, as §28.113 predicted.
- New copy answers: `/health` gives `{"ok":true,"version":"0.0.0-m1","protocol":1,
  "platform":"windows/amd64"}`; `/s/<token>/stat` returns the same movie and size; the first
  range `0-1048575` hashes to the witness `1d4067…0431`. Old port 61651 answers nothing.
- Cleanup: the companion, the cmd window, Chrome and the temp Chrome profile were stopped or
  deleted; `%LOCALAPPDATA%\Programs\CineDen`, `%TEMP%\cineden-update-*` and
  `%TEMP%\cineden-test-a0.exe` are gone.

**Note.** An accessibility (UIA) invoke on `Update now` while the button sat below the fold did
nothing; after scrolling it into view, a normal mouse click worked and the flow ran.

**Not seen in this run.** The viewer line (`<host name> closed the room to install a companion
update.`) — no viewer joined; creating a new room from the new `open` link in the browser — the
new copy's serving was checked with HTTP requests only; the tray-icon removal before the
update-install exit; the flow on the production origin; serving after the console window that
started the old copy is closed (the console was still open, at a pause prompt, during the
whole run). The viewer line and the production origin were checked in §28.115; the tray-icon
removal and the closed-console case in §28.116.


## §28.115 — "Update now" on the production origin with a viewer joined: passed (2026-12-28)

**Request:** run the "Update now" check again from a `0.0.0-a0` test build, this time against the
production origin, with a viewer joined in a second browser window. Log whether the viewer line
shows and whether the production origin works.

**What was done.** Same as §28.114, with `-site https://cineden-m0-spike-nle2u2.freebuff.site`
(production) in place of the preview origin. Fresh `0.0.0-a0` build from the current source
(`c67066b`), installed with `-install`, started with the movie file from a cmd window writing to a
log. Host: Chrome with its own temporary profile, the printed `open` link, `Create room` → room
`3ZYFKP` (host name `test`). Viewer: a second Chrome window with a different temporary profile,
the join link `https://cineden-m0-spike-nle2u2.freebuff.site/join/3ZYFKP`, name answered
`test 2Sam`, `Continue`; the viewer landed in the lobby and the host chat showed
`test 2Sam joined.`

**Seen, in order.**
- The production origin worked from the landing page through the lobby: the companion paired
  with it (`origins   : https://cineden-m0-spike-nle2u2.freebuff.site`), `/new` showed
  `Connected · serving`, room `3ZYFKP` opened, the viewer joined, and the host lobby showed
  `Update available: companion v0.0.0-m1. Update now or Get it`. The viewer lobby did not show
  the update line.
- After the host clicked `Update now`: host lobby changed to `Installing companion v0.0.0-m1.
  The room closes while it restarts.`
- Viewer window changed to the ended screen with `test closed the room to install a companion
  update.` — the viewer line shows, with the host's name.
- Host window changed to `Companion update installing. Open the new link in the companion window
  to make a room.`
- Console: `update    : downloaded cineden-companion-windows-amd64.exe, SHA-256 matches
  SHA256SUMS.txt; installing v0.0.0-m1`, `installed : …cineden-companion.exe (0.0.0-m1)`,
  `restarted : …cineden-companion.exe`, then the new copy `CineDen companion 0.0.0-m1`, port
  59825, production origin, new pair links, and `update    : up to date (0.0.0-m1)`.
- No Windows "unknown publisher" or SmartScreen prompt appeared.
- Installed copy 10,993,152 bytes, SHA-256
  `7031316fc92cf11eb87d7c3b5ade9c2aef8ef6edd41dc139c9c5f0e4ec33587d` = the `v0.0.0-m1` asset.
  `%TEMP%\cineden-update-3546517319\cineden-companion-windows-amd64.exe` stayed.
- New copy `/health`: `{"ok":true,"version":"0.0.0-m1","protocol":1,"platform":"windows/amd64"}`;
  `/s/<token>/stat` gives the same movie and size; the first range hashes to witness
  `1d4067…0431`; old port 51951 answers nothing.
- Cleanup: stopped the companion, the cmd window and both Chrome windows; deleted
  `%LOCALAPPDATA%\Programs\CineDen`, `%TEMP%\cineden-update-*`, `%TEMP%\cineden-test-a0.exe` and
  the temporary Chrome profiles.

**Not seen in this run.** Creating a room from the new `open` link in the browser (the new copy's
serving was checked with HTTP requests only); the tray-icon removal before the update-install
exit; serving after the console window that started the old copy is closed (the console was still
open, at a pause prompt, during the run). The tray-icon removal and the closed-console case were
checked in §28.116.


## §28.116 — Remaining §28.113 checks: tray icon gone after update; companion stops when the console window closes (2026-12-28)

**Request:** run the remaining unverified update check from the §28.113 list: start a `0.0.0-a0`
test build from a console window, click `Update now`, then close the original console window and
check that the relaunched companion keeps serving. Also check whether the tray icon is gone after
the update. Log the result.

**What was done.** Fresh `0.0.0-a0` build from the current source (`2794d9e`), installed with
`-install`. The installed copy was started with
`-site https://cineden-m0-spike-nle2u2-preview.freebuff.site` and the movie file from a visible
Windows Terminal window running a `.cmd` file (no output redirect this time). Host: Chrome in a
fresh temporary profile with the printed `open` link, `Create room` → room `PHH9E9` (host
`Host`); the Chrome "Access other apps and services on this device" prompt was answered `Allow`.
Before the click, the taskbar hidden-icons flyout was opened and its accessibility tree listed 9
icons, the first `CineDen companion 0.0.0-a0 - update v0.0.0-m1 available`. After the update, the
flyout was opened again and listed 8 icons: the CineDen button was gone.

**Seen, in order.**
- Console of the old copy: `CineDen companion 0.0.0-a0`, port 59162, preview origin,
  `update    : v0.0.0-m1 is available — choose Update now in the site's lobby` and
  `tray      : notification shown for v0.0.0-m1`.
- Lobby: `Update available: companion v0.0.0-m1. Update now or Get it`.
- After the click: lobby `Installing companion v0.0.0-m1. The room closes while it restarts.`;
  console `update    : downloaded cineden-companion-windows-amd64.exe, SHA-256 matches
  SHA256SUMS.txt; installing v0.0.0-m1`, `installed : … (0.0.0-m1)`, `restarted : …`, then the
  new copy `CineDen companion 0.0.0-m1`, port 53756, preview origin, new pair link
  (`pair=53756.99386de0458517f8553ec558b2da7544`), `update    : up to date (0.0.0-m1)`.
- Host page: `Companion update installing. Open the new link in the companion window to make a
  room.`
- Installed copy SHA-256 `7031316f…3587d` = the `v0.0.0-m1` asset. No Windows "unknown publisher"
  or SmartScreen prompt appeared.
- **Tray icon after the update: gone.** The hidden-icons flyout listed 9 buttons before the
  update (including `CineDen companion 0.0.0-a0 - update v0.0.0-m1 available`) and 8 after it;
  the CineDen button was the one removed. The new `0.0.0-m1` copy is up to date, so it adds no
  icon of its own.
- **Before closing the console window:** the new copy answered
  `{"ok":true,"version":"0.0.0-m1","protocol":1,"platform":"windows/amd64"}` on port 53756,
  and the first range hashed to the witness `1d4067…0431`.
- **After closing the console window:** no `cineden-companion.exe` process is in `tasklist`, and
  port 53756 refuses connections (`curl` exit 7). **The relaunched companion does NOT keep serving
  when the console window that started the old copy is closed.** Windows ends processes attached
  to a console when that console window closes; the installer hands that console to the new copy,
  so the new copy is attached to the same window.

**Result.** Tray-icon removal: passed. Serving after the console window is closed: failed. This
is an open gap in §21.2.3's "restarts" behavior for a user who closes the companion console
window after the update; no source change was made in this run. The gap was fixed and checked in
§28.117.

**Cleanup:** Chrome, its temporary profile, `%LOCALAPPDATA%\Programs\CineDen`,
`%TEMP%\cineden-update-*`, `%TEMP%\cineden-test-a0.exe` and the `.cmd` file were stopped or
deleted.


## §28.117 — Fix the console-close gap: the relaunched companion keeps serving (2026-12-29)

**Request:** fix the console-close gap found in §28.116: make the relaunched companion keep
serving after the console window closes, test it, and log the result.

**Change.** On Windows, the `-install` copy now starts the relaunched companion with
`DETACHED_PROCESS` (`companion/detach_windows.go`), so the new copy is not attached to the
console window that ran the old companion. A detached copy has no console, and the first check
showed it wrote no lines at all, so the companion now calls `ownConsoleIfDetached()` at start
(`companion/main.go`): when it has no console window, it allocates one and points its standard
streams at it. The new copy therefore shows its own console window with the new pairing links,
and closing the old window does not end it. Non-Windows builds use no-op stand-ins
(`companion/detach_other.go`).

**Why a local release server.** The update installer is the downloaded release asset. The
published `v0.0.0-m1` asset was built before this fix, so an `Update now` against it still
relaunches attached (seen in the first retest: the new copy died with the console window, as in
§28.116). The fix takes effect when a release that contains it is installed. For this run a
local HTTP server on `127.0.0.1:8765` served a release named `v0.0.0-m3` whose asset was a fresh
build of the current source, its `SHA256SUMS.txt` (`96a1e090…6bfc3`), and a `latest` JSON; a
`0.0.0-a0` test build of the same source was pointed at it with `-ldflags -X
main.releasesLatestURL=http://127.0.0.1:8765/latest`.

**What was done.** Built `0.0.0-a0` from the current source, installed it, started the installed
copy with `-site https://cineden-m0-spike-nle2u2-preview.freebuff.site` and the movie file from
a visible Windows Terminal window running a `.cmd` file. Host: Chrome in the temporary profile,
the printed `open` link, `Start a movie night` → name `Host` → `Create room` → room `W8T3DK`.
The lobby showed `Update available: companion v0.0.0-m3. Update now or Get it`; `Update now`
was clicked with a foreground mouse click.

**Seen, in order.**
- Old console: `CineDen companion 0.0.0-a0`, port 56190, `update    : v0.0.0-m3 is available`,
  `tray      : notification shown for v0.0.0-m3`, then `update    : downloaded
  cineden-companion-windows-amd64.exe, SHA-256 matches SHA256SUMS.txt; installing v0.0.0-m3`,
  `installed : …cineden-companion.exe (0.0.0-m3)`, `restarted : …`.
- A new Windows Terminal window opened for the new copy, titled with the installed path, and
  showed `CineDen companion 0.0.0-m3`, `listening : http://127.0.0.1:58421`, the preview origin,
  the movie, the new `open` link (`pair=58421.c604e408…fcb07`) and `update    : up to date
  (0.0.0-m3)`. The old window still shows the install lines and then the idle `cmd` prompt.
- Host page: `Companion update installing. Open the new link in the companion window to make a
  room.`
- Installed copy file hash `96a1e090…6bfc3` equals the served `v0.0.0-m3` asset.
- New copy before the close: `/health` → `{"ok":true,"version":"0.0.0-m3","protocol":1,
  "platform":"windows/amd64"}` on port 58421; `/s/<token>/stat` gives the same movie and size
  133051277; range `0-1048575` hashes to the witness `1d4067…0431`. Old port 56190 refuses
  (curl exit 7). `tasklist` shows one `cineden-companion.exe` (pid 28004).
- Old console window closed with its title-bar `Close` button (the `cmd` window of pid 1660).
  The companion window stayed open (`WindowsTerminal.exe` window list: only the installed path
  window remains).
- After the close: `cineden-companion.exe` pid 28004 is still in `tasklist`; `/health`,
  `/s/<token>/stat` and range `0-1048575` hash `1d4067…0431` still answer on port 58421; old
  port 56190 still refuses. **The relaunched companion keeps serving after the original console
  window is closed.**

**Result.** Passed, against the local release server build that contains the fix. The published
`v0.0.0-m1` release still has the old behavior; the next release built from this source carries
the fix. A detached build without `ownConsoleIfDetached()` was also tried: the process survived
the console close and answered `/health`, but printed no console lines, which is why the own
console window was added.

**Not seen in this run.** Early check with the real `v0.0.0-m1` release (showed that release
still relaunches attached); the tray-icon removal (unchanged code, checked in §28.116); a test on
the production origin; creating a room from the new `open` link after the close (checked the new
copy's serving with HTTP requests only).

**Cleanup:** stopped the companion and the test Chrome (profile `cineden-chrome-host`), stopped
the local release server, deleted `%LOCALAPPDATA%\Programs\CineDen`, `%TEMP%\cineden-rel`,
`%TEMP%\cineden-update-*`, `%TEMP%\cineden-test-a0.exe`, the `.cmd` file, the PowerShell helper
and the temporary Chrome profile; verified none remain.


## §28.118 — Release v0.0.0-m2: companion build with the §28.117 console-close fix (2026-12-29)

**Request:** build and publish the next companion release from current `main` so the §28.117
console-close fix reaches users, then record it in `PLAN.md` §21.2a and §27.

**What was done.**
- `companion/main.go`: the `appVersion` default changed from `0.0.0-m1` to `0.0.0-m2`, so the
  released binary reports the same string as the tag (§21.2a). Commit `381f6ea`, pushed to `main`.
- Before the commit: `gofmt -l .` clean, `go vet ./...`, `go test -count=1 ./...` (`ok
  cineden/companion`), `GOOS=linux go vet ./...` exit 0.
- The Windows asset was built from `381f6ea` with
  `GOOS=windows GOARCH=amd64 go build -buildvcs=false` (Go 1.27.4), output
  `cineden-companion-windows-amd64.exe` (10,994,688 bytes). `SHA256SUMS.txt` holds the
  `sha256sum` line for it. A second build to another folder gave the same SHA-256
  `9058766cfd8813fb5d20e76940984e724b7685337ff8d8c092d3ef5fe99a9fb4`.
- Tag `v0.0.0-m2` (annotated, object `b05c4e9`) points at `381f6ea`; the tag is pushed.
- GitHub release `502216409` is published at
  `https://github.com/KanishJain0/CineDen/releases/tag/v0.0.0-m2`, name **Companion build
  0.0.0-m2 — console-close fix**, not a prerelease, not a draft. Assets:
  `cineden-companion-windows-amd64.exe` (10,994,688 bytes) and `SHA256SUMS.txt` (102 bytes).

**Checks.**
- Unauthenticated `GET /releases/latest` answers `tag_name: v0.0.0-m2`, `prerelease: false`,
  `draft: false`, with both assets and their download URLs. (The first public call a few seconds
  after upload still answered `v0.0.0-m1`; the next call answered `v0.0.0-m2`.)
- Both assets downloaded from the public URLs: sizes match, and `sha256sum -c SHA256SUMS.txt`
  says OK; the downloaded exe hash `9058766cfd8813fb5d20e76940984e724b7685337ff8d8c092d3ef5fe99a9fb4`
  equals the local build.
- Real network, real release: the released binary (`0.0.0-m2`) run for 8 s with
  `Test Files/avengers-1080p-h264-8min.mp4` printed `CineDen companion 0.0.0-m2`, the range
  witnesses (`1d4067…0431` for `0-1048575`) and `update    : up to date (0.0.0-m2)`. A test build
  with `-ldflags "-X main.appVersion=0.0.0-a0"` printed
  `update    : v0.0.0-m2 is available — choose Update now in the site's lobby`,
  `tray      : notification shown for v0.0.0-m2`, and its releases-page link.

**Not seen in this run.** An `Update now` click in a browser against the `v0.0.0-m2` release
(the fix was tested in §28.117 against a fresh build served by a local release server, not this
asset), and the Windows "unknown publisher" prompt for this asset. These need the browser flow
from §28.113 again, now against `v0.0.0-m2` on the preview or production origin. The `Update now`
click against `v0.0.0-m2` was run on 2026-12-31 (§28.128); the Windows "unknown publisher"
prompt for this asset is still not seen.

**Cleanup:** deleted `%TEMP%\cineden-release-m2`, `%TEMP%\cineden-release-verify2`,
`%TEMP%\cineden-release-created.json` and `%TEMP%\cineden-release-dir.txt`.


## §28.119 — §21.4 compatibility contract: MIN_APP_PROTOCOL, app-outdated and protocol-mismatch (2026-12-29)

**Request:** implement §21.4's compatibility contract: add `MIN_APP_PROTOCOL` and fire
`app-outdated` for an old companion, and make peers end a pair with `protocol-mismatch` when
their protocol versions differ.

**What was done.**
- `packages/protocol/src/constants.ts`: `MIN_APP_PROTOCOL = 1` beside `PROTOCOL_VERSION`.
- `apps/web/src/engine/pair.ts`: `isAppOutdated(protocol)` — true when the companion's `/health`
  protocol is a number below `MIN_APP_PROTOCOL`.
- `apps/web/src/pages/new.tsx`: the companion check reads `/health` before `/stat`. A protocol
  below the minimum sets `outdated`: the page shows "Your companion app is out of date. Update it
  to continue." with the "Get it" link to the releases page, and "Create room" stays disabled.
- `apps/web/src/pages/room.tsx`: the host's room-page `/health` check shows the same sentence,
  the "Get it" link and "Back to start" in place of the room.
- `apps/web/src/engine/host.ts`: a viewer `hello` with `protocol !== PROTOCOL_VERSION` makes the
  host drop that peer and sets its status to `protocol-mismatch`; frames from a closed peer are
  ignored.
- `apps/web/src/engine/viewer.ts`: a host `hello` with `protocol !== PROTOCOL_VERSION` sets
  status `protocol-mismatch`, closes that pair and stops reconnecting; later frames are ignored.
  The host sends `stat` right behind `hello`, and before this guard that `stat` overwrote the
  mismatch state (seen in the first run of the `host` mode below).
- `apps/web/src/components/cineden/Watching.tsx`: host or viewer status `protocol-mismatch` shows
  "One of you needs to refresh the page." over the stage.
- `scripts/evidence/21.4-compat.mjs`: rerunnable checks, modes `outdated`, `viewer`, `host`,
  `match`.

**Checks.** `npm run typecheck` exit 0. Evidence on 2026-12-29 with `npm run dev` on
`http://127.0.0.1:5173`, `npm run room` (workerd on `127.0.0.1:8787`), and a companion built from
the current source (`0.0.0-m2`) started with `-site http://127.0.0.1:5173` and
`Test Files/avengers-1080p-h264-8min.mp4`:
- `outdated` (a loopback stand-in companion answering `/health` with `protocol: 0`): **6/6**.
  `/new` showed the sentence, no "Connected · serving", a "Get it" link to
  `https://github.com/KanishJain0/CineDen/releases`, and "Create room" disabled; a host opening
  `/room/OLD234#pair=…&host=1` showed the same sentence and link.
- `viewer` (the viewer page's outgoing `hello` patched to `protocol: 999`): **8/8**. The host
  showed "One of you needs to refresh the page." and still showed it 4 s later; the unpatched
  viewer did not show it.
- `host` (the host page's outgoing `hello` patched to `protocol: 999`): **8/8** after the guard
  fix. The viewer showed the sentence and still showed it 4 s later; the unpatched host did not
  show it. First run: 6/8 — the viewer showed "Waiting for the host's connection check" because
  the host's `stat` frame arrived after the mismatched `hello` and overwrote the state.
- `match` (no patch, both protocol 1): **7/7**. The viewer received the movie's `/media/…`
  source, and neither side showed the mismatch sentence.

**Not checked in this run.** A real old companion binary: `outdated` used a loopback stand-in
for `/health` and `/stat`; the two mismatch modes used a page-level patch of the outgoing `hello`
rather than a second build with another protocol number. Neither change was tried on the deployed
sites (only `npm run dev`). The room service's protocol fields and the site's error copy
(`packages/protocol`, §20.1) were not changed. §21.4's one-release backward-compatibility rule
for the room protocol is a deployment rule and has no code here.

**Cleanup:** stopped the dev server, the room service and the companion (all child processes on
ports 5173 and 8787 killed), deleted `%TEMP%\cineden-companion-test.exe`,
`%TEMP%\cineden-compat-companion.log` and the temporary Chrome profiles.


## §28.120 — §21.3 mid-session notice: "New version ready" without a reload during playback (2026-12-29)

**Request:** implement §21.3's mid-session notice: when a newer site build exists, show a
discreet "New version ready" notice that applies after the room ends, and never reload the page
during playback.

**What was done.**
- `apps/web/src/lib/newVersion.ts`: `useNewVersion()` watches for a newer site build while a room
  is open. It fetches the site's `index.html` (`cache: 'no-store'`) on mount, every 30 s and when
  the tab becomes visible, extracts the entry module URL (`script[type="module"][src]`) and
  compares it with the document's own entry URL. A Vite build names its entry
  `assets/index-<hash>.js`, so a new deploy changes that URL. Fetch errors are ignored.
- `apps/web/src/components/cineden/NewVersionNotice.tsx`: a small `role="status"` pill with the
  text "New version ready".
- `apps/web/src/pages/room.tsx`: the room session runs `useNewVersion()`; when a newer build is
  ready, the leave action (Leave, Back to start) does `window.location.assign('/')` instead of a
  client-side navigation, so the new build loads once the room ends. Nothing reloads while the
  room is open.
- `apps/web/src/components/cineden/Lobby.tsx`, `Watching.tsx`, `Ended.tsx`: show the notice in
  the lobby header, in the player header, and on the ended screen.
- `scripts/evidence/21.3-mid-session.mjs`: rerunnable checks, modes `ready` and `none`.

**Checks.** `npm run typecheck` exit 0. Evidence on 2026-12-29 with `npm run dev` on
`http://127.0.0.1:5173`, `npm run room` (workerd on `127.0.0.1:8787`), and a companion built from
the current source started with `-site http://127.0.0.1:5173` and
`Test Files/avengers-1080p-h264-8min.mp4`. The newer build is simulated in the page by patching
`fetch('/')` to answer with an `index.html` whose entry is `/assets/index-NEWBUILD.js`:
- `ready`: **20/20**. The notice showed on host and viewer in the lobby and in the player; a probe
  global set before the room survived through 5 s of host playback (no reload during playback) and
  the host movie was still playing; after the host clicked Leave, the host landed on `/` in a
  fresh document (probe gone); the viewer's ended screen showed the notice, and its Back to start
  also loaded a fresh document.
- `none` (no patch, current build only): **19/19** after a script fix. No notice appeared in the
  lobby or player on either side; playback did not reload; Leave and Back to start stayed
  client-side moves (probe kept). The first run was 18/19 because the script's wait for the ended
  screen required the notice text even in `none` mode; the condition was fixed, not the app.

**Not checked in this run.** A real second deploy (the new build was a patched `/` response in
the same dev server, not two built bundles served one after the other); the deployed sites. The
fetched entry URL comparison for a built bundle is the same code path as the dev run, but the
hashed `/assets/index-<hash>.js` name was not served in a browser here. The host's movie-ended
path ends the room onto the same ended screen with the notice and Back to start, not clicked in
this run.

**Cleanup:** stopped the dev server, the room service and the companion (all child processes on
ports 5173 and 8787 killed), deleted `%TEMP%\cineden-companion-test.exe`,
`%TEMP%\cineden-newversion-companion.log` and the temporary Chrome profiles.


## §28.121 — §13.2 viewer-side pre-flight: each viewer measures its download and shows the same panels (2026-12-29)

**Request:** implement §13.2's viewer-side pre-flight half so a viewer also measures the connection
and shows the same refusal or slow-link panels as the host.

**What was done.**
- `packages/protocol`: `PROBE_ID = 0` is now exported from `packages/protocol` (`constants.ts`)
  and imported by host and viewer; `CtrlMessage` gets the additive
  `{ t: 'probe'; phase: 'start' | 'end'; bitrate?: number }` frame. `PROTOCOL_VERSION` does not
  move; an older viewer ignores the frame, and the probe bytes still have frame id 0.
- `apps/web/src/engine/host.ts`: `measure(bitrate)` sends `probe` start to every open peer before
  the random traffic and `probe` end with the movie bitrate right after the last probe byte is
  queued; the bitrate is read before the probe (§13.4). The low-water wait inside the probe is
  now bounded (`belowWater(..., 100)`), so a `bufferedamountlow` event that never fires cannot
  hang the pre-flight forever — the slow-link harness deadlocked there before this bound.
- `apps/web/src/engine/viewer.ts`: the `bulk` handler counts probe frames (id 0) instead of
  dropping them. `probe` start/end brackets the window; at end the viewer computes
  `mbps = bytes × 8 / elapsed` and judges with `judge(..., viewers: 1, bitrate, relay)`. The
  verdict is stored on `ViewerStatus.preflight` and exposed as `window.__cinedenViewerPreflight`
  for evidence. A probe that ends before the host's relay state is known is judged again when the
  `relay` frame arrives, so §13.6's refusal can still apply. `ViewerStatus.hostPlaying` now
  reports the host's transport state (set by play/pause/sync).
- `apps/web/src/components/cineden/Watching.tsx`: a viewer's `relay-short` shows the refusal
  panel; a viewer's `slow` shows the slow-link panel with the sentence and split numbers, Back to
  start, and no **Start anyway** (the host's choice). The host's play event clears the viewer's
  slow panel when the host chooses Start anyway. Viewer camera gating is unchanged (the viewer's
  pre-flight measures download, not its camera uplink).
- `scripts/evidence/13.2-viewer-preflight.mjs`: rerunnable checks, modes `slow` and `refused`.

**Checks.** `npm run typecheck` exit 0. Evidence on 2026-12-29 with `npm run dev` on
`http://127.0.0.1:5173`, `npm run room` (workerd on `127.0.0.1:8787`), and a companion built from
the current source with `-site http://127.0.0.1:5173` and `Test Files/avengers-1080p-h264-8min.mp4`:
- `13.2-viewer-preflight.mjs slow` (0.6 Mbit/s emulated host queue, the 16-preflight-slow
  stand-in): **20/20**. Host verdict `slow` at 0.600 Mbps; viewer verdict `slow` at 1.305 Mbps
  (the receiver's 3 s window includes the in-flight tail, so it reads higher than the sender's
  figure, still under the 2.22 Mbps need). The viewer panel showed "This needs about 2.2 Mbps.
  The connection is giving 1.3. Playback will keep stopping." and the split line, had Back to
  start and no Start anyway, and stayed paused at 0:00. After the host clicked Start anyway, the
  viewer panel cleared and the movie played (currentTime 1.4 s).
- `13.2-viewer-preflight.mjs refused` (forced relay with a 20 MB allowance, the 15-preflight
  stand-in): **18/18**. Host and viewer both judged `relay-short`; the viewer showed "The relay has
  about 1 minute of this file left. Playback stops at that limit, so it won't start." and the
  split line, had no Start anyway, never received the file (no source, paused) and the panel was
  still up 5 s later. During this work the first `slow` run was 15/20 because the viewer panel was
  cleared by `fileReady`: the host releases the bytes for a `slow` verdict, so that signal was
  wrong. The panel now clears on the host's play event instead, and the check asserts the viewer
  stays paused at 0:00 behind the panel rather than having no source.
- Regressions run on the same servers: `16-preflight-slow.mjs` **24/24** (after the bounded wait;
  before it, both it and the new slow run hung at the probe), `15-preflight.mjs` **21/21**.

**Not checked in this run.** Early run with no emulation: both ends measured ~22–23 Mbps and
judged `smooth` (host 21.72, viewer 22.45 Mbps), and the movie played — the normal path works,
but `smooth`/`tight` viewer verdicts show no panel by design. A real slow or asymmetric network
(one end slow, the other fast) was not available; both tests emulated the link or forced the
relay on loopback. The deployed sites serve no `probe` frame yet (unchanged until deployed), and
the older companion/site cross-version behaviour of the new additive frame was not run against a
build without it.

**Cleanup:** stopped the dev server, the room service and the companion (all child processes on
ports 5173 and 8787 killed), deleted `%TEMP%\cineden-companion-test.exe`,
`%TEMP%\cineden-viewer-preflight-companion.log`, `%TEMP%\debug-pf.mjs`, the PowerShell helper and
the temporary Chrome profiles.


## §28.122 — Fresh-eyes review of §21.3, §21.4, §13.2 and §28.117 (2026-12-29)

**Request:** review the uncommitted §21.3, §21.4 and §13.2 changes and the §28.117 change with
fresh eyes, fix what the review finds, check the PLAN.md entries against the code, then commit and
push.

**What the review found and fixed.**
- **§21.3 lost the companion pairing on the fresh landing.** Leaving a room while the "New version
  ready" notice showed did a full page load of `/`, which forgets the in-memory `#pair=…` pairing. The
  host's next `/new` then said the companion was not running. `apps/web/src/lib/pairing.ts` now
  filters the room-only `host=1` out of `launchFragment()` and adds `freshLanding()`, which puts
  the pairing fragment back in the URL (`/#pair=…`); `apps/web/src/pages/room.tsx` uses it for
  that fresh load, and `apps/web/src/pages/new.tsx` builds the room hash from the filtered
  fragment. `scripts/evidence/21.3-mid-session.mjs` gains a check for the kept fragment.
- **§21.4 one bad peer could block a working room.** A viewer with another protocol made the host
  drop it and set the room-wide status `protocol-mismatch`, which put "One of you needs to refresh
  the page." over the host even when another, matching viewer was still watching. The host now
  sets that status only when no other viewer remains in the room; the mismatched peer is still
  dropped, and its own page shows its own mismatch (in a real version difference both ends see the
  other number). The §21.4 note says this.
- **PLAN.md consistency.** §13's "Not verified" paragraph said §13.3's camera reservation is 0
  because §14.3 is unbuilt; the camera is built (§28.41), the pre-flight simply passes no
  `camera` to `judge`. §28.24's and §28.25's historical "viewer half not built" notes now point
  to §28.121 where it was built. §21.3's note mentions the kept pairing, §28.121's note says
  `PROBE_ID` is exported from `packages/protocol`.
- **§28.117 (already committed in `957511f`)**: the detached relaunch, `ownConsoleIfDetached()`
  and the PLAN record match the code and the observed run; nothing to change.

**Not changed, noted.** In the one-sided patched test for `viewer` mode the rejected viewer's own
`hello` check still matches the host's real `hello`, so that page retries with "host disconnected";
a real version difference makes both ends show the mismatch and stop. The multi-viewer mismatch
case was checked by reading and typecheck only, not run in a browser. (Run in a browser later,
§28.123.)

**Checks.** `npm run typecheck` exit 0. On 2026-12-29 with `npm run dev` (`127.0.0.1:5173`),
`npm run room` (`127.0.0.1:8787`) and a companion built from the current source (`0.0.0-m2`,
`-no-update-check -site http://127.0.0.1:5173`): `21.3-mid-session.mjs ready` **21/21** (the new
pairing-fragment check passed), `none` **19/19**; `21.4-compat.mjs host` **8/8**, `viewer`
**8/8**, `outdated` **6/6**. The §13.2 evidence (`13.2-viewer-preflight.mjs` slow 20/20, refused
18/18) was run before this review and not repeated; the review made no change to the probe
measurement or the viewer panel.

**Cleanup:** stopped the dev server, the room service and the companion (all child processes on
ports 5173 and 8787 killed), deleted `%TEMP%\cineden-review-companion.exe`,
`%TEMP%\cineden-review-companion.log`, `%TEMP%\cineden-review-vite.log`,
`%TEMP%\cineden-review-room.log`, the PowerShell helper and the temporary Chrome profiles.

## §28.123 — §21.4 multi-viewer protocol mismatch run in a browser (2026-12-29)

**What was run.** A new `multi` mode in `scripts/evidence/21.4-compat.mjs`: the host and a
matching viewer start the movie and both play; then a second viewer joins with its outgoing
`hello` rewritten to protocol 999. The script marks each page's RTCPeerConnection that carries
data channels (the movie pair; voice and camera seat pairs are separate) and records its state.

**Observed on 2026-12-29** (`npm run dev` on `127.0.0.1:5173`, `npm run room` on
`127.0.0.1:8787`, companion from `companion/bin/cineden-companion.exe`, `multi` mode):
**21/21 checks passed**.
- Host and matching viewer were playing before the bad viewer joined.
- Host movie pairs after the join: the matching viewer's pair stayed `connected`; the bad
  viewer's pairs were all `closed` (the host drops each one after its `hello`; the bad viewer's
  page retried with a new pair several times, and each retry was closed too).
- Neither the host nor the matching viewer showed "One of you needs to refresh the page."; the
  host advanced 14.6 s and the matching viewer 15.5 s over 15.0 s wall time, both still playing.
- The bad viewer got no movie: its video element stayed at readyState 0 with no buffered data
  and 0 decoded frames. Its page showed "Pat joined." in the room's chat, which is room presence
  and not the movie pair.

**Note.** The bad viewer in this test is the new viewer code with only its outgoing `hello`
changed, so it retries with "host disconnected"; a real old viewer also reads the host's `hello`
as a mismatch and stops retrying, as §28.122 notes. The test does not measure whether the host
sends any movie bytes to a bad viewer before the `hello` arrives (the `stat go` frame is sent on
ctrl open, before the host sees `hello`); not observed either way.

**Cleanup:** stopped the dev server, the room service and the companion (child processes on
ports 5173 and 8787 killed), deleted `%TEMP%\cineden-companion-multi.log` and the temporary
Chrome profiles.


## §28.124 — Production and preview sites deployed from current main (2026-12-29)

**Request:** deploy current `main` (`c110b8d`) to the production and preview sites, then confirm
the deployed build has the §21.3, §21.4, §13.2 and companion compatibility changes.

**What was done.** `VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build --workspace
@cineden/web` exit 0: `index-CPs-qlRr.js`, `viewer-B8j9G0Tb.js`, `loopback-CmH-wKuL.js`,
`index-X7mZjmrd.css`. The room service was not redeployed (its source last changed at `251b748`;
`packages/protocol` at `a831ae7` only adds the site-side constant and probe types, and the live
`/health` still answers `{"ok":true,"protocol":1}`).
- Preview: operation `a3101606-6ddc-4057-8937-8d9d94a856ca` (receipt
  `publish-preview-20261229-001`), succeeded; `sites inspect` shows `published: true`,
  `deployed_at` 2026-12-29T13:29:58.171Z, URL `https://cineden-m0-spike-nle2u2-preview.freebuff.site`.
- Production: operation `e50929d0-542b-412e-9edb-6b6baf677189` (receipt
  `publish-production-20261229-001`), succeeded; `sites inspect` shows `published: true`,
  `deployed_at` 2026-12-29T13:30:11.310Z, URL `https://cineden-m0-spike-nle2u2.freebuff.site`.

**Verified (HTTP only, both origins).** The HTML names the four files above. Each of the four
answers 200 and its SHA-256 equals the local `apps/web/dist` file (on preview the first plain
request of `viewer-B8j9G0Tb.js` answered 404; the next request answered 200 with the matching
hash). The old `index-CMIUmZD-.js` answers 404. The served `index-CPs-qlRr.js` contains "New
version ready" (§21.3), "One of you needs to refresh the page." (§21.4 mismatch) and "Your
companion app is out of date. Update it to continue." (§21.4 companion compatibility, the
`MIN_APP_PROTOCOL` check); the served `viewer-B8j9G0Tb.js` contains "This needs about" and
"The relay has about" (§13.2 viewer panels). `releases/latest` on GitHub answers `v0.0.0-m2`,
the companion build with the §28.117 fix (§28.118).

**Not checked.** The app's flows in a browser on the two live origins (room create/join, the
companion `/health` refusal against the live site, the viewer pre-flight panels). The earlier
browser evidence (§28.119–§28.123) ran on `npm run dev` only. (The production origin's room
create/join, companion connect and playback were checked later, §28.125; the preview origin and
the viewer pre-flight panels on a live origin were checked later, §28.126.)

**Cleanup:** stopped the dev server (child processes on port 5173 killed); the temporary curl
files were deleted.


## §28.125 — Production-origin browser check: room, viewer, companion and a playing movie (2026-12-29)

**Request:** run a browser check on the production site: create a room, join as a viewer,
confirm the companion connects and a movie plays, and log the result in PLAN.md.

**What was done.** Companion `companion/bin/cineden-companion.exe` started with
`-no-update-check -site https://cineden-m0-spike-nle2u2.freebuff.site` and
`Test Files/avengers-1080p-h264-8min.mp4`; the binary reports `CineDen companion 0.0.0-m0`
(it was not rebuilt after the §28.118 version bump) and protocol 1. A temporary script opened two
Chrome windows (the installed Chrome 159.0.8154.113, each with a fresh temporary profile) on the
production origin: host `/new#pair=…`, name `Alex`, `Create room` -> room `YNNKV8`; viewer
`/join/YNNKV8`, name `Sam`, `Continue`.

**Chrome's local-network permission — new since §28.115.** In Chrome 159 the production origin
asking `127.0.0.1` for the companion now needs Chrome's "local network access" permission. In the
`--app` window the test harness used before (§28.119–§28.124), that permission reads `denied`
and `fetch(http://127.0.0.1:<port>/health)` fails with `TypeError: Failed to fetch`. In a normal
Chrome window the permission reads `prompt`, and the site's `/new` check then waits unseen for
an answer (the page stays at "Checking for the companion app."; a plain loopback server is not
reached either). `Browser.setPermission` over DevTools set the permission to `granted`, but the
request still waited, so the check was run in normal windows with Chrome's own checks switched
off by command line: `--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessPermission`.
With those two features off, the request to the companion's `/health` answers in 25 ms. The same
feature pair on a plain loopback server gave the same result, so this is Chrome, not the app.
The dev origin `http://127.0.0.1:5173` is not affected (local to local).

**Observed on 2026-12-29, 14/14 checks passed** (production origin, local companion, room `YNNKV8`):
- `/new` showed `Connected · serving` with the file `avengers-1080p-h264-8min.mp4` and no
  "out of date" copy; `Create room` opened `/room/YNNKV8`.
- The viewer joined at `/room/YNNKV8`; the host saw `Sam settled in`.
- After `Start movie`, the host video played from
  `http://127.0.0.1:61940/s/…/file` and the viewer video played from
  `https://cineden-m0-spike-nle2u2.freebuff.site/media/spike-179863085447` (the site's media
  route for the WebRTC stream).
- Over 6.0 s the host advanced 6.9 s and the viewer 6.0 s, both still playing; neither showed
  "One of you needs to refresh the page.".
- Window text: host `Direct … 0:07 / 8:00 … Playing. … In sync with Sam.`; viewer `Direct …
  0:07 / 8:00 … Playing. … In sync with Alex.`.

**Not checked.** The real-user "Allow" answer to Chrome's local network prompt: no prompt was
clicked, so the default Chrome 159 flow on the production origin is unverified (the flow above
ran with the LNA checks off). Whether Chrome 159 would ask the question on every visit or once
under the Allow answer. §28.115 reported the production origin working without a prompt on
2026-12-28, so this browser gate appeared or changed since then (same Chrome version). Also not
checked: the preview origin (checked later, §28.126), and the companion's update check in this
run (`-no-update-check`).

**Cleanup:** stopped the companion and all Chrome windows; deleted the temporary scripts, the
companion log and the temporary Chrome profiles.


## §28.126 — Preview-origin browser check and the viewer pre-flight panels on a live origin (2026-12-30)

**Request:** check the preview origin and the viewer pre-flight panels on a live origin, if
possible without help; then commit the files.

**What was done.** Companion `companion/bin/cineden-companion.exe` started with
`-no-update-check -site https://cineden-m0-spike-nle2u2-preview.freebuff.site` and
`Test Files/avengers-1080p-h264-8min.mp4` (126.9 MB, loopback port 55284); the binary reports
`CineDen companion 0.0.0-m0` and protocol 1. Temporary scripts in `%TEMP%` opened two Chrome
159.0.8154.113 normal windows (each with a fresh temporary profile) on the preview origin, with
Chrome's local-network checks off by command line (the same Chrome gate as §28.125). One script
ran the §28.125 flow on the preview origin. The other was a copy of
`scripts/evidence/13.2-viewer-preflight.mjs` that imports the same temporary DevTools helper
(normal window plus `--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessPermission`);
its checks and its `slow`/`refused` stand-ins are unchanged. The repo's script and `cdp.mjs`
were not changed.

**Observed on 2026-12-30 on the preview origin, room `5JUTAF` — flow: 17/17 checks passed.**
- `/new` reached the companion (`Connected · serving`), showed `avengers-1080p-h264-8min.mp4` and
  no "out of date" copy; `Create room` opened `/room/5JUTAF`.
- The viewer joined at `/room/5JUTAF`; the host saw `Sam settled in`.
- After `Start movie`, the host video played from
  `http://127.0.0.1:55284/s/…/file` and the viewer video played from
  `https://cineden-m0-spike-nle2u2-preview.freebuff.site/media/spike-1798633143352`.
- Over 6.0 s the host advanced 6.1 s and the viewer 7.1 s, both still playing; neither showed
  "One of you needs to refresh the page.".
- Window text: host `Direct … 0:07 / 8:00 … Playing. … In sync with Sam.`; viewer `Direct …
  0:07 / 8:00 … Playing. … In sync with Alex.`.

**Observed on 2026-12-30 on the preview origin — viewer pre-flight `slow` mode, room `59EYPD`:
20/20 checks passed.** The host's data-channel queue was emulated at 0.6 Mbit/s (the §13.2
stand-in).
- Host verdict `slow` at 0.5996 Mbps; viewer verdict `slow` at 1.302 Mbps. Both judged one
  stream at the movie bitrate 2.217 Mbps, headroom below zero.
- The viewer showed the slow panel: `This needs about 2.2 Mbps. The connection is giving 1.3.
  Playback will keep stopping.`, with `movie 2.2 Mbps · voice 0.06 · connection 1.3 Mbps · 0 Mbps
  headroom`. No `Start anyway`; `Back to start` was present. The viewer video stayed paused at
  0:00 behind the panel.
- After the host clicked `Start anyway`, the viewer panel cleared and the viewer video played
  from `/media/spike-1798633169436`.

**Observed on 2026-12-30 on the preview origin — viewer pre-flight `refused` mode, room
`3285N9`: 18/18 checks passed.** Both pages were forced onto the relay with a 20 MB allowance
(the §15 stand-in); TURN came from the live room service and the room header read
`Relayed · 20 min left`.
- Host verdict `relay-short` (62.6 s of the file left); viewer verdict `relay-short` (72.2 s).
- The viewer showed the refusal panel: `The relay has about 1 minute of this file left. Playback
  stops at that limit, so it won't start.` No `Start anyway`; `Back to start` was present.
- The viewer video had no source (`src` null) and stayed paused; 5 s later it still had no source,
  and the refusal panel was still there.

**Not checked.** The viewer pre-flight panels on the production origin (they ran on the preview
origin only; run on 2026-12-31, §28.127); the default Chrome 159 local-network "Allow" prompt
(same as §28.125); a real slow connection (the slow link is emulated); the companion's update
check (`-no-update-check`).

**Cleanup:** stopped the companion and all test Chrome windows; deleted the temporary scripts,
the companion log and the temporary Chrome profiles. No test listener remained on ports
9241/9242/9245/9246.


## §28.127 — Viewer pre-flight slow and refused runs on the production origin (2026-12-31)

**Request:** run the viewer pre-flight slow and refused checks on the production origin, log the
result here, and commit the change without the Freebuff footer.

**What was done.** Companion `companion/bin/cineden-companion.exe` started with
`-no-update-check -site https://cineden-m0-spike-nle2u2.freebuff.site` and
`Test Files/avengers-1080p-h264-8min.mp4` (126.9 MB, loopback port 58788); the binary reports
`CineDen companion 0.0.0-m0` and protocol 1. The production site answered 200 and the room
service `/health` answered `{"ok":true,"protocol":1}`. Temporary copies of
`scripts/evidence/cdp.mjs` and `scripts/evidence/13.2-viewer-preflight.mjs` were placed in
`%TEMP%` and deleted afterwards. The copy of `cdp.mjs` opens a normal Chrome 159.0.8154.113 window
instead of an `--app` window, with Chrome's local-network checks off by command line (the same
Chrome gate as §28.125 and §28.126); the pre-flight script's checks and its `slow`/`refused`
stand-ins are unchanged. The repo's scripts were not changed.

**Observed on 2026-12-31 on the production origin — viewer pre-flight `slow` mode, room
`X4JFNF`: 20/20 checks passed.** The host's data-channel queue was emulated at 0.6 Mbit/s (the
§13.2 stand-in).
- Host verdict `slow` at 0.5997 Mbps; viewer verdict `slow` at 1.299 Mbps. Both judged one
  stream at the movie bitrate 2.217 Mbps, headroom below zero. The viewer read 1.299 Mbps against
  the 0.6 Mbps emulated link, the same gap the preview run showed (§28.126).
- The viewer showed the slow panel: `This needs about 2.2 Mbps. The connection is giving 1.3.
  Playback will keep stopping.`, with `movie 2.2 Mbps · voice 0.06 · connection 1.3 Mbps · 0 Mbps
  headroom`. No `Start anyway`; `Back to start` was present. The viewer video stayed paused at
  0:00 (`src` `/media/spike-1798711492635`).
- After the host clicked `Start anyway`, the viewer panel cleared and the viewer video played from
  `/media/spike-1798711492635` (current time 0.24 s at the check).

**Observed on 2026-12-31 on the production origin — viewer pre-flight `refused` mode, room
`4N2747`: 18/18 checks passed.** Both pages were forced onto the relay with a 20 MB allowance
(the §15 stand-in); TURN came from the live room service and the room header read
`Relayed · 20 min left`.
- Host verdict `relay-short` (53.2 s of the file left) at 12.7 Mbps; viewer verdict `relay-short`
  (72.2 s of the file left) at 12.1 Mbps.
- The viewer showed the refusal panel: `The relay has about 1 minute of this file left. Playback
  stops at that limit, so it won't start.` No `Start anyway`; `Back to start` was present.
- The viewer video had no source (`src` null) and stayed paused; 5 s later it still had no source,
  and the refusal panel was still there.

**Not checked.** The default Chrome 159 local-network "Allow" prompt (the runs above used Chrome's
checks off, same as §28.125); a real slow connection (the slow link is emulated); the companion's
update check (`-no-update-check`). The relay allowance and capacity are still the emulated
stand-ins of the script, not a real network.

**Cleanup:** stopped the companion and all test Chrome windows; deleted the temporary scripts,
the companion log and the temporary Chrome profiles. No test process remained, and no listener
remained on ports 9245, 9246 or 58788 (only closing sockets in `TIME_WAIT`).


## §28.128 — "Update now" clicked against the released `v0.0.0-m2` companion: passed (2026-12-31)

**Request:** run the "Update now" click against the released `v0.0.0-m2` companion on this
machine and log the result here.

**What was done.** The §28.113 steps were run with production in place of preview: a
`0.0.0-a0` test build from the current source (`aef957d`; `companion/` is identical to the
`v0.0.0-m2` tag `381f6ea`) with `go build -buildvcs=false -ldflags "-X main.appVersion=0.0.0-a0"`,
installed with `-install` (`installed : C:\Users\kanis\AppData\Local\Programs\CineDen\cineden-companion.exe (0.0.0-a0)`).
The installed copy was started with `-site https://cineden-m0-spike-nle2u2.freebuff.site` and
`Test Files/avengers-1080p-h264-8min.mp4` from a background shell with its output in a log
file. A temporary harness in `%TEMP%` opened normal Chrome 159.0.8154.113 windows (not `--app`)
with Chrome's local-network checks off by command line (the same Chrome gate as §28.125–§28.127)
and drove the browser flow; the repo's scripts were not changed.

**Seen, in order.**
- Old copy: `CineDen companion 0.0.0-a0`, port 52716, the production origin, the movie, and the
  launch check printed `update    : v0.0.0-m2 is available — choose Update now in the site's
  lobby`, the releases link and `tray      : notification shown for v0.0.0-m2`.
- Host: `/new#pair=…` with name `Alex`, `Create room` -> room `SBJVWB`. Viewer: `/join/SBJVWB`
  with name `Sam`. Host lobby: `Update available: companion v0.0.0-m2. Update now or Get it`.
  Viewer lobby: no update line. (10/10 browser checks passed.)
- `Update now` was clicked by the script on the lobby button (not a person's mouse click). Host
  lobby changed to `Installing companion v0.0.0-m2. The room closes while it restarts.`; the
  viewer screen showed `Alex closed the room to install a companion update.`; the host page then
  showed `Companion update installing. Open the new link in the companion window to make a
  room.`
- Old console: `update    : downloaded cineden-companion-windows-amd64.exe, SHA-256 matches
  SHA256SUMS.txt; installing v0.0.0-m2`, `installed : …cineden-companion.exe (0.0.0-m2)`,
  `restarted : …cineden-companion.exe`.
- The new copy opened its own Windows Terminal window titled with the installed path. Its text,
  read with UI Automation: `CineDen companion 0.0.0-m2`, `listening : http://127.0.0.1:54811
  (loopback only)`, the movie, the production origin, a new `open` link
  (`pair=54811.d53a2a036b88f9db9d6a0d833e50ce26`) and `update    : up to date (0.0.0-m2)`.
- Installed file: 10,994,688 bytes, SHA-256
  `9058766cfd8813fb5d20e76940984e724b7685337ff8d8c092d3ef5fe99a9fb4` = the published
  `v0.0.0-m2` asset (§28.118).
- New copy: `/health` -> `{"ok":true,"version":"0.0.0-m2","protocol":1,
  "platform":"windows/amd64"}` on port 54811; `/s/<token>/stat` gives the same movie, size
  133051277; range `0-1048575` answers 206 with 1,048,576 bytes hashing to the witness
  `1d4067…0431`. Old port 52716 refuses connections (`curl` exit 7). One
  `cineden-companion.exe` process (pid 11464).
- **Console-close fix on the published asset.** The old companion's console ended when the old
  copy exited (the background shell exited, code 0). After that the new copy still answered
  `/health`, `/stat` and the range request, so the §28.117 fix holds in the published
  `v0.0.0-m2` asset.
- `%TEMP%\cineden-update-3565087188\cineden-companion-windows-amd64.exe` stayed after the install,
  as §28.113 predicted.
- The run was unattended: no prompt blocked it and no click was made.

**Result.** Passed: the published `v0.0.0-m2` asset downloaded, matched its checksum list,
replaced the installed copy, relaunched as `0.0.0-m2`, opened its own console window and kept
serving after the old console was gone.

**Not seen in this run.** The Windows "unknown publisher" or SmartScreen prompt for this asset
(no prompt blocked the run here, but a machine that shows one was not tried); creating a room
from the new `open` link in the browser (the new copy was checked with HTTP requests only); the
tray-icon removal (code unchanged, §28.116); the preview origin (this run used production).

**Cleanup:** stopped the companion and all test Chrome windows; the new copy's console window
closed; deleted `%LOCALAPPDATA%\Programs\CineDen`, `%TEMP%\cineden-update-*` and
`%TEMP%\cineden-upd128` (temporary harness, test build, log and Chrome profiles). No test
process or companion console window remained, and no listener remained on ports 9245, 9246,
54811 or 52716.
