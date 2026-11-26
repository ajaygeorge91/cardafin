// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The help page's two interactive pictures: the change stepper (one step at
// a time; without this script all three show) and the 20-address rule
// (fifty addresses; click to mark one used; see where a wallet stops).

const GAP = 20;
const COUNT = 50;
const used = new Set([0, 1, 2, 5, 9, 31]);

/** Where a wallet stops: after GAP unused in a row. Returns the first index not checked. */
export function stopsAt(usedSet, gap = GAP, count = COUNT) {
  let lastUsed = -1;
  for (let i = 0; i < count; i += 1) {
    if (i - lastUsed > gap) return i;
    if (usedSet.has(i)) lastUsed = i;
  }
  return count;
}

function render() {
  const cells = document.querySelector('#cells');
  if (!cells) return;
  const stop = stopsAt(used);
  cells.replaceChildren(...Array.from({ length: COUNT }, (_, i) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'cell';
    cell.textContent = String(i);
    cell.title = `Address #${i}`;
    if (i < stop) cell.classList.add('looked');
    else cell.classList.add('beyond');
    if (used.has(i)) cell.classList.add(i < stop ? 'used' : 'hidden-used');
    cell.addEventListener('click', () => {
      if (used.has(i)) used.delete(i);
      else used.add(i);
      render();
    });
    return cell;
  }));
  const hidden = [...used].filter((i) => i >= stop).sort((a, b) => a - b);
  document.querySelector('#verdict').textContent = hidden.length
    ? `A wallet checks #0–#${stop - 1} and stops. ${hidden.map((i) => `#${i}`).join(', ')} ${hidden.length === 1 ? 'is' : 'are'} used but never found — unless you tell it to look further.`
    : `A wallet checks #0–#${stop - 1}, finds everything used, and stops.`;
}

/** Show one step of the change story; the buttons and "Next" move it. */
function stepper() {
  const root = document.querySelector('#stepper');
  const nav = document.querySelector('#steps-nav');
  if (!root || !nav) return;
  const count = root.querySelectorAll('[data-step-text]').length;
  const next = nav.querySelector('[data-step-next]');
  let at = 0;
  function show(step) {
    at = step;
    for (const el of root.querySelectorAll('[data-step-text], [data-step-svg]')) {
      el.hidden = Number(el.dataset.stepText ?? el.dataset.stepSvg) !== step;
    }
    for (const b of nav.querySelectorAll('[data-step]')) {
      if (Number(b.dataset.step) === step) b.setAttribute('aria-current', 'step');
      else b.removeAttribute('aria-current');
    }
    next.textContent = step === count - 1 ? 'Start again' : 'Next →';
  }
  nav.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-step-next')) show((at + 1) % count);
    else show(Number(button.dataset.step));
  });
  nav.hidden = false;
  root.classList.add('live');
  show(0);
}

/** Mark the section being read in the left list. */
function tocFollow() {
  const links = [...document.querySelectorAll('.toc a[href^="#"]')];
  if (!links.length || !globalThis.IntersectionObserver) return;
  const byId = new Map(links.map((a) => [a.getAttribute('href').slice(1), a]));
  const seen = new Set();
  const mark = () => {
    const current = [...byId.keys()].find((id) => seen.has(id));
    for (const [id, a] of byId) {
      if (id === current) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    }
  };
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) seen.add(e.target.id);
      else seen.delete(e.target.id);
    }
    mark();
  }, { rootMargin: '-80px 0px -60% 0px' });
  for (const id of byId.keys()) {
    const el = document.getElementById(id);
    if (el) observer.observe(el);
  }
}

if (globalThis.document) {
  render();
  stepper();
  tocFollow();
}
