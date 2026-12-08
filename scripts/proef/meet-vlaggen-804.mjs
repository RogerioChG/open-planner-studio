import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';

const [action, comparison, size, blocksText, buildPath, filesPath, firstText = '1', mainBuildPath = ''] = process.argv.slice(2);
const blocks = Number(blocksText), first = Number(firstText);
const files = resolve(filesPath);
const profile = process.env.VLAG_PROFIEL === '1';
const arms = {
  'ord-on': { file: `plan-${size}.ifc`, flag: true, model: false },
  'ord-off': { file: `plan-${size}.ifc`, flag: false, model: false },
  'model-on': { file: `planned-${size}.ifc`, flag: true, model: true },
  'eq-off': { file: `ordinary-${size}.ifc`, flag: false, model: false },
  'ord-off-main': { file: `plan-${size}.ifc`, flag: false, model: false, main: true },
  'eq-off-main': { file: `ordinary-${size}.ifc`, flag: false, model: false, main: true },
};
const pair = { ord: ['ord-on', 'ord-off'], model: ['model-on', 'eq-off'], aa: ['ord-off', 'ord-off'], 'ord-main': ['ord-off', 'ord-off-main'], 'eq-main': ['eq-off', 'eq-off-main'] }[comparison];
assert(!pair.some(arm => arms[arm].main) || mainBuildPath, 'tweede build ontbreekt');
assert(pair, 'onbekende vergelijking');
assert(['open', 'tab'].includes(action), 'onbekende handeling');
const counts = {};
for (const { file } of Object.values(arms)) {
  try { counts[file] = ((await readFile(join(files, file), 'latin1')).match(/=IFCTASK\(/g) ?? []).length; } catch { }
}
for (const arm of pair) assert(counts[arms[arm].file] > 0, 'meetbestand ontbreekt: ' + arms[arm].file);
const mime = { '.js': 'application/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const serve = build => createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  const fixture = path.startsWith('/meetbestand/');
  const root = fixture ? files : build;
  const filepath = join(root, fixture ? path.slice(13) : path === '/' ? 'index.html' : path);
  if (!filepath.startsWith(root + '/')) { res.writeHead(404).end(); return; }
  const stream = createReadStream(filepath);
  stream.on('open', () => { res.setHeader('content-type', mime[extname(filepath)] ?? 'application/octet-stream'); stream.pipe(res); });
  stream.on('error', () => res.writeHead(404).end());
});
const servers = [serve(resolve(buildPath)), ...(mainBuildPath ? [serve(resolve(mainBuildPath))] : [])];
for (const server of servers) await new Promise(done => server.listen(0, '127.0.0.1', done));
const portOf = arm => servers[arms[arm].main ? 1 : 0].address().port;
const browser = await chromium.launch();
const timeout = 120_000;
console.log('ENV ' + JSON.stringify({ action, comparison, size, blocks, first, counts, chromium: browser.version() }));

