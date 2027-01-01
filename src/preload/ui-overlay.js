'use strict';

const { EQ_LABELS, EQ_PRESETS } = require('./audio-engine');
const { t } = require('./i18n');

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, '');
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const ch of Array.isArray(children) ? children : [children]) {
    if (ch === undefined || ch === null || ch === false) continue;
    node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
  }
  return node;
}

class DesktopOverlayUI {
  constructor({ ipcRenderer, audioEngine, tracker, initialConfig }) {
    this.ipc = ipcRenderer;
    this.audio = audioEngine;
    this.tracker = tracker;
    this.config = initialConfig;

    this.titlebarEl = null;
    this.rpcDotEl = null;
    this.maxBtnEl = null;

    this.lyricsDrawerEl = null;
    this.lyricsBodyEl = null;
    this.lyricsSubEl = null;
    this.lyricsBadgeEl = null;
    this.lyricsOffsetEl = null;
    this.lyricsBtnEl = null;
    this.lyricsTrackKey = '';
    this.lyricsData = null;
    this.lyricsLineEls = [];
    this.lyricsActiveIdx = -1;

    this.eqModalEl = null;
    this.eqBtnEl = null;
    this.eqControls = null;

    this.settingsModalEl = null;
    this.settingsStatusTimer = null;
    this.pendingLastfmToken = null;
    this.pendingLastfmCreds = null;

    this.currentPlayback = null;
  }

