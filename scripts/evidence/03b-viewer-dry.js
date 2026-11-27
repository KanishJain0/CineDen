// §28.12 — make one viewer report "no data", so the host's buffering pause can be seen.
//
// Where: a VIEWER tab, while the movie is playing. Run 03a-host-hold.js in the host tab
// first, then call `__m0.dry(40)` here and `__m0.release()` when you have seen the hold.
//
// A single seek past the buffer is not enough: the element immediately fetches the next
// window, becomes playable, and the app reports ready again — which measures a seek, not a
// dry viewer. So this parks the element ahead of its buffer and keeps it there: paused, and
// re-parked whenever the buffer catches up. It cannot become ready until `release()`.
//
// Figures this produced in M0 (§28.12): a viewer forced 40 s past its buffer paused the
// host on the next 500 ms report; the host resumed after the viewer was playable again, or
// after its 3 s of patience.
(() => {
  const m0 = (window.__m0 = window.__m0 || { events: [] });
  const video = () => document.querySelector('video');
  const at = () => Math.round(performance.now());
  const ahead = (v) => (v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.currentTime : 0);

  m0.dry = (seconds = 40) => {
    const v = video();
    if (!v) return 'no video element — run this in the viewer tab while the movie plays';
    if (m0.holding) return 'already holding the viewer dry — call __m0.release() first';

    for (const kind of ['waiting', 'playing', 'pause']) {
      v.addEventListener(kind, () => m0.events.push({ at: at(), kind, time: Math.round(v.currentTime * 100) / 100 }));
    }

    const park = () => {
      const el = video();
      if (!el) return;
      if (!el.paused) el.pause();
      if (ahead(el) < seconds) {
        const target = Math.min(el.duration || Infinity, el.currentTime + seconds);
        m0.events.push({ at: at(), kind: 'park', from: el.currentTime, to: target });
        el.currentTime = target;
      }
    };

    park();
    m0.holding = setInterval(park, 1000);
    return `parked ${seconds} s ahead of the buffer and paused; the viewer stays dry until __m0.release()`;
  };

  m0.release = () => {
    clearInterval(m0.holding);
    m0.holding = null;
    const v = video();
    if (v) void v.play().catch(() => {});
    m0.events.push({ at: at(), kind: 'release', time: v ? Math.round(v.currentTime * 100) / 100 : null });
    return 'released — the viewer can fetch and report ready again';
  };

  m0.report = () => {
    console.table(
      m0.events.map((e) => ({ at: e.at, kind: e.kind, time: e.time ?? '', from: e.from ?? '', to: e.to ?? '' })),
    );
    return m0.events;
  };

  return 'installed — call __m0.dry(40) while the movie plays';
})();
