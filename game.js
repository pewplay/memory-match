/* Memory Match by PewPlay — original PewPlay game, revised.
   Original solo game kept: Easy 4x3, Normal 4x4, Hard 5x4 boards, moves
   counted per pair of flips, timer, best (moves, then time) saved per board.
   Old save keys kept with the same formats: level, best-easy/normal/hard,
   muted. The emoji faces are replaced by original SVG pictures drawn in
   index.html (star, moon, sun, heart, leaf, bell, key, crown, gem, flower,
   anchor, rocket), each with its own shape and name.
   Added for two (12/12 rule): vs Computer (Forgetful/Sharp/Eagle-eyed =
   remembers each revealed card with probability 25/50/80%, calibrated in
   simulation), 2 players on this device, and Online with the common lobby.
   Duel rules: a found pair stays yours and earns another turn; most pairs
   wins, draws are possible. Turn-based multiplayer: no pewplay-net.js, no
   latency rule 4a, no lag-test. Online the host arbitrates every flip and
   the snapshot sent to the guest contains a card's face only once that card
   is face up or matched — face-down faces never leave the host.
   Rifacimento: parlor card-table identity, zero bars (turn panel top-left,
   big scoreboard top-centre, red fullscreen top-right also in menu, mini
   ping bottom-left online only), cards tapped directly, no touch buttons. */
