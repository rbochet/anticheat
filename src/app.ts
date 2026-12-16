import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import type { ExamRow, SubmissionRow } from './types.ts';
import { countWords, similarities, withSimilar, type Pair, type Similar } from './analysis.ts';
import { renderPdf, type PdfMode } from './pdf-job.ts';
import { effectiveEnd, Journal, sha256 } from './journal.ts';
import { INCIDENT_LABELS, LATE_DELIVERY, MAX_CORRECTION, MAX_DELETE, MAX_INSERT, SUSPEND_LABELS } from './rules.ts';

export interface Options { db: DatabaseSync; adminPassword: string; secureCookies: boolean; trustProxy: boolean; logger?: boolean }

const ROOT = join(import.meta.dirname, '..');
const PUBLIC = join(ROOT, 'public');
const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
const MIN = 60_000, DAY = 86_400_000;
const SESSION_MS = 12 * 60 * MIN;
const ONLINE_MS = 15_000;

class HttpError extends Error {
  statusCode: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.statusCode = status; this.code = code; }
}
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const nameKey = (last: string, first: string): string =>
  `${last} ${first}`.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const newCode = (): string => {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: 10 }, () => abc[randomInt(abc.length)]).join('');
};

export async function buildApp(opt: Options): Promise<FastifyInstance & { sweep: () => void }> {
  const { db } = opt;
  const journal = new Journal(db);
  const app = Fastify({ logger: opt.logger ?? false, trustProxy: opt.trustProxy ? (_addr: string, hop: number) => hop < 1 : false, bodyLimit: 2 * 1024 * 1024 });
  await app.register(cookie);

  // Quelques fichiers fixes, chargés en mémoire : aucun chemin n'est construit à partir de l'URL.
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.aff': 'text/plain; charset=utf-8', '.dic': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
  const sources = [...readdirSync(PUBLIC).filter((f) => extname(f) in types).map((f) => [f, join(PUBLIC, f)] as const), ['LICENSE.txt', join(ROOT, 'LICENSE')] as const];
  const files = new Map(sources.map(([f, path]) => {
    let body = readFileSync(path);
    if (f === 'version.html') body = Buffer.from(body.toString().replace('{{VERSION}}', VERSION));
    return [f, { body, gzip: gzipSync(body), type: types[extname(f)]!, etag: `"${sha256(body.toString()).slice(0, 20)}"` }] as const;
  }));
  const sendFile = (req: FastifyRequest, reply: FastifyReply, name: string) => {
    const f = files.get(name);
    if (!f) throw new HttpError(404, 'not_found', 'Page introuvable.');
    reply.header('cache-control', 'no-cache').header('etag', f.etag);
    if (req.headers['if-none-match'] === f.etag) return reply.code(304).send();
    reply.type(f.type).header('vary', 'accept-encoding');
    return /\bgzip\b/.test(req.headers['accept-encoding'] ?? '') ? reply.header('content-encoding', 'gzip').send(f.gzip) : reply.send(f.body);
  };

  app.addHook('onSend', async (req, reply) => {
    reply.header('content-security-policy', "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-robots-tag', 'noindex, nofollow');
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    reply.code(status).send({ error: status >= 500 ? 'internal' : err.code ?? 'bad_request', message: status >= 500 ? 'Erreur interne.' : err.message });
  });

  const examById = (id: unknown): ExamRow => {
    const e = db.prepare('SELECT * FROM exams WHERE id = ?').get(Number(id) || 0) as unknown as ExamRow | undefined;
    if (!e) throw new HttpError(404, 'not_found', 'Épreuve introuvable.');
    return e;
  };
  const examByCode = (code: unknown): ExamRow => {
    const e = db.prepare('SELECT * FROM exams WHERE code = ?').get(String(code)) as unknown as ExamRow | undefined;
    if (!e) throw new HttpError(404, 'not_found', 'Ce lien ne correspond à aucune épreuve.');
    return e;
  };
  const subById = (id: unknown): SubmissionRow => {
    const s = journal.submission(Number(id) || 0);
    if (!s) throw new HttpError(404, 'not_found', 'Copie introuvable.');
    return s;
  };

  // ======================= Pages =======================
  app.get('/health', async () => { db.prepare('SELECT 1').get(); return { ok: true, version: VERSION }; });
  app.get('/', (_q, r) => r.redirect('/admin'));
  app.get('/admin', (q, r) => sendFile(q, r, 'admin.html'));
  app.get('/aide', (q, r) => sendFile(q, r, 'aide.html'));
  app.get('/version', (q, r) => sendFile(q, r, 'version.html'));
  app.get('/assets/:file', (q, r) => {
    const { file } = q.params as { file: string };
    // La documentation admin décrit les seuils de détection : elle n'est servie qu'une fois connecté.
    if (file === 'admin-aide.html' || file === 'version.html') throw new HttpError(404, 'not_found', 'Page introuvable.');
    return sendFile(q, r, file);
  });
  app.get('/e/:code', (q, r) => sendFile(q, r, 'exam.html'));

  // ======================= Étudiant =======================
  const publicExam = (e: ExamRow) => ({
    name: e.name, startsAt: e.starts_at, endsAt: e.ends_at, instructions: e.instructions,
    retentionDays: e.retention_days, now: Date.now(), maxInsert: MAX_INSERT, maxDelete: MAX_DELETE, maxCorrection: MAX_CORRECTION,
  });
  const state = (e: ExamRow, s: SubmissionRow) => ({
    now: Date.now(), startsAt: e.starts_at, endsAt: effectiveEnd(e, s), status: s.status,
    firstName: s.first_name, lastName: s.last_name, lastSeq: s.last_seq,
    aids: { menu: !!s.allow_menu, spell: !!s.allow_spell },
    ...(s.status === 'submitted' ? { receipt: s.chain.slice(0, 12), submittedAt: s.submitted_at, closedBy: s.closed_by } : {}),
  });
  const student = (req: FastifyRequest): { exam: ExamRow; sub: SubmissionRow } => {
    const exam = examByCode((req.params as { code: string }).code);
    const token = /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization ?? '')?.[1];
    const sub = token && db.prepare('SELECT * FROM submissions WHERE exam_id = ? AND token_hash = ?')
      .get(exam.id, sha256(token)) as unknown as SubmissionRow | undefined;
    if (!sub) throw new HttpError(401, 'unknown_session', 'Cette copie n’est plus ouverte sur ce poste.');
    return { exam, sub };
  };
  const sameClient = (req: FastifyRequest, sub: SubmissionRow): void => {
    if (str((req.body as Record<string, unknown>)?.client, 64) !== sub.client_id) {
      throw new HttpError(409, 'other_tab', 'L’épreuve est ouverte dans un autre onglet.');
    }
  };

  app.get('/api/e/:code', async (req) => publicExam(examByCode((req.params as { code: string }).code)));

  app.post('/api/e/:code/join', async (req) => {
    const exam = examByCode((req.params as { code: string }).code);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const first = str(body.firstName, 80), last = str(body.lastName, 80);
    const key = nameKey(last, first);
    if (!nameKey(first, '') || !nameKey(last, '')) throw new HttpError(400, 'name', 'Indiquez votre nom et votre prénom.');
    const now = Date.now();
    if (now > exam.ends_at) throw new HttpError(403, 'ended', 'L’épreuve est terminée.');
    const ua = str(req.headers['user-agent'], 300);

    const existing = db.prepare('SELECT * FROM submissions WHERE exam_id = ? AND name_key = ?')
      .get(exam.id, key) as unknown as SubmissionRow | undefined;

    // Correction du nom avant le début, depuis le même poste.
    if (req.headers.authorization) {
      const { sub } = student(req);
      if (sub.status !== 'waiting') throw new HttpError(409, 'started', 'Le nom ne peut plus être modifié.');
      if (existing && existing.id !== sub.id) throw new HttpError(409, 'name_taken', 'Une copie existe déjà à ce nom.');
      db.prepare('UPDATE submissions SET first_name = ?, last_name = ?, name_key = ? WHERE id = ?').run(first, last, key, sub.id);
      return state(exam, subById(sub.id));
    }

    const token = randomBytes(32).toString('base64url');
    if (existing) {
      if (existing.takeover_until < now) {
        throw new HttpError(409, 'name_taken', 'Une copie existe déjà à ce nom. Si vous changez d’ordinateur, demandez à un surveillant de l’autoriser. Si vous avez un homonyme, ajoutez votre deuxième prénom.');
      }
      db.prepare('UPDATE submissions SET token_hash = ?, takeover_until = 0, client_id = ?, user_agent = ? WHERE id = ?')
        .run(sha256(token), '', ua, existing.id);
      journal.serverEvent(existing.id, 'device_change', Math.round((now - existing.last_seen) / 1000), now);
      return { token, ...state(exam, subById(existing.id)) };
    }
    const r = db.prepare(`INSERT INTO submissions (exam_id, first_name, last_name, name_key, token_hash, joined_at, last_seen, user_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(exam.id, first, last, key, sha256(token), now, now, ua);
    return { token, ...state(exam, subById(r.lastInsertRowid)) };
  });

  /** Ouverture ou réouverture de la page : cet onglet devient le seul actif. */
  app.post('/api/e/:code/open', async (req) => {
    const { exam, sub } = student(req);
    const client = str((req.body as Record<string, unknown>)?.client, 64);
    if (!client) throw new HttpError(400, 'client', 'Requête invalide.');
    const now = Date.now();
    if (sub.status === 'writing' && sub.client_id) journal.serverEvent(sub.id, 'reload', Math.round((now - sub.last_seen) / 1000), now);
    db.prepare('UPDATE submissions SET client_id = ?, last_seen = ? WHERE id = ?').run(client, now, sub.id);
    return { ...state(exam, sub), text: sub.text, subject: sub.begun_at ? exam.subject : null };
  });

  app.post('/api/e/:code/begin', async (req) => {
    const { exam, sub } = student(req);
    sameClient(req, sub);
    const now = Date.now();
    if (now < exam.starts_at) throw new HttpError(403, 'too_early', 'L’épreuve n’a pas commencé.');
    if (now > effectiveEnd(exam, sub)) throw new HttpError(403, 'ended', 'L’épreuve est terminée.');
    if (sub.status === 'waiting') {
      db.prepare("UPDATE submissions SET status = 'writing', begun_at = ?, last_t = ?, last_seen = ? WHERE id = ?").run(now, now, now, sub.id);
    }
    return { ...state(exam, subById(sub.id)), text: sub.text, subject: exam.subject };
  });

  app.post('/api/e/:code/sync', async (req) => {
    const { exam, sub } = student(req);
    sameClient(req, sub);
    const now = Date.now();
    const events = (req.body as { events?: unknown }).events;
    const late = sub.closed_by === 'auto' && now < effectiveEnd(exam, sub) + LATE_DELIVERY;
    if (!Array.isArray(events) || events.length === 0 || !sub.begun_at || (sub.status !== 'writing' && !late)) {
      db.prepare('UPDATE submissions SET last_seen = ? WHERE id = ?').run(now, sub.id);
      return state(exam, sub);
    }
    if (events.length > 1000) throw new HttpError(413, 'too_many', 'Lot trop volumineux.');
    const ok = journal.ingest(exam, sub, events, now);
    const after = subById(sub.id);
    return { ...state(exam, after), ...(ok ? {} : { resync: true, text: after.text }) };
  });

  app.post('/api/e/:code/submit', async (req) => {
    const { exam, sub } = student(req);
    sameClient(req, sub);
    if (sub.status === 'writing') {
      if ((req.body as { seq?: unknown }).seq !== sub.last_seq) throw new HttpError(409, 'not_synced', 'Des frappes sont encore en cours d’envoi.');
      db.prepare("UPDATE submissions SET status = 'submitted', closed_by = 'student', submitted_at = ?, report = NULL WHERE id = ?").run(Date.now(), sub.id);
    }
    return state(exam, subById(sub.id));
  });

  // ======================= Admin : connexion =======================
  const salt = randomBytes(16);
  const expected = scryptSync(opt.adminPassword, salt, 32);
  const failures = new Map<string, { n: number; until: number }>();
  const isAdmin = (req: FastifyRequest): boolean => {
    const t = req.cookies.admin;
    return !!t && !!db.prepare('SELECT 1 FROM admin_sessions WHERE token_hash = ? AND expires_at > ?').get(sha256(t), Date.now());
  };
  const cookieOpts = { path: '/', httpOnly: true, sameSite: 'strict' as const, secure: opt.secureCookies };

  app.post('/api/admin/login', async (req, reply) => {
    const now = Date.now();
    const f = failures.get(req.ip);
    if (f && f.until > now && f.n >= 8) throw new HttpError(429, 'locked', 'Trop de tentatives. Réessayez dans 15 minutes.');
    const given = scryptSync(str((req.body as Record<string, unknown>)?.password, 200), salt, 32);
    if (!timingSafeEqual(given, expected)) {
      failures.set(req.ip, { n: f && f.until > now ? f.n + 1 : 1, until: now + 15 * MIN });
      throw new HttpError(401, 'password', 'Mot de passe incorrect.');
    }
    failures.delete(req.ip);
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO admin_sessions VALUES (?, ?)').run(sha256(token), now + SESSION_MS);
    reply.setCookie('admin', token, { ...cookieOpts, maxAge: SESSION_MS / 1000 });
    return { ok: true };
  });

  // ======================= Admin : épreuves et copies =======================
  await app.register(async (admin) => {
    admin.addHook('onRequest', async (req) => {
      if (!isAdmin(req)) throw new HttpError(401, 'login', 'Connexion requise.');
    });

    admin.get('/aide', async (q, r) => sendFile(q, r, 'admin-aide.html'));

    admin.post('/logout', async (req, reply) => {
      db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(sha256(req.cookies.admin ?? ''));
      reply.clearCookie('admin', cookieOpts);
      return { ok: true };
    });

    const readExam = (body: unknown) => {
      const b = (body ?? {}) as Record<string, unknown>;
      const name = str(b.name, 200), startsAt = Number(b.startsAt), endsAt = Number(b.endsAt);
      const retention = Math.round(Number(b.retentionDays));
      if (!name) throw new HttpError(400, 'name', 'Donnez un nom à l’épreuve.');
      if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt)) throw new HttpError(400, 'dates', 'Indiquez la date et les heures.');
      if (endsAt <= startsAt) throw new HttpError(400, 'dates', 'La fin doit être après le début.');
      if (endsAt - startsAt > DAY) throw new HttpError(400, 'dates', 'L’épreuve ne peut pas dépasser 24 heures.');
      if (!(retention >= 1 && retention <= 3650)) throw new HttpError(400, 'retention', 'La conservation doit être comprise entre 1 et 3650 jours.');
      return [name, startsAt, endsAt, str(b.instructions, 5000), str(b.subject, 50_000), retention] as const;
    };
    const examView = (e: ExamRow) => ({
      id: e.id, code: e.code, name: e.name, startsAt: e.starts_at, endsAt: e.ends_at,
      instructions: e.instructions, subject: e.subject, retentionDays: e.retention_days,
    });

    admin.get('/exams', async () => {
      const rows = db.prepare(`SELECT e.*, COUNT(s.id) AS total, COALESCE(SUM(s.status = 'submitted'), 0) AS submitted
        FROM exams e LEFT JOIN submissions s ON s.exam_id = e.id GROUP BY e.id ORDER BY e.starts_at DESC`).all();
      return (rows as unknown as (ExamRow & { total: number; submitted: number })[])
        .map((e) => ({ ...examView(e), total: e.total, submitted: e.submitted }));
    });
    admin.post('/exams', async (req) => {
      const v = readExam(req.body);
      const r = db.prepare(`INSERT INTO exams (name, starts_at, ends_at, instructions, subject, retention_days, code, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(...v, newCode(), Date.now());
      return examView(examById(r.lastInsertRowid));
    });
    admin.put('/exams/:id', async (req) => {
      const e = examById((req.params as { id: string }).id);
      db.prepare('UPDATE exams SET name = ?, starts_at = ?, ends_at = ?, instructions = ?, subject = ?, retention_days = ? WHERE id = ?')
        .run(...readExam(req.body), e.id);
      reopenAuto(e.id);
      return examView(examById(e.id));
    });
    admin.delete('/exams/:id', async (req) => {
      db.prepare('DELETE FROM exams WHERE id = ?').run(examById((req.params as { id: string }).id).id);
      return { ok: true };
    });

    /** Une copie close à l'heure est rouverte si sa fin est repoussée. */
    const reopenAuto = (examId: number): void => {
      db.prepare(`UPDATE submissions SET status = 'writing', closed_by = NULL, submitted_at = NULL, report = NULL
        WHERE exam_id = ? AND closed_by = 'auto' AND (SELECT ends_at FROM exams WHERE id = exam_id) + extra_minutes * 60000 > ?`)
        .run(examId, Date.now());
    };

    const pairCache = new Map<number, { key: string; pairs: Pair[] }>();
    const examPairs = (exam: ExamRow, subs: SubmissionRow[]): Pair[] => {
      const done = subs.filter((s) => s.status === 'submitted');
      const key = done.map((s) => `${s.id}:${s.last_seq}`).join();
      const hit = pairCache.get(exam.id);
      if (hit?.key === key) return hit.pairs;
      const pairs = similarities(done, `${exam.subject}\n${exam.instructions}`);
      pairCache.set(exam.id, { key, pairs });
      return pairs;
    };
    const similarTo = (id: number, pairs: Pair[]): Similar[] => pairs.filter((p) => p.a === id || p.b === id).map((p) => {
      const other = journal.submission(p.a === id ? p.b : p.a);
      return { id: other?.id ?? 0, name: other ? `${other.last_name} ${other.first_name}` : '', shared: p.shared, ratio: p.ratio, excerpt: p.excerpt };
    });
    const summary = (exam: ExamRow, s: SubmissionRow, pairs: Pair[]) => {
      const report = s.status === 'submitted' && s.begun_at ? journal.report(exam, s) : null;
      const full = report && withSimilar(report, similarTo(s.id, pairs));
      return {
        id: s.id, firstName: s.first_name, lastName: s.last_name, status: s.status, closedBy: s.closed_by,
        online: s.status !== 'submitted' && Date.now() - s.last_seen < ONLINE_MS, begunAt: s.begun_at, submittedAt: s.submitted_at,
        extraMinutes: s.extra_minutes, allowMenu: !!s.allow_menu, allowSpell: !!s.allow_spell, takeover: s.takeover_until > Date.now(), words: countWords(s.text), incidents: s.incidents,
        level: full?.level ?? null,
        reasons: full ? full.signals.filter((x) => x.level === 'strong' || x.level === 'review').map((x) => x.title) : [],
        absenceMs: report?.metrics.absenceMs ?? null,
      };
    };
    const allSubs = (examId: number): SubmissionRow[] =>
      db.prepare('SELECT * FROM submissions WHERE exam_id = ? ORDER BY name_key').all(examId) as unknown as SubmissionRow[];

    admin.get('/exams/:id', async (req) => {
      const exam = examById((req.params as { id: string }).id);
      const subs = allSubs(exam.id);
      const pairs = examPairs(exam, subs);
      const fresh = subs.map((s) => summary(exam, s, pairs));
      return { exam: examView(exam), now: Date.now(), submissions: fresh };
    });

    admin.get('/exams/:id/export.csv', async (req, reply) => {
      const exam = examById((req.params as { id: string }).id);
      const subs = allSubs(exam.id);
      const pairs = examPairs(exam, subs);
      const levels: Record<string, string> = { ok: 'Rien à signaler', review: 'À vérifier', strong: 'Anomalie forte' };
      const states: Record<string, string> = { waiting: 'Non commencée', writing: 'En cours', submitted: 'Rendue' };
      const cell = (v: unknown): string => {
        let s = String(v ?? '');
        if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // évite l'exécution de formules dans un tableur
        return `"${s.replaceAll('"', '""')}"`;
      };
      const lines = [['Nom', 'Prénom', 'État', 'Rendue le', 'Mots', 'Authenticité', 'Motifs', 'Absences (s)', 'Tiers-temps (min)', 'Texte']];
      for (const s of subs) {
        const v = summary(exam, s, pairs);
        lines.push([v.lastName, v.firstName, states[v.status]!, v.submittedAt ? new Date(v.submittedAt).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }) : '',
          String(v.words), v.level ? levels[v.level]! : '', v.reasons.join(' ; '), v.absenceMs === null ? '' : String(Math.round(v.absenceMs / 1000)), String(v.extraMinutes), s.text]);
      }
      reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="epreuve-${exam.code}.csv"`);
      return '﻿' + lines.map((l) => l.map(cell).join(';')).join('\r\n');
    });

    admin.get('/submissions/:id', async (req) => {
      const s = subById((req.params as { id: string }).id);
      const exam = examById(s.exam_id);
      const pairs = examPairs(exam, allSubs(exam.id));
      const { events, serverEvents, intact } = journal.read(s);
      const report = journal.report(exam, s);
      return {
        exam: examView(exam), labels: { incidents: INCIDENT_LABELS, suspensions: SUSPEND_LABELS },
        submission: {
          ...summary(exam, s, pairs), text: s.text, endsAt: effectiveEnd(exam, s), userAgent: s.user_agent,
          chain: s.chain, intact, report: { ...report, ...withSimilar(report, similarTo(s.id, pairs)) }, events, serverEvents,
        },
      };
    });

    const sendPdf = async (reply: FastifyReply, exam: ExamRow, subs: SubmissionRow[], mode: PdfMode, title: string) => {
      const pairs = examPairs(exam, allSubs(exam.id));
      const pdf = await renderPdf({ dbPath: db.location()!, examId: exam.id, mode, copies: subs.map((s) => ({ id: s.id, similar: similarTo(s.id, pairs) })) });
      const name = `${title}.pdf`.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').slice(-180);
      const ascii = name.normalize('NFD').replace(/[^\x20-\x7e]/g, '');
      return reply.type('application/pdf')
        .header('content-disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
        .send(pdf);
    };
    for (const [file, mode, label] of [['copie', 'full', 'rapport et copie'], ['rapport', 'report', 'rapport']] as const) {
      admin.get(`/submissions/:id/${file}.pdf`, async (req, reply) => {
        const s = subById((req.params as { id: string }).id);
        if (!s.begun_at) throw new HttpError(409, 'empty', 'L’étudiant n’a pas commencé l’épreuve.');
        const exam = examById(s.exam_id);
        return sendPdf(reply, exam, [s], mode, `${exam.name} - ${s.last_name} ${s.first_name} - ${label}`);
      });
    }
    admin.get('/exams/:id/copies.pdf', async (req, reply) => {
      const exam = examById((req.params as { id: string }).id);
      const subs = allSubs(exam.id).filter((s) => s.begun_at);
      if (!subs.length) throw new HttpError(409, 'empty', 'Aucune copie à télécharger pour le moment.');
      return sendPdf(reply, exam, subs, 'full', `${exam.name} - rapports et copies`);
    });

    admin.post('/submissions/:id/:action', async (req) => {
      const { id, action } = req.params as { id: string; action: string };
      const s = subById(id);
      const exam = examById(s.exam_id);
      if (action === 'takeover') {
        db.prepare('UPDATE submissions SET takeover_until = ? WHERE id = ?').run(Date.now() + 10 * MIN, s.id);
      } else if (action === 'settings') {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const m = Math.round(Number(b.extraMinutes));
        if (!(m >= 0 && m <= 600)) throw new HttpError(400, 'minutes', 'Indiquez un nombre de minutes entre 0 et 600.');
        const menu = b.allowMenu === true ? 1 : 0, spell = b.allowSpell === true ? 1 : 0;
        db.prepare('UPDATE submissions SET extra_minutes = ?, allow_menu = ?, allow_spell = ?, aids_ever = MAX(aids_ever, ?), report = NULL WHERE id = ?')
          .run(m, menu, spell, menu | spell, s.id);
        reopenAuto(exam.id);
      } else if (action === 'reopen') {
        if (s.status !== 'submitted') throw new HttpError(409, 'not_submitted', 'Cette copie n’est pas rendue.');
        if (Date.now() > effectiveEnd(exam, s)) throw new HttpError(409, 'ended', 'L’heure de fin est passée : ajoutez d’abord du temps à cette copie.');
        db.prepare("UPDATE submissions SET status = 'writing', closed_by = NULL, submitted_at = NULL WHERE id = ?").run(s.id);
        journal.serverEvent(s.id, 'reopened');
      } else throw new HttpError(404, 'not_found', 'Action inconnue.');
      return { ok: true };
    });
    admin.delete('/submissions/:id', async (req) => {
      db.prepare('DELETE FROM submissions WHERE id = ?').run(subById((req.params as { id: string }).id).id);
      return { ok: true };
    });
  }, { prefix: '/api/admin' });

  /** Clôture les copies à l'heure et supprime les épreuves arrivées au terme de leur conservation. */
  const sweep = (): void => {
    const now = Date.now();
    db.prepare(`UPDATE submissions SET status = 'submitted', closed_by = 'auto', report = NULL,
      submitted_at = (SELECT ends_at FROM exams WHERE id = exam_id) + extra_minutes * 60000
      WHERE status = 'writing' AND (SELECT ends_at FROM exams WHERE id = exam_id) + extra_minutes * 60000 < ?`).run(now - 10_000);
    db.prepare('DELETE FROM exams WHERE ends_at + retention_days * 86400000 < ?').run(now);
    db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(now);
    for (const [ip, f] of failures) if (f.until < now) failures.delete(ip);
  };
  return Object.assign(app as unknown as FastifyInstance, { sweep });
}
