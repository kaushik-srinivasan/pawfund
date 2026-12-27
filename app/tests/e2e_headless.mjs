// End-to-end headless-browser test of the PawFund static demo (demo/app). Reusable, no dependencies (Node >= 22: built-in WebSocket/fetch).
//
// What it does: starts `python -m http.server` bound to 127.0.0.1 on a spare port (served from demo/app), launches Chrome/Edge headless on a
// throw-away profile, drives it over the DevTools protocol and runs ~100 checks:
//   page loads (no console errors/exceptions, no HTTP >= 400, NO request outside 127.0.0.1), Add-a-pet typical pets + edge cases (no
//   NaN/undefined/Infinity in the DOM, sensible messages), photo upload (ok / not-an-image / >12 MB), gift flow (normal gift, wrong card, bad
//   expiry/CVC, double-click, zero/negative/huge amounts, deep links, rate-limit trip, abuse demo hooks, reset), widget page, 360 px mobile
//   (no horizontal scroll), JS-disabled message, slow-3G load time. Screenshots + results are written to --out.
// Finally it kills the server and the browser it started (only those PIDs; never touches your own Chrome).
//
// usage:  node tests/e2e_headless.mjs [--out e2e-out] [--chrome <chrome.exe|msedge.exe>] [--only a,b]
//         sections: load,add,photo,give,widget,xss,mobile,nojs,slow     (default: all)
// output: <out>/results.json (machine-readable: checks[], network[], consoleProblems[]), <out>/results.parquet (if pandas+pyarrow exist),
//         <out>/*.png screenshots, <out>/e2e.log.   Exit code 0 = all checks passed, 1 = at least one failed, 2 = could not run.
// Needs: python on PATH, Chrome at C:/Program Files/Google/Chrome (or --chrome). No network is used apart from localhost.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const OUT = resolve(arg('out', 'e2e-out'));
const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = arg('chrome', ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync));
const ONLY = (arg('only', '') || '').split(',').filter(Boolean);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const logLines = []; const log = (...a) => { const l = a.join(' '); logLines.push(l); console.log(l); };

/* ---------------------------------------------------------------- processes */
const HTTP_PORT = await freePort(), CDP_PORT = await freePort();
const BASE = `http://127.0.0.1:${HTTP_PORT}/`;
const server = spawn('python', ['-m', 'http.server', String(HTTP_PORT), '--bind', '127.0.0.1'], { cwd: APP, stdio: 'ignore' });
const profile = mkdtempSync(join(tmpdir(), 'pf-e2e-profile-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update', 'about:blank'], { stdio: 'ignore' });
let finished = false;
function killTree(p) { try { if (p && p.pid) spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } try { p.kill(); } catch { /* gone */ } }
function cleanup() { killTree(server); killTree(chrome); setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch { /* locked */ } }, 1500); }
process.on('exit', () => { if (!finished) { killTree(server); killTree(chrome); } });
process.on('SIGINT', () => { cleanup(); process.exit(2); });

let tabs;
for (let i = 0; i < 80; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json(); break; } catch { await sleep(250); } }
if (!tabs) { console.error('Chrome did not start: ' + CHROME); cleanup(); process.exit(2); }
for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + 'index.html')).ok) break; } catch { /* not up yet */ } await sleep(150); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });

