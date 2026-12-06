(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const el = {};
  [
    'fileInput', 'fileName', 'dropzone', 'video', 'stage', 'message',
    'btnPlay', 'btnBack', 'btnFwd', 'btnLoop', 'timeText', 'frameText', 'speed', 'btnMute', 'volume',
    'track', 'filmCanvas', 'shadeL', 'shadeR', 'rangeEdge', 'handleIn', 'handleOut', 'playhead',
    'tip', 'tipCanvas', 'tipTime',
    'inText', 'outText', 'btnSetIn', 'btnSetOut', 'selCount', 'btnReset',
    'fpsInput', 'btnDetect', 'fpsHint', 'stepInput', 'formatSel', 'btnExtract', 'extractLabel',
    'progress', 'progressBar', 'progressText', 'btnZip', 'btnClear',
    'grid', 'emptyResults', 'framesCount',
    'lightbox', 'lbImg', 'lbCaption', 'lbPrev', 'lbNext', 'lbSave', 'lbClose',
    'workers',
  ].forEach((id) => { el[id] = $(id); });

  const video = el.video;
  const FRAME_NUDGE = 0.25; // seek a quarter-frame into a frame so we never land on the previous one
  const STRIP_H = 64;

  const state = {
    url: null,
    name: 'video',
    ready: false,
    duration: 0,
    fps: 30,
    inT: 0,
    outT: 0,
    loop: false,
    tiles: [],
    tileW: 0,
    thumbToken: 0,
    drag: null,
    wasPlaying: false,
    frames: [],
    extracting: false,
    cancel: false,
    lbIndex: -1,
    raf: 0,
  };

  const needsVideo = [
    'btnPlay', 'btnBack', 'btnFwd', 'btnLoop', 'speed', 'btnMute', 'volume',
    'btnSetIn', 'btnSetOut', 'btnReset', 'fpsInput', 'btnDetect', 'stepInput', 'formatSel', 'btnExtract',
  ];

  /* ---------- Helpers ---------- */

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function fmt(t) {
    if (!isFinite(t) || t < 0) t = 0;
    const ms = Math.round(t * 1000);
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const r = ms % 1000;
    const core = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
    return h ? `${h}:${core}` : core;
  }

  const frameAt = (t) => Math.round(t * state.fps);
  const totalFrames = () => Math.max(1, Math.round(state.duration * state.fps));
  const frameTime = (f) => (f + FRAME_NUDGE) / state.fps;

  function showMessage(text) {
    el.message.textContent = text;
    el.message.hidden = !text;
  }

  function setReady(ready) {
    state.ready = ready;
    document.body.dataset.ready = String(ready);
    needsVideo.forEach((id) => { el[id].disabled = !ready; });
    if (!ready) el.btnExtract.disabled = true;
  }

  /* ---------- Hidden decoder videos ---------- */

  function makeWorker() {
    return new Promise((resolve, reject) => {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.addEventListener('loadeddata', () => resolve(v), { once: true });
      v.addEventListener('error', () => reject(new Error('Could not decode video')), { once: true });
      el.workers.appendChild(v);
      v.src = state.url;
    });
  }

  function disposeWorker(v) {
    if (!v) return;
    v.pause();
    v.removeAttribute('src');
    v.load();
    v.remove();
  }

  function seekTo(v, t) {
    return new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        v.removeEventListener('seeked', finish);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 4000);
      v.addEventListener('seeked', finish);
      v.currentTime = t;
    });
  }

  const nextPaint = () => new Promise((r) => requestAnimationFrame(() => r()));

  /* ---------- Loading a video ---------- */

  function loadFile(file) {
    if (!file) return;
    showMessage('');
    clearFrames();
    state.thumbToken++;
    setReady(false);
    if (state.url) URL.revokeObjectURL(state.url);
    state.url = URL.createObjectURL(file);
    state.name = file.name.replace(/\.[^.]+$/, '') || 'video';
    el.fileName.textContent = file.name;
    video.pause();
    video.src = state.url;
    video.load();
  }

  video.addEventListener('loadedmetadata', () => {
    if (!isFinite(video.duration) || !video.videoWidth) {
      showMessage('That file has no readable video. Try an MP4 (H.264) or WebM file.');
      return;
    }
    state.duration = video.duration;
    el.stage.style.setProperty('--aspect', String(video.videoWidth / video.videoHeight));
    state.inT = 0;
    state.outT = state.duration;
    el.fpsHint.textContent = '';
    setReady(true);
    updateUI();
    updateRange();
    buildFilmstrip();
    detectFps();
  });

  video.addEventListener('error', () => {
    setReady(false);
    showMessage("This browser can't play that file. Try an MP4 (H.264) or WebM video.");
  });

  el.fileInput.addEventListener('change', () => {
    loadFile(el.fileInput.files[0]);
    el.fileInput.value = '';
  });

  ['dragenter', 'dragover'].forEach((type) => {
    window.addEventListener(type, (e) => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      el.dropzone.classList.add('is-over');
    });
  });
  ['dragleave', 'drop'].forEach((type) => {
    window.addEventListener(type, () => el.dropzone.classList.remove('is-over'));
  });
  window.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    loadFile(e.dataTransfer.files[0]);
  });

  /* ---------- Transport ---------- */

  function togglePlay() {
    if (!state.ready) return;
    if (video.paused) {
      if (video.ended || video.currentTime >= state.outT - 0.05 || video.currentTime < state.inT) video.currentTime = state.inT;
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }

  function stepFrames(n) {
    if (!state.ready) return;
    video.pause();
    const f = clamp(frameAt(video.currentTime) + n, 0, totalFrames() - 1);
    video.currentTime = clamp(frameTime(f), 0, state.duration);
  }

  el.btnPlay.addEventListener('click', togglePlay);
  video.addEventListener('click', togglePlay);
  el.btnBack.addEventListener('click', () => stepFrames(-1));
  el.btnFwd.addEventListener('click', () => stepFrames(1));

  el.btnLoop.addEventListener('click', () => {
    state.loop = !state.loop;
    el.btnLoop.setAttribute('aria-pressed', String(state.loop));
  });

  el.speed.addEventListener('change', () => { video.playbackRate = parseFloat(el.speed.value); });

  el.btnMute.addEventListener('click', () => {
    video.muted = !video.muted;
    syncVolumeUI();
  });
  el.volume.addEventListener('input', () => {
    video.volume = parseFloat(el.volume.value);
    video.muted = video.volume === 0;
    syncVolumeUI();
  });
  function syncVolumeUI() {
    el.btnMute.classList.toggle('is-muted', video.muted || video.volume === 0);
    el.btnMute.title = video.muted ? 'Unmute' : 'Mute';
  }

  video.addEventListener('play', () => {
    document.body.dataset.playing = 'true';
    el.btnPlay.setAttribute('aria-label', 'Pause');
    cancelAnimationFrame(state.raf);
    state.raf = requestAnimationFrame(tick);
  });
  video.addEventListener('pause', () => {
    document.body.dataset.playing = 'false';
    el.btnPlay.setAttribute('aria-label', 'Play');
    updateUI();
  });
  video.addEventListener('ended', () => {
    if (state.loop) {
      video.currentTime = state.inT;
      video.play().catch(() => {});
    }
  });
  video.addEventListener('seeked', updateUI);
  video.addEventListener('timeupdate', updateUI);

  function tick() {
    if (state.loop && !video.paused && video.currentTime >= state.outT) {
      video.currentTime = state.inT;
    } else if (!video.paused && video.currentTime >= state.outT) {
      video.pause();
      return;
    }
    updateUI();
    if (!video.paused) state.raf = requestAnimationFrame(tick);
  }

  /* ---------- UI sync ---------- */

  function updateUI() {
    const d = state.duration || 1;
    const cur = video.currentTime || 0;
    el.playhead.style.left = `${(cur / d) * 100}%`;
    el.timeText.textContent = `${fmt(cur)} / ${fmt(state.duration)}`;
    el.frameText.textContent = `Frame ${frameAt(cur)}`;
  }

  function frameList() {
    if (!state.ready) return [];
    const step = Math.max(1, Math.floor(parseFloat(el.stepInput.value) || 1));
    const startF = clamp(frameAt(state.inT), 0, totalFrames() - 1);
    const endF = clamp(frameAt(state.outT), startF, totalFrames() - 1);
    const list = [];
    for (let f = startF; f <= endF; f += step) list.push(f);
    return list;
  }

  function updateRange() {
    const d = state.duration || 1;
    const a = (state.inT / d) * 100;
    const b = (state.outT / d) * 100;
    el.shadeL.style.width = `${a}%`;
    el.shadeR.style.width = `${100 - b}%`;
    el.rangeEdge.style.left = `${a}%`;
    el.rangeEdge.style.width = `${b - a}%`;
    el.handleIn.style.left = `${a}%`;
    el.handleOut.style.left = `${b}%`;
    el.inText.textContent = fmt(state.inT);
    el.outText.textContent = fmt(state.outT);
    updateSelection();
  }

  function updateSelection() {
    const n = frameList().length;
    el.selCount.textContent = `${n.toLocaleString()} frame${n === 1 ? '' : 's'} selected`;
    if (!state.extracting) el.btnExtract.disabled = !state.ready || n === 0;
  }

  el.fpsInput.addEventListener('input', () => {
    const v = parseFloat(el.fpsInput.value);
    if (v > 0) {
      state.fps = clamp(v, 1, 240);
      updateUI();
      updateRange();
    }
  });
  el.stepInput.addEventListener('input', updateSelection);

  el.btnSetIn.addEventListener('click', setIn);
  el.btnSetOut.addEventListener('click', setOut);
  function setIn() {
    if (!state.ready) return;
    state.inT = clamp(video.currentTime, 0, state.duration);
    if (state.outT <= state.inT) state.outT = state.duration;
    updateRange();
  }
  function setOut() {
    if (!state.ready) return;
    state.outT = clamp(video.currentTime, 0, state.duration);
    if (state.inT >= state.outT) state.inT = 0;
    updateRange();
  }
  el.btnReset.addEventListener('click', () => {
    state.inT = 0;
    state.outT = state.duration;
    updateRange();
  });

  /* ---------- Frame rate detection ---------- */

  const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120];

  async function detectFps() {
    const token = state.thumbToken;
    el.fpsHint.textContent = 'Detecting frame rate…';
    el.btnDetect.disabled = true;
    let worker;
    try {
      worker = await makeWorker();
      if (!('requestVideoFrameCallback' in worker)) throw new Error('unsupported');
      const times = await new Promise((resolve) => {
        const stamps = [];
        const finish = () => { worker.pause(); resolve(stamps); };
        const timer = setTimeout(finish, 3000);
        const cb = (_now, meta) => {
          stamps.push(meta.mediaTime);
          if (stamps.length >= 30) { clearTimeout(timer); finish(); return; }
          worker.requestVideoFrameCallback(cb);
        };
        worker.requestVideoFrameCallback(cb);
        worker.play().catch(() => { clearTimeout(timer); resolve([]); });
      });
      const diffs = [];
      for (let i = 1; i < times.length; i++) {
        const d = times[i] - times[i - 1];
        if (d > 0) diffs.push(d);
      }
      if (diffs.length < 4) throw new Error('not enough frames');
      diffs.sort((a, b) => a - b);
      const raw = 1 / diffs[Math.floor(diffs.length / 2)];
      const snapped = COMMON_FPS.find((c) => Math.abs(c - raw) < 0.6);
      const fps = snapped || Math.round(raw * 100) / 100;
      if (token === state.thumbToken || state.ready) {
        el.fpsInput.value = fps;
        state.fps = fps;
        el.fpsHint.textContent = `Detected ${fps} fps. Edit it if that looks wrong.`;
        updateUI();
        updateRange();
      }
    } catch (err) {
      el.fpsHint.textContent = 'Could not detect it, so check the value by hand.';
    } finally {
      disposeWorker(worker);
      el.btnDetect.disabled = !state.ready;
    }
  }
  el.btnDetect.addEventListener('click', detectFps);

  /* ---------- Filmstrip ---------- */

  async function buildFilmstrip() {
    const token = ++state.thumbToken;
    const cssW = Math.floor(el.track.clientWidth);
    if (!cssW || !state.ready) return;
    const dpr = window.devicePixelRatio || 1;
    const canvas = el.filmCanvas;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(STRIP_H * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#15171b';
    ctx.fillRect(0, 0, cssW, STRIP_H);

    const aspect = video.videoWidth / video.videoHeight || 16 / 9;
    const count = Math.max(1, Math.ceil(cssW / (STRIP_H * aspect)));
    const tileW = cssW / count;
    state.tiles = new Array(count).fill(null);
    state.tileW = tileW;

    let worker;
    try {
      worker = await makeWorker();
      const thumbW = 160;
      const thumbH = Math.max(1, Math.round(thumbW / aspect));
      for (let i = 0; i < count; i++) {
        if (token !== state.thumbToken) break;
        const t = clamp(((i + 0.5) / count) * state.duration, 0, Math.max(0, state.duration - 0.05));
        await seekTo(worker, t);
        if (token !== state.thumbToken) break;
        const c = document.createElement('canvas');
        c.width = thumbW;
        c.height = thumbH;
        c.getContext('2d').drawImage(worker, 0, 0, thumbW, thumbH);
        state.tiles[i] = c;
        ctx.drawImage(c, i * tileW, 0, tileW + 0.5, STRIP_H);
      }
    } catch (err) {
      /* thumbnails are optional; the scrub bar still works without them */
    } finally {
      disposeWorker(worker);
    }
  }

  let resizeTimer = 0;
  let lastTrackW = 0;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const w = Math.floor(el.track.clientWidth);
      if (state.ready && w !== lastTrackW) {
        lastTrackW = w;
        buildFilmstrip();
      }
      lastTrackW = w;
    }, 250);
  }).observe(el.track);

  /* ---------- Scrubbing, range handles and hover preview ---------- */

  const timeFromEvent = (e) => {
    const rect = el.track.getBoundingClientRect();
    return clamp((e.clientX - rect.left) / rect.width, 0, 1) * state.duration;
  };

  el.track.addEventListener('pointerdown', (e) => {
    if (!state.ready) return;
    const handle = e.target.closest('.handle');
    if (handle) {
      state.drag = handle.dataset.handle;
    } else {
      state.drag = 'scrub';
      state.wasPlaying = !video.paused;
      video.pause();
      video.currentTime = timeFromEvent(e);
    }
    el.track.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  el.track.addEventListener('pointermove', (e) => {
    if (!state.ready) return;
    const t = timeFromEvent(e);
    showTip(e, t);
    if (!state.drag) return;
    const gap = 1 / state.fps;
    if (state.drag === 'scrub') {
      video.currentTime = t;
    } else if (state.drag === 'in') {
      state.inT = clamp(t, 0, Math.max(0, state.outT - gap));
      video.currentTime = state.inT;
      updateRange();
    } else if (state.drag === 'out') {
      state.outT = clamp(t, Math.min(state.duration, state.inT + gap), state.duration);
      video.currentTime = Math.min(state.outT, state.duration - 0.001);
      updateRange();
    }
  });

  function endDrag(e) {
    if (!state.drag) return;
    const was = state.drag;
    state.drag = null;
    if (el.track.hasPointerCapture(e.pointerId)) el.track.releasePointerCapture(e.pointerId);
    if (was === 'scrub' && state.wasPlaying) video.play().catch(() => {});
  }
  el.track.addEventListener('pointerup', endDrag);
  el.track.addEventListener('pointercancel', endDrag);
  el.track.addEventListener('pointerleave', () => { if (!state.drag) el.tip.hidden = true; });

  function showTip(e, t) {
    const rect = el.track.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 0, rect.width);
    const idx = clamp(Math.floor(x / (state.tileW || 1)), 0, state.tiles.length - 1);
    const tile = state.tiles[idx];
    if (!tile) { el.tip.hidden = true; return; }
    const c = el.tipCanvas;
    if (c.width !== tile.width || c.height !== tile.height) {
      c.width = tile.width;
      c.height = tile.height;
    }
    c.getContext('2d').drawImage(tile, 0, 0);
    el.tipTime.textContent = `${fmt(t)} · frame ${frameAt(t)}`;
    el.tip.hidden = false;
    const half = el.tip.offsetWidth / 2;
    const left = clamp(x, half - 22, rect.width - half + 22);
    el.tip.style.left = `${left}px`;
  }

  /* ---------- Extraction ---------- */

  const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
  const EXT = { png: 'png', jpeg: 'jpg', webp: 'webp' };

  el.btnExtract.addEventListener('click', () => {
    if (state.extracting) { state.cancel = true; return; }
    extractFrames();
  });

  function setExtracting(on) {
    state.extracting = on;
    el.btnExtract.classList.toggle('is-cancel', on);
    el.extractLabel.textContent = on ? 'Cancel' : 'Extract frames';
    el.btnExtract.disabled = false;
    ['btnSetIn', 'btnSetOut', 'btnReset', 'fpsInput', 'stepInput', 'formatSel', 'btnDetect'].forEach((id) => {
      el[id].disabled = on || !state.ready;
    });
    if (!on) updateSelection();
  }

  async function extractFrames() {
    const list = frameList();
    if (!list.length) return;
    if (list.length > 400 && !confirm(`This will extract ${list.length.toLocaleString()} images and keep them in memory. Continue?`)) return;

    clearFrames();
    state.cancel = false;
    setExtracting(true);
    video.pause();

    const format = el.formatSel.value;
    const pad = String(totalFrames()).length;
    el.progress.hidden = false;
    setProgress(0, list.length);

    let worker;
    try {
      worker = await makeWorker();
      const w = video.videoWidth;
      const h = video.videoHeight;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');

      for (let n = 0; n < list.length; n++) {
        if (state.cancel) break;
        const f = list[n];
        await seekTo(worker, clamp(frameTime(f), 0, Math.max(0, state.duration - 0.001)));
        await nextPaint();
        ctx.drawImage(worker, 0, 0, w, h);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, MIME[format], 0.92));
        if (!blob) throw new Error('Could not encode image');
        addFrame({
          frame: f,
          time: f / state.fps,
          blob,
          url: URL.createObjectURL(blob),
          name: `${state.name}_frame_${String(f).padStart(pad, '0')}.${EXT[format]}`,
        });
        setProgress(n + 1, list.length);
      }
      const done = state.frames.length;
      el.progressText.textContent = state.cancel
        ? `Cancelled after ${done} of ${list.length} frames`
        : `Done: ${done} frame${done === 1 ? '' : 's'} extracted`;
    } catch (err) {
      el.progressText.textContent = 'Extraction stopped: ' + (err.message || 'unknown error');
    } finally {
      disposeWorker(worker);
      setExtracting(false);
    }
  }

  function setProgress(n, total) {
    el.progressBar.style.width = `${(n / total) * 100}%`;
    el.progressText.textContent = `Extracting ${n} of ${total}`;
  }

  /* ---------- Results gallery ---------- */

  const SVG_DL = '<svg class="icon"><use href="#i-download"/></svg>';

  function addFrame(fr) {
    const index = state.frames.push(fr) - 1;
    const fig = document.createElement('figure');
    fig.className = 'frame';
    fig.innerHTML =
      `<button class="frame-open" data-index="${index}" aria-label="View frame ${fr.frame}">` +
      `<img alt="Frame ${fr.frame}" src="${fr.url}"></button>` +
      `<figcaption><span>Frame ${fr.frame} · ${fmt(fr.time)}</span>` +
      `<a class="frame-save" href="${fr.url}" download="${fr.name}" title="Save image" aria-label="Save frame ${fr.frame}">${SVG_DL}</a>` +
      `</figcaption>`;
    el.grid.appendChild(fig);
    el.emptyResults.hidden = true;
    el.framesCount.textContent = `(${state.frames.length})`;
    el.btnZip.disabled = false;
    el.btnClear.disabled = false;
  }

  function clearFrames() {
    closeLightbox();
    state.frames.forEach((f) => URL.revokeObjectURL(f.url));
    state.frames = [];
    el.grid.innerHTML = '';
    el.emptyResults.hidden = false;
    el.framesCount.textContent = '';
    el.progress.hidden = true;
    el.btnZip.disabled = true;
    el.btnClear.disabled = true;
  }
  el.btnClear.addEventListener('click', clearFrames);

  el.grid.addEventListener('click', (e) => {
    const btn = e.target.closest('.frame-open');
    if (btn) openLightbox(parseInt(btn.dataset.index, 10));
  });

  /* ---------- Lightbox ---------- */

  function openLightbox(i) {
    if (i < 0 || i >= state.frames.length) return;
    state.lbIndex = i;
    const fr = state.frames[i];
    el.lbImg.src = fr.url;
    el.lbImg.alt = `Frame ${fr.frame}`;
    el.lbCaption.textContent = `Frame ${fr.frame} · ${fmt(fr.time)} · ${i + 1} of ${state.frames.length}`;
    el.lbSave.href = fr.url;
    el.lbSave.download = fr.name;
    el.lbPrev.disabled = i === 0;
    el.lbNext.disabled = i === state.frames.length - 1;
    el.lightbox.hidden = false;
  }
  function closeLightbox() {
    state.lbIndex = -1;
    el.lightbox.hidden = true;
  }
  el.lbClose.addEventListener('click', closeLightbox);
  el.lbPrev.addEventListener('click', () => openLightbox(state.lbIndex - 1));
  el.lbNext.addEventListener('click', () => openLightbox(state.lbIndex + 1));
  el.lightbox.addEventListener('click', (e) => { if (e.target === el.lightbox) closeLightbox(); });

  /* ---------- ZIP download (no libraries, uncompressed) ---------- */

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  async function buildZip(files) {
    const enc = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();

    for (const f of files) {
      const name = enc.encode(f.name);
      const data = new Uint8Array(await f.blob.arrayBuffer());
      const crc = crc32(data);

      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true);
      lh.setUint16(6, 0x0800, true);
      lh.setUint16(8, 0, true);
      lh.setUint16(10, dosTime, true);
      lh.setUint16(12, dosDate, true);
      lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true);
      lh.setUint32(22, data.length, true);
      lh.setUint16(26, name.length, true);
      lh.setUint16(28, 0, true);
      chunks.push(lh.buffer, name, data);

      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true);
      ch.setUint16(4, 20, true);
      ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true);
      ch.setUint16(12, dosTime, true);
      ch.setUint16(14, dosDate, true);
      ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true);
      ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true);
      ch.setUint16(30, 0, true);
      ch.setUint16(32, 0, true);
      ch.setUint16(34, 0, true);
      ch.setUint16(36, 0, true);
      ch.setUint32(38, 0, true);
      ch.setUint32(42, offset, true);
      central.push(ch.buffer, name);

      offset += 30 + name.length + data.length;
    }

    let cdSize = 0;
    central.forEach((c) => { cdSize += c.byteLength; });

    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(4, 0, true);
    end.setUint16(6, 0, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    end.setUint16(20, 0, true);

    return new Blob([...chunks, ...central, end.buffer], { type: 'application/zip' });
  }

  el.btnZip.addEventListener('click', async () => {
    if (!state.frames.length) return;
    const label = el.btnZip.innerHTML;
    el.btnZip.disabled = true;
    el.btnZip.textContent = 'Zipping…';
    try {
      const blob = await buildZip(state.frames);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${state.name}_frames.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } finally {
      el.btnZip.innerHTML = label;
      el.btnZip.disabled = false;
    }
  });

  /* ---------- Keyboard shortcuts ---------- */

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target.tagName || '').toLowerCase();

    if (!el.lightbox.hidden) {
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') openLightbox(state.lbIndex - 1);
      else if (e.key === 'ArrowRight') openLightbox(state.lbIndex + 1);
      else return;
      e.preventDefault();
      return;
    }

    if (['input', 'select', 'textarea'].includes(tag) || !state.ready) return;
    if (e.key === ' ' && tag === 'button') return; // let a focused button handle Space itself

    switch (e.key) {
      case ' ': togglePlay(); break;
      case 'ArrowLeft': stepFrames(e.shiftKey ? -10 : -1); break;
      case 'ArrowRight': stepFrames(e.shiftKey ? 10 : 1); break;
      case 'i': case 'I': setIn(); break;
      case 'o': case 'O': setOut(); break;
      case 'l': case 'L': el.btnLoop.click(); break;
      default: return;
    }
    e.preventDefault();
  });

  /* ---------- Init ---------- */

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  syncVolumeUI();
  setReady(false);
  el.btnClear.disabled = true;
  el.btnZip.disabled = true;
})();
