(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var sections = ['loading', 'link', 'home', 'done', 'problem'];
  var STORE = 'attendance-phone-key';
  var state = null;      // last answer from the server
  var pending = null;    // a tap that has not been confirmed yet
  var busy = false;
  var visible = 'loading';

  function show(id) { visible = id; sections.forEach(function (s) { $(s).hidden = s !== id; }); }
  function say(text) { $('message').textContent = text || ''; $('message').hidden = !text; }

  function format(ms, options) {
    options.timeZone = 'Asia/Kolkata';
    return new Intl.DateTimeFormat('en-IN', options).format(new Date(ms));
  }
  function time(ms) { return format(ms, { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase(); }
  function day(ms) { return format(ms, { weekday: 'long', day: 'numeric', month: 'long' }); }
  function dayAndTime(ms) { return format(ms, { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + time(ms); }

  function randomHex(bytes) {
    return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }
  function phoneKey() {
    var key = localStorage.getItem(STORE);
    if (!key) { key = randomHex(32); localStorage.setItem(STORE, key); }
    return key;
  }

  /** text/plain keeps this a "simple" request, which Apps Script needs for CORS. */
  function call(body) {
    var abort = new AbortController();
    var timer = setTimeout(function () { abort.abort(); }, 30000);
    body.key = phoneKey();
    return fetch(window.CHECKIN_API_URL, {
      method: 'POST', body: JSON.stringify(body), signal: abort.signal, redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }
    }).then(function (r) { return r.json(); }).finally(function () { clearTimeout(timer); });
  }

  function home(next) {
    state = next || state;
    $('name').textContent = 'Hi, ' + state.name;
    $('status').textContent = state.isIn ? "You're checked in" : "You're not checked in";
    $('since').textContent = state.isIn ? 'Since ' + dayAndTime(state.since) : '';
    $('missed').hidden = !state.missedCheckout;
    if (state.missedCheckout) {
      $('missed').textContent = 'There is no check-out for ' + dayAndTime(state.missedCheckout) + '. Tell your manager when you left.';
    }
    $('punch').className = state.next;
    $('punch').textContent = state.next === 'arrive' ? 'Arrive' : 'Leave';
    $('punch').disabled = false;
    $('recentBox').hidden = !state.recent.length;
    $('recent').replaceChildren.apply($('recent'), state.recent.map(function (e) {
      var li = document.createElement('li');
      [e.type === 'arrive' ? 'Arrived' : 'Left', dayAndTime(e.time)].forEach(function (t) {
        var span = document.createElement('span'); span.textContent = t; li.appendChild(span);
      });
      return li;
    }));
    show('home');
  }

  function load() {
    if (busy) return;
    say('');
    if (!window.CHECKIN_API_URL) return problem('This page is not set up yet. Add the web app URL to config.js.');
    var hasKey;
    try { hasKey = !!localStorage.getItem(STORE); phoneKey(); } catch (e) {
      return problem('This browser is blocking saved data. Turn off private browsing and open the page again.');
    }
    if (!hasKey) return show('link');
    if (!state) show('loading');
    busy = true;
    call({ action: 'status' }).then(function (r) {
      busy = false;
      if (r.ok) home(r);
      else if (r.error === 'not_linked') { state = null; show('link'); }
      else problem(r.message);
    }).catch(function () { busy = false; problem('Check your internet connection and try again.'); });
  }
  function problem(text) { $('problemText').textContent = text; show('problem'); }

  $('linkForm').onsubmit = function (event) {
    event.preventDefault();
    if (busy) return;
    busy = true; say('');
    $('linkButton').disabled = true; $('linkButton').textContent = 'Linking…';
    call({ action: 'link', code: $('code').value }).then(function (r) {
      if (r.ok) { $('code').value = ''; home(r); } else say(r.message);
    }).catch(function () { say('No connection. Please try again.'); }).finally(function () {
      busy = false; $('linkButton').disabled = false; $('linkButton').textContent = 'Link this phone';
    });
  };

  /** Resolves with a position, or null if refused, unavailable or too slow. */
  function getPosition() {
    return new Promise(function (resolve) {
      if (!navigator.geolocation) return resolve(null);
      var giveUp = setTimeout(function () { resolve(null); }, 25000); // permission box left unanswered
      navigator.geolocation.getCurrentPosition(function (p) {
        clearTimeout(giveUp);
        resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
      }, function () { clearTimeout(giveUp); resolve(null); },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
    });
  }

  $('punch').onclick = function () {
    if (busy || !state) return;
    busy = true; say('');
    // Keep the same ID when retrying, so a lost reply can never create a second record.
    if (!pending || pending.type !== state.next) pending = { type: state.next, requestId: randomHex(16) };
    $('punch').disabled = true;
    $('punch').textContent = 'Checking location…';
    getPosition().then(function (position) {
      $('punch').textContent = 'Saving…';
      return call({ action: 'punch', type: pending.type, requestId: pending.requestId, position: position });
    }).then(function (r) {
      busy = false;
      if (r.ok) { pending = null; state = r; confirmSaved(r); return; }
      if (r.error === 'not_linked') { pending = null; state = null; show('link'); say(r.message); return; }
      if (r.state) { pending = null; home(r.state); } else home();
      say(r.message);
    }).catch(function () {
      busy = false;
      home();
      say('Not confirmed. We could not reach the server. Tap ' + (state.next === 'arrive' ? 'Arrive' : 'Leave') + ' again; it will not be counted twice.');
    });
  };

  function confirmSaved(r) {
    var arrived = r.saved.type === 'arrive';
    $('doneTitle').textContent = arrived ? "You're checked in" : "You're checked out";
    $('doneTime').textContent = (arrived ? 'Arrived at ' : 'Left at ') + time(r.saved.time);
    $('doneName').textContent = r.name + ', ' + day(r.saved.time);
    var note = r.saved.duplicate ? 'This was already saved, so it was not counted twice.' : '';
    if (r.saved.flag) {
      note = (r.saved.flag === 'No location' ? 'Saved without your location. ' :
        r.saved.flag === 'Outside office area' ? 'Saved, but you seem to be away from the office. ' : 'Saved. ') + 'Your manager will review it.';
    }
    $('doneNote').textContent = note; $('doneNote').hidden = !note;
    show('done');
    $('doneTitle').focus();
  }
  $('doneButton').onclick = function () { home(); };
  $('retry').onclick = load;

  // A phone may show an old copy of the page, so refresh whenever it comes back.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && (visible === 'home' || visible === 'done')) load();
  });
  window.addEventListener('pageshow', function (e) { if (e.persisted && visible !== 'link') load(); });
  load();
})();
