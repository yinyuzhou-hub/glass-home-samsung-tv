/*
 * Family TV - the three home widgets above the dock: a rotating photo card,
 * a mini month calendar with today highlighted, and a Today agenda.
 *
 * Photos: the same list as the background (bundled, uploaded and the
 * optional remote manifest), handed over by home.js in a `gh-photos` event.
 * The card shows a different photo from the background and changes on its
 * own timer.
 *
 * Calendar: `calendar.feedUrl` in config.js, a JSON feed served by the NAS
 * home-hub (Phase 1). Shape:
 *   { "events": [ { "title": "Soccer", "start": "2026-11-29T09:00:00-08:00",
 *                   "end": "...", "allDay": false, "who": "Mia" } ] }
 * All-day events use a date ("2026-11-29") for start and an exclusive end.
 * With no feed the month still shows, and Today says when it will connect.
 *
 * Plain ES5: 2021 TVs run Chrome 76.
 */
(function () {
  'use strict';
  var GH = window.GH;
  var cfg = GH.config;
  var W = cfg.widgets || {};
  var root = document.getElementById('widgets');
  if (!root) return;
  if (W.enabled === false) { root.style.display = 'none'; return; }
  document.documentElement.classList.add('has-widgets');
  if (W.glass === true) document.documentElement.classList.add('glass-widgets');
  if (cfg.dock && cfg.dock.glass === false) document.documentElement.classList.add('solid-dock');

  var $ = function (id) { return document.getElementById(id); };
  var locale = cfg.locale || undefined;
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function dayKey(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function startOfDay(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); return x; }

  // ---------- photo card ----------
  var photoList = [];
  var photoLayers = [$('pw-a'), $('pw-b')];
  var photoFront = 0;
  var photoCurrent = null;
  var photoTimer = null;
  var photoEvery = W.photoIntervalMs || 20000;

  function bgUrl() {
    var img = document.querySelector('.bg-layer.show img');
    return img ? img.getAttribute('src') : null;
  }
  function nextPhoto() {
    if (!photoList.length) return null;
    var avoid = bgUrl();
    var pool = photoList.filter(function (p) { return p.url !== avoid && p.url !== photoCurrent; });
    if (!pool.length) pool = photoList;
    return pool[Math.floor(Math.random() * pool.length)];
  }
  function showPhoto() {
    var p = nextPhoto();
    if (!p) return;
    var img = new Image();
    img.onload = function () {
      var back = photoLayers[1 - photoFront];
      back.style.backgroundImage = 'url("' + p.url.replace(/"/g, '%22') + '")';
      back.classList.add('show');
      photoLayers[photoFront].classList.remove('show');
      photoFront = 1 - photoFront;
      photoCurrent = p.url;
    };
    img.onerror = function () {
      photoList = photoList.filter(function (x) { return x.url !== p.url; });
    };
    img.src = p.url;
  }
  function schedulePhotos() {
    clearInterval(photoTimer);
    photoTimer = setInterval(showPhoto, photoEvery);
  }
  document.addEventListener('gh-photos', function (e) {
    var first = !photoList.length;
    photoList = (e.detail || []).filter(function (p) { return p && p.url; });
    if (first) showPhoto();
  });
  var cap = $('pw-caption');
  if (cap) cap.textContent = W.photoCaption || 'Family photos';

  // ---------- calendar data ----------
  var events = [];
  var calStatus = 'off';             // off | loading | ok | error
  var calCfg = cfg.calendar || {};
  var calTimer = null;

  function parseWhen(s, allDay) {
    if (typeof s !== 'string') return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);   // a date: local midnight
    var d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }
  function normalise(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(0, 1000).map(function (e) {
      if (!e || typeof e.title !== 'string') return null;
      var allDay = e.allDay === true || /^\d{4}-\d{2}-\d{2}$/.test(e.start || '');
      var start = parseWhen(e.start, allDay);
      if (!start) return null;
      var end = parseWhen(e.end, allDay);
      if (!end || end <= start) end = allDay ? new Date(start.getTime() + 86400000) : start;
      return { title: e.title.slice(0, 120), who: typeof e.who === 'string' ? e.who.slice(0, 40) : '',
               start: start, end: end, allDay: allDay };
    }).filter(Boolean).sort(function (a, b) { return a.start - b.start; });
  }
  function loadCalendar() {
    var url = calCfg.feedUrl || (cfg.preview && GH.query && GH.query.calendar) || '';
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) { calStatus = 'off'; render(); return; }
    if (calStatus === 'off') calStatus = 'loading';
    GH.request('GET', url, undefined, 8000).then(function (r) {
      if (r.status === 200 && r.data) {
        events = normalise(r.data.events || r.data);
        calStatus = 'ok';
        GH.ls.set('fam.cal.v1', { at: Date.now(), events: r.data.events || r.data });
      } else if (calStatus !== 'ok') {
        calStatus = 'error';
      }
      render();
    });
  }
  (function fromCache() {
    var c = GH.ls.get('fam.cal.v1');
    if (c && c.events && calCfg.feedUrl && !cfg.preview) { events = normalise(c.events); calStatus = 'ok'; }
  }());

  function eventsOn(day) {
    var a = startOfDay(day).getTime();
    var b = a + 86400000;
    return events.filter(function (e) { return e.start.getTime() < b && e.end.getTime() > a; });
  }

  // ---------- mini month ----------
  function renderMonth(now) {
    var title = $('mm-title');
    var grid = $('mm-grid');
    title.textContent = now.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
    var weekStart = calCfg.weekStartsMonday ? 1 : 0;
    var heads = [];
    for (var i = 0; i < 7; i++) {
      var d = new Date(2023, 0, 1 + ((i + weekStart) % 7));   // Jan 1 2023 was a Sunday
      heads.push('<div class="mm-dow">' + esc(d.toLocaleDateString(locale, { weekday: 'narrow' })) + '</div>');
    }
    var first = new Date(now.getFullYear(), now.getMonth(), 1);
    var lead = (first.getDay() - weekStart + 7) % 7;
    var days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    var busy = {};
    if (calStatus === 'ok') {
      for (var dd = 1; dd <= days; dd++) {
        var day = new Date(now.getFullYear(), now.getMonth(), dd);
        if (eventsOn(day).length) busy[dd] = true;
      }
    }
    var cells = [];
    for (var b = 0; b < lead; b++) cells.push('<div class="mm-day blank"></div>');
    for (var n = 1; n <= days; n++) {
      var cls = 'mm-day' + (n === now.getDate() ? ' today' : '') + (busy[n] ? ' busy' : '') +
        (n < now.getDate() ? ' past' : '');
      cells.push('<div class="' + cls + '"><span>' + n + '</span></div>');
    }
    var rows = Math.ceil((lead + days) / 7);
    grid.style.gridTemplateRows = '40px repeat(' + rows + ', 1fr)';
    grid.innerHTML = heads.join('') + cells.join('');
  }

  // ---------- today ----------
  var timeFmt = null;
  try { timeFmt = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }); } catch (e) { timeFmt = null; }
  function fmtTime(d) { return timeFmt ? timeFmt.format(d) : d.toTimeString().slice(0, 5); }

  // Only touch the DOM when the text really changed (it is checked every minute).
  function setHtml(el, html) { if (el._html !== html) { el._html = html; el.innerHTML = html; } }
  function setNote(el, text) { if (el.textContent !== text) el.textContent = text; }

  function renderToday(now) {
    var list = $('today-list');
    var note = $('today-note');
    if (calStatus !== 'ok') {
      setHtml(list, '');
      setNote(note, calStatus === 'off' ? (W.todayEmptyText || 'The family calendar connects once the home hub is running.')
        : calStatus === 'loading' ? 'Loading the calendar…' : 'Can’t reach the calendar right now.');
      note.style.display = '';
      return;
    }
    var todays = eventsOn(now).filter(function (e) { return e.allDay || e.end > now; });
    var max = W.todayMax || 6;
    if (!todays.length) {
      // nothing left today: show tomorrow's first few, labelled
      var tmr = new Date(now.getTime() + 86400000);
      var next = eventsOn(tmr).slice(0, 3);
      setNote(note, next.length ? 'Nothing else today. Tomorrow:' : 'Nothing on the calendar today.');
      note.style.display = '';
      setHtml(list, next.map(function (e) { return row(e, null); }).join(''));
      return;
    }
    note.style.display = 'none';
    setHtml(list, todays.slice(0, max).map(function (e) { return row(e, now); }).join('') +
      (todays.length > max ? '<li class="more">+' + (todays.length - max) + ' more</li>' : ''));
  }
  // now: today's time, so an event already under way reads "Now".
  function row(e, now) {
    var on = now && !e.allDay && e.start <= now && e.end > now;
    return '<li' + (on ? ' class="now"' : '') + '><span class="ev-time">' +
      (e.allDay ? 'All day' : on ? 'Now' : esc(fmtTime(e.start))) + '</span>' +
      '<span class="ev-name">' + esc(e.title) + '</span>' +
      (e.who ? '<span class="ev-who">' + esc(e.who) + '</span>' : '') + '</li>';
  }

  // ---------- render loop ----------
  var lastDay = null;
  function render() {
    var now = new Date();
    lastDay = dayKey(now);
    renderMonth(now);
    renderToday(now);
  }
  function tick() {
    if (dayKey(new Date()) !== lastDay) render();
    else renderToday(new Date());   // drops events that have ended
  }

  var tickTimer = null;
  function startTimers() {
    clearInterval(tickTimer);
    clearInterval(calTimer);
    tickTimer = setInterval(tick, 60000);
    calTimer = setInterval(loadCalendar, calCfg.refreshMs || 10 * 60 * 1000);
    schedulePhotos();
  }
  function stopTimers() {
    clearInterval(tickTimer);
    clearInterval(calTimer);
    clearInterval(photoTimer);
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stopTimers(); return; }
    // Let Glass Home's first frame after an app draw before any work.
    (window.requestAnimationFrame || setTimeout)(function () {
      setTimeout(function () {
        if (document.hidden) return;
        render();
        loadCalendar();
        startTimers();
      }, 300);
    });
  });

  render();
  loadCalendar();
  startTimers();
  GH.widgets = { render: render, reloadCalendar: loadCalendar };
}());
