import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import type { ClientEvent, ExamRow, Report, SubmissionRow } from './types.ts';
import { INCIDENT_LABELS, SUSPEND_LABELS } from './rules.ts';

const font = (name: string): string => createRequire(import.meta.url).resolve(`dejavu-fonts-ttf/ttf/${name}.ttf`);
const INK = '#17201c', INK2 = '#56625c', LINE = '#d5dbd7';
const LEVELS = {
  ok: { label: 'Rien à signaler', ink: '#1c6a35', bg: '#e2f2e6' },
  review: { label: 'À vérifier', ink: '#8a5300', bg: '#fdf1dc' },
  strong: { label: 'Anomalie forte', ink: '#ab2324', bg: '#fbe6e5' },
  info: { label: 'Information', ink: INK2, bg: '#eef1ef' },
};
const ZONE = { timeZone: 'Europe/Paris' } as const;
const day = (t: number) => new Date(t).toLocaleDateString('fr-FR', { ...ZONE, day: 'numeric', month: 'long', year: 'numeric' });
const hm = (t: number) => new Date(t).toLocaleTimeString('fr-FR', { ...ZONE, hour: '2-digit', minute: '2-digit' });
const hms = (t: number) => new Date(t).toLocaleTimeString('fr-FR', ZONE);
const num = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');
const span = (ms: number) => {
  const s = Math.round(ms / 1000), p = (x: number) => String(x).padStart(2, '0');
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${p(s % 60)} s` : `${Math.floor(s / 3600)} h ${p(Math.floor(s / 60) % 60)}`;
};
// Sans ligatures, le texte reste copiable et cherchable dans le PDF.
const NO_LIGATURES = { liga: false } as unknown as PDFKit.Mixins.OpenTypeFeatures[];
const MARGIN = 54, MAX_EVENTS = 80;

/** Assemble un ou plusieurs rapports, chacun suivi ou non de sa copie. */
export class PdfReport {
  private doc: PDFKit.PDFDocument;
  private chunks: Buffer[] = [];
  private exam: ExamRow;
  private done: Promise<void>;
  private count = 0;

  constructor(exam: ExamRow) {
    this.exam = exam;
    this.doc = new PDFDocument({
      size: 'A4', autoFirstPage: false, bufferPages: true, lang: 'fr-FR',
      margins: { top: MARGIN, bottom: 64, left: MARGIN, right: MARGIN }, info: { Title: exam.name, Creator: 'Anticheat' },
    });
    for (const [k, f] of [['sans', 'DejaVuSansCondensed'], ['bold', 'DejaVuSansCondensed-Bold'], ['serif', 'DejaVuSerif']] as const) this.doc.registerFont(k, font(f));
    this.doc.on('data', (c: Buffer) => this.chunks.push(c));
    this.done = new Promise((r) => this.doc.on('end', () => r()));
  }

  private get width(): number { return this.doc.page.width - 2 * MARGIN; }
  private room(h: number): void { if (this.doc.y + h > this.doc.page.height - 64) this.doc.addPage(); }
  private heading(t: string, keep = 60): void {
    this.room(keep);
    this.doc.moveDown(1).font('bold').fontSize(12.5).fillColor(INK).text(t, MARGIN).moveDown(0.4);
  }
  private badge(level: keyof typeof LEVELS, x: number, y: number): number {
    const l = LEVELS[level];
    this.doc.font('bold').fontSize(8.5);
    const w = this.doc.widthOfString(l.label) + 12;
    this.doc.roundedRect(x, y, w, 15, 3).fill(l.bg);
    this.doc.fillColor(l.ink).text(l.label, x + 6, y + 2.5, { lineBreak: false });
    return w;
  }

  add(sub: SubmissionRow, report: Report, events: ClientEvent[], intact: boolean, mode: 'full' | 'report'): void {
    const { doc } = this;
    doc.addPage();
    const first = doc.bufferedPageRange().count - 1;
    const name = `${sub.last_name} ${sub.first_name}`;
    doc.outline.addItem(name);
    this.count++;

    doc.font('sans').fontSize(9).fillColor(INK2).text(`Rapport d’authenticité. ${this.exam.name}, ${day(this.exam.starts_at)}, ${hm(this.exam.starts_at)} – ${hm(this.exam.ends_at)}`, MARGIN);
    doc.moveDown(0.3).font('bold').fontSize(19).fillColor(INK).text(name);
    doc.moveDown(0.2);
    const y = doc.y;
    const w = this.badge(report.level, MARGIN, y);
    const state = sub.status === 'submitted'
      ? `${sub.closed_by === 'auto' ? 'Close automatiquement' : 'Rendue'} à ${hm(sub.submitted_at!)}. Reçu ${sub.chain.slice(0, 12)}.`
      : 'Copie en cours : rapport provisoire.';
    doc.font('sans').fontSize(9.5).fillColor(INK2).text(state, MARGIN + w + 8, y + 1.5);
    doc.y = y + 26;

    // Mesures
    const m = report.metrics;
    const aids = [sub.extra_minutes ? `+ ${sub.extra_minutes} min` : '', sub.allow_menu ? 'clic droit' : '', sub.allow_spell ? 'correcteur anglais' : ''].filter(Boolean).join(', ') || 'Aucun';
    const facts = [
      ['Mots', num(m.words)], ['Temps de frappe', span(m.activeMs)], ['Vitesse', `${m.charsPerMinute} car./min`], ['Texte supprimé', `${Math.round(m.deletionRatio * 100)} %`],
      ['Pauses de plus de 5 s', num(m.longPauses)], ['Hors de l’épreuve', span(m.absenceMs)], ['Corrections choisies', num(m.corrections)], ['Journal', intact ? 'Intègre' : 'Altéré'],
    ];
    const col = this.width / 4, y0 = doc.y;
    facts.forEach(([k, v], i) => {
      const x = MARGIN + (i % 4) * col, fy = y0 + Math.floor(i / 4) * 34;
      doc.font('sans').fontSize(8).fillColor(INK2).text(k!, x, fy, { width: col - 6, lineBreak: false });
      doc.font('bold').fontSize(11).fillColor(INK).text(v!, x, fy + 11, { width: col - 6, lineBreak: false });
    });
    doc.y = y0 + 72;
    doc.font('sans').fontSize(9).fillColor(INK2).text(`Aménagements : ${aids}.`, MARGIN, doc.y, { width: this.width });

    // Signaux
    this.heading('Signaux');
    if (!report.signals.length) doc.font('sans').fontSize(9.5).fillColor(INK).text('Aucun signal particulier.', MARGIN);
    for (const g of report.signals) {
      const x = MARGIN + 92, tw = this.width - 92;
      const detail = g.detail + (g.at ? ` À ${hms(g.at)}.` : '');
      const h = doc.font('bold').fontSize(9.5).heightOfString(g.title, { width: tw }) + doc.font('sans').fontSize(9).heightOfString(detail, { width: tw });
      this.room(h + 4);
      const sy = doc.y;
      this.badge(g.level, MARGIN, sy);
      doc.font('bold').fontSize(9.5).fillColor(INK).text(g.title, x, sy + 1, { width: tw });
      doc.font('sans').fontSize(9).fillColor(INK).text(detail, x, doc.y, { width: tw });
      doc.y = Math.max(doc.y, sy + 15) + 6;
    }
    doc.font('sans').fontSize(8.5).fillColor(INK2).text('Ces signaux sont des indices, pas une preuve de fraude. La relecture et un échange avec l’étudiant restent nécessaires avant toute décision.', MARGIN, doc.y + 2, { width: this.width });

    this.heading('Chronologie', 190);
    this.chart(sub, report, events);

    // Événements
    const rows = [
      ...report.incidents.map((i) => ({ t: i.t, what: INCIDENT_LABELS[i.r] ?? i.r, n: i.n ? (['late', 'after_end', 'reload', 'device_change'].includes(i.r) ? span(i.n * 1000) : `${num(i.n)} caractère(s)`) : '' })),
      ...report.absences.map((a) => ({ t: a.from, what: SUSPEND_LABELS[a.reason] ?? a.reason, n: span(a.to - a.from) })),
    ].sort((a, b) => a.t - b.t);
    if (rows.length) {
      this.heading('Événements');
      for (const r of rows.slice(0, MAX_EVENTS)) {
        this.room(14);
        const ry = doc.y;
        doc.font('sans').fontSize(9).fillColor(INK2).text(hms(r.t), MARGIN, ry, { lineBreak: false });
        doc.fillColor(INK).text(r.what, MARGIN + 60, ry, { lineBreak: false }).text(r.n, MARGIN + 350, ry, { lineBreak: false });
        doc.y = ry + 14;
      }
      if (rows.length > MAX_EVENTS) doc.fillColor(INK2).text(`Et ${rows.length - MAX_EVENTS} autres, visibles dans l’administration.`, MARGIN);
    }

    if (mode === 'full') {
      doc.addPage();
      doc.font('sans').fontSize(9).fillColor(INK2).text(`Copie. ${this.exam.name}, ${day(this.exam.starts_at)}`, MARGIN);
      doc.moveDown(0.3).font('bold').fontSize(16).fillColor(INK).text(name).moveDown(0.8);
      doc.font('serif').fontSize(10.5).fillColor(INK).text(sub.text.replaceAll('\t', '    ') || 'Copie vide.', { width: this.width, lineGap: 4.5, features: NO_LIGATURES });
    }

    const pages = doc.bufferedPageRange().count - first;
    for (let i = 0; i < pages; i++) {
      doc.switchToPage(first + i);
      const bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0; // évite un saut de page en écrivant dans la marge
      doc.font('sans').fontSize(8).fillColor(INK2)
        .text(name, MARGIN, doc.page.height - 42, { width: this.width - 60, height: 12, ellipsis: true })
        .text(`${i + 1} / ${pages}`, MARGIN, doc.page.height - 42, { width: this.width, align: 'right', lineBreak: false });
      doc.page.margins.bottom = bottom;
    }
  }

  private chart(sub: SubmissionRow, report: Report, events: ClientEvent[]): void {
    const { doc } = this;
    const points: { t: number; v: number }[] = [];
    let len = 0;
    for (const e of events) if (e.k === 'e') { len += e.i.length - e.d; points.push({ t: e.t, v: len }); }
    if (points.length < 2) { doc.font('sans').fontSize(9.5).fillColor(INK).text('Pas assez de frappes pour tracer une chronologie.', MARGIN); return; }
    const t0 = Math.min(sub.begun_at!, points[0]!.t), t1 = Math.max(points.at(-1)!.t, t0 + 60_000, ...report.absences.map((a) => a.to));
    const top = points.reduce((n, p) => Math.max(n, p.v), 0);
    const step = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].find((k) => top / k <= 4) ?? 50000;
    const max = Math.ceil(top / step) * step || step;
    const L = MARGIN + 40, W = this.width - 46, T = doc.y + 4, H = 112;
    const X = (t: number) => L + ((t - t0) / (t1 - t0)) * W, Y = (v: number) => T + H - (v / max) * H;
    doc.font('sans').fontSize(7.5);
    for (let v = 0; v <= max; v += step) {
      doc.moveTo(L, Y(v)).lineTo(L + W, Y(v)).lineWidth(0.5).stroke(LINE);
      doc.fillColor(INK2).text(num(v), MARGIN, Y(v) - 4.5, { width: 34, align: 'right', lineBreak: false });
    }
    const tick = [1, 2, 5, 10, 15, 30, 60].map((k) => k * 60_000).find((k) => (t1 - t0) / k <= 8) ?? 120 * 60_000;
    for (let t = Math.ceil(t0 / tick) * tick; t <= t1; t += tick) doc.fillColor(INK2).text(hm(t), X(t) - 15, T + H + 4, { width: 30, align: 'center', lineBreak: false });
    for (const a of report.absences) doc.rect(X(a.from), T, Math.max(1, X(a.to) - X(a.from)), H).fill('#cfd5d2');
    doc.moveTo(X(t0), Y(0));
    let last = -9;
    points.forEach((p, i) => { const px = X(p.t); if (px - last > 0.6 || i === points.length - 1) { doc.lineTo(px, Y(p.v)); last = px; } });
    doc.lineWidth(1.3).lineJoin('round').stroke('#257de0');
    for (const i of report.incidents) {
      if (i.t < t0 || i.t > t1) continue;
      const x = X(i.t), y = Y(points.findLast((p) => p.t <= i.t)?.v ?? 0);
      doc.moveTo(x, y - 3.5).lineTo(x + 3.5, y).lineTo(x, y + 3.5).lineTo(x - 3.5, y).closePath().lineWidth(0.8).fillAndStroke('#dc3c3d', '#ffffff');
    }
    const ly = T + H + 20;
    doc.moveTo(L, ly + 5).lineTo(L + 12, ly + 5).lineWidth(1.3).stroke('#257de0');
    doc.rect(L + 168, ly + 1, 8, 8).fill('#cfd5d2');
    doc.moveTo(L + 264, ly + 1.5).lineTo(L + 267.5, ly + 5).lineTo(L + 264, ly + 8.5).lineTo(L + 260.5, ly + 5).closePath().fill('#dc3c3d');
    doc.fontSize(8).fillColor(INK2).text('Longueur du texte, en caractères', L + 17, ly, { lineBreak: false }).text('Hors de l’épreuve', L + 181, ly, { lineBreak: false }).text('Incident', L + 272, ly, { lineBreak: false });
    doc.x = MARGIN;
    doc.y = ly + 14;
  }

  async end(): Promise<Uint8Array> {
    if (!this.count) this.doc.addPage();
    this.doc.end();
    await this.done;
    return new Uint8Array(Buffer.concat(this.chunks));
  }
}
