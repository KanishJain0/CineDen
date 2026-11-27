// §28.13 — a range that cannot drain is abandoned at 5000 ms, and a closing channel
// rejects it immediately.
//
// Where: the HOST tab. Paste this BEFORE the peer connection exists (before the host
// sends its first range), then start playback. It captures the `bulk` data channel by
// patching RTCPeerConnection.prototype.createDataChannel.
//
// Why the counter is pinned: on one machine the receiver's browser accepts the whole
// 1 MiB into its own queue at once, so bufferedAmount falls back to 0 within ~1.1 s and
// the real ceiling can never fire. Pinning it above the water mark injects "this range
// cannot drain" into the real code path: same sendBulk, same timer, same rejection.
//
// Figures this produced in M0 (§28.13): five ranges abandoned at 5000, 5001, 5017, 5016
// and 5005 ms with the counter pinned; a channel closed 4 ms into a sixth wait rejected
// with "viewer disconnected" 10 ms later and no timer fire. Under a real slow consumer
// (a page reading one message every 250 ms) the longest honest wait was 4.7 s, and 36
// startup waits at ~1.05 MiB all ended on `bufferedamountlow` with no timer firing.
(() => {
  const m0 = (window.__m0 = { events: [], timers: 0, installed: performance.now() });
  const at = () => Math.round(performance.now() - m0.installed);

  // Every rejection the host throws carries a message; keep the time it appeared.
  const RealError = window.Error;
  window.Error = class M0Error extends RealError {
    constructor(...args) {
      super(...args);
      m0.events.push({ at: at(), kind: 'reject', message: String(args[0] ?? '') });
    }
  };

  // Every 5000 ms timer fire is the drain clock; a range that succeeds leaves none behind.
  const realSetTimeout = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...rest) => {
    if (ms === 5000) {
      m0.timers += 1;
      m0.events.push({ at: at(), kind: 'timer', message: '5000 ms' });
    }
    return realSetTimeout(fn, ms, ...rest);
  };

  const proto = RTCPeerConnection.prototype;
  const realCreate = proto.createDataChannel;
  proto.createDataChannel = function createDataChannel(label, options) {
    const channel = realCreate.call(this, label, options);
    if (label === 'bulk') {
      m0.bulk = channel;
      m0.pc = this;
      channel.addEventListener('close', () => m0.events.push({ at: at(), kind: 'close', message: 'bulk closed' }));
    }
    return channel;
  };

  // Above the 1 MiB water mark, so every range enters the wait.
  m0.pin = () => {
    if (!m0.bulk) return 'no bulk channel yet — install before connecting, then start playback';
    Object.defineProperty(m0.bulk, 'bufferedAmount', { configurable: true, get: () => 2 * 1024 * 1024 });
    m0.events.push({ at: at(), kind: 'pin', message: 'bufferedAmount pinned at 2 MiB' });
    return 'pinned';
  };

  m0.unpin = () => {
    if (!m0.bulk) return 'no bulk channel';
    delete m0.bulk.bufferedAmount;
    m0.events.push({ at: at(), kind: 'unpin', message: 'counter restored' });
    return 'unpinned';
  };

  // The other half of §28.13: close the peer mid-wait and expect a rejection in ms.
  m0.closePeer = () => {
    if (!m0.pc) return 'no peer yet';
    m0.events.push({ at: at(), kind: 'close-peer', message: 'pc.close() called' });
    m0.pc.close();
    return 'closed';
  };

  m0.report = () => {
    let previous = null;
    const rows = m0.events.map((event) => {
      const since = previous === null ? '' : `+${event.at - previous}`;
      previous = event.at;
      return { at: event.at, since, kind: event.kind, message: event.message };
    });
    console.table(rows);

    // The two numbers the claim needs, counted rather than eyeballed: a rejection that
    // follows a 5000 ms timer within half a second is an abandoned range; a rejection
    // within half a second of the peer closing is the immediate-disconnect half. Any
    // other thrown error in the page stays in the table, uncounted.
    const rejects = m0.events.filter((e) => e.kind === 'reject');
    const timers = m0.events.filter((e) => e.kind === 'timer');
    const closes = m0.events.filter((e) => e.kind === 'close-peer');
    const after = (marks, event) => marks.some((mark) => event.at >= mark.at && event.at - mark.at <= 500);
    const abandoned = rejects.filter((e) => after(timers, e));
    const immediate = rejects.filter((e) => after(closes, e));

    console.log({
      timerFires: m0.timers,
      rejections: rejects.length,
      abandonedAfterCeiling: abandoned.map((e) => `${e.at - Math.max(...timers.filter((t) => t.at <= e.at).map((t) => t.at))} ms after its timer`),
      immediateAfterClose: immediate.map((e) => `${e.at - Math.max(...closes.filter((c) => c.at <= e.at).map((c) => c.at))} ms after close`),
      message: rejectedMessages(abandoned, immediate),
    });
    return rows;
  };

  const rejectedMessages = (abandoned, immediate) =>
    [...new Set([...abandoned, ...immediate].map((e) => e.message))];

  m0.reset = () => {
    m0.events.length = 0;
    m0.timers = 0;
  };

  console.log('installed. Then: __m0.pin(), play ~30 s, __m0.report(). For the close half: __m0.reset(), __m0.closePeer().');
  return 'installed';
})();
