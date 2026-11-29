#!/usr/bin/env node
// Unit tests for app/service/guard.js (Family TV "back to Glass Home").
//   node dev/test-guard.js
'use strict';
const path = require('path');
const { createGuard } = require(path.join(__dirname, '..', 'app', 'service', 'guard.js'));

let fails = 0, count = 0;
function eq(label, got, want) {
  count++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log('FAIL ' + label + ': ' + JSON.stringify(got) + ' != ' + JSON.stringify(want)); }
}

// A fake TV: `apps` maps appId -> { pid, front }. Timers run on a fake clock.
function harness(opts) {
  let t = 0;
  const timers = [];
  const tv = { apps: {}, launches: 0, powerOn: true, readable: true };
  const g = createGuard(Object.assign({
    ownId: 'GlassHome1.GlassHome',
    now: () => t,
    setTimer: (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    snapshot: (done) => done({ powerOn: tv.powerOn,
      contexts: Object.keys(tv.apps).map((id) => ({ appId: id, pid: String(tv.apps[id].pid) })),
      running: tv.readable ? Object.keys(tv.apps).filter((id) => tv.apps[id].front).map((id) => String(tv.apps[id].pid)).concat(tv.extraRunning || []) : null }),
    inFront: (snap) => snap.running ? snap.contexts.filter((c) => snap.running.indexOf(c.pid) >= 0).map((c) => c.appId) : null,
    launchHome: () => { tv.launches++; tv.apps['GlassHome1.GlassHome'] = { pid: 1, front: true }; }
  }, opts || {}));
  function advance(ms) {
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const h = timers[0];
      if (!h || h.at > end) break;
      timers.shift();
      t = h.at;
      h.fn();
    }
    t = end;
  }
  return { g, tv, advance };
}

// 1. Back out of Netflix: Samsung Home in front -> Glass Home relaunched.
{
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  eq('follow', g.command('follow', 'org.tizen.netflix-app'), 'following');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: true };
  advance(3000);
  eq('still following while open', g.following(), 'org.tizen.netflix-app');
  delete tv.apps['org.tizen.netflix-app'];
  tv.apps['com.samsung.tv.csfs'].front = true;
  advance(3000);
  eq('relaunched once', tv.launches, 1);
  eq('stopped', g.following(), null);
}
// 1c. Early mode: the app leaves the screen and only system layers are in
//     front (Samsung Home not up yet) -> return at once; another app -> no.
{
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  tv.apps['com.samsung.tv.bixbycapsuleviewer'] = { pid: 7, front: true };
  g.command('follow', 'org.tizen.netflix-app', 'early');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: true };
  advance(2000);
  eq('early: still following while on screen', tv.launches, 0);
  tv.apps['org.tizen.netflix-app'].front = false;
  advance(150);
  eq('early: returns before Samsung Home shows', tv.launches, 1);
}
{
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  g.command('follow', 'org.tizen.netflix-app', 'early');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: true };
  advance(2000);
  tv.apps['org.tizen.netflix-app'].front = false;
  tv.apps['9Ur5IzDKqV.TizenYouTube'] = { pid: 30, front: true };
  advance(1000);
  eq('early: another app in front, no return', tv.launches, 0);
}
{
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  g.command('follow', 'org.tizen.netflix-app');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: true };
  advance(2000);
  tv.apps['org.tizen.netflix-app'].front = false;
  advance(150);
  eq('normal mode waits for Samsung Home', tv.launches, 0);
}
{
  // Early mode: a new unknown process on screen (the app restarting under a
  // new id) must not trigger a return.
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  g.command('follow', 'org.tizen.netflix-app', 'early');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: true };
  advance(2000);
  tv.apps['org.tizen.netflix-app'].front = false;
  tv.extraRunning = ['99'];
  advance(150);
  eq('early: unknown new process, no return', tv.launches, 0);
}
{
  // Home pressed inside the app: Samsung Home over the app -> return at once,
  // and the launch is told why.
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  g.command('follow', 'MCmYXNxgcu.DisneyPlus');
  tv.apps['MCmYXNxgcu.DisneyPlus'] = { pid: 40, front: true };
  advance(2000);
  eq('home-key: not before Samsung Home', tv.launches, 0);
  tv.apps['com.samsung.tv.csfs'].front = true;
  advance(150);
  eq('home-key: returns while the app is still under Samsung Home', tv.launches, 1);
}
{
  // Samsung Home already up when the app first shows: no return.
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: true };
  g.command('follow', 'MCmYXNxgcu.DisneyPlus');
  tv.apps['MCmYXNxgcu.DisneyPlus'] = { pid: 40, front: true };
  advance(1000);
  eq('home-key: app opening over Samsung Home is not a return', tv.launches, 0);
}
{
  // Home key: Samsung Home ends up over Glass Home -> one more launch.
  const { g, tv, advance } = harness({ launchHome: () => { tv.launches++; } });
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  g.command('follow', 'MCmYXNxgcu.DisneyPlus');
  tv.apps['MCmYXNxgcu.DisneyPlus'] = { pid: 40, front: true };
  advance(2000);
  tv.apps['com.samsung.tv.csfs'].front = true;
  advance(150);
  tv.apps['MCmYXNxgcu.DisneyPlus'].front = false;
  advance(2000);
  eq('home-key: hidden by Samsung Home, reopened once more', tv.launches, 2);
  advance(5000);
  eq('home-key: only one retry', tv.launches, 2);
}
{
  // Home key: Glass Home is on screen at the re-check -> no second launch.
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  g.command('follow', 'MCmYXNxgcu.DisneyPlus');
  tv.apps['MCmYXNxgcu.DisneyPlus'] = { pid: 40, front: true };
  advance(2000);
  tv.apps['com.samsung.tv.csfs'].front = true;
  advance(150);
  tv.apps['com.samsung.tv.csfs'].front = false;
  tv.apps['MCmYXNxgcu.DisneyPlus'].front = false;
  advance(2000);
  eq('home-key: Glass Home showing, no retry', tv.launches, 1);
}