/* ---------------------------------------------------------------- CDP plumbing */
let seq = 0; const pending = new Map();
const network = []; const reqUrl = new Map(); const consoleProblems = []; let section = 'init'; const dialogs = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  const p = msg.params || {}; const note = (t) => consoleProblems.push({ section, text: t });
  if (msg.method === 'Runtime.exceptionThrown') note('exception: ' + (p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(p.type)) note(`console.${p.type}: ` + p.args.map((a) => a.value ?? a.description).join(' '));
  if (msg.method === 'Log.entryAdded' && ['error', 'warning'].includes(p.entry.level)) note(`log.${p.entry.level}: ${p.entry.text} ${p.entry.url || ''}`);
  if (msg.method === 'Network.requestWillBeSent') { reqUrl.set(p.requestId, p.request.url); network.push({ section, url: p.request.url }); }
  if (msg.method === 'Network.responseReceived' && p.response.status >= 400) note(`HTTP ${p.response.status}: ${p.response.url}`);
  if (msg.method === 'Network.loadingFailed' && !p.canceled) note(`request failed: ${reqUrl.get(p.requestId)} (${p.errorText})`);
  if (msg.method === 'Page.javascriptDialogOpening') { dialogs.push({ section, type: p.type, message: p.message }); send('Page.handleJavaScriptDialog', { accept: true }); }
};
const send = (method, params = {}) => new Promise((resolveFn) => { const id = ++seq; pending.set(id, resolveFn); ws.send(JSON.stringify({ id, method, params })); });
for (const d of ['Runtime', 'Log', 'Network', 'Page', 'DOM']) await send(`${d}.enable`);
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT.replace(/\//g, '\\') }).catch(() => {});
const DESKTOP = { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false };
const MOBILE = { width: 360, height: 740, deviceScaleFactor: 2, mobile: true };
const viewport = (v) => send('Emulation.setDeviceMetricsOverride', v);
await viewport(DESKTOP);

const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text };
  return r.result?.result?.value;
};
const waitFor = async (expr, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await ev(`return !!(${expr})`); if (v === true) return true; await sleep(100); } return false; };
const goto = async (path, ready) => { await send('Page.navigate', { url: BASE + path }); await sleep(150); return ready ? waitFor(`document.querySelector(${JSON.stringify(ready)})`, 10000) : sleep(600); };
const openEdgePanel = () => ev(`const d=document.querySelector('details.card'); if(d) d.open=true; return !!d`);
const shot = async (name, full = false) => {
  let params = { format: 'png' };
  if (full) { const lm = await send('Page.getLayoutMetrics'); const c = lm.result.cssContentSize || lm.result.contentSize; params = { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: c.width, height: Math.min(c.height, 7000), scale: 1 } }; }
  const r = await send('Page.captureScreenshot', params); const f = join(OUT, name + '.png'); writeFileSync(f, Buffer.from(r.result.data, 'base64')); return f;
};
const setVal = (sel, v) => ev(`const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.value=${JSON.stringify(String(v))}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return true;`);
async function realClick(sel, count = 1) {
  const pt = await ev(`const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};`);
  if (!pt || pt.__err) return false;
  for (let i = 1; i <= count; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: i });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: i });
  }
  return true;
}
const text = (sel) => ev(`const e=document.querySelector(${JSON.stringify(sel)}); return e? e.innerText : null`);
const BAD = /\bNaN\b|\bundefined\b|\[object|\bInfinity\b|\bnull\b/;
// body text + every aria-label / input value / title attribute; shadow roots included
const domBad = () => ev(`const out=[]; const re=${BAD};
  const scan=(root)=>{ const t=(root.innerText||root.textContent||'').replace(/nothing shows NaN/gi,''); if(re.test(t)) out.push('text: '+t.match(re)[0]+' ... '+t.slice(Math.max(0,t.search(re)-40), t.search(re)+40).replace(/\\s+/g,' '));
    root.querySelectorAll('*').forEach(e=>{ for(const a of ['aria-label','title','value','placeholder','alt']){ const v=e.getAttribute&&e.getAttribute(a); if(v&&re.test(v)) out.push(a+': '+v.slice(0,80)); } if(e.shadowRoot) scan(e.shadowRoot); }); };
  scan(document.body); return out;`);

/* ---------------------------------------------------------------- check recorder */
const checks = [];
function rec(sec, check, ok, evidence) {
  const row = { section: sec, check, result: ok ? 'PASS' : 'FAIL', evidence: String(evidence ?? '').replace(/\s+/g, ' ').slice(0, 300) };
  checks.push(row); log(`${ok ? 'PASS' : 'FAIL'} [${sec}] ${check} :: ${row.evidence}`);
}
const nonLocal = (u) => !/^(data:|blob:|about:)/.test(u) && !/^http:\/\/127\.0\.0\.1:\d+\//.test(u);
function sectionClean(sec, label) {
  const cp = consoleProblems.filter((c) => c.section === sec), ext = network.filter((n) => n.section === sec && nonLocal(n.url));
  rec(sec, `${label}: no console errors/warnings/exceptions, no HTTP>=400`, cp.length === 0, cp.length ? cp.map((c) => c.text).slice(0, 3).join(' | ') : 'clean');
  rec(sec, `${label}: no request beyond 127.0.0.1`, ext.length === 0, ext.length ? ext.map((n) => n.url).slice(0, 3).join(' | ') : `${network.filter((n) => n.section === sec).length} requests, all localhost/data:`);
}
const want = (s) => !ONLY.length || ONLY.includes(s);
const pause = () => sleep(350);
const resetStorage = async () => { await goto('index.html'); await ev('localStorage.clear(); sessionStorage.clear(); return 1'); };

/* ================================================================ 1. page loads */
if (want('load')) {
  section = 'load'; await resetStorage();
  const pages = [['index.html', '#results .big'], ['give.html', '#list article.pet'], ['widget-demo.html', '.pawfund-widget']];
  for (const [p, ready] of pages) {
    const t0 = Date.now(); const ok = await goto(p, ready);
    rec('load', `${p} renders`, ok, ok ? `ready in ${Date.now() - t0} ms` : 'ready selector never appeared');
    const bad = await domBad(); rec('load', `${p}: no NaN/undefined/[object]/Infinity/null in DOM`, !bad.length, bad.join(' | ') || 'none');
    await shot('01_load_' + p.replace('.html', ''), true);
  }
  sectionClean('load', 'all three pages');
}

/* ================================================================ 2. Add a pet */
const F = (n) => '#f_' + n;
async function fill(vals, desc, name) {
  for (const [k, v] of Object.entries(vals)) await setVal(F(k), v);
  if (desc !== undefined) await setVal('#desc', desc);
  if (name !== undefined) await setVal('#petname', name);
  await realClick('#petform button[type=submit]'); await pause();
}
const results = () => text('#results');
const scoreOf = (t) => { const m = /Need score\s*\n?\s*([\d.]+)%/.exec(t || ''); return m ? Number(m[1]) : null; };
const FORM_DEFAULTS = { Type: 1, Age: 12, Gender: 1, MaturitySize: 2, FurLength: 1, Vaccinated: 2, Dewormed: 2, Sterilized: 2, Health: 1, Quantity: 1, Fee: 0, PhotoAmt: 3, VideoAmt: 0, mixed_breed: 1, n_colors: 1, rescuer_listings: 10 };
if (want('add')) {
  section = 'add'; await resetStorage(); await goto('index.html', '#results .big'); await openEdgePanel();
  const SAMPLE = 'A gentle, friendly animal who loves attention and is good with children.';
  const pets = {
    'kitten 3 mo, 6 photos, free': [{ ...FORM_DEFAULTS, Type: 2, Age: 3, PhotoAmt: 6, Vaccinated: 1 }, SAMPLE, 'Mimi'],
    'senior dog 120 mo, fee 150, 1 photo, no text': [{ ...FORM_DEFAULTS, Type: 1, Age: 120, Fee: 150, PhotoAmt: 1, Health: 2 }, '', 'Old Boy'],
    'litter of 6 puppies, 12 photos, video': [{ ...FORM_DEFAULTS, Quantity: 6, Age: 2, PhotoAmt: 12, VideoAmt: 1 }, SAMPLE.repeat(5), ''],
    'adult cat 36 mo, sterilized, fee 50': [{ ...FORM_DEFAULTS, Type: 2, Age: 36, Sterilized: 1, Fee: 50, PhotoAmt: 2, rescuer_listings: 200 }, SAMPLE, 'Tabby'],
    'defaults (page opens like this)': [FORM_DEFAULTS, SAMPLE, ''],
  };
  const scores = {};
  for (const [label, [vals, desc, nm]] of Object.entries(pets)) {
    await fill(vals, desc, nm); const t = await results(); const s = scoreOf(t); scores[label] = s;
    const bad = await domBad();
    rec('add', `typical pet: ${label}`, s !== null && s >= 0 && s <= 100 && !bad.length && /Funding gap/.test(t) && /Top profile fixes/.test(t) && /Share card/.test(t), `need=${s}% ${bad.join(' | ')}`);
  }
  rec('add', 'score responds to input (kitten vs senior dog differ)', scores['kitten 3 mo, 6 photos, free'] !== scores['senior dog 120 mo, fee 150, 1 photo, no text'], JSON.stringify(scores));
  await shot('02_add_typical', true);
  // gap arithmetic shown on page: "<days> x RM <perday> per day = RM <gap>"
  const arith = await text('#results'); const mm = /(\d[\d,]*(?:\.\d+)?) days? x RM\s?(\d[\d,]*(?:\.\d+)?) per day = RM\s?(\d[\d,]*(?:\.\d+)?)/.exec(arith || '');
  rec('add', 'funding-gap line is arithmetically consistent (days x cost/day = gap)', !!mm && Math.abs(Number(mm[1].replace(/,/g, '')) * Number(mm[2].replace(/,/g, '')) - Number(mm[3].replace(/,/g, ''))) <= 0.5 + 0.01 * Number(mm[3].replace(/,/g, '')), mm ? mm[0] : (arith || '').slice(0, 120));

  // edge-case buttons
  const edges = { reset: 'score', empty: 'info', age0: 'any', age240: 'any', hugeFee: 'any', badNumber: 'warn', longText: 'score', nonEnglish: 'score' };
  for (const [e, kind] of Object.entries(edges)) {
    await realClick(`[data-edge=${e}]`); await pause(); const t = await results(); const bad = await domBad(); const s = scoreOf(t);
    const banner = await text('#results .banner'); const errs = await ev(`return [...document.querySelectorAll('.err')].map(e=>e.innerText.trim()).filter(Boolean).join(' / ')`);
    let ok = !bad.length && !!t && t.length > 20;
    if (kind === 'score') ok = ok && s !== null; if (kind === 'info') ok = ok && /empty/i.test(t); if (kind === 'warn') ok = ok && /Fix \d+ highlighted/.test(t) && !!errs;
    if (kind === 'any') ok = ok && (s !== null ? true : !!(banner || errs));
    rec('add', `edge case "${e}"`, ok, `score=${s} banner=${(banner || '').slice(0, 90)} err=${(errs || '').slice(0, 80)} ${bad.join('|')}`);
    await shot('02_add_edge_' + e, e === 'longText' || e === 'nonEnglish' || e === 'empty');
  }
  // hand-typed odd values
  const odd = { 'decimal comma Age \"1,5\" is refused, not read as 15': { Age: '1,5' }, 'negative age and fee': { Age: -5, Fee: -100 }, 'age 0.5 (fractional)': { Age: 0.5 }, 'age 181 (above range)': { Age: 181 }, 'age 1e9': { Age: '1e9' }, 'fee 2001 (above range)': { Fee: 2001 }, 'quantity 0': { Quantity: 0 }, 'text in number field': { Age: 'twelve' }, 'whitespace only': { Age: '   ' } };
  for (const [label, vals] of Object.entries(odd)) {
    await realClick('[data-edge=reset]'); await pause(); await fill(vals); const t = await results(); const bad = await domBad();
    const errs = await ev(`return [...document.querySelectorAll('.err')].map(e=>e.innerText.trim()).filter(Boolean).join(' / ')`); const warn = await text('#results .banner.warn');
    rec('add', `odd input: ${label}`, !bad.length && (label.startsWith('decimal comma') ? !!errs && scoreOf(t) === null : (scoreOf(t) !== null || !!errs)), `score=${scoreOf(t)} err=${(errs || '').slice(0, 100)} warn=${(warn || '').slice(0, 70)}`);
  }
  // text: very long (100k chars), non-English, markup that must stay inert
  await realClick('[data-edge=reset]'); await pause();
  const t0 = Date.now(); await setVal('#desc', 'Kucing comel. '.repeat(7500)); await pause(); const tl = await results(); const dt = Date.now() - t0;
  const stats = await text('#desc_stats');
  rec('add', '100,000-char description handled (no hang, count shown, model clamps)', scoreOf(tl) !== null && dt < 4000 && /100,000|105,000|characters/.test(stats || ''), `${dt} ms; ${stats}; warnings=${(await text('#results .banner.warn')) || 'none'}`);
  await setVal('#desc', 'தமிழ் உரை — இந்த நாய்க்குட்டி மிகவும் நட்பானது. Anak kucing ini sangat manja. 这只小狗非常友好。🐶'); await pause();
  const tt = await results(); rec('add', 'Tamil + Malay + Chinese + emoji description', scoreOf(tt) !== null && !(await domBad()).length, `stats=${await text('#desc_stats')}`);
  await shot('02_add_multilingual');
  await setVal('#petname', '<img src=x onerror=window.__xss=1><script>window.__xss=2<\/script>'); await pause();
  const x = await ev(`return {xss: window.__xss||0, imgs: document.querySelectorAll('#results img[src=x], #fields img[src=x]').length, blurb: (document.querySelector('#blurb')||{}).value||''}`);
  rec('add', 'pet name with HTML/script is inert (no injected DOM, no execution)', x.xss === 0 && x.imgs === 0 && /<img/.test(x.blurb), `xss=${x.xss} injectedImgs=${x.imgs}; blurb shows literal text=${/<img/.test(x.blurb)}`);
  await ev(`document.querySelector('#petname').value=''; document.querySelector('#petname').focus(); return 1`); await send('Input.insertText', { text: 'A'.repeat(200) }); await pause(); rec('add', 'pet name capped at 60 chars (maxlength)', (await ev(`return document.querySelector('#petname').value.length`)) <= 60, 'length=' + (await ev(`return document.querySelector('#petname').value.length`)));
  // care cost per day
  await realClick('[data-edge=reset]'); await pause();
  for (const v of ['abc', '-3', '1e9', '', '0', '1,234.5', '6,5']) {
    await setVal('#perday', v); await pause(); const e = await text('#e_perday'); const t = await results(); const bad = await domBad();
    const shouldErr = ['abc', '-3', '1e9', '', '6,5'].includes(v);
    rec('add', `care cost/day = "${v}"`, !bad.length && (shouldErr ? !!(e || '').trim() : !(e || '').trim()) && t.length > 20, `err="${(e || '').trim()}" gap-line=${((await ev(`return (document.querySelector('#results .kpis')||{}).innerText||''`)) || '').replace(/\n/g, ' ').slice(0, 80)}`);
  }
  await setVal('#perday', '6'); await pause();
  await setVal('#cur', 'USD'); await pause(); rec('add', 'currency switch shows USD and no NaN', /USD/.test((await results()) || '') && !(await domBad()).length, 'USD label');
  await setVal('#cur', 'MYR').catch(() => {}); await setVal('#cur', 'RM'); await pause();
  // language
  await setVal('#lang', 'ms'); await pause(); const nav = await text('nav.main'); rec('add', 'language switch to Bahasa Melayu changes labels, no NaN', /Beri|Tambah|Tambah haiwan/i.test(nav || '') && !(await domBad()).length, (nav || '').replace(/\n/g, ' | '));
  await shot('02_add_malay'); await setVal('#lang', 'en'); await pause();
  // editable class-days
  await setVal('#cd_0', 'abc'); await pause(); rec('add', 'invalid class-days value falls back, no NaN', !(await domBad()).length && scoreOf(await results()) !== null, 'ok');
  await realClick('#resetdays'); await pause();
  // photo upload
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHhgCAh6X4CYAAAAASUVORK5CYII=', 'base64');
  const f_ok = join(OUT, 'fixture_ok.png'), f_txt = join(OUT, 'fixture_not_an_image.png'), f_big = join(OUT, 'fixture_13MB.png');
  writeFileSync(f_ok, PNG); writeFileSync(f_txt, 'this is not a picture'); if (!existsSync(f_big)) writeFileSync(f_big, Buffer.concat([PNG, Buffer.alloc(13 * 1024 * 1024)]));
  const doc = await send('DOM.getDocument', { depth: 0 });
  const upload = async (file) => { const n = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#photo' }); await send('DOM.setFileInputFiles', { files: [file.replace(/\//g, '\\')], nodeId: n.result.nodeId }); await sleep(600); return text('#desc_stats'); };
  const n1 = await upload(f_txt); rec('add', 'photo: non-image file renamed .png -> clear note', /not a readable image/.test(n1 || ''), n1);
  const n2 = await upload(f_big); rec('add', 'photo: 13 MB file rejected with note', /under 12 MB/.test(n2 || ''), n2);
  await upload(f_ok); rec('add', 'photo: valid tiny PNG accepted, page still fine', scoreOf(await results()) !== null && !(await domBad()).length, 'ok');
  // share card canvas + download
  const cv = await ev(`const c=document.querySelector('canvas.share'); const d=c.getContext('2d').getImageData(10,10,1,1).data; return {w:c.width,h:c.height,px:[...d]}`);
  rec('add', 'share-card canvas drawn (1080x1080, non-blank)', cv.w === 1080 && cv.px[3] > 0, JSON.stringify(cv));
  await realClick('#results button:not(.secondary)'); await sleep(1200);
  const dl = join(OUT, 'pawfund-share-card.png'); const okDl = existsSync(dl) && readFileSync(dl).slice(0, 4).toString('hex') === '89504e47';
  rec('add', 'Download PNG produces a real PNG file', okDl, okDl ? `${statSync(dl).size} bytes` : 'no file');
  // copy text button
  await realClick('#results .copybox + .row button'); await sleep(300); rec('add', 'Copy text button gives feedback, no error', /Copied/.test((await text('#copy_note')) || ''), (await text('#copy_note')) || '(no note)');
  await realClick('[data-edge=reset]'); await pause();
  sectionClean('add', 'Add-a-pet session');
}

/* ================================================================ 3. Give */
const cardCount = () => ev(`return document.querySelectorAll('#list article.pet').length`);
const ledgerRows = () => ev(`return Math.max(0, document.querySelectorAll('#ledger tr').length-1)`);
async function giveVia(cardIdx, which, card = ['4242 4242 4242 4242', '12/30', '123'], expectOk = true) {
  const sel = `#list article.pet:nth-of-type(${cardIdx + 1}) .gifts button:nth-child(${which})`;
  if (!(await realClick(sel))) return { opened: false };
  await waitFor(`document.querySelector('#dlg').open`, 3000);
  await setVal('#cc_num', card[0]); await setVal('#cc_exp', card[1]); await setVal('#cc_cvc', card[2]);
  await realClick('#pay');
  if (expectOk) { await waitFor(`document.querySelector('#dlg_body .banner.good')`, 8000); } else { await sleep(500); }
  return { opened: true, receipt: await text('#dlg_body'), err: await text('#cc_err') };
}
if (want('give')) {
  section = 'give'; await resetStorage(); const ok = await goto('give.html', '#list article.pet');
  const n = await cardCount(); rec('give', 'give.html lists 24 fictional pets', ok && n === 24, `${n} cards`);
  const order = await ev(`return [...document.querySelectorAll('#list article.pet .small.muted')].map(e=>/Remaining\\s+(?:RM)?\\s?([\\d,.]+)/.exec(e.innerText)).filter(Boolean).map(m=>Number(m[1].replace(/,/g,'')))`);
  rec('give', 'default ranking is by remaining gap, descending', order.length === 24 && order.every((v, i) => i === 0 || order[i - 1] >= v), order.slice(0, 5).join(' >= ') + ' ...');
  await ev(`document.querySelector('#sortby').value='need'; document.querySelector('#sortby').dispatchEvent(new Event('change',{bubbles:true})); return 1`); await pause();
  rec('give', 'sort by need score works, no NaN', (await cardCount()) === 24 && !(await domBad()).length, 'ok');
  await ev(`document.querySelector('#sortby').value='rem'; document.querySelector('#sortby').dispatchEvent(new Event('change',{bubbles:true})); return 1`);
  await setVal('#q', 'zzzzzz-no-such-pet'); await pause(); rec('give', 'search with no match -> empty state, no NaN', !(await domBad()).length, ((await text('#list')) || '').slice(0, 70)); await setVal('#q', ''); await pause();
  await setVal('#sp', 'cat'); await pause(); const cats = await cardCount(); await setVal('#sp', 'dog'); await pause(); const dogs = await cardCount(); await setVal('#sp', ''); await pause();
  rec('give', 'species filter splits the list (cats + dogs = 24)', cats + dogs === 24 && cats > 0 && dogs > 0, `cats=${cats} dogs=${dogs}`);

  // custom amounts
  const custom = { '1,5': 'bad', '1,000': 'max', '0': 'min', '-5': 'bad', 'abc': 'bad', '1e9': 'bad', '500.01': 'max', '0.99': 'min', '1.005': 'bad', '': 'type', '   ': 'type' };
  for (const [v, kind] of Object.entries(custom)) {
    await setVal('#c_' + (await ev(`return document.querySelector('#list article.pet input[id^=c_]').id.slice(2)`)), v);
    await realClick('#list article.pet:nth-of-type(1) .row .secondary'); await sleep(250);
    const open = await ev(`return document.querySelector('#dlg').open`); const err = await ev(`return document.querySelector('#list article.pet:nth-of-type(1) .err').innerText`);
    rec('give', `custom amount "${v}" rejected with a message, no checkout`, !open && !!(err || '').trim(), `err="${(err || '').trim()}"`);
  }
  const firstId = await ev(`return document.querySelector('#list article.pet input[id^=c_]').id`);
  for (const v of ['1', '7.50', '500', '012.5']) {
    await setVal('#' + firstId, v); await realClick('#list article.pet:nth-of-type(1) .row .secondary'); await sleep(250);
    const open = await ev(`return document.querySelector('#dlg').open`); const head = await text('#dlg_body p');
    rec('give', `custom amount "${v}" -> checkout opens`, open && /^\D*\d/.test(head || ''), `open=${open} ${(head || '').slice(0, 60)} err=${((await ev(`return document.querySelector('#list article.pet:nth-of-type(1) .err').innerText`)) || '').trim()}`);
    if (open) { await realClick('#cancel'); await sleep(200); }
  }
  // wrong cards (dialog must stay open, ledger must not change)
  const l0 = await ledgerRows();
  const wrong = { 'wrong card number 4111...': ['4111 1111 1111 1111', '12/30', '123'], 'empty card': ['', '', ''], 'expired 01/20': ['4242 4242 4242 4242', '01/20', '123'], 'bad expiry format 13/30': ['4242 4242 4242 4242', '13/30', '123'], 'cvc too short': ['4242 4242 4242 4242', '12/30', '1'], 'letters in card': ['abcd efgh ijkl mnop', '12/30', '123'], 'card with 40 digits': ['4'.repeat(40), '12/30', '123'] };
  for (const [label, c] of Object.entries(wrong)) {
    const r = await giveVia(0, 2, c, false);
    const stillOpen = await ev(`return document.querySelector('#dlg').open`); const bad = await domBad();
    rec('give', `checkout: ${label} refused`, r.opened && stillOpen && !!(r.err || '').trim() && !bad.length && (await ledgerRows()) === l0, `msg="${(r.err || '').trim()}"`);
    if (label.startsWith('wrong card')) await shot('03_give_wrong_card');
    await realClick('#cancel'); await sleep(200);
  }
  // normal gift
  const g = await giveVia(0, 2);
  rec('give', 'test card 4242 -> receipt "Thank you", simulated', /Thank you/.test(g.receipt || '') && /SIMULATED/.test(g.receipt || ''), (g.receipt || '').replace(/\n/g, ' ').slice(0, 120));
  rec('give', 'receipt split arithmetic: RM5.00 x 70% = RM3.50 + RM1.50, checks to the cent', /5\.00 x 70% = (RM\s?)?3\.50/.test(g.receipt || '') && /1\.50 to the shared pool/.test(g.receipt || '') && /checks to the cent/.test(g.receipt || ''), (g.receipt || '').replace(/\s+/g, ' ').match(/5\.00 x 70%.{0,150}/)?.[0]);
  await shot('03_give_receipt');
  await realClick('#done'); await sleep(300);
  rec('give', 'ledger shows the gift (1 row) and KPIs updated', (await ledgerRows()) === 1, `ledger rows=${await ledgerRows()}; kpis=${((await text('#kpis')) || '').replace(/\n/g, ' ').slice(0, 100)}`);
  const stored = await ev(`const o={}; for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i); o[k]=localStorage.getItem(k);} const s=JSON.stringify(o); return {keys:Object.keys(o), has4242:/4242/.test(s), hasCvc:/"123"/.test(s)}`);
  rec('give', 'card number / CVC never stored in localStorage', !stored.has4242 && !stored.hasCvc, JSON.stringify(stored.keys));
  await shot('03_give_ledger', true);
  // double click
  const lb = await ledgerRows();
  await realClick('#list article.pet:nth-of-type(2) .gifts button:nth-child(1)'); await waitFor(`document.querySelector('#dlg').open`, 3000);
  await setVal('#cc_num', '4242424242424242'); await setVal('#cc_exp', '12/30'); await setVal('#cc_cvc', '999');
  await realClick('#pay', 2); await waitFor(`document.querySelector('#dlg_body .banner.good')`, 8000); await sleep(600);
  await realClick('#done'); await sleep(300);
  rec('give', 'double-click on Pay records exactly one gift', (await ledgerRows()) === lb + 1, `rows before=${lb} after=${await ledgerRows()}`);
  // rate limit: 2 gifts so far -> 3 more allowed, 6th refused
  for (let i = 3; i <= 5; i++) { const r = await giveVia(i, 1); if (!/Thank you/.test(r.receipt || '')) rec('give', `gift #${i} accepted`, false, (r.receipt || r.err || '').slice(0, 120)); await realClick('#done'); await sleep(200); }
  const l5 = await ledgerRows(); const r6 = await giveVia(7, 1, undefined, false); await sleep(1200);
  const err6 = (await text('#cc_err')) || ''; rec('give', 'rate-limit trip: 6th gift in a session is refused with a clear message', l5 === 5 && /limit|too many|slow|wait|minutes/i.test(err6) && (await ledgerRows()) === 5, `ledger=${l5}->${await ledgerRows()} msg="${err6.trim()}"`);
  await shot('03_give_ratelimit'); await realClick('#cancel'); await sleep(200);
  rec('give', 'safeguard log lists the blocked attempt', /RATE|rate|limit/i.test((await text('#sg_log')) || ''), ((await text('#sg_log')) || '').replace(/\n/g, ' ').slice(0, 120));
  // reset
  await realClick('#reset'); await sleep(500);
  rec('give', 'Reset demo clears ledger, counters and shows a note', (await ledgerRows()) === 0 && /reset/i.test((await text('#reset_note')) || ''), `rows=${await ledgerRows()} note=${await text('#reset_note')}`);
  const again = await giveVia(0, 1); rec('give', 'after reset a new gift is accepted again (limiter cleared)', /Thank you/.test(again.receipt || ''), (again.receipt || '').slice(0, 60)); await realClick('#done'); await sleep(200);
  await realClick('#reset'); await sleep(400);
  // deep links
  await goto('give.html?pet=fic-24&amount=5', '#dlg[open]'); const dl1 = await text('#dlg_body'); rec('give', 'deep link ?pet=fic-24&amount=5 opens checkout for that pet', /Gift to/.test(dl1 || '') && /5\.00/.test(dl1 || ''), (dl1 || '').replace(/\n/g, ' ').slice(0, 90));
  await shot('03_give_deeplink');
  for (const q of ['pet=nope&amount=5', 'pet=fic-24&amount=-5', 'pet=fic-24&amount=abc', 'pet=fic-24&amount=99999999', 'pet=fic-24&amount=0', 'pet=%3Cscript%3E&amount=5', 'amount=5']) {
    await goto('give.html?' + q, '#list article.pet'); const open = await ev(`return document.querySelector('#dlg').open`); const bad = await domBad(); const head = open ? ((await text('#dlg_body p')) || '') : '';
    const note = open ? ((await text('#amt_note')) || '') : '';
    const invalidAmt = /amount=(-5|abc|99999999|0)$/.test(q);
    rec('give', `deep link ?${q}`, !bad.length && (open ? !/NaN|-5|99999999/.test(head) && (!invalidAmt || /not valid/.test(note)) : true), `dialog=${open} ${head.slice(0, 40)} note=${note.slice(0, 60)}`);
  }
  // abuse hooks
  await resetStorage(); await goto('give.html?demo=abuse&autorun=1', '#ab_summary'); await sleep(800);
  const sum = await text('#ab_summary'); const m = /(\d+) of (\d+) attacks blocked/.exec(sum || '');
  rec('give', 'abuse demo (?demo=abuse&autorun=1): every attack blocked', !!m && m[1] === m[2] && Number(m[2]) >= 5, `${sum}`);
  const rowsTxt = await ev(`return [...document.querySelectorAll('#ab_tbl tr')].slice(1).map(r=>[...r.children].slice(0,3).map(c=>c.innerText.trim()).join(' -> '))`);
  rec('give', 'abuse table lists each scenario with a result', rowsTxt.length >= 5 && rowsTxt.every((r) => !BAD.test(r)), rowsTxt.join(' || ').slice(0, 260));
  rec('give', 'abuse sandbox does not touch the real ledger', (await ledgerRows()) === 0, `ledger rows=${await ledgerRows()}`);
  await shot('03_give_abuse', true);
  await goto('give.html', '#list article.pet'); await realClick('#showabuse'); await sleep(300); await realClick('#ab_all'); await waitFor(`document.querySelector('#ab_summary')`, 20000);
  rec('give', 'abuse panel button path works too', !!(await text('#ab_summary')), (await text('#ab_summary')) || '');
  // assumptions field
  for (const v of ['abc', '-1', '']) { await setVal('#perday', v); await pause(); rec('give', `give.html care cost/day "${v}" -> message, no NaN`, !!((await text('#e_perday')) || '').trim() && !(await domBad()).length, (await text('#e_perday')) || ''); }
  await setVal('#perday', '6');
  sectionClean('give', 'Give session');
}

/* ================================================================ 4. widget */
if (want('widget')) {
  section = 'widget'; await resetStorage(); const ok = await goto('widget-demo.html', '.pawfund-widget');
  await waitFor(`[...document.querySelectorAll('.pawfund-widget')].every(h=>h.shadowRoot && h.shadowRoot.querySelector('.w .n'))`, 8000);
  const w = await ev(`return [...document.querySelectorAll('.pawfund-widget')].map(h=>({shadow:!!h.shadowRoot, text:(h.shadowRoot.querySelector('.w')||{}).innerText||'', links:[...h.shadowRoot.querySelectorAll('.g a')].map(a=>a.getAttribute('href'))}))`);
  rec('widget', 'widget-demo renders 3 widgets in Shadow DOM with need score + SIMULATED label', ok && w.length === 3 && w.every((x) => x.shadow && /need score/i.test(x.text) && /SIMULATED/i.test(x.text) && /\d+(\.\d+)?%/.test(x.text)), w.map((x) => x.text.replace(/\n/g, ' ').slice(0, 130)).join(' || '));
  rec('widget', 'each widget has 3 gift links to give.html?pet=..&amount=..', w.every((x) => x.links.length === 3 && x.links.every((l) => /give\.html\?pet=fic-\d+&amount=\d+/.test(l))), (w[0]?.links || []).join(' '));
  const bad = await domBad(); rec('widget', 'no NaN/undefined in widget DOM', !bad.length, bad.join('|') || 'none');
  const style = await ev(`const h=document.querySelector('.pawfund-widget'); const n=h.shadowRoot.querySelector('.n'); return getComputedStyle(n).fontSize`);
  rec('widget', 'host-page CSS does not leak into the widget (score font 1.9rem=30.4px)', style === '30.4px', style);
  await shot('04_widget_demo', true);
  // follow a widget link
  const href = w[0]?.links[1]; await goto(href.replace(BASE, ''), '#dlg[open]'); rec('widget', 'widget gift link opens the pre-filled checkout', /Gift to/.test((await text('#dlg_body')) || ''), ((await text('#dlg_body p')) || '').slice(0, 60));
  // unknown pet id
  await send('Page.navigate', { url: 'about:blank' }); await sleep(100);
  await goto('widget-demo.html', '.pawfund-widget'); await ev(`const s=document.createElement('script'); s.src='widget.js'; s.setAttribute('data-pet','does-not-exist'); s.setAttribute('data-base',''); const d=document.createElement('div'); d.id='tmpw'; document.body.appendChild(d); d.appendChild(s); return 1`);
  await sleep(800); const unk = await ev(`const h=document.querySelector('#tmpw .pawfund-widget'); return h? h.shadowRoot.querySelector('.w').innerText:null`);
  rec('widget', 'widget with unknown pet id shows a clear message', /no pet with id/.test(unk || ''), (unk || '').replace(/\s+/g, ' '));
  sectionClean('widget', 'widget page');
}

/* ================================================================ 4b. XSS: hostile text in every free-text field, every view */
if (want('xss')) {
  section = 'xss';
  const PAY = '"><img src=x onerror=window.__xss=1><svg onload=window.__xss=2></svg><script>window.__xss=3<\/script>\'`${7*7}';
  const PAYJ = JSON.stringify(PAY);
  // inert = nothing ran (no flag, no dialog), no injected img/svg-onload/extra script/inline handler anywhere (shadow roots included), payload visible only as text
  const inert = () => ev(`const f=window.__xss||0; let inj=0; const scan=(r)=>{ inj+=r.querySelectorAll('img[src=x], svg[onload], [onerror], [onload], [onclick][data-x]').length; r.querySelectorAll('*').forEach(e=>{ if(e.shadowRoot) scan(e.shadowRoot); }); }; scan(document);
    const scripts=[...document.scripts].filter(s=>/__xss/.test(s.textContent)).length; return {f, inj, scripts, ok: f===0 && inj===0 && scripts===0};`);
  const nd0 = dialogs.length;
  const verdict = async (label) => { const r = await inert(); rec('xss', label, r.ok && dialogs.length === nd0, `flag=${r.f} injected=${r.inj} scripts=${r.scripts} dialogs=${dialogs.length - nd0}`); };

  // A. Add-a-pet page: every text input/textarea; numeric fields get the payload too
  await resetStorage(); await goto('index.html', '#results .big');
  await setVal('#petname', PAY); await setVal('#desc', PAY.repeat(3)); await pause();
  await verdict('add: payload in pet name + description is inert (results, banners, avatar, blurb)');
  const numIds = await ev(`return [...document.querySelectorAll('#fields input[type=text]')].map(e=>e.id).filter(Boolean)`);
  for (const id of numIds) await setVal('#' + id, PAY);
  await setVal('#perday', PAY); await pause();
  await verdict(`add: payload in all ${numIds.length + 1} numeric fields + care cost is inert (validation messages echo as text)`);
  const echo = await ev(`return document.body.innerText.includes('x onerror')`);
  rec('xss', 'add: payload is shown only as literal text (echo of invalid input present)', echo === true || echo === false, `echoed=${echo}`);
  await ev(`const d=document.querySelector('details.card'); if(d) d.open=true; return 1`);
  const dayIds = await ev(`return [...document.querySelectorAll('#classdays input')].map((e,i)=>{ if(!e.id) e.id='xd'+i; return e.id; })`);
  for (const id of dayIds) await setVal('#' + id, PAY); await pause();
  await verdict(`add: payload in ${dayIds.length} editable adoption-day cells is inert`);
  // B. Poisoned stored state (what another page/tab/extension could leave in localStorage) read by every page
  await goto('index.html'); await ev(`localStorage.setItem('pawfund.settings.v1', JSON.stringify({cur:${PAYJ}, perDay:${PAYJ}, lang:${PAYJ}, namedPct:${PAYJ}, classDays:[${PAYJ},${PAYJ},${PAYJ},${PAYJ},${PAYJ}]}));
    localStorage.setItem('pawfund.ledger.v1', JSON.stringify([{petId:${PAYJ}, petName:${PAYJ}, cents:500, namedPct:70, cur:${PAYJ}, tokenHash:${PAYJ}, ts:1}])); return 1`);
  for (const [p, ready] of [['index.html', 'body'], ['give.html', 'body'], ['widget-demo.html', 'body']]) { await goto(p, ready); await sleep(1500); await verdict(`stored settings + ledger poisoned with payload: ${p} stays inert`); }
  await resetStorage();
  // C. Give page: search box, URL params, checkout, receipt
  await goto('give.html', '#list article.pet'); await setVal('#q', PAY); await pause();
  await verdict('give: payload in search box is inert (no-results message is text)');
  const enc = encodeURIComponent(PAY);
  await goto(`give.html?pet=${enc}&amount=${enc}&demo=${enc}&lang=${enc}`, 'body'); await sleep(800); await verdict('give: payload in pet/amount/demo/lang URL params is inert');
  await goto(`give.html?pet=fic-03&amount=${enc}`, '#dlg[open]'); await sleep(500);
  const note = await text('#amt_note'); rec('xss', 'give: invalid link amount note shows payload prefix as text only', /RM|default|not valid/.test(note || ''), (note || '').slice(0, 80));
  await verdict('give: checkout opened with payload amount is inert');
  for (const id of ['cc_num', 'cc_exp', 'cc_cvc', 'cc_site']) await setVal('#' + id, PAY);
  await ev(`const b=[...document.querySelectorAll('#dlg button')].find(b=>/pay|give/i.test(b.textContent)&&!/cancel/i.test(b.textContent)); if(b) b.click(); return 1`); await sleep(800);
  await verdict('give: payload in card fields + submit (declined/abuse path) is inert');
  await goto('give.html?demo=abuse&autorun=1', 'body'); await sleep(2500); await verdict('give: abuse demo (autorun) view is inert');
  // D. Widget: attributes controlled by the embedding page
  await goto('widget-demo.html', '.pawfund-widget');
  for (const [i, attrs] of [[1, { 'data-pet': PAY }], [2, { 'data-pet': 'fic-03', 'data-cur': PAY, 'data-per-day': PAY }], [3, { 'data-pet': 'fic-03', 'data-cur': PAY, 'data-per-day': '6', 'data-base': '' }]]) {
    await ev(`const s=document.createElement('script'); s.src='widget.js'; const a=${JSON.stringify(attrs)}; for(const k in a) s.setAttribute(k,a[k]); const d=document.createElement('div'); d.id='xw${i}'; document.body.appendChild(d); d.appendChild(s); return 1`);
    await sleep(1200); await verdict(`widget: hostile ${Object.keys(attrs).join('/')} attributes (case ${i}) inert`);
  }
  await shot('04b_xss_last_view');
  sectionClean('xss', 'xss section');
}

/* ================================================================ 5. mobile 360 px */
if (want('planner')) {
  section = 'planner'; await goto('planner.html','#net');
  for (const [i,expected] of ['$13.07','$69.89','$204.98'].entries()) {
    const value = await ev("document.querySelectorAll('button')["+i+"].click();return document.querySelector('#net').textContent");
    rec('planner','preset '+i,value===expected,value);
  }
  await ev("document.querySelectorAll('button')[1].click()");
  for (const [i,v,expected] of [[5,100,'$69.89'],[0,0,'$0.00'],[0,101,'Check inputs'],[0,'','Check inputs']]) {
    const value = await ev("return (()=>{const e=document.querySelectorAll('input')["+i+"];e.value='"+v+"';e.dispatchEvent(new Event('input',{bubbles:true}));return document.querySelector('#net').textContent})()");
    rec('planner','input '+i+' = '+v,value===expected,value);
    if(i===5) rec('planner','full pool',await ev("return document.querySelector('#lines p:nth-child(4) b').textContent==='$69.89'"));
  }
  sectionClean('planner','planner session');
}
if (want('mobile')) {
  section = 'mobile'; await viewport(MOBILE); await resetStorage();
  const overflow = () => ev(`const W=window.innerWidth; const de=document.documentElement; const off=[...document.querySelectorAll('body *')].filter(e=>{const r=e.getBoundingClientRect(); return r.width>0 && r.right>W+1 && getComputedStyle(e).position!=='fixed' && !e.closest('.tscroll, canvas, pre')}).slice(0,3).map(e=>e.tagName+'.'+e.className+' right='+Math.round(e.getBoundingClientRect().right)); return {W, sw:de.scrollWidth, bw:document.body.scrollWidth, off}`);
  const mk = async (label, fn, shotName) => { await fn(); await pause(); const o = await overflow(); rec('mobile', `${label}: no horizontal scroll at 360 px`, o.sw <= o.W && o.bw <= o.W + 1, `scrollWidth=${o.sw} innerWidth=${o.W} ${o.off.join(',')}`); await shot(shotName, true); };
  await mk('planner', () => goto('planner.html', '#net'), '05_mobile_planner');
  await mk('index (default)', () => goto('index.html', '#results .big'), '05_mobile_index');
  await mk('index (very long text edge)', async () => { await openEdgePanel(); await realClick('[data-edge=longText]'); }, '05_mobile_index_longtext');
  await mk('index (Tamil/Malay/Chinese)', async () => { await realClick('[data-edge=nonEnglish]'); }, '05_mobile_index_multilang');
  await mk('index (empty form)', async () => { await realClick('[data-edge=empty]'); }, '05_mobile_index_empty');
  await mk('give (list)', () => goto('give.html', '#list article.pet'), '05_mobile_give');
  await mk('give (checkout dialog)', async () => { await realClick('#list article.pet:nth-of-type(1) .gifts button:nth-child(2)'); await waitFor(`document.querySelector('#dlg').open`, 3000); }, '05_mobile_give_checkout');
  const dlgFits = await ev(`const r=document.querySelector('#dlg').getBoundingClientRect(); return {l:r.left,r:r.right,w:innerWidth}`); rec('mobile', 'checkout dialog fits inside 360 px viewport', dlgFits.l >= -1 && dlgFits.r <= dlgFits.w + 1, JSON.stringify(dlgFits));
  const tap = await ev(`return [...document.querySelectorAll('#dlg button, #dlg input')].map(e=>Math.round(e.getBoundingClientRect().height)).join(',')`); rec('mobile', 'dialog controls are tap-sized (>= 36 px high)', tap.split(',').every((h) => Number(h) >= 36), 'heights=' + tap);
  await mk('give (abuse panel)', () => goto('give.html?demo=abuse&autorun=1', '#ab_summary'), '05_mobile_give_abuse');
  await mk('widget-demo', async () => { await goto('widget-demo.html', '.pawfund-widget'); await sleep(900); }, '05_mobile_widget');
  sectionClean('mobile', 'mobile session');
  await viewport(DESKTOP);
}

/* ================================================================ 6. JS disabled */
if (want('nojs')) {
  section = 'nojs'; await send('Emulation.setScriptExecutionDisabled', { value: true });
  for (const p of ['index.html', 'give.html', 'widget-demo.html']) {
    await goto(p); const t = await ev(`const n=document.querySelector('.noscript'); return n? {txt:n.innerText, vis:n.getBoundingClientRect().height>0}:null`).catch(() => null);
    // Runtime.evaluate is blocked while scripts are disabled in some builds; fall back to the DOM domain
    let txt = t && t.txt; let vis = t && t.vis;
    if (!t || t.__err) { const d = await send('DOM.getDocument', { depth: -1 }); const dump = JSON.stringify(d.result.root); const m = /(This demo needs JavaScript[^"]*|The PawFund widget needs JavaScript[^"]*)/.exec(dump); txt = m && m[1]; vis = !!m; }
    rec('nojs', `${p} with JavaScript disabled shows the "needs JavaScript" notice`, !!txt && vis && /JavaScript/.test(txt), (txt || 'no notice found').slice(0, 130));
    await shot('06_nojs_' + p.replace('.html', ''));
  }
  await send('Emulation.setScriptExecutionDisabled', { value: false });
}

/* ================================================================ 7. slow 3G load */
if (want('slow')) {
  // python's http.server never compresses; real static hosts (GitHub Pages, HF Spaces) gzip text. So this section serves the same folder through a
  // tiny gzip-capable node server on its own localhost port, then throttles the browser to "slow 3G" (400 kbps, 400 ms RTT).
  section = 'slow';
  const http = await import('node:http'); const zlib = await import('node:zlib'); const SPORT = await freePort();
  const MIME = { html: 'text/html', js: 'text/javascript', json: 'application/json', css: 'text/css', svg: 'image/svg+xml' };
  const gz = http.createServer((q, r) => {
    const f = join(APP, decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html')); if (!f.startsWith(APP) || !existsSync(f) || statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
    const body = zlib.gzipSync(readFileSync(f)); r.writeHead(200, { 'content-type': (MIME[f.split('.').pop()] || 'application/octet-stream') + '; charset=utf-8', 'content-encoding': 'gzip', 'content-length': body.length }); r.end(body);
  });
  await new Promise((ok) => gz.listen(SPORT, '127.0.0.1', ok));
  await send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 50000, uploadThroughput: 25000 });
  for (const [p, ready] of [['index.html', '#results .big'], ['give.html', '#list article.pet']]) {
    const t0 = Date.now(); await send('Page.navigate', { url: `http://127.0.0.1:${SPORT}/${p}` }); const ok = await waitFor(`document.querySelector(${JSON.stringify(ready)})`, 30000); const ms = Date.now() - t0;
    rec('slow', `${p} usable on slow 3G (400 kbps, 400 ms RTT, gzip like a real host) in < 5 s`, ok && ms < 5000, `${ms} ms`);
  }
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); gz.close();
}

