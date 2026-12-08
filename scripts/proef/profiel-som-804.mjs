import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const arms = process.argv.slice(2);
const merge = new Set(['tryMerge', 'prepareIfcWrite', 'prepareIfcWriteIn', 'writeIfcMerge']);
const per = {};
for (const arm of arms) {
  const self = new Map();
  let total = 0, gc = 0;
  for (const file of readdirSync(arm).filter(f => f.endsWith('.cpuprofile'))) {
    const p = JSON.parse(readFileSync(join(arm, file), 'utf8'));
    const nodes = new Map(p.nodes.map(n => [n.id, n]));
    const parent = new Map();
    for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const cls = new Map();
    const classify = id => {
      if (cls.has(id)) return cls.get(id);
      const names = [];
      for (let i = id; nodes.has(i); i = parent.get(i)) names.push(nodes.get(i).callFrame.functionName || '(anon)');
      const top = nodes.get(id).callFrame;
      const r = names[0] === '(garbage collector)' ? 'gc' : names.includes('writeIFC') && !names.some(n => merge.has(n)) ? 'ord' : 'other';
      const v = { r, key: `${top.functionName || '(anon)'}@${top.url.split('/').pop()}:${top.lineNumber}` };
      cls.set(id, v);
      return v;
    };
    let state = 'other';
    p.samples.forEach((s, k) => {
      const d = p.timeDeltas[k] / 1000;
      const { r, key } = classify(s);
      if (r === 'gc') { if (state === 'ord') gc += d; return; }
      state = r;
      if (r !== 'ord') return;
      total += d;
      self.set(key, (self.get(key) ?? 0) + d);
    });
  }
  per[arm] = { self, total, gc };
  console.log(`PROF ${arm} totaal ${total.toFixed(1)} ms, gc ${gc.toFixed(1)} ms`);
}
const [a, b] = arms;
const keys = new Set([...per[a].self.keys(), ...per[b].self.keys()]);
const rows = [...keys].map(k => ({ k, a: per[a].self.get(k) ?? 0, b: per[b].self.get(k) ?? 0 }));
for (const r of rows.sort((x, y) => (y.b - y.a) - (x.b - x.a)).slice(0, 30)) console.log(`PROFDIFF +${(r.b - r.a).toFixed(1)} ${a} ${r.a.toFixed(1)} ${b} ${r.b.toFixed(1)} ${r.k}`);
for (const r of rows.sort((x, y) => (y.a + y.b) - (x.a + x.b)).slice(0, 30)) console.log(`PROFTOP ${a} ${r.a.toFixed(1)} ${b} ${r.b.toFixed(1)} ${r.k}`);
