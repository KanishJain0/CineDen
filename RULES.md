# RULES.md — invariants

These are not guidelines. Each rule is a constraint the product must satisfy at all times.
`PLAN.md` describes *how*; this file describes *what may never be violated*.

**Rule zero.** If a change would break any rule below, stop and raise it with the owner before
writing code. Do not reinterpret a rule to fit a feature.

**Rule zero-point-one.** This file is authoritative over `PLAN.md`, over taste, and over
convenience. When the two files disagree, the rules win.

---

## A. Product rules

- **A1. Original quality, always.** The bytes the viewer decodes are byte-identical to the bytes
  on the host's disk. No transcoding, no resampling, no re-encoding, no "quality optimisation".
  Remuxing with `-c copy` is the only permitted transformation, and only offline by the user.
- **A2. Sync within one second.** No viewer is ever more than 1s from the host. Target ≤200ms.
  The hard seek in PLAN §12.4 is the guarantee; it is not optional.
- **A3. The host is the only playback authority.** Viewers correct themselves. The host never
  chases a viewer.
- **A4. Rooms are temporary.** Every room ends when the movie ends or the host leaves. There is
  no resume, no saved session, no room that outlives its purpose.
- **A5. Minimum viable surface.** A feature exists only if it helps someone start watching, keep
  watching in sync, or understand what is happening. Everything else is refused.
- **A6. Three people maximum**, total, including the host.
- **A7. The viewer never obtains the file.** No download button, no save, no cache to disk, no
  export. If a change would let the viewer keep the file, it is refused.
- **A8. No accounts.** No sign-in, no email, no password, no profile, no identity that persists
  beyond one room.

## B. Cost rules

- **B1. Zero cost.** No paid service at any point, in any environment, on any plan.
- **B2. No card on file.** No integration that requires payment details to activate.
- **B3. No trial that converts.** No free tier whose expiry silently starts billing.
- **B4. Hard caps on anything metered.** The relay byte cap must stop playback rather than incur
  charges, and must be enforced in code, not in documentation.
- **B5. No purchases, not even cheap ones.** No domain, no code signing certificate, no premium
  font licence, no paid icon set. Free or absent.
- **B6. Free means free for the user too.** No ads, no upsells, no "pro" tier, no feature held
  back for payment.

## C. Privacy rules

- **C1. Names are memory-only.** A display name exists in the room's in-memory state, in peers'
  tabs, and in this tab's `sessionStorage` for the room it was typed into (§28.60). It is never
  written to a database, a file, `localStorage`, a cookie, or a log line.
- **C2. Names are asked once per tab, per room.** Creating or joining always asks. The answer is
  remembered in `sessionStorage` so a reload, or a tab the browser restores, does not ask again;
  it is forgotten when the person leaves the room and it dies with the tab. Nothing outlives the
  tab, and it is never `localStorage`.
- **C3. No content ever reaches a server.** The file, its name and its bytes never touch our
  infrastructure. Only signaling metadata passes through the room service.
- **C4. Chat dies with the room.** In memory only, never persisted, never exported, capped in size.
- **C5. No third-party scripts, analytics, trackers, ad SDKs, or remote fonts.**
- **C6. No fingerprinting.** No canvas probes, no device enumeration beyond what media capture
  genuinely needs, no stable identifiers.
- **C7. The only outbound calls** are the room service, STUN/TURN, the loopback companion app,
  and the companion app's own version check. Nothing else.
- **C8. Disclose the peer-to-peer IP exposure** in the lobby, plainly.
- **C9. No error reporting that contains names, file names, or paths.** If reporting is added
  later, it is opt-in and scrubbed.

## D. Technical rules

- **D1. The companion app binds loopback only.** `127.0.0.1`, never `0.0.0.0`, never a LAN
  interface, never IPv6 wildcard.
- **D2. One file, one session, one token.** The app exposes only the file the user chose, only
  for the current session, only with a 128-bit token compared in constant time.
- **D3. No path from a request.** The served path is stored by the app, never taken from the URL,
  so traversal is structurally impossible.
- **D4. Origin allowlist.** Any origin other than the site's production and dev origins is
  refused, including `null`.
- **D5. The companion app stays dumb.** It serves ranges, reports file metadata, and updates
  itself. Nothing else. Any logic that could live in the website must live in the website.
- **D6. Bounded memory.** Playback must not grow unboundedly with file size. Target <200 MB in the
  viewer's tab for any file, and never load a whole file.
- **D7. No main-thread stalls.** No synchronous work over ~50ms on the UI thread.
- **D8. Byte-exact ranges.** A `206` response must carry exactly the requested bytes and a correct
  `Content-Range`.
- **D9. Chunks are 16 KiB** and respect the backpressure thresholds in PLAN §10.2.
- **D10. Same-origin media URL** so the Service Worker can intercept `/media/<id>`.
- **D11. Support target:** Chrome, Edge and Firefox on **Windows 11** for v1. macOS, Safari and
  Linux are out of scope and must say so plainly rather than half-work.
- **D11a. Verification must not depend on a second machine.** Everything that can be tested on
  one computer is tested there (PLAN §22.4). The four checks that need real peers are batched
  into a single session.
