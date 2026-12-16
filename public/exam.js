import { applyEdit, countWords, diff } from './diff.js';
import { createSpeller } from './spell.js';

const $ = (id) => document.getElementById(id);
const area = $('text');
const code = location.pathname.split('/')[2];
const STORE = `anticheat:${code}`;
const client = crypto.randomUUID();

/** loading | identity | waiting | ready | writing | ended | done | fatal */
let phase = 'loading';
let active = false; // la saisie est ouverte : plein écran et fenêtre au premier plan
let exam = null;
let endsAt = 0;
let saved = read();
let shadow = ''; // seul texte de référence : toute divergence de la zone est annulée
let seq = 0;
let caret = 0;
let lastKey = -Infinity;
let offset = null; // heure serveur - performance.now()
let aids = { menu: false, spell: false }; // accordées par le professeur, étudiant par étudiant
let busy = false, lastSync = 0, failures = 0, dirty = false;

function read() {
  try { return { pending: [], lastT: 0, ...JSON.parse(localStorage.getItem(STORE)) }; } catch { return { pending: [], lastT: 0 }; }
}
function save() {
  dirty = false;
  try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* stockage indisponible : l'envoi au serveur continue */ }
}
const now = () => performance.now() + (offset ?? Date.now() - performance.now());

// ---------------------------------------------------------------- Réseau
async function api(path, body, extra = {}) {
  const t0 = performance.now();
  const res = await fetch(`/api/e/${code}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(saved.token ? { authorization: `Bearer ${saved.token}` } : {}) },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000), cache: 'no-store', ...extra,
  });
  const t1 = performance.now();
  let data = null;
  try { data = await res.json(); } catch { /* réponse du proxy, pas de l'application */ }
  if (!res.ok || !data) throw Object.assign(new Error(data?.message ?? 'Serveur injoignable.'), { status: data ? res.status : 0, code: data?.error });
  if (data.now) {
    const o = data.now + (t1 - t0) / 2 - t1;
    if (offset === null || (t1 - t0 < 1500 && Math.abs(o - offset) > 1000)) offset = o;
  }
  return data;
}

function emit(event) {
  const t = Math.max(Math.round(now()), saved.lastT);
  saved.lastT = t;
  saved.pending.push({ ...event, s: ++seq, t });
  dirty = true;
}
let lastIncident = { r: '', at: 0 };
function incident(r, n = 0) {
  if (phase !== 'writing') return;
  const at = performance.now();
  const repeat = lastIncident.r === r && at - lastIncident.at < 800; // touche maintenue
  lastIncident = { r, at };
  if (!repeat) emit({ k: 'x', r, n });
}

async function sync(extra) {
  if (busy || !saved.token || !['waiting', 'ready', 'writing', 'ended'].includes(phase)) return;
  busy = true;
  lastSync = performance.now();
  try {
    const s = await api('/sync', { client, events: saved.pending.slice(0, 500) }, extra);
    failures = 0;
    absorb(s);
  } catch (e) {
    if (e.code === 'other_tab' || e.code === 'unknown_session') fatal(e);
    else failures++;
  } finally {
    busy = false;
    showSync();
  }
}

/** Prend en compte l'état renvoyé par le serveur. */
function absorb(s) {
  endsAt = s.endsAt;
  exam.startsAt = s.startsAt;
  applyAids(s.aids);
  if (s.resync) {
    saved.pending = [];
    seq = s.lastSeq;
    shadow = s.text;
    restore();
  } else if (saved.pending.length && saved.pending[0].s <= s.lastSeq) {
    saved.pending = saved.pending.filter((e) => e.s > s.lastSeq);
  }
  save();
  if (s.status === 'submitted' && (s.closedBy !== 'auto' || !saved.pending.length)) done(s);
}

function showSync() {
  const el = $('sync');
  const offline = failures >= 2;
  el.classList.toggle('offline', offline);
  el.textContent = offline ? 'Hors connexion, continuez à écrire' : saved.pending.length ? 'Enregistrement…' : 'Enregistré';
}

// ---------------------------------------------------------------- Affichage
const clock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, pad = (x) => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
};
const hour = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const set = (el, text) => { if (el.textContent !== text) el.textContent = text; };

function veil({ title, text = '', note = '', action = null, label = '', alert = false, countdown = false }) {
  $('veil').hidden = false;
  $('veil').classList.toggle('alert', alert);
  set($('veil-title'), title);
  set($('veil-text'), text);
  set($('veil-note'), note);
  set($('veil-error'), '');
  $('countdown').hidden = !countdown;
  $('about').hidden = !['identity', 'waiting', 'ready', 'done'].includes(phase); // jamais pendant l'épreuve : le lien la suspendrait
  const b = $('veil-action');
  b.hidden = !action;
  b.textContent = label;
  b.onclick = action;
}
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}
const plural = (n) => `${n} mot${n > 1 ? 's' : ''}`;

function showIdentity() {
  phase = 'identity';
  for (const id of ['last', 'first', 'save-name']) $(id).disabled = false;
  $('save-name').hidden = false;
  set($('save-name'), 'Valider');
  veil({
    title: 'Indiquez votre nom et votre prénom',
    countdown: now() < exam.startsAt,
    text: exam.instructions,
    note: `Pendant l'épreuve, vos frappes, leur rythme, les sorties du plein écran et les tentatives de collage sont enregistrés. Ils servent uniquement à vérifier l'authenticité de votre copie, qui est toujours relue par une personne. Ils sont supprimés ${exam.retentionDays} jours après l'épreuve. En validant, vous confirmez avoir pris connaissance de ce fonctionnement.`,
  });
}

