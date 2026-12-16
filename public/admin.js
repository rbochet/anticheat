import { applyEdit } from './diff.js';

const app = document.getElementById('app');
const dialog = document.getElementById('dialog');
let poll = 0, view = 0;

/** Crée un élément. Tout texte passe par des nœuds texte, jamais par du HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(9).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
function s(tag, props = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

async function api(path, method = 'GET', body = method === 'GET' ? undefined : {}) {
  const res = await fetch(`/api/admin${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (res.status === 401 && path !== '/login') { login(); throw new Error('Connexion requise.'); }
  if (!res.ok) throw new Error(data?.message ?? 'Serveur injoignable.');
  return data;
}

// ---------------------------------------------------------------- Formats
const pad = (n) => String(n).padStart(2, '0');
const date = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const time = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const timeS = (t) => new Date(t).toLocaleTimeString('fr-FR');
const num = (n) => n.toLocaleString('fr-FR');
const span = (ms) => { const x = Math.round(ms / 1000); return x < 60 ? `${x} s` : x < 3600 ? `${Math.floor(x / 60)} min ${pad(x % 60)} s` : `${Math.floor(x / 3600)} h ${pad(Math.floor(x / 60) % 60)}`; };
const LEVELS = { ok: ['✓', 'Rien à signaler'], review: ['!', 'À vérifier'], strong: ['✕', 'Anomalie forte'], info: ['i', 'Information'] };
const badge = (l) => h('span', { class: `level ${l}` }, h('span', { 'aria-hidden': 'true' }, LEVELS[l][0]), LEVELS[l][1]);
const stateOf = (x) => x.status === 'submitted' ? (x.closedBy === 'auto' ? 'Close à l’heure' : 'Rendue') : x.status === 'writing' ? 'En cours' : 'En attente';

function ask(title, text, label, run, field) {
  const error = h('p', { class: 'error', role: 'alert' });
  const ok = h('button', { class: 'primary', type: 'submit' }, label);
  dialog.replaceChildren(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      ok.disabled = true;
      try { await run(field?.value); dialog.close(); } catch (err) { error.textContent = err.message; ok.disabled = false; }
    },
  }, h('h2', {}, title), h('p', {}, text), field, error,
  h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Annuler'), ok)));
  dialog.showModal();
}

function pdfButton(label, path) {
  const b = h('button', { class: 'noprint', onclick: async () => {
    b.disabled = true;
    b.textContent = 'Préparation du PDF…';
    try {
      const res = await fetch(`/api/admin${path}`);
      if (res.status === 401) return login();
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? 'Le PDF n’a pas pu être créé.');
      const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'copie.pdf');
      const url = URL.createObjectURL(await res.blob());
      h('a', { href: url, download: name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { notice(e.message); } finally { b.disabled = false; b.textContent = label; }
  } }, label);
  return b;
}
function notice(text) {
  dialog.replaceChildren(h('p', {}, text), h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => dialog.close() }, 'Fermer')));
  dialog.showModal();
}

/** Aménagements propres à un étudiant. */
function settings(x, who, reload) {
  const minutes = h('input', { type: 'number', min: 0, max: 600, required: true, value: x.extraMinutes });
  const menu = h('input', { type: 'checkbox', checked: x.allowMenu });
  const spell = h('input', { type: 'checkbox', checked: x.allowSpell });
  const fields = h('div', { class: 'settings' },
    h('label', {}, 'Minutes ajoutées à la fin de l’épreuve', minutes),
    h('label', { class: 'check' }, menu, h('span', {}, 'Clic droit et correcteur du navigateur', h('span', { class: 'hint' }, 'Souligne les fautes et propose des corrections au clic droit, dans les langues installées sur l’ordinateur.'))),
    h('label', { class: 'check' }, spell, h('span', {}, 'Correcteur anglais intégré', h('span', { class: 'hint' }, 'Souligne les fautes en rouge et propose des mots dans le panneau latéral.'))));
  ask(`Aménagements de ${who}`, 'Les changements s’appliquent en quelques secondes, même pendant l’épreuve.', 'Enregistrer', async () => {
    await api(`/submissions/${x.id}/settings`, 'POST', { extraMinutes: Number(minutes.value), allowMenu: menu.checked, allowSpell: spell.checked });
    await reload();
  }, fields);
}

