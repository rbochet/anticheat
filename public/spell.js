/** Soulignement des fautes et panneau de suggestions, pour les étudiants autorisés. */
const WORD = /\p{L}+(?:['’]\p{L}+)*/gu;

export function createSpeller({ area, mirror, panel, getText, replace, fits }) {
  const verdicts = new Map(); // mot → correct ?
  const suggestions = new Map();
  const ignored = new Set();
  let worker = null, enabled = false, errors = [], typingUntil = 0, timer = 0, failed = false, shown = '';

  function start() {
    worker = new Worker('/assets/spell-worker.js');
    const fail = () => {
      failed = true;
      worker?.terminate();
      worker = null;
      render();
      setTimeout(() => { if (enabled && !worker) { failed = false; start(); render(); } }, 10_000);
    };
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
      if (data.failed) return fail();
      if (data.checked) for (const [w, ok] of data.checked) verdicts.set(w, ok);
      if (data.word) suggestions.set(data.word, data.suggestions);
      render();
    };
    for (const [w, ok] of verdicts) if (ok === null) verdicts.delete(w);
  }

  function setEnabled(on) {
    if (on === enabled) return;
    enabled = on;
    panel.hidden = !on;
    mirror.hidden = !on;
    if (on && !worker) start();
    render();
  }

  const el = (tag, props, ...children) => { const n = Object.assign(document.createElement(tag), props); n.append(...children); return n; };

  function render() {
    if (!enabled) return;
    const text = getText(), caret = area.selectionStart, typing = performance.now() < typingUntil;
    errors = [];
    const unknown = [];
    for (const m of text.matchAll(WORD)) {
      const w = m[0], start = m.index, end = start + w.length;
      if (w.length < 2 || ignored.has(w.toLowerCase())) continue;
      const ok = verdicts.get(w);
      if (ok === undefined) { if (!(typing && end === caret)) { verdicts.set(w, null); unknown.push(w); } } // null : en cours
      else if (ok === false && !(typing && end === caret)) errors.push({ w, start, end });
    }
    if (unknown.length) worker?.postMessage({ check: unknown });

    const out = document.createDocumentFragment();
    let at = 0;
    for (const e of errors) {
      out.append(text.slice(at, e.start), el('span', { className: 'bad' }, e.w));
      at = e.end;
    }
    out.append(text.slice(at) + '\n​');
    mirror.replaceChildren(out);
    mirror.scrollTop = area.scrollTop;
    renderPanel(errors.find((e) => e.start <= caret && caret <= e.end));
  }

  function renderPanel(current) {
    const words = [...new Map(errors.map((e) => [e.w, e])).values()];
    const list = current && suggestions.get(current.w);
    if (current && !list && !suggestions.has(current.w)) { suggestions.set(current.w, null); worker?.postMessage({ suggest: current.w }); }
    // Le panneau n'est reconstruit que s'il change, pour ne pas faire bouger les boutons sous le curseur.
    const key = JSON.stringify([failed, current?.w, current?.start, list, words.map((e) => e.w), errors.length]);
    if (key === shown) return;
    shown = key;
    const body = panel.querySelector('.spell-body');
    const nodes = [];
    if (failed) nodes.push(el('p', { className: 'muted' }, 'Correcteur momentanément indisponible.'));
    if (current) {
      const usable = (list ?? []).filter((s) => fits(current.w, s));
      nodes.push(el('p', { className: 'spell-word' }, current.w));
      if (usable.length) nodes.push(el('div', { className: 'spell-choices' }, ...usable.map((s) => el('button', { type: 'button', onclick: (e) => e.isTrusted && replace(current.start, current.end, s) }, s))));
      else nodes.push(el('p', { className: 'muted' }, list ? 'Aucune suggestion.' : 'Recherche…'));
      nodes.push(el('button', { type: 'button', className: 'spell-ignore', onclick: () => { ignored.add(current.w.toLowerCase()); render(); area.focus(); } }, 'Ignorer ce mot'));
    } else if (words.length) nodes.push(el('p', { className: 'muted' }, 'Cliquez sur un mot souligné, ou choisissez-le ici.'));
    else if (!failed) nodes.push(el('p', { className: 'muted' }, 'Aucune faute repérée.'));
    const rest = words.filter((e) => e.w !== current?.w);
    if (rest.length) {
      nodes.push(el('h3', {}, current ? 'Autres mots à vérifier' : `Mots à vérifier (${words.length})`));
      nodes.push(el('div', { className: 'spell-list' }, ...rest.slice(0, 40).map((e) => el('button', { type: 'button', onclick: () => goTo(e) }, e.w))));
    }
    body.replaceChildren(...nodes);
  }

  function goTo(e) {
    area.focus();
    area.setSelectionRange(e.end, e.end);
    typingUntil = 0;
    const mark = mirror.querySelectorAll('.bad')[errors.findIndex((x) => x.start === e.start)];
    if (mark) area.scrollTop = Math.max(0, mark.offsetTop - area.clientHeight / 3);
    render();
  }

  // Garder le curseur dans le texte quand on clique dans le panneau.
  panel.addEventListener('mousedown', (e) => e.preventDefault());
  area.addEventListener('scroll', () => { mirror.scrollTop = area.scrollTop; });
  document.addEventListener('selectionchange', () => { if (enabled && performance.now() > typingUntil) render(); });
  area.addEventListener('click', () => { typingUntil = 0; render(); });

  return {
    setEnabled, render,
    /** À appeler après chaque frappe : le mot en cours n'est pas souligné tout de suite. */
    typed() {
      if (!enabled) return;
      typingUntil = performance.now() + 1000;
      render();
      clearTimeout(timer);
      timer = setTimeout(render, 1050);
    },
  };
}