(function () {
  'use strict';

  var GAME_ID = 'memory-match';
  var LEVELS = {
    easy:   { cols: 4, rows: 3, label: 'Easy' },
    normal: { cols: 4, rows: 4, label: 'Normal' },
    hard:   { cols: 5, rows: 4, label: 'Hard' }
  };
  var FACES = [
    { id: 'star', name: 'Star' }, { id: 'moon', name: 'Moon' },
    { id: 'sun', name: 'Sun' }, { id: 'heart', name: 'Heart' },
    { id: 'leaf', name: 'Leaf' }, { id: 'bell', name: 'Bell' },
    { id: 'key', name: 'Key' }, { id: 'crown', name: 'Crown' },
    { id: 'gem', name: 'Gem' }, { id: 'flower', name: 'Flower' },
    { id: 'anchor', name: 'Anchor' }, { id: 'rocket', name: 'Rocket' }
  ];
  var CPU_NAMES = ['Forgetful', 'Sharp', 'Eagle-eyed'];
  var CPU_P = [0.25, 0.5, 0.8];       // chance to remember a revealed card
  var MARKS = { 1: '●', 2: '■' };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function store(k, v) {
    try {
      if (v === undefined) {
        var raw = localStorage.getItem(GAME_ID + ':' + k);
        return raw === null ? null : JSON.parse(raw);
      }
      if (v === null) localStorage.removeItem(GAME_ID + ':' + k);
      else localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) { /* storage full or blocked */ }
    return null;
  }
  function shuffled(a) {
    a = a.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = (Math.random() * (i + 1)) | 0, t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function fmtTime(s) {
    s = Math.floor(s);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  /* ---------- sound (WebAudio, from code) ---------- */
  var muted = store('muted') === true;
  var AC = null, master = null;
  function audio() {
    if (!AC) {
      try {
        AC = new (window.AudioContext || window.webkitAudioContext)();
        master = AC.createGain(); master.gain.value = 0.5; master.connect(AC.destination);
      } catch (e) { AC = null; }
    }
    if (AC && AC.state === 'suspended') AC.resume();
    return AC;
  }
  function tone(freq, dur, type, vol, slide, delay) {
    if (muted || !audio()) return;
    var t0 = AC.currentTime + (delay || 0);
    var o = AC.createOscillator(), g = AC.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t0 + dur);
    g.gain.setValueAtTime(vol || 0.08, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function sClick() { tone(660, 0.07, 'triangle', 0.04); }
  function sFlip() { tone(520, 0.06, 'triangle', 0.05, 760); }
  function sMatch() { [659, 880].forEach(function (f, i) { tone(f, 0.14, 'triangle', 0.08, null, i * 0.07); }); }
  function sMiss() { tone(300, 0.12, 'sine', 0.05, 220); }
  function sBad() { tone(170, 0.08, 'square', 0.04); }
  function sWin() { [523, 659, 784, 1046].forEach(function (f, i) { tone(f, 0.2, 'triangle', 0.07, null, i * 0.11); }); }
  function sLose() { tone(330, 0.28, 'triangle', 0.06, 196); }

  /* ---------- state ---------- */
  var level = store('level');
  if (!LEVELS[level]) level = 'normal';
  var cpuLevel = clamp(store('cpu') || 0, 0, 2);
  var mode = 'solo';                  // solo | cpu | duo | online
  var playing = false, paused = false, panelOpen = false;
  var room = null, hostSeat = 1, mySeat = 1;
  var stateSeq = 0, appliedSeq = 0;
  var againMe = false, againPeer = false;
  var timers = [], counted = false, gameId = 0;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false;
  var hiddenSince = 0;
  var msg = '';
  var cpuMem = {};                    // position -> face index the computer remembers
  var cpuPlan = -1;                   // planned second card of a known pair
  var S = null;                       // authoritative state (local modes / online host)
  var G = null;                       // guest snapshot view (online guest)

  var startEl = $('start'), stageEl = $('stage'), hudEl = $('hud');
  var boardEl = $('board'), resultEl = $('result');
  var hudTurn = $('hud-turn'), hudScore = $('hud-score'), hudExtra = $('hud-extra');
  var hudMode = $('hud-mode'), sbLabel = $('sb-label');
  var recordEl = $('record');
  var cardEls = [], builtFor = '';

  function view() { return (mode === 'online' && mySeat !== hostSeat) ? G : S; }
  function pairsTotal(v) { return LEVELS[v.level].cols * LEVELS[v.level].rows / 2; }
  function names() {
    if (mode === 'solo') return { 1: 'You', 2: '' };
    if (mode === 'cpu') return { 1: 'You', 2: 'Computer' };
    if (mode === 'duo') return { 1: 'Player 1', 2: 'Player 2' };
    var n = {}; n[mySeat] = 'You'; n[3 - mySeat] = 'Rival'; return n;
  }
  function isYou(seat) {
    if (mode === 'solo' || mode === 'cpu') return seat === 1;
    if (mode === 'online') return seat === mySeat;
    return false;
  }
  function after(sec, fn) { timers.push({ t: sec, fn: fn }); }

  function resetGame() {
    var lv = LEVELS[level], pairs = lv.cols * lv.rows / 2;
    var faces = shuffled(FACES.map(function (_, i) { return i; })).slice(0, pairs);
    var deck = shuffled(faces.concat(faces));
    S = {
      level: level, faces: deck,
      matched: deck.map(function () { return 0; }),
      open: [], turn: 1, scores: { 1: 0, 2: 0 },
      moves: 0, seconds: 0, phase: 'choose', over: false, winner: 0,
      last: { kind: 'start' }
    };
    cpuMem = {}; cpuPlan = -1;
    msg = mode === 'solo' ? 'Flip two cards and find the pairs.'
      : names()[1] + ' start' + (isYou(1) ? '' : 's') + ' — flip two cards.';
    if (mode === 'online' && mySeat !== 1) msg = 'Your rival starts — flip two cards.';
  }

  /* ---------- rendering ---------- */
  function buildBoard(v) {
    var lv = LEVELS[v.level];
    boardEl.style.setProperty('--cols', lv.cols);
    boardEl.style.setProperty('--ratio', String(0.82 * lv.cols / lv.rows));
    boardEl.innerHTML = '';
    cardEls = v.faces.map(function (_, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'card';
      b.dataset.i = i;
      b.innerHTML = '<span class="card__inner">' +
        '<span class="card__side card__back"><svg viewBox="0 0 100 100" aria-hidden="true"><use href="#f-star"/></svg></span>' +
        '<span class="card__side card__face"><svg viewBox="0 0 100 100" aria-hidden="true"><use href=""/></svg></span>' +
        '</span><span class="card__owner" aria-hidden="true"></span>';
      b.addEventListener('click', function () { onCard(i); });
      boardEl.appendChild(b);
      return b;
    });
    builtFor = v.level + ':' + v.faces.length + ':' + gameId;
  }
  function render() {
    var v = view();
    if (!v) return;
    if (builtFor !== v.level + ':' + v.faces.length + ':' + gameId ||
        cardEls.length !== v.faces.length) buildBoard(v);
    var n = names();
    v.faces.forEach(function (face, i) {
      var el = cardEls[i], owner = v.matched[i], isOpen = v.open.indexOf(i) >= 0;
      var shown = owner > 0 || isOpen;
      el.classList.toggle('is-open', isOpen);
      el.classList.toggle('is-done', owner > 0);
      el.classList.toggle('owner1', owner === 1 && mode !== 'solo');
      el.classList.toggle('owner2', owner === 2 && mode !== 'solo');
      el.setAttribute('aria-disabled', String(owner > 0 || isOpen));
      var use = el.querySelector('.card__face use');
      if (shown && face !== null && face !== undefined) {
        use.setAttribute('href', '#f-' + FACES[face].id);
        el.setAttribute('aria-label', 'Card ' + (i + 1) + ': ' + FACES[face].name +
          (owner ? ', pair found' + (mode === 'solo' ? '' : ' by ' + n[owner]) : ''));
      } else {
        el.setAttribute('aria-label', 'Card ' + (i + 1));
        if (use.getAttribute('href')) {
          // let the flip-back animation finish before the face leaves the DOM
          var u = use;
          setTimeout(function () {
            var vv = view();
            if (vv && !vv.matched[i] && vv.open.indexOf(i) < 0) u.setAttribute('href', '');
          }, reduced ? 30 : 430);
        }
      }
      el.querySelector('.card__owner').textContent =
        owner > 0 && mode !== 'solo' ? MARKS[owner] : '';
    });
    // HUD
    var total = pairsTotal(v);
    if (mode === 'solo') {
      hudTurn.textContent = 'Solo · ' + LEVELS[v.level].label;
      hudMode.classList.remove('p2');
      sbLabel.textContent = 'Pairs found';
      hudScore.textContent = v.scores[1] + ' / ' + total;
      var best = store('best-' + v.level);
      hudExtra.textContent = 'Moves ' + v.moves + ' · ' + fmtTime(v.seconds) +
        (best ? ' · Best ' + best.moves + ' · ' + fmtTime(best.seconds) : '');
    } else {
      hudTurn.textContent = v.over ? 'Game over'
        : MARKS[v.turn] + ' ' + (isYou(v.turn) ? 'Your turn' : n[v.turn] + '…');
      hudMode.classList.toggle('p2', v.turn === 2 && !v.over);
      sbLabel.textContent = 'Pairs won';
      hudScore.textContent = MARKS[1] + ' ' + v.scores[1] + ' — ' + v.scores[2] + ' ' + MARKS[2];
      hudExtra.textContent = 'Pairs left ' + (total - v.scores[1] - v.scores[2]) +
        ' · Moves ' + v.moves;
    }
    resultEl.textContent = msg;
  }

  /* ---------- computer memory ---------- */
  function cpuObserve(pos) {
    if (mode !== 'cpu' || !S) return;
    if (Math.random() < CPU_P[cpuLevel]) cpuMem[pos] = S.faces[pos];
  }
  function cpuKnownPair() {
    var seen = {};
    for (var pos in cpuMem) {
      var i = +pos;
      if (S.matched[i] || S.open.indexOf(i) >= 0) continue;
      if (seen[cpuMem[pos]] !== undefined) return [seen[cpuMem[pos]], i];
      seen[cpuMem[pos]] = i;
    }
    return null;
  }
  function cpuUnknown(exclude) {
    var opts = [];
    S.faces.forEach(function (_, i) {
      if (!S.matched[i] && S.open.indexOf(i) < 0 && i !== exclude &&
          cpuMem[i] === undefined) opts.push(i);
    });
    if (!opts.length) {
      S.faces.forEach(function (_, i) {
        if (!S.matched[i] && S.open.indexOf(i) < 0 && i !== exclude) opts.push(i);
      });
    }
    return opts.length ? opts[(Math.random() * opts.length) | 0] : -1;
  }
  function scheduleCpu() {
    if (mode !== 'cpu' || !S || S.over || S.turn !== 2 || S.phase !== 'choose') return;
    var id = gameId;
    after(reduced ? 0.25 : 0.7, function () {
      if (id !== gameId || mode !== 'cpu' || !S || S.over || S.turn !== 2) return;
      if (S.open.length === 0) {
        var kp = cpuKnownPair();
        if (kp) { cpuPlan = kp[1]; doFlip(2, kp[0]); }
        else { cpuPlan = -1; doFlip(2, cpuUnknown(-1)); }
      } else if (S.open.length === 1) {
        var first = S.open[0], mate = -1;
        if (cpuPlan >= 0 && !S.matched[cpuPlan]) mate = cpuPlan;
        else {
          for (var pos in cpuMem) {
            if (+pos !== first && cpuMem[pos] === S.faces[first] && !S.matched[pos]) mate = +pos;
          }
        }
        cpuPlan = -1;
        doFlip(2, mate >= 0 ? mate : cpuUnknown(first));
      }
    });
  }

  /* ---------- flipping ---------- */
  function doFlip(seat, i) {
    if (!S || S.over || S.phase !== 'choose' || seat !== S.turn) return false;
    if (i < 0 || i >= S.faces.length || S.matched[i] || S.open.indexOf(i) >= 0) return false;
    S.open.push(i);
    cpuObserve(i);
    sFlip();
    var n = names(), faceName = FACES[S.faces[i]].name;
    if (S.open.length === 1) {
      S.last = { kind: 'flip', seat: seat, face: faceName };
      msg = mode === 'solo' ? faceName + ' — find its pair.'
        : (isYou(seat) ? 'You' : n[seat]) + ' flipped ' + faceName + '. One more card.';
      broadcast(); render();
      scheduleCpu();
      return true;
    }
    S.moves++;
    S.phase = 'busy';
    var a = S.open[0], b = S.open[1];
    if (S.faces[a] === S.faces[b]) {
      S.last = { kind: 'match', seat: seat, face: faceName };
      msg = (mode === 'solo' ? 'Pair of ' + faceName + 's!'
        : (isYou(seat) ? 'You' : n[seat]) + ' found the ' + faceName + ' pair — extra turn.');
      broadcast(); render();
      var id1 = gameId;
      after(reduced ? 0.15 : 0.5, function () { if (id1 === gameId) resolveMatch(seat); });
    } else {
      S.last = { kind: 'mismatch', seat: seat, face: faceName };
      msg = 'No match.';
      broadcast(); render();
      var id2 = gameId;
      after(reduced ? 0.3 : 1.0, function () { if (id2 === gameId) resolveMismatch(seat); });
    }
    return true;
  }
  function resolveMatch(seat) {
    if (!S || S.phase !== 'busy' || S.open.length !== 2) return;
    var a = S.open[0], b = S.open[1];
    S.matched[a] = S.matched[b] = seat;
    S.scores[seat]++;
    delete cpuMem[a]; delete cpuMem[b];
    S.open = [];
    S.phase = 'choose';
    [a, b].forEach(function (i) {
      if (cardEls[i]) {
        cardEls[i].classList.add('just-matched');
        setTimeout(function () { if (cardEls[i]) cardEls[i].classList.remove('just-matched'); }, 450);
      }
    });
    sMatch();
    var total = pairsTotal(S);
    if (S.scores[1] + S.scores[2] >= total) { finish(); return; }
    if (mode === 'solo') {
      msg = 'Pair found — ' + (total - S.scores[1]) + ' to go.';
    }
    broadcast(); render(); saveContinue();
    scheduleCpu();
  }
  function resolveMismatch(seat) {
    if (!S || S.phase !== 'busy' || S.open.length !== 2) return;
    S.open = [];
    S.phase = 'choose';
    if (mode !== 'solo') S.turn = 3 - seat;
    sMiss();
    var n = names();
    msg = mode === 'solo' ? 'No match — remember those two.'
      : 'No match. ' + (isYou(S.turn) ? 'Your turn.' : n[S.turn] + ' to play.');
    broadcast(); render(); saveContinue();
    scheduleCpu();
  }
  function finish() {
    S.over = true;
    S.phase = 'over';
    if (mode === 'solo') {
      S.winner = 1;
      var prev = store('best-' + S.level);
      var secs = Math.floor(S.seconds);
      var record = !prev || S.moves < prev.moves ||
        (S.moves === prev.moves && secs < prev.seconds);
      if (record && !counted) store('best-' + S.level, { moves: S.moves, seconds: secs });
      S.record = record;
    } else {
      S.winner = S.scores[1] === S.scores[2] ? 3 : (S.scores[1] > S.scores[2] ? 1 : 2);
      if (mode === 'cpu' && !counted) {
        var st = store('stats-' + cpuLevel) || { w: 0, l: 0, d: 0 };
        if (S.winner === 1) st.w++; else if (S.winner === 2) st.l++; else st.d++;
        store('stats-' + cpuLevel, st);
      }
    }
    counted = true;
    store('save', null);
    msg = 'Board cleared!';
    broadcast(); render();
    if (mode === 'solo' || S.winner === 3 || isYou(S.winner)) sWin(); else sLose();
    after(reduced ? 0.2 : 0.8, gameOverPanel);
  }

  function onCard(i) {
    if (!playing || panelOpen) return;
    var v = view();
    if (!v || v.over) return;
    if (v.matched[i]) { msg = 'That pair is already found.'; sBad(); render(); return; }
    if (v.open.indexOf(i) >= 0) { msg = 'That card is already face up.'; sBad(); render(); return; }
    if (mode === 'online' && mySeat !== hostSeat) {
      // guest: send the intention, the host arbitrates (also out of turn)
      var m = { k: 'flip', i: i };
      if (room && !room.sendDirect(m, { reliable: true })) room.send('flip', m);
      if (v.turn !== mySeat) { msg = 'It is your rival’s turn.'; sBad(); render(); }
      else if (v.phase !== 'choose') { msg = 'Wait for the cards to flip back.'; render(); }
      return;
    }
    if (mode === 'cpu' && S.turn === 2) { msg = 'The computer is playing…'; sBad(); render(); return; }
    if (mode === 'online' && S.turn !== mySeat) { msg = 'It is your rival’s turn.'; sBad(); render(); return; }
    if (S.phase !== 'choose') { msg = 'Wait for the cards to flip back.'; render(); return; }
    var seat = mode === 'duo' ? S.turn : (mode === 'online' ? mySeat : 1);
    doFlip(seat, i);
  }

  /* ---------- panels ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, title, text, primary, pf, secondary, sf) {
    $('ov-title').textContent = eyebrow;
    $('ov-name').textContent = title;
    $('ov-text').textContent = text;
    $('ov-primary').textContent = primary;
    $('ov-secondary').textContent = secondary;
    primaryFn = pf; secondaryFn = sf;
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    $('overlay').classList.remove('hidden');
    panelOpen = true;
    $('ov-primary').focus();
  }
  function hidePanel() {
    $('overlay').classList.add('hidden');
    panelOpen = false;
    if (mode !== 'online') paused = false;
  }
  $('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  $('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function gameOverPanel() {
    var v = view();
    if (!v || !v.over || panelOpen) return;
    var n = names(), title, lines;
    if (mode === 'solo') {
      title = 'You did it!';
      lines = v.moves + ' moves in ' + fmtTime(v.seconds) +
        (v.record ? '\nNew record!' : '');
      var best = store('best-' + v.level);
      if (best) lines += '\nBest on ' + LEVELS[v.level].label + ': ' +
        best.moves + ' moves · ' + fmtTime(best.seconds);
    } else {
      title = v.winner === 3 ? 'Draw!'
        : mode === 'duo' ? n[v.winner] + ' wins!'
        : isYou(v.winner) ? 'You win!' : n[v.winner] + ' wins';
      lines = MARKS[1] + ' ' + n[1] + ' ' + v.scores[1] + ' pairs\n' +
              MARKS[2] + ' ' + n[2] + ' ' + v.scores[2] + ' pairs' +
              '\n' + v.moves + ' moves in all';
      if (mode === 'cpu') {
        var st = store('stats-' + cpuLevel) || { w: 0, l: 0, d: 0 };
        lines += '\n' + CPU_NAMES[cpuLevel] + ': ' + st.w + ' wins · ' +
          st.l + ' losses · ' + st.d + ' draws';
      }
      if (mode === 'online') lines += '\nPlay again if your rival agrees too — you swap sides.';
    }
    showPanel('Game over', title, lines,
      'Play again', function () {
        hidePanel();
        if (mode === 'online') requestRematch();
        else startLocal(mode);
      },
      'Main menu', openMenu);
  }

  /* ---------- online: host arbitrates flips (turn-based) ---------- */
  function snapshot() {
    return {
      seq: ++stateSeq, hostSeat: hostSeat, level: S.level,
      // a face is sent only while its card is face up or matched
      faces: S.faces.map(function (f, i) {
        return (S.matched[i] || S.open.indexOf(i) >= 0) ? f : null;
      }),
      matched: S.matched, open: S.open, turn: S.turn, scores: S.scores,
      moves: S.moves, phase: S.phase, over: S.over, winner: S.winner,
      last: S.last
    };
  }
  function broadcast() { if (room && room.isHost && S) room.replaceState(snapshot()); }
  function sendProbe(k, t) {
    if (!room) return;
    try { if (!room.sendDirect({ k: k, t: t }, { reliable: true })) room.send(k, { k: k, t: t }); }
    catch (e) { /* ping is best-effort */ }
  }
  function hostReceive(m) {
    if (!room || !S) return;
    if (m.k === 'ping') { sendProbe('pong', m.t); return; }
    if (m.k === 'pong') {
      if (m.t) { var rtt = performance.now() - m.t; netRtt = netRtt == null ? rtt : netRtt + (rtt - netRtt) * 0.4; syncPing(); }
      return;
    }
    if (!room.isHost) return;
    var guestSeat = 3 - hostSeat;
    if (m.k === 'flip') {
      if (S.turn === guestSeat) doFlip(guestSeat, m.i | 0);  // validates card and phase
    } else if (m.k === 'again') { againPeer = true; checkRematch(); }
  }
  // Firebase RTDB (relay) drops null values and empty arrays/objects and
  // stores arrays as objects with numeric keys: a snapshot sent with
  // open: [] and every face null arrives with no open and no faces field
  // at all, and a partly-revealed faces array arrives as a sparse object.
  // Normalize everything array-like on receipt, preserving card indexes
  // (the direct WebRTC path preserves JSON, the relay path does not).
  function asArray(v) {
    var out = [];
    if (Array.isArray(v)) return v.slice();
    if (v && typeof v === 'object') {
      Object.keys(v).forEach(function (k) {
        if (/^\d+$/.test(k)) out[+k] = v[k];
      });
    }
    return out;
  }
  function normalizeSnapshot(snap) {
    snap.faces = asArray(snap.faces);
    snap.matched = asArray(snap.matched);
    snap.open = asArray(snap.open).filter(function (i) { return typeof i === 'number'; });
    var n = Math.max(snap.faces.length, snap.matched.length);
    for (var i = 0; i < n; i++) {
      if (snap.faces[i] === undefined) snap.faces[i] = null;   // face-down: never sent
      if (snap.matched[i] === undefined) snap.matched[i] = 0;
    }
    snap.scores = snap.scores && typeof snap.scores === 'object' ? snap.scores : {};
    snap.scores[1] = snap.scores[1] | 0;
    snap.scores[2] = snap.scores[2] | 0;
    snap.hostSeat = snap.hostSeat === 2 ? 2 : 1;
    if (!LEVELS[snap.level]) snap.level = level;
    snap.turn = snap.turn === 2 ? 2 : 1;
    snap.moves = snap.moves | 0;
    snap.phase = typeof snap.phase === 'string' ? snap.phase : 'choose';
    snap.over = !!snap.over;
    snap.winner = snap.winner | 0;
    if (!snap.last || typeof snap.last !== 'object') snap.last = { kind: 'start' };
    return snap;
  }
  function applySnapshot(snap) {
    if (!snap || snap.seq <= appliedSeq) return;
    if (room && room.isHost) { appliedSeq = snap.seq; return; }
    snap = normalizeSnapshot(snap);
    var wasOver = G && G.over;
    appliedSeq = snap.seq; G = snap;
    hostSeat = snap.hostSeat; mySeat = 3 - hostSeat; level = snap.level;
    var n = names();
    if (snap.over) msg = 'Board cleared!';
    else if (snap.last && snap.last.kind === 'match') {
      msg = (isYou(snap.last.seat) ? 'You' : n[snap.last.seat]) +
        ' found the ' + snap.last.face + ' pair — extra turn.';
      sMatch();
    } else if (snap.last && snap.last.kind === 'mismatch' && snap.phase === 'choose') {
      msg = 'No match. ' + (isYou(snap.turn) ? 'Your turn.' : n[snap.turn] + ' to play.');
    } else if (snap.last && snap.last.kind === 'flip') {
      msg = (isYou(snap.last.seat) ? 'You' : n[snap.last.seat]) +
        ' flipped ' + snap.last.face + '. One more card.';
      sFlip();
    } else if (snap.last && snap.last.kind === 'start') {
      msg = isYou(snap.turn) ? 'You start — flip two cards.' : 'Your rival starts — flip two cards.';
    }
    if (!snap.over && panelOpen) hidePanel();   // rematch started
    if (!snap.over) { againMe = false; againPeer = false; }
    render();
    if (snap.over && !wasOver) {
      if (snap.winner === 3 || isYou(snap.winner)) sWin(); else sLose();
      after(reduced ? 0.2 : 0.8, gameOverPanel);
    }
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Game over', 'Rematch?', 'Waiting for your rival to accept the rematch…',
      'Waiting…', function () {}, 'Leave game', openMenu);
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel(); counted = false; timers = []; gameId++;
    hostSeat = 3 - hostSeat;               // swap sides for the rematch
    mySeat = hostSeat;
    resetGame();                           // Coral (now the guest) starts
    broadcast(); render();
  }
  function startOnline(r) {
    room = r; mode = 'online'; hostSeat = 1;
    mySeat = r.isHost ? 1 : 2;
    playing = true; paused = false; counted = false;
    againMe = false; againPeer = false; timers = []; gameId++;
    stateSeq = 0; appliedSeq = 0; G = null; waitingShown = false;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    netRtt = null; syncPing();
    store('played', (store('played') || 0) + 1);
    showStage();
    if (r.isHost) {
      resetGame();
      broadcast(); render();
    } else {
      msg = 'Setting up the board…';
      resultEl.textContent = msg;
    }
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    function onMsg(m) {
      if (!m || m.mine) return;
      lastPeerSeen = performance.now();
      var d = m.d || m;
      if (!d.k && m.type) d = { k: m.type, i: d.i };
      hostReceive(d);
    }
    r.on('event', onMsg);
    r.on('direct-message', onMsg);
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    sendProbe('ping', performance.now());
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', 'Game over', text, 'Main menu', openMenu, 'Main menu', openMenu);
  }
  function leaveOnline() {
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
    netRtt = null; syncPing();
  }

  /* ---------- screens / save ---------- */
  function showStage() {
    $('btn-pause').style.visibility = 'visible';
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); hudEl.classList.remove('hidden');
    hidePanel();
  }
  function saveContinue() {
    if (mode === 'online' || !S || S.over || S.open.length || S.phase !== 'choose') return;
    if (!S.moves && !S.scores[1] && !S.scores[2]) return;
    store('save', {
      mode: mode, level: S.level, cpuLevel: cpuLevel, faces: S.faces,
      matched: S.matched, turn: S.turn, scores: S.scores, moves: S.moves,
      seconds: Math.floor(S.seconds), mem: cpuMem
    });
  }
  function startLocal(m) {
    leaveOnline();
    mode = m; playing = true; paused = false; counted = false; timers = []; gameId++;
    hostSeat = 1; mySeat = 1;
    store('played', (store('played') || 0) + 1);
    showStage();
    resetGame();
    render();
  }
  function continueGame() {
    var sv = store('save');
    if (!sv || !sv.faces) return;
    leaveOnline();
    mode = ['solo', 'cpu', 'duo'].indexOf(sv.mode) >= 0 ? sv.mode : 'solo';
    level = LEVELS[sv.level] ? sv.level : 'normal';
    cpuLevel = clamp(sv.cpuLevel || 0, 0, 2);
    playing = true; paused = false; counted = false; timers = []; gameId++;
    hostSeat = 1; mySeat = 1;
    showStage();
    S = {
      level: level, faces: sv.faces.slice(), matched: sv.matched.slice(),
      open: [], turn: sv.turn === 2 ? 2 : 1,
      scores: { 1: sv.scores[1] || 0, 2: sv.scores[2] || 0 },
      moves: sv.moves || 0, seconds: sv.seconds || 0,
      phase: 'choose', over: false, winner: 0, last: { kind: 'start' }
    };
    cpuMem = sv.mem || {}; cpuPlan = -1;
    msg = mode === 'solo' ? 'Welcome back — find the pairs.'
      : (isYou(S.turn) ? 'Your turn.' : names()[S.turn] + ' to play.');
    syncSegs();
    render();
    scheduleCpu();
  }
  function openMenu() {
    saveContinue();
    leaveOnline();
    playing = false; paused = false; timers = []; gameId++;
    $('btn-pause').style.visibility = 'hidden';
    hidePanel();
    stageEl.classList.add('hidden'); hudEl.classList.add('hidden');
    startEl.classList.remove('hidden');
    updateRecord(); syncContinue();
  }
  function pauseGame() {
    if (!playing || panelOpen) return;
    var v = view(); if (!v || v.over) return;
    if (mode === 'online') {
      showPanel('Paused', 'Memory Match', 'Online games keep going — the board can still play.',
        'Resume', hidePanel, 'Leave game', openMenu);
    } else {
      paused = true;
      showPanel('Paused', 'Memory Match',
        mode === 'solo'
          ? 'Pairs ' + v.scores[1] + '/' + pairsTotal(v) + ' · ' + v.moves +
            ' moves · ' + fmtTime(v.seconds) + '.'
          : MARKS[1] + ' ' + v.scores[1] + ' — ' + v.scores[2] + ' ' + MARKS[2] + ' pairs.',
        'Resume', hidePanel, 'Main menu', openMenu);
    }
  }
  function updateRecord() {
    var best = store('best-' + level);
    var st = store('stats-' + cpuLevel) || { w: 0, l: 0, d: 0 };
    var played = store('played') || 0;
    var bits = [];
    if (best) bits.push(LEVELS[level].label + ' best: ' + best.moves +
      ' moves · ' + fmtTime(best.seconds));
    if (st.w || st.l || st.d) bits.push(CPU_NAMES[cpuLevel] + ': ' + st.w +
      ' wins · ' + st.l + ' losses · ' + st.d + ' draws');
    if (played) bits.push('games started: ' + played);
    recordEl.textContent = bits.join(' · ');
  }
  function syncContinue() {
    var sv = store('save');
    var btn = $('btn-continue');
    if (sv && sv.faces) {
      btn.classList.remove('hidden');
      var label = sv.mode === 'cpu' ? 'vs Computer'
        : sv.mode === 'duo' ? '2-player' : 'Solo';
      btn.textContent = 'Continue ' + label + ' game · ' +
        (sv.mode === 'solo'
          ? (sv.scores[1] || 0) + ' pairs · ' + (sv.moves || 0) + ' moves'
          : (sv.scores[1] || 0) + ' – ' + (sv.scores[2] || 0) + ' pairs');
    } else btn.classList.add('hidden');
  }
  function segGroup(selector, attr, apply) {
    document.querySelectorAll(selector).forEach(function (b) {
      b.addEventListener('click', function () {
        apply(b.dataset[attr]); sClick(); syncSegs(); b.blur();
      });
    });
  }
  function syncSegs() {
    document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
      b.classList.toggle('on', b.dataset.level === level);
      b.setAttribute('aria-pressed', String(b.dataset.level === level));
    });
    document.querySelectorAll('.seg-btn.cpu').forEach(function (b) {
      b.classList.toggle('on', +b.dataset.cpu === cpuLevel);
      b.setAttribute('aria-pressed', String(+b.dataset.cpu === cpuLevel));
    });
    updateRecord();
  }
  segGroup('.seg-btn.lvl', 'level', function (v) { level = v; store('level', v); });
  segGroup('.seg-btn.cpu', 'cpu', function (v) { cpuLevel = +v; store('cpu', cpuLevel); });
  $('btn-solo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('solo'); });
  $('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  $('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  $('btn-continue').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); continueGame(); });
  $('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Memory Match', onReady: startOnline, onCancel: openMenu });
  });
  $('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  var soundBtn = $('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  function toggleSound() {
    muted = !muted; store('muted', muted); syncSound();
    if (!muted) sClick();
  }
  soundBtn.addEventListener('click', function (e) { e.currentTarget.blur(); toggleSound(); });
  syncSound(); syncSegs(); syncContinue();

  /* fullscreen: red button inside the game, also in the menu.
     Safari iPhone has no element fullscreen: button hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });

  /* mini ping, bottom-left, online only */
  var pingEl = $('ping'), pingMs = $('ping-ms');
  var netRtt = null;
  function syncPing() {
    var show = playing && mode === 'online' && netRtt != null;
    pingEl.classList.toggle('hidden', !show);
    if (show) {
      var ms = Math.round(netRtt);
      pingMs.textContent = ms + ' ms';
      pingEl.className = ms <= 150 ? '' : ms <= 400 ? 'warn' : 'bad';
    }
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'm' || e.key === 'M') { toggleSound(); return; }
    if (!playing) return;
    if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
      if (e.key === 'Escape' && fsElement()) return; // Esc esce dal fullscreen, niente pausa
      if (panelOpen) hidePanel(); else pauseGame();
      return;
    }
    if (panelOpen) return;
    if ((e.key === 'r' || e.key === 'R') && mode !== 'online') { startLocal(mode); return; }
    // arrow keys move card focus around the grid
    var idx = cardEls.indexOf(document.activeElement);
    if (idx >= 0 && e.key.indexOf('Arrow') === 0) {
      var v = view(); if (!v) return;
      var cols = LEVELS[v.level].cols, n = v.faces.length, next = idx;
      if (e.key === 'ArrowRight') next = Math.min(n - 1, idx + 1);
      if (e.key === 'ArrowLeft') next = Math.max(0, idx - 1);
      if (e.key === 'ArrowDown') next = Math.min(n - 1, idx + cols);
      if (e.key === 'ArrowUp') next = Math.max(0, idx - cols);
      e.preventDefault();
      cardEls[next].focus();
    }
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 'online' && !panelOpen) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* demo positions for screenshots (?demo=1..3) */
  function demo(n) {
    timers = []; gameId++;
    playing = true; paused = false;
    var deck16 = [0, 1, 2, 3, 4, 5, 6, 7, 1, 0, 3, 2, 5, 4, 7, 6];
    var deck20 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 0, 3, 2, 5, 4, 7, 6, 9, 8];
    if (n === 2) {
      mode = 'duo'; level = 'hard';
      S = { level: 'hard', faces: deck20, matched: deck20.map(function () { return 0; }),
            open: [3, 14], turn: 2, scores: { 1: 2, 2: 1 }, moves: 9, seconds: 0,
            phase: 'busy', over: false, winner: 0, last: { kind: 'mismatch', seat: 2 } };
      [0, 11, 2, 13].forEach(function (i) { S.matched[i] = 1; });
      [1, 10].forEach(function (i) { S.matched[i] = 2; });
      msg = 'No match.';
    } else {
      mode = n === 3 ? 'cpu' : 'solo'; level = 'normal';
      S = { level: 'normal', faces: deck16, matched: deck16.map(function () { return 0; }),
            open: [4], turn: 1, scores: { 1: n === 3 ? 1 : 2, 2: n === 3 ? 1 : 0 },
            moves: n === 3 ? 6 : 5, seconds: 42,
            phase: 'choose', over: false, winner: 0, last: { kind: 'flip', seat: 1 } };
      [0, 9, 1, 8].forEach(function (i) { S.matched[i] = 1; });
      if (n === 3) { S.matched[1] = S.matched[8] = 2; }
      msg = 'Leaf — find its pair.';
    }
    showStage();
    render();
  }

  /* ---------- main loop: timers, solo clock, heartbeat ---------- */
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (playing && (!paused || mode === 'online')) {
      for (var i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) { var fn = timers[i].fn; timers.splice(i, 1); fn(); }
      }
      if (mode === 'solo' && S && !S.over && (S.moves > 0 || S.open.length)) {
        var before = Math.floor(S.seconds);
        S.seconds += dt;
        if (Math.floor(S.seconds) !== before) render();
      }
    }
    if (mode === 'online' && room && playing) {
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} sendProbe('ping', performance.now()); }
      var vv = view();
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && vv && !vv.over) { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && vv && !vv.over && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting…', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave game', openMenu);
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
  }
  resetGame();
  playing = false;
  $('btn-pause').style.visibility = 'hidden';
  var demoN = /[?&]demo=([1-3])/.exec(location.search);
  if (demoN) demo(+demoN[1]);
  requestAnimationFrame(frame);
})();