// ---------------------------------------------------------------- Connexion
function login() {
  clearInterval(poll);
  const error = h('p', { class: 'error', role: 'alert' });
  const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  app.replaceChildren(h('form', {
    class: 'login',
    onsubmit: async (e) => {
      e.preventDefault();
      try { await api('/login', 'POST', { password: pass.value }); route(); } catch (err) { error.textContent = err.message; }
    },
  }, h('h1', {}, 'Administration des épreuves'), h('label', {}, 'Mot de passe', pass), error, h('button', { class: 'primary' }, 'Se connecter')));
  pass.focus();
}

// ---------------------------------------------------------------- Liste des épreuves
async function home() {
  const exams = await api('/exams');
  const now = Date.now();
  return [
    h('div', { class: 'top' }, h('h1', {}, 'Épreuves'),
      h('a', { class: 'button', href: '#/aide' }, 'Documentation'),
      h('a', { class: 'button', href: '#/nouvelle' }, 'Créer une épreuve'),
      h('button', { onclick: async () => { await api('/logout', 'POST'); login(); } }, 'Se déconnecter')),
    exams.length === 0 ? h('div', { class: 'panel empty' }, 'Aucune épreuve. Créez la première pour obtenir un lien à partager.')
      : h('div', { class: 'table' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Épreuve', 'Date', 'Horaires', 'État'].map((x) => h('th', {}, x)), h('th', { class: 'num' }, 'Copies rendues'))),
        h('tbody', {}, exams.map((e) => h('tr', {},
          h('td', {}, h('a', { href: `#/epreuve/${e.id}` }, e.name)), h('td', {}, date(e.startsAt)), h('td', {}, `${time(e.startsAt)} – ${time(e.endsAt)}`),
          h('td', {}, now < e.startsAt ? 'À venir' : now < e.endsAt ? 'En cours' : 'Terminée'), h('td', { class: 'num' }, `${e.submitted} / ${e.total}`)))))),
    h('p', { class: 'muted', style: 'margin-top:2rem; font-size:.875rem' }, h('a', { href: '/version' }, 'Version, licence et code source')),
  ];
}

// ---------------------------------------------------------------- Formulaire
async function form(id) {
  const e = id ? (await api(`/exams/${id}`)).exam : null;
  const d = new Date(e?.startsAt ?? Date.now() + 86_400_000), f = new Date(e?.endsAt ?? 0);
  const inp = {
    name: h('input', { required: true, maxlength: 200, value: e?.name ?? '' }),
    date: h('input', { type: 'date', required: true, value: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }),
    start: h('input', { type: 'time', required: true, value: e ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '09:00' }),
    end: h('input', { type: 'time', required: true, value: e ? `${pad(f.getHours())}:${pad(f.getMinutes())}` : '12:00' }),
    instructions: h('textarea', { maxlength: 5000, value: e?.instructions ?? '' }),
    subject: h('textarea', { maxlength: 50000, style: 'min-height: 12rem', value: e?.subject ?? '' }),
    retention: h('input', { type: 'number', min: 1, max: 3650, required: true, value: e?.retentionDays ?? 365 }),
  };
  const error = h('p', { class: 'error', role: 'alert' });
  return [
    h('a', { class: 'back', href: id ? `#/epreuve/${id}` : '#/' }, '← Retour'),
    h('div', { class: 'top' }, h('h1', {}, e ? 'Modifier l’épreuve' : 'Créer une épreuve')),
    h('form', {
      class: 'form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        const startsAt = new Date(`${inp.date.value}T${inp.start.value}`).getTime();
        const end = new Date(`${inp.date.value}T${inp.end.value}`);
        if (end.getTime() <= startsAt) end.setDate(end.getDate() + 1); // épreuve qui passe minuit
        try {
          const out = await api(id ? `/exams/${id}` : '/exams', id ? 'PUT' : 'POST', {
            name: inp.name.value, startsAt, endsAt: end.getTime(), instructions: inp.instructions.value, subject: inp.subject.value, retentionDays: Number(inp.retention.value),
          });
          location.hash = `#/epreuve/${out.id}`;
        } catch (err) { error.textContent = err.message; }
      },
    },
    h('label', {}, 'Nom de l’épreuve', inp.name),
    h('div', { class: 'row' }, h('label', {}, 'Date', inp.date), h('label', {}, 'Heure de début', inp.start), h('label', {}, 'Heure de fin', inp.end)),
    h('label', {}, 'Consignes ', h('span', { class: 'hint' }, '(visibles dès l’ouverture du lien)'), inp.instructions),
    h('label', {}, 'Sujet ', h('span', { class: 'hint' }, '(révélé à l’heure de début seulement)'), inp.subject),
    h('label', {}, 'Conservation des copies, en jours ', h('span', { class: 'hint' }, '(suppression automatique ensuite)'), inp.retention),
    error, h('div', { class: 'actions' }, h('button', { class: 'primary' }, e ? 'Enregistrer' : 'Créer l’épreuve'))),
  ];
}