function showWaiting() {
  phase = now() < exam.startsAt ? 'waiting' : 'ready';
  for (const id of ['last', 'first']) $(id).disabled = true;
  $('save-name').hidden = false;
  $('save-name').disabled = false;
  $('save-name').classList.remove('primary');
  set($('save-name'), 'Modifier');
  if (phase === 'waiting') {
    veil({ title: 'Votre inscription est enregistrée', countdown: true, text: exam.instructions, note: `L'épreuve commence à ${hour(exam.startsAt)}. Laissez cette page ouverte et fermez vos autres applications.` });
  } else {
    veil({
      title: 'L’épreuve est ouverte', action: begin, label: 'Commencer en plein écran', text: exam.instructions,
      note: 'Restez en plein écran jusqu’à la fin. Toute sortie suspend la saisie et figure dans le rapport. Coller, copier et annuler (Ctrl+Z) sont désactivés.',
    });
  }
}

function fatal(e) {
  phase = 'fatal';
  active = false;
  lock();
  save();
  veil({
    title: e.code === 'other_tab' ? 'L’épreuve est ouverte dans un autre onglet' : 'Cette copie est ouverte sur un autre poste',
    text: e.code === 'other_tab' ? 'Continuez dans l’autre onglet, ou reprenez ici.' : 'Si ce n’est pas normal, appelez un surveillant.',
    action: e.code === 'other_tab' ? () => location.reload() : null, label: 'Reprendre ici', alert: true,
  });
}

