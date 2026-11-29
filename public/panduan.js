// Search filter for the guide: hides sections/FAQ items that don't match. No network, no deps.
(() => {
  const q = document.getElementById('q');
  const status = document.getElementById('q-status');
  const empty = document.getElementById('q-empty');
  const blocks = [...document.querySelectorAll('[data-search]')];
  const faq = document.getElementById('faq');
  const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  const text = new Map(blocks.map((b) => [b, norm(b.textContent || '')]));
  let t = 0;

  const run = () => {
    const terms = norm(q.value).split(/\s+/).filter(Boolean);
    let hits = 0;
    for (const b of blocks) {
      const ok = terms.every((w) => text.get(b).includes(w));
      b.classList.toggle('is-hidden', !ok);
      if (ok) hits++;
      if (b.tagName === 'DETAILS') b.open = ok && terms.length > 0;
    }
    const faqHits = blocks.filter((b) => b.tagName === 'DETAILS' && !b.classList.contains('is-hidden')).length;
    faq.classList.toggle('is-hidden', terms.length > 0 && faqHits === 0 && hits > 0);
    empty.hidden = !(terms.length && hits === 0);
    if (terms.length && hits === 0) faq.classList.remove('is-hidden');
    status.textContent = terms.length ? (hits ? `${hits} bahagian jumpa` : 'Takde yg match') : '';
  };

  q.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(run, 120);
  });
  // Open the FAQ item a deep link points at.
  const target = location.hash && document.querySelector(location.hash);
  if (target && target.tagName === 'DETAILS') target.open = true;
})();