// ---------------------------------------------------------------- Épreuve
async function examPage(id) {
  const body = h('tbody');
  const counts = h('p', { class: 'muted' });
  const empty = h('div', { class: 'empty' }, 'Personne n’a encore ouvert l’épreuve. Partagez le lien ci-dessus.');
  const table = h('table', {}, h('thead', {}, h('tr', {}, ['Étudiant', 'État', 'Authenticité'].map((x) => h('th', {}, x)), h('th', { class: 'num' }, 'Mots'), h('th', { class: 'num' }, 'Incidents'), h('th', {}, 'Aménagements'), h('th', {}, ''))), body);
  let exam;
  const load = async () => {
    const data = await api(`/exams/${id}`);
    exam = data.exam;
    const list = data.submissions;
    const order = { strong: 0, review: 1, ok: 2 };
    list.sort((a, b) => (order[a.level] ?? 3) - (order[b.level] ?? 3)); // le tri alphabétique du serveur est conservé à égalité
    counts.textContent = `${list.length} inscrit(s), ${list.filter((x) => x.online).length} connecté(s), ${list.filter((x) => x.status === 'submitted').length} copie(s) rendue(s).`;
    empty.hidden = list.length > 0;
    table.hidden = list.length === 0;
    body.replaceChildren(...list.map((x) => row(x, load)));
  };
  await load();
  const url = `${location.origin}/e/${exam.code}`;
  const copy = h('button', { onclick: async () => { await navigator.clipboard.writeText(url); copy.textContent = 'Lien copié'; setTimeout(() => { copy.textContent = 'Copier le lien'; }, 2000); } }, 'Copier le lien');
  poll = setInterval(() => { if (!document.hidden && !dialog.open) load().catch(() => {}); }, 4000);
  return [
    h('a', { class: 'back', href: '#/' }, '← Toutes les épreuves'),
    h('div', { class: 'top' },
      h('div', {}, h('h1', {}, exam.name), h('p', { class: 'muted' }, `${date(exam.startsAt)}, ${time(exam.startsAt)} – ${time(exam.endsAt)}`)),
      h('a', { class: 'button', href: `#/modifier/${id}` }, 'Modifier'),
      h('a', { class: 'button', href: `/api/admin/exams/${id}/export.csv` }, 'Exporter en CSV'),
      pdfButton('Télécharger les copies (PDF)', `/exams/${id}/copies.pdf`),
      h('button', { class: 'danger', onclick: () => ask('Supprimer cette épreuve ?', 'Toutes les copies et leurs rapports seront effacés définitivement.', 'Supprimer définitivement', async () => { await api(`/exams/${id}`, 'DELETE'); location.hash = '#/'; }) }, 'Supprimer')),
    h('div', { class: 'link' }, h('code', {}, url), copy),
    h('p', { class: 'muted', style: 'margin-top:.5rem; font-size:.9375rem' }, 'À consulter : ', h('a', { href: '#/aide' }, 'documentation de surveillance'), ' et ', h('a', { href: '/aide', target: '_blank' }, 'aide destinée aux étudiants'), '.'),
    h('h2', {}, 'Copies'), counts, h('div', { class: 'table', style: 'margin-top:.75rem' }, table, empty),
  ];
}