function done(s) {
  const first = phase !== 'done';
  phase = 'done';
  active = false;
  lock();
  if (!first) return;
  $('status').hidden = true;
  $('subject').hidden = true;
  applyAids({ menu: false, spell: false });
  $('save-name').hidden = true;
  if ($('confirm').open) $('confirm').close();
  saved.pending = [];
  save();
  veil({
    title: s.closedBy === 'auto' ? 'L’épreuve est terminée' : 'Votre copie est rendue',
    text: `Copie de ${s.firstName} ${s.lastName}, enregistrée à ${hour(s.submittedAt)}.`,
    note: s.receipt ? `Numéro de reçu : ${s.receipt}. Notez-le si vous souhaitez une preuve de dépôt. Vous pouvez fermer cette page.` : 'Vous pouvez fermer cette page.',
  });
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

// ---------------------------------------------------------------- Plein écran et suspension
function lock() { area.readOnly = true; }
/** Certains navigateurs ne répondent jamais à la demande : on n'attend pas plus de 4 s. */
const goFullscreen = () => Promise.race([
  document.documentElement.requestFullscreen({ navigationUI: 'hide' }),
  new Promise((_, no) => setTimeout(() => no(new Error('fullscreen')), 4000)),
]);
const allowed = () => document.fullscreenElement !== null && document.hasFocus() && document.visibilityState === 'visible';

function suspend(reason) {
  if (!active) return;
  active = false;
  lock();
  emit({ k: 'sus', r: reason });
  save();
  if ($('confirm').open) $('confirm').close();
  if ($('help').open) $('help').close();
  showSuspended();
  sync();
}
function showSuspended(title = 'Saisie suspendue', text = 'Vous avez quitté l’épreuve. Votre texte est conservé.', note = 'Cette sortie et sa durée figurent dans le rapport de votre copie.') {
  veil({
    title, text, note, alert: true, action: enter, label: 'Passer en plein écran',
  });
}
async function enter() {
  $('veil-error').textContent = '';
  try {
    if (!document.fullscreenElement) await goFullscreen();
  } catch {
    $('veil-error').textContent = 'Le navigateur a refusé le plein écran. Réessayez ou changez de navigateur.';
    return;
  }
  // Le changement d'espace sous macOS fait perdre brièvement le focus.
  for (let i = 0; i < 20 && !allowed(); i++) await new Promise((r) => setTimeout(r, 100));
  if (!allowed() || phase !== 'writing') {
    $('veil-error').textContent = 'Cliquez à nouveau pour reprendre.';
    return;
  }
  active = true;
  emit({ k: 'res' });
  $('veil').hidden = true;
  area.disabled = false;
  area.readOnly = false;
  area.focus();
  area.setSelectionRange(caret, caret);
  if (screen.isExtended) multiScreen();
}
let screensSeen = false;
function multiScreen() {
  if (screensSeen) return;
  screensSeen = true;
  incident('multi_screen');
  toast('Second écran détecté : débranchez-le. Ce fait figure au rapport.');
}

async function begin() {
  $('veil-action').disabled = true;
  try {
    // Le plein écran exige un clic : on le demande avant d'attendre le réseau.
    const fs = goFullscreen().catch(() => {});
    const s = await api('/begin', { client });
    startWriting(s);
    showSuspended('Passez en plein écran pour commencer', 'La saisie s’ouvrira aussitôt.', '');
    await fs;
    await enter();
  } catch (e) {
    $('veil-error').textContent = e.message;
  } finally {
    $('veil-action').disabled = false;
  }
}

function startWriting(s) {
  phase = 'writing';
  endsAt = s.endsAt;
  shadow = s.text;
  seq = s.lastSeq;
  saved.pending = saved.pending.filter((e) => e.s > s.lastSeq);
  for (const e of saved.pending) {
    if (e.s !== seq + 1) { saved.pending = saved.pending.filter((x) => x.s <= seq); break; }
    seq = e.s;
    if (e.k === 'e') shadow = applyEdit(shadow, e);
  }
  caret = shadow.length;
  area.disabled = false;
  area.value = shadow;
  applyAids(s.aids);
  speller.render();
  $('save-name').hidden = true;
  $('status').hidden = false;
  for (const id of ['last', 'first']) $(id).disabled = true;
  if (s.subject) { $('subject').hidden = false; $('subject-text').textContent = s.subject; }
  refresh();
}

// ---------------------------------------------------------------- Saisie
function restore() {
  area.value = shadow;
  const c = Math.min(caret, shadow.length);
  area.setSelectionRange(c, c);
  speller.render();
}

/** Même règle que le serveur (src/rules.ts) : corriger un mot, pas en insérer plusieurs. */
const fitsCorrection = ({ d, i }) => i.length <= Math.min(exam.maxCorrection, d + exam.maxInsert) && d <= exam.maxCorrection && !i.includes('\n');

const speller = createSpeller({
  area, mirror: $('mirror'), panel: $('spelling'), getText: () => shadow,
  fits: (from, to) => fitsCorrection(diff(from, to)),
  replace(start, end, word) {
    if (!active || !aids.spell) return;
    const value = shadow.slice(0, start) + word + shadow.slice(end);
    const change = diff(shadow, value);
    if (!fitsCorrection(change)) return;
    emit({ k: 'e', ...change, kd: null, c: 1 });
    shadow = value;
    caret = start + word.length;
    const top = area.scrollTop;
    area.value = value;
    area.focus();
    area.setSelectionRange(caret, caret);
    area.scrollTop = top;
    speller.render();
  },
});
function applyAids(next) {
  if (!next) return;
  const gained = writing() && ((next.menu && !aids.menu) || (next.spell && !aids.spell));
  aids = next;
  if (area.spellcheck !== aids.menu) area.spellcheck = aids.menu;
  speller.setEnabled(aids.spell && ['writing', 'ended'].includes(phase));
  if (gained && active) toast('Le professeur vous a accordé une aide à la correction.');
}
const refuse = (e, r, n, message) => { e.preventDefault(); if (r) incident(r, n); if (message) toast(message); };

area.addEventListener('keydown', (e) => {
  if (!e.isTrusted) return refuse(e, 'untrusted', 1);
  lastKey = performance.now();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && ['z', 'y'].includes(e.key.toLowerCase())) refuse(e, null, 0, 'L’annulation est désactivée pendant l’épreuve.');
}, true);

