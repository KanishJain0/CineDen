// §28.15 / §28.4 — sample a tab's playhead against the wall clock, so two tabs can be
// compared at the same instant.
//
// Where: every tab you want to compare (host, viewer, second viewer), each running it at
// roughly the same moment. `__m0.dump()` returns CSV; save each tab's CSV to a file and
// compare them with 04b-compare-drift.mjs.
//
// Why wall clock: a paused tab, a hidden tab and a slow tab all look "fine" if you only
// read currentTime. §28.4 says figures taken while a measured tab is hidden are
// discarded — backgrounding suspends the media element and the pause reads as drift.
//
// Figures this produced in M0 (§28.15): host+viewer 45 ms; host + two viewers Sam 70 ms
// and Kim 94 ms before a pause, 77–92 / 88–96 ms after resuming; a host pause held the
// host at 156.508 s and both viewers at 156.426 / 156.427 s.
(() => {
  const m0 = (window.__m0 = window.__m0 || { rows: [] });
  const video = () => document.querySelector('video');
  const started = performance.timeOrigin; // same origin for every tab on this machine

  m0.start = (everyMs = 500) => {
    clearInterval(m0.timer);
    m0.rows.length = 0;
    m0.timer = setInterval(() => {
      const v = video();
      if (!v) return;
      m0.rows.push({
        at: Math.round(started + performance.now()), // absolute ms, comparable across tabs
        time: v.currentTime,
        paused: v.paused ? 1 : 0,
        hidden: document.hidden ? 1 : 0,
      });
    }, everyMs);
    return `sampling every ${everyMs} ms`;
  };

  m0.stop = () => clearInterval(m0.timer);

  m0.dump = () => {
    m0.stop();
    const csv = ['at,time,paused,hidden']
      .concat(m0.rows.map((r) => `${r.at},${r.time.toFixed(6)},${r.paused},${r.hidden}`))
      .join('\n');
    console.log(csv);
    return csv;
  };

  m0.start();
  return 'sampling — call __m0.dump() when done and save the CSV';
})();
