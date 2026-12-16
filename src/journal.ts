import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ClientEvent, ExamRow, Report, ServerEvent, SubmissionRow } from './types.ts';
import { analyse, applyEdit } from './analysis.ts';
import { tx } from './db.ts';
import { CLOCK_TOLERANCE, END_TOLERANCE, fitsCorrection, INCIDENT_LABELS, MAX_DELETE, MAX_INSERT, SUSPEND_LABELS } from './rules.ts';

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const effectiveEnd = (exam: ExamRow, sub: SubmissionRow): number => exam.ends_at + sub.extra_minutes * 60_000;

export const closedAt = (exam: ExamRow, sub: SubmissionRow): number => sub.submitted_at ?? Math.min(Date.now(), effectiveEnd(exam, sub));

const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

/** Ne conserve que les champs connus : le journal ne stocke jamais autre chose. */
function parseEvent(raw: unknown): ClientEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  if (!isInt(e.s) || !isInt(e.t)) return null;
  const { s, t } = e as { s: number; t: number };
  if (e.k === 'e') {
    if (!isInt(e.p) || !isInt(e.d) || typeof e.i !== 'string') return null;
    return { k: 'e', s, t, p: e.p, d: e.d, i: e.i, kd: isInt(e.kd) ? e.kd : null, ...(e.c === 1 ? { c: 1 as const } : {}) };
  }
  if (e.k === 'sus') return typeof e.r === 'string' && e.r in SUSPEND_LABELS ? { k: 'sus', s, t, r: e.r } : null;
  if (e.k === 'res') return { k: 'res', s, t };
  if (e.k === 'x') return typeof e.r === 'string' && e.r in INCIDENT_LABELS && isInt(e.n) ? { k: 'x', s, t, r: e.r, n: e.n } : null;
  return null;
}

export class Journal {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  submission(id: number): SubmissionRow | undefined {
    return this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(id) as unknown as SubmissionRow | undefined;
  }

  serverEvent(id: number, r: string, n = 0, t = Date.now()): void {
    this.db.prepare('INSERT INTO server_events (submission_id, t, r, n) VALUES (?, ?, ?, ?)').run(id, t, r, n);
    this.db.prepare('UPDATE submissions SET incidents = incidents + 1, report = NULL WHERE id = ?').run(id);
  }

  /**
   * Intègre un lot de frappes. Le texte de la copie est recalculé ici, jamais
   * reçu du poste. Renvoie false si le poste doit se recaler sur le serveur.
   */
  ingest(exam: ExamRow, sub: SubmissionRow, raw: unknown[], now = Date.now()): boolean {
    return tx(this.db, () => {
      const end = effectiveEnd(exam, sub);
      let { text, last_seq: seq, last_t: lastT } = sub;
      const kept: ClientEvent[] = [];
      let incidents = 0, refused = 0, clock = false, ok = true;

      for (const r of raw) {
        const e = parseEvent(r);
        if (!e) { ok = false; refused = Math.max(refused, 1); break; }
        if (e.s <= seq) continue; // lot déjà reçu, renvoyé après une coupure
        if (e.s !== seq + 1) { ok = false; break; }
        if (e.t > now + CLOCK_TOLERANCE) { clock = true; e.t = now; }
        e.t = Math.max(e.t, lastT);
        if (e.k === 'e') {
          // Une autorisation retirée reste valable pour les corrections déjà faites et pas encore reçues.
          const size = e.c ? !!sub.aids_ever && fitsCorrection(e.d, e.i) : e.i.length <= MAX_INSERT;
          const valid = size && e.d <= MAX_DELETE && e.i.length + e.d > 0
            && e.p + e.d <= text.length && e.t >= sub.begun_at! && e.t <= end + END_TOLERANCE;
          if (!valid) { ok = false; refused = Math.max(refused, e.i.length, 1); break; }
          text = applyEdit(text, e);
        }
        if (e.k === 'x' || e.k === 'sus') incidents++;
        kept.push(e);
        seq = e.s;
        lastT = e.t;
      }

      let chain = sub.chain;
      if (kept.length) {
        const payload = JSON.stringify(kept);
        chain = sha256(`${chain}|${now}|${payload}`);
        this.db.prepare('INSERT INTO batches (submission_id, received_at, payload, hash) VALUES (?, ?, ?, ?)')
          .run(sub.id, now, payload, chain);
      }
      this.db.prepare(`UPDATE submissions SET text = ?, last_seq = ?, last_t = ?, chain = ?, last_seen = ?,
        incidents = incidents + ?, report = CASE WHEN ? THEN NULL ELSE report END WHERE id = ?`)
        .run(text, seq, lastT, chain, now, incidents, kept.length, sub.id);

      const firstEdit = kept.find((e) => e.k === 'e');
      if (firstEdit) {
        const lag = now - firstEdit.t;
        if (lag > 30_000) this.serverEvent(sub.id, 'late', Math.round(lag / 1000), now);
        if (now > end + 60_000) this.serverEvent(sub.id, 'after_end', Math.round((now - end) / 1000), now);
      }
      if (clock) this.serverEvent(sub.id, 'clock', 0, now);
      if (refused) this.serverEvent(sub.id, 'rejected', refused, now);
      return ok;
    });
  }

  /** Relit tout le journal et vérifie la chaîne d'empreintes. */
  read(sub: SubmissionRow): { events: ClientEvent[]; serverEvents: ServerEvent[]; intact: boolean } {
    const rows = this.db.prepare('SELECT received_at, payload, hash FROM batches WHERE submission_id = ? ORDER BY id')
      .all(sub.id) as { received_at: number; payload: string; hash: string }[];
    const events: ClientEvent[] = [];
    let chain = '', intact = true, text = '';
    for (const r of rows) {
      chain = sha256(`${chain}|${r.received_at}|${r.payload}`);
      if (chain !== r.hash) intact = false;
      for (const e of JSON.parse(r.payload) as ClientEvent[]) {
        events.push(e);
        if (e.k === 'e') text = applyEdit(text, e);
      }
    }
    if (chain !== sub.chain || text !== sub.text) intact = false;
    const serverEvents = this.db.prepare('SELECT t, r, n FROM server_events WHERE submission_id = ? ORDER BY id')
      .all(sub.id) as unknown as ServerEvent[];
    return { events, serverEvents, intact };
  }

  /** Rapport mis en cache tant que le journal ne change pas (copies closes). */
  report(exam: ExamRow, sub: SubmissionRow): Report {
    if (sub.report) return JSON.parse(sub.report) as Report;
    const { events, serverEvents } = this.read(sub);
    const report = analyse(events, serverEvents, closedAt(exam, sub));
    if (sub.status === 'submitted') {
      this.db.prepare('UPDATE submissions SET report = ? WHERE id = ?').run(JSON.stringify(report), sub.id);
    }
    return report;
  }
}
