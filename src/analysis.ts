import type { Absence, ClientEvent, EditEvent, Level, Report, ServerEvent, Signal } from './types.ts';
import { INCIDENT_LABELS, SUSPEND_LABELS } from './rules.ts';

const RANK = { info: 0, ok: 0, review: 1, strong: 2 } as const;

export const countWords = (s: string): number => s.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const a = xs.toSorted((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
};
const duration = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
};
const pct = (x: number): string => `${Math.round(x * 100)} %`;

export function applyEdit(text: string, e: { p: number; d: number; i: string }): string {
  return text.slice(0, e.p) + e.i + text.slice(e.p + e.d);
}

/**
 * Analyse une copie. Les seuils sont volontairement prudents : seules des
 * situations techniquement incompatibles avec une frappe normale donnent
 * « strong » ; les indices de comportement plafonnent à « review ».
 */
export function analyse(events: ClientEvent[], serverEvents: ServerEvent[], closedAt: number): Report {
  const signals: Signal[] = [];
  const add = (level: Signal['level'], title: string, detail: string, at?: number) =>
    signals.push({ level, title, detail, ...(at === undefined ? {} : { at }) });

  const edits = events.filter((e): e is EditEvent => e.k === 'e');

  // --- Absences -----------------------------------------------------------
  const absences: Absence[] = [];
  let open: Absence | null = null;
  for (const e of events) {
    if (e.k === 'sus' && !open) open = { from: e.t, to: e.t, reason: e.r };
    else if (open && (e.k === 'res' || e.k === 'e')) {
      open.to = e.t;
      absences.push(open);
      open = null;
    }
  }
  if (open) absences.push({ ...open, to: Math.max(open.from, closedAt) });
  // Page rechargée : le poste ne s'est plus manifesté pendant n secondes.
  for (const r of serverEvents) {
    if (r.r !== 'reload' && r.r !== 'device_change') continue;
    const before = events.findLast((e) => e.t <= r.t);
    const from = Math.max(before?.t ?? r.t, r.t - r.n * 1000);
    if (r.t - from < 5000) continue;
    const hit = absences.find((a) => a.from <= r.t + 2000 && a.to >= from);
    if (hit) hit.from = Math.min(hit.from, from);
    else absences.push({ from, to: r.t, reason: 'closed' });
  }
  absences.sort((a, b) => a.from - b.from);
  const absenceMs = absences.reduce((n, a) => n + a.to - a.from, 0);

  // --- Mesures générales ----------------------------------------------------
  let text = '';
  let typed = 0, deleted = 0, atEnd = 0, noKey = 0, activeMs = 0, longPauses = 0, corrections = 0;
  let prev: EditEvent | null = null;
  // Intervalles entre frappes, hors touche maintenue enfoncée (répétition automatique).
  const gaps: { t: number; dt: number }[] = [];
  for (const e of edits) {
    if (e.c) corrections++; // choisie dans une aide, pas frappée
    if (e.i && !e.c) {
      typed += e.i.length;
      if (e.p >= text.trimEnd().length) atEnd += e.i.length;
      if (e.kd === null) noKey++;
    }
    deleted += e.d;
    if (prev) {
      const dt = e.t - prev.t;
      if (dt < 5000) activeMs += dt;
      else longPauses++;
      if (e.i && prev.i && !e.c && !prev.c && e.i !== prev.i && dt < 2000) gaps.push({ t: e.t, dt });
    }
    text = applyEdit(text, e);
    prev = e;
  }
  const words = countWords(text);
  const deletionRatio = typed ? deleted / typed : 0;
  const linearRatio = typed ? atEnd / typed : 0;

  // --- Vitesse et régularité ------------------------------------------------
  let fastest = { v: Infinity, t: 0 };
  let steadiest = { v: Infinity, t: 0 };
  const SPEED_WINDOW = 50, CV_WINDOW = 100;
  for (let i = 0; i + SPEED_WINDOW <= gaps.length; i += 10) {
    const w = gaps.slice(i, i + SPEED_WINDOW);
    const mean = w.reduce((n, g) => n + g.dt, 0) / SPEED_WINDOW;
    if (mean < fastest.v) fastest = { v: mean, t: w[0]!.t };
  }
  for (let i = 0; i + CV_WINDOW <= gaps.length; i += 20) {
    const w = gaps.slice(i, i + CV_WINDOW);
    const mean = w.reduce((n, g) => n + g.dt, 0) / CV_WINDOW;
    if (mean <= 0) { steadiest = { v: 0, t: w[0]!.t }; continue; }
    const sd = Math.sqrt(w.reduce((n, g) => n + (g.dt - mean) ** 2, 0) / CV_WINDOW);
    if (sd / mean < steadiest.v) steadiest = { v: sd / mean, t: w[0]!.t };
  }
  if (fastest.v < 80) {
    const strong = fastest.v < 55;
    add(strong ? 'strong' : 'review', strong ? 'Vitesse de frappe impossible' : 'Vitesse de frappe exceptionnelle',
      `${SPEED_WINDOW} frappes d'affilée à ${Math.round(1000 / Math.max(fastest.v, 1))} caractères par seconde. Un dactylographe très rapide atteint 10 à 12.`, fastest.t);
  }
  if (steadiest.v < 0.25) {
    const strong = steadiest.v < 0.15;
    add(strong ? 'strong' : 'review', 'Rythme trop régulier',
      `Les intervalles entre ${CV_WINDOW} frappes varient de ${pct(steadiest.v)} seulement. Une frappe humaine varie généralement de plus de 40 %.`, steadiest.t);
  }
  if (noKey >= 20 && noKey / edits.length > 0.02) {
    add(noKey / edits.length > 0.2 ? 'strong' : 'review', 'Saisie sans touche enfoncée',
      `${noKey} insertions ne correspondent à aucune touche du clavier (dictée, clavier virtuel ou logiciel).`);
  }

  // --- Profil de rédaction ----------------------------------------------------
  const pausesPer100 = words ? (longPauses / words) * 100 : 0;
  if (text.length >= 600 && linearRatio > 0.95 && deletionRatio < 0.04 && pausesPer100 < 2) {
    add('review', 'Profil proche d’une recopie',
      `Texte écrit presque d'une traite : ${pct(linearRatio)} des ajouts en fin de texte, ${pct(deletionRatio)} de suppressions, ${longPauses} pause(s) de plus de 5 s pour ${words} mots.`);
  }

  // Passage long et fluide juste après une absence.
  for (const a of absences) {
    if (a.to - a.from < 15_000) continue;
    let ins = 0, del = 0, last = a.to;
    for (const e of edits) {
      if (e.t < a.to) continue;
      if (e.t - last > 10_000) break;
      ins += e.i.length; del += e.d; last = e.t;
    }
    if (ins >= 300 && del / ins < 0.03) {
      add('review', 'Long passage fluide après une absence',
        `${ins} caractères saisis presque sans correction après ${duration(a.to - a.from)} hors de l'épreuve.`, a.to);
    }
  }

  // Changement durable de rythme.
  const BLOCK = 400;
  if (gaps.length >= BLOCK * 4) {
    const overall = median(gaps.map((g) => g.dt));
    let run = 0;
    for (let i = 0; i + BLOCK <= gaps.length; i += BLOCK) {
      const m = median(gaps.slice(i, i + BLOCK).map((g) => g.dt));
      run = m > overall * 1.8 || m < overall / 1.8 ? run + 1 : 0;
      if (run === 2) {
        add('review', 'Changement durable de rythme',
          `Intervalle médian de ${Math.round(m)} ms, contre ${Math.round(overall)} ms sur l'ensemble de la copie.`, gaps[i - BLOCK]!.t);
        break;
      }
    }
  }

  // --- Absences et incidents ----------------------------------------------------
  if (absences.length) {
    const longest = Math.max(...absences.map((a) => a.to - a.from));
    const level = absenceMs > 5 * 60_000 ? 'strong' : absences.length >= 3 || longest > 10_000 ? 'review' : 'info';
    const why = [...new Set(absences.map((a) => SUSPEND_LABELS[a.reason] ?? a.reason))].join(', ').toLowerCase();
    add(level, 'Sorties de l’épreuve',
      `${absences.length} sortie(s), ${duration(absenceMs)} au total, ${duration(longest)} pour la plus longue (${why}).`, absences[0]!.from);
  }

  const incidents = [
    ...events.filter((e) => e.k === 'x').map((e) => ({ t: e.t, r: e.r, n: e.n })),
    ...serverEvents.map((e) => ({ t: e.t, r: e.r, n: e.n })),
  ].sort((a, b) => a.t - b.t);
  const by = new Map<string, { t: number; n: number }[]>();
  for (const x of incidents) by.set(x.r, [...(by.get(x.r) ?? []), x]);
  for (const [r, xs] of by) {
    const c = xs.length;
    const biggest = Math.max(...xs.map((x) => x.n));
    let level: Signal['level'] = 'info';
    let detail = `${c} fois.`;
    if (r === 'rejected' || r === 'clock') {
      level = 'strong';
      detail += ' La page de l’épreuve a probablement été modifiée.';
    } else if (r === 'paste' || r === 'drop') {
      level = c >= 3 || biggest >= 100 ? 'review' : 'info';
      detail = `${c} tentative(s), jusqu'à ${biggest} caractères. Rien n'a été inséré.`;
    } else if (r === 'bulk_insert' || r === 'tamper' || r === 'untrusted') {
      level = c >= 3 || biggest >= 30 ? 'review' : 'info';
      detail = `${c} fois, jusqu'à ${biggest} caractères. Rien n'a été conservé. Cause possible : extension du navigateur, dictée ou script.`;
    } else if (r === 'late') {
      level = biggest > 600 ? 'review' : 'info';
      detail = `${c} fois, retard maximal de ${duration(biggest * 1000)}.`;
    } else if (r === 'after_end') {
      level = 'review';
      detail = `Dernières frappes transmises jusqu'à ${duration(biggest * 1000)} après la fin, horodatées avant la fin par le poste.`;
    } else if (r === 'multi_screen') {
      level = 'review';
      detail = 'Un second écran était branché. Un clic dessus suspend la saisie, mais sa seule lecture n’est pas détectable.';
    }
    add(level, INCIDENT_LABELS[r] ?? r, detail, xs[0]!.t);
  }

  signals.sort((a, b) => RANK[b.level] - RANK[a.level]);
  const top = signals.reduce((n, s) => Math.max(n, RANK[s.level]), 0);
  const level: Level = top === 2 ? 'strong' : top === 1 ? 'review' : 'ok';
  return {
    level, signals, absences, incidents,
    metrics: {
      typed, deleted, finalChars: text.length, words, activeMs,
      charsPerMinute: activeMs > 0 ? Math.round(typed / (activeMs / 60_000)) : 0,
      medianInterval: Math.round(median(gaps.map((g) => g.dt))),
      deletionRatio, linearRatio, longPauses, absenceMs, corrections,
    },
  };
}

