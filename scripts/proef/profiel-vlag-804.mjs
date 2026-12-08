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
  const self = new Map(), total = new Map();
  for (let i = 0; i < profile.samples.length; i++) {
    const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
    let id = profile.samples[i];
    const leaf = byId.get(id);
    self.set(keyOf(leaf), (self.get(keyOf(leaf)) ?? 0) + dt);
    const seen = new Set();
    while (id !== undefined) {
      const key = keyOf(byId.get(id));
      if (!seen.has(key)) { seen.add(key); total.set(key, (total.get(key) ?? 0) + dt); }
      id = parent.get(id);
    }
  }
  const key = phase + ' ' + arm;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push({ self, total });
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
  for (const field of ['total', 'self']) {
    const a = mean(on, field), b = mean(off, field);
    const keys = new Set([...a.keys(), ...b.keys()]);
    const rows = [...keys].map(k => ({ k, on: a.get(k) ?? 0, off: b.get(k) ?? 0 })).map(r => ({ ...r, d: r.on - r.off }))
      .filter(r => !/^\((idle|program|root|garbage collector)\)/.test(r.k) || field === 'self');
    rows.sort((x, y) => y.d - x.d);
    console.log(`PROFIEL ${phase} ${field} n=${on.length}/${off.length}`);
    for (const r of rows.slice(0, 45)) console.log(`PROFIEL ${phase} ${field} +${r.d.toFixed(2)} on=${r.on.toFixed(2)} off=${r.off.toFixed(2)} ${r.k}`);
    for (const r of rows.slice(-8)) console.log(`PROFIEL ${phase} ${field} ${r.d.toFixed(2)} on=${r.on.toFixed(2)} off=${r.off.toFixed(2)} ${r.k}`);
  }
}