function row(x, reload) {
  const who = `${x.firstName} ${x.lastName}`;
  const act = (action, body) => async () => { await api(`/submissions/${x.id}/${action}`, 'POST', body); await reload(); };
  const given = [x.extraMinutes && `+ ${x.extraMinutes} min`, x.allowMenu && 'clic droit', x.allowSpell && 'correcteur anglais'].filter(Boolean);
  return h('tr', {},
    h('td', {}, h('a', { href: `#/copie/${x.id}` }, `${x.lastName} ${x.firstName}`)),
    h('td', {}, x.status !== 'submitted' && h('span', { class: `dot ${x.online ? 'on' : ''}` }), stateOf(x), h('small', {}, x.status === 'submitted' ? `à ${time(x.submittedAt)}` : x.online ? 'connecté' : 'déconnecté')),
    h('td', {}, x.level ? [badge(x.level), x.reasons.length > 0 && h('small', {}, x.reasons.join(', '))] : h('span', { class: 'muted' }, x.status === 'submitted' ? 'Copie vide' : 'Après la remise')),
    h('td', { class: 'num' }, num(x.words)), h('td', { class: 'num' }, num(x.incidents)),
    h('td', {}, h('button', { onclick: () => settings(x, who, reload), 'aria-label': `Aménagements de ${who}` }, 'Régler'), given.length > 0 && h('small', {}, given.join(', '))),
    h('td', {}, x.status === 'submitted'
      ? h('button', { onclick: () => ask('Rouvrir cette copie ?', `${who} pourra de nouveau écrire jusqu’à l’heure de fin, après avoir rechargé sa page.`, 'Rouvrir', act('reopen')) }, 'Rouvrir')
      : x.takeover ? h('span', { class: 'muted' }, 'Changement autorisé 10 min')
        : h('button', { onclick: () => ask('Autoriser un autre ordinateur ?', `Vérifiez l’identité de ${who}. Pendant 10 minutes, la copie pourra être reprise sur un nouveau poste en saisissant le même nom. L’ancien poste sera déconnecté.`, 'Autoriser', act('takeover')) }, 'Changer de poste')));
}

// ---------------------------------------------------------------- Rapport
function reportBlock(x) {
  const m = x.report.metrics;
  const fact = (k, v) => h('div', {}, h('dt', {}, k), h('dd', {}, v));
  const signals = x.report.signals;
  return [
    h('dl', { class: 'facts' }, fact('Mots', num(m.words)), fact('Temps de frappe', span(m.activeMs)), fact('Vitesse', `${m.charsPerMinute} car./min`),
      fact('Texte supprimé', `${Math.round(m.deletionRatio * 100)} %`), fact('Pauses de plus de 5 s', num(m.longPauses)), fact('Hors de l’épreuve', span(m.absenceMs)), fact('Corrections choisies', num(m.corrections)), fact('Journal', x.intact ? 'Intègre' : 'Altéré')),
    h('h2', {}, 'Signaux'),
    signals.length ? h('ul', { class: 'signals' }, signals.map((g) => h('li', {}, h('div', {}, badge(g.level)), h('div', {}, h('strong', {}, g.title), g.detail, g.at ? h('small', { class: 'muted' }, ` À ${timeS(g.at)}.`) : null))))
      : h('p', {}, 'Aucun signal particulier.'),
    h('p', { class: 'muted', style: 'margin-top:1rem; font-size:.875rem' }, 'Ces signaux sont des indices, pas une preuve de fraude. La relecture et un échange avec l’étudiant restent nécessaires avant toute décision.'),
  ];
}

