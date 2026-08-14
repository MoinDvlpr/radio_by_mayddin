'use client';

import { useEffect } from 'react';

const FALLBACK_LOGO = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><rect width="24" height="24" rx="6" fill="#f4f4f5"/><path d="M7 15a5 5 0 0 1 10 0" stroke="#9ca3af" stroke-width="1.6" fill="none"/><circle cx="12" cy="15" r="1.6" fill="#9ca3af"/><path d="M12 15V6l6-2" stroke="#9ca3af" stroke-width="1.6" fill="none"/></svg>'
);

export default function Page() {
  useEffect(() => {
    if (window.__radioAppInitialized) return;
    window.__radioAppInitialized = true;

    const CONFIG = {
      mirrors: ['de1.api.radio-browser.info','de2.api.radio-browser.info','at1.api.radio-browser.info','nl1.api.radio-browser.info'],
      topClickCount: 500,
      maxRetries: 3,
      globeMaxPoints: 4000
    };

    const KNOWN_CODECS = new Set(['MP3','AAC','AAC+','AACP','OGG','VORBIS','OGG VORBIS','FLAC','OPUS','WMA','MP4A','MPEG']);

    const sleepMs = ms => new Promise(r => setTimeout(r, ms));

    const state = {
      allStations: [],
      filtered: [],
      filters: { country: 'all', genre: 'all', favoritesOnly: false, search: '' },
      favorites: new Set(safeJsonParse(localStorage.getItem('gr_favorites'), [])),
      selectedUuid: null,
      volume: clampNum(Number(localStorage.getItem('gr_volume')), 0, 100, 70),
      sleepTimeout: null,
      sleepInterval: null,
      sleepEndsAt: null,
      renderedCount: 0,
      renderStep: 90,
      loading: true,
      loadedAll: false,
      theme: localStorage.getItem('gr_theme') || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    };

    function safeJsonParse(str, fallback) {
      try {
        const v = JSON.parse(str);
        return v == null ? fallback : v;
      } catch (_e) {
        return fallback;
      }
    }

    function clampNum(n, min, max, fallback) {
      if (!Number.isFinite(n)) return fallback;
      return Math.min(max, Math.max(min, n));
    }

    const pointsMap = new Map(); // for globe points
    const stationsMap = new Map(); // for all catalog stations
    let io = null;
    let globe = null;
    let paletteSel = 0;
    let paletteResults = [];

    const $ = sel => document.querySelector(sel);
    const cardsGrid = $('#cardsGrid');
    const cardsScroll = $('#cardsScroll');
    const countNum = $('#countNum');
    const totalLine = $('#totalLine');
    const clearFiltersLink = $('#clearFilters');
    const loadProgress = $('#loadProgress');
    const loadProgressText = $('#loadProgressText');
    const countryFilter = $('#countryFilter');
    const genreFilter = $('#genreFilter');
    const favToggle = $('#favToggle');
    const favCount = $('#favCount');
    const searchInput = $('#searchInput');
    const audioEl = $('#audioEl');
    const playBtn = $('#playBtn');
    const playIcon = $('#playIcon');
    const npLogo = $('#npLogo');
    const npName = $('#npName');
    const npSub = $('#npSub');
    const npStatusDot = $('#npStatusDot');
    const volumeSlider = $('#volumeSlider');
    const globeCountEl = $('#globeCount');
    const sleepBtn = $('#sleepBtn');
    const sleepMenu = $('#sleepMenu');
    const sleepLabel = $('#sleepLabel');
    const sleepRemain = $('#sleepRemain');
    const cmdOverlay = $('#cmdOverlay');
    const cmdInput = $('#cmdInput');
    const cmdList = $('#cmdList');
    const themeToggle = $('#themeToggle');
    const themeIcon = $('#themeIcon');

    const SUN_PATH = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>';
    const MOON_PATH = '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>';

    function applyTheme(theme, skipGlobeUpdate) {
      state.theme = theme;
      document.documentElement.setAttribute('data-theme', theme);
      localStorage.setItem('gr_theme', theme);
      themeIcon.innerHTML = theme === 'dark' ? SUN_PATH : MOON_PATH;
      themeToggle.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      if (!skipGlobeUpdate) setGlobeTheme(theme);
    }

    function escapeHtml(str) {
      return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function escapeAttr(str) {
      return escapeHtml(str);
    }

    function cssEscape(s) {
      return String(s).replace(/["\\]/g, '\\$&');
    }

    async function fetchStations() {
      let lastErr = null;
      for (let attempt = 0; attempt < CONFIG.maxRetries; attempt++) {
        const host = CONFIG.mirrors[attempt % CONFIG.mirrors.length];
        try {
          const url = `https://${host}/json/stations/topclick/${CONFIG.topClickCount}`;
          const res = await fetch(url, { headers: { 'User-Agent': 'RadioGlobal/1.0' } });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const data = await res.json();
          if (!Array.isArray(data)) throw new Error('Unexpected payload shape');
          return data;
        } catch (err) {
          lastErr = err;
          await sleepMs(400 * (attempt + 1));
        }
      }
      console.warn('Failed to fetch stations:', lastErr);
      return null;
    }

    function isQualityStation(s) {
      const url = (s.url_resolved || '').trim();
      if (!url) return false;
      if (!(s.name && s.name.trim().length > 0)) return false;
      if ((s.codec || '').toUpperCase() === 'UNKNOWN') return false;
      if (!s.stationuuid) return false;
      return true;
    }

    function normalize(s) {
      const tags = (s.tags || '').split(',').map(t => t.trim()).filter(Boolean);
      const genre = tags[0] ? tags[0].replace(/\b\w/g, c => c.toUpperCase()) : 'General';
      const lat = Number(s.geo_lat);
      const lng = Number(s.geo_long);
      const hasGeo = Number.isFinite(lat) && Number.isFinite(lng)
        && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
        && !(Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001);
      return {
        uuid: s.stationuuid,
        name: (s.name && s.name.trim()) || 'Untitled Station',
        country: (s.country && s.country.trim()) || 'Unknown',
        countrycode: s.countrycode || '',
        tagsList: tags.length ? tags : ['General'],
        genre,
        favicon: (s.favicon && /^https?:\/\//i.test(s.favicon)) ? s.favicon : '',
        url: s.url_resolved || s.url,
        codec: (s.codec || '').toUpperCase(),
        bitrate: s.bitrate || 0,
        lat: hasGeo ? lat : null,
        lng: hasGeo ? lng : null,
        hasGeo,
        votes: s.votes || 0,
        clickcount: s.clickcount || 0,
        language: s.language || ''
      };
    }

    const seenUuids = new Set();
    function ingestStations(rawArr) {
      rawArr.forEach(raw => {
        if (!isQualityStation(raw)) return;
        if (seenUuids.has(raw.stationuuid)) return;
        seenUuids.add(raw.stationuuid);
        const s = normalize(raw);
        state.allStations.push(s);
        stationsMap.set(s.uuid, s);
        if (s.hasGeo && !pointsMap.has(s.uuid)) {
          pointsMap.set(s.uuid, { uuid: s.uuid, lat: s.lat, lng: s.lng, station: s });
        }
      });
    }

    async function loadAllStations() {
      const batch = await fetchStations();
      const hadFailure = batch === null;
      if (!hadFailure && batch.length > 0) {
        ingestStations(batch);
      }
      state.loading = false;
      state.loadedAll = true;
      initGlobeIfNeeded();
      renderFacets();
      applyFilters();
      if (state.filtered.length) {
        selectStation(state.filtered[0].uuid, { skipFocus: false, autoplay: false });
      }
      updateLoadProgress(true, hadFailure);
    }

    function updateLoadProgress(done, hadFailure) {
      if (done) {
        if (hadFailure) {
          loadProgress.style.display = 'flex';
          loadProgress.classList.remove('done');
          loadProgressText.textContent = `Failed to load stations — check your connection`;
          loadProgress.querySelector('.mini-spin').style.display = 'none';
        } else {
          loadProgress.classList.add('done');
          loadProgressText.textContent = `${state.allStations.length} stations loaded`;
          loadProgress.querySelector('.mini-spin').style.display = 'none';
          setTimeout(() => { loadProgress.style.display = 'none'; }, 3000);
        }
      } else {
        loadProgress.style.display = 'flex';
        loadProgress.querySelector('.mini-spin').style.display = 'inline-block';
        loadProgressText.textContent = `Loading stations…`;
      }
      totalLine.textContent = state.loadedAll ? `(top ${CONFIG.topClickCount} by popularity)` : '';
    }

    function matches(station, f) {
      if (f.country !== 'all' && station.country !== f.country) return false;
      if (f.genre !== 'all' && !station.tagsList.includes(f.genre)) return false;
      if (f.favoritesOnly && !state.favorites.has(station.uuid)) return false;
      if (f.search) {
        const q = f.search.toLowerCase();
        const hay = (station.name + ' ' + station.country + ' ' + station.tagsList.join(' ')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }

    function getFiltered(excludeKeys) {
      const f = Object.assign({}, state.filters);
      (excludeKeys || []).forEach(k => {
        f[k] = k === 'favoritesOnly' ? false : 'all';
      });
      return state.allStations.filter(s => matches(s, f));
    }

    function hasActiveFilters() {
      return state.filters.country !== 'all' || state.filters.genre !== 'all' || state.filters.favoritesOnly || !!state.filters.search;
    }

    function applyFilters() {
      state.filtered = getFiltered([]);
      state.renderedCount = Math.min(state.renderStep, state.filtered.length);
      renderCards();
      updateGlobePoints();
      updateHeaderCounts();
      clearFiltersLink.style.display = hasActiveFilters() ? 'inline' : 'none';
    }

    function updateHeaderCounts() {
      const n = state.filtered.length;
      countNum.textContent = n;
      const activeStation = state.selectedUuid && (stationsMap.get(state.selectedUuid) || state.allStations.find(st => st.uuid === state.selectedUuid));
      document.title = `(${n}) Global Radio${activeStation ? ' — ' + activeStation.name : ''}`;
      globeCountEl.textContent = Math.min(n, CONFIG.globeMaxPoints);
      favCount.textContent = state.favorites.size;
    }

    function renderFacets() {
      const countryPool = getFiltered(['country']);
      const countryCounts = new Map();
      countryPool.forEach(s => countryCounts.set(s.country, (countryCounts.get(s.country) || 0) + 1));
      const countryEntries = Array.from(countryCounts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const prevCountry = state.filters.country;
      countryFilter.innerHTML = `<option value="all">All Countries (${countryPool.length})</option>` +
        countryEntries.map(([name, count]) => `<option value="${escapeAttr(name)}">${escapeHtml(name)} (${count})</option>`).join('');
      countryFilter.value = countryEntries.some(([n]) => n === prevCountry) ? prevCountry : 'all';
      state.filters.country = countryFilter.value;

      const genrePool = getFiltered(['genre']);
      const genreCounts = new Map();
      genrePool.forEach(s => s.tagsList.forEach(t => genreCounts.set(t, (genreCounts.get(t) || 0) + 1)));
      const genreEntries = Array.from(genreCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 60);
      const prevGenre = state.filters.genre;
      genreFilter.innerHTML = `<option value="all">All Genres (${genrePool.length})</option>` +
        genreEntries.map(([name, count]) => `<option value="${escapeAttr(name)}">${escapeHtml(name)} (${count})</option>`).join('');
      genreFilter.value = genreEntries.some(([n]) => n === prevGenre) ? prevGenre : 'all';
      state.filters.genre = genreFilter.value;
    }

    function stationCardHtml(s) {
      const isFav = state.favorites.has(s.uuid);
      const isActive = state.selectedUuid === s.uuid;
      const isPlaying = isActive && !audioEl.paused && !audioEl.ended;
      const logo = s.favicon || FALLBACK_LOGO;
      return `
        <div class="station-card${isActive ? ' active' : ''}" data-uuid="${s.uuid}" tabindex="0">
          <button class="fav-btn${isFav ? ' is-fav' : ''}" data-fav="${s.uuid}" title="Toggle favorite" aria-label="Toggle favorite">
            <svg viewBox="0 0 24 24"><path d="M12 21s-6.7-4.35-9.3-8.1C.8 9.9 1.9 6 5.2 5c2-.6 3.9.2 4.8 1.8.9-1.6 2.8-2.4 4.8-1.8 3.3 1 4.4 4.9 2.5 7.9C18.7 16.65 12 21 12 21z"/></svg>
          </button>
          <img class="logo" src="${logo}" onerror="this.onerror=null;this.src='${FALLBACK_LOGO}'" loading="lazy" alt="" />
          <div class="s-name">${escapeHtml(s.name)}</div>
          <div class="s-meta">${escapeHtml(s.country)}</div>
          <span class="s-genre">${escapeHtml(s.genre)}</span>
          ${isPlaying ? '<div class="playing-badge"><span class="bar"></span><span class="bar"></span><span class="bar"></span></div>' : ''}
        </div>`;
    }

    function renderCards() {
      if (state.filtered.length === 0) {
        cardsGrid.innerHTML = `<div class="empty-state">No stations match the current filters.${hasActiveFilters() ? '<br/><button class="retry-btn" id="emptyClear">Clear filters</button>' : ''}</div>`;
        const btn = document.getElementById('emptyClear');
        if (btn) btn.addEventListener('click', clearAllFilters);
        return;
      }
      const visible = state.filtered.slice(0, state.renderedCount);
      let html = visible.map(stationCardHtml).join('');
      if (state.renderedCount < state.filtered.length) {
        html += '<div class="sentinel" id="cardSentinel"></div>';
      }
      cardsGrid.innerHTML = html;
      attachSentinel();
    }

    function attachSentinel() {
      const sentinel = document.getElementById('cardSentinel');
      if (!sentinel) return;
      if (io) io.disconnect();
      io = new IntersectionObserver(entries => {
        if (entries[0].isIntersecting) {
          growRenderedCount();
        }
      }, { root: cardsScroll, rootMargin: '400px' });
      io.observe(sentinel);
    }

    function growRenderedCount() {
      if (state.renderedCount >= state.filtered.length) return;
      state.renderedCount = Math.min(state.renderedCount + state.renderStep, state.filtered.length);
      renderCards();
    }

    function clearAllFilters() {
      state.filters = { country: 'all', genre: 'all', favoritesOnly: false, search: '' };
      searchInput.value = '';
      favToggle.classList.remove('active');
      renderFacets();
      applyFilters();
    }

    clearFiltersLink.addEventListener('click', clearAllFilters);

    cardsGrid.addEventListener('click', (e) => {
      const favBtn = e.target.closest('[data-fav]');
      if (favBtn) { e.stopPropagation(); toggleFavorite(favBtn.getAttribute('data-fav')); return; }
      const card = e.target.closest('.station-card');
      if (card) selectStation(card.getAttribute('data-uuid'), { fromGlobe: false });
    });

    cardsGrid.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const card = e.target.closest('.station-card');
      if (card) selectStation(card.getAttribute('data-uuid'), { fromGlobe: false });
    });

    function toggleFavorite(uuid) {
      if (!uuid) return;
      if (state.favorites.has(uuid)) state.favorites.delete(uuid);
      else state.favorites.add(uuid);
      localStorage.setItem('gr_favorites', JSON.stringify(Array.from(state.favorites)));
      const btn = cardsGrid.querySelector(`[data-fav="${cssEscape(uuid)}"]`);
      if (btn) btn.classList.toggle('is-fav', state.favorites.has(uuid));
      updateHeaderCounts();
      refreshGlobeStyles();
      if (state.filters.favoritesOnly) applyFilters();
    }

    let resumeRotationTimer = null;
    const GLOBE_TEXTURES = {
      light: {
        globe: 'https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg',
        bg: null,
        atmosphere: '#6fb1ff',
        atmosphereAltitude: 0.2
      },
      dark: {
        globe: 'https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg',
        bg: null,
        atmosphere: '#00e5ff',
        atmosphereAltitude: 0.28
      }
    };

    function scheduleResumeRotation() {
      if (resumeRotationTimer) clearTimeout(resumeRotationTimer);
      resumeRotationTimer = setTimeout(() => {
        if (globe) {
          const ctrl = globe.controls();
          if (ctrl) ctrl.autoRotate = true;
        }
      }, 1200);
    }

    function initGlobeIfNeeded() {
      if (globe) return;
      const t = GLOBE_TEXTURES[state.theme] || GLOBE_TEXTURES.light;
      globe = window.Globe()(document.getElementById('globeViz'))
        .backgroundColor('rgba(0,0,0,0)')
        .globeImageUrl(t.globe)
        .bumpImageUrl('https://unpkg.com/three-globe/example/img/earth-topology.png')
        .showAtmosphere(true)
        .atmosphereColor(t.atmosphere)
        .atmosphereAltitude(t.atmosphereAltitude || 0.25)
        .showGraticules(false)
        // Animated ripple rings for active/playing station
        .ringsData([])
        .ringLat(d => d.lat)
        .ringLng(d => d.lng)
        .ringAltitude(0.018)
        .ringColor(() => (t) => {
          const isPlaying = !audioEl.paused;
          const alpha = Math.max(0, (1 - t) * (isPlaying ? 0.95 : 0.72));
          return `rgba(0, 243, 255, ${alpha})`;
        })
        .ringMaxRadius(5.5)
        .ringPropagationSpeed(3.6)
        .ringRepeatPeriod(750)
        // Neon point markers
        .pointsData([])
        .pointLat('lat')
        .pointLng('lng')
        .pointColor(pointColor)
        .pointAltitude(d => d.uuid === state.selectedUuid ? 0.04 : (state.favorites.has(d.uuid) ? 0.02 : 0.014))
        .pointRadius(d => d.uuid === state.selectedUuid ? 0.62 : (state.favorites.has(d.uuid) ? 0.38 : 0.32))
        .pointResolution(16)
        .pointsMerge(false)
        .pointLabel(pointTooltip)
        .onPointClick(d => selectStation(d.uuid, { fromGlobe: true }))
        .onPointHover(d => { document.getElementById('globeViz').style.cursor = d ? 'pointer' : 'grab'; });

      if (t.bg) globe.backgroundImageUrl(t.bg);
      globe.pointOfView({ lat: 20, lng: 0, altitude: 2.4 }, 0);

      const controls = globe.controls();
      controls.autoRotate = true;
      controls.autoRotateSpeed = 0.5;
      controls.enableDamping = true;
      controls.dampingFactor = 0.05;

      const domEl = globe.renderer().domElement;
      domEl.addEventListener('pointerdown', () => {
        if (resumeRotationTimer) clearTimeout(resumeRotationTimer);
      });
      domEl.addEventListener('pointerup', scheduleResumeRotation);
      domEl.addEventListener('pointercancel', scheduleResumeRotation);
      domEl.addEventListener('wheel', scheduleResumeRotation, { passive: true });

      const resize = () => {
        const el = document.querySelector('.panel-right');
        if (el && globe) {
          globe.width(el.clientWidth);
          globe.height(el.clientHeight);
        }
      };
      window.addEventListener('resize', resize);
      resize();
    }

    function setGlobeTheme(theme) {
      if (!globe) return;
      const t = GLOBE_TEXTURES[theme] || GLOBE_TEXTURES.light;
      globe.globeImageUrl(t.globe)
        .atmosphereColor(t.atmosphere)
        .atmosphereAltitude(t.atmosphereAltitude || 0.25);
      globe.backgroundImageUrl(t.bg || '');
      refreshGlobeStyles();
      updateGlobeRings();
    }

    function pointColor(d) {
      if (d.uuid === state.selectedUuid) return '#ffffff';
      if (state.favorites.has(d.uuid)) return '#ffb703';
      return '#00f3ff';
    }

    function pointTooltip(d) {
      const s = d.station;
      return `<div class="g-tooltip"><b>${escapeHtml(s.name)}</b><span>${escapeHtml(s.country)} · ${escapeHtml(s.genre)}</span></div>`;
    }

    function updateGlobePoints() {
      if (!globe) return;
      let list = state.filtered;
      if (list.length > CONFIG.globeMaxPoints) {
        list = list.slice().sort((a, b) => b.clickcount - a.clickcount).slice(0, CONFIG.globeMaxPoints);
      }
      const pts = list.map(s => pointsMap.get(s.uuid)).filter(Boolean);
      globe.pointsData(pts);
    }

    function updateGlobeRings() {
      if (!globe) return;
      const activeStation = state.selectedUuid ? (stationsMap.get(state.selectedUuid) || state.allStations.find(st => st.uuid === state.selectedUuid)) : null;
      if (activeStation && activeStation.hasGeo) {
        globe.ringsData([activeStation]);
      } else {
        globe.ringsData([]);
      }
    }

    function refreshGlobeStyles() {
      if (!globe) return;
      globe.pointColor(pointColor)
        .pointAltitude(d => d.uuid === state.selectedUuid ? 0.04 : (state.favorites.has(d.uuid) ? 0.02 : 0.014))
        .pointRadius(d => d.uuid === state.selectedUuid ? 0.62 : (state.favorites.has(d.uuid) ? 0.38 : 0.32));
    }

    function focusGlobeOn(station) {
      if (!globe || !station || station.lat == null || station.lng == null) return;
      globe.pointOfView({ lat: station.lat, lng: station.lng, altitude: 1.65 }, 1100);
      scheduleResumeRotation();
    }

    function selectStation(uuid, opts) {
      opts = opts || {};
      const s = stationsMap.get(uuid) || state.allStations.find(st => st.uuid === uuid);
      if (!s) return;
      state.selectedUuid = uuid;

      npLogo.src = s.favicon || FALLBACK_LOGO;
      npLogo.onerror = () => { npLogo.onerror = null; npLogo.src = FALLBACK_LOGO; };
      npName.textContent = s.name;

      if (!s.url) {
        setStatus('error', 'No stream URL available');
      } else {
        setStatus('loading', 'Connecting…');
        audioEl.src = s.url;
        audioEl.volume = state.volume / 100;
        if (opts.autoplay !== false) {
          const p = audioEl.play();
          if (p && p.catch) p.catch(() => setStatus('error', 'Could not play stream (tap play)'));
        }
      }
      playBtn.disabled = false;
      updatePlayIcon(opts.autoplay === false ? false : true);

      highlightActiveCard(uuid);
      refreshGlobeStyles();
      updateGlobePoints();
      updateGlobeRings();
      if (!opts.skipFocus && s.hasGeo) focusGlobeOn(s);
      updateHeaderCounts();
    }

    function highlightActiveCard(uuid) {
      cardsGrid.querySelectorAll('.station-card.active').forEach(el => el.classList.remove('active'));
      const card = cardsGrid.querySelector(`[data-uuid="${cssEscape(uuid)}"]`);
      if (card) {
        card.classList.add('active');
        card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      cardsGrid.querySelectorAll('.playing-badge').forEach(el => el.remove());
      if (card && !audioEl.paused) {
        const badge = document.createElement('div');
        badge.className = 'playing-badge';
        badge.innerHTML = '<span class="bar"></span><span class="bar"></span><span class="bar"></span>';
        card.appendChild(badge);
      }
    }

    function setStatus(kind, text) {
      npStatusDot.className = 'status-dot ' + kind;
      npSub.textContent = text;
    }

    audioEl.addEventListener('waiting', () => setStatus('loading', 'Buffering…'));
    audioEl.addEventListener('playing', () => { setStatus('live', 'Live'); updatePlayIcon(true); highlightActiveCard(state.selectedUuid); });
    audioEl.addEventListener('pause', () => { updatePlayIcon(false); highlightActiveCard(state.selectedUuid); });
    audioEl.addEventListener('error', () => setStatus('error', 'Stream unavailable — try another station'));
    audioEl.addEventListener('stalled', () => setStatus('loading', 'Reconnecting…'));

    function updatePlayIcon(isPlaying) {
      playIcon.innerHTML = isPlaying
        ? '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>'
        : '<path d="M8 5v14l11-7z"/>';
    }

    playBtn.onclick = async () => {
      if (!state.selectedUuid) return;
      const station = stationsMap.get(state.selectedUuid) || state.allStations.find(st => st.uuid === state.selectedUuid);
      if (!station || !station.url) {
        setStatus('error', 'No stream URL available');
        return;
      }

      try {
        if (audioEl.paused) {
          if (!audioEl.src || decodeURIComponent(audioEl.src) !== decodeURIComponent(station.url)) {
            audioEl.pause();
            audioEl.src = station.url;
            audioEl.load();
          }
          audioEl.volume = state.volume / 100;
          await audioEl.play();
          setStatus('live', 'Live');
        } else {
          audioEl.pause();
          setStatus('live', 'Paused');
        }
      } catch (err) {
        setStatus('error', 'Could not play stream');
      }
      updatePlayIcon(!audioEl.paused);
    };

    volumeSlider.value = state.volume;
    audioEl.volume = state.volume / 100;
    volumeSlider.addEventListener('input', () => {
      state.volume = Number(volumeSlider.value);
      audioEl.volume = state.volume / 100;
      localStorage.setItem('gr_volume', state.volume);
    });

    countryFilter.addEventListener('change', () => { state.filters.country = countryFilter.value; renderFacets(); applyFilters(); });
    genreFilter.addEventListener('change', () => { state.filters.genre = genreFilter.value; renderFacets(); applyFilters(); });
    favToggle.addEventListener('click', () => {
      state.filters.favoritesOnly = !state.filters.favoritesOnly;
      favToggle.classList.toggle('active', state.filters.favoritesOnly);
      renderFacets();
      applyFilters();
    });

    let searchDebounce;
    searchInput.addEventListener('input', () => {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        state.filters.search = searchInput.value.trim();
        renderFacets();
        applyFilters();
      }, 150);
    });

    sleepBtn.addEventListener('click', (e) => { e.stopPropagation(); sleepMenu.classList.toggle('open'); });
    document.addEventListener('click', () => sleepMenu.classList.remove('open'));
    sleepMenu.addEventListener('click', (e) => e.stopPropagation());

    sleepMenu.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        const min = Number(btn.getAttribute('data-min'));
        sleepMenu.querySelectorAll('button').forEach(b => b.classList.remove('active'));
        clearTimeout(state.sleepTimeout);
        clearInterval(state.sleepInterval);
        if (min === 0) {
          state.sleepEndsAt = null;
          sleepLabel.textContent = 'Sleep';
          sleepRemain.textContent = '';
        } else {
          btn.classList.add('active');
          state.sleepEndsAt = Date.now() + min * 60000;
          sleepLabel.textContent = `Sleep (${min}m)`;
          state.sleepTimeout = setTimeout(() => {
            audioEl.pause();
            sleepLabel.textContent = 'Sleep';
            sleepRemain.textContent = '';
            setStatus('', 'Playback stopped — sleep timer');
            clearInterval(state.sleepInterval);
          }, min * 60000);
          state.sleepInterval = setInterval(updateSleepRemain, 1000);
          updateSleepRemain();
        }
        sleepMenu.classList.remove('open');
      });
    });

    function updateSleepRemain() {
      if (!state.sleepEndsAt) { sleepRemain.textContent = ''; return; }
      const remain = Math.max(0, state.sleepEndsAt - Date.now());
      const m = Math.floor(remain / 60000), s = Math.floor((remain % 60000) / 1000);
      sleepRemain.textContent = `⏾ ${m}:${String(s).padStart(2, '0')}`;
    }

    function openPalette() {
      cmdOverlay.classList.remove('hidden');
      cmdInput.value = '';
      cmdInput.focus();
      renderPaletteResults('');
    }

    function closePalette() { cmdOverlay.classList.add('hidden'); }

    function renderPaletteResults(q) {
      const query = q.trim().toLowerCase();
      paletteResults = (!query ? state.allStations.slice(0, 50) : state.allStations.filter(s => {
        const hay = (s.name + ' ' + s.country + ' ' + s.tagsList.join(' ')).toLowerCase();
        return hay.includes(query);
      }).slice(0, 50));
      paletteSel = 0;
      if (paletteResults.length === 0) {
        cmdList.innerHTML = '<div class="cmd-empty">No stations found</div>';
        return;
      }
      cmdList.innerHTML = paletteResults.map((s, i) => `
        <div class="cmd-item${i === 0 ? ' sel' : ''}" data-idx="${i}">
          <img src="${s.favicon || FALLBACK_LOGO}" onerror="this.onerror=null;this.src='${FALLBACK_LOGO}'" />
          <div>
            <div class="ci-name">${escapeHtml(s.name)}</div>
            <div class="ci-sub">${escapeHtml(s.country)} · ${escapeHtml(s.genre)}</div>
          </div>
        </div>`).join('');
    }

    function paletteChoose(idx) {
      const s = paletteResults[idx];
      if (!s) return;
      state.filters = { country: 'all', genre: 'all', favoritesOnly: false, search: '' };
      searchInput.value = '';
      favToggle.classList.remove('active');
      renderFacets();
      applyFilters();
      selectStation(s.uuid, { fromGlobe: false });
      closePalette();
    }

    cmdList.addEventListener('click', e => {
      const item = e.target.closest('.cmd-item');
      if (item) paletteChoose(Number(item.getAttribute('data-idx')));
    });

    cmdInput.addEventListener('input', () => renderPaletteResults(cmdInput.value));
    cmdInput.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); paletteSel = Math.min(paletteSel + 1, paletteResults.length - 1); paintSel(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); paletteSel = Math.max(paletteSel - 1, 0); paintSel(); }
      else if (e.key === 'Enter') { e.preventDefault(); paletteChoose(paletteSel); }
      else if (e.key === 'Escape') { closePalette(); }
    });

    function paintSel() {
      cmdList.querySelectorAll('.cmd-item').forEach((el, i) => el.classList.toggle('sel', i === paletteSel));
      const sel = cmdList.querySelector('.cmd-item.sel');
      if (sel) sel.scrollIntoView({ block: 'nearest' });
    }

    cmdOverlay.addEventListener('click', e => { if (e.target === cmdOverlay) closePalette(); });

    window.addEventListener('keydown', e => {
      const isMeta = e.metaKey || e.ctrlKey;
      if (isMeta && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        cmdOverlay.classList.contains('hidden') ? openPalette() : closePalette();
      } else if (e.key === 'Escape' && !cmdOverlay.classList.contains('hidden')) {
        closePalette();
      }
    });

    document.getElementById('kbdHint').textContent = /Mac|iPod|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';

    themeToggle.addEventListener('click', () => applyTheme(state.theme === 'dark' ? 'light' : 'dark'));
    applyTheme(state.theme, true);

    function init() {
      updateLoadProgress(false, false);
      loadAllStations().catch(err => {
        if (state.allStations.length === 0) {
          cardsGrid.innerHTML = `<div class="error-state">Couldn't load stations from Radio Browser.<br/><span style="color:#c02b30">${escapeHtml(err.message || 'Network error')}</span><br/><button class="retry-btn" id="retryBtn">Retry</button></div>`;
          document.getElementById('retryBtn').addEventListener('click', () => location.reload());
        }
      });
    }

    const scriptUrl = 'https://unpkg.com/globe.gl';
    const existing = document.querySelector(`script[src="${scriptUrl}"]`);
    if (existing) {
      if (window.Globe) init();
      else existing.addEventListener('load', init, { once: true });
    } else {
      const script = document.createElement('script');
      script.src = scriptUrl;
      script.async = true;
      script.onload = init;
      document.body.appendChild(script);
    }
  }, []);

  return (
    <div id="app">
      <header className="topbar">
        <div className="brand"><span className="dot"></span>Global Radio <small>/ live</small></div>

        <div className="search-box">
          <svg className="icon-search" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
          <input id="searchInput" type="text" placeholder="Search stations, countries, genres…" autoComplete="off" />
          <span className="kbd-hint" id="kbdHint">⌘K</span>
        </div>

        <div className="filters-row">
          <div className="select-wrap"><select id="countryFilter" className="filter-select"></select></div>
          <div className="select-wrap"><select id="genreFilter" className="filter-select"></select></div>
          <button className="toggle-btn" id="favToggle" title="Show favorites only">
            <svg viewBox="0 0 24 24"><path d="M12 21s-6.7-4.35-9.3-8.1C.8 9.9 1.9 6 5.2 5c2-.6 3.9.2 4.8 1.8.9-1.6 2.8-2.4 4.8-1.8 3.3 1 4.4 4.9 2.5 7.9C18.7 16.65 12 21 12 21z" /></svg>
            <span>Favorites</span><span className="badge-count" id="favCount">0</span>
          </button>
          <div className="sleep-wrap">
            <button className="toggle-btn" id="sleepBtn">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/></svg>
              <span id="sleepLabel">Sleep</span>
            </button>
            <div id="sleepMenu">
              <button data-min="0">Off</button>
              <button data-min="10">10 minutes</button>
              <button data-min="20">20 minutes</button>
              <button data-min="30">30 minutes</button>
              <button data-min="45">45 minutes</button>
              <button data-min="60">60 minutes</button>
            </div>
          </div>
          <button className="icon-btn" id="themeToggle" title="Toggle light/dark theme">
            <svg id="themeIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"></svg>
          </button>
        </div>
      </header>

      <main className="layout">
        <section className="panel-left">
          <div className="panel-left-head">
            <div>
              <h1>All Stations</h1>
              <div className="count-line"><b id="countNum">0</b> stations <span id="totalLine"></span></div>
            </div>
            <span className="clear-filters-link" id="clearFilters" style={{ display: 'none' }}>Clear filters</span>
          </div>
          <div className="load-progress" id="loadProgress" style={{ display: 'none' }}>
            <span className="mini-spin"></span><span id="loadProgressText">Loading…</span>
          </div>
          <div className="cards-scroll" id="cardsScroll">
            <div className="cards-grid" id="cardsGrid">
              <div className="loading-state" id="loadingState">
                <div className="spinner"></div>
                Fetching stations from Radio Browser…
              </div>
            </div>
          </div>
        </section>

        <section className="panel-right">
          <div id="globeViz"></div>
          <div className="globe-overlay-top">
            <div className="globe-stat"><b id="globeCount">0</b> live on globe</div>
            <div className="globe-stat globe-legend">
              <div className="legend-item"><span className="legend-dot station"></span>Station</div>
              <div className="legend-item"><span className="legend-dot fav"></span>Favorite</div>
              <div className="legend-item"><span className="legend-dot active"></span>Now Playing</div>
            </div>
          </div>
          <div className="globe-hint">Drag to rotate · scroll to zoom · click a marker to play</div>
        </section>
      </main>

      <footer className="player">
        <img id="npLogo" className="np-logo" src="" alt="" />
        <div className="np-info">
          <div className="np-name" id="npName">No station selected</div>
          <div className="np-sub"><span className="status-dot" id="npStatusDot"></span><span id="npSub">Pick a station to start</span></div>
        </div>
        <button className="play-btn" id="playBtn" disabled>
          <svg id="playIcon" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
        </button>
        <div className="player-mid">
          <div className="vol-wrap">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>
            <input type="range" id="volumeSlider" min="0" max="100" defaultValue="70" />
          </div>
        </div>
        <div className="player-right">
          <span className="sleep-remain" id="sleepRemain"></span>
          <span className="footer-copy">© 2026 Mayuddin Rathod</span>
        </div>
      </footer>

      <audio id="audioEl" preload="none" crossOrigin="anonymous"></audio>

      <div className="cmd-overlay hidden" id="cmdOverlay">
        <div className="cmd-box">
          <div className="cmd-input-row">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
            <input id="cmdInput" type="text" placeholder="Jump to a station…" autoComplete="off" />
            <span className="cmd-esc">ESC</span>
          </div>
          <div id="cmdList"></div>
        </div>
      </div>
    </div>
  );
}
