import { Worker } from 'node:worker_threads';
import type { Similar } from './analysis.ts';

export type PdfMode = 'full' | 'report';
export interface PdfJob { dbPath: string; examId: number; mode: PdfMode; copies: { id: number; similar: Similar[] }[] }

let queue: Promise<unknown> = Promise.resolve();

/** Un document à la fois, dans un fil séparé : une épreuve en cours n'est jamais ralentie. */
export function renderPdf(job: PdfJob): Promise<Buffer> {
  const run = () => new Promise<Buffer>((resolve, reject) => {
    const worker = new Worker(new URL('./pdf-worker.ts', import.meta.url), { workerData: job });
    worker.once('message', (bytes: Uint8Array) => resolve(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)));
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`Génération du PDF interrompue (${code})`)));
  });
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}
