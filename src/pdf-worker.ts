import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { analyse, withSimilar } from './analysis.ts';
import { closedAt, Journal } from './journal.ts';
import { PdfReport } from './pdf.ts';
import type { PdfJob } from './pdf-job.ts';
import type { ExamRow } from './types.ts';

const job = workerData as PdfJob;
const db = new DatabaseSync(job.dbPath, { readOnly: true });
const journal = new Journal(db);
const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(job.examId) as unknown as ExamRow;
const pdf = new PdfReport(exam);
for (const { id, similar } of job.copies) {
  const sub = journal.submission(id);
  if (!sub) continue; // copie supprimée entre-temps
  const { events, serverEvents, intact } = journal.read(sub);
  const report = analyse(events, serverEvents, closedAt(exam, sub));
  pdf.add(sub, { ...report, ...withSimilar(report, similar) }, events, intact, job.mode);
}
db.close();
const bytes = await pdf.end();
parentPort!.postMessage(bytes);
