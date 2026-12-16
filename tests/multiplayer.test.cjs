// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// memory-match online relay, finto Firebase semantica RTDB vera, diretto off.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => { delete window.RTCPeerConnection; });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('[data-level="easy"]');
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(3500);
  const info = async p => p.evaluate(() => ({
    cards: document.querySelectorAll('#board .card').length,
    turn: document.getElementById('hud-turn').textContent,
    score: document.getElementById('hud-score').textContent,
    result: document.getElementById('result').textContent,
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    ovPrimary: document.getElementById('ov-primary').textContent,
  }));
  console.log('join HOST', JSON.stringify(await info(host)));
  console.log('join GUEST', JSON.stringify(await info(guest)));

  // bot con memoria dalle aria-label delle carte scoperte (come un giocatore)
  async function playMatch(label) {
    const known = {}; // face -> [idx]
    const seenIdx = new Set();
    for (let guard = 0; guard < 80; guard++) {
      const hi = await info(host), gi = await info(guest);
      if (hi.overlay && gi.overlay) { console.log(label, 'over HOST', JSON.stringify(hi), 'GUEST', JSON.stringify(gi)); return true; }
      const actor = hi.turn.includes('Your turn') ? host : (gi.turn.includes('Your turn') ? guest : null);
      if (!actor) { await sleep(600); continue; }
      const board = await actor.evaluate(() => [...document.querySelectorAll('#board .card')].map((el, i) => ({
        i, label: el.getAttribute('aria-label'), done: el.classList.contains('is-done'), open: el.classList.contains('is-open'),
      })));
      const avail = board.filter(c => !c.done);
      if (!avail.length) { await sleep(800); continue; }
      // aggiorna memoria
      for (const c of board) {
        const m = c.label.match(/^Card \d+: (.+?)(, pair found.*)?$/);
        if (m && !c.done) { known[m[1]] = [...new Set([...(known[m[1]] || []), c.i])]; seenIdx.add(c.i); }
      }
      let first = null;
      for (const f in known) {
        const idxs = known[f].filter(i => avail.some(c => c.i === i));
        if (idxs.length >= 2) { first = idxs[0]; var mate = idxs[1]; break; }
      }
      if (first === null) { const un = avail.filter(c => !seenIdx.has(c.i)); first = (un[0] || avail[0]).i; var mate = null; }
      await actor.click('#board .card[data-i="' + first + '"]');
      await sleep(700);
      const after1 = await actor.evaluate(i => document.querySelector('#board .card[data-i="' + i + '"]').getAttribute('aria-label'), first);
      const m1 = after1.match(/^Card \d+: (.+)$/);
      if (m1) { known[m1[1]] = [...new Set([...(known[m1[1]] || []), first])]; seenIdx.add(first); }
      let second = mate;
      if (second === null || second === undefined) {
        if (m1) { const others = (known[m1[1]] || []).filter(i => i !== first && avail.some(c => c.i === i)); if (others.length) second = others[0]; }
      }
      if (second === null || second === undefined) {
        const un = avail.filter(c => c.i !== first && !seenIdx.has(c.i));
        second = (un[0] || avail.find(c => c.i !== first)).i;
      }
      await actor.click('#board .card[data-i="' + second + '"]');
      await sleep(1600);
      const lab2 = await actor.evaluate(i => document.querySelector('#board .card[data-i="' + i + '"]').getAttribute('aria-label'), second).catch(() => '');
      const m2 = lab2.match(/^Card \d+: (.+?)(, pair found.*)?$/);
      if (m2) { known[m2[1]] = [...new Set([...(known[m2[1]] || []), second])]; seenIdx.add(second); }
    }
    console.log(label, 'NOT FINISHED', JSON.stringify(await info(host)), JSON.stringify(await info(guest)));
    return false;
  }
  const ok1 = await playMatch('match1');
  if (ok1) {
    await host.click('#ov-primary'); await sleep(600);
    await guest.click('#ov-primary'); await sleep(2500);
    console.log('rematch HOST', JSON.stringify(await info(host)));
    console.log('rematch GUEST', JSON.stringify(await info(guest)));
    const ok2 = await playMatch('match2-rematch');
    console.log('rematch match finished:', ok2);
  }
  console.log('--- ERROR LOGS (' + logs.length + ') ---');
  logs.forEach(l => console.log(l));
  await browser.close(); server.close();
  process.exit(logs.length ? 2 : 0);
})().catch(e => { console.error('SCRIPT FAIL', e.message); logs.forEach(l => console.log(l)); process.exit(1); });