area.addEventListener('beforeinput', (e) => {
  if (!active) return e.preventDefault();
  caret = area.selectionStart;
  const t = e.inputType;
  const selected = area.selectionEnd - area.selectionStart;
  if (/^history/.test(t)) return refuse(e, null, 0, 'L’annulation est désactivée pendant l’épreuve.');
  if (/^(insertFromPaste|insertFromPasteAsQuotation|insertFromYank)$/.test(t)) return refuse(e, 'paste', e.data?.length ?? 0, 'Le collage est désactivé.');
  if (t === 'insertFromDrop' || t === 'deleteByDrag') return refuse(e, 'drop', e.data?.length ?? 0, 'Le glisser-déposer est désactivé.');
  if (t === 'deleteByCut') return refuse(e, 'cut', selected, 'Couper est désactivé.');
  if (selected > exam.maxDelete) return refuse(e, 'bulk_delete', selected, `Supprimez au plus ${exam.maxDelete} caractères à la fois.`);
  if (t === 'insertReplacementText' && aids.menu) return; // contrôlé après coup, sur la modification réelle
  if ((e.data?.length ?? 0) > exam.maxInsert) return refuse(e, 'bulk_insert', e.data.length, 'Seule la frappe au clavier est acceptée.');
});

area.addEventListener('input', (e) => {
  const value = area.value;
  if (value === shadow) return;
  const change = diff(shadow, value);
  const correction = aids.menu && e.inputType === 'insertReplacementText' && fitsCorrection(change);
  const bad = !active ? 'tamper' : !e.isTrusted ? 'untrusted' : correction ? null : change.i.length > exam.maxInsert ? 'bulk_insert' : change.d > exam.maxDelete ? 'bulk_delete' : null;
  if (bad) {
    restore();
    incident(bad, Math.max(change.i.length, change.d));
    toast(bad === 'bulk_delete' ? `Supprimez au plus ${exam.maxDelete} caractères à la fois.` : 'Seule la frappe au clavier est acceptée.');
    return;
  }
  const kd = Math.round(performance.now() - lastKey);
  emit({ k: 'e', ...change, kd: !correction && kd <= 1500 ? kd : null, ...(correction ? { c: 1 } : {}) });
  shadow = value;
  caret = area.selectionStart;
  speller.typed();
});

