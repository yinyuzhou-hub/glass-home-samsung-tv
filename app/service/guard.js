// Family TV - "back to Glass Home" guard (runs in the Glass Home service).
//
// Samsung TVs show Smart Hub whenever an app closes, and no app can change
// that. This guard brings Glass Home back instead: when Glass Home opens an
// app it tells the service to follow that app; once the app has closed (Back
// out of it) and nothing else is in front, the service launches Glass Home.
//
// Read-only checks plus one app launch. Nothing on the TV is changed:
//   - tizen.application.getAppsContext(): which apps are running;
//   - /sys/fs/cgroup/cpu/running/cgroup.procs: the processes on screen
//     (world-readable; the TV keeps what is in front in this cgroup).
// Home pressed inside an app leaves the app running in the background, so
// Samsung Home stays: only closing the app brings Glass Home back.
//
// Pure logic in createGuard(env); env supplies the Tizen calls, so dev tests
// run it with fakes. Node 12 API only.
'use strict';

// Store entries whose running process has another ID (seen on Samsung TVs).
var RUNTIME_ALIASES = {
  '9Ur5IzDKqV.TizenYouTube': ['com.samsung.tv.cobalt-yt'],
  'PvWgqxV3Xa.YouTubeTV': ['com.samsung.tv.cobalt-yttv', 'com.samsung.tv.cobalt-yt-tv']
};
var HOME_ID = 'com.samsung.tv.csfs';

function idsFor(appId) { return [appId].concat(RUNTIME_ALIASES[appId] || []); }

// A context looks like an app a person opened (not a system helper).
function looksLikeApp(id, ownPrefix) {
  if (!id || id.indexOf(ownPrefix) === 0 || id === HOME_ID) return false;
  if (/^[A-Za-z0-9]{10}\./.test(id)) return true;            // store apps
  if (/cobalt|netflix|primevideo|ignition|tvplus|browser/i.test(id)) return true;
  return false;
}

