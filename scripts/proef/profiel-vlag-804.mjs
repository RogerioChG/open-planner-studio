import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const files = readdirSync('.').filter(name => /^profiel-.*\.cpuprofile\.gz$/.test(name));
const groups = new Map();
for (const name of files) {
  const [, arm, phase] = /^profiel-([a-z]+-[a-z]+)-\d+-\d+-(.+)\.cpuprofile\.gz$/.exec(name);
  const profile = JSON.parse(gunzipSync(readFileSync(name)).toString('utf8'));
  const byId = new Map(profile.nodes.map(node => [node.id, node]));
  const parent = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const keyOf = node => {
    const f = node.callFrame;
    const file = f.url ? f.url.slice(f.url.lastIndexOf('/') + 1) : '';
    return `${f.functionName || '(anon)'} ${file}:${f.lineNumber + 1}:${f.columnNumber + 1}`;
  };
  const self = new Map(), total = new Map(), chains = new Map(), lines = new Map(), app = new Map();
  const watch = /computeResourceLoad|state-vendor|materializeLibraryBoundary|switchDocument|capturePayload|publishActivation/;
  for (let i = 0; i < profile.samples.length; i++) {
    const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
    let id = profile.samples[i];
    const leaf = byId.get(id);
    self.set(keyOf(leaf), (self.get(keyOf(leaf)) ?? 0) + dt);
    if (watch.test(keyOf(leaf))) {
      const chain = [];
      for (let up = id, n = 0; up !== undefined && n < 60; up = parent.get(up), n++) chain.push(byId.get(up).callFrame.functionName || '(anon)');
      const deep = /state-vendor/.test(keyOf(leaf));
      const kept = deep ? chain.filter(name => !['(anon)', 'each', 'handleValue', 'freeze', 'isDraft', 'isDraftable', 'isPlainObject', 'getArchtype', 'isFrozen', 'isObjectish', 'isMap'].includes(name)) : chain.slice(1, 9);
      const ck = keyOf(leaf).split(' ')[0] + ' <- ' + kept.slice(0, 14).join(' <- ');
      chains.set(ck, (chains.get(ck) ?? 0) + dt);
      if (/state-vendor/.test(keyOf(leaf))) {
        const outside = [];
        for (let up = id, n = 0; up !== undefined && n < 400 && outside.length < 10; up = parent.get(up), n++) {
          const node = byId.get(up);
          if (!/state-vendor/.test(node.callFrame.url)) outside.push(keyOf(node));
        }
        const ak = keyOf(leaf) + ' <= ' + outside.join(' <- ');
        app.set(ak, (app.get(ak) ?? 0) + dt);
      }
    }
    const seen = new Set();
    while (id !== undefined) {
      const key = keyOf(byId.get(id));
      if (!seen.has(key)) { seen.add(key); total.set(key, (total.get(key) ?? 0) + dt); }
      id = parent.get(id);
    }
  }
  for (const node of profile.nodes) {
    if (!/computeResourceLoad|materializeLibraryBoundary/.test(node.callFrame.functionName) || !node.positionTicks) continue;
    for (const tick of node.positionTicks) {
      const lk = node.callFrame.functionName + ':' + tick.line;
      lines.set(lk, (lines.get(lk) ?? 0) + tick.ticks);
    }
  }
  const key = phase + ' ' + arm;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push({ self, total, chains, lines, app });
}
const mean = (list, field) => {
  const sum = new Map();
  for (const item of list) for (const [k, v] of item[field]) sum.set(k, (sum.get(k) ?? 0) + v / list.length);
  return sum;
};
const phases = new Set([...groups.keys()].map(key => key.split(' ')[0]));
for (const phase of phases) {
  const on = groups.get(phase + ' ord-on') ?? groups.get(phase + ' model-on');
  const off = groups.get(phase + ' ord-off') ?? groups.get(phase + ' eq-off');
  if (!on || !off) continue;
  for (const field of ['total', 'self', 'chains', 'lines', 'app']) {
    const a = mean(on, field), b = mean(off, field);
    const keys = new Set([...a.keys(), ...b.keys()]);
    const rows = [...keys].map(k => ({ k, on: a.get(k) ?? 0, off: b.get(k) ?? 0 })).map(r => ({ ...r, d: r.on - r.off }))
      .filter(r => !/^\((idle|program|root|garbage collector)\)/.test(r.k) || field !== 'total');
    rows.sort((x, y) => y.d - x.d);
    console.log(`PROFIEL ${phase} ${field} n=${on.length}/${off.length}`);
    for (const r of rows.slice(0, 45)) console.log(`PROFIEL ${phase} ${field} +${r.d.toFixed(2)} on=${r.on.toFixed(2)} off=${r.off.toFixed(2)} ${r.k}`);
    for (const r of rows.slice(-8)) console.log(`PROFIEL ${phase} ${field} ${r.d.toFixed(2)} on=${r.on.toFixed(2)} off=${r.off.toFixed(2)} ${r.k}`);
  }
}

import { execSync } from 'node:child_process';
const dir = 'meting/build/assets';
for (const name of readdirSync(dir).filter(n => /^state-vendor.*\.js$/.test(n))) {
  const text = readFileSync(dir + '/' + name, 'utf8').split('\n');
  for (let i = 370; i < 420 && i < text.length; i++) console.log(`BRON ${name}:${i + 1} ${text[i].slice(0, 200)}`);
}
void execSync;
