import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.ts';
import { buildApp } from '../src/app.ts';
import { analyse, similarities } from '../src/analysis.ts';
import type { ClientEvent } from '../src/types.ts';
// @ts-expect-error module navigateur sans types
import { applyEdit, diff } from '../public/diff.js';

let app: Awaited<ReturnType<typeof buildApp>>, db: DatabaseSync, dir: string, cookie = '';
const H = 3_600_000;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'anticheat-'));
  db = openDb(dir);
  app = await buildApp({ db, adminPassword: 'mot-de-passe-test', secureCookies: false, trustProxy: false });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: 'mot-de-passe-test' } });
  cookie = `admin=${r.cookies[0]!.value}`;
});
after(async () => { await app.close(); db.close(); rmSync(dir, { recursive: true }); });

const admin = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
  const r = await app.inject({ method, url: `/api/admin${url}`, headers: { cookie }, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.headers['content-type']?.toString().includes('json') ? r.json() : r.body };
};
const newExam = async (start: number, end: number, subject = 'Le sujet secret') =>
  (await admin('POST', '/exams', { name: 'Droit', startsAt: start, endsAt: end, instructions: 'Consignes', subject, retentionDays: 30 })).body;
const student = (code: string) => {
  let token = '';
  const client = Math.random().toString(36);
  const call = async (path: string, body: object = {}) => {
    const r = await app.inject({ method: 'POST', url: `/api/e/${code}${path}`, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: { client, ...body } });
    const j = r.json();
    if (j.token) token = j.token;
    return { status: r.statusCode, body: j };
  };
  return { call, join: (lastName: string, firstName: string) => call('/join', { lastName, firstName }) };
};
const type = (text: string, t: number, seq = 0, pos = 0) =>
  [...text].map((i, n) => ({ k: 'e', s: seq + n + 1, t: t + n, p: pos + n, d: 0, i, kd: 3 }));
const ready = async (exam: { code: string }, last = 'Durand', first = 'Léa') => {
  const st = student(exam.code);
  assert.equal((await st.join(last, first)).status, 200);
  await st.call('/open');
  assert.equal((await st.call('/begin')).status, 200);
  return st;
};
const one = async (id: number) => (await admin('GET', `/exams/${id}`)).body.submissions[0];

test('admin protégé et mot de passe limité', async () => {
  for (const url of ['/api/admin/exams', '/api/admin/submissions/1', '/api/admin/exams/1/export.csv', '/api//admin/exams', '/api/admin/%65xams']) {
    assert.notEqual((await app.inject(url)).statusCode, 200, url);
  }
  let last = 0;
  for (let i = 0; i < 9; i++) last = (await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: 'faux' }, remoteAddress: '9.9.9.9' })).statusCode;
  assert.equal(last, 429);
  assert.equal((await app.inject('/assets/..%2Fpackage.json')).statusCode, 404);
});

test('aide étudiante publique, documentation admin protégée', async () => {
  const r = await app.inject('/aide');
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.includes('id="guide"'));
  assert.equal((await app.inject('/assets/admin-aide.html')).statusCode, 404);
  assert.equal((await app.inject('/api/admin/aide')).statusCode, 401);
  assert.equal((await admin('GET', '/aide')).status, 200);
});

test('page de version à jour et licence accessible', async () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const page = (await app.inject('/version')).body;
  assert.ok(page.includes(`<strong>${version}</strong>`));
  assert.equal(/<h3>([\d.]+),/.exec(page)![1], version, 'historique à compléter');
  assert.equal((await app.inject('/health')).json().version, version);
  assert.match((await app.inject('/assets/LICENSE.txt')).body, /AFFERO GENERAL PUBLIC LICENSE/);
  for (const [, href] of page.matchAll(/href="(\/[^"]+)"/g)) assert.equal((await app.inject(href!)).statusCode, 200, href);
});

test('avant l’heure : inscription possible, sujet et saisie fermés', async () => {
  const e = await newExam(Date.now() + H, Date.now() + 2 * H);
  assert.ok(!(await app.inject(`/api/e/${e.code}`)).body.includes('secret'));
  const st = student(e.code);
  assert.equal((await st.join('Durand', 'Léa')).status, 200);
  const o = await st.call('/open');
  assert.equal(o.body.subject, null);
  assert.equal((await st.call('/begin')).status, 403);
  await st.call('/sync', { events: type('abc', Date.now()) });
  assert.equal((await one(e.id)).words, 0);
  assert.equal((await st.join('Durant', 'Léa')).body.lastName, 'Durant'); // correction du nom
});

