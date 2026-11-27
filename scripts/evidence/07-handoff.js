// §28.15 — a host that reloads mid-movie comes back as the host and rejoins the movie.
//
// Where: a VIEWER tab, before the host reloads. The reload itself is the only manual
// step; everything else is timestamped here.
//
// Watches every 250 ms whether the tab still says it is connected to the host. When the
// link goes and comes back it records the away time, the playhead on both sides of it, and
// five seconds of samples after reconnection — that is the cost of the §12.4 hard seek as
// this tab sees it.
//
// What it does **not** measure: drift against the host. That needs a host playhead too, so
// run 04-drift.js and 04b-compare-drift.mjs in a separate pass (they cannot share this
// tab's window.__m0).
//
// Figures this produced in M0 (§28.15): with three tabs at 44 s the host reloaded, named
// itself again and resumed at 72 s, and both guests returned to `connected to host`; the
// +117 ms and +33 ms after the hard seek came from the separate drift pass.
(() => {
  const m0 = (window.__m0 = window.__m0 || { events: [], recovered: [] });
  const video = () => document.querySelector('video');
  const connected = () => /connected to host/i.test(document.body.innerText);
  const at = () => Math.round(performance.now());

  m0.start = () => {
    clearInterval(m0.timer);
    m0.events.length = 0;
    m0.recovered.length = 0;
    let wasConnected = connected();
    m0.events.push({ at: at(), kind: 'start', connected: wasConnected ? 1 : 0, time: video()?.currentTime ?? null });

    m0.timer = setInterval(() => {
      const now = connected();
      const v = video();
      if (now !== wasConnected) {
        m0.events.push({
          at: at(),
          kind: now ? 'reconnected' : 'disconnected',
          connected: now ? 1 : 0,
          time: v ? Math.round(v.currentTime * 1000) / 1000 : null,
        });
        wasConnected = now;
        if (now) {
          // Five seconds of samples from the moment the link is back.
          let left = 20;
          const follow = setInterval(() => {
            const el = video();
            m0.recovered.push({
              at: at(),
              time: el ? Math.round(el.currentTime * 1000) / 1000 : null,
              paused: el ? (el.paused ? 1 : 0) : null,
            });
            if (--left <= 0) clearInterval(follow);
          }, 250);
        }
      }
    }, 250);
    return 'watching for the host to go away and come back';
  };

  m0.report = () => {
    clearInterval(m0.timer);
    console.table(m0.events.map((e) => ({ at: e.at, kind: e.kind, connected: e.connected, time: e.time })));
    if (m0.recovered.length) console.table(m0.recovered);
    const down = m0.events.find((e) => e.kind === 'disconnected');
    const up = m0.events.find((e) => e.kind === 'reconnected');
    if (down && up) {
      console.log(`away for ${((up.at - down.at) / 1000).toFixed(1)} s; playhead went ${down.time} → ${up.time}`);
      console.log('drift against the host is not measured here — use 04-drift.js + 04b-compare-drift.mjs');
    }
    return m0.events;
  };

  m0.start();
  return 'installed — reload the host tab, then call __m0.report()';
})();
