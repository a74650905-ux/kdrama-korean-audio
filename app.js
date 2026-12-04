/* K-Drama Korean · Free Audio — player logic
   - 100 expressions: search, chapter filter, 1.0× / 0.8× as one page
   - audio/001.mp3 … 100.mp3 만 올리면 그대로 동작
   - 음원이 아직 없으면(404) 브라우저 음성으로 같은 순서(표현→영어→예문)를 읽어 준다
*/
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const audioEl = $('#audio');
const missing = new Set();      // 음원이 없는 항목 번호
let ttsToken = 0;               // 음성 대체 재생 취소용

const state = {
  items: [],
  lessons: [],
  scenes: [],
  filtered: [],
  q: '',
  ch: 0,
  speed: 1,
  autoplay: true,
  current: null,
  playing: false,
  tts: false,
  activeTab: 'ex',
  once: false,      // practice ▶ Native: play this one line and stop
};

const CHIP_LABEL = {
  1: '01 Greetings',
  2: '02 Reactions',
  3: '03 Love',
  4: '04 Conflict',
  5: '05 Food',
};

/* ── data ─────────────────────────────────────────────────── */
async function loadJSON(path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(path + ' ' + res.status);
  return res.json();
}

async function boot() {
  let exp = null;
  try {
    exp = await loadJSON('data/expressions.json');
    state.items = exp.items || [];
  } catch (err) {
    $('#count').textContent = 'The expression list could not be loaded. Check your connection and reload.';
    return;
  }

  buildChips();
  buildList();
  applyFilter();

  const [ls, sc] = await Promise.all([
    loadJSON('data/lessons.json').catch(() => null),
    loadJSON('data/scenes.json').catch(() => null),
  ]);
  if (ls) { state.lessons = ls.lessons || []; buildLessons(); }
  if (sc) { state.scenes = sc.scenes || []; buildScenes(); }

  wireUI();
  setSpeed(state.speed);
  openFromHash();
}

/* ── expression list ──────────────────────────────────────── */
function buildChips() {
  const box = $('#chips');
  const all = document.createElement('button');
  all.className = 'chip is-on';
  all.type = 'button';
  all.dataset.ch = '0';
  all.textContent = 'All 100';
  box.appendChild(all);
  for (let c = 1; c <= 5; c++) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.type = 'button';
    b.dataset.ch = String(c);
    b.textContent = CHIP_LABEL[c];
    box.appendChild(b);
  }
  box.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.ch = Number(chip.dataset.ch);
    $$('.chip', box).forEach((c) => c.classList.toggle('is-on', c === chip));
    applyFilter();
  });
}

function buildList() {
  const list = $('#list');
  const frag = document.createDocumentFragment();
  for (const it of state.items) {
    const li = document.createElement('li');
    li.dataset.n = String(it.n);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'row';
    btn.dataset.n = String(it.n);
    btn.setAttribute('aria-label', `Play ${it.ko} — ${it.en}`);
    btn.innerHTML =
      `<span class="row-num">${it.track}</span>` +
      `<span class="row-text">` +
        `<span class="row-ko">${esc(it.ko)}</span>` +
        `<span class="row-rom">${esc(it.rom)}</span>` +
        `<span class="row-en">${esc(it.en)}</span>` +
      `</span>` +
      `<span class="row-play" aria-hidden="true">▶</span>`;
    // block display for the three text lines
    btn.querySelector('.row-text').style.display = 'block';
    btn.querySelectorAll('.row-ko, .row-rom, .row-en').forEach((n) => { n.style.display = 'block'; });
    li.appendChild(btn);
    frag.appendChild(li);
  }
  list.appendChild(frag);

  list.addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    const it = state.items.find((x) => x.n === Number(row.dataset.n));
    if (it) playItem(it);
  });
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function applyFilter() {
  const q = state.q.trim().toLowerCase();
  const qs = q.replace(/\s+/g, '');
  state.filtered = [];
  for (const it of state.items) {
    const okCh = state.ch === 0 || it.ch === state.ch;
    let okQ = true;
    if (q) {
      const hay = [it.ko, it.rom, it.en, it.note, it.exKo, it.exEn, it.track]
        .join(' ').toLowerCase().replace(/\s+/g, ' ');
      okQ = hay.includes(q) || hay.replace(/\s+/g, '').includes(qs);
    }
    if (okCh && okQ) state.filtered.push(it.n);
  }
  const set = new Set(state.filtered);
  $$('#list li').forEach((li) => { li.hidden = !set.has(Number(li.dataset.n)); });
  $('#empty').hidden = state.filtered.length > 0;
  $('#count').textContent = state.filtered.length === 100
    ? '100 expressions · tap any line to listen'
    : `${state.filtered.length} of 100 shown`;
}