test('saisie, renvoi d’un lot, trou de séquence et remise', async () => {
  const e = await newExam(Date.now() - H, Date.now() + H);
  const st = await ready(e);
  const ev = type('Bonjour à tous', Date.now());
  assert.equal((await st.call('/sync', { events: ev })).body.lastSeq, 14);
  assert.equal((await st.call('/sync', { events: ev })).body.lastSeq, 14);
  const gap = await st.call('/sync', { events: [{ k: 'e', s: 20, t: Date.now(), p: 0, d: 0, i: 'x', kd: 1 }] });
  assert.equal(gap.body.resync, true);
  assert.equal(gap.body.text, 'Bonjour à tous');
  assert.equal((await st.call('/submit', { seq: 3 })).status, 409);
  const sub = await st.call('/submit', { seq: 14 });
  assert.equal(sub.body.receipt.length, 12);
  await st.call('/sync', { events: type('!', Date.now(), 14, 14) });
  const row = await one(e.id);
  const d = (await admin('GET', `/submissions/${row.id}`)).body.submission;
  assert.equal(d.text, 'Bonjour à tous');
  assert.equal(d.intact, true);
  db.prepare("UPDATE batches SET payload = replace(payload, 'B', 'C') WHERE submission_id = ?").run(row.id);
  assert.equal((await admin('GET', `/submissions/${row.id}`)).body.submission.intact, false);
});

test('page modifiée : insertion ou suppression en bloc et horloge truquée refusées', async () => {
  const e = await newExam(Date.now() - H, Date.now() + H);
  const st = await ready(e);
  const r = await st.call('/sync', { events: [{ k: 'e', s: 1, t: Date.now(), p: 0, d: 0, i: 'Un long texte collé', kd: 1 }] });
  assert.equal(r.body.resync, true);
  assert.equal(r.body.text, '');
  await st.call('/sync', { events: type('a'.repeat(300), Date.now()) });
  assert.equal((await st.call('/sync', { events: [{ k: 'e', s: 301, t: Date.now(), p: 0, d: 300, i: '', kd: 1 }] })).body.text.length, 300);
  await st.call('/sync', { events: [{ k: 'e', s: 301, t: Date.now() + 60_000, p: 0, d: 1, i: '', kd: 1 }] });
  await st.call('/submit', { seq: 301 });
  const row = await one(e.id);
  assert.equal(row.level, 'strong');
  assert.ok(row.reasons.includes('Modification refusée par le serveur') && row.reasons.includes('Horodatage incohérent'));
});

test('un seul poste par nom, sauf autorisation ; un seul onglet', async () => {
  const e = await newExam(Date.now() - H, Date.now() + H);
  const a = await ready(e);
  await a.call('/sync', { events: type('abc', Date.now()) });
  const b = student(e.code);
  assert.equal((await b.join('DURAND', 'lea')).status, 409);
  await admin('POST', `/submissions/${(await one(e.id)).id}/takeover`, {});
  assert.equal((await b.join('Durand', 'Lea')).status, 200);
  assert.equal((await b.call('/open')).body.text, 'abc');
  assert.equal((await a.call('/sync', { events: [] })).status, 401);
  assert.equal((await b.call('/sync', { client: 'autre', events: [] })).body.error, 'other_tab');
});

test('clôture automatique, frappes tardives et tiers-temps', async () => {
  const e = await newExam(Date.now() - H, Date.now() + H);
  const st = await ready(e);
  const t = Date.now();
  await st.call('/sync', { events: type('abc', t) });
  db.prepare('UPDATE exams SET ends_at = ? WHERE id = ?').run(t + 100, e.id);
  db.prepare('UPDATE submissions SET begun_at = begun_at - 60000 WHERE exam_id = ?').run(e.id);
  db.prepare('UPDATE exams SET ends_at = ends_at - 20000 WHERE id = ?').run(e.id);
  app.sweep();
  assert.equal((await one(e.id)).closedBy, 'auto');
  const late = await st.call('/sync', { events: [{ k: 'e', s: 4, t, p: 3, d: 0, i: 'd', kd: 1 }] });
  assert.equal(late.body.resync, true); // frappe postérieure à la fin : refusée
  db.prepare('UPDATE exams SET ends_at = ? WHERE id = ?').run(t + 50, e.id);
  assert.equal((await st.call('/sync', { events: [{ k: 'e', s: 4, t, p: 3, d: 0, i: 'd', kd: 1 }] })).body.lastSeq, 4);
  await admin('POST', `/submissions/${(await one(e.id)).id}/settings`, { extraMinutes: 20 });
  assert.equal((await one(e.id)).status, 'writing');
});

