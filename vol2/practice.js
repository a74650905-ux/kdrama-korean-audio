/* K-Drama Korean · Free Audio — "Speak it back" in three steps
   Step 1 listen at 1.0× · Step 2 listen at 0.8× · Step 3 record your voice and compare.
   Recording uses the browser's MediaRecorder and exists only in this tab's memory:
   it is never uploaded and it disappears when the tab closes.
   The module only reads the player state app.js already keeps; it never replaces
   the existing play / next / speed behaviour.

   app.js announces every track change with a `trackchange` event on document
   ({detail:{kind:'item', n}} or {kind:'lesson'}). A take belongs to the line it was
   recorded on: when the player moves to another line, the take is dropped so that
   ▶ Native / ▶ Mine can never play a voice from a different sentence.
   Native and mine are two separate buttons the reader taps — nothing is started by
   the `ended` event, which iOS Safari would block outside a tap anyway. */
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
  const btnNative = $('#p-native');
  const btnMine = $('#p-playmine');
  const btnClear = $('#p-clear');
  const statusEl = $('#p-status');

  const REC_MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
  const MIC_BLOCKED = 'Microphone is blocked. Allow it for this page in your browser settings, then tap 3 again — the book audio still plays as before.';
  const MIC_NONE = 'This browser cannot record audio. You can still listen and say the line out loud.';
  const NO_LINE = 'Tap a line in the list first, then come back to 1 · 2 · 3.';
  const HINT_READY = 'Tap 1 to hear the line, 2 to hear it slowly, 3 to record your own voice.';
  const TAB_CLOSED = 'Practice speaking';
  const TAB_OPEN = 'Hide 1·2·3';

  let recorder = null;
  let chunks = [];
  let stream = null;
  let mineEl = null;
  let mineUrl = null;
  let tickTimer = null;
  let startedAt = 0;
  let takeSecs = 0;
  let takeFor = null;      // the line number the take belongs to (null when there is no take)
  let discard = false;     // a take that must not be kept (track changed / player closed mid-take)
  let nativeWatch = null;  // one-shot `ended` watcher for ▶ Native

  /* ── the player state app.js keeps (read-only here) ─────── */
  function appState() {
    try { return typeof state !== 'undefined' ? state : null; } catch (e) { return null; }
  }
  function currentItem() {
    const s = appState();
    return s && s.current ? s.current : null;
  }
  function currentN() {
    const it = currentItem();
    return it && typeof it.n === 'number' ? it.n : null;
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

  function promptStatus() {
    setStatus(currentItem() ? HINT_READY : NO_LINE, '');
  }

  function markStep(n) {
    stepBtns.forEach((b) => {
      if (Number(b.dataset.pstep) === 3) return;
      b.classList.toggle('is-on', Number(b.dataset.pstep) === n);
    });
  }

  /* the small line under "Record": your voice / 2s take / mic off · retry */
  function recordHint() {
    if (recordBtn.classList.contains('is-rec')) return; // the timer owns this line while recording
    const hint = recordBtn.querySelector('.pstep-s');
    if (mineUrl) hint.textContent = takeSecs + 's take';
    else if (recordBtn.classList.contains('is-blocked')) hint.textContent = 'mic off · retry';
    else hint.textContent = 'your voice';
  }

  function markBlocked() {
    recordBtn.classList.add('is-blocked');
    recordBtn.setAttribute('title', 'The microphone is blocked — tap to try again.');
    recordHint();
  }

  function unmarkBlocked() {
    recordBtn.classList.remove('is-blocked');
    recordBtn.removeAttribute('title');
  }

  /* Keep the page's own bottom padding in step with the player, so a wrapped
     Korean line, a two-line meaning or the open practice panel never covers
     the last row. The safe-area inset stays in the stylesheet (calc + env). */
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
    stopRecording();
    if (mineEl) { try { mineEl.pause(); } catch (e) { /* ignore */ } }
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
    if (typeof stopAll === 'function') stopAll();
    if (mineEl) { try { mineEl.pause(); } catch (e) { /* ignore */ } }
    clearNativeWatch();

    try {
      if (!stream || !stream.active) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
    } catch (err) {
      stream = null;
      markBlocked();
      if (!panel.hidden) setStatus(MIC_BLOCKED, 'warn');
      return;
    }

    if (panel.hidden || player.hidden || currentN() !== it.n) { releaseMic(); return; }
    clearTake(false);
    unmarkBlocked();
    chunks = [];
    discard = false;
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

    takeFor = it.n;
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

    const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    const type = (recorder && recorder.mimeType) || 'audio/webm';
    const blob = new Blob(chunks, { type });
    chunks = [];
    recorder = null;

    /* the player moved to another line, or was closed, while this take ran — let it go */
    const stale = discard || takeFor !== currentN();
    discard = false;
    if (stale) {
      if (statusEl.dataset.tone === 'rec') setStatus(panel.hidden ? '' : 'Take dropped — the player moved on.');
      recordHint();
      return;
    }

    takeSecs = secs;
    if (!blob.size) {
      recordHint();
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
    unmarkBlocked();
    recordHint();
    setStatus('Your take · ' + secsLabel(takeSecs) + '. Tap ▶ Native, then ▶ Mine, to hear them side by side.', 'ok');
  }

  /* ── ▶ Mine — tap only, never started by another track ending ── */
  function playMine() {
    if (!mineEl || !mineUrl) return;
    clearNativeWatch();
    if (typeof stopAll === 'function') stopAll();
    try { mineEl.currentTime = 0; } catch (e) { /* ignore */ }
    const p = mineEl.play();
    if (p && p.catch) p.catch(() => setStatus('Your take could not play in this browser — record once more.', 'warn'));
    setStatus('Your take — ' + secsLabel(takeSecs) + '.', 'ok');
  }

  /* ── ▶ Native — this line only, no auto-next while comparing ── */
  function clearNativeWatch() {
    if (!nativeWatch) return;
    if (audioEl) audioEl.removeEventListener('ended', nativeWatch);
    nativeWatch = null;
  }

  function playNative() {
    const it = currentItem();
    if (!it || typeof playItem !== 'function') return;
    clearNativeWatch();
    if (audioEl) {
      nativeWatch = () => {
        nativeWatch = null;
        setStatus('Tap ▶ Mine to hear your take right after.', '');
      };
      audioEl.addEventListener('ended', nativeWatch);
    }
    playItem(it, { once: true });
    markStep(1);
    setStatus('Native line — then tap ▶ Mine to hear your take.', '');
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
    takeFor = null;
    recordHint();
    if (announce) setStatus('Take cleared. Tap 3 to record again.', '');
  }

  function releaseMic() {
    if (stream) {
      stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) { /* ignore */ } });
      stream = null;
    }
  }

  /* ── is 1·2·3 available for what the player is playing? ──── */
  /* Expressions: yes. 받침 sound lessons are one full track, not a line to repeat,
     so the button is hidden and the panel closes instead of sitting there dead. */
  function setAvailable(on) {
    toggle.hidden = !on;
    if (on) return;
    if (!panel.hidden) setOpen(false);
    markStep(0);
  }

  /* ── open / close ───────────────────────────────────────── */
  function setOpen(open) {
    panel.hidden = !open;
    toggle.classList.toggle('is-on', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? TAB_OPEN : TAB_CLOSED;
    document.body.classList.toggle('practice-open', open);

    if (open) {
      if (!supportsRecording()) {
        recordBtn.disabled = true;
        recordBtn.setAttribute('aria-disabled', 'true');
        setStatus(MIC_NONE, 'warn');
      } else if (!statusEl.textContent) {
        promptStatus();
      }
    } else {
      if (recorder) discard = true;
      stopRecording();
      clearNativeWatch();
      releaseMic();
      markStep(0);
      recordHint();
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

  if (btnNative) btnNative.addEventListener('click', playNative);
  btnMine.addEventListener('click', playMine);
  btnClear.addEventListener('click', () => clearTake(true));

  /* app.js tells us when the player moved to another line (or to a lesson) */
  document.addEventListener('trackchange', (e) => {
    const d = (e && e.detail) || {};
    if (d.kind === 'lesson') { setAvailable(false); return; }
    setAvailable(true);

    const n = typeof d.n === 'number' ? d.n : null;
    if (recorder && recorder.state === 'recording' && n !== takeFor) {
      discard = true;
      stopRecording();
    }
    if (takeFor !== null && n !== takeFor) {
      clearNativeWatch();
      clearTake(false);
      markStep(0);
      if (!panel.hidden) promptStatus(); else setStatus('');
    }
  });

  /* closing the player, or moving to another tab, ends the take and frees the mic */
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#close')) {
      if (recorder) discard = true;
      stopRecording();
      clearNativeWatch();
      releaseMic();
      clearTake(false);
      setOpen(false);
    } else if (t.closest('.tab')) {
      if (recorder) discard = true;
      stopRecording();
      clearNativeWatch();
      releaseMic();
    }
  });

  /* a new track starting (row, next, auto-next) stops a take still in progress */
  if (audioEl) {
    audioEl.addEventListener('play', () => {
      if (recorder && recorder.state === 'recording' && takeFor !== currentN()) {
        discard = true;
        stopRecording();
      }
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