/** Longueur du texte au fil du temps, avec absences et incidents. */
function chart(x, labels, seek) {
  const W = 960, H = 240, L = 56, R = 12, T = 12, B = 28;
  const points = [];
  let len = 0;
  for (const e of x.events) if (e.k === 'e') { len += e.i.length - e.d; points.push({ t: e.t, v: len }); }
  if (points.length < 2) return h('p', { class: 'muted' }, 'Pas assez de frappes pour tracer une chronologie.');
  const t0 = Math.min(x.begunAt, points[0].t), t1 = Math.max(points.at(-1).t, ...x.report.absences.map((a) => a.to), t0 + 60_000);
  const top = Math.max(...points.map((p) => p.v));
  const step = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000].find((k) => top / k <= 5) ?? 100000;
  const max = Math.ceil(top / step) * step || step;
  const X = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R), Y = (v) => H - B - (v / max) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Longueur du texte au fil du temps, de 0 à ${top} caractères` });
  for (let v = 0; v <= max; v += step) svg.append(s('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: '#e4e8e6' }), s('text', { x: L - 8, y: Y(v) + 4, 'text-anchor': 'end' }, num(v)));
  const tick = [1, 2, 5, 10, 15, 30, 60, 120].map((k) => k * 60_000).find((k) => (t1 - t0) / k <= 8) ?? 240 * 60_000;
  for (let t = Math.ceil(t0 / tick) * tick; t <= t1; t += tick) svg.append(s('text', { x: X(t), y: H - 8, 'text-anchor': 'middle' }, time(t)));
  for (const a of x.report.absences) svg.append(s('rect', { x: X(a.from), y: T, width: Math.max(2, X(a.to) - X(a.from)), height: H - T - B, fill: '#cfd5d2' }));
  let path = `M${X(t0)},${Y(0)}`, last = -9;
  points.forEach((p, i) => { const px = X(p.t); if (px - last > 0.7 || i === points.length - 1) { path += `L${px.toFixed(1)},${Y(p.v).toFixed(1)}`; last = px; } });
  svg.append(s('path', { d: path, fill: 'none', stroke: '#257de0', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  const at = (t) => { let lo = 0, hi = points.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (points[m].t <= t) lo = m; else hi = m - 1; } return points[lo]; };
  for (const i of x.report.incidents) {
    if (i.t < t0 || i.t > t1) continue;
    const cx = X(i.t), cy = Y(points[0].t <= i.t ? at(i.t).v : 0);
    svg.append(s('path', { d: `M${cx},${cy - 6}l6,6l-6,6l-6,-6z`, fill: '#dc3c3d', stroke: '#fff', 'stroke-width': 2 }));
  }
  const hair = s('line', { y1: T, y2: H - B, stroke: '#56625c', visibility: 'hidden' });
  svg.append(hair);
  const tip = h('div', { class: 'tip', hidden: true });
  const box = h('div', { class: 'chart' }, svg, tip);
  const pointer = (e) => { const r = svg.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; return Math.min(t1, Math.max(t0, t0 + ((px - L) / (W - L - R)) * (t1 - t0))); };
  svg.addEventListener('pointermove', (e) => {
    const t = pointer(e), r = svg.getBoundingClientRect(), near = ((t1 - t0) / (W - L - R)) * 10;
    const away = x.report.absences.find((a) => a.from <= t && t <= a.to);
    const inc = x.report.incidents.filter((i) => Math.abs(i.t - t) < near);
    hair.setAttribute('x1', X(t)); hair.setAttribute('x2', X(t)); hair.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.replaceChildren(h('b', {}, `${num(t < points[0].t ? 0 : at(t).v)} caractères`), timeS(t),
      ...(away ? [h('div', {}, `${labels.suspensions[away.reason] ?? 'Absence'}, ${span(away.to - away.from)}`)] : []), ...[...new Set(inc.map((i) => labels.incidents[i.r] ?? i.r))].map((l) => h('div', {}, l)));
    const px = (X(t) / W) * r.width;
    tip.style.left = px > r.width * 0.6 ? '' : `${px + 12}px`;
    tip.style.right = px > r.width * 0.6 ? `${r.width - px + 12}px` : '';
  });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; hair.setAttribute('visibility', 'hidden'); });
  svg.addEventListener('click', (e) => seek(pointer(e)));
  const key = (style, label) => h('span', {}, h('i', { style }), label);
  return h('div', {}, box, h('div', { class: 'legend' }, key('background:#257de0;height:2px;vertical-align:4px', 'Longueur du texte, en caractères'), key('background:#cfd5d2', 'Hors de l’épreuve'), key('background:#dc3c3d;transform:rotate(45deg) scale(.75)', 'Incident')));
}

/** Relecture : les longues pauses sont ramenées à 2 s. */
function replay(events) {
  const edits = events.filter((e) => e.k === 'e');
  if (!edits.length) return null;
  const at = [0];
  for (let i = 1; i < edits.length; i++) at.push(at[i - 1] + Math.min(2000, edits[i].t - edits[i - 1].t));
  const total = at.at(-1);
  const cache = ['']; // texte tous les 500 pas, pour se déplacer vite
  let text = '';
  edits.forEach((e, i) => { text = applyEdit(text, e); if ((i + 1) % 500 === 0) cache.push(text); });
  let pos = total, timer = 0, shown = -1, prev = 0;
  const out = h('div', { id: 'replay', class: 'copy panel', tabindex: 0, 'aria-label': 'Relecture' });
  const slider = h('input', { type: 'range', min: 0, max: Math.max(total, 1), value: total, 'aria-label': 'Position dans la rédaction', oninput: () => { pos = Number(slider.value); draw(); } });
  const label = h('output');
  const speed = h('select', { 'aria-label': 'Vitesse' }, [1, 4, 16, 64].map((v) => h('option', { value: v }, `× ${v}`)));
  speed.value = '16';
  const play = h('button', { class: 'primary', onclick: () => (timer ? stop() : go()) }, 'Lire');
  function draw() {
    let lo = 0, hi = edits.length; // nombre de modifications déjà jouées
    while (lo < hi) { const m = (lo + hi) >> 1; if (at[m] <= pos) lo = m + 1; else hi = m; }
    label.textContent = timeS(edits[Math.max(0, lo - 1)].t);
    if (lo === shown) return;
    shown = lo;
    const k = Math.floor(lo / 500);
    let t = cache[k];
    for (let i = k * 500; i < lo; i++) t = applyEdit(t, edits[i]);
    const e = edits[lo - 1], c = e ? e.p + e.i.length : 0;
    const caret = h('span', { class: 'caret' });
    out.replaceChildren(t.slice(0, Math.max(0, c - (e?.i.length ?? 0))), h('mark', {}, e?.i ?? ''), caret, t.slice(c));
    const y = caret.offsetTop - out.offsetTop;
    if (y < out.scrollTop || y > out.scrollTop + out.clientHeight - 60) out.scrollTop = y - out.clientHeight / 2;
  }
  function go() {
    if (pos >= total) pos = 0;
    play.textContent = 'Pause'; prev = performance.now();
    timer = setInterval(() => {
      if (!out.isConnected) return stop();
      const n = performance.now();
      pos = Math.min(total, pos + (n - prev) * Number(speed.value)); prev = n; slider.value = pos; draw();
      if (pos >= total) stop();
    }, 40);
  }
  function stop() { clearInterval(timer); timer = 0; play.textContent = 'Lire'; }
  draw();
  return {
    el: h('div', {}, h('div', { class: 'player noprint' }, play, speed, slider, label), out),
    seek: (t) => { const i = edits.findLastIndex((e) => e.t <= t); pos = at[Math.max(0, i)]; slider.value = pos; draw(); },
  };
}

function eventTable(x, labels) {
  const rows = [
    ...x.report.incidents.map((i) => ({ t: i.t, what: labels.incidents[i.r] ?? i.r, n: i.n ? `${num(i.n)} ${['late', 'after_end', 'reload', 'device_change'].includes(i.r) ? 's' : 'caractère(s)'}` : '' })),
    ...x.report.absences.map((a) => ({ t: a.from, what: labels.suspensions[a.reason] ?? a.reason, n: span(a.to - a.from) })),
  ].sort((a, b) => a.t - b.t);
  return rows.length ? h('div', { class: 'table' }, h('table', {}, h('thead', {}, h('tr', {}, ['Heure', 'Événement', 'Ampleur'].map((c) => h('th', {}, c)))), h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, timeS(r.t)), h('td', {}, r.what), h('td', {}, r.n)))))) : h('p', { class: 'muted' }, 'Aucun événement.');
}

async function copyPage(id) {
  const { exam, labels, submission: x } = await api(`/submissions/${id}`);
  const player = replay(x.events);
  const scroll = (t) => { player?.seek(t); document.getElementById('replay')?.scrollIntoView({ block: 'center' }); };
  return [
    h('a', { class: 'back noprint', href: `#/epreuve/${exam.id}` }, `← ${exam.name}`),
    h('div', { class: 'top' },
      h('div', {}, h('h1', {}, `${x.lastName} ${x.firstName}`), h('p', { class: 'muted' }, `${stateOf(x)}${x.submittedAt ? ` à ${time(x.submittedAt)}` : ''}${x.chain ? `, reçu ${x.chain.slice(0, 12)}` : ''}`)),
      badge(x.level ?? x.report.level),
      x.begunAt && pdfButton('Rapport et copie (PDF)', `/submissions/${id}/copie.pdf`),
      x.begunAt && pdfButton('Rapport seul (PDF)', `/submissions/${id}/rapport.pdf`),
      h('button', { class: 'danger noprint', onclick: () => ask('Supprimer cette copie ?', 'Le texte, le journal et le rapport seront effacés définitivement.', 'Supprimer définitivement', async () => { await api(`/submissions/${id}`, 'DELETE'); location.hash = `#/epreuve/${exam.id}`; }) }, 'Supprimer')),
    x.status !== 'submitted' && h('p', { class: 'muted', style: 'margin-bottom:1rem' }, 'Copie en cours : le rapport est provisoire. Rechargez la page pour l’actualiser.'),
    h('div', { class: 'panel' }, reportBlock(x)),
    h('h2', {}, 'Chronologie'), h('div', { class: 'panel' }, chart(x, labels, scroll), h('details', { class: 'noprint' }, h('summary', {}, 'Liste des événements'), eventTable(x, labels))),
    player && h('div', { class: 'noprint' }, h('h2', {}, 'Relecture de la rédaction'), player.el),
    h('h2', {}, 'Copie'), h('div', { class: 'panel' }, h('div', { class: 'copy' }, x.text || 'Copie vide.')),
  ];
}