test('aides accordées étudiant par étudiant', async () => {
  const e = await newExam(Date.now() - H, Date.now() + H);
  const a = await ready(e), b = await ready(e, 'Martin', 'Paul');
  const word = type('I recieve responsability', Date.now());
  await a.call('/sync', { events: word }); await b.call('/sync', { events: word });
  const fix = [{ k: 'e', s: 25, t: Date.now(), p: 2, d: 7, i: 'received it', kd: null, c: 1 }];
  assert.equal((await a.call('/sync', { events: fix })).body.resync, true); // pas encore autorisé
  const id = (await admin('GET', `/exams/${e.id}`)).body.submissions.find((s: { lastName: string }) => s.lastName === 'Durand').id;
  assert.equal((await admin('POST', `/submissions/${id}/settings`, { extraMinutes: 0, allowSpell: true })).status, 200);
  assert.deepEqual((await a.call('/sync', { events: [] })).body.aids, { menu: false, spell: true });
  assert.deepEqual((await b.call('/sync', { events: [] })).body.aids, { menu: false, spell: false });
  assert.equal((await a.call('/sync', { events: fix })).body.lastSeq, 25);
  assert.equal((await b.call('/sync', { events: fix })).body.resync, true);
  const paste = await a.call('/sync', { events: [{ k: 'e', s: 26, t: Date.now(), p: 0, d: 0, i: 'une phrase entière', kd: null, c: 1 }] });
  assert.equal(paste.body.resync, true); // une correction ne peut pas servir à coller
  await admin('POST', `/submissions/${id}/settings`, { extraMinutes: 0 }); // retrait : les corrections déjà faites passent encore
  assert.equal((await a.call('/sync', { events: [{ k: 'e', s: 26, t: Date.now(), p: 0, d: 1, i: 'We', kd: null, c: 1 }] })).body.lastSeq, 26);
  const d = (await admin('GET', `/submissions/${id}`)).body.submission;
  assert.equal(d.report.metrics.corrections, 2);
  assert.equal(d.intact, true);
});

test('PDF : copie avec rapport, rapport seul, ensemble', async () => {
  const e = await newExam(Date.now() - H, Date.now() + H);
  assert.equal((await admin('GET', `/exams/${e.id}/copies.pdf`)).status, 409);
  const a = await ready(e, 'Lefèvre', 'Zoé'), b = await ready(e, 'Martin', 'Paul');
  await a.call('/sync', { events: type('Œuvre → été', Date.now()) });
  await b.call('/sync', { events: type('Bonjour', Date.now()) });
  const id = (await admin('GET', `/exams/${e.id}`)).body.submissions[0].id;
  const pages: number[] = [];
  for (const url of [`/submissions/${id}/copie.pdf`, `/submissions/${id}/rapport.pdf`, `/exams/${e.id}/copies.pdf`]) {
    const r = await app.inject({ url: `/api/admin${url}`, headers: { cookie } });
    assert.equal(r.statusCode, 200, r.body.slice(0, 200));
    assert.ok(r.rawPayload.subarray(0, 5).toString() === '%PDF-');
    assert.match(r.headers['content-disposition'] as string, /^attachment/);
    pages.push(r.rawPayload.toString('latin1').match(/\/Type \/Page\b/g)!.length);
    assert.equal((await app.inject(`/api/admin${url}`)).statusCode, 401);
  }
  assert.deepEqual(pages, [2, 1, 4]);
});

test('purge, suppression et CSV', async () => {
  const e = await newExam(Date.now() - H, Date.now() + H);
  await ready(e, '=HYPERLINK("x")', 'Léa');
  const csv = (await admin('GET', `/exams/${e.id}/export.csv`)).body as string;
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  db.prepare('UPDATE exams SET starts_at = 0, ends_at = 1 WHERE id = ?').run(e.id);
  app.sweep();
  assert.equal((await admin('GET', `/exams/${e.id}`)).status, 404);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE exam_id = ?').get(e.id) as { n: number }).n, 0);
});

test('diff retrouve toute modification', () => {
  const abc = 'aab \n';
  for (let k = 0; k < 3000; k++) {
    const rnd = (n: number) => Array.from({ length: Math.floor(Math.random() * n) }, () => abc[Math.floor(Math.random() * 5)]).join('');
    const a = rnd(12), b = rnd(12);
    assert.equal(applyEdit(a, diff(a, b)), b);
  }
});

