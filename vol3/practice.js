/* K-Drama Korean · Free Audio — "Speak it back" in three steps
   Step 1 listen at 1.0× · Step 2 listen at 0.8× · Step 3 record your voice and compare.
   Recording uses the browser's MediaRecorder and exists only in this tab's memory:
   it is never uploaded and it disappears when the tab closes.
   The module only reads the player state app.js already keeps; it never replaces
   the existing play / next / speed behaviour. */
'use strict';

(function () {
  const $ = (sel, root = document) => root.querySelector(sel);

  const player = $('#player');
  const panel = $('#practice');
  const toggle = $('#practice-toggle');
  if (!player || !panel || !toggle) return;

  const audioEl = $('#audio');
  const recordBtn = panel.querySelector('[data-pstep="3"]');
  const stepBtns = Array.from(panel.querySelectorAll('[data-pstep]'));
  const mineBox = $('#p-mine');
  const btnMine = $('#p-playmine');
  const btnCompare = $('#p-compare');
  const btnClear = $('#p-clear');
  const statusEl = $('#p-status');

  const REC_MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
  const MIC_BLOCKED = 'Microphone is blocked. Allow it for this page in your browser settings — the book audio still plays as before.';
  const MIC_NONE = 'This browser cannot record audio. You can still listen and say the line out loud.';
  const NO_LINE = 'Tap any line in the list first, then come back to 1 · 2 · 3.';

  let recorder = null;
  let chunks = [];
  let stream = null;
  let mineEl = null;
  let mineUrl = null;
  let tickTimer = null;
  let startedAt = 0;
  let takeSecs = 0;
  let cmpReset = null;

  /* ── the player state app.js keeps (read-only here) ─────── */
  function appState() {
    try { return typeof state !== 'undefined' ? state : null; } catch (e) { return null; }
  }
  function currentItem() {
    const s = appState();
    return s && s.current ? s.current : null;
  }
  function supportsRecording() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }
  function secsLabel(n) {
    return n + (n === 1 ? ' second' : ' seconds');
  }

  /* ── small view helpers ─────────────────────────────────── */
  function setStatus(text, tone) {
    if (text) {
      statusEl.textContent = text;
      statusEl.hidden = false;
      statusEl.dataset.tone = tone || '';
    } else {
      statusEl.textContent = '';
      statusEl.hidden = true;
      statusEl.removeAttribute('data-tone');
    }
  }

  function markStep(n) {
    stepBtns.forEach((b) => {
      if (Number(b.dataset.pstep) === 3) return;
      b.classList.toggle('is-on', Number(b.dataset.pstep) === n);
    });
  }

  /* Keep the page's own bottom padding in step with the player, so a wrapped
     Korean line or the open practice panel never covers the last row.
     The safe-area inset stays in the stylesheet (calc + env). */
  function pad() {
    const open = document.body.classList.contains('practice-open');
    if (player.hidden && !open) {
      document.body.style.removeProperty('--player-pad');
      return;
    }
    const h = player.getBoundingClientRect().height || 0;
    if (!h) { document.body.style.removeProperty('--player-pad'); return; }
    document.body.style.setProperty('--player-pad', Math.ceil(h + (open ? 24 : 14)) + 'px');
  }

  /* ── step 1 & 2 — listen ────────────────────────────────── */
  function listen(speed) {
    const it = currentItem();
    if (!it) { setStatus(NO_LINE, 'warn'); return; }
    if (cmpReset) cmpReset(true);
    stopRecording();
    if (mineEl) mineEl.pause();
    if (typeof setSpeed === 'function') setSpeed(speed);
    if (typeof playItem === 'function') playItem(it);
    markStep(speed === 1 ? 1 : 2);
    setStatus(speed === 1
      ? 'Native speed — listen once for the rhythm, then tap 2.'
      : 'Slow speed — read along out loud, then tap 3 and record yourself.', '');
  }

  /* ── step 3 — record ────────────────────────────────────── */
  async function startRecording() {
    if (recorder) return;
    const it = currentItem();
    if (!it) { setStatus(NO_LINE, 'warn'); return; }
    if (!supportsRecording()) {
      recordBtn.disabled = true;
      recordBtn.setAttribute('aria-disabled', 'true');
      setStatus(MIC_NONE, 'warn');
      return;
    }
    if (cmpReset) cmpReset(true);
    if (typeof stopAll === 'function') stopAll();
    if (mineEl) { try { mineEl.pause(); } catch (e) { /* ignore */ } }

    try {
      if (!stream || !stream.active) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
    } catch (err) {
      stream = null;
      if (!panel.hidden) setStatus(MIC_BLOCKED, 'warn');
      return;
    }

    if (panel.hidden || player.hidden) { releaseMic(); return; }
    clearTake(false);
    chunks = [];
    try {
      const mime = REC_MIMES.find((t) => window.MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch (err) {
      recorder = null;
      setStatus(MIC_NONE, 'warn');
      return;
    }

    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = finishRecording;
    try {
      recorder.start();
    } catch (err) {
      recorder = null;
      setStatus(MIC_NONE, 'warn');
      return;
    }

    startedAt = Date.now();
    recordBtn.classList.add('is-rec');
    recordBtn.setAttribute('aria-pressed', 'true');
    recordBtn.querySelector('.pstep-t').textContent = 'Stop';
    recordBtn.querySelector('.pstep-s').textContent = '0:00';
    mineBox.hidden = true;
    markStep(3);
    setStatus('Recording — say the line, then tap Stop.', 'rec');
    tickTimer = setInterval(tickRecording, 200);
  }

  function tickRecording() {
    const secs = Math.floor((Date.now() - startedAt) / 1000);
    recordBtn.querySelector('.pstep-s').textContent = '0:' + String(Math.min(secs, 59)).padStart(2, '0');
    if (secs >= 30) stopRecording();
  }

  function stopRecording() {
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch (e) { /* ignore */ }
    }
  }

  function finishRecording() {
    clearInterval(tickTimer);
    tickTimer = null;
    recordBtn.classList.remove('is-rec');
    recordBtn.setAttribute('aria-pressed', 'false');
    recordBtn.querySelector('.pstep-t').textContent = 'Record';
    takeSecs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));

    const type = (recorder && recorder.mimeType) || 'audio/webm';
    const blob = new Blob(chunks, { type });
    chunks = [];
    recorder = null;

    /* the player was closed while this take was running — let it go */
    const onScreen = !panel.hidden && !player.hidden;
    if (!onScreen) {
      recordBtn.querySelector('.pstep-s').textContent = mineUrl ? takeSecs + 's' : 'your voice';
      if (statusEl.dataset.tone === 'rec') setStatus('');
      return;
    }
    recordBtn.querySelector('.pstep-s').textContent = takeSecs + 's';

    if (!blob.size) {
      recordBtn.querySelector('.pstep-s').textContent = 'your voice';
      setStatus('Nothing was recorded — check the microphone and try again.', 'warn');
      return;
    }
    if (mineUrl) URL.revokeObjectURL(mineUrl);
    mineUrl = URL.createObjectURL(blob);
    if (!mineEl) {
      mineEl = new Audio();
      mineEl.preload = 'auto';
    }
    mineEl.src = mineUrl;
    mineBox.hidden = false;
    recordBtn.classList.add('has-take');
    setStatus('Your voice · ' + secsLabel(takeSecs) + '. Play it, or compare native → mine.', 'ok');
  }

  function playMine() {
    if (!mineEl || !mineUrl) return;
    if (typeof stopAll === 'function') stopAll();
    try { mineEl.currentTime = 0; } catch (e) { /* ignore */ }
    const p = mineEl.play();
    if (p && p.catch) p.catch(() => setStatus('Your take could not play in this browser — record once more.', 'warn'));
    setStatus('Your voice — ' + secsLabel(takeSecs) + '.', 'ok');
  }

  function compare() {
    const it = currentItem();
    if (!it || !mineUrl || typeof playItem !== 'function') return;
    if (cmpReset) cmpReset(true);

    const s = appState();
    const prevAuto = s ? s.autoplay : null;
    const ap = $('#autoplay');
    if (s) s.autoplay = false;
    if (ap) { ap.classList.remove('is-on'); ap.setAttribute('aria-pressed', 'false'); }

    let safety = null;
    let finished = false;
    const finish = (silent) => {
      if (finished) return;
      finished = true;
      if (audioEl) audioEl.removeEventListener('ended', onEnded);
      clearTimeout(safety);
      cmpReset = null;
      if (s) s.autoplay = prevAuto;
      if (ap) { ap.classList.toggle('is-on', !!prevAuto); ap.setAttribute('aria-pressed', String(!!prevAuto)); }
      if (!silent) playMine();
    };
    const onEnded = () => finish(false);

    cmpReset = finish;
    if (mineEl) { try { mineEl.pause(); } catch (e) { /* ignore */ } }
    if (audioEl) audioEl.addEventListener('ended', onEnded);
    playItem(it);
    markStep(1);
    setStatus('Native line first — your voice follows on its own.', '');
    safety = setTimeout(() => finish(false), (s && s.tts) ? 7000 : 16000);
  }

  function clearTake(announce) {
    if (mineEl) {
      try { mineEl.pause(); } catch (e) { /* ignore */ }
      mineEl.removeAttribute('src');
      try { mineEl.load(); } catch (e) { /* ignore */ }
    }
    if (mineUrl) { URL.revokeObjectURL(mineUrl); mineUrl = null; }
    mineBox.hidden = true;
    recordBtn.classList.remove('has-take');
    takeSecs = 0;
    if (!recordBtn.classList.contains('is-rec')) {
      recordBtn.querySelector('.pstep-t').textContent = 'Record';
      recordBtn.querySelector('.pstep-s').textContent = 'your voice';
    }
    if (announce) setStatus('Cleared. Tap 3 to record again.', '');
  }

  function releaseMic() {
    if (stream) {
      stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) { /* ignore */ } });
      stream = null;
    }
  }

  /* ── open / close ───────────────────────────────────────── */
  function setOpen(open) {
    panel.hidden = !open;
    toggle.classList.toggle('is-on', open);
    toggle.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('practice-open', open);

    if (open) {
      if (!supportsRecording()) {
        recordBtn.disabled = true;
        recordBtn.setAttribute('aria-disabled', 'true');
        setStatus(MIC_NONE, 'warn');
      } else if (!statusEl.textContent) {
        setStatus(currentItem()
          ? 'Tap 1 to hear it, 2 to hear it slowly, 3 to record your own voice.'
          : NO_LINE, '');
      }
    } else {
      stopRecording();
      if (cmpReset) cmpReset(true);
      releaseMic();
      markStep(0);
      if (mineUrl) recordBtn.querySelector('.pstep-s').textContent = takeSecs + 's';
    }
    pad();
  }

  /* ── wiring ─────────────────────────────────────────────── */
  toggle.addEventListener('click', () => setOpen(panel.hidden));

  stepBtns.forEach((b) => {
    const n = Number(b.dataset.pstep);
    b.addEventListener('click', () => {
      if (n === 1) listen(1);
      else if (n === 2) listen(0.8);
      else if (recorder && recorder.state === 'recording') stopRecording();
      else startRecording();
    });
  });

  btnMine.addEventListener('click', playMine);
  btnCompare.addEventListener('click', compare);
  btnClear.addEventListener('click', () => clearTake(true));

  /* closing the player, or moving to another tab, ends the take and frees the mic */
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#close')) {
      stopRecording();
      if (cmpReset) cmpReset(true);
      releaseMic();
      clearTake(false);
      setOpen(false);
    } else if (t.closest('.tab')) {
      stopRecording();
      releaseMic();
    }
  });

  /* a new track starting (row, next, auto-next) stops a take still in progress */
  if (audioEl) {
    audioEl.addEventListener('play', () => {
      if (recorder && recorder.state === 'recording') stopRecording();
      pad();
    });
  }

  window.addEventListener('resize', pad);
  window.addEventListener('pagehide', () => {
    if (mineUrl) URL.revokeObjectURL(mineUrl);
    releaseMic();
  });
  if (window.ResizeObserver) {
    new ResizeObserver(() => pad()).observe(player);
  }
})();
