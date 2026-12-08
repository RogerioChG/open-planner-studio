import { readFileSync } from 'node:fs';
const result = {};
for (const file of process.argv.slice(2)) {
  const arm = file.includes('voor') ? 'voor' : 'na';
  const per = result[arm] ??= { files: 0, windows: {} };
  per.files++;
  let phase = 'voor-ord';
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const marker = /^(ORD|SET)-(START|END)$/.exec(line);
    if (marker) { phase = marker[2] === 'START' ? marker[1] : `na-${marker[1]}`; continue; }
    if (phase !== 'ORD' && phase !== 'SET') continue;
    let kind, fn;
    let m = /\[bailout \(kind: ([\w-]+)[^)]*\): begin\. deoptimizing \S+ <JSFunction ([^ >]*)/.exec(line);
    if (m) { kind = `deopt`; fn = m[2]; }
    m = m ?? /\[compiling method \S+ <JSFunction ([^ >]*)[^>]*> \(target (\w+)\)(, mode: (\w+))?/.exec(line);
    if (!kind && m) { kind = `compile-${m[2]}${m[4] ? '-' + m[4] : ''}`; fn = m[1]; }
    if (!kind) {
      m = /\[completed (?:optimizing|compiling) \S+ <JSFunction ([^ >]*)[^>]*> \(target (\w+)\)/.exec(line);
      if (m) { kind = `done-${m[2]}`; fn = m[1]; }
    }
    if (!kind) continue;
    const w = per.windows[phase] ??= {};
    const key = `${kind} ${fn === '(sfi' || fn === '' ? '(anon)' : fn}`;
    w[key] = (w[key] ?? 0) + 1;
  }
}
for (const [arm, per] of Object.entries(result)) {
  for (const [phase, w] of Object.entries(per.windows)) {
    const rows = Object.entries(w).sort((a, b) => b[1] - a[1]);
    const totals = {};
    for (const [k, v] of rows) { const kind = k.split(' ')[0]; totals[kind] = (totals[kind] ?? 0) + v; }
    console.log(`TRACE ${arm} ${phase} processen ${per.files} ${JSON.stringify(totals)}`);
    for (const [k, v] of rows.slice(0, 40)) console.log(`TRACEFN ${arm} ${phase} ${v} ${k}`);
  }
}