function install({ flag, file }) {
  localStorage.setItem('ops-featureFlags', JSON.stringify(flag ? { ifcForeignContent: true } : {}));
  Object.defineProperty(document, 'featurePolicy', { configurable: true, value: undefined });
  const now = performance.now.bind(performance);
  const state = window.__matrix = { now, file, pending: 0, kind: null, armed: false };
  state.begin = (kind, id) => {
    Object.assign(state, { kind, id, start: null, finished: null, painted: null, armed: true, posts: [] });
    state.unsubscribe?.();
    state.unsubscribe = window.__OPS__.store.subscribe(s => {
      if (!state.armed || state.start === null || state.finished !== null) return;
      if (kind === 'open' && s.fileHandle?.name === state.file && s.tasks.length === state.count && !s.isDirty) state.finished = now();
      if (kind === 'tab' && s.activeDocumentId === id) state.finished = now();
    });
  };
  const fillRect = CanvasRenderingContext2D.prototype.fillRect;
  let painting = false;
  CanvasRenderingContext2D.prototype.fillRect = function (x, y, w, h) {
    if (state.armed && state.finished !== null && state.painted === null && !painting &&
        x === 0 && y === 0 && this.canvas.dataset?.testid === 'gantt-primary-canvas') {
      painting = true;
      const before = window.__OPS__.gantt.paintCount('primary');
      queueMicrotask(() => {
        if (window.__OPS__.gantt.paintCount('primary') > before) state.painted = now();
        painting = false;
      });
    }
    return fillRect.call(this, x, y, w, h);
  };
  const NativeWorker = Worker;
  const post = NativeWorker.prototype.postMessage;
  const open = new Map();
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      super(...args);
      this.__url = String(args[0]).split('/').pop().replace(/-[A-Za-z0-9_]+\.js.*/, '');
      const mine = new Set();
      open.set(this, mine);
      this.addEventListener('message', ({ data }) => {
        if (data && typeof data === 'object' && 'id' in data && mine.delete(data.id)) state.pending--;
      });
      this.addEventListener('error', () => { state.pending -= mine.size; mine.clear(); });
    }
  };
  NativeWorker.prototype.postMessage = function (message, ...args) {
    const mine = open.get(this);
    if (state.armed && state.start !== null && state.painted === null) {
      state.posts.push((this.__url ?? '?') + ':' + (message && typeof message === 'object' ? Object.keys(message).filter(k => k !== 'id').join('+') : typeof message));
    }
    if (mine && message && typeof message === 'object' && 'id' in message && !mine.has(message.id)) { mine.add(message.id); state.pending++; }
    return post.call(this, message, ...args);
  };
  window.showOpenFilePicker = async () => [await (await navigator.storage.getDirectory()).getFileHandle(state.file)];
  addEventListener('pointerdown', e => {
    if (e.isTrusted && state.armed) state.start ??= now();
  }, true);
}

async function setup(arm) {
  const { flag, file } = arms[arm];
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'nl-NL', reducedMotion: 'reduce' });
  await context.addInitScript(install, { flag, file });
  const page = await context.newPage();
  page.setDefaultTimeout(timeout);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().startsWith('Failed to load resource:')) errors.push(message.text()); });
  page.on('dialog', dialog => { void dialog.accept(); });
  await page.goto(`http://127.0.0.1:${portOf(arm)}/`);
  await page.locator('[data-ops-welcome-dialog] button').filter({ hasText: /^(Overslaan|Skip)$/ }).click();
  await page.evaluate(async ({ file, copies }) => {
    const response = await fetch('/meetbestand/' + file);
    if (!response.ok) throw new Error('Meetbestand ontbreekt: ' + file);
    const bytes = await response.arrayBuffer();
    const dir = await navigator.storage.getDirectory();
    for (const name of copies) {
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(bytes);
      await writable.close();
    }
  }, { file, copies: [file, 'tweede-' + file] });
  await page.waitForFunction(() => !!window.__OPS__);
  const flags = await page.evaluate(() => window.__OPS__.store.getState().ui.featureFlags);
  assert.equal(Boolean(flags.ifcForeignContent), flag);
  return { context, page, errors, open: page.locator('button.ribbon-btn').filter({ hasText: /^(Open|Openen)$/ }) };
}

async function settle(page) {
  await page.waitForFunction(() => window.__matrix.pending === 0, null, { timeout: 30_000 });
  await page.evaluate(() => new Promise(done => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300)));
}

async function openPlain(session, file, count, model) {
  const { page, open } = session;
  await page.evaluate(file => { window.__matrix.file = file; }, file);
  await open.click();
  const live = await (await page.waitForFunction(({ file, count }) => {
    const s = window.__OPS__.store.getState();
    if (s.fileHandle?.name !== file || s.tasks.length !== count || s.isDirty) return false;
    return { id: s.activeDocumentId, model: Boolean(s.ifcSource?.buildingModel) };
  }, { file, count })).jsonValue();
  assert.equal(live.model, model);
  return live;
}

