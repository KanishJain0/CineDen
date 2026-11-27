// §28.12 — make one viewer report "no data", so the host's buffering pause can be seen.
//
// Where: a VIEWER tab, while the movie is playing. Run 03a-host-hold.js in the host tab
// first, then call `__m0.dry(40)` here.
//
// Figures this produced in M0 (§28.12): a viewer forced 40 s past its buffer paused the
// host on the next 500 ms report; the host resumed after the viewer was playable again,
// or after its 3 s of patience.
(() => {
  const m0 = (window.__m0 = window.__m0 || { events: [] });
  const video = () => document.querySelector('video');
  const at = () => Math.round(performance.now());

  m0.dry = (seconds = 40) => {
    const v = video();
    if (!v) return 'no video element — run this in the viewer tab while the movie plays';

    v.addEventListener('waiting', () => m0.events.push({ at: at(), kind: 'waiting', time: v.currentTime }));
    v.addEventListener('playing', () => m0.events.push({ at: at(), kind: 'playing', time: v.currentTime }));

    const bufferedEnd = v.buffered.length ? v.buffered.end(v.buffered.length - 1) : v.currentTime;
    const target = Math.min(v.duration || Infinity, Math.max(v.currentTime + seconds, bufferedEnd + seconds));
    m0.events.push({ at: at(), kind: 'jump', time: v.currentTime, target });
    v.currentTime = target;
    void v.play().catch(() => {});
    return `jumped to ${target.toFixed(2)} s with nothing buffered; the viewer now reports buffering`;
  };

  m0.report = () => {
    console.table(m0.events.map((e) => ({ at: e.at, kind: e.kind, time: Math.round(e.time * 100) / 100 })));
    return m0.events;
  };

  return 'installed — call __m0.dry(40) while the movie plays';
})();
