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
      mirrors: ['de1.api.radio-browser.info', 'de2.api.radio-browser.info', 'at1.api.radio-browser.info', 'nl1.api.radio-browser.info'],
      topClickCount: 4000,
      maxRetries: 3,
      globeMaxPoints: 4000
    };

    const KNOWN_CODECS = new Set(['MP3', 'AAC', 'AAC+', 'AACP', 'OGG', 'VORBIS', 'OGG VORBIS', 'FLAC', 'OPUS', 'WMA', 'MP4A', 'MPEG']);

    const sleepMs = ms => new Promise(r => setTimeout(r, ms));

    const state = {
      allStations: [],
      filtered: [],
      filters: { country: 'all', genre: 'all', favoritesOnly: false, search: '' },
      favorites: new Set(safeJsonParse(localStorage.getItem('gr_favorites'), [])),
      selectedUuid: null,
      volume: clampNum(Number(localStorage.getItem('gr_volume')), 0, 100, 70),
      activeMobileView: 'stations',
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
    const mainLayout = $('#mainLayout');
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
    const volBtn = $('#volBtn');
    const volIcon = $('#volIcon');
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

    const COUNTRY_COORDS = {
      AD: [42.5, 1.5], AE: [24, 54], AF: [33, 65], AG: [17.05, -61.8], AI: [18.25, -63.17],
      AL: [41, 20], AM: [40, 45], AO: [-12.5, 18.5], AR: [-34.6, -58.4], AS: [-14.33, -170],
      AT: [47.5, 14.5], AU: [-25.27, 133.77], AW: [12.5, -69.97], AZ: [40.5, 47.5],
      BA: [44, 18], BB: [13.17, -59.55], BD: [23.7, 90.35], BE: [50.85, 4.35],
      BF: [12.37, -1.52], BG: [42.7, 23.32], BH: [26, 50.55], BI: [-3.38, 29.36],
      BJ: [6.5, 2.6], BM: [32.33, -64.75], BN: [4.93, 114.95], BO: [-16.5, -68.15],
      BR: [-14.23, -51.92], BS: [25.08, -77.35], BT: [27.5, 90.5], BW: [-24.65, 25.9],
      BY: [53.9, 27.57], BZ: [17.25, -88.77], CA: [56.13, -106.35], CD: [-4.33, 15.3],
      CF: [4.37, 18.58], CG: [-4.27, 15.28], CH: [46.8, 8.23], CI: [7.54, -5.55],
      CL: [-35.67, -71.54], CM: [3.87, 11.52], CN: [35.86, 104.2], CO: [4.57, -74.3],
      CR: [9.93, -84.08], CU: [21.52, -77.78], CV: [14.92, -23.52], CY: [35.17, 33.37],
      CZ: [49.82, 15.47], DE: [51.16, 10.45], DJ: [11.58, 43.15], DK: [56.26, 9.5],
      DM: [15.42, -61.37], DO: [18.73, -70.16], DZ: [28.03, 1.66], EC: [-1.83, -78.18],
      EE: [58.59, 25.01], EG: [26.82, 30.8], ER: [15.33, 38.93], ES: [40.46, -3.75],
      ET: [9.14, 40.49], FI: [61.92, 25.75], FJ: [-17.71, 178.06], FM: [7.42, 150.55],
      FR: [46.22, 2.21], GA: [-0.8, 11.6], GB: [55.37, -3.43], GD: [12.12, -61.68],
      GE: [42.31, 43.35], GH: [7.95, -1.03], GL: [71.7, -42.6], GM: [13.44, -15.31],
      GN: [9.94, -9.7], GQ: [1.65, 10.27], GR: [39.07, 21.82], GT: [15.78, -90.23],
      GU: [13.44, 144.79], GW: [11.8, -15.18], GY: [4.86, -58.93], HN: [15.2, -86.24],
      HR: [45.1, 15.2], HT: [18.97, -72.28], HU: [47.16, 19.5], ID: [-0.78, 113.92],
      IE: [53.14, -7.69], IL: [31.04, 34.85], IN: [20.59, 78.96], IQ: [33.22, 43.68],
      IR: [32.42, 53.68], IS: [64.96, -19.02], IT: [41.87, 12.56], JM: [18.11, -77.3],
      JO: [30.58, 36.23], JP: [36.2, 138.25], KE: [-0.02, 37.9], KG: [41.2, 74.76],
      KH: [12.56, 104.99], KI: [-3.37, -168.73], KM: [-11.88, 43.87], KN: [17.36, -62.78],
      KP: [40.34, 127.51], KR: [35.9, 127.76], KW: [29.31, 47.48], KY: [19.51, -80.57],
      KZ: [48.01, 66.92], LA: [19.85, 102.5], LB: [33.85, 35.86], LC: [13.9, -60.98],
      LI: [47.16, 9.55], LK: [7.87, 80.77], LR: [6.43, -9.43], LS: [-29.61, 28.23],
      LT: [55.17, 23.88], LU: [49.81, 6.13], LV: [56.88, 24.6], LY: [26.33, 17.23],
      MA: [31.79, -7.09], MC: [43.73, 7.42], MD: [47.41, 28.37], ME: [42.7, 19.37],
      MG: [-18.76, 46.87], MH: [7.13, 171.18], MK: [41.6, 21.74], ML: [17.57, -3.99],
      MM: [21.91, 95.95], MN: [46.86, 103.85], MO: [22.19, 113.54], MP: [15.1, 145.75],
      MQ: [14.64, -61.02], MR: [21, -10.94], MS: [16.74, -62.19], MT: [35.93, 14.37],
      MU: [-20.34, 57.55], MV: [3.2, 73.22], MW: [-13.25, 34.3], MX: [23.63, -102.55],
      MY: [4.21, 101.97], MZ: [-18.66, 35.53], NA: [-22.95, 18.49], NC: [-20.9, 165.61],
      NE: [17.6, 8.08], NF: [-29.04, 167.95], NG: [9.08, 8.67], NI: [12.86, -85.2],
      NL: [52.13, 5.29], NO: [60.47, 8.46], NP: [28.39, 84.12], NR: [-0.52, 166.93],
      NU: [-19.05, -169.86], NZ: [-40.9, 174.88], OM: [21.51, 55.92], PA: [8.53, -80.78],
      PE: [-9.19, -75.01], PF: [-17.68, -149.4], PG: [-6.31, 143.95], PH: [12.88, 121.77],
      PK: [30.37, 69.34], PL: [51.91, 19.14], PR: [18.22, -66.59], PS: [31.95, 35.23],
      PT: [39.39, -8.22], PW: [7.51, 134.58], PY: [-23.44, -58.44], QA: [25.35, 51.18],
      RE: [-21.11, 55.53], RO: [45.94, 24.96], RS: [44.01, 21], RU: [61.52, 105.31],
      RW: [-1.94, 29.87], SA: [23.88, 45.07], SB: [-9.64, 160.15], SC: [-4.67, 55.49],
      SD: [12.86, 30.21], SE: [60.12, 18.64], SG: [1.35, 103.82], SI: [46.15, 14.99],
      SK: [48.66, 19.69], SL: [8.46, -11.77], SM: [43.94, 12.45], SN: [14.49, -14.45],
      SO: [5.15, 46.19], SR: [3.91, -56.02], SS: [6.87, 31.3], ST: [0.18, 6.61],
      SV: [13.79, -88.89], SX: [18.04, -63.05], SY: [34.8, 38.99], SZ: [-26.52, 31.46],
      TC: [21.69, -71.79], TD: [15.45, 18.73], TG: [8.61, 0.82], TH: [15.87, 100.99],
      TJ: [38.86, 71.27], TK: [-9.2, -171.84], TL: [-8.87, 125.72], TM: [38.96, 59.55],
      TN: [33.88, 9.53], TO: [-21.17, -175.19], TR: [38.96, 35.24], TT: [10.69, -61.22],
      TV: [-7.1, 177.64], TW: [23.69, 120.96], TZ: [-6.36, 34.88], UA: [48.37, 31.16],
      UG: [1.37, 32.29], US: [37.09, -95.71], UY: [-32.52, -55.76], UZ: [41.37, 64.58],
      VA: [41.9, 12.45], VC: [13.25, -61.2], VE: [6.42, -66.58], VG: [18.42, -64.63],
      VI: [18.33, -64.89], VN: [14.05, 108.27], VU: [-15.37, 166.95], WS: [-13.75, -172.1],
      YE: [15.55, 48.51], ZA: [-30.55, 22.93], ZM: [-13.13, 27.84], ZW: [-19.01, 29.15]
    };

    function getCountryFlag(code) {
      if (!code || typeof code !== 'string' || code.length !== 2) return '🌐';
      const c = code.toUpperCase();
      try {
        const codePoints = [...c].map(char => 127397 + char.charCodeAt(0));
        return String.fromCodePoint(...codePoints);
      } catch (e) {
        return '🌐';
      }
    }

    function getStationCoordinates(s) {
      const lat = Number(s.geo_lat);
      const lng = Number(s.geo_long);
      const hasExact = Number.isFinite(lat) && Number.isFinite(lng)
        && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
        && !(Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001);

      if (hasExact) {
        return { lat, lng, isExact: true };
      }

      const code = (s.countrycode || '').toUpperCase().trim();
      if (code && COUNTRY_COORDS[code]) {
        const [cLat, cLng] = COUNTRY_COORDS[code];
        const hash = (s.stationuuid || s.name || '').split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
        const offsetLat = ((hash % 100) - 50) * 0.03;
        const offsetLng = (((hash * 13) % 100) - 50) * 0.03;
        return { lat: cLat + offsetLat, lng: cLng + offsetLng, isExact: false };
      }

      return { lat: 25.0, lng: 15.0, isExact: false };
    }

    function normalize(s) {
      const tags = (s.tags || '').split(',').map(t => t.trim()).filter(Boolean);
      const genre = tags[0] ? tags[0].replace(/\b\w/g, c => c.toUpperCase()) : 'General';
      const coords = getStationCoordinates(s);
      const countryFlag = getCountryFlag(s.countrycode);
      return {
        uuid: s.stationuuid,
        name: (s.name && s.name.trim()) || 'Untitled Station',
        country: (s.country && s.country.trim()) || 'Unknown',
        countrycode: s.countrycode || '',
        countryFlag,
        tagsList: tags.length ? tags : ['General'],
        genre,
        favicon: (s.favicon && /^https?:\/\//i.test(s.favicon)) ? s.favicon : '',
        url: s.url_resolved || s.url,
        codec: (s.codec || '').toUpperCase(),
        bitrate: s.bitrate || 0,
        lat: coords.lat,
        lng: coords.lng,
        hasGeo: true,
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
          <div class="s-name" title="${escapeAttr(s.name)}">${escapeHtml(s.name)}</div>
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
        // Floating 3D beacon pin for active station
        .htmlElementsData([])
        .htmlLat(d => d.lat)
        .htmlLng(d => d.lng)
        .htmlAltitude(0.035)
        .htmlElement(d => {
          const el = document.createElement('div');
          el.className = 'g-marker-beacon';
          el.innerHTML = `
            <div class="gmb-pulse"></div>
            <div class="gmb-core"></div>
            <div class="gmb-tag">
              <span class="gmb-flag">${d.countryFlag || '🌐'}</span>
              <span class="gmb-name">${escapeHtml(d.name)}</span>
            </div>
          `;
          return el;
        })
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
        if (globe.htmlElementsData) {
          globe.htmlElementsData([activeStation]);
        }
      } else {
        globe.ringsData([]);
        if (globe.htmlElementsData) {
          globe.htmlElementsData([]);
        }
      }
    }

    function updateGlobeLocationCard(s) {
      const card = document.getElementById('globeLocationCard');
      if (!card) return;
      if (!s) {
        card.style.display = 'none';
        return;
      }
      card.style.display = 'flex';
      const flagEl = document.getElementById('glcFlag');
      const countryEl = document.getElementById('glcCountry');
      const stationEl = document.getElementById('glcStation');
      const genreEl = document.getElementById('glcGenre');
      const coordsEl = document.getElementById('glcCoords');

      if (flagEl) flagEl.textContent = s.countryFlag || getCountryFlag(s.countrycode);
      if (countryEl) countryEl.textContent = s.country || 'Global Station';
      if (stationEl) stationEl.textContent = s.name || 'Radio Station';
      if (genreEl) genreEl.textContent = s.genre || 'General';
      if (coordsEl) {
        const latStr = s.lat != null ? `${Math.abs(s.lat).toFixed(1)}°${s.lat >= 0 ? 'N' : 'S'}` : '';
        const lngStr = s.lng != null ? `${Math.abs(s.lng).toFixed(1)}°${s.lng >= 0 ? 'E' : 'W'}` : '';
        coordsEl.textContent = latStr && lngStr ? `${latStr}, ${lngStr}` : 'Global Broadcast';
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
      globe.pointOfView({ lat: station.lat, lng: station.lng, altitude: 1.5 }, 700);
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
      npName.title = s.name;

      updateGlobeLocationCard(s);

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

    let lastNonZeroVolume = state.volume > 0 ? state.volume : 70;

    function updateVolumeUI(vol) {
      state.volume = clampNum(vol, 0, 100, 70);
      audioEl.volume = state.volume / 100;
      if (volumeSlider) volumeSlider.value = state.volume;
      localStorage.setItem('gr_volume', state.volume);
      if (state.volume > 0) {
        lastNonZeroVolume = state.volume;
      }
      if (volIcon) {
        if (state.volume === 0) {
          volIcon.innerHTML = '<path d="M11 5 6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>';
        } else if (state.volume < 50) {
          volIcon.innerHTML = '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>';
        } else {
          volIcon.innerHTML = '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>';
        }
      }
    }

    if (volBtn) {
      volBtn.addEventListener('click', () => {
        if (state.volume > 0) {
          updateVolumeUI(0);
        } else {
          updateVolumeUI(lastNonZeroVolume || 70);
        }
      });
    }

    if (volumeSlider) {
      volumeSlider.value = state.volume;
      volumeSlider.addEventListener('input', () => {
        updateVolumeUI(Number(volumeSlider.value));
      });
    }
    updateVolumeUI(state.volume);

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
          <svg className="icon-search" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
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
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 3" /></svg>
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

      <main className="layout" id="mainLayout">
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

          {/* Live Station Location Card on the Globe Side */}
          <div className="globe-location-card" id="globeLocationCard" style={{ display: 'none' }}>
            <div className="glc-badge"><span className="glc-pulse-dot"></span> LIVE FROM</div>
            <div className="glc-header">
              <span className="glc-flag" id="glcFlag">🌐</span>
              <div className="glc-title-wrap">
                <div className="glc-country" id="glcCountry">Select Station</div>
                <div className="glc-station" id="glcStation">—</div>
              </div>
            </div>
            <div className="glc-details">
              <span className="glc-tag" id="glcGenre">Live Radio</span>
              <span className="glc-coords" id="glcCoords">0.0°N, 0.0°E</span>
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
        <button className="play-btn" id="playBtn" disabled title="Play or pause" aria-label="Play or pause">
          <svg id="playIcon" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
        </button>
        <div className="player-mid">
          <div className="vol-wrap">
            <button className="vol-btn" id="volBtn" title="Mute/Unmute" aria-label="Mute or unmute volume">
              <svg id="volIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 5 6 9H2v6h4l5 4V5z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M19 5a10 10 0 0 1 0 14" /></svg>
            </button>
            <div className="vol-slider-wrap">
              <input type="range" id="volumeSlider" min="0" max="100" defaultValue="70" aria-label="Volume slider" />
            </div>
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
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
            <input id="cmdInput" type="text" placeholder="Jump to a station…" autoComplete="off" />
            <span className="cmd-esc">ESC</span>
          </div>
          <div id="cmdList"></div>
        </div>
      </div>
    </div>
  );
}