async function startProfiler(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  return cdp;
}

async function observe(arm, slot, rep, position) {
  const { file, model } = arms[arm];
  const count = counts[file];
  const session = await setup(arm);
  const { page, context, errors } = session;
  const samples = [];
  try {
    if (action === 'open') {
      await page.evaluate(({ file, count }) => { window.__matrix.file = file; window.__matrix.count = count; window.__matrix.begin('open', null); }, { file, count });
      const cdp = profile ? await startProfiler(context, page) : null;
      await session.open.click();
      await page.waitForFunction(() => window.__matrix.painted !== null);
      if (cdp) await writeFile(`profiel-${arm}-${rep}-${position}-open.cpuprofile.gz`, gzipSync(JSON.stringify((await cdp.send('Profiler.stop')).profile)));
      const t = await page.evaluate(() => { const m = window.__matrix; m.armed = false; return { start: m.start, finished: m.finished, painted: m.painted }; });
      const live = await page.evaluate(() => { const s = window.__OPS__.store.getState(); return { model: Boolean(s.ifcSource?.buildingModel), count: s.tasks.length }; });
      assert.deepEqual(live, { model, count });
      assert(t.finished > t.start && t.painted >= t.finished, JSON.stringify(t));
      samples.push({ action: 'open', elapsed: t.finished - t.start }, { action: 'paint', elapsed: t.painted - t.finished }, { action: 'open-paint', elapsed: t.painted - t.start });
    } else {
      const one = await openPlain(session, file, count, model);
      await settle(page);
      const two = await openPlain(session, 'tweede-' + file, count, model);
      assert.notEqual(one.id, two.id);
      await settle(page);
      if (process.env.VLAG_BERICHTEN === '1') {
        const heap = await context.newCDPSession(page);
        await heap.send('HeapProfiler.enable');
        for (let i = 0; i < 3; i++) await heap.send('HeapProfiler.collectGarbage');
        const usage = await heap.send('Runtime.getHeapUsage');
        const objects = await page.evaluate(() => { const st = window.__OPS__.store.getState(); return st.documents.map(d => ({ id: d.id, keys: d.payload ? Object.keys(d.payload).length : 0, scan: d.sourceScan ? Object.keys(d.sourceScan) : null, content: d.content ?? null })); });
        console.log('HEAP ' + JSON.stringify({ arm, rep, position, used: usage.usedSize, total: usage.totalSize, objects }));
        if (rep === 1) {
          const chunks = [];
          heap.on('HeapProfiler.addHeapSnapshotChunk', e => chunks.push(e.chunk));
          await heap.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
          const snap = JSON.parse(chunks.join(''));
          const f = snap.snapshot.meta.node_fields, types = snap.snapshot.meta.node_types[0];
          const w = f.length, ti = f.indexOf('type'), ni = f.indexOf('name'), si = f.indexOf('self_size');
          const agg = new Map();
          for (let i = 0; i < snap.nodes.length; i += w) {
            const type = types[snap.nodes[i + ti]];
            let name = snap.strings[snap.nodes[i + ni]];
            if (type === 'string' || type === 'concatenated string' || type === 'sliced string') name = 'len' + (name.length > 10000 ? '>10k' : name.length > 1000 ? '>1k' : '<1k');
            const key = type + ' ' + String(name).slice(0, 60);
            const cur = agg.get(key) ?? [0, 0];
            cur[0] += snap.nodes[i + si]; cur[1]++;
            agg.set(key, cur);
          }
          const ef = snap.snapshot.meta.edge_fields, etypes = snap.snapshot.meta.edge_types[0];
          const ew = ef.length, eti = ef.indexOf('type'), eni = ef.indexOf('name_or_index'), eto = ef.indexOf('to_node');
          const eci = f.indexOf('edge_count');
          const count = snap.nodes.length / w;
          const retainers = Array.from({ length: count }, () => []);
          let e = 0;
          for (let n = 0; n < count; n++) {
            const ec = snap.nodes[n * w + eci];
            for (let k = 0; k < ec; k++, e += ew) {
              const type = etypes[snap.edges[e + eti]];
              if (type === 'weak') continue;
              const name = type === 'element' || type === 'hidden' ? '[' + snap.edges[e + eni] + ']' : snap.strings[snap.edges[e + eni]];
              retainers[snap.edges[e + eto] / w].push([n, type + ':' + name]);
            }
          }
          const label = n => types[snap.nodes[n * w + ti]] + ' ' + String(snap.strings[snap.nodes[n * w + ni]]).slice(0, 50) + ' #' + snap.nodes[n * w + si];
          const pathOf = start => {
            const prev = new Map([[start, null]]);
            const queue = [start];
            for (let qi = 0; qi < queue.length; qi++) {
              const n = queue[qi];
              if (n === 0) break;
              for (const [r, edge] of retainers[n]) if (!prev.has(r)) { prev.set(r, [n, edge]); queue.push(r); }
            }
            if (!prev.has(0)) return ['unreachable'];
            const out = [];
            let at = 0;
            while (at !== start && out.length < 40) { const [child, edge] = prev.get(at); out.push(label(at) + ' -' + edge + '->'); at = child; }
            out.push(label(start));
            return out.reverse().slice(0, 25);
          };
          const big = [];
          for (let n = 0; n < count; n++) if (snap.strings[snap.nodes[n * w + ni]] === 'system / JSArrayBufferData' && snap.nodes[n * w + si] > 100000) big.push(n);
          for (const n of big) console.log('PAD ' + JSON.stringify({ arm, what: 'buffer', path: pathOf(n) }));
          const sliced = [];
          for (let n = 0; n < count && sliced.length < 60; n++) if (types[snap.nodes[n * w + ti]] === 'sliced string') sliced.push(n);
          const seenPaths = new Map();
          for (const n of sliced) { const p = pathOf(n).slice(-8).map(x => x.replace(/#\d+/, '').replace(/@\d+/, '')).join(' '); seenPaths.set(p, (seenPaths.get(p) ?? 0) + 1); }
          for (const [p, c] of [...seenPaths].sort((x, y) => y[1] - x[1]).slice(0, 8)) console.log('SLICED ' + JSON.stringify({ arm, c, p }));
          console.log('SNAP ' + JSON.stringify({ arm, rows: [...agg].filter(([, v]) => v[0] > 20000).map(([k, v]) => [k, v[0], v[1]]) }));
        }
        await heap.detach();
      }
      for (const [name, target] of [['tab-heen', one.id], ['tab-terug', two.id]]) {
        if (process.env.VLAG_BERICHTEN === '1') {
          const frozen = await page.evaluate(() => {
            const draftable = v => v !== null && typeof v === 'object' && (Array.isArray(v) || v instanceof Map || v instanceof Set || [Object.prototype, null].includes(Object.getPrototypeOf(v)));
            const size = (v, seen) => { if (!draftable(v) || seen.has(v)) return 0; seen.add(v); let n = 1; const vals = v instanceof Map || v instanceof Set ? [...v.values()] : Object.values(v); for (const x of vals) n += size(x, seen); return n; };
            const out = [];
            const walk = (v, path, seen) => {
              if (!draftable(v) || seen.has(v)) return;
              seen.add(v);
              if (!Object.isFrozen(v)) { out.push(path + ' n=' + size(v, new Set())); if (out.length > 40) return; }
              const entries = v instanceof Map ? [...v.entries()].map(([k, x]) => ['<' + String(k).slice(0, 24) + '>', x]) : v instanceof Set ? [...v].map((x, i) => ['{' + i + '}', x]) : Object.entries(v);
              for (const [k, x] of entries) walk(x, path + '.' + k, seen);
            };
            const st = window.__OPS__.store.getState();
            const seen = new Set();
            for (const k of Object.keys(st)) if (typeof st[k] !== 'function') walk(st[k], 'state.' + k, seen);
            return { active: st.activeDocumentId, unfrozen: out.filter(p => !out.some(q => q !== p && p.startsWith(q.split(' ')[0] + '.'))).slice(0, 25) };
          });
          console.log('BEVROREN ' + JSON.stringify({ arm, name, ...frozen }));
        }
        await page.evaluate(id => window.__matrix.begin('tab', id), target);
        if (process.env.VLAG_BERICHTEN === '1') await page.evaluate(() => {
          const real = Object.isFrozen;
          const tally = new Map();
          let calls = 0;
          const changes = [];
          const t0 = performance.now();
          const stop = window.__OPS__.store.subscribe((st, prev) => {
            const keys = Object.keys(st).filter(k => st[k] !== prev[k] && typeof st[k] !== 'function');
            const ui = st.ui !== prev.ui ? Object.keys(st.ui).filter(k => st.ui[k] !== prev.ui[k]) : [];
            changes.push((performance.now() - t0).toFixed(1) + ':' + keys.join(',') + (ui.length ? ' ui=' + ui.join(',') : '') + ' @' + (new Error().stack.split('\n').slice(2, 9).map(l => l.trim().split(' ')[1]).join('<')));
          });
          setTimeout(stop, 400);
          window.__vries = { real, tally, calls: () => calls, changes };
          Object.isFrozen = function (obj) {
            const r = real(obj);
            calls++;
            if (!r) {
              const sig = Array.isArray(obj) ? 'array' + (obj.length > 20 ? '>20' : obj.length) + ':' + (obj[0] && typeof obj[0] === 'object' ? Object.keys(obj[0]).slice(0, 6).join(',') : typeof obj[0])
                : obj instanceof Map ? 'map' + obj.size : Object.keys(obj).slice(0, 8).join(',');
              tally.set(sig, (tally.get(sig) ?? 0) + 1);
            }
            return r;
          };
        });
        const cdp = profile ? await startProfiler(context, page) : null;
        await page.locator(`[data-ops-tab="${target}"]`).click();
        await page.waitForFunction(() => window.__matrix.finished !== null && window.__matrix.painted !== null);
        if (cdp) await writeFile(`profiel-${arm}-${rep}-${position}-${name}.cpuprofile.gz`, gzipSync(JSON.stringify((await cdp.send('Profiler.stop')).profile)));
        const t = await page.evaluate(() => { const m = window.__matrix; m.armed = false; return { start: m.start, finished: m.finished, painted: m.painted, posts: m.posts }; });
        assert(t.finished > t.start && t.painted >= t.finished, JSON.stringify(t));
        if (process.env.VLAG_BERICHTEN === '1') {
          await page.evaluate(() => new Promise(done => setTimeout(done, 450)));
          const vries = await page.evaluate(() => { const v = window.__vries; Object.isFrozen = v.real; return { calls: v.calls(), changes: v.changes }; });
          console.log('VRIES ' + JSON.stringify({ arm, name, ...vries }));
        }
        samples.push({ action: name, elapsed: t.finished - t.start }, { action: name + '-paint', elapsed: t.painted - t.start });
        await settle(page);
      }
    }
    assert.deepEqual(errors, []);
    for (const sample of samples) console.log('MATRIX ' + JSON.stringify({ arm, slot, comparison, size, rep, position, count, ...sample }));
  } catch (error) {
    console.log('MATRIX ERROR ' + JSON.stringify({ arm, rep, position, errors, message: String(error) }));
    throw error;
  } finally { await context.close(); }
}

try {
  const [a, b] = pair;
  for (let rep = first; rep < first + blocks; rep++) {
    const order = rep % 2 ? ['A', 'B', 'B', 'A'] : ['B', 'A', 'A', 'B'];
    for (const [position, slot] of order.entries()) await observe(slot === 'A' ? a : b, slot, rep, position);
  }
} finally {
  await browser.close();
  for (const server of servers) server.close();
}