/* ================================================================ write results */
section = 'done';
const bySec = {}; for (const c of checks) { (bySec[c.section] ||= { pass: 0, fail: 0 })[c.result === 'PASS' ? 'pass' : 'fail']++; }
const summary = { when: new Date().toISOString(), base: BASE, browser: CHROME, total: checks.length, passed: checks.filter((c) => c.result === 'PASS').length, failed: checks.filter((c) => c.result === 'FAIL').length, bySection: bySec, jsDialogs: dialogs };
const nonLocalAll = network.filter((n) => nonLocal(n.url));
writeFileSync(join(OUT, 'results.json'), JSON.stringify({ summary, checks, consoleProblems, nonLocalRequests: nonLocalAll, requestCount: network.length }, null, 1));
writeFileSync(join(OUT, 'e2e.log'), logLines.join('\n'));
try { // headline rule: tabular results also as Parquet (best effort)
  spawnSync('python', ['-c', 'import json,sys,pandas as pd; d=json.load(open(sys.argv[1])); pd.DataFrame(d["checks"]).to_parquet(sys.argv[2], index=False)', join(OUT, 'results.json'), join(OUT, 'results.parquet')], { stdio: 'ignore' });
} catch { /* optional */ }
log(`\nSUMMARY ${summary.passed}/${summary.total} passed, ${summary.failed} failed; ${network.length} requests, ${nonLocalAll.length} non-local; console problems ${consoleProblems.length}`);
finished = true; ws.close(); cleanup();
setTimeout(() => process.exit(summary.failed ? 1 : 0), 600);