// ---------------------------------------------------------------- Documentation
async function helpPage() {
  const res = await fetch('/api/admin/aide');
  if (res.status === 401) { login(); throw new Error('Connexion requise.'); }
  if (!res.ok) throw new Error('Documentation indisponible.');
  const page = new DOMParser().parseFromString(await res.text(), 'text/html');
  const doc = h('div', { class: 'doc' }, ...document.importNode(page.getElementById('guide'), true).childNodes);
  const toc = h('ul', { class: 'toc noprint' });
  for (const t of doc.querySelectorAll('h2')) toc.append(h('li', {}, h('a', { href: '#/aide', onclick: (e) => { e.preventDefault(); t.scrollIntoView(); } }, t.textContent)));
  doc.querySelector('p').after(toc);
  const text = `Bonjour,\n\nL'épreuve se déroulera sur votre ordinateur, dans votre navigateur. Apportez un ordinateur chargé et son chargeur : les téléphones et tablettes sont refusés.\n\nLien de l'épreuve : [coller le lien]\nÀ lire avant de venir : ${location.origin}/aide\n\nVos frappes, leur rythme et les sorties du plein écran seront enregistrés pour vérifier l'authenticité de votre copie. Si vous utilisez un outil d'assistance ou bénéficiez d'un aménagement, prévenez-moi avant l'épreuve.`;
  const copy = h('button', { onclick: async () => { await navigator.clipboard.writeText(text); copy.textContent = 'Message copié'; setTimeout(() => { copy.textContent = 'Copier le message'; }, 2000); } }, 'Copier le message');
  doc.querySelector('#message').replaceWith(h('div', { class: 'message' }, h('pre', {}, text), h('span', { class: 'noprint' }, copy)));
  return [
    h('div', { class: 'top noprint' }, h('a', { href: '#/' }, '← Toutes les épreuves'),
      h('a', { class: 'button', href: '/aide', target: '_blank' }, 'Aide des étudiants'), h('button', { onclick: () => print() }, 'Imprimer ou PDF')),
    doc,
  ];
}

// ---------------------------------------------------------------- Navigation
async function route() {
  clearInterval(poll);
  const mine = ++view;
  const [, page, id] = location.hash.split('/');
  const pages = { aide: helpPage, nouvelle: () => form(), modifier: () => form(id), epreuve: () => examPage(id), copie: () => copyPage(id) };
  try {
    const nodes = await (pages[page] ?? home)();
    if (mine !== view) return;
    app.replaceChildren(...nodes.flat(9).filter(Boolean));
    scrollTo(0, 0);
  } catch (e) {
    if (mine === view && !app.querySelector('.login')) app.replaceChildren(h('p', { class: 'error' }, e.message), h('p', {}, h('a', { href: '#/' }, 'Revenir aux épreuves')));
  }
}
addEventListener('hashchange', route);
route();