const writing = () => phase === 'writing';
document.addEventListener('paste', (e) => { if (writing()) refuse(e, 'paste', e.clipboardData?.getData('text').length ?? 0, 'Le collage est désactivé.'); }, true);
document.addEventListener('copy', (e) => { if (writing()) refuse(e, 'copy', area.selectionEnd - area.selectionStart, 'La copie est désactivée.'); }, true);
document.addEventListener('cut', (e) => { if (writing()) refuse(e, 'cut', area.selectionEnd - area.selectionStart, 'Couper est désactivé.'); }, true);
document.addEventListener('dragstart', (e) => e.preventDefault(), true);
document.addEventListener('dragover', (e) => e.preventDefault(), true);
document.addEventListener('drop', (e) => { if (writing()) refuse(e, 'drop', e.dataTransfer?.getData('text').length ?? 0, 'Le glisser-déposer est désactivé.'); else e.preventDefault(); }, true);
document.addEventListener('contextmenu', (e) => { if (writing() && !(aids.menu && e.target === area)) e.preventDefault(); }, true);
document.addEventListener('keydown', (e) => {
  if (writing() && (e.ctrlKey || e.metaKey) && !e.altKey && ['p', 's', 'f', 'g'].includes(e.key.toLowerCase())) e.preventDefault();
}, true);

document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) suspend('fullscreen'); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') suspend('hidden'); });
addEventListener('blur', () => suspend('blur'));
addEventListener('pagehide', () => {
  if (writing() && active) suspend('closed');
  save();
  busy = false;
  sync({ keepalive: true });
});
addEventListener('beforeunload', (e) => { if (writing() || saved.pending.length) e.preventDefault(); });

// ---------------------------------------------------------------- Boucles
function refresh() {
  set($('words'), plural(countWords(shadow)));
  showSync();
}
setInterval(() => {
  if (writing()) {
    if (area.value !== shadow) {
      const c = diff(shadow, area.value);
      restore();
      incident('tamper', Math.max(c.i.length, c.d));
    }
    if (active && !allowed()) suspend(document.fullscreenElement ? 'blur' : 'fullscreen');
    if (active && screen.isExtended) multiScreen();
  }
  if (dirty) save();
}, 500);

setInterval(() => {
  if (!exam) return;
  const t = now();
  if (phase === 'identity' || phase === 'waiting') {
    set($('countdown'), clock(exam.startsAt - t));
    if (t >= exam.startsAt) { if (phase === 'waiting') showWaiting(); else $('countdown').hidden = true; }
    if (phase === 'identity' && t > exam.endsAt) { phase = 'fatal'; $('identity').hidden = true; veil({ title: 'L’épreuve est terminée' }); }
  }
  if (phase === 'writing') {
    set($('timer'), clock(endsAt - t));
    $('timer').classList.toggle('soon', endsAt - t < 5 * 60_000);
    if (t >= endsAt) {
      suspend('closed');
      phase = 'ended';
      veil({ title: 'L’épreuve est terminée', text: 'Envoi de vos dernières frappes. Ne fermez pas cette page.', alert: true });
    }
  } else if (phase === 'ended' && t < endsAt) {
    phase = 'writing'; // du temps a été ajouté
    showSuspended();
  }
}, 250);

setInterval(() => {
  if (writing()) refresh();
  const idle = performance.now() - lastSync;
  if ((saved.pending.length && idle > Math.min(10, 1 + failures) * 900) || idle > 5000) sync();
}, 1000);

// ---------------------------------------------------------------- Nom et remise
$('identity').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (phase === 'waiting' || phase === 'ready') {
    phase = 'identity';
    for (const id of ['last', 'first']) $(id).disabled = false;
    $('save-name').classList.add('primary');
    set($('save-name'), 'Valider');
    $('last').focus();
    return;
  }
  $('save-name').disabled = true;
  $('veil-error').textContent = '';
  try {
    const s = await api('/join', { lastName: $('last').value, firstName: $('first').value });
    if (s.token) { saved = { token: s.token, pending: [], lastT: 0 }; save(); }
    await open();
  } catch (err) {
    $('veil-error').textContent = err.message;
    $('save-name').disabled = false;
  }
});

