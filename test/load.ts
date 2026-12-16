/** Charge : ADMIN_PASSWORD=… node test/load.ts http://localhost:3000 300 60 — à ne pas lancer sur une épreuve réelle. */
const [base = 'http://localhost:3000', count = '300', seconds = '60'] = process.argv.slice(2);
const N = Number(count), S = Number(seconds);
const json = { 'content-type': 'application/json' };
const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: json, body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }) });
if (!login.ok) throw new Error(`Connexion admin refusée (${login.status})`);
const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
const exam = await (await fetch(`${base}/api/admin/exams`, { method: 'POST', headers: { ...json, cookie }, body: JSON.stringify({ name: 'Test de charge', startsAt: Date.now() - 60_000, endsAt: Date.now() + 3_600_000, retentionDays: 1 }) })).json() as { id: number; code: string };
const times: number[] = [];
let errors = 0;
const expected = new Map<string, string>();
await Promise.all(Array.from({ length: N }, async (_, k) => {
  let token = '';
  const call = async (path: string, body: object): Promise<any> => {
    const t = performance.now();
    const r = await fetch(`${base}/api/e/${exam.code}${path}`, { method: 'POST', headers: { ...json, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ client: `c${k}`, ...body }) });
    times.push(performance.now() - t);
    const j = await r.json() as any;
    if (!r.ok || j.resync) { errors++; if (errors < 5) console.log(path, r.status, j); }
    return j;
  };
  token = (await call('/join', { lastName: `Nom${k}`, firstName: 'Test' })).token;
  await call('/open', {});
  await call('/begin', {});
  let seq = 0, text = '';
  for (let s = 0; s < S; s++) {
    const events = Array.from({ length: 6 }, (_, i) => { const c = Math.random() < 0.17 ? ' ' : String.fromCharCode(97 + Math.floor(Math.random() * 26)); const e = { k: 'e', s: ++seq, t: Date.now() - 900 + i * 150, p: text.length, d: 0, i: c, kd: 3 }; text += c; return e; });
    await call('/sync', { events });
    await new Promise((r) => setTimeout(r, 900 + Math.random() * 200));
  }
  await call('/submit', { seq });
  expected.set(`Nom${k}`, text);
}));
times.sort((a, b) => a - b);
const t = performance.now();
const list = await (await fetch(`${base}/api/admin/exams/${exam.id}`, { headers: { cookie } })).json() as any;
console.log({ requetes: times.length, erreurs: errors, p50: times[times.length >> 1], p99: times[Math.floor(times.length * 0.99)], max: times.at(-1), listeAdminMs: performance.now() - t });
let wrong = 0;
for (const x of list.submissions) {
  const d = await (await fetch(`${base}/api/admin/submissions/${x.id}`, { headers: { cookie } })).json() as any;
  if (d.submission.text !== expected.get(x.lastName) || !d.submission.intact) wrong++;
}
console.log({ copies: list.submissions.length, copiesInexactes: wrong });
await fetch(`${base}/api/admin/exams/${exam.id}`, { method: 'DELETE', headers: { cookie } });