/* ── player ───────────────────────────────────────────────── */
function playItem(it, opts = {}) {
  state.current = it;
  state.once = !!opts.once;   // practice ▶ Native: play this line and stop, no auto-next
  state.tts = false;
  // practice.js listens for this and drops a take recorded on the previous line
  document.dispatchEvent(new CustomEvent('trackchange', { detail: { kind: 'item', n: it.n } }));
  ttsToken++;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();

  renderPlayer();
  markRow(it.n);
  $('#pbadge').hidden = true;

  const useSlowFile = state.speed === 0.8 && it.slow;
  const src = useSlowFile ? it.slow : it.audio;

  if (missing.has(it.n)) {
    // 이미 음원이 없는 걸 확인한 항목 → 바로 음성 대체
    speakItem(it);
    return;
  }

  audioEl.pause();
  audioEl.src = src;
  audioEl.playbackRate = useSlowFile ? 1 : state.speed;
  audioEl.currentTime = 0;
  $('#player').hidden = false;
  if (opts.scroll) scrollRow(it.n);
  if (opts.auto === false) {
    // QR로 들어온 경우: iOS가 제스처 없는 재생을 막으므로 재생 버튼을 눌러 시작하게 둔다
    state.playing = false;
    $('#playicon').textContent = '▶';
    return;
  }
  const p = audioEl.play();
  if (p && p.catch) {
    p.catch((err) => {
      if (err && err.name === 'NotAllowedError') return; // 자동재생 차단 — 음원은 있다
      if (state.current === it && !state.tts) {
        missing.add(it.n);
        speakItem(it);
      }
    });
  }
}

audioEl.addEventListener('error', () => {
  const it = state.current;
  if (!it) return;
  if (!audioEl.src) return;
  missing.add(it.n);
  if (!state.tts) speakItem(it);
});

audioEl.addEventListener('playing', () => {
  state.playing = true;
  state.tts = false;
  $('#playicon').textContent = '❚❚';
  $('#pbadge').hidden = true;
});
audioEl.addEventListener('pause', () => {
  if (state.tts) return;
  state.playing = false;
  $('#playicon').textContent = '▶';
});
audioEl.addEventListener('timeupdate', paintSeek);
audioEl.addEventListener('ended', () => {
  state.playing = false;
  $('#playicon').textContent = '▶';
  $('#seekfill').style.width = '0%';
  if (state.autoplay && !state.once) step(1, true);
  state.once = false;
});

function paintSeek() {
  const d = audioEl.duration;
  if (!d || !isFinite(d)) return;
  const pct = Math.max(0, Math.min(100, (audioEl.currentTime / d) * 100));
  $('#seekfill').style.width = pct + '%';
  $('#seek').setAttribute('aria-valuenow', String(Math.round(pct)));
}

function speakItem(it) {
  if (!('speechSynthesis' in window)) {
    toastFallback();
    return;
  }
  const token = ++ttsToken;
  state.tts = true;
  state.playing = true;
  $('#player').hidden = false;
  $('#pbadge').hidden = false;
  $('#pbadge').textContent = 'sample voice';
  $('#playicon').textContent = '❚❚';
  $('#seekfill').style.width = '0%';

  const rate = state.speed === 0.8 ? 0.72 : 0.92;
  const parts = [
    { text: it.ko, lang: 'ko-KR', rate },
    { text: it.en, lang: 'en-US', rate: 0.95 },
    { text: it.exKo, lang: 'ko-KR', rate },
  ];
  const say = (i) => {
    if (token !== ttsToken || i >= parts.length) {
      if (token === ttsToken) {
        state.playing = false;
        $('#playicon').textContent = '▶';
      }
      return;
    }
    const p = parts[i];
    const u = new SpeechSynthesisUtterance(p.text);
    u.lang = p.lang;
    u.rate = p.rate;
    u.onend = () => say(i + 1);
    u.onerror = () => say(i + 1);
    speechSynthesis.speak(u);
  };
  speechSynthesis.cancel();
  say(0);
  markRow(it.n);
}

function toastFallback() {
  $('#pbadge').hidden = false;
  $('#pbadge').textContent = 'audio coming soon';
}

function renderPlayer() {
  const it = state.current;
  if (!it) return;
  $('#player').hidden = false;
  $('#pnum').textContent = it.track;
  $('#plevel').textContent = it.level;
  $('#pko').textContent = it.ko;
  $('#prom').textContent = it.rom;
  $('#pen').textContent = it.en;
  $('#pbadge').hidden = !state.tts;
  $('#playicon').textContent = state.playing ? '❚❚' : '▶';
}

function markRow(n) {
  $$('#list li').forEach((li) => li.classList.toggle('is-on', Number(li.dataset.n) === n));
}