// 2. Back/Home in YouTube or Netflix: the app keeps running hidden and
//    Samsung Home comes to the front -> Glass Home relaunched.
{
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  g.command('follow', 'org.tizen.netflix-app');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: true };
  advance(2000);
  tv.apps['org.tizen.netflix-app'].front = false;
  tv.apps['com.samsung.tv.csfs'].front = true;
  advance(3000);
  eq('hidden app + Samsung Home: relaunch', tv.launches, 1);
}
// 2b. App starting up (not yet on screen) must not count as leaving.
{
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: true };
  g.command('follow', 'org.tizen.netflix-app');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: false };
  advance(5000);
  eq('starting app: no relaunch', tv.launches, 0);
}
// 2c. mode 'close': an app that only hides does not bring Glass Home back.
{
  const { g, tv, advance } = harness();
  tv.apps['com.samsung.tv.csfs'] = { pid: 5, front: false };
  g.command('follow', 'org.tizen.netflix-app', 'close');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: true };
  advance(2000);
  tv.apps['org.tizen.netflix-app'].front = false;
  tv.apps['com.samsung.tv.csfs'].front = true;
  advance(10000);
  eq('close mode, hidden app: no relaunch', tv.launches, 0);
}
// 3. YouTube runs under its Cobalt process ID.
{
  const { g, tv, advance } = harness();
  g.command('follow', '9Ur5IzDKqV.TizenYouTube');
  tv.apps['com.samsung.tv.cobalt-yt'] = { pid: 30, front: true };
  advance(2000);
  delete tv.apps['com.samsung.tv.cobalt-yt'];
  advance(3000);
  eq('youtube alias relaunch', tv.launches, 1);
}
// 4. Unknown runtime ID: adopted from apps that appeared after the launch.
{
  const { g, tv, advance } = harness();
  tv.apps['abcdefghij.Old'] = { pid: 9, front: false };
  g.command('follow', 'kIciSQlYEM.plex');
  advance(100);
  tv.apps['ZZZZZZZZZZ.PlexRuntime'] = { pid: 40, front: true };
  advance(6000);
  eq('adopted', tv.launches, 0);
  delete tv.apps['ZZZZZZZZZZ.PlexRuntime'];
  advance(3000);
  eq('adopted app closed -> relaunch', tv.launches, 1);
}
// 5. Another app took over (e.g. cast from a phone) -> leave it alone.
{
  const { g, tv, advance } = harness();
  g.command('follow', 'org.tizen.netflix-app');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: true };
  advance(2000);
  delete tv.apps['org.tizen.netflix-app'];
  tv.apps['com.samsung.tv.cobalt-yt'] = { pid: 30, front: true };
  advance(3000);
  eq('other app in front: no relaunch', tv.launches, 0);
}
// 6. Glass Home visible again stops following; disable works.
{
  const { g, tv, advance } = harness();
  g.command('follow', 'org.tizen.netflix-app');
  eq('home cmd', g.command('home'), 'idle');
  eq('disable', g.command('disable'), 'disabled');
  eq('follow while disabled', g.command('follow', 'x'), 'disabled');
  advance(60000);
  eq('nothing launched', tv.launches, 0);
}
// 7. App never shows up -> give up after 30 s, no launch.
{
  const { g, tv, advance } = harness();
  g.command('follow', 'org.tizen.netflix-app');
  advance(40000);
  eq('never seen: stopped', g.following(), null);
  eq('never seen: no launch', tv.launches, 0);
}
// 8. TV turned off from inside the app -> no relaunch.
{
  const { g, tv, advance } = harness();
  g.command('follow', 'org.tizen.netflix-app');
  tv.apps['org.tizen.netflix-app'] = { pid: 20, front: true };
  advance(2000);
  delete tv.apps['org.tizen.netflix-app'];
  tv.powerOn = false;
  advance(3000);
  eq('tv off: no relaunch', tv.launches, 0);
}

console.log((fails ? fails + ' of ' : 'all ') + count + ' guard checks ' + (fails ? 'FAILED' : 'passed'));
process.exit(fails ? 1 : 0);
