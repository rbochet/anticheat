/**
 * Correcteur anglais, exécuté dans le navigateur (fonctionne donc sans réseau).
 * Les orthographes britannique et américaine sont toutes deux acceptées.
 * Source de public/spell-worker.js : npm run build:spell
 */
import nspell from 'nspell';

// Mots très courants, placés en tête quand ils figurent parmi les suggestions.
const COMMON = new Set(('the of and to in is that it was for on are as with his they at be this from have or by one had not but what all were when we there can an your which their said if do will each about how up out them then she many some so these would other into has more her two like him see time could no make than first been its who now people my made over did down only way find use may water long little very after words called just where most know get through back much before go good new write our used me man too any day same right look think also around another came come work three word must because does part even place well such here take why things help put years different away again off went old number great tell men say small every found still between name should home big give air line set own under read last never us left end along while might next sound below saw something thought both few those always looked show large often together asked house world going want school important until form food keep children feet land side without boy once animals life enough took sometimes four head above kind began almost live page got earth need far hand high year mother light parts country father let night following picture being study second eyes soon times story boys since white days ever paper hard near sentence better best across during today others however sure means knew try told young miles sun ways thing whole hear example heard several change answer room sea against top turned learn point city play toward five using himself usually').split(' '));

let checkers = [];
const ready = (async () => {
  const get = async (f) => { const r = await fetch(`/assets/${f}`); if (!r.ok) throw new Error(f); return r.text(); };
  checkers = await Promise.all(['en-GB', 'en-US'].map(async (l) => nspell(await get(`${l}.aff`), await get(`${l}.dic`))));
})();

const plain = (w) => w.replaceAll('’', "'");
const correct = (w) => checkers.some((c) => c.correct(w));
const capital = (w) => w[0].toUpperCase() + w.slice(1);

function suggest(raw) {
  const word = plain(raw);
  const capitalised = /^\p{Lu}[^\p{Lu}]*$/u.test(word);
  const base = capitalised ? word.toLowerCase() : word;
  if (base === 'alot') return [capitalised ? 'A lot' : 'a lot', capitalised ? 'Allot' : 'allot'];
  const swaps = []; // lettres interverties : teh, thier, becuase
  for (let i = 0; i + 1 < base.length; i++) {
    const s = base.slice(0, i) + base[i + 1] + base[i] + base.slice(i + 2);
    if (s !== base && correct(s)) swaps.push(s);
  }
  const lists = checkers.map((c) => c.suggest(base));
  const others = [];
  for (let i = 0; i < Math.max(...lists.map((l) => l.length)); i++) for (const l of lists) if (l[i]) others.push(l[i]);
  const all = [...new Set([...swaps, ...others])].filter((s) => s !== base);
  const rank = (s) => (swaps.includes(s) ? 0 : 2) + (COMMON.has(s) ? 0 : 1);
  return all.sort((a, b) => rank(a) - rank(b)).slice(0, 6)
    .map((s) => (capitalised ? capital(s) : s)).map((s) => (raw.includes('’') ? s.replaceAll("'", '’') : s));
}

self.onmessage = async ({ data }) => {
  try {
    await ready;
    if (data.check) self.postMessage({ checked: data.check.map((w) => [w, correct(plain(w))]) });
    if (data.suggest) self.postMessage({ word: data.suggest, suggestions: suggest(data.suggest) });
  } catch { self.postMessage({ failed: true }); }
};