- **D12. No new dependency without a stated reason.** Prefer the platform.
- **D13. The protocol is versioned**, and a mismatch produces a clear message, never a silent
  failure.
- **D14. Nothing is deployed mid-session.** A session never reloads, never reconnects to a new
  build, never loses its room because of a deploy.
- **D15. One source for the product name.** The product is **CineDen**: one word, capital C
  and D, never "Cine Den". It is held in a single exported constant (`APP_NAME`) and never
  hardcoded in a component, string, or HTML file. Changing it later is one edit.

## E. Sync rules

- **E1.** Drift under 100ms is ignored.
- **E2.** 100ms–1s is corrected invisibly with `playbackRate`, never with a visible jump.
- **E3.** Over 1s is corrected immediately with a hard seek.
- **E4.** Pitch is always preserved.
- **E5.** Rate stays within ±8% and never holds off 1.0 for more than 15s.
- **E6.** Buffering pauses the host. Drift never does.
- **E7.** Every viewer is corrected independently; one slow viewer must not affect another.
- **E8.** The host's playback is never degraded to serve a viewer, except by pausing.
- **E9.** After any hard seek, rate resets to 1.0 and counters reset.
- **E10.** A hidden tab resyncs on becoming visible.

## F. UI rules

The anti-slop list. These are refusals, not preferences.

- **F1. One accent colour**, used for primary action and state, nowhere else.
- **F2. Two typefaces maximum** in the entire product.
- **F3. No gradient text, no glowing borders, no glassmorphism, no blurred background panels.**
- **F4. No drop shadows on cards.** Depth comes from 1px hairlines and two surface tones.
- **F5. No emoji as icons.** Line icons only, consistent stroke weight.
- **F6. No decorative animation.** Motion exists only to explain a change of state, 140–200ms,
  ease-out, opacity and transform only.
- **F7. No centered hero with a floating card and a glowing CTA.** Layouts are edge-aligned and
  purposeful.
- **F8. The movie is the brightest element on screen.** Chrome stays quiet, dim and small.
- **F9. No feature grids, no marketing sections, no testimonial blocks, no "trusted by".**
- **F10. Empty states say something useful**, never just an illustration.
- **F11. Every screen has exactly one primary action.**
- **F12. Text is sentence case, never Title Case Everywhere, never ALL CAPS** except short labels.
- **F13. The room code is the hero element** of the lobby: monospace, large, letter-spaced,
  click-to-copy.
- **F14. Controls hide during playback** after 3s of pointer stillness and return on movement.
- **F15. Nothing is added to a screen because it looked empty.**
- **F16. Accessibility is not optional:** visible focus rings, keyboard reachability, 4.5:1
  contrast, `prefers-reduced-motion` honoured, live regions for state changes.
- **F17. No modal unless the flow cannot continue without an answer.**
- **F18. No confirmation dialog for a reversible action.**
- **F19. Two font sizes minimum on any screen**; no walls of same-sized text.
- **F20. The design must look like it was drawn by one person with a plan**, not assembled from
  components with defaults left on.

## G. Copy rules

- **G1. Plain language.** Describe what happened and what to do next.
- **G2. No exclamation marks.** No "Oops", "Uh oh", "Whoops", "Yay".
- **G3. Numbers, not adjectives.** "Needs 20 Mbps, you have 11" beats "connection may be slow".
- **G4. Never blame the user.** "That file moved" not "you deleted the file".
- **G5. No jargon in user-facing text.** "Repackaging" not "remuxing"; "connection" not "ICE".
- **G6. Every error names a next step**, or states plainly that there is none.
- **G7. No emoji in product copy.**

## H. Media rules

- **H1. Never transcode,** for any reason, including "just this once for an unsupported file".
- **H2. An unsupported codec gets a specific message,** not silent degradation and not a black
  screen.
- **H3. The 4 GB MP4 caveat is surfaced before the room opens,** not after playback fails.
- **H4. No subtitle, audio-track or container handling in v1** beyond what the browser does
  natively.
- **H5. Never claim a format works** until it has been tested on the matrix in PLAN §22.2.

## I. Process rules

- **I1. The plan is followed as written.** No unrequested features, refactors or polish.
- **I2. No divergence.** If reality contradicts the plan, stop and report; do not quietly change
  the design.
- **I3. Additions are agreed before they are built**, then written into `PLAN.md`, then built.
- **I4. Bugs are fixed at the cause**, not by weakening a check or suppressing an error.
- **I5. Nothing is called working until it has been run.** Compiling is not working.
- **I6. Report failures as failures**, with what was and was not verified.
- **I7. Scope is closed.** The v1 list in PLAN §25 is the finish line; everything else waits.

## J. Limits we accept and state openly

- **J1.** A connection slower than the movie's bitrate will buffer, and no code can fix physics.
- **J2.** Three people cost the host two uploads of the movie.
- **J3.** The data channel's ~30–50 Mbps ceiling limits very high-bitrate 4K remuxes.
- **J4.** The free relay allowance carries roughly one compressed 1080p movie per session.
- **J5.** Unsigned binaries trigger OS "unknown developer" warnings; document the workaround.
- **J6.** Safari is unsupported in v1 and says so.