  init() {
    this._applyGlass(this.config);
    this._syncThemeToMain();
    this._mountTitlebar();
    this._mountLyricsDrawer();
    this._mountEqModal();
    this._mountSettingsModal();
    this._injectProfileDialogLink();

    const ensureUpdateBtn = () => {
      if (!this.titlebarEl) return null;
      const tools = this.titlebarEl.querySelector('.ea-tb-tools');
      if (!tools) return null;
      let btn = tools.querySelector('.ea-tb-update-btn');
      if (!btn) {
        btn = el('button', {
          type: 'button',
          className: 'ea-tb-btn ea-tb-update-btn',
        });
        tools.prepend(btn);
      }
      return btn;
    };

    let lastUpdateVersion = '';
    let lastUpdateUrl = '';

    this.ipc.on('ea:updater-status', (_e, st) => {
      if (!st || !st.state) return;
      const isRu = (document.documentElement.lang || 'ru').toLowerCase().startsWith('ru');
      if (st.version) lastUpdateVersion = st.version;
      if (st.url) lastUpdateUrl = st.url;
      const ver = st.version || lastUpdateVersion;
      const verSuffix = ver ? ` v${ver}` : '';

      if (st.state === 'available') {
        const btn = ensureUpdateBtn();
        if (!btn) return;
        btn.disabled = false;
        btn.textContent = `[${isRu ? 'Обновить' : 'Update'}${verSuffix}]`;
        btn.onclick = () => {
          btn.disabled = true;
          btn.textContent = `[${isRu ? 'Загрузка 0%' : 'Downloading 0%'}]`;
          this.ipc.invoke('ea:updater-download');
        };
      } else if (st.state === 'downloading') {
        const btn = ensureUpdateBtn();
        if (!btn) return;
        btn.disabled = true;
        const pct = Math.max(0, Math.min(100, Math.round(Number(st.progress) || 0)));
        btn.textContent = `[${isRu ? 'Загрузка' : 'Downloading'} ${pct}%]`;
      } else if (st.state === 'downloaded') {
        const btn = ensureUpdateBtn();
        if (!btn) return;
        btn.disabled = false;
        btn.textContent = `[${isRu ? 'Перезапустить' : 'Restart'}${verSuffix}]`;
        btn.onclick = () => this.ipc.invoke('ea:updater-install');
      } else if (st.state === 'error') {
        const btn = this.titlebarEl?.querySelector('.ea-tb-update-btn');
        if (!btn) return;
        btn.disabled = false;
        btn.textContent = `[${isRu ? 'Повторить обновление' : 'Retry update'}]`;
        btn.onclick = () => {
          if (lastUpdateUrl && st.fallback) {
            this.ipc.invoke('ea:open-external', lastUpdateUrl);
          } else {
            btn.disabled = true;
            btn.textContent = `[${isRu ? 'Загрузка 0%' : 'Downloading 0%'}]`;
            this.ipc.invoke('ea:updater-download');
          }
        };
      }
    });

    this.ipc.on('ea:update-available', (_e, info) => {
      if (!info?.version) return;
      lastUpdateVersion = info.version;
      if (info.url) lastUpdateUrl = info.url;
      const btn = ensureUpdateBtn();
      if (!btn || btn.textContent) return;
      const isRu = (document.documentElement.lang || 'ru').toLowerCase().startsWith('ru');
      btn.disabled = false;
      btn.textContent = `[${isRu ? 'Обновить' : 'Update'} v${info.version}]`;
      btn.onclick = () => this.ipc.invoke('ea:open-external', info.url);
    });

    this.tracker.subscribe((snap) => {
      this.currentPlayback = snap;
      this._onPlaybackTick(snap);
    });

    this.ipc.on('ea:config-changed', (_e, next) => {
      this.config = next;
      this._applyGlass(next);
      this.audio.applyEqConfig(next.equalizer);
      this._syncTitlebarState();
      this._syncEqControls();
    });

    this.ipc.on('ea:window-maximized', (_e, isMax) => {
      if (this.maxBtnEl) this.maxBtnEl.textContent = isMax ? '❐' : '□';
    });

    this.ipc.on('ea:command', (_e, cmd) => {
      if (cmd === 'togglePlay') this.tracker.togglePlay();
      else if (cmd === 'next') this.tracker.next();
      else if (cmd === 'prev') this.tracker.prev();
      else if (cmd === 'openLyrics') this.toggleLyrics();
      else if (cmd === 'openEq') this.openEq();
      else if (cmd === 'openSettings') this.openSettings();
    });

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        this.openSettings();
        return;
      }
      if (e.key === 'Escape') {
        if (this.settingsModalEl && !this.settingsModalEl.hidden) this.closeSettings();
        else if (this.eqModalEl && !this.eqModalEl.hidden) this.closeEq();
        else if (this.lyricsDrawerEl && !this.lyricsDrawerEl.hidden) this.closeLyrics();
      }
    });

    this._pollRpcDot();
    setInterval(() => this._pollRpcDot(), 5000);
  }

  async _pollRpcDot() {
    if (!this.rpcDotEl) return;
    try {
      const status = await this.ipc.invoke('ea:rpc-status');
      this.rpcDotEl.className = 'ea-rpc-dot';
      if (status?.state === 'connected') {
        this.rpcDotEl.classList.add('is-connected');
        this.rpcDotEl.title = `Discord RPC: ${status.user || t('rpcConnected')}`;
      } else if (status?.state === 'connecting') {
        this.rpcDotEl.classList.add('is-connecting');
        this.rpcDotEl.title = `Discord RPC: ${t('rpcConnecting')}`;
      } else if (status?.state === 'disabled') {
        this.rpcDotEl.title = `Discord RPC: ${t('rpcDisabled')}`;
      } else if (status?.state === 'no_client_id') {
        this.rpcDotEl.title = `Discord RPC: ${t('rpcNoId')}`;
      } else {
        this.rpcDotEl.title = `Discord RPC: ${t('rpcError')}`;
      }
    } catch {}
  }

  _syncThemeToMain() {
    const push = () => {
      const mode = document.documentElement?.dataset?.theme === 'light' ? 'light' : 'dark';
      try { this.ipc.send('ea:theme-change', mode); } catch {}
    };
    push();
    try {
      const obs = new MutationObserver(push);
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch {}
  }

  _applyGlass(cfg, overrideOpacity = null) {
    const root = document.documentElement;
    if (!root) return;
    const enabled = cfg?.glassBackground !== false;
    root.classList.toggle('ea-glass', enabled);
    const raw = overrideOpacity !== null ? Number(overrideOpacity) : Number(cfg?.glassOpacity);
    const pct = Number.isFinite(raw) ? raw : 60;
    const alpha = Math.max(0, Math.min(95, pct)) / 100;
    // Blocks stay denser than the backdrop so cards remain readable at any slider value
    const cardAlpha = Math.min(0.96, 0.30 + alpha * 0.70);
    const barAlpha = Math.min(0.97, 0.45 + alpha * 0.55);
    root.style.setProperty('--ea-glass-a', alpha.toFixed(2));
    root.style.setProperty('--ea-glass-card-a', cardAlpha.toFixed(2));
    root.style.setProperty('--ea-glass-bar-a', barAlpha.toFixed(2));
  }

  _mountTitlebar() {
    if (this.titlebarEl) return;
    const isCustom = this.config?.customTitlebar !== false;
    document.body?.classList.add('ea-has-titlebar');
    document.body?.classList.toggle('ea-native-frame', !isCustom);

    this.rpcDotEl = el('span', { className: 'ea-rpc-dot', title: 'Discord RPC' });
    this.lyricsBtnEl = el('button', {
      type: 'button',
      className: 'ea-tb-btn',
      onClick: () => this.toggleLyrics(),
    }, [`[${t('btnLyrics')}]`]);

    this.eqBtnEl = el('button', {
      type: 'button',
      className: 'ea-tb-btn',
      onClick: () => this.openEq(),
    }, [`[${t('btnEq')}]`]);

    const settingsLabel = isCustom ? t('btnSettings') : t('settingsTitle');
    const settingsBtn = el('button', {
      type: 'button',
      className: 'ea-tb-btn',
      title: 'Ctrl+,',
      onClick: () => this.openSettings(),
    }, [el('span', { text: `[${settingsLabel}]` }), this.rpcDotEl]);

    const leftChildren = [];
    if (isCustom) {
      leftChildren.push(el('span', { className: 'ea-tb-brand', text: 'ethernetangel' }));
    }
    leftChildren.push(
      el('div', { className: 'ea-tb-nodrag' }, [
        el('button', { type: 'button', className: 'ea-tb-nav', title: 'Back', text: '←', onClick: () => this.ipc.invoke('ea:nav-back') }),
        el('button', { type: 'button', className: 'ea-tb-nav', title: 'Forward', text: '→', onClick: () => this.ipc.invoke('ea:nav-forward') }),
        el('button', { type: 'button', className: 'ea-tb-nav', title: 'Reload', text: '↻', onClick: () => this.ipc.invoke('ea:nav-reload') }),
      ])
    );

    const rightChildren = [
      el('div', { className: 'ea-tb-tools ea-tb-nodrag' }, [
        this.lyricsBtnEl,
        this.eqBtnEl,
        settingsBtn,
      ]),
    ];

    if (isCustom) {
      this.maxBtnEl = el('button', {
        type: 'button',
        className: 'ea-tb-winbtn',
        title: 'Maximize',
        text: '□',
        onClick: async () => {
          const isMax = await this.ipc.invoke('ea:window-maximize');
          if (this.maxBtnEl) this.maxBtnEl.textContent = isMax ? '❐' : '□';
        },
      });
      rightChildren.push(
        el('div', { className: 'ea-tb-winbtns ea-tb-nodrag' }, [
          el('button', { type: 'button', className: 'ea-tb-winbtn', title: 'Minimize', text: '—', onClick: () => this.ipc.invoke('ea:window-minimize') }),
          this.maxBtnEl,
          el('button', { type: 'button', className: 'ea-tb-winbtn ea-tb-close', title: 'Close', text: '×', onClick: () => this.ipc.invoke('ea:window-close') }),
        ])
      );
    }

    this.titlebarEl = el('div', {
      id: 'ea-desktop-titlebar',
      className: isCustom ? '' : 'is-native-frame',
    }, [
      el('div', { className: 'ea-tb-left' }, leftChildren),
      el('div', { className: 'ea-tb-right' }, rightChildren),
    ]);

    document.body?.appendChild(this.titlebarEl);
    if (isCustom) {
      this.ipc.invoke('ea:window-is-maximized').then((isMax) => {
        if (this.maxBtnEl) this.maxBtnEl.textContent = isMax ? '❐' : '□';
      }).catch(() => {});
    }
    this._syncTitlebarState();
  }

  _injectProfileDialogLink() {
    const inject = () => {
      const dialog = document.getElementById('profile-dialog');
      const body = dialog?.querySelector('.modal-body');
      if (!body || body.querySelector('#ea-profile-desktop-row')) return false;
      const row = el('div', { id: 'ea-profile-desktop-row', className: 'ea-profile-desktop-row' }, [
        el('span', { className: 'ea-profile-desktop-label', text: 'Desktop' }),
        el('button', {
          type: 'button',
          className: 'ea-ui-btn ea-btn-primary',
          text: `[${t('settingsTitle')}]`,
          onClick: () => {
            try {
              if (typeof dialog.close === 'function' && dialog.open) dialog.close();
            } catch {}
            this.openSettings();
          },
        }),
      ]);
      body.appendChild(row);
      return true;
    };

    if (inject()) return;
    if (!document.body || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => {
      if (inject()) obs.disconnect();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => obs.disconnect(), 10000);
  }

  _syncTitlebarState() {
    if (this.eqBtnEl) {
      this.eqBtnEl.classList.toggle('is-active', Boolean(this.config?.equalizer?.enabled));
    }
    if (this.lyricsBtnEl && this.lyricsDrawerEl) {
      this.lyricsBtnEl.classList.toggle('is-active', !this.lyricsDrawerEl.hidden);
    }
  }

  /* ===== Synced Lyrics Drawer ===== */
  _mountLyricsDrawer() {
    if (this.lyricsDrawerEl) return;
    this.lyricsSubEl = el('div', { className: 'ea-drawer-sub', text: '—' });
    this.lyricsBadgeEl = el('span', { text: '' });
    this.lyricsOffsetEl = el('span', { text: '0.0s' });
    this.lyricsBodyEl = el('div', { className: 'ea-drawer-body' });

    const adjustOffset = async (deltaMs) => {
      const next = Math.max(-30000, Math.min(30000, (this.config?.lyrics?.offsetMs || 0) + deltaMs));
      this.config = await this.ipc.invoke('ea:update-config', { lyrics: { offsetMs: next } });
      this._updateOffsetLabel();
      this._syncActiveLyricLine(this.currentPlayback);
    };

    this.lyricsDrawerEl = el('aside', { id: 'ea-lyrics-drawer', hidden: true }, [
      el('div', { className: 'ea-drawer-head' }, [
        el('div', {}, [
          el('h2', { className: 'ea-drawer-title', text: t('lyricsTitle') }),
          this.lyricsSubEl,
        ]),
        el('button', { type: 'button', className: 'ea-ui-btn', text: `[${t('btnClose')}]`, onClick: () => this.closeLyrics() }),
      ]),
      el('div', { className: 'ea-drawer-controls' }, [
        this.lyricsBadgeEl,
        el('div', { className: 'ea-drawer-offset' }, [
          el('span', { text: `${t('lyricsOffset')}:` }),
          el('button', { type: 'button', className: 'ea-ui-btn', text: '[-0.5]', onClick: () => adjustOffset(-500) }),
          this.lyricsOffsetEl,
          el('button', { type: 'button', className: 'ea-ui-btn', text: '[+0.5]', onClick: () => adjustOffset(500) }),
          el('button', { type: 'button', className: 'ea-ui-btn', text: '↻', title: t('lyricsRetry'), onClick: () => this._loadLyrics(this.currentPlayback, true) }),
        ]),
      ]),
      this.lyricsBodyEl,
    ]);

    document.body?.appendChild(this.lyricsDrawerEl);
    this._updateOffsetLabel();
  }

  _updateOffsetLabel() {
    if (!this.lyricsOffsetEl) return;
    const sec = ((this.config?.lyrics?.offsetMs || 0) / 1000).toFixed(1);
    this.lyricsOffsetEl.textContent = `${Number(sec) > 0 ? '+' : ''}${sec}s`;
  }

  toggleLyrics() {
    if (!this.lyricsDrawerEl) return;
    if (this.lyricsDrawerEl.hidden) this.openLyrics();
    else this.closeLyrics();
  }

  openLyrics() {
    if (!this.lyricsDrawerEl) return;
    this.lyricsDrawerEl.hidden = false;
    this._syncTitlebarState();
    this._updateOffsetLabel();
    this._loadLyrics(this.currentPlayback, false);
  }

  closeLyrics() {
    if (!this.lyricsDrawerEl) return;
    this.lyricsDrawerEl.hidden = true;
    this._syncTitlebarState();
  }

  _onPlaybackTick(snap) {
    if (!this.lyricsDrawerEl || this.lyricsDrawerEl.hidden) return;
    const key = snap?.title ? `${snap.artist || ''}::${snap.title}` : '';
    if (key !== this.lyricsTrackKey && this.config?.lyrics?.enabled !== false) {
      this._loadLyrics(snap, false);
    } else {
      this._syncActiveLyricLine(snap);
    }
  }

  async _loadLyrics(snap, force = false) {
    if (!this.lyricsBodyEl) return;
    this.lyricsLineEls = [];
    this.lyricsActiveIdx = -1;

    if (!snap || !snap.title) {
      this.lyricsTrackKey = '';
      this.lyricsData = null;
      this.lyricsSubEl.textContent = '—';
      this.lyricsBadgeEl.textContent = '';
      this.lyricsBodyEl.replaceChildren(el('div', { className: 'ea-lyric-status', text: t('lyricsNoTrack') }));
      return;
    }

    const key = `${snap.artist || ''}::${snap.title}`;
    if (!force && key === this.lyricsTrackKey && this.lyricsData) {
      this._syncActiveLyricLine(snap);
      return;
    }
    this.lyricsTrackKey = key;
    this.lyricsSubEl.textContent = [snap.title, snap.artist].filter(Boolean).join(' · ');
    this.lyricsBadgeEl.textContent = '';
    this.lyricsBodyEl.replaceChildren(el('div', { className: 'ea-lyric-status', text: t('lyricsLoading') }));

    const data = await this.ipc.invoke('ea:lyrics-fetch', {
      title: snap.title,
      artist: snap.artist,
      duration: snap.duration,
      force,
    });

    // Guard against track change during await
    if (this.lyricsTrackKey !== key) return;
    this.lyricsData = data;

    if (!data || !data.found) {
      this.lyricsBodyEl.replaceChildren(
        el('div', { className: 'ea-lyric-status', text: data?.error ? `${t('lyricsNotFound')} (${data.error})` : t('lyricsNotFound') })
      );
      return;
    }

    if (data.instrumental) {
      this.lyricsBadgeEl.textContent = 'instrumental';
      this.lyricsBodyEl.replaceChildren(el('div', { className: 'ea-lyric-status', text: t('lyricsInstrumental') }));
      return;
    }

    if (Array.isArray(data.synced) && data.synced.length > 0) {
      this.lyricsBadgeEl.textContent = t('lyricsSyncedBadge');
      const frag = document.createDocumentFragment();
      this.lyricsLineEls = data.synced.map((line, idx) => {
        const btn = el('button', {
          type: 'button',
          className: 'ea-lyric-line',
          text: line.text || '♪',
          dataset: { idx, time: line.time },
          onClick: () => {
            const offsetSec = (this.config?.lyrics?.offsetMs || 0) / 1000;
            this.tracker.seekTo(Math.max(0, line.time - offsetSec));
          },
        });
        frag.appendChild(btn);
        return btn;
      });
      this.lyricsBodyEl.replaceChildren(frag);
      this._syncActiveLyricLine(this.currentPlayback);
      return;
    }

    if (data.plain) {
      this.lyricsBadgeEl.textContent = t('lyricsPlainBadge');
      this.lyricsBodyEl.replaceChildren(el('pre', { className: 'ea-lyric-plain', text: data.plain }));
      return;
    }

    this.lyricsBodyEl.replaceChildren(el('div', { className: 'ea-lyric-status', text: t('lyricsNotFound') }));
  }

  _syncActiveLyricLine(snap) {
    if (!snap || !this.lyricsData?.synced || this.lyricsLineEls.length === 0) return;
    const offsetSec = (this.config?.lyrics?.offsetMs || 0) / 1000;
    const pos = (Number(snap.currentTime) || 0) + offsetSec;
    const lines = this.lyricsData.synced;

    let activeIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (pos + 0.12 >= lines[i].time) activeIdx = i;
      else break;
    }
    if (activeIdx === this.lyricsActiveIdx) return;
    this.lyricsActiveIdx = activeIdx;

    this.lyricsLineEls.forEach((btn, idx) => {
      btn.classList.toggle('is-active', idx === activeIdx);
      btn.classList.toggle('is-past', activeIdx >= 0 && idx < activeIdx);
    });

    if (activeIdx >= 0 && this.lyricsLineEls[activeIdx]) {
      this.lyricsLineEls[activeIdx].scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  /* ===== 10-Band Equalizer Modal ===== */
  _mountEqModal() {
    if (this.eqModalEl) return;

    const enableCheck = el('input', { type: 'checkbox' });
    const preampSlider = el('input', { type: 'range', className: 'ea-eq-slider', min: -12, max: 12, step: 0.5 });
    const preampDb = el('span', { className: 'ea-eq-db', text: '0.0' });
    const bandSliders = [];
    const bandDbs = [];
    const presetBtns = {};

    const saveEq = async (patch) => {
      const nextEq = {
        enabled: enableCheck.checked,
        preset: this.config?.equalizer?.preset || 'flat',
        preamp: Number(preampSlider.value) || 0,
        bands: bandSliders.map((s) => Number(s.value) || 0),
        ...patch,
      };
      this.audio.applyEqConfig(nextEq);
      this.config = await this.ipc.invoke('ea:update-config', { equalizer: nextEq });
      this._syncTitlebarState();
      this._syncEqControls();
    };

    enableCheck.addEventListener('change', () => saveEq({ enabled: enableCheck.checked }));
    preampSlider.addEventListener('input', () => {
      preampDb.textContent = `${Number(preampSlider.value) > 0 ? '+' : ''}${Number(preampSlider.value).toFixed(1)}`;
      this.audio.applyEqConfig({
        enabled: enableCheck.checked,
        preset: 'custom',
        preamp: Number(preampSlider.value) || 0,
        bands: bandSliders.map((s) => Number(s.value) || 0),
      });
    });
    preampSlider.addEventListener('change', () => saveEq({ preset: 'custom' }));

    const eqCols = [
      el('div', { className: 'ea-eq-col ea-eq-preamp' }, [
        preampDb,
        el('div', { className: 'ea-eq-slider-wrap' }, [preampSlider]),
        el('span', { className: 'ea-eq-freq', text: 'PRE' }),
      ]),
    ];

    EQ_LABELS.forEach((label, idx) => {
      const slider = el('input', { type: 'range', className: 'ea-eq-slider', min: -12, max: 12, step: 0.5 });
      const dbLabel = el('span', { className: 'ea-eq-db', text: '0.0' });
      slider.addEventListener('input', () => {
        const v = Number(slider.value) || 0;
        dbLabel.textContent = `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
        this.audio.applyEqConfig({
          enabled: enableCheck.checked,
          preset: 'custom',
          preamp: Number(preampSlider.value) || 0,
          bands: bandSliders.map((s) => Number(s.value) || 0),
        });
      });
      slider.addEventListener('change', () => saveEq({ preset: 'custom' }));
      bandSliders.push(slider);
      bandDbs.push(dbLabel);
      eqCols.push(el('div', { className: 'ea-eq-col' }, [
        dbLabel,
        el('div', { className: 'ea-eq-slider-wrap' }, [slider]),
        el('span', { className: 'ea-eq-freq', text: label }),
      ]));
    });

    const presetRow = el('div', { className: 'ea-eq-presets' });
    for (const [name, bands] of Object.entries(EQ_PRESETS)) {
      const btn = el('button', {
        type: 'button',
        className: 'ea-ui-btn',
        text: `[${name}]`,
        onClick: () => {
          bands.forEach((v, i) => {
            bandSliders[i].value = String(v);
            bandDbs[i].textContent = `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
          });
          enableCheck.checked = true;
          saveEq({ enabled: true, preset: name, bands: bands.slice() });
        },
      });
      presetBtns[name] = btn;
      presetRow.appendChild(btn);
    }

    this.eqControls = { enableCheck, preampSlider, preampDb, bandSliders, bandDbs, presetBtns };

    const modal = el('div', { className: 'ea-modal' }, [
      el('div', { className: 'ea-modal-head' }, [
        el('h2', { text: t('eqTitle') }),
        el('button', { type: 'button', className: 'ea-ui-btn', text: `[${t('btnClose')}]`, onClick: () => this.closeEq() }),
      ]),
      el('div', { className: 'ea-modal-body' }, [
        el('div', { className: 'ea-row', style: 'justify-content:space-between' }, [
          el('label', { className: 'ea-check' }, [enableCheck, el('span', { text: t('eqEnable') })]),
          el('button', {
            type: 'button',
            className: 'ea-ui-btn',
            text: `[${t('eqReset')}]`,
            onClick: () => {
              preampSlider.value = '0';
              preampDb.textContent = '0.0';
              bandSliders.forEach((s, i) => {
                s.value = '0';
                bandDbs[i].textContent = '0.0';
              });
              saveEq({ preset: 'flat', preamp: 0, bands: EQ_PRESETS.flat.slice() });
            },
          }),
        ]),
        presetRow,
        el('div', { className: 'ea-eq-grid' }, eqCols),
      ]),
    ]);

    this.eqModalEl = el('div', {
      id: 'ea-eq-modal',
      className: 'ea-modal-backdrop',
      hidden: true,
      onClick: (e) => {
        if (e.target === this.eqModalEl) this.closeEq();
      },
    }, [modal]);

    document.body?.appendChild(this.eqModalEl);
    this._syncEqControls();
  }

  _syncEqControls() {
    if (!this.eqControls) return;
    const eq = this.config?.equalizer || {};
    const bands = Array.isArray(eq.bands) ? eq.bands : EQ_PRESETS.flat;
    const { enableCheck, preampSlider, preampDb, bandSliders, bandDbs, presetBtns } = this.eqControls;

    enableCheck.checked = Boolean(eq.enabled);
    const preamp = Number(eq.preamp) || 0;
    preampSlider.value = String(preamp);
    preampDb.textContent = `${preamp > 0 ? '+' : ''}${preamp.toFixed(1)}`;
    bandSliders.forEach((s, i) => {
      const v = Number(bands[i]) || 0;
      s.value = String(v);
      bandDbs[i].textContent = `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
    });
    for (const [name, btn] of Object.entries(presetBtns)) {
      btn.classList.toggle('is-active', eq.preset === name);
    }
  }

  openEq() {
    if (!this.eqModalEl) return;
    this.closeSettings();
    this._syncEqControls();
    this.eqModalEl.hidden = false;
  }

  closeEq() {
    if (!this.eqModalEl) return;
    this.eqModalEl.hidden = true;
  }

  /* ===== Desktop Settings Modal ===== */
  _mountSettingsModal() {
    if (this.settingsModalEl) return;

    const serverInput = el('input', { type: 'url', className: 'ea-input', placeholder: 'https://ethernetangel.com' });
    const chkMinToTray = el('input', { type: 'checkbox' });
    const chkStartMin = el('input', { type: 'checkbox' });
    const chkAutostart = el('input', { type: 'checkbox' });
    const chkCustomTb = el('input', { type: 'checkbox' });
    const chkGlassBg = el('input', { type: 'checkbox' });
    const glassOpacitySlider = el('input', { type: 'range', min: 0, max: 95, step: 1 });
    const glassOpacityVal = el('span', { className: 'ea-range-val', text: '60%' });
    glassOpacitySlider.addEventListener('input', () => {
      const raw = Number(glassOpacitySlider.value);
      const val = Number.isFinite(raw) ? raw : 60;
      glassOpacityVal.textContent = `${val}%`;
      this._applyGlass({ ...this.config, glassBackground: chkGlassBg.checked }, val);
    });
    chkGlassBg.addEventListener('change', () => {
      glassOpacitySlider.disabled = !chkGlassBg.checked;
    });

    const chkRpcEnabled = el('input', { type: 'checkbox' });
    const rpcClientIdInput = el('input', { type: 'text', className: 'ea-input', placeholder: t('rpcDefaultPlaceholder') });
    const chkRpcTs = el('input', { type: 'checkbox' });
    const chkRpcBtn = el('input', { type: 'checkbox' });
    const chkRpcClear = el('input', { type: 'checkbox' });
    const rpcStatusPill = el('span', { className: 'ea-status-pill', text: '—' });

    const chkLfmEnabled = el('input', { type: 'checkbox' });
    const lfmKeyInput = el('input', { type: 'text', className: 'ea-input', autocomplete: 'off' });
    const lfmSecretInput = el('input', { type: 'password', className: 'ea-input', autocomplete: 'off' });
    const lfmStatusPill = el('span', { className: 'ea-status-pill', text: '—' });
    const lfmMetaEl = el('p', { className: 'ea-hint', text: '' });
    const lfmAuthBtn = el('button', { type: 'button', className: 'ea-ui-btn ea-btn-primary', text: `[${t('lfmStartAuth')}]` });
    const lfmCompleteBtn = el('button', { type: 'button', className: 'ea-ui-btn ea-btn-primary', text: `[${t('lfmCompleteAuth')}]`, hidden: true });
    const lfmDisconnectBtn = el('button', { type: 'button', className: 'ea-ui-btn', text: `[${t('lfmDisconnect')}]`, hidden: true });

    const chkHkEnabled = el('input', { type: 'checkbox' });
    const hkPlayInput = el('input', { type: 'text', className: 'ea-input' });
    const hkNextInput = el('input', { type: 'text', className: 'ea-input' });
    const hkPrevInput = el('input', { type: 'text', className: 'ea-input' });
    const hkLyricsInput = el('input', { type: 'text', className: 'ea-input' });

    const chkLyricsEnabled = el('input', { type: 'checkbox' });
    const msgEl = el('span', { className: 'ea-msg', text: '' });

    const showMsg = (text) => {
      msgEl.textContent = text;
      setTimeout(() => {
        if (msgEl.textContent === text) msgEl.textContent = '';
      }, 3200);
    };

    const refreshStatuses = async () => {
      try {
        const rs = await this.ipc.invoke('ea:rpc-status');
        rpcStatusPill.className = 'ea-status-pill';
        if (rs?.state === 'connected') {
          rpcStatusPill.classList.add('is-ok');
          rpcStatusPill.textContent = `${t('rpcConnected')}${rs.user ? `: ${rs.user}` : ''}`;
        } else if (rs?.state === 'connecting') rpcStatusPill.textContent = t('rpcConnecting');
        else if (rs?.state === 'no_client_id') rpcStatusPill.textContent = t('rpcNoId');
        else if (rs?.state === 'disabled') rpcStatusPill.textContent = t('rpcDisabled');
        else rpcStatusPill.textContent = rs?.error ? `${t('rpcError')}` : t('rpcError');
      } catch {}

      try {
        const ls = await this.ipc.invoke('ea:lastfm-status');
        lfmStatusPill.className = 'ea-status-pill';
        if (ls?.connected) {
          lfmStatusPill.classList.add('is-ok');
          lfmStatusPill.textContent = `${t('lfmConnectedAs')} ${ls.username}`;
          lfmDisconnectBtn.hidden = false;
          lfmAuthBtn.hidden = true;
          lfmCompleteBtn.hidden = true;
        } else {
          lfmStatusPill.textContent = t('lfmNotConnected');
          lfmDisconnectBtn.hidden = true;
          lfmAuthBtn.hidden = false;
          lfmCompleteBtn.hidden = !this.pendingLastfmToken;
        }
        const metaParts = [];
        if (ls?.lastScrobbled) metaParts.push(`${t('lfmLastScrobbled')}: ${ls.lastScrobbled}`);
        if (ls?.lastError) metaParts.push(ls.lastError);
        lfmMetaEl.textContent = metaParts.join(' · ');
      } catch {}
    };

    const populate = () => {
      const c = this.config || {};
      serverInput.value = c.serverUrl || 'https://ethernetangel.com';
      chkMinToTray.checked = c.minimizeToTray !== false;
      chkStartMin.checked = Boolean(c.startMinimized);
      chkAutostart.checked = Boolean(c.autoLaunch);
      chkCustomTb.checked = c.customTitlebar !== false;
      chkGlassBg.checked = c.glassBackground !== false;
      const gPct = Number.isFinite(Number(c.glassOpacity)) ? Number(c.glassOpacity) : 60;
      glassOpacitySlider.value = String(gPct);
      glassOpacityVal.textContent = `${gPct}%`;
      glassOpacitySlider.disabled = !chkGlassBg.checked;

      const d = c.discordRpc || {};
      chkRpcEnabled.checked = d.enabled !== false;
      rpcClientIdInput.value = (d.clientId && d.clientId !== '1586761178103947397') ? d.clientId : '';
      chkRpcTs.checked = d.showTimestamps !== false;
      chkRpcBtn.checked = d.showButton !== false;
      chkRpcClear.checked = Boolean(d.clearOnPause);

      const l = c.lastfm || {};
      chkLfmEnabled.checked = Boolean(l.enabled);
      lfmKeyInput.value = l.apiKey || '';
      lfmSecretInput.value = l.apiSecret || '';

      const hk = c.hotkeys || {};
      chkHkEnabled.checked = hk.enabled !== false;
      hkPlayInput.value = hk.playPause || 'CommandOrControl+Alt+Space';
      hkNextInput.value = hk.next || 'CommandOrControl+Alt+Right';
      hkPrevInput.value = hk.prev || 'CommandOrControl+Alt+Left';
      hkLyricsInput.value = hk.lyrics || 'CommandOrControl+Alt+L';

      chkLyricsEnabled.checked = c.lyrics?.enabled !== false;
      refreshStatuses();
    };

    lfmAuthBtn.addEventListener('click', async () => {
      try {
        const apiKey = lfmKeyInput.value.trim();
        const apiSecret = lfmSecretInput.value.trim();
        const res = await this.ipc.invoke('ea:lastfm-start-auth', { apiKey, apiSecret });
        this.pendingLastfmToken = res.token;
        this.pendingLastfmCreds = { apiKey, apiSecret };
        lfmCompleteBtn.hidden = false;
        showMsg('Подтвердите доступ в браузере и нажмите «Подтвердить вход».');
      } catch (err) {
        showMsg(err?.message || 'Last.fm error');
      }
    });

    lfmCompleteBtn.addEventListener('click', async () => {
      try {
        const apiKey = this.pendingLastfmCreds?.apiKey || lfmKeyInput.value.trim();
        const apiSecret = this.pendingLastfmCreds?.apiSecret || lfmSecretInput.value.trim();
        await this.ipc.invoke('ea:lastfm-complete-auth', {
          apiKey,
          apiSecret,
          token: this.pendingLastfmToken,
        });
        this.pendingLastfmToken = null;
        this.pendingLastfmCreds = null;
        this.config = await this.ipc.invoke('ea:get-config');
        populate();
        showMsg(t('saved'));
      } catch (err) {
        showMsg(err?.message || 'Last.fm auth failed');
      }
    });

    lfmDisconnectBtn.addEventListener('click', async () => {
      await this.ipc.invoke('ea:lastfm-disconnect');
      this.config = await this.ipc.invoke('ea:get-config');
      populate();
    });

    const saveAll = async () => {
      const prevCustomTb = this.config?.customTitlebar !== false;
      const prevGlassBg = this.config?.glassBackground !== false;
      const patch = {
        serverUrl: serverInput.value.trim(),
        minimizeToTray: chkMinToTray.checked,
        startMinimized: chkStartMin.checked,
        autoLaunch: chkAutostart.checked,
        customTitlebar: chkCustomTb.checked,
        glassBackground: chkGlassBg.checked,
        glassOpacity: Number.isFinite(Number(glassOpacitySlider.value)) ? Number(glassOpacitySlider.value) : 60,
        discordRpc: {
          enabled: chkRpcEnabled.checked,
          clientId: rpcClientIdInput.value.trim(),
          showTimestamps: chkRpcTs.checked,
          showButton: chkRpcBtn.checked,
          clearOnPause: chkRpcClear.checked,
        },
        lastfm: {
          enabled: chkLfmEnabled.checked,
          apiKey: lfmKeyInput.value.trim(),
          apiSecret: lfmSecretInput.value.trim(),
        },
        hotkeys: {
          enabled: chkHkEnabled.checked,
          playPause: hkPlayInput.value.trim(),
          next: hkNextInput.value.trim(),
          prev: hkPrevInput.value.trim(),
          lyrics: hkLyricsInput.value.trim(),
        },
        lyrics: {
          enabled: chkLyricsEnabled.checked,
        },
      };
      this.config = await this.ipc.invoke('ea:update-config', patch);
      this._syncTitlebarState();
      refreshStatuses();
      showMsg(t('saved'));
      if (prevCustomTb !== this.config.customTitlebar || prevGlassBg !== this.config.glassBackground) {
        await this.ipc.invoke('ea:recreate-window');
      }
    };

    const modal = el('div', { className: 'ea-modal' }, [
      el('div', { className: 'ea-modal-head' }, [
        el('h2', { text: t('settingsTitle') }),
        el('button', { type: 'button', className: 'ea-ui-btn', text: `[${t('btnClose')}]`, onClick: () => this.closeSettings() }),
      ]),
      el('div', { className: 'ea-modal-body' }, [
        el('div', { className: 'ea-sec' }, [
          el('div', { className: 'ea-sec-title', text: t('secServer') }),
          el('label', { className: 'ea-field' }, [
            el('span', { className: 'ea-field-label', text: t('serverUrlLabel') }),
            serverInput,
          ]),
          el('div', { className: 'ea-row' }, [
            el('button', { type: 'button', className: 'ea-ui-btn', text: `[${t('serverProd')}]`, onClick: () => { serverInput.value = 'https://ethernetangel.com'; } }),
            el('button', { type: 'button', className: 'ea-ui-btn', text: `[${t('serverLocal')}]`, onClick: () => { serverInput.value = 'http://127.0.0.1:3000'; } }),
            el('button', { type: 'button', className: 'ea-ui-btn ea-btn-primary', text: `[${t('serverConnect')}]`, onClick: () => saveAll() }),
          ]),
        ]),

        el('div', { className: 'ea-sec' }, [
          el('div', { className: 'ea-sec-title', text: t('secWindow') }),
          el('label', { className: 'ea-check' }, [chkMinToTray, el('span', { text: t('optMinToTray') })]),
          el('label', { className: 'ea-check' }, [chkStartMin, el('span', { text: t('optStartMin') })]),
          el('label', { className: 'ea-check' }, [chkAutostart, el('span', { text: t('optAutostart') })]),
          el('label', { className: 'ea-check' }, [chkCustomTb, el('span', { text: t('optCustomTitlebar') })]),
          el('label', { className: 'ea-check' }, [chkGlassBg, el('span', { text: t('optGlassBg') })]),
          el('label', { className: 'ea-range-row' }, [
            el('span', { text: t('optGlassOpacity') }),
            glassOpacitySlider,
            glassOpacityVal,
          ]),
        ]),

        el('div', { className: 'ea-sec' }, [
          el('div', { className: 'ea-sec-title' }, [el('span', { text: t('secRpc') }), rpcStatusPill]),
          el('label', { className: 'ea-check' }, [chkRpcEnabled, el('span', { text: t('optRpcEnable') })]),
          el('label', { className: 'ea-check' }, [chkRpcTs, el('span', { text: t('optRpcTimestamps') })]),
          el('label', { className: 'ea-check' }, [chkRpcBtn, el('span', { text: t('optRpcButton') })]),
          el('label', { className: 'ea-check' }, [chkRpcClear, el('span', { text: t('optRpcClearPause') })]),
          el('label', { className: 'ea-field' }, [
            el('span', { className: 'ea-field-label', text: t('rpcClientId') }),
            rpcClientIdInput,
          ]),
        ]),

        el('div', { className: 'ea-sec' }, [
          el('div', { className: 'ea-sec-title' }, [el('span', { text: t('secLastfm') }), lfmStatusPill]),
          el('label', { className: 'ea-check' }, [chkLfmEnabled, el('span', { text: t('optLfmEnable') })]),
          el('div', { className: 'ea-grid-2' }, [
            el('label', { className: 'ea-field' }, [
              el('span', { className: 'ea-field-label' }, [
                el('span', { text: t('lfmApiKey') }),
                el('button', {
                  type: 'button',
                  className: 'ea-ui-btn',
                  text: t('lfmPortal'),
                  onClick: () => this.ipc.invoke('ea:open-external', 'https://www.last.fm/api/account/create'),
                }),
              ]),
              lfmKeyInput,
            ]),
            el('label', { className: 'ea-field' }, [
              el('span', { className: 'ea-field-label', text: t('lfmApiSecret') }),
              lfmSecretInput,
            ]),
          ]),
          el('div', { className: 'ea-row' }, [lfmAuthBtn, lfmCompleteBtn, lfmDisconnectBtn]),
          lfmMetaEl,
        ]),

        el('div', { className: 'ea-sec' }, [
          el('div', { className: 'ea-sec-title', text: t('secHotkeys') }),
          el('label', { className: 'ea-check' }, [chkHkEnabled, el('span', { text: t('optHkEnable') })]),
          el('div', { className: 'ea-grid-2' }, [
            el('label', { className: 'ea-field' }, [el('span', { className: 'ea-field-label', text: t('hkPlayPause') }), hkPlayInput]),
            el('label', { className: 'ea-field' }, [el('span', { className: 'ea-field-label', text: t('hkNext') }), hkNextInput]),
            el('label', { className: 'ea-field' }, [el('span', { className: 'ea-field-label', text: t('hkPrev') }), hkPrevInput]),
            el('label', { className: 'ea-field' }, [el('span', { className: 'ea-field-label', text: t('hkLyrics') }), hkLyricsInput]),
          ]),
          el('div', { className: 'ea-row', style: 'justify-content:space-between' }, [
            el('p', { className: 'ea-hint', text: t('hkHint') }),
            el('button', {
              type: 'button',
              className: 'ea-ui-btn',
              text: `[${t('hkReset')}]`,
              onClick: () => {
                hkPlayInput.value = 'CommandOrControl+Alt+Space';
                hkNextInput.value = 'CommandOrControl+Alt+Right';
                hkPrevInput.value = 'CommandOrControl+Alt+Left';
                hkLyricsInput.value = 'CommandOrControl+Alt+L';
              },
            }),
          ]),
        ]),

        el('div', { className: 'ea-sec' }, [
          el('div', { className: 'ea-sec-title', text: t('secLyrics') }),
          el('label', { className: 'ea-check' }, [chkLyricsEnabled, el('span', { text: t('optLyricsEnable') })]),
        ]),
      ]),
      el('div', { className: 'ea-modal-foot' }, [
        msgEl,
        el('button', { type: 'button', className: 'ea-ui-btn', text: `[${t('btnClose')}]`, onClick: () => this.closeSettings() }),
        el('button', { type: 'button', className: 'ea-ui-btn ea-btn-primary', text: `[${t('btnSave')}]`, onClick: () => saveAll() }),
      ]),
    ]);

    this.settingsModalEl = el('div', {
      id: 'ea-settings-modal',
      className: 'ea-modal-backdrop',
      hidden: true,
      onClick: (e) => {
        if (e.target === this.settingsModalEl) this.closeSettings();
      },
    }, [modal]);

    this._populateSettings = populate;
    this._refreshSettingsStatuses = refreshStatuses;
    document.body?.appendChild(this.settingsModalEl);
  }

  openSettings() {
    if (!this.settingsModalEl) return;
    this.closeEq();
    this._populateSettings?.();
    this.settingsModalEl.hidden = false;
    if (!this.settingsStatusTimer) {
      this.settingsStatusTimer = setInterval(() => this._refreshSettingsStatuses?.(), 3000);
    }
  }

  closeSettings() {
    if (!this.settingsModalEl) return;
    this.settingsModalEl.hidden = true;
    if (this.settingsStatusTimer) {
      clearInterval(this.settingsStatusTimer);
      this.settingsStatusTimer = null;
    }
  }
}

module.exports = { DesktopOverlayUI };