function createGuard(env) {
  var now = env.now || Date.now;
  var pollMs = env.pollMs || 100;
  var startMs = env.startMs || 30000;      // give up if the app never shows up
  var settleMs = env.settleMs || 250;      // confirm the app is gone after this long
  var cooldownMs = env.cooldownMs || 5000;
  var maxFollowMs = env.maxFollowMs || 12 * 3600 * 1000;
  var own = env.ownId.split('.')[0] + '.';
  var report = env.report || function () {};
  var follow = null;
  var lastLaunch = -Infinity;
  var enabled = env.enabled !== false;
  var leaveCounts = env.leaveCounts !== false;
  var early = false;   // mode 'early': return as soon as the app leaves the screen

  function stop(reason) {
    if (follow && follow.timer !== null) env.clearTimer(follow.timer);
    if (follow) report('stop', { app: follow.appId, reason: reason });
    follow = null;
  }

  function schedule(f, ms) { f.timer = env.setTimer(function () { tick(f); }, ms); }

  function tick(f) {
    f.timer = null;
    env.snapshot(function (snap) {
      if (follow !== f) return;
      if (!snap) { if (now() - f.since > startMs && !f.seen) return stop('no-data'); return schedule(f, pollMs); }
      var ids = snap.contexts.map(function (c) { return c.appId; });
      var mine = f.ids.filter(function (id) { return ids.indexOf(id) >= 0; });
      if (!f.seen && !mine.length && now() - f.since > 4000) {
        // Unknown runtime ID: adopt apps that appeared since the launch.
        var fresh = ids.filter(function (id) { return f.before.indexOf(id) < 0 && looksLikeApp(id, own); });
        if (fresh.length) { f.ids = f.ids.concat(fresh); mine = fresh; report('adopt', fresh); }
      }
      if (mine.length) {
        if (!f.seen || now() - (f.powerAt || 0) > 5000) { f.powerAt = now(); askPower(f); }
        f.seen = true;
        f.goneAt = null;
        if (now() - f.since > maxFollowMs) return stop('too-long');
        // Apps such as YouTube and Netflix keep running hidden after Back.
        // With leaveCounts, the app leaving the screen for Samsung Home counts
        // as closing it (Home pressed inside the app looks the same).
        var onScreen = env.inFront(snap);
        if (leaveCounts && onScreen) {
          var shown = mine.some(function (id) { return onScreen.indexOf(id) >= 0; });
          var homeUp = onScreen.indexOf(HOME_ID) >= 0;
          if (shown && !homeUp) f.wasFront = true;
          // Home pressed inside the app: Samsung Home slides in over it and
          // the TV keeps the app on screen underneath for seconds. Samsung
          // Home appearing over the app is enough.
          if (shown && homeUp && f.wasFront) return decideReturn(f, snap, 'home-key');
          if (!shown && f.wasFront && (homeUp || (early && earlyLeave(f, snap, onScreen)))) {
            // Samsung Home is on screen in place of the app: return at once.
            return decideReturn(f, snap, 'left');
          }
        }
        f.lastRunning = snap.running || null;
        return schedule(f, pollMs);
      }
      if (!f.seen) {
        if (now() - f.since > startMs) return stop('never-seen');
        return schedule(f, pollMs);
      }
      // The app has closed.
      var frontNow = env.inFront(snap);
      if (frontNow && frontNow.indexOf(HOME_ID) >= 0) return decideReturn(f, snap, 'closed');
      if (f.goneAt === null) { f.goneAt = now(); return schedule(f, settleMs); }
      decideReturn(f, snap, 'closed');
    });
  }

  // Early mode: the app has left the screen, no other app is in front, and no
  // new process has just appeared (a new process could be the same app
  // restarting under a new id that the cached list does not know yet).
  function earlyLeave(f, snap, onScreen) {
    if (onScreen.some(function (id) { return looksLikeApp(id, own); })) return false;
    if (!snap.running || !f.lastRunning) return false;
    var known = snap.contexts.map(function (c) { return c.pid; });
    return !snap.running.some(function (pid) {
      return pid && known.indexOf(pid) < 0 && f.lastRunning.indexOf(pid) < 0;
    });
  }

  function decideReturn(f, snap, why) {
    var front = env.inFront(snap);       // ids on screen, or null if unknown
    var other = front && front.filter(function (id) { return looksLikeApp(id, own) && f.ids.indexOf(id) < 0; });
    if (front && front.some(function (id) { return id.indexOf(own) === 0; })) return stop('already-home');
    if (other && other.length) return stop('other-app:' + other[0]);
    if (now() - lastLaunch < cooldownMs) return stop('cooldown');
    if (snap.powerOn === false) return stop('tv-off');
    // Power state from the last check (the TV can take a second to answer,
    // so it is asked in the background while following, never waited on).
    if (f.power && f.power !== 'on') return stop('tv-' + f.power);
    lastLaunch = now();
    stop(why);
    report('launch-home', null);
    env.launchHome(why);
    // After Home inside an app, Samsung Home can finish sliding in over Glass
    // Home and hide it. Check once a moment later and reopen if so.
    if (why === 'home-key') {
      env.setTimer(function () {
        if (follow) return;                       // a new app was opened since
        env.snapshot(function (s2) {
          var front = s2 && env.inFront(s2);
          if (!front || follow) return;
          var mineUp = front.some(function (id) { return id.indexOf(own) === 0; });
          if (!mineUp && front.indexOf(HOME_ID) >= 0 && !front.some(function (id) { return looksLikeApp(id, own); })) {
            report('home-key-retry', null);
            env.launchHome(why);
          }
        });
      }, env.recheckMs || 1300);
    }
  }

  function askPower(f) {
    if (!env.power) return;
    env.power(function (state) { f.power = state; });
  }

  return {
    // cmd: 'follow' (appId), 'home' (Glass Home is visible again), 'enable', 'disable'.
    // mode 'close': only an app that really closes brings Glass Home back.
    command: function (cmd, appId, mode) {
      if (cmd === 'disable') { enabled = false; stop('disabled'); return 'disabled'; }
      if (cmd === 'enable') { enabled = true; return 'enabled'; }
      if (cmd === 'home') { stop('home-visible'); return 'idle'; }
      if (cmd === 'follow' && typeof appId === 'string' && appId && appId.length < 200) {
        if (!enabled) return 'disabled';
        leaveCounts = mode !== 'close' && env.leaveCounts !== false;
        early = mode === 'early';
        stop('replaced');
        var f = { appId: appId, ids: idsFor(appId), since: now(), seen: false, goneAt: null, timer: null, before: [], wasFront: false };
        follow = f;
        env.snapshot(function (snap) {
          if (follow !== f) return;
          if (snap) f.before = snap.contexts.map(function (c) { return c.appId; })
            .filter(function (id) { return f.ids.indexOf(id) < 0; });
          schedule(f, pollMs);
        });
        report('follow', appId);
        return 'following';
      }
      return 'ignored';
    },
    following: function () { return follow ? follow.appId : null; }
  };
}