// ---------------------------------------------------------------- Analyse
let seed = 7;
const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
const LOREM = 'Le contrat est un accord de volontés entre plusieurs personnes. Il crée des obligations, les modifie, les transmet ou les éteint selon la règle. '.repeat(12);
type Profile = { gap: () => number; typo: number; pause: number; key?: number | null };
function write(p: Profile, text = LOREM, start = 1_000_000): ClientEvent[] {
  const out: ClientEvent[] = [];
  let t = start, s = 0, len = 0;
  const push = (pos: number, d: number, i: string) => { t += Math.round(p.gap()); out.push({ k: 'e', s: ++s, t, p: pos, d, i, kd: p.key === undefined ? 4 : p.key }); len += i.length - d; };
  for (const c of text) {
    if (c === ' ' && rand() < p.pause) t += 6000 + rand() * 20_000;
    if (rand() < p.typo) { push(len, 0, 'x'); push(len - 1, 1, ''); }
    push(len, 0, c);
  }
  return out;
}
const human = () => 60 + -Math.log(1 - rand()) * 130;
const titles = (ev: ClientEvent[]) => analyse(ev, [], ev.at(-1)!.t).signals.map((x) => `${x.level}:${x.title}`);

test('analyse : rédaction humaine sans signal', () => {
  assert.deepEqual(titles(write({ gap: human, typo: 0.08, pause: 0.06 })), []);
});
test('analyse : robots détectés', () => {
  assert.ok(titles(write({ gap: () => 100 + rand() * 10, typo: 0, pause: 0 })).includes('strong:Rythme trop régulier'));
  assert.ok(titles(write({ gap: () => 10 + rand() * 30, typo: 0.05, pause: 0.05 })).includes('strong:Vitesse de frappe impossible'));
  assert.ok(titles(write({ gap: human, typo: 0.08, pause: 0.06, key: null })).includes('strong:Saisie sans touche enfoncée'));
});
test('analyse : recopie signalée à vérifier, jamais en anomalie forte', () => {
  const r = titles(write({ gap: human, typo: 0.01, pause: 0.002 }));
  assert.ok(r.includes('review:Profil proche d’une recopie'));
  assert.ok(!r.some((x) => x.startsWith('strong')));
});
test('analyse : touche maintenue ignorée, absence puis passage fluide signalé', () => {
  const hold = Array.from({ length: 200 }, (_, n): ClientEvent => ({ k: 'e', s: n + 1, t: 1000 + n * 30, p: n, d: 0, i: '.', kd: 1 }));
  assert.deepEqual(titles(hold), []);
  const a = write({ gap: human, typo: 0.08, pause: 0.06 }, LOREM.slice(0, 800));
  const t = a.at(-1)!.t, n = a.length;
  const b = write({ gap: human, typo: 0, pause: 0 }, LOREM.slice(0, 500), t + 60_000).map((e) => ({ ...e, s: e.s + n + 2, ...(e.k === 'e' ? { p: e.p + 800 } : {}) }) as ClientEvent);
  const r = titles([...a, { k: 'sus', s: n + 1, t: t + 100, r: 'blur' }, { k: 'res', s: n + 2, t: t + 60_000 }, ...b]);
  assert.ok(r.includes('review:Long passage fluide après une absence'));
  assert.ok(r.includes('review:Sorties de l’épreuve'));
});
test('analyse : page fermée puis rouverte comptée comme absence', () => {
  const ev = write({ gap: human, typo: 0.08, pause: 0.06 }, LOREM.slice(0, 300));
  const t = ev.at(-1)!.t;
  const r = analyse(ev, [{ t: t + 90_000, r: 'reload', n: 88 }], t + 90_000);
  assert.equal(r.metrics.absenceMs, 88_000);
});
test('similarité : copies proches trouvées, sujet ignoré', () => {
  const words = (k: number) => Array.from({ length: 120 }, (_, i) => `mot${k}x${i}`).join(' ');
  const copies = [{ id: 1, text: `${words(1)} ${words(9)}` }, { id: 2, text: `${words(2)} ${words(9)}` }, { id: 3, text: `${words(3)} ${words(5)}` }, { id: 4, text: `${words(4)} ${words(5)}` }];
  const p = similarities(copies, words(5));
  assert.equal(p.length, 1);
  assert.deepEqual([p[0]!.a, p[0]!.b], [1, 2]);
});