function scrollRow(n) {
  const li = $(`#list li[data-n="${n}"]`);
  if (!li) return;
  const r = li.getBoundingClientRect();
  if (r.top < 90 || r.bottom > window.innerHeight - 160) {
    li.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

function step(dir, fromAutoplay = false) {
  const list = state.filtered.length ? state.filtered : state.items.map((i) => i.n);
  if (!state.current) { playItem(state.items[0]); return; }
  const idx = list.indexOf(state.current.n);
  const nextN = list[idx + dir];
  if (nextN == null) {
    if (!fromAutoplay) return;
    stopAll();
    return;
  }
  const it = state.items.find((x) => x.n === nextN);
  if (it) playItem(it, { scroll: true });
}

function stopAll() {
  ttsToken++;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  audioEl.pause();
  state.playing = false;
  state.tts = false;
  $('#playicon').textContent = '▶';
}

/* ── lessons & scenes ─────────────────────────────────────── */
function buildLessons() {
  const box = $('#lessons');
  for (const L of state.lessons) {
    const li = document.createElement('li');
    li.className = 'card';
    const rows = L.examples.map((e) => {
      const book = e.book && e.book.length
        ? `<span class="ex-book">in the book: ${e.book.map((n) => String(n).padStart(3, '0')).join(', ')}</span>`
        : '';
      return `<li><span><span class="ex-ko">${esc(e.ko)}</span> <span class="ex-pron">[${esc(e.pron)}]</span></span>` +
             `<span class="ex-en">${esc(e.en)}</span>${book}</li>`;
    }).join('');
    li.innerHTML =
      `<button class="card-head" type="button" aria-expanded="false">
         <span class="card-no">L${String(L.n).padStart(2, '0')}</span>
         <span><span class="card-title">${esc(L.titleKo)}</span>
               <span class="card-sub">${esc(L.titleEn)}</span></span>
         <span aria-hidden="true">＋</span>
       </button>
       <div class="card-body" hidden>
         <p class="rule">${esc(L.ruleKo)}<span class="en">${esc(L.ruleEn)}</span></p>
         <ul class="exlist">${rows}</ul>
         <div class="card-actions">
           <button class="btn gold" type="button" data-play-lesson="${L.n}">Listen</button>
         </div>
       </div>`;
    box.appendChild(li);
  }
  box.addEventListener('click', (e) => {
    const head = e.target.closest('.card-head');
    if (head) {
      const body = head.nextElementSibling;
      const open = body.hidden;
      body.hidden = !open;
      head.setAttribute('aria-expanded', String(open));
      head.querySelector('span[aria-hidden]').textContent = open ? '－' : '＋';
      return;
    }
    const pb = e.target.closest('[data-play-lesson]');
    if (pb) {
      const L = state.lessons.find((x) => x.n === Number(pb.dataset.playLesson));
      if (L) playLesson(L);
    }
  });
}

function playLesson(L) {
  state.current = null;
  document.dispatchEvent(new CustomEvent('trackchange', { detail: { kind: 'lesson', n: null } }));
  $('#player').hidden = false;
  $('#pnum').textContent = 'L' + String(L.n).padStart(2, '0');
  $('#plevel').textContent = '받침';
  $('#pko').textContent = L.titleKo;
  $('#prom').textContent = L.titleEn;
  $('#pen').textContent = 'Sound lesson';
  $('#pbadge').hidden = true;
  ttsToken++;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  audioEl.pause();
  audioEl.src = L.audio;
  audioEl.playbackRate = 1;
  $('#list') && markRow(-1);
  const p = audioEl.play();
  if (p && p.catch) {
    p.catch(() => {
      // 녹음 전 → 규칙의 예시 단어를 하나씩 읽어 준다
      const ex = L.examples.map((e) => e.ko);
      speakSequence(ex);
    });
  }
}

function speakSequence(texts) {
  if (!('speechSynthesis' in window)) { toastFallback(); return; }
  const token = ++ttsToken;
  state.tts = true;
  $('#pbadge').hidden = false;
  $('#pbadge').textContent = 'sample voice';
  const say = (i) => {
    if (token !== ttsToken) return;
    if (i >= texts.length) { state.playing = false; $('#playicon').textContent = '▶'; return; }
    const u = new SpeechSynthesisUtterance(texts[i]);
    u.lang = 'ko-KR';
    u.rate = state.speed === 0.8 ? 0.72 : 0.9;
    u.onend = () => say(i + 1);
    u.onerror = () => say(i + 1);
    speechSynthesis.speak(u);
  };
  speechSynthesis.cancel();
  say(0);
}

function buildScenes() {
  const box = $('#scenes');
  for (const S of state.scenes) {
    const li = document.createElement('li');
    li.className = 'card';
    const ready = S.lines && S.lines.length > 0;
    li.innerHTML =
      `<button class="card-head" type="button" aria-expanded="false">
         <span class="card-no">S${String(S.n).padStart(2, '0')}</span>
         <span><span class="card-title">${esc(S.titleKo)}</span>
               <span class="card-sub">${esc(S.titleEn)} · ${esc(S.setting)}</span></span>
         <span aria-hidden="true">＋</span>
       </button>
       <div class="card-body" hidden>
         <p class="rule">Chapter ${String(S.chapter).padStart(2, '0')} · ${esc(S.level)} · ${S.lineTarget} lines
           <span class="en">Key expressions: ${S.keyExpressions.map(esc).join(' · ')}</span></p>
         ${ready
            ? '<button class="btn gold" type="button">Listen</button>'
            : `<p class="slot">Script slot — the ${S.lineTarget} lines for this scene are being written with the audio. Until the track is uploaded this button stays off.</p>
               <button class="btn" type="button" disabled>Listen (coming with the audio)</button>`}
       </div>`;
    box.appendChild(li);
  }
  box.addEventListener('click', (e) => {
    const head = e.target.closest('.card-head');
    if (!head) return;
    const body = head.nextElementSibling;
    const open = body.hidden;
    body.hidden = !open;
    head.setAttribute('aria-expanded', String(open));
    head.querySelector('span[aria-hidden]').textContent = open ? '－' : '＋';
  });
}

/* ── tabs ─────────────────────────────────────────────────── */
function setTab(name) {
  // Leaving a tab stops whatever is playing there: with Auto-next on, a track that kept
  // going would otherwise start the next one behind a panel the reader is no longer on.
  if (name !== state.activeTab) stopAll();
  state.activeTab = name;
  $$('.tab').forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle('is-on', on);
    t.setAttribute('aria-selected', String(on));
  });
  $('#panel-ex').hidden = name !== 'ex';
  $('#panel-ls').hidden = name !== 'ls';
  $('#panel-sc').hidden = name !== 'sc';
}