// ---------- the TV side ----------
function tizenEnv(opts) {
  var fs = require('fs');
  /* global tizen */
  function running() {
    try { return fs.readFileSync('/sys/fs/cgroup/cpu/running/cgroup.procs', 'utf8').split('\n'); }
    catch (e) { return null; }
  }
  // getAppsContext lists every running app and is slow on a busy TV (about a
  // second); the on-screen cgroup file is quick. So the app list is refreshed
  // in the background and each check reads the cgroup fresh.
  var cache = null;
  var refreshing = false;
  var waiters = [];
  function refresh() {
    if (refreshing) return;
    refreshing = true;
    function done(list) {
      refreshing = false;
      if (list) cache = { contexts: list, at: Date.now() };
      var w = waiters; waiters = [];
      w.forEach(function (fn) { fn(); });
    }
    try {
      tizen.application.getAppsContext(function (contexts) {
        done(contexts.map(function (c) { return { appId: c.appId, pid: String(c.id) }; }));
      }, function () { done(null); });
    } catch (e) { done(null); }
  }
  return {
    ownId: opts.ownId,
    report: opts.report,
    setTimer: setTimeout,
    clearTimer: clearTimeout,
    snapshot: function (done) {
      function answer() { done(cache ? { contexts: cache.contexts, running: running() } : null); }
      if (!cache) { waiters.push(answer); refresh(); return; }
      if (Date.now() - cache.at > 1200) refresh();
      answer();
    },
    inFront: function (snap) {
      if (!snap.running) return null;
      return snap.contexts.filter(function (c) { return snap.running.indexOf(c.pid) >= 0; })
        .map(function (c) { return c.appId; });
    },
    // The TV's own REST API (as phone remotes use): 'on', 'standby', or null.
    power: function (done) {
      var http = require('http');
      var finished = false;
      function finish(v) { if (!finished) { finished = true; done(v); } }
      try {
        var req = http.get({ hostname: '127.0.0.1', port: 8001, path: '/api/v2/', timeout: 1500 }, function (res) {
          var body = '';
          res.on('data', function (c) { body += c; });
          res.on('end', function () {
            try { var d = JSON.parse(body).device || {}; finish(d.PowerState || null); } catch (e) { finish(null); }
          });
        });
        req.on('timeout', function () { req.abort(); finish(null); });
        req.on('error', function () { finish(null); });
      } catch (e) { finish(null); }
    },
    // How Glass Home is brought back: 'launch' (tizen.application.launch),
    // 'appcontrol' (launchAppControl, default operation) or 'rest' (the TV's
    // own launcher API on port 8001, as Smart Hub and phone remotes use).
    // Falls back to 'launch' if the chosen way fails.
    launchHome: function (why) {
      var how = (opts.launchMode && opts.launchMode(why)) || 'launch';
      function viaLaunch() {
        try {
          tizen.application.launch(opts.ownId, function () {}, function (e) {
            if (opts.report) opts.report('launch-failed', e && e.message);
          });
        } catch (e) { if (opts.report) opts.report('launch-failed', e && e.message); }
      }
      if (how === 'appcontrol') {
        try {
          tizen.application.launchAppControl(
            new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/default', null, null, null, null),
            opts.ownId, function () {}, viaLaunch);
          return;
        } catch (e) { return viaLaunch(); }
      }
      if (how === 'rest') {
        try {
          var http = require('http');
          var req = http.request({ hostname: '127.0.0.1', port: 8001, method: 'POST',
            path: '/api/v2/applications/' + encodeURIComponent(opts.ownId), timeout: 1500 }, function (res) {
            res.resume();
            if (res.statusCode !== 200) viaLaunch();
          });
          req.on('timeout', function () { req.abort(); });
          req.on('error', viaLaunch);
          req.end();
          return;
        } catch (e) { return viaLaunch(); }
      }
      viaLaunch();
    }
  };
}

module.exports = { createGuard: createGuard, tizenEnv: tizenEnv, looksLikeApp: looksLikeApp, RUNTIME_ALIASES: RUNTIME_ALIASES };
