'use strict';
/* Controles do player: comunicação com o mpv via processo principal */
(function () {
  for (const proto of [Element.prototype, DocumentFragment.prototype]) {
    for (const m of ['append', 'prepend', 'replaceChildren']) {
      const orig = proto[m];
      proto[m] = function (...nodes) { return orig.apply(this, nodes.filter((n) => n != null && n !== false)); };
    }
  }
  const P = window.player;
  const $ = (id) => document.getElementById(id);
  const S = {}; // propriedades do mpv
  let info = null; // dados do título/episódios/vídeo
  let video = null; // ajustes de imagem atuais
  let prefs = { screen: { mode: 'auto', zoom: 0, posY: 0, aspect: 'auto' }, sub: {}, fx: {}, bars: null, ai: null };
  let lastSub = null; // última legenda usada, para o liga/desliga
  let hideTimer = null;
  let seeking = false;
  let seekPreview = null;
  let endTimer = null;
  let win = { fullscreen: false, maximized: false };

  const ICON = {
    play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15a1 1 0 0 0 1.52.85l12.2-7.5a1 1 0 0 0 0-1.7L8.52 3.65A1 1 0 0 0 7 4.5Z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
    vol: '<svg viewBox="0 0 24 24"><path d="M3 9h4l5-4v14l-5-4H3V9Zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4ZM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6Z"/></svg>',
    volLow: '<svg viewBox="0 0 24 24"><path d="M3 9h4l5-4v14l-5-4H3V9Zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4Z"/></svg>',
    mute: '<svg viewBox="0 0 24 24"><path d="M3 9h4l5-4v14l-5-4H3V9Zm13.6.2 1.4-1.4 2.2 2.2 2.2-2.2 1.4 1.4-2.2 2.2 2.2 2.2-1.4 1.4-2.2-2.2-2.2 2.2-1.4-1.4 2.2-2.2-2.2-2.2Z"/></svg>',
    fs: '<svg viewBox="0 0 24 24"><path d="M4 4h6v2H6v4H4V4Zm10 0h6v6h-2V6h-4V4ZM4 14h2v4h4v2H4v-6Zm14 0h2v6h-6v-2h4v-4Z"/></svg>',
    fsExit: '<svg viewBox="0 0 24 24"><path d="M8 4h2v6H4V8h4V4Zm6 0h2v4h4v2h-6V4ZM4 14h6v6H8v-4H4v-2Zm10 0h6v2h-4v4h-2v-6Z"/></svg>',
    check: '<svg viewBox="0 0 24 24" class="ck"><path d="m9.5 16.2-4.2-4.2-1.4 1.4 5.6 5.6 11-11-1.4-1.4-9.6 9.6Z"/></svg>',
    fwd: '<svg viewBox="0 0 24 24"><path d="m8.6 19.4 7.4-7.4-7.4-7.4L10 3.2 18.8 12 10 20.8l-1.4-1.4Z"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z"/></svg>',
    chev: '<svg viewBox="0 0 24 24" class="chev"><path d="m8.6 19.4 7.4-7.4-7.4-7.4L10 3.2 18.8 12 10 20.8l-1.4-1.4Z"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M15.4 4.6 8 12l7.4 7.4-1.4 1.4L5.2 12 14 3.2l1.4 1.4Z"/></svg>',
  };

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return e;
  }
  function b64url(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  const remoteImg = (u) => (u ? `chimp-img://r/${b64url(u)}` : null);
  const thumbImg = (p) => (p ? `chimp-img://t/${b64url(p)}?p=22` : null);
  function fmt(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  const cmd = (c) => P.cmd(c).catch(() => {});

  // ---------- visibilidade dos controles ----------
  function showUI(stay) {
    document.body.classList.remove('hide-ui');
    document.body.classList.add('show-ui');
    clearTimeout(hideTimer);
    if (!stay) hideTimer = setTimeout(maybeHide, 2800);
  }
  function maybeHide() {
    if (S.pause || isOpen() || seeking || document.querySelector('#dock:hover, #top:hover')) { hideTimer = setTimeout(maybeHide, 1500); return; }
    document.body.classList.add('hide-ui');
    document.body.classList.remove('show-ui');
  }
  let lastMove = 0;
  document.addEventListener('mousemove', (e) => {
    if (Math.abs(e.movementX) + Math.abs(e.movementY) < 2 && Date.now() - lastMove < 1000) return;
    lastMove = Date.now();
    showUI();
  });
  document.addEventListener('mouseleave', () => { clearTimeout(hideTimer); hideTimer = setTimeout(maybeHide, 600); });

  function toast(text, level = 'info', ms = 4200, actions) {
    const t = el('div', { class: `toast ${level}` }, el('span', null, text), actions ? el('span', { class: 'ta' }, actions) : null);
    $('toasts').append(t);
    while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
    setTimeout(() => { t.classList.add('bye'); setTimeout(() => t.remove(), 300); }, ms);
    return t;
  }
  function flash(html) {
    const f = $('flash');
    f.innerHTML = html;
    f.classList.remove('go'); void f.offsetWidth; f.classList.add('go');
  }

  // Aviso curto no alto (volume, encaixe, velocidade)
  let hudT = null;
  function hud(text, frac) {
    const h = $('hud');
    h.replaceChildren(el('div', null, text), frac != null ? el('div', { class: 'bar' }, el('i', { style: `width:${Math.min(1, frac) * 100}%` })) : null);
    h.classList.add('go');
    clearTimeout(hudT);
    hudT = setTimeout(() => h.classList.remove('go'), 1100);
  }

  // ---------- atualização da interface ----------
  function renderPlay() {
    $('btn-play').innerHTML = S.pause ? ICON.play : ICON.pause;
  }
  function renderVolume() {
    const v = Math.round(S.volume ?? 100);
    $('btn-mute').innerHTML = S.mute || v === 0 ? ICON.mute : v < 50 ? ICON.volLow : ICON.vol;
    if (!$('vol').matches(':active')) $('vol').value = v;
    fill($('vol'));
    $('vol-n').textContent = String(v);
  }
  let showLeft = localStorage.getItem('tempo') !== 'total';
  $('t-dur').addEventListener('click', () => { showLeft = !showLeft; localStorage.setItem('tempo', showLeft ? 'resta' : 'total'); renderTime(); });
  function renderTime() {
    const pos = seeking && seekPreview != null ? seekPreview : (S['time-pos'] || 0);
    const dur = S.duration || 0;
    $('t-cur').textContent = fmt(pos);
    $('t-dur').textContent = !dur ? '--:--' : showLeft ? `−${fmt(dur - pos)}` : fmt(dur);
    const pct = dur ? Math.min(100, (pos / dur) * 100) : 0;
    $('seek-played').style.width = `${pct}%`;
    $('seek-thumb').style.left = `${pct}%`;
    // Botão "próximo episódio" perto do fim
    const remaining = dur - (S['time-pos'] || 0);
    $('skip-next').hidden = !(info && info.hasNext && dur > 300 && remaining > 0 && remaining < 45 && !$('endcard').innerHTML);
  }
  function renderBuffer() {
    const cache = S['demuxer-cache-state'];
    const box = $('seek-buffer');
    box.innerHTML = '';
    const dur = S.duration;
    if (!cache || !dur || !cache['seekable-ranges']) return;
    for (const r of cache['seekable-ranges']) {
      const a = Math.max(0, r.start / dur), b = Math.min(1, r.end / dur);
      box.append(el('i', { style: `left:${a * 100}%;width:${Math.max(0, b - a) * 100}%` }));
    }
  }
  function renderChapters() {
    const box = $('seek-chapters');
    box.innerHTML = '';
    const dur = S.duration;
    if (!dur || !Array.isArray(S['chapter-list'])) return;
    for (const c of S['chapter-list']) if (c.time > 1) box.append(el('i', { style: `left:${(c.time / dur) * 100}%` }));
  }
  function renderLoading() {
    const busy = S['paused-for-cache'] || (S['idle-active'] === false && S['time-pos'] == null && !S.pause) || (S.seeking && !S.pause);
    $('buffer').hidden = !busy;
    if (S['paused-for-cache'] && S['demuxer-cache-state']) {
      const c = S['demuxer-cache-state'];
      $('buffer-text').textContent = c['cache-duration'] != null ? `Carregando… ${Math.round(c['cache-duration'])}s em memória` : 'Carregando…';
    } else $('buffer-text').textContent = 'Carregando…';
  }
  function renderBadges() {
    const b = $('badges');
    b.innerHTML = '';
    const vp = S['video-params'];
    if (vp && vp.h) {
      const src = S['video-dec-params'] || vp;
      const w = src.w || 0, hh = src.h || 0;
      // Filme 2,35:1 em 1080p tem 1920×800: conta a largura também.
      const q = Math.max(hh, Math.round((w * 9) / 16));
      b.append(el('span', { class: 'badge' }, q >= 2000 ? '4K' : q >= 1400 ? '1440p' : q >= 1000 ? '1080p' : q >= 700 ? '720p' : `${hh}p`));
      if (vp.gamma === 'pq' || vp.gamma === 'hlg') b.append(el('span', { class: 'badge' }, 'HDR'));
    }
    if (video) {
      if (video.upscaler === 'rtx') b.append(el('span', { class: 'badge' }, 'RTX'));
      if (video.upscaler.startsWith('anime4k')) b.append(el('span', { class: 'badge' }, 'Anime4K'));
      const live = video.motion === 'rife' && prefs.ai;
      $('fps-n').textContent = live ? String(prefs.ai.fps) : 'FPS';
      document.querySelector('.cbtn.fps').classList.toggle('live', !!live);
    }
  }
  function renderFsButton() {
    $('btn-fs').innerHTML = win.fullscreen ? ICON.fsExit : ICON.fs;
    document.body.classList.toggle('fullscreen', !!win.fullscreen);
    document.body.classList.toggle('maximized', !!win.maximized);
  }
  function renderInfo() {
    if (!info || !info.current) return;
    $('t-title').textContent = info.current.title || '';
    $('t-sub').textContent = info.current.subtitle || '';
    document.title = info.current.title || 'Chimpanzé Player';
    $('btn-next').hidden = !info.hasNext;
    $('btn-prev').hidden = !info.hasPrev;
    $('rew-n').textContent = String(info.skipSeconds);
    $('fwd-n').textContent = String(info.skipSeconds);
    $('btn-rew').title = `Voltar ${info.skipSeconds}s (←)`;
    $('btn-fwd').title = `Avançar ${info.skipSeconds}s (→)`;
  }

  // ---------- eventos vindos do processo principal ----------
  P.on('player:prop', ({ name, value }) => {
    S[name] = value;
    switch (name) {
      case 'pause': renderPlay(); if (value) showUI(true); else showUI(); renderLoading(); break;
      case 'time-pos': case 'duration': renderTime(); if (name === 'duration') renderChapters(); renderLoading(); break;
      case 'volume': case 'mute': renderVolume(); break;
      case 'demuxer-cache-state': renderBuffer(); renderLoading(); break;
      case 'paused-for-cache': case 'seeking': case 'idle-active': renderLoading(); break;
      case 'chapter-list': renderChapters(); break;
      case 'video-params': case 'hwdec-current': renderBadges(); break;
      case 'sid': if (typeof value === 'number') lastSub = value; refreshSoon(); break;
      case 'speed': case 'track-list': case 'aid': case 'secondary-sid': case 'sub-delay': case 'audio-delay': case 'audio-device': case 'container-fps': refreshSoon(); break;
      default: break;
    }
    if (!$('stats').hidden) renderStats();
  });
  P.on('player:info', (d) => {
    info = d;
    video = d.video;
    if (d.prefs) prefs = d.prefs;
    if (d.ui) { document.documentElement.dataset.accent = d.ui.accent || 'ambar'; }
    renderInfo();
    renderBadges();
    hideEnd();
    if (d.resumeFrom > 0) {
      toast(`Retomando de ${fmt(d.resumeFrom)}`, 'info', 6000, el('button', { class: 'pbtn', onclick: () => cmd({ type: 'seek-abs', sec: 0 }) }, 'Do início'));
    }
    refreshSoon();
  });
  P.on('player:prefs', (p) => { if (p.accent) document.documentElement.dataset.accent = p.accent; if (holding) { dirty = true; prefs = { ...p, screen: prefs.screen, sub: prefs.sub }; } else prefs = p; renderBadges(); refreshSoon(); });
  P.on('player:video', (v) => { video = v; renderBadges(); refreshSoon(); });
  let tuneState = {};
  P.on('player:tune', (t) => { tuneState = (t && t.tune) || {}; refreshSoon(); });
  P.on('player:toast', (t) => toast(t.text, t.level, t.level === 'error' ? 9000 : 5000));
  P.on('player:window', (w) => { win = w; renderFsButton(); });
  P.on('player:loaded', () => { hideEnd(); showUI(); });
  P.on('player:ended', (d) => showEnd(d));

  // ---------- fim do vídeo / próximo episódio ----------
  function hideEnd() { clearInterval(endTimer); $('endcard').hidden = true; $('endcard').innerHTML = ''; }
  function showEnd(d) {
    hideEnd();
    const box = $('endcard');
    if (d.next) {
      const img = d.next.still ? remoteImg(d.next.still) : thumbImg(d.next.path);
      const count = el('div', { class: 'count' });
      const card = el('div', { class: 'ec' },
        el('div', { class: 'img' }, img ? el('img', { src: img, onerror: (e) => e.target.remove() }) : null, count),
        el('div', { class: 'bd' },
          el('div', { class: 'k' }, d.autoNext ? 'Próximo episódio em instantes' : 'Próximo episódio'),
          el('div', { class: 't' }, `T${d.next.season}:E${d.next.episode}${d.next.title ? ' · ' + d.next.title : ''}`),
          el('div', { class: 'bt' },
            el('button', { class: 'pbtn primary', onclick: () => { hideEnd(); cmd({ type: 'next' }); } }, 'Assistir agora'),
            el('button', { class: 'pbtn', onclick: () => { hideEnd(); } }, 'Cancelar'),
            el('button', { class: 'pbtn', onclick: () => cmd({ type: 'close' }) }, 'Sair'))));
      box.append(card);
      box.hidden = false;
      showUI(true);
      if (d.autoNext) {
        const total = 8000; const start = Date.now();
        endTimer = setInterval(() => {
          const p = Math.min(1, (Date.now() - start) / total);
          count.style.width = `${p * 100}%`;
          if (p >= 1) { clearInterval(endTimer); hideEnd(); cmd({ type: 'next' }); }
        }, 50);
      }
    } else {
      box.append(el('div', { class: 'ec' }, el('div', { class: 'bd' },
        el('div', { class: 'k' }, 'Fim'),
        el('div', { class: 't' }, info && info.current ? info.current.title : ''),
        el('div', { class: 'bt' },
          el('button', { class: 'pbtn primary', onclick: () => cmd({ type: 'close' }) }, 'Voltar à biblioteca'),
          el('button', { class: 'pbtn', onclick: () => { hideEnd(); cmd({ type: 'restart' }); cmd({ type: 'set-pause', value: false }); } }, 'Assistir de novo')))));
      box.hidden = false;
      showUI(true);
    }
  }

  // ---------- barra de progresso ----------
  const seekEl = $('seek');
  function posFromEvent(e) {
    const r = $('seek-track').getBoundingClientRect();
    const x = Math.min(Math.max(0, e.clientX - r.left), r.width);
    return { frac: r.width ? x / r.width : 0, x };
  }
  seekEl.addEventListener('mousemove', (e) => {
    const { frac, x } = posFromEvent(e);
    const tip = $('seek-tip');
    const t = frac * (S.duration || 0);
    let label = fmt(t);
    if (Array.isArray(S['chapter-list'])) {
      const ch = [...S['chapter-list']].reverse().find((c) => c.time <= t);
      if (ch && ch.title) label += ` · ${ch.title}`;
    }
    tip.textContent = label;
    const r = $('seek-track').getBoundingClientRect();
    tip.style.left = `${Math.min(Math.max(x, 30), r.width - 30)}px`;
    if (seeking) { seekPreview = t; renderTime(); }
  });
  seekEl.addEventListener('pointerdown', (e) => {
    if (!S.duration) return;
    seeking = true;
    seekEl.classList.add('drag');
    seekEl.setPointerCapture(e.pointerId);
    seekPreview = posFromEvent(e).frac * S.duration;
    renderTime();
  });
  seekEl.addEventListener('pointermove', (e) => {
    if (!seeking) return;
    seekPreview = posFromEvent(e).frac * S.duration;
    renderTime();
  });
  seekEl.addEventListener('pointerup', (e) => {
    if (!seeking) return;
    seeking = false;
    seekEl.classList.remove('drag');
    const t = posFromEvent(e).frac * S.duration;
    seekPreview = null;
    hideEnd();
    cmd({ type: 'seek-abs', sec: t });
  });

  // ---------- botões ----------
  const skip = () => (info ? info.skipSeconds : 10);
  $('btn-play').addEventListener('click', () => { cmd({ type: 'toggle-pause' }); flash(S.pause ? ICON.play : ICON.pause); });
  $('btn-rew').addEventListener('click', () => { cmd({ type: 'seek-rel', sec: -skip() }); flash(`<span class="lbl">−${skip()}s</span>`); });
  $('btn-fwd').addEventListener('click', () => { cmd({ type: 'seek-rel', sec: skip() }); flash(`<span class="lbl">+${skip()}s</span>`); });
  $('btn-mute').addEventListener('click', () => cmd({ type: 'toggle-mute' }));
  $('vol').addEventListener('input', (e) => { cmd({ type: 'set-volume', value: Number(e.target.value) }); $('vol-n').textContent = e.target.value; fill(e.target); });
  $('vol').addEventListener('change', (e) => e.target.blur());
  $('btn-fs').addEventListener('click', () => cmd({ type: 'fullscreen' }));
  $('btn-back').addEventListener('click', () => cmd({ type: 'close' }));
  $('btn-next').addEventListener('click', () => cmd({ type: 'next' }));
  $('skip-next').addEventListener('click', () => cmd({ type: 'next' }));
  $('btn-prev').addEventListener('click', () => cmd({ type: 'prev' }));
  document.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => fromDock(b.dataset.page)));
  $('btn-menu').addEventListener('click', () => fromDock('root'));
  document.querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', () => cmd({ type: b.dataset.w === 'close' ? 'close' : b.dataset.w })));

  // Clique no vídeo: pausa; duplo clique: tela cheia.
  let clickTimer = null;
  $('hit').addEventListener('click', () => {
    if (isOpen()) { closeSheet(); return; }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { cmd({ type: 'toggle-pause' }); flash(S.pause ? ICON.play : ICON.pause); }, 220);
  });
  $('hit').addEventListener('dblclick', () => { clearTimeout(clickTimer); cmd({ type: 'fullscreen' }); });
  $('hit').addEventListener('wheel', (e) => volume(e.deltaY < 0 ? 5 : -5), { passive: true });

  function volume(d) { const v = Math.max(0, Math.min(150, Math.round((S.volume ?? 100) + d))); S.volume = v; cmd({ type: 'set-volume', value: v }); hud(`Volume ${v}%`, v / 150); renderVolume(); }
  // Botão direito em qualquer lugar do vídeo abre todos os ajustes ali mesmo.
  document.addEventListener('contextmenu', (e) => { e.preventDefault(); openSheet(['root'], { x: e.clientX, y: e.clientY }); });

  // Arrastar uma legenda para cima do vídeo.
  let dragN = 0;
  addEventListener('dragenter', (e) => { e.preventDefault(); dragN++; $('drop').hidden = false; });
  addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('drop').hidden = true; } });
  addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; $('drop').hidden = true; const f = e.dataTransfer.files[0]; const file = f && P.pathOf(f); if (file) cmd({ type: 'add-sub-file', file }); });

  // Arrastar a janela pela barra superior e redimensionar pelas bordas.
  function dragHandler(target, type, edge) {
    let last = null;
    target.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || win.fullscreen) return;
      if (type === 'drag' && e.target.closest('button')) return;
      last = { x: e.screenX, y: e.screenY };
      target.setPointerCapture(e.pointerId);
    });
    target.addEventListener('pointermove', (e) => {
      if (!last) return;
      const dx = e.screenX - last.x, dy = e.screenY - last.y;
      if (!dx && !dy) return;
      last = { x: e.screenX, y: e.screenY };
      if (type === 'drag') cmd({ type: 'drag', dx, dy }); else cmd({ type: 'resize', edge, dw: dx, dh: dy });
    });
    target.addEventListener('pointerup', () => { last = null; });
    target.addEventListener('dblclick', (e) => { if (type === 'drag' && !e.target.closest('button')) cmd({ type: 'maximize' }); });
  }
  dragHandler($('top'), 'drag');
  document.querySelectorAll('#edges i').forEach((i) => dragHandler(i, 'resize', i.dataset.e));

  // ---------- painel de ajustes ----------
  // O mesmo painel atende o botão direito (abre no cursor) e os botões da barra (abre acima deles).
  const sheet = $('sheet'), view = $('sheet-view');
  let stack = []; // páginas abertas; a última é a visível
  let anchor = null; // { x, y } do botão direito ou { right, bottom } da barra
  let holding = false; // botão do mouse apertado no menu: redesenhar agora perderia o clique ou o arraste
  let dirty = false;

  const PAGES = {
    root: { title: '', build: pageRoot },
    screen: { title: 'Tela', build: pageScreen },
    image: { title: 'Imagem', build: pageImage, foot: imageFoot },
    motion: { title: 'Fluidez por IA', build: pageMotion },
    audio: { title: 'Áudio', build: pageAudio },
    subs: { title: 'Legendas', build: pageSubs },
    substyle: { title: 'Aparência da legenda', build: pageSubStyle },
    second: { title: 'Segunda legenda', build: pageSecond },
    speed: { title: 'Velocidade', build: pageSpeed },
    episodes: { title: 'Episódios', build: pageEpisodes },
    chapters: { title: 'Capítulos', build: pageChapters },
    output: { title: 'Saída de som', build: pageOutput },
    keys: { title: 'Atalhos do teclado', build: pageKeys },
  };
  const isOpen = () => stack.length > 0;
  const current = () => stack[stack.length - 1];

  function openSheet(pages, at) {
    clearTimeout(sheet._t);
    sheet.classList.remove('closing');
    stack = pages;
    anchor = at;
    view.replaceChildren(makePage(current()));
    sheet.hidden = false;
    sheet.style.transition = 'none';
    place();
    void sheet.offsetWidth;
    sheet.style.transition = '';
    sheet.style.animation = 'none'; void sheet.offsetWidth; sheet.style.animation = '';
    markButtons();
    showUI(true);
  }
  function closeSheet() {
    if (!isOpen()) return;
    stack = [];
    holding = false;
    sheet.classList.add('closing');
    sheet._t = setTimeout(() => { sheet.hidden = true; sheet.classList.remove('closing'); view.replaceChildren(); }, 170);
    markButtons();
    if (document.activeElement) document.activeElement.blur();
    showUI();
  }
  function go(name) { stack.push(name); slide('next'); }
  function back() { if (stack.length > 1) { stack.pop(); slide('prev'); } else closeSheet(); }
  function slide(dir) {
    const old = view.lastElementChild;
    const page = makePage(current());
    page.classList.add(`in-${dir}`);
    view.querySelectorAll('.page').forEach((p) => { if (p !== old) p.remove(); });
    if (old) { old.classList.remove('in-next', 'in-prev'); old.classList.add(`out-${dir}`); setTimeout(() => old.remove(), 340); }
    view.append(page);
    setTimeout(() => page.classList.remove(`in-${dir}`), 360);
    place();
    markButtons();
    const f = page.querySelector('button, input');
    if (f && document.activeElement && document.activeElement.matches(':focus-visible')) f.focus();
  }
  function makePage(name) {
    const def = PAGES[name];
    const body = el('div', { class: `pbody${name === 'root' ? ' root' : ''}` });
    def.build(body);
    const foot = def.foot && def.foot();
    return el('div', { class: 'page', 'data-name': name },
      name === 'root' ? null : el('div', { class: 'phead' },
        stack.length > 1 ? el('button', { class: 'cbtn', title: 'Voltar', 'aria-label': 'Voltar', html: ICON.back, onclick: back }) : el('span', { style: 'width:8px' }),
        el('h3', null, def.title),
        el('button', { class: 'cbtn', title: 'Fechar', 'aria-label': 'Fechar', html: ICON.x, onclick: closeSheet })),
      body, foot ? el('div', { class: 'pfoot' }, foot) : null);
  }
  // Altura conforme o conteúdo, sempre dentro da janela.
  function place() {
    const page = view.lastElementChild;
    if (!page) return;
    const W = innerWidth, H = innerHeight, m = 12;
    const w = Math.min(372, W - m * 2);
    sheet.style.width = `${w}px`;
    page.style.maxHeight = 'none';
    const want = page.scrollHeight;
    let top, left, h, origin;
    if (anchor.x != null) {
      h = Math.min(want, H - m * 2, 640);
      left = anchor.x + w + m > W ? Math.max(m, anchor.x - w) : anchor.x;
      top = Math.min(Math.max(m, anchor.y), H - h - m);
      origin = `${anchor.x - left}px ${anchor.y - top}px`;
    } else {
      const dock = $('dock').getBoundingClientRect();
      h = Math.min(want, dock.top - 24, 640);
      if (h < 220) h = Math.min(want, H - m * 2);
      left = Math.min(Math.max(m, dock.right - w), W - w - m);
      top = Math.max(m, dock.top - 12 - h);
      origin = '80% 100%';
    }
    sheet.style.left = `${left}px`; sheet.style.top = `${top}px`; sheet.style.height = `${h}px`; sheet.style.transformOrigin = origin;
    page.style.maxHeight = `${h}px`;
  }
  // Atualiza a página aberta quando algo muda no player, sem perder rolagem nem foco.
  function refresh() {
    if (!isOpen()) return;
    if (holding) { dirty = true; return; }
    dirty = false;
    const old = view.lastElementChild;
    const st = old.querySelector('.pbody').scrollTop;
    const foc = [...old.querySelectorAll('button, input, select')].indexOf(document.activeElement);
    if (document.activeElement && document.activeElement.tagName === 'SELECT' && foc >= 0) return;
    const page = makePage(current());
    old.replaceWith(page);
    place();
    page.querySelector('.pbody').scrollTop = st;
    if (foc >= 0) { const f = page.querySelectorAll('button, input, select')[foc]; if (f) f.focus({ preventScroll: true }); }
  }
  let refreshQ = null;
  function refreshSoon() { if (!isOpen() || refreshQ) return; refreshQ = setTimeout(() => { refreshQ = null; refresh(); }, 60); }
  sheet.addEventListener('pointerdown', () => { holding = true; });
  for (const ev of ['pointerup', 'pointercancel', 'blur']) addEventListener(ev, () => { if (holding) { holding = false; if (dirty) refreshSoon(); } });
  sheet.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); if (stack.length > 1) back(); });
  addEventListener('resize', () => { if (isOpen()) place(); });

  function fromDock(name) {
    if (isOpen() && anchor && anchor.x == null && stack[0] === name) { closeSheet(); return; }
    openSheet([name], {});
  }
  function markButtons() {
    document.querySelectorAll('[data-page]').forEach((b) => b.classList.toggle('on', isOpen() && stack.includes(b.dataset.page)));
    $('btn-menu').classList.toggle('on', isOpen() && stack[0] === 'root');
  }

  // ---------- peças ----------
  const svg = (d) => `<svg viewBox="0 0 24 24"><path d="${d}"/></svg>`;
  const I = {
    screen: svg('M3 5h18v14H3V5Zm2 2v10h14V7H5Z'), image: svg('M12 3a9 9 0 1 0 0 18V3Zm2 .2v17.6a9 9 0 0 0 0-17.6Z'),
    motion: svg('M4 6h9v2H4V6Zm0 5h13v2H4v-2Zm0 5h7v2H4v-2Zm13.5-10L22 12l-4.500 6-1.600-1.200L19.500 12l-3.600-4.800L17.500 6Z'.replace(/(\.\d)00/g, '$1')),
    audio: svg('M3 9h4l5-4v14l-5-4H3V9Zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4Z'), subs: svg('M5 4h14a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm1.5 8v2H11v-2H6.5Zm6.5 0v2h4.5v-2H13Z'),
    speed: svg('M12 5a9 9 0 0 0-7.8 13.500h2.400a7 7 0 1 1 10.800 0h2.400A9 9 0 0 0 12 5Zm4.200 4.400-5.300 3.800a1.600 1.600 0 1 0 2 2.300l3.300-6.100Z'.replace(/(\.\d)00/g, '$1')),
    eps: svg('M4 5h16v2H4V5Zm0 6h16v2H4v-2Zm0 6h10v2H4v-2Z'), chap: svg('M6 3h12v18l-6-4-6 4V3Zm2 2v12.300l4-2.700 4 2.700V5H8Z'.replace(/(\.\d)00/g, '$1')),
    cam: svg('M9 4h6l1.500 2.500H21v13H3v-13h4.500L9 4Zm3 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'.replace(/(\.\d)00/g, '$1')), stats: svg('M4 19h16v2H4v-2Zm1-8h3v6H5v-6Zm5-6h3v12h-3V5Zm5 3h3v9h-3V8Z'),
    key: svg('M3 6h18v12H3V6Zm2 2v8h14V8H5Zm1.500 1.500h2v2h-2v-2Zm3.500 0h2v2h-2v-2Zm3.500 0h2v2h-2v-2ZM8 13h8v1.500H8V13Z'.replace(/(\.\d)00/g, '$1')), moon: svg('M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500Z'.replace(/(\.\d)00/g, '$1')),
    plus: svg('M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z'), out: svg('M7 3h10v18H7V3Zm5 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm0-6a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3Z'.replace(/(\.\d)00/g, '$1')),
  };
  const sec = (title, ...kids) => el('div', { class: 'sec' }, title ? el('div', { class: 'sec-t' }, title) : null, kids);
  const link = (text, fn) => el('button', { class: 'link', onclick: fn }, text);
  const btn = (text, fn, cls = '') => el('button', { class: `pbtn ${cls}`, onclick: fn }, text);
  function nav(ic, label, value, page) {
    return el('button', { class: 'item', role: 'menuitem', onclick: () => go(page) }, icon(ic), el('span', { class: 'tx' }, el('div', null, label)), value ? el('span', { class: 'val' }, value) : null, el('span', { html: ICON.chev }));
  }
  function act(ic, label, fn, value) {
    return el('button', { class: 'item', role: 'menuitem', onclick: () => { closeSheet(); fn(); } }, icon(ic), el('span', { class: 'tx' }, el('div', null, label)), value ? el('span', { class: 'val' }, value) : null);
  }
  const icon = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstChild; };
  function pick(on, title, desc, fn, extra) {
    const ck = icon(ICON.check); ck.setAttribute('class', `ck${on ? '' : ' off'}`);
    return el('div', { class: 'item', role: 'menuitemradio', 'aria-checked': String(!!on), tabindex: '0', onclick: fn, onkeydown: (e) => { if (e.key === 'Enter') fn(); } },
      ck, el('span', { class: 'tx' }, el('div', null, title), desc ? el('div', { class: 'd' }, desc) : null), extra);
  }
  function seg(options, value, onpick) {
    const box = el('div', { class: 'seg' });
    for (const [v, label, off, title] of options) {
      box.append(el('button', { class: String(v) === String(value) ? 'on' : '', disabled: !!off, title, onclick: (e) => {
        box.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget));
        onpick(v);
      } }, label));
    }
    return box;
  }
  function chips(options, value, onpick) {
    return el('div', { class: 'chips' }, options.map(([v, label, off]) => el('button', { class: `chip${String(v) === String(value) ? ' on' : ''}`, disabled: !!off, onclick: () => onpick(v) }, label)));
  }
  function toggle(label, desc, on, onchange) {
    const i = el('input', { type: 'checkbox', 'aria-label': label });
    i.checked = !!on;
    i.addEventListener('change', () => onchange(i.checked));
    return el('div', { class: 'row' }, el('div', null, el('div', null, label), desc ? el('div', { class: 'd' }, desc) : null), el('label', { class: 'switch' }, i, el('i')));
  }
  function fill(input) { input.style.setProperty('--p', `${((input.value - input.min) / (input.max - input.min)) * 100}%`); }
  function slider(label, value, min, max, step, show, def, onval) {
    const input = el('input', { type: 'range', class: 'range', min, max, step, value, 'aria-label': label });
    const val = el('span', { class: 'v' }, show(value));
    const row = el('div', { class: `sl${value !== def ? ' changed' : ''}`, title: 'Dois cliques voltam ao padrão' }, el('span', { class: 'lb' }, label), input, val);
    fill(input);
    const put = (v) => { val.textContent = show(v); row.classList.toggle('changed', v !== def); fill(input); onval(v); };
    input.addEventListener('input', () => put(Number(input.value)));
    row.addEventListener('dblclick', () => { input.value = def; put(def); });
    return row;
  }
  const signed = (v) => (v > 0 ? `+${v}` : String(v));
  const pct = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`;
  const dec = (v, n = 1) => Number(v).toFixed(n).replace('.', ',');
  // Agrupa os movimentos do controle deslizante: no máximo um envio a cada 40 ms.
  function batcher(type) {
    let patch = {}, t = null;
    return (p, now) => {
      Object.assign(patch, p);
      const run = () => { t = null; const x = patch; patch = {}; cmd({ type, patch: x }); };
      if (now) { clearTimeout(t); run(); } else if (!t) t = setTimeout(run, 40);
    };
  }
  const sendVideo = batcher('set-video'), sendSub = batcher('set-sub'), sendScreen = batcher('set-screen');
  function setVideo(patch, now) { Object.assign(video, patch); sendVideo(patch, now); renderBadges(); }
  function setSub(patch, now) { Object.assign(prefs.sub, patch); sendSub(patch, now); }
  function setScreen(patch, now) { Object.assign(prefs.screen, patch); sendScreen(patch, now); }

  // ---------- textos curtos usados em vários lugares ----------
  const tracks = (type) => (S['track-list'] || []).filter((t) => t.type === type);
  const FIT = { original: 'Original', auto: 'Sem tarjas', balanced: 'Equilibrado', fill: 'Preencher' };
  const trackOf = (type, id) => tracks(type).find((t) => t.id === id);
  const subNow = () => trackOf('sub', S.sid);
  const fpsText = () => (!video || video.motion === 'off' ? 'Original' : `${prefs.ai ? prefs.ai.fps : video.targetFps} FPS`);
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // ---------- página inicial ----------
  function pageRoot(body) {
    const tile = (ic, label, state, on, fn) => el('button', { class: `tile${on ? ' on' : ''}`, 'aria-pressed': String(!!on), onclick: fn }, el('span', { class: 'ic', html: ic }), el('span', null, el('b', null, label), el('small', null, state)));
    const fits = Object.keys(FIT);
    const sub = subNow();
    body.append(el('div', { class: 'tiles' },
      tile(I.motion, 'Fluidez', fpsText(), video && video.motion !== 'off', () => { setVideo({ motion: video.motion === 'off' ? 'rife' : 'off' }, true); refresh(); }),
      tile(I.screen, 'Tela', FIT[prefs.screen.mode], prefs.screen.mode !== 'original', () => { setScreen({ mode: fits[(fits.indexOf(prefs.screen.mode) + 1) % fits.length] }, true); refresh(); }),
      tile(I.subs, 'Legenda', sub ? trackLabel(sub) : 'Desligada', !!sub, () => { cmd({ type: 'set-track', kind: 'sid', id: sub ? 'no' : lastSub || (tracks('sub')[0] || {}).id || 'no' }); }),
      tile(I.moon, 'Modo noite', prefs.fx.night ? 'Volume constante' : 'Desligado', prefs.fx.night, () => { cmd({ type: 'set-fx', patch: { night: !prefs.fx.night } }); })));
    const a = trackOf('audio', S.aid);
    const eps = (info && info.current && info.current.episodes) || [];
    const chs = S['chapter-list'] || [];
    body.append(el('div', { class: 'list' },
      nav(I.screen, 'Tela', FIT[prefs.screen.mode], 'screen'),
      nav(I.image, 'Imagem', video && video.upscaler !== 'none' ? UPS[video.upscaler] : null, 'image'),
      nav(I.motion, 'Fluidez por IA', fpsText(), 'motion'),
      nav(I.audio, 'Áudio', a ? trackLabel(a) : null, 'audio'),
      nav(I.subs, 'Legendas', sub ? trackLabel(sub) : 'Desligadas', 'subs'),
      nav(I.speed, 'Velocidade', speedText(), 'speed'),
      eps.length > 1 ? nav(I.eps, 'Episódios', info.current.subtitle.split(' · ')[0], 'episodes') : null,
      chs.length > 1 ? nav(I.chap, 'Capítulos', String(chs.length), 'chapters') : null,
      el('div', { class: 'sep' }),
      act(I.cam, 'Capturar imagem', () => cmd({ type: 'screenshot' }), 'P'),
      act(I.stats, $('stats').hidden ? 'Mostrar estatísticas' : 'Esconder estatísticas', toggleStats, 'I'),
      nav(I.key, 'Atalhos do teclado', null, 'keys')));
  }

  // ---------- tela ----------
  function pageScreen(body) {
    const s = prefs.screen;
    const inset = { original: '22% 14%', auto: '0 6%', balanced: '-10% 0', fill: '-20% 0' };
    body.append(el('div', { class: 'fits' }, Object.entries(FIT).map(([k, label]) => el('button', { class: `fit${s.mode === k ? ' on' : ''}`, 'aria-pressed': String(s.mode === k), onclick: () => { setScreen({ mode: k }, true); refresh(); } }, el('div', { class: 'scr' }, el('i', { style: `inset:${inset[k]}` })), label))));
    const why = { original: 'O vídeo como está no arquivo, com as tarjas gravadas nele.', auto: 'Corta só as tarjas pretas. Nada da imagem é perdido.', balanced: 'Meio caminho: corta um pouco em cima e embaixo para sobrar menos preto.', fill: 'Ocupa a tela toda. Parte da imagem fica fora da tela.' };
    const b = prefs.bars;
    let found = '';
    if (b && s.mode !== 'original') found = b.crop ? ` Este vídeo tem tarjas: a imagem de verdade é ${b.crop.w}×${b.crop.h}.` : b.mixed ? ' Este filme muda de formato entre as cenas, então mantive a imagem inteira.' : ' Este vídeo não tem tarjas gravadas.';
    body.append(el('div', { class: 'note' }, why[s.mode] + found));
    body.append(sec(null,
      slider('Zoom', s.zoom, -0.5, 1, 0.01, (v) => `${Math.round(2 ** v * 100)}%`, 0, (v) => setScreen({ zoom: v })),
      slider('Altura', s.posY, -1, 1, 0.02, (v) => (Math.abs(v) < 0.01 ? 'Meio' : v < 0 ? `↑${Math.round(-v * 100)}` : `↓${Math.round(v * 100)}`), 0, (v) => setScreen({ posY: v }))));
    body.append(sec('Proporção', seg([['auto', 'Auto'], ['16:9', '16:9'], ['4:3', '4:3'], ['2.35:1', '2,35'], ['21:9', '21:9']], s.aspect, (v) => setScreen({ aspect: v }, true))));
    body.append(el('div', { class: 'note' }, info && info.current && info.current.itemId ? 'Estas escolhas ficam guardadas para este título.' : 'Estas escolhas ficam guardadas.'));
    if (info && info.current && info.current.itemId) body.append(el('div', { style: 'margin-top:10px' }, btn('Usar em todos os vídeos', () => cmd({ type: 'screen-default' }))));
  }

  // ---------- imagem ----------
  const UPS = { none: 'Sem IA', rtx: 'RTX', 'anime4k-a': 'Anime4K', 'anime4k-b': 'Anime4K', 'anime4k-c': 'Anime4K' };
  function pageImage(body) {
    if (!video) return;
    const vs = (label, key, min, max, step, show) => slider(label, video[key], min, max, step, show, 0, (v) => setVideo({ [key]: v }));
    body.append(sec('Modelos prontos', chips([['padrao', 'Padrão'], ['cinema', 'Cinema'], ['vivido', 'Vívido'], ['anime', 'Anime']], null, (k) => cmd({ type: 'preset', name: k }))));
    const win32 = info && info.isWindows;
    const ups = sec('Ampliar com IA', seg([['none', 'Não'], ['rtx', 'RTX', !win32], ['anime4k-a', 'Anime A'], ['anime4k-b', 'Anime B'], ['anime4k-c', 'Anime C']], video.upscaler, (v) => { setVideo({ upscaler: v }, true); refresh(); }),
      el('div', { class: 'note' }, { none: 'Ampliação de alta qualidade, sem IA.', rtx: 'Reconstrói detalhes na placa RTX. Precisa estar ligado também no app da NVIDIA, em Vídeo › Super resolução.', 'anime4k-a': 'Para animes em 1080p que estão borrados.', 'anime4k-b': 'Para animes em 720p com serrilhado.', 'anime4k-c': 'Para animes antigos, em baixa resolução e com ruído.' }[video.upscaler]));
    if (video.upscaler.startsWith('anime4k')) ups.append(toggle('Qualidade máxima', 'Usa mais a placa de vídeo.', video.anime4kQuality === 'hq', (v) => setVideo({ anime4kQuality: v ? 'hq' : 'fast' }, true)));
    if (win32) ups.append(toggle('Transformar em HDR', 'RTX Video HDR. Precisa de monitor HDR ligado no Windows.', video.rtxHdr, (v) => setVideo({ rtxHdr: v }, true)));
    body.append(ups);
    const zero = { exposure: 0, brightness: 0, contrast: 0, saturation: 0, gamma: 0, hue: 0, temperature: 0, tint: 0, vibrance: 0 };
    const cor = sec(null, el('div', { class: 'sec-t' }, 'Cor e luz', Object.keys(zero).some((k) => video[k] !== 0) ? link('Zerar', () => { setVideo(zero, true); refresh(); }) : null),
      vs('Exposição', 'exposure', -3, 3, 0.05, (v) => (v > 0 ? '+' : '') + dec(v, 2)), vs('Brilho', 'brightness', -100, 100, 1, signed), vs('Contraste', 'contrast', -100, 100, 1, signed),
      vs('Saturação', 'saturation', -100, 100, 1, signed), vs('Vibrância', 'vibrance', -1, 1, 0.01, pct), vs('Gama', 'gamma', -100, 100, 1, signed),
      vs('Temperatura', 'temperature', -1, 1, 0.01, pct), vs('Tonalidade', 'tint', -1, 1, 0.01, pct), vs('Matiz', 'hue', -100, 100, 1, signed));
    body.append(cor);
    body.append(sec('Acabamento', vs('Nitidez', 'sharpness', 0, 2, 0.05, (v) => `${Math.round(v * 100)}%`),
      toggle('Suavizar degradês', 'Tira as faixas de cor em céus e sombras.', video.deband, (v) => setVideo({ deband: v }, true))));
  }
  function imageFoot() {
    const own = info && info.current && info.current.itemId;
    return [own ? btn(info.hasShowProfile ? 'Atualizar neste título' : 'Guardar neste título', () => cmd({ type: 'save-video-show' }), 'primary') : null,
      btn('Usar em todos', () => cmd({ type: 'save-video-default' })),
      info && info.hasShowProfile ? btn('Voltar ao geral', () => cmd({ type: 'clear-video-show' })) : btn('Restaurar', () => cmd({ type: 'reset-video' }))];
  }

  // ---------- fluidez ----------
  function pageMotion(body) {
    if (!video) return;
    const hz = Math.round((info && info.displayHz) || 60);
    const ai = prefs.ai;
    const rtx = info && info.rtx;
    const useRtx = rtx && rtx.installed && video.aiEngine !== 'vulkan';
    // Com a IA ligada vale o que está rodando de fato, que pode ser menos do que foi pedido.
    const cur = video.motion === 'off' ? 'off' : ai ? ai.step : video.targetFps;
    const list = prefs.fpsList;
    const opt = (f) => { const heavy = !!list && !list.includes(f) && f <= hz + 2; return [f, String(f), f > hz + 2 || heavy, f > hz + 2 ? `Seu monitor mostra até ${hz} Hz` : heavy ? 'Sua placa não sustenta neste vídeo sem perder imagem' : `${f} quadros por segundo`]; };
    body.append(seg([['off', 'Original'], opt(60), opt(90), opt(120), opt(144)], cur, (v) => { setVideo(v === 'off' ? { motion: 'off' } : { motion: 'rife', targetFps: v }, true); refresh(); }));
    const src = Number(S['container-fps']) || 0;
    if (video.motion === 'off') { body.append(el('div', { class: 'note' }, src ? `O vídeo toca nos ${dec(src, src % 1 ? 2 : 0)} quadros por segundo do arquivo.` : 'O vídeo toca como está no arquivo.')); return; }
    if (ai) body.append(el('div', { class: 'note' }, `A IA está criando os quadros que faltam entre ${src ? dec(src, src % 1 ? 2 : 0) : '?'} e ${ai.fps}, ${ai.full ? `na resolução do arquivo (${ai.w}×${ai.h})` : `em ${ai.w}×${ai.h}`}.${ai.step && Math.abs(ai.fps - ai.step) > 1 ? ` Uso ${ai.fps} no lugar de ${ai.step} porque é múltiplo exato do vídeo, e o movimento fica mais uniforme.` : ''}`));
    const off = list && ai ? [60, 90, 120, 144].filter((f) => f <= hz + 2 && !list.includes(f)) : [];
    if (off.length) body.append(el('div', { class: 'note' }, `${off.join(' e ')} ${off.length > 1 ? 'ficam desligados' : 'fica desligado'} neste vídeo: a placa só aguentaria reduzindo a imagem.`));
    else if (!useRtx && video.aiEngine !== 'vulkan') body.append(el('div', { class: 'note warn' }, 'O motor da IA ainda está sendo preparado. Até lá, o vídeo toca no original.'));
    const vf = Number(S['estimated-vf-fps']);
    if (ai && src && src >= ai.fps * 0.99) body.append(el('div', { class: 'note' }, `O arquivo já tem ${dec(src, 0)} FPS, então não há o que criar.`));
    const tuned = Object.keys(tuneState).length;
    if (tuned && tuneState.motion === 'off') body.append(el('div', { class: 'note warn' }, 'A placa não acompanhou neste vídeo, então voltei para o original. Escolha um FPS para tentar de novo.'));
    else if (tuned) body.append(el('div', { class: 'note warn' }, 'Baixei o FPS neste vídeo para ele não travar. A imagem continua na resolução do arquivo.'));
    if (!useRtx) body.append(sec('Modelo da IA', seg([['fast', 'Leve'], ['balanced', 'Equilibrado'], ['quality', 'Qualidade']], video.rifeModel, (v) => { setVideo({ rifeModel: v }, true); refresh(); }),
      el('div', { class: 'note' }, 'Quanto mais leve, menos a placa trabalha e mais simples fica o movimento criado.')));
    if (video.aiEngine === 'vulkan') body.append(sec('Resolução da IA', seg([['auto', 'Automática'], ['native', 'Cheia'], ['720', '720p']], video.aiRes, (v) => { setVideo({ aiRes: v }, true); refresh(); }),
      el('div', { class: 'note' }, 'Fora do motor RTX, uma resolução menor deixa a imagem menos nítida.')));
    body.append(sec(null, el('div', { class: 'row' }, el('div', null, 'Motor'), select([['auto', 'Automático'], ['rtx', 'RTX (Tensor Cores)'], ['vulkan', 'Vulkan (mais lento)']], video.aiEngine, (v) => { setVideo({ aiEngine: v }, true); refresh(); }))));
    if (vf) body.append(el('div', { class: 'note' }, `Saindo agora: ${dec(vf)} quadros por segundo. Monitor: ${hz} Hz.`));
  }
  function select(options, value, onpick) {
    const s = el('select', { class: 'pick' }, options.map(([v, label]) => el('option', { value: v }, label)));
    s.value = value;
    s.addEventListener('change', () => { s.blur(); onpick(s.value); });
    return s;
  }

  // ---------- áudio ----------
  function delayBox(label, prop, type, kind) {
    const v = Number(S[prop] || 0);
    const step = (x) => btn(`${x < 0 ? '−' : '+'}${dec(Math.abs(x), 1).replace(',0', '')}`, () => cmd({ type, value: x }));
    return sec(null, el('div', { class: 'sec-t' }, label, v ? link('Zerar', () => cmd({ type: 'reset-delay', kind })) : null),
      el('div', { class: 'delay' }, step(-1), step(-0.1), el('span', { class: 'val' }, `${v > 0 ? '+' : v < 0 ? '−' : ''}${dec(Math.abs(v), 2)} s`), step(0.1), step(1)));
  }
  function pageAudio(body) {
    const list = tracks('audio');
    body.append(sec('Idioma', list.length ? list.map((t) => pick(t.id === S.aid, trackLabel(t), trackDesc(t), () => cmd({ type: 'set-track', kind: 'aid', id: t.id }))) : el('div', { class: 'note' }, 'Este vídeo não tem som.')));
    body.append(sec('Volume', slider('Volume', Math.round(S.volume ?? 100), 0, 150, 1, (v) => `${v}%`, 100, (v) => cmd({ type: 'set-volume', value: v }))));
    body.append(sec('Som', toggle('Modo noite', 'Deixa sussurros e explosões no mesmo volume.', prefs.fx.night, (v) => cmd({ type: 'set-fx', patch: { night: v } })),
      toggle('Vozes mais claras', 'Realça a fala e baixa os graves.', prefs.fx.voice, (v) => cmd({ type: 'set-fx', patch: { voice: v } }))));
    body.append(delayBox('Atraso do som', 'audio-delay', 'audio-delay', 'audio'));
    const dev = (S['audio-device-list'] || []).find((d) => d.name === S['audio-device']);
    body.append(el('div', { class: 'sep' }), nav(I.out, 'Saída de som', !dev || dev.name === 'auto' ? 'Padrão do Windows' : dev.description, 'output'));
  }
  function pageOutput(body) {
    const list = (S['audio-device-list'] || []).filter((d) => d.name === 'auto' || /^wasapi\//.test(d.name));
    body.append(sec(null, list.map((d) => pick(d.name === (S['audio-device'] || 'auto'), d.name === 'auto' ? 'Padrão do Windows' : d.description, null, () => cmd({ type: 'set-audio-device', name: d.name })))));
  }

  // ---------- legendas ----------
  function pageSubs(body) {
    const list = tracks('sub');
    const rm = (t) => (t.external ? el('button', { class: 'rm', title: 'Tirar esta legenda', 'aria-label': 'Tirar esta legenda', html: ICON.x, onclick: (e) => { e.stopPropagation(); cmd({ type: 'remove-sub', id: t.id }); } }) : null);
    body.append(sec(null, pick(!subNow(), 'Desligada', null, () => cmd({ type: 'set-track', kind: 'sid', id: 'no' })),
      list.map((t) => pick(t.id === S.sid, trackLabel(t), trackDesc(t), () => cmd({ type: 'set-track', kind: 'sid', id: t.id }), rm(t)))));
    body.append(el('div', { style: 'margin:10px 4px 0' }, btn('Adicionar arquivo de legenda…', () => cmd({ type: 'add-sub' }), 'wide'),
      el('div', { class: 'note' }, 'Ou arraste o arquivo para cima do vídeo. Eu lembro dele na próxima vez.')));
    body.append(el('div', { class: 'sep' }), nav(I.image, 'Aparência', null, 'substyle'));
    if (list.length > 1) { const s2 = trackOf('sub', S['secondary-sid']); body.append(nav(I.subs, 'Segunda legenda', s2 ? trackLabel(s2) : 'Desligada', 'second')); }
    if (subNow()) {
      const d = delayBox('Sincronia', 'sub-delay', 'sub-delay', 'sub');
      d.append(el('div', { class: 'sync' }, btn('Fala anterior é agora', () => cmd({ type: 'sub-now', dir: -1 })), btn('Próxima fala é agora', () => cmd({ type: 'sub-now', dir: 1 }))),
        el('div', { class: 'note' }, 'Ouviu uma fala e a legenda dela ainda não apareceu? Clique em “Próxima fala é agora” e tudo se alinha.'));
      body.append(d);
    }
    body.append(sec(null, toggle('Esconder sons e descrições', 'Tira trechos como [música] e (risos).', prefs.sub.noSdh, (v) => { setSub({ noSdh: v }, true); }),
      el('div', { class: 'row' }, el('div', null, 'Letras trocadas?', el('div', { class: 'd' }, 'Idioma do arquivo, se os acentos vierem errados.')),
        select([['pt', 'Português'], ['auto', 'Detectar'], ['central', 'Leste europeu'], ['cirilico', 'Russo'], ['grego', 'Grego'], ['turco', 'Turco'], ['japones', 'Japonês'], ['coreano', 'Coreano'], ['chines', 'Chinês']], prefs.sub.codepage, (v) => setSub({ codepage: v }, true)))));
  }
  function pageSecond(body) {
    body.append(sec(null, pick(!trackOf('sub', S['secondary-sid']), 'Desligada', null, () => cmd({ type: 'set-track', kind: 'secondary-sid', id: 'no' })),
      tracks('sub').filter((t) => t.id !== S.sid).map((t) => pick(t.id === S['secondary-sid'], trackLabel(t), trackDesc(t), () => cmd({ type: 'set-track', kind: 'secondary-sid', id: t.id })))));
    body.append(sec('Onde ela aparece', seg([['1', 'No alto da tela'], ['', 'Acima da primeira']], prefs.sub.secondTop ? '1' : '', (v) => setSub({ secondTop: !!v }, true))),
      el('div', { class: 'note' }, 'Bom para aprender idiomas: uma em português e outra na língua original.'));
  }
  const FONTS = ['Segoe UI', 'Arial', 'Verdana', 'Calibri', 'Trebuchet MS', 'Tahoma', 'Georgia', 'Cambria', 'Comic Sans MS', 'Consolas'];
  function demoStyle(s) {
    const k = 0.42; // o mpv mede em 1/720 da altura; aqui é só uma amostra
    const o = s.box > 0 ? 0 : s.outline * k * 2.4;
    const a = Math.round(s.box * 255).toString(16).padStart(2, '0');
    return `font-family:"${s.font}";font-size:${s.size * k}px;font-weight:${s.bold ? 700 : 400};color:${s.color};letter-spacing:${s.spacing * k}px;-webkit-text-stroke:${o}px ${s.outlineColor};` +
      `text-shadow:${s.box > 0 || !s.shadow ? 'none' : `${s.shadow}px ${s.shadow}px ${s.shadow}px rgba(0,0,0,.65)`};background:${s.box > 0 ? s.boxColor + a : 'none'};bottom:${(100 - s.pos) * 0.62 + 8}px`;
  }
  function pageSubStyle(body) {
    const s = prefs.sub;
    const demo = el('span', { style: demoStyle(s) }, 'Está ouvindo isso?');
    const put = (p, now) => { setSub(p, now); demo.setAttribute('style', demoStyle(prefs.sub)); };
    body.append(el('div', { class: 'demo' }, demo));
    body.append(sec('Modelos prontos', chips([['padrao', 'Padrão'], ['cinema', 'Cinema'], ['streaming', 'Streaming'], ['contraste', 'Contraste'], ['grande', 'Grande']], null, (k) => cmd({ type: 'sub-preset', name: k }))));
    const cur = subNow();
    if (cur && /ass|ssa/i.test(cur.codec || '')) body.append(toggle('Mudar esta legenda também', 'Ela tem estilo próprio, comum em animes. Ligado, o seu estilo vale por cima.', s.force, (v) => put({ force: v }, true)));
    else if (cur && /pgs|dvd|dvb|vob/i.test(cur.codec || '')) body.append(el('div', { class: 'note warn' }, 'Esta legenda é uma imagem gravada no arquivo: só a posição e o tamanho podem mudar.'));
    const sw = (key) => {
      const base = ['#FFFFFF', '#FFE27A', '#8CE8FF', '#A8F0A0', '#000000'];
      const input = el('input', { type: 'color', value: s[key].toLowerCase(), title: 'Outra cor' });
      input.addEventListener('input', () => put({ [key]: input.value }));
      input.addEventListener('change', () => { holding = false; refreshSoon(); });
      return el('div', { class: 'sw' }, base.map((c) => el('button', { class: s[key].toUpperCase() === c ? 'on' : '', style: `background:${c}`, title: c, 'aria-label': `Cor ${c}`, onclick: () => { put({ [key]: c }, true); refresh(); } })), input);
    };
    body.append(sec('Letra', el('div', { class: 'row' }, 'Fonte', select(FONTS.map((f) => [f, f]), s.font, (v) => put({ font: v }, true))),
      slider('Tamanho', s.size, 16, 120, 1, (v) => String(v), 46, (v) => put({ size: v })),
      slider('Espaço', s.spacing, -2, 10, 0.5, (v) => dec(v), 0, (v) => put({ spacing: v })),
      el('div', { class: 'row' }, 'Cor', sw('color')), toggle('Negrito', null, s.bold, (v) => put({ bold: v }, true))));
    body.append(sec('Contorno e fundo', slider('Contorno', s.outline, 0, 8, 0.1, (v) => dec(v), 2.5, (v) => put({ outline: v })), el('div', { class: 'row' }, 'Cor do contorno', sw('outlineColor')),
      slider('Sombra', s.shadow, 0, 8, 0.5, (v) => dec(v), 1, (v) => put({ shadow: v })), slider('Fundo', s.box, 0, 1, 0.05, (v) => (v ? `${Math.round(v * 100)}%` : 'Não'), 0, (v) => put({ box: v }))));
    body.append(sec('Lugar', slider('Altura', s.pos, 0, 100, 1, (v) => (v === 100 ? 'Baixo' : `${100 - v}`), 100, (v) => put({ pos: v }))));
  }

  // ---------- velocidade, episódios, capítulos, atalhos ----------
  const speedText = () => (Math.abs((S.speed || 1) - 1) < 0.01 ? 'Normal' : `${String(Math.round((S.speed || 1) * 100) / 100).replace('.', ',')}×`);
  function pageSpeed(body) {
    const v = S.speed || 1;
    body.append(seg([0.75, 1, 1.25, 1.5, 2].map((x) => [x, `${String(x).replace('.', ',')}×`]), v, (x) => cmd({ type: 'set-speed', value: x })),
      sec(null, slider('Ajuste fino', v, 0.25, 3, 0.05, (x) => `${dec(x, 2)}×`, 1, (x) => cmd({ type: 'set-speed', value: x }))), el('div', { class: 'note' }, 'As vozes continuam no tom normal.'));
  }
  function pageEpisodes(body) {
    const eps = (info && info.current && info.current.episodes) || [];
    const cur = info && info.current ? info.current.episodeId : null;
    let season = null;
    for (const e of eps) {
      if (e.season !== season) { season = e.season; body.append(el('div', { class: 'sec-t', style: 'margin:12px 6px 6px' }, season === 0 ? 'Especiais' : `Temporada ${season}`)); }
      const src = e.still ? remoteImg(e.still) : thumbImg(e.path);
      const row = el('button', { class: `ep${e.id === cur ? ' on' : ''}`, onclick: () => { closeSheet(); cmd({ type: 'play-episode', id: e.id }); } },
        el('div', { class: 'th' }, src ? el('img', { src, loading: 'lazy', alt: '', onerror: (ev) => ev.target.remove() }) : null),
        el('div', null, el('div', { class: 'et' }, `${e.episode}. ${e.title || 'Episódio ' + e.episode}`), e.id === cur ? el('div', { class: 'd' }, 'Assistindo agora') : null));
      body.append(row);
      if (e.id === cur) requestAnimationFrame(() => { body.scrollTop = Math.max(0, row.offsetTop - 120); });
    }
  }
  function pageChapters(body) {
    const at = S.chapter;
    body.append(sec(null, (S['chapter-list'] || []).map((c, i) => pick(i === at, c.title || `Capítulo ${i + 1}`, fmt(c.time), () => { S.chapter = i; cmd({ type: 'set-chapter', index: i }); refresh(); }))));
  }
  function pageKeys(body) {
    const k = [['Espaço', 'Reproduzir ou pausar'], ['← →', `Voltar ou avançar ${skip()} s (com Shift, 60 s)`], ['↑ ↓', 'Volume'], ['F', 'Tela cheia'], ['Botão direito', 'Todos os ajustes'], ['E', 'Imagem'], ['T', 'Trocar o encaixe na tela'], ['V', 'Ligar ou desligar a fluidez'], ['C', 'Legendas'], ['S', 'Próxima legenda'], ['A', 'Próximo áudio'], ['Z X', 'Adiantar ou atrasar a legenda 0,1 s'], ['G H', 'Fala anterior ou próxima é agora'], ['[ ]', 'Velocidade'], [', .', 'Quadro a quadro'], ['N', 'Próximo episódio'], ['M', 'Mudo'], ['P', 'Capturar imagem'], ['I', 'Estatísticas'], ['0 a 9', 'Pular para 0% a 90%'], ['Esc', 'Fechar painel, sair da tela cheia, voltar']];
    body.append(el('div', { class: 'keys', style: 'padding:4px 6px' }, k.map(([a, b]) => [el('kbd', null, a), el('span', null, b)])));
  }

  function trackLabel(t) {
    const lang = t.lang ? langName(t.lang) : '';
    const parts = [t.title, lang].filter(Boolean);
    let s = parts.length ? [...new Set(parts)].join(' · ') : `Faixa ${t.id}`;
    return s;
  }
  function trackDesc(t) {
    const d = [];
    if (t.codec) d.push(String(t.codec).toUpperCase());
    if (t['demux-channel-count']) d.push(t['demux-channel-count'] >= 6 ? `${t['demux-channel-count'] - 1}.1` : `${t['demux-channel-count']} canais`);
    if (t.external) d.push('externa');
    if (t.forced) d.push('forçada');
    if (t.default) d.push('padrão');
    return d.join(' · ');
  }
  const LANGS = { por: 'Português', pt: 'Português', 'pt-br': 'Português (BR)', pob: 'Português (BR)', eng: 'Inglês', en: 'Inglês', jpn: 'Japonês', ja: 'Japonês', spa: 'Espanhol', es: 'Espanhol', fre: 'Francês', fra: 'Francês', fr: 'Francês', ger: 'Alemão', deu: 'Alemão', de: 'Alemão', ita: 'Italiano', it: 'Italiano', kor: 'Coreano', ko: 'Coreano', chi: 'Chinês', zho: 'Chinês', zh: 'Chinês', rus: 'Russo', ru: 'Russo', ara: 'Árabe', und: '' };
  function langName(l) { return LANGS[String(l).toLowerCase()] ?? String(l).toUpperCase(); }

  // ---------- estatísticas ----------
  function toggleStats() {
    $('stats').hidden = !$('stats').hidden;
    if (!$('stats').hidden) renderStats();
  }
  function renderStats() {
    const vp = S['video-params'] || {};
    const hw = S['hwdec-current'];
    const drop = Number(S['frame-drop-count'] || 0);
    const delayed = Number(S['vo-delayed-frame-count'] || 0);
    const line = (k, v, cls) => `<div><span class="k">${k}</span><span class="${cls || ''}">${v}</span></div>`;
    const motion = !video || video.motion === 'off' || !prefs.ai ? 'Original' : `IA ${prefs.ai.w}×${prefs.ai.h}, ${prefs.ai.fps} FPS`;
    const ups = video ? { none: 'Nenhum (EWA Lanczos)', rtx: 'NVIDIA RTX VSR', 'anime4k-a': 'Anime4K A', 'anime4k-b': 'Anime4K B', 'anime4k-c': 'Anime4K C' }[video.upscaler] : '—';
    $('stats').innerHTML = [
      line('Resolução', vp.w ? `${vp.w}×${vp.h}` : '—'),
      line('Codec', (S['video-codec'] || '—').split(' ')[0]),
      line('Decodificação', hw && hw !== 'no' ? `GPU (${hw})` : 'CPU (software)', hw && hw !== 'no' ? 'good' : 'bad'),
      line('Cores', vp.primaries ? `${vp.primaries} / ${vp.gamma || ''}` : '—'),
      line('FPS do arquivo', S['container-fps'] ? Number(S['container-fps']).toFixed(3) : '—'),
      line('FPS exibido', S['estimated-vf-fps'] ? Number(S['estimated-vf-fps']).toFixed(2) : '—', 'good'),
      line('Monitor', S['display-fps'] ? `${Number(S['display-fps']).toFixed(2)} Hz` : (info ? `${info.displayHz} Hz` : '—')),
      line('Quadros perdidos', String(drop), drop > 20 ? 'bad' : ''),
      line('Quadros atrasados', String(delayed), delayed > 50 ? 'bad' : ''),
      line('Upscale', ups),
      line('Interpolação', motion),
      line('Áudio', S['audio-codec-name'] || '—'),
      line('Bitrate de vídeo', S['video-bitrate'] ? `${(S['video-bitrate'] / 1e6).toFixed(1)} Mb/s` : '—'),
    ].join('');
  }
  setInterval(() => { if (!$('stats').hidden) renderStats(); }, 1000);

  // ---------- teclado ----------
  document.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'SELECT' || (e.target.tagName === 'INPUT' && !['range', 'checkbox', 'color'].includes(e.target.type)))) return;
    const k = e.key;
    // Com o painel aberto, as setas andam pelas opções.
    if (isOpen() && sheet.contains(document.activeElement)) {
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        const f = [...view.lastElementChild.querySelectorAll('button:not(:disabled), input, select, [tabindex]')];
        const n = f[f.indexOf(document.activeElement) + (k === 'ArrowDown' ? 1 : -1)];
        if (n && !document.activeElement.matches('select')) { e.preventDefault(); n.focus(); }
        return;
      }
      if ([' ', 'Enter', 'ArrowLeft', 'ArrowRight'].includes(k)) return;
    }
    const sk = skip();
    let handled = true;
    switch (k) {
      case ' ': case 'k': case 'K': case 'MediaPlayPause': cmd({ type: 'toggle-pause' }); flash(S.pause ? ICON.play : ICON.pause); break;
      case 'ArrowLeft': case 'j': case 'J': cmd({ type: 'seek-rel', sec: e.shiftKey ? -60 : -sk }); flash(`<span class="lbl">−${e.shiftKey ? 60 : sk}s</span>`); break;
      case 'ArrowRight': case 'l': case 'L': cmd({ type: 'seek-rel', sec: e.shiftKey ? 60 : sk }); flash(`<span class="lbl">+${e.shiftKey ? 60 : sk}s</span>`); break;
      case 'ArrowUp': volume(5); break;
      case 'ArrowDown': volume(-5); break;
      case 't': case 'T': { const f = Object.keys(FIT); const m = f[(f.indexOf(prefs.screen.mode) + 1) % f.length]; setScreen({ mode: m }, true); hud(FIT[m]); refreshSoon(); break; }
      case 'v': case 'V': if (video) { setVideo({ motion: video.motion === 'off' ? 'rife' : 'off' }, true); hud(video.motion === 'off' ? 'Fluidez original' : `Fluidez ${video.targetFps} FPS`); } break;
      case 'c': case 'C': fromDock('subs'); break;
      case 'z': case 'Z': cmd({ type: 'sub-delay', value: -0.1 }); hud(`Legenda ${dec((S['sub-delay'] || 0) - 0.1, 1)} s`); break;
      case 'x': case 'X': cmd({ type: 'sub-delay', value: 0.1 }); hud(`Legenda ${dec((S['sub-delay'] || 0) + 0.1, 1)} s`); break;
      case 'g': case 'G': cmd({ type: 'sub-now', dir: -1 }); hud('Fala anterior alinhada'); break;
      case 'h': case 'H': cmd({ type: 'sub-now', dir: 1 }); hud('Próxima fala alinhada'); break;
      case 'ContextMenu': openSheet(['root'], {}); break;
      case 'f': case 'F': case 'F11': cmd({ type: 'fullscreen' }); break;
      case 'Enter': if (e.altKey) cmd({ type: 'fullscreen' }); else handled = false; break;
      case 'm': case 'M': cmd({ type: 'toggle-mute' }); break;
      case 'e': case 'E': fromDock('image'); break;
      case 's': case 'S': cmd({ type: 'cycle-sub' }); break;
      case 'a': case 'A': cmd({ type: 'cycle-audio' }); break;
      case 'n': case 'N': if (info && info.hasNext) cmd({ type: 'next' }); break;
      case 'i': case 'I': toggleStats(); break;
      case 'p': case 'P': cmd({ type: 'screenshot' }); break;
      case ',': cmd({ type: 'seek-frame', dir: -1 }); break;
      case '.': cmd({ type: 'seek-frame', dir: 1 }); break;
      case '[': { const v = Math.max(0.25, (S.speed || 1) - 0.25); S.speed = v; cmd({ type: 'set-speed', value: v }); hud(`Velocidade ${dec(v, 2)}×`); break; }
      case ']': { const v = Math.min(4, (S.speed || 1) + 0.25); S.speed = v; cmd({ type: 'set-speed', value: v }); hud(`Velocidade ${dec(v, 2)}×`); break; }
      case 'Home': cmd({ type: 'seek-abs', sec: 0 }); break;
      case 'Escape':
        if (isOpen()) back();
        else if (!$('stats').hidden) toggleStats();
        else if (win.fullscreen) cmd({ type: 'fullscreen', value: false });
        else cmd({ type: 'close' });
        break;
      case 'Backspace': cmd({ type: 'close' }); break;
      default:
        if (/^[0-9]$/.test(k) && S.duration) cmd({ type: 'seek-abs', sec: (Number(k) / 10) * S.duration });
        else handled = false;
    }
    if (handled) { e.preventDefault(); showUI(); }
  });

  // Estado inicial
  renderPlay(); renderVolume(); renderTime(); renderFsButton();
  showUI();
})();