/* ── UI wiring ────────────────────────────────────────────── */
function wireUI() {
  $('#q').addEventListener('input', (e) => {
    state.q = e.target.value;
    applyFilter();
  });

  $$('.speed-btn').forEach((b) => {
    b.addEventListener('click', () => setSpeed(Number(b.dataset.speed)));
  });

  $('#play').addEventListener('click', () => {
    if (state.tts) { stopAll(); return; }
    if (!state.current) { playItem(state.items[0], { scroll: true }); return; }
    if (audioEl.paused) {
      const p = audioEl.play();
      if (p && p.catch) p.catch(() => { if (!state.tts && state.current) speakItem(state.current); });
    } else {
      audioEl.pause();
    }
  });
  $('#next').addEventListener('click', () => step(1));
  $('#prev').addEventListener('click', () => step(-1));
  $('#close').addEventListener('click', () => {
    stopAll();
    $('#player').hidden = true;
    markRow(-1);
  });
  $('#autoplay').addEventListener('click', (e) => {
    state.autoplay = !state.autoplay;
    e.currentTarget.classList.toggle('is-on', state.autoplay);
    e.currentTarget.setAttribute('aria-pressed', String(state.autoplay));
  });

  $('#seek').addEventListener('click', (e) => {
    const d = audioEl.duration;
    if (!d || !isFinite(d) || state.tts) return;
    const r = e.currentTarget.getBoundingClientRect();
    audioEl.currentTime = ((e.clientX - r.left) / r.width) * d;
  });

  $$('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));

  window.addEventListener('hashchange', openFromHash);
}

function setSpeed(v) {
  state.speed = v;
  $$('.speed-btn').forEach((b) => b.classList.toggle('is-on', Number(b.dataset.speed) === v));
  try { localStorage.setItem('kdk-speed', String(v)); } catch (e) { /* private mode */ }
  if (state.current && !state.tts) {
    const useSlowFile = v === 0.8 && state.current.slow;
    audioEl.playbackRate = useSlowFile ? 1 : v;
  }
  if (state.tts && state.current) speakItem(state.current);
}

/* ── deep link (#007 / #7) ────────────────────────────────── */
function openFromHash() {
  const raw = (location.hash || '').replace('#', '').trim();
  if (!raw) return;
  const n = Number(raw.replace(/[^0-9]/g, ''));
  if (!n) return;
  const it = state.items.find((x) => x.n === n);
  if (!it) return;
  setTab('ex');
  state.ch = 0;
  $$('.chip').forEach((c) => c.classList.toggle('is-on', c.dataset.ch === '0'));
  state.q = '';
  $('#q').value = '';
  applyFilter();
  playItem(it, { scroll: true, auto: false });
}

(function restoreSpeed() {
  try {
    const v = Number(localStorage.getItem('kdk-speed'));
    if (v === 0.8 || v === 1) state.speed = v;
  } catch (e) { /* ignore */ }
})();

boot();