export interface Similar { id: number; name: string; shared: number; ratio: number; excerpt: string }

/** Ajoute au rapport les passages communs avec d'autres copies. */
export function withSimilar(report: Report, similar: Similar[]): { level: Level; signals: Signal[] } {
  if (!similar.length) return { level: report.level, signals: report.signals };
  const extra = similar.map((p): Signal => ({
    level: 'review', title: `Passages communs avec la copie de ${p.name}`,
    detail: `${p.shared} suites de 7 mots identiques, soit ${pct(p.ratio)} de la plus courte des deux copies. Exemple : « ${p.excerpt} ».`,
  }));
  const signals = [...report.signals, ...extra].sort((a, b) => RANK[b.level] - RANK[a.level]);
  return { level: report.level === 'ok' ? 'review' : report.level, signals };
}

export interface Pair { a: number; b: number; shared: number; ratio: number; excerpt: string }

/** Passages communs entre copies (suites de 7 mots), hors texte du sujet. */
export function similarities(copies: { id: number; text: string }[], subject: string): Pair[] {
  const N = 7;
  const grams = (s: string): string[] => {
    const w = s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
    const out: string[] = [];
    for (let i = 0; i + N <= w.length; i++) out.push(w.slice(i, i + N).join(' '));
    return out;
  };
  const ignore = new Set(grams(subject));
  const index = new Map<string, number[]>();
  const size = new Map<number, number>();
  for (const c of copies) {
    const set = new Set(grams(c.text).filter((g) => !ignore.has(g)));
    size.set(c.id, set.size);
    for (const g of set) {
      const l = index.get(g);
      if (l) l.push(c.id); else index.set(g, [c.id]);
    }
  }
  // Une formule présente dans beaucoup de copies vient du cours, pas du voisin.
  const common = Math.max(5, copies.length * 0.1);
  const pairs = new Map<string, Pair>();
  for (const [g, ids] of index) {
    if (ids.length < 2 || ids.length > common) continue;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const key = `${ids[i]}-${ids[j]}`;
      const p = pairs.get(key);
      if (p) p.shared++;
      else pairs.set(key, { a: ids[i]!, b: ids[j]!, shared: 1, ratio: 0, excerpt: g });
    }
  }
  return [...pairs.values()]
    .map((p) => ({ ...p, ratio: p.shared / Math.max(1, Math.min(size.get(p.a)!, size.get(p.b)!)) }))
    .filter((p) => p.shared >= 10 && (p.ratio >= 0.08 || p.shared >= 40))
    .sort((x, y) => y.ratio - x.ratio);
}