$('submit').addEventListener('click', () => {
  if (!active) return;
  $('confirm-error').textContent = '';
  $('confirm-words').textContent = `Elle contient ${plural(countWords(shadow))}.`;
  $('confirm').showModal();
});
$('confirm-no').addEventListener('click', () => { $('confirm').close(); area.focus(); });
$('confirm-yes').addEventListener('click', async () => {
  $('confirm-yes').disabled = true;
  try {
    for (let i = 0; i < 40 && (saved.pending.length || busy); i++) {
      await sync();
      if (busy || failures) await new Promise((r) => setTimeout(r, 300));
    }
    if (saved.pending.length) throw new Error('Connexion interrompue : votre texte est conservé sur ce poste. Réessayez dans un instant.');
    done(await api('/submit', { client, seq }));
  } catch (e) {
    $('confirm-error').textContent = e.message;
  } finally {
    $('confirm-yes').disabled = false;
  }
});

// ---------------------------------------------------------------- Aide
// Chargée dès l'ouverture : elle reste lisible sans réseau et sans quitter le plein écran.
async function loadHelp() {
  try {
    const res = await fetch('/aide');
    if (!res.ok) throw new Error();
    const page = new DOMParser().parseFromString(await res.text(), 'text/html');
    $('help-body').replaceChildren(...document.importNode(page.getElementById('guide'), true).childNodes);
  } catch { setTimeout(loadHelp, 5000); }
}
loadHelp();
$('help-open').addEventListener('click', () => { $('help').showModal(); $('help-body').scrollTop = 0; });
$('help-close').addEventListener('click', () => $('help').close());
$('help').addEventListener('close', () => { if (active) area.focus(); });

// ---------------------------------------------------------------- Ouverture
async function open() {
  const s = await api('/open', { client });
  $('last').value = s.lastName;
  $('first').value = s.firstName;
  endsAt = s.endsAt;
  if (s.status === 'waiting') return showWaiting();
  if (s.status === 'submitted' && s.closedBy === 'auto' && saved.pending.some((e) => e.s > s.lastSeq)) {
    startWriting(s);
    phase = 'ended';
    veil({ title: 'L’épreuve est terminée', text: 'Envoi de vos dernières frappes. Ne fermez pas cette page.', alert: true });
    return sync();
  }
  if (s.status === 'submitted') return done(s);
  startWriting(s);
  emit({ k: 'sus', r: 'closed' });
  save();
  showSuspended();
}

async function start() {
  const phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  try {
    exam = await api('');
  } catch (e) {
    veil({ title: e.status === 404 ? 'Lien inconnu' : 'Connexion impossible', text: e.status === 404 ? e.message : 'Nouvelle tentative dans quelques secondes.' });
    if (e.status !== 404) setTimeout(start, 4000);
    return;
  }
  document.title = exam.name;
  $('exam-name').textContent = exam.name;
  $('exam-when').textContent = `${new Date(exam.startsAt).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, de ${hour(exam.startsAt)} à ${hour(exam.endsAt)}`;
  endsAt = exam.endsAt;
  if (phone || !document.fullscreenEnabled) {
    phase = 'fatal';
    $('identity').hidden = true;
    return veil({ title: 'Un ordinateur est nécessaire', text: 'Ouvrez ce lien sur un ordinateur, avec Chrome, Edge, Firefox ou Safari à jour.' });
  }
  if (saved.token) {
    try { return await open(); } catch (e) {
      if (e.status !== 401) {
        veil({ title: 'Connexion impossible', text: 'Nouvelle tentative dans quelques secondes. Votre texte est conservé.' });
        setTimeout(start, 4000);
        return;
      }
      saved = { pending: [], lastT: 0 };
      save();
    }
  }
  showIdentity();
}
start();
