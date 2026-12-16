/** Plus petite modification { p, d, i } qui transforme a en b. */
export function diff(a, b) {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let q = 0;
  while (q < max - p && a.charCodeAt(a.length - 1 - q) === b.charCodeAt(b.length - 1 - q)) q++;
  return { p, d: a.length - p - q, i: b.slice(p, b.length - q) };
}
export const applyEdit = (text, e) => text.slice(0, e.p) + e.i + text.slice(e.p + e.d);
export const countWords = (s) => s.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
