/**
 * AGRO-VPD MONITOR B2B — MOTORE FRONTEND SERVERLESS PWA
 * Guidato da vpd_config.json e dal dataset cucito (-7gg CFR + 2gg Open-Meteo).
 * Regola chiave: i 3 menu (Centralina, Coltura, Terreno) NON salvano mai su localStorage;
 * ad ogni riapertura dell'app si riposizionano sui parametri predefiniti del cliente.
 */

(function () {
  const CLIENT = window.CLIENT_CONFIG || {
    active: true,
    companyName: 'Azienda Agricola Demo',
    defaultStation: 'TOS11000006',
    defaultSoil: 'medio_leggero',
    defaultCrop: 'pomodoro_industria',
    rootPath: '../..'
  };

  const ROOT = CLIENT.rootPath || '../..';
  const REMOTE_RAW_BASE = 'https://raw.githubusercontent.com/lucamancio1975-sys/Agro_VPD_Monitor/main/site/data';
  const BG_RESET_MS = 5 * 60 * 1000; // 5 minuti in background -> ripristina default aziendali

  function isMobileViewport() {
    return window.innerWidth < 680;
  }

  function getDefaultTimeframe() {
    return '5d'; // Sempre -3gg + Oggi + 2gg di default all'apertura (sia desktop sia smartphone)
  }

  const STATE = {
    vpdConfig: null,
    dataset: null,
    station: CLIENT.defaultStation,
    soil: CLIENT.defaultSoil,
    crop: CLIENT.defaultCrop,
    timeframe: getDefaultTimeframe(), // '5d' (-3gg + Oggi + 2gg) sempre predefinito all'apertura
    activeView: 'vpd',
    todayBandId: null,
    chart: null,
    meteoCharts: { temp: null, rh: null, rain: null },
    hiddenSince: null,
    deferredInstallPrompt: null,
    lastIsMobile: isMobileViewport()
  };

  const GIORNI_BREVE = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
  const MESI_BREVE = ['Gen', 'Feb', 'Mar', 'Apr', 'Mag', 'Giu', 'Lug', 'Ago', 'Set', 'Ott', 'Nov', 'Dic'];

  function showToast(msg) {
    let el = document.getElementById('toast-msg');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast-msg';
      el.className = 'toast-msg';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function parseTs(tsStr) {
    // "YYYY-MM-DD HH:MM"
    const [dPart, hPart] = tsStr.split(' ');
    const [y, m, d] = dPart.split('-').map(Number);
    const [hh, mm] = (hPart || '00:00').split(':').map(Number);
    return new Date(y, m - 1, d, hh, mm || 0);
  }

  function formatTsShort(tsStr) {
    if (!tsStr) return 'N.D.';
    const dt = parseTs(tsStr);
    const wd = GIORNI_BREVE[dt.getDay()];
    const dd = String(dt.getDate()).padStart(2, '0');
    const mo = MESI_BREVE[dt.getMonth()];
    const hh = String(dt.getHours()).padStart(2, '0');
    return `${wd} ${dd} ${mo} ${hh}:00`;
  }

  function formatDateHuman(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return `${GIORNI_BREVE[dt.getDay()]} ${d} ${MESI_BREVE[m - 1]}`;
  }

  function getBandForVpd(cropCfg, vpdVal) {
    if (!cropCfg || !cropCfg.fasce) return null;
    for (const f of cropCfg.fasce) {
      const minOk = vpdVal >= f.vpd_min;
      const maxOk = f.vpd_max === null || vpdVal < f.vpd_max;
      if (minOk && maxOk) return f;
    }
    return cropCfg.fasce[cropCfg.fasce.length - 1];
  }

  function hexToRgba(hex, alpha) {
    if (!hex || typeof hex !== 'string') return `rgba(15, 23, 42, ${alpha})`;
    const clean = hex.replace('#', '').trim();
    if (clean.length !== 6) return `rgba(15, 23, 42, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
      return `rgba(15, 23, 42, ${alpha})`;
    }
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  async function fetchJsonResilient(localRelPath, remoteFilename) {
    const bust = Date.now();
    let localData = null;
    let remoteData = null;

    try {
      const r1 = await fetch(`${ROOT}/data/${localRelPath}?_t=${bust}`, { cache: 'no-store' });
      if (r1.ok) localData = await r1.json();
    } catch (_) {}

    if (
      localRelPath === 'vpd_config.json' &&
      (location.hostname === '127.0.0.1' || location.hostname === 'localhost') &&
      localData
    ) {
      return localData;
    }

    try {
      const r2 = await fetch(`${REMOTE_RAW_BASE}/${remoteFilename}?_t=${bust}`, { cache: 'no-store' });
      if (r2.ok) remoteData = await r2.json();
    } catch (_) {}

    if (localData && remoteData && localData.generated_at && remoteData.generated_at) {
      return remoteData.generated_at >= localData.generated_at ? remoteData : localData;
    }
    return remoteData || localData;
  }

  async function loadAllData(showNotification = false) {
    const btn = document.getElementById('btn-refresh');
    if (btn) btn.classList.add('spinning');

    try {
      const [cfg, ds] = await Promise.all([
        STATE.vpdConfig ? Promise.resolve(STATE.vpdConfig) : fetchJsonResilient('vpd_config.json', 'vpd_config.json'),
        fetchJsonResilient('vpd_dataset.json', 'vpd_dataset.json')
      ]);

      if (!cfg || !ds) {
        throw new Error('Impossibile scaricare i dati aggiornati. Verifica la connessione internet.');
      }

      STATE.vpdConfig = cfg;
      STATE.dataset = ds;

      populateDropdowns();
      renderAll();
      if (STATE.activeView === 'meteo') {
        renderMeteoDashboard();
      }

      if (showNotification) {
        showToast('Dati meteo e VPD aggiornati!');
      }
    } catch (err) {
      console.error(err);
      const main = document.getElementById('app-main');
      if (main && !STATE.dataset) {
        main.innerHTML = `<div class="section-card" style="text-align:center;padding:28px;">
          <h3 style="color:#dc2626;margin-bottom:8px;">Errore di connessione</h3>
          <p style="color:#475569;font-size:0.9rem;">${err.message}</p>
        </div>`;
      } else {
        showToast('Connessione assente: visualizzati ultimi dati in memoria.');
      }
    } finally {
      if (btn) btn.classList.remove('spinning');
    }
  }

  function populateDropdowns() {
    const selStation = document.getElementById('sel-station');
    const selStationMeteo = document.getElementById('sel-station-meteo');
    const selCrop = document.getElementById('sel-crop');
    const selSoil = document.getElementById('sel-soil');

    [selStation, selStationMeteo].forEach((sel) => {
      if (sel && sel.options.length === 0 && STATE.dataset) {
        STATE.dataset.stations_list.forEach((st) => {
          const opt = document.createElement('option');
          opt.value = st.id;
          opt.textContent = `${st.name}`;
          sel.appendChild(opt);
        });
      }
    });

    if (selCrop && selCrop.options.length === 0 && STATE.vpdConfig) {
      Object.entries(STATE.vpdConfig.colture).forEach(([key, val]) => {
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = val.nome_visualizzato;
        selCrop.appendChild(opt);
      });
    }

    if (selSoil && selSoil.options.length === 0 && STATE.vpdConfig) {
      Object.entries(STATE.vpdConfig.suoli).forEach(([key, val]) => {
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = val.nome_visualizzato;
        selSoil.appendChild(opt);
      });
    }

    // Verifica esistenza chiavi valide
    if (STATE.dataset && !STATE.dataset.stations[STATE.station]) {
      STATE.station = STATE.dataset.stations_list[0].id;
    }
    if (STATE.vpdConfig && !STATE.vpdConfig.colture[STATE.crop]) {
      STATE.crop = Object.keys(STATE.vpdConfig.colture)[0];
    }
    if (STATE.vpdConfig && !STATE.vpdConfig.suoli[STATE.soil]) {
      STATE.soil = Object.keys(STATE.vpdConfig.suoli)[0];
    }

    if (selStation) selStation.value = STATE.station;
    if (selStationMeteo) selStationMeteo.value = STATE.station;
    if (selCrop) selCrop.value = STATE.crop;
    if (selSoil) selSoil.value = STATE.soil;
  }

  function syncTimeframePills() {
    document.querySelectorAll('.tf-pill').forEach((p) => {
      p.classList.toggle('active', p.dataset.tf === STATE.timeframe);
    });
  }

  function applyActiveViewDom(targetView) {
    const viewVpd = document.getElementById('view-vpd');
    const viewMeteo = document.getElementById('view-meteo');
    if (viewVpd) viewVpd.hidden = targetView !== 'vpd';
    if (viewMeteo) viewMeteo.hidden = targetView !== 'meteo';
  }

  function switchView(targetView, pushHistory = true) {
    STATE.activeView = targetView;
    applyActiveViewDom(targetView);

    try {
      window.scrollTo({ top: 0, behavior: 'instant' });
    } catch (_) {
      window.scrollTo(0, 0);
    }

    if (targetView === 'meteo') {
      const selMeteo = document.getElementById('sel-station-meteo');
      if (selMeteo) selMeteo.value = STATE.station;
      if (pushHistory && window.history && window.history.pushState) {
        window.history.pushState({ view: 'meteo' }, '');
      }
      renderMeteoDashboard();
    } else {
      const selMain = document.getElementById('sel-station');
      if (selMain) selMain.value = STATE.station;
      renderAll();
    }
  }

  function resetToClientDefaults(notify = false) {
    STATE.station = CLIENT.defaultStation;
    STATE.soil = CLIENT.defaultSoil;
    STATE.crop = CLIENT.defaultCrop;
    STATE.timeframe = getDefaultTimeframe();
    STATE.activeView = 'vpd';
    applyActiveViewDom('vpd');
    syncTimeframePills();
    populateDropdowns();
    renderAll();
    if (notify) {
      showToast('Ripristinati i parametri della tua azienda');
    }
  }

  const MAX_CFR_LAG_HOURS = 3.5;

  function getRomeClock() {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Rome',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(now);
    const map = {};
    parts.forEach((p) => {
      map[p.type] = p.value;
    });
    const year = parseInt(map.year, 10);
    const month = parseInt(map.month, 10);
    const day = parseInt(map.day, 10);
    const hh = parseInt(map.hour, 10) % 24;
    const mm = parseInt(map.minute, 10);
    const ymd = `${map.year}-${map.month}-${map.day}`;
    const hourStr = `${ymd} ${String(hh).padStart(2, '0')}:00`;
    return {
      year,
      month,
      day,
      hh,
      mm,
      ymd,
      hourStr,
      totalMinutes: hh * 60 + mm
    };
  }

  function resolveEffectiveCurrent(stData) {
    if (!stData) return null;
    const clk = getRomeClock();
    const baseCur = stData.current ? { ...stData.current } : null;
    const hourly = stData.hourly || [];
    const lastRealTs = stData.last_real_ts || (baseCur && baseCur.last_cfr_ts) || null;

    let isFallback = Boolean(baseCur && baseCur.is_fallback);
    if (!isFallback && lastRealTs) {
      const dtLastReal = parseTs(lastRealTs);
      const dtNowRome = new Date(clk.year, clk.month - 1, clk.day, clk.hh, clk.mm);
      const liveLagHours = (dtNowRome.getTime() - dtLastReal.getTime()) / 3600000;
      if (liveLagHours > MAX_CFR_LAG_HOURS) {
        isFallback = true;
      }
    }

    if (isFallback && hourly.length > 0) {
      let chosen = null;
      for (let i = 0; i < hourly.length; i++) {
        if (hourly[i].ts <= clk.hourStr) {
          chosen = hourly[i];
        } else {
          break;
        }
      }
      if (!chosen) chosen = hourly[0];
      if (chosen) {
        return {
          ts: chosen.ts,
          t: chosen.t,
          rh: chosen.rh,
          vpd: chosen.vpd,
          rain: chosen.rain !== undefined ? chosen.rain : null,
          source: 'OPEN_METEO_FALLBACK',
          is_fallback: true,
          last_cfr_ts: lastRealTs
        };
      }
    }

    return baseCur;
  }

  function computeTodayDiurnalVpd(hourly, fallbackDateStr) {
    const clk = getRomeClock();
    const filterDayWindow = (ymd) =>
      hourly.filter((r) => {
        if (!r.ts.startsWith(ymd)) return false;
        const hh = parseInt(r.ts.slice(11, 13), 10);
        return hh >= 9 && hh <= 19;
      });

    let targetDate = clk.ymd;
    let rows = filterDayWindow(targetDate);
    if (rows.length === 0 && fallbackDateStr) {
      targetDate = fallbackDateStr;
      rows = filterDayWindow(targetDate);
    }

    if (rows.length === 0) {
      return { date: targetDate, avgVpd: null };
    }

    const avgVpd = rows.reduce((acc, r) => acc + r.vpd, 0) / rows.length;
    return { date: targetDate, avgVpd };
  }

  function renderForecastCards(cropCfg, soilKey, hourly, refDateStr) {
    const container = document.getElementById('forecast-grid');
    if (!container) return;

    // Raggruppa per data YYYY-MM-DD
    const byDate = {};
    hourly.forEach((r) => {
      const d = r.ts.slice(0, 10);
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(r);
    });

    const allDates = Object.keys(byDate).sort();
    // Prendi Oggi (refDateStr) e i 2 giorni successivi
    const targetDates = allDates.filter((d) => d >= refDateStr).slice(0, 3);
    const labelsMap = ['OGGI (10-17)', 'DOMANI (D+1)', 'DOPODOMANI (D+2)'];

    container.innerHTML = '';
    targetDates.forEach((dStr, idx) => {
      const rows = byDate[dStr] || [];
      // Finestra agronomica diurna 10:00 - 17:00 (da vpd_config.json)
      const daytime = rows.filter((r) => {
        const hh = parseInt(r.ts.slice(11, 13), 10);
        return hh >= 10 && hh <= 17;
      });
      const sample = daytime.length > 0 ? daytime : rows;
      if (sample.length === 0) return;

      const avgDiurno = sample.reduce((a, b) => a + b.vpd, 0) / sample.length;
      let peakRow = rows[0];
      rows.forEach((r) => {
        if (r.vpd > peakRow.vpd) peakRow = r;
      });

      const band = getBandForVpd(cropCfg, avgDiurno);
      const soilAction = (band && band.azioni_suolo && band.azioni_suolo[soilKey]) || {
        titolo: '-',
        dettaglio: ''
      };

      const card = document.createElement('div');
      card.className = 'fcast-box';
      card.style.borderLeftColor = band ? band.colore_hex : '#64748b';

      const tagTitle = labelsMap[idx] || formatDateHuman(dStr);
      card.innerHTML = `
        <div class="fcast-day">
          <span>${tagTitle}</span>
          <span>${formatDateHuman(dStr)}</span>
        </div>
        <div class="fcast-vpd" style="color:${band.colore_hex};">
          ${avgDiurno.toFixed(2)} kPa <span style="font-size:0.72rem;font-weight:600;color:#64748b;">media diurna</span>
        </div>
        <div class="fcast-peak">
          Picco max: <strong>${peakRow.vpd.toFixed(2)} kPa</strong> alle ${peakRow.ts.slice(11, 16)} (${peakRow.t.toFixed(1)}°C • ${peakRow.rh.toFixed(0)}%)
        </div>
        <div class="fcast-action" style="color:${band.colore_hex};">${soilAction.titolo}</div>
        <div class="fcast-detail">${soilAction.dettaglio}</div>
      `;
      container.appendChild(card);
    });
  }

  function computeAutoZoomY(series, cropCfg) {
    const maxScaleCfg = (cropCfg.scala_grafico_kpa && cropCfg.scala_grafico_kpa.max) || 3.5;
    const maxDataVpd = Math.max(0, ...series.map((r) => r.vpd || 0));
    const fasce = cropCfg.fasce || [];
    const azzurroBand = fasce[1];
    const minFloor = azzurroBand && azzurroBand.vpd_max ? azzurroBand.vpd_max + 0.2 : 1.0;
    const rawTarget = Math.max(minFloor, maxDataVpd * 1.18 + 0.22);

    const cleanCeilings = [1.0, 1.2, 1.5, 1.8, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0];
    let yMax = cleanCeilings.find((c) => c >= rawTarget);
    if (!yMax) {
      yMax = Math.ceil((rawTarget + 0.25) * 2) / 2;
    }
    if (yMax > maxScaleCfg && maxDataVpd + 0.2 <= maxScaleCfg) {
      yMax = maxScaleCfg;
    }

    let stepSize = 0.5;
    if (yMax <= 1.0) stepSize = 0.2;
    else if (yMax <= 1.8) stepSize = 0.3;
    else if (yMax <= 4.0) stepSize = 0.5;
    else stepSize = 1.0;

    return { yMax, stepSize, isZoomed: yMax < maxScaleCfg, maxScaleCfg };
  }

  function ensureChartDomContainers() {
    const canvas = document.getElementById('vpd-chart');
    if (!canvas) return null;

    let wrapper = canvas.closest('.chart-wrapper');
    if (!wrapper) return null;

    let outer = wrapper.closest('.chart-scroll-outer');
    if (!outer) {
      outer = document.createElement('div');
      outer.className = 'chart-scroll-outer';
      outer.id = 'chart-scroll-outer';
      wrapper.parentNode.insertBefore(outer, wrapper);
      outer.appendChild(wrapper);
    }

    let scrollHint = document.getElementById('chart-scroll-hint');
    if (!scrollHint) {
      scrollHint = document.createElement('div');
      scrollHint.className = 'chart-scroll-hint';
      scrollHint.id = 'chart-scroll-hint';
      scrollHint.innerHTML = '<span>↔️ Scorri a sinistra per esplorare tutti i 7 giorni</span>';
      outer.parentNode.insertBefore(scrollHint, outer);
    }

    const touchBar = document.getElementById('chart-touch-bar');
    if (touchBar) {
      touchBar.remove();
    }

    return { canvas, wrapper, outer, scrollHint };
  }

  /**
   * Calcola la linea di tendenza VPD diurno (fascia 10:00–19:00) per ogni giorno nella serie.
   * Ancora la media giornaliera al punto centrale della fascia diurna (preferibilmente 14:00 o 15:00).
   */
  function computeDiurnalTrendSeries(series) {
    const byDate = new Map();
    series.forEach((r, idx) => {
      const ymd = r.ts.slice(0, 10);
      const hh = parseInt(r.ts.slice(11, 13), 10);
      if (hh >= 10 && hh <= 19) {
        if (!byDate.has(ymd)) byDate.set(ymd, []);
        byDate.get(ymd).push({ idx, hh, vpd: r.vpd });
      }
    });

    const values = new Array(series.length).fill(null);
    const points = [];

    byDate.forEach((items, ymd) => {
      if (!items.length) return;
      const avg = items.reduce((acc, it) => acc + it.vpd, 0) / items.length;
      // Scegli il punto centrale della fascia 10-19 (14:00 o 15:00, altrimenti mediano)
      let anchor = items.find((it) => it.hh === 14) || items.find((it) => it.hh === 15);
      if (!anchor) {
        anchor = items[Math.floor(items.length / 2)];
      }
      values[anchor.idx] = avg;
      points.push({ idx: anchor.idx, avg, date: ymd });
    });

    return { values, points };
  }

  function renderChart(stData, cropCfg, soilKey) {
    const dom = ensureChartDomContainers();
    if (!dom) return;
    const { canvas, wrapper, outer, scrollHint } = dom;

    let series = stData.hourly || [];
    if (series.length === 0) return;

    const isMobile = isMobileViewport();
    const clk = getRomeClock();
    const effectiveCur = resolveEffectiveCurrent(stData);
    const curTs = (effectiveCur && effectiveCur.ts) || stData.last_real_ts || series[series.length - 1].ts;

    // Filtro timeframe ancorato alla data attuale (non al timestamp di eventuale guasto CFR)
    const todayPrefix = curTs ? curTs.slice(0, 10) : clk.ymd;

    if (STATE.timeframe === 'today') {
      series = series.filter((r) => r.ts.slice(0, 10) >= todayPrefix);
    } else if (STATE.timeframe === '5d') {
      const dtCut = parseTs(`${todayPrefix} 00:00`);
      dtCut.setDate(dtCut.getDate() - 3);
      const y = dtCut.getFullYear();
      const m = String(dtCut.getMonth() + 1).padStart(2, '0');
      const d = String(dtCut.getDate()).padStart(2, '0');
      const minStr = `${y}-${m}-${d} 00:00`;
      series = series.filter((r) => r.ts >= minStr);
    }

    if (series.length === 0) {
      series = stData.hourly || [];
    }

    const labels = series.map((r) => r.ts);

    // Indice di giunzione grafica (ultimo dato reale CFR disponibile nella finestra)
    let lastRealIdx = -1;
    series.forEach((r, idx) => {
      if (r.s === 'R') lastRealIdx = idx;
    });

    // Indice dello stato attuale effettivo (avanza su Open-Meteo se la centralina è offline)
    let currentIdx = -1;
    series.forEach((r, idx) => {
      if (r.ts <= curTs) currentIdx = idx;
    });
    if (currentIdx < 0) {
      currentIdx = lastRealIdx >= 0 ? lastRealIdx : 0;
    }
    const isCurrentFallback =
      Boolean(effectiveCur && effectiveCur.is_fallback) ||
      (series[currentIdx] && series[currentIdx].s === 'F');

    const realValues = series.map((r) => (r.s === 'R' ? r.vpd : null));
    const forecastValues = series.map((r, idx) => {
      if (r.s === 'F') return r.vpd;
      // Aggancia l'inizio della linea tratteggiata all'ultimo punto reale per continuità visiva (zero buchi)
      if (idx === lastRealIdx) return r.vpd;
      return null;
    });
    const diurnalTrend = computeDiurnalTrendSeries(series);

    // Auto-Zoom intelligente asse Y
    const { yMax, stepSize } = computeAutoZoomY(series, cropCfg);

    if (STATE.chart) {
      STATE.chart.destroy();
      STATE.chart = null;
    }

    // Vista compatta in schermata su tutte le finestre temporali (nessuno scorrimento orizzontale su -7gg)
    const isMobileScrollable = false;
    outer.classList.remove('is-scrollable');
    wrapper.style.width = '100%';
    outer.scrollLeft = 0;
    scrollHint.classList.remove('visible');

    // Precalcola gli indici esatti dei tick sull'asse X centrati a mezzogiorno (zero tagli ai bordi, zero sovrapposizioni)
    const allowedTickIndices = new Set();
    labels.forEach((ts, idx) => {
      const hhmm = ts.slice(11, 16);
      if (hhmm === '12:00') {
        allowedTickIndices.add(idx);
      } else if (STATE.timeframe === 'today' && !isMobile && (hhmm === '06:00' || hhmm === '18:00')) {
        allowedTickIndices.add(idx);
      }
    });

    // Plugin sfondo fasce vpd_config.json + separatori mezzanotte + linea ORA + mirino punto attivo
    const vpdBandsPlugin = {
      id: 'vpdBandsBackground',
      beforeDraw(chart) {
        const { ctx, chartArea, scales } = chart;
        if (!chartArea || !scales.y) return;
        const yScale = scales.y;
        const xScale = scales.x;

        ctx.save();
        (cropCfg.fasce || []).forEach((f) => {
          const yBottomVal = Math.max(0, f.vpd_min);
          const yTopVal = f.vpd_max !== null ? Math.min(yMax, f.vpd_max) : yMax;
          if (yTopVal <= yBottomVal) return;

          const topPx = yScale.getPixelForValue(yTopVal);
          const botPx = yScale.getPixelForValue(yBottomVal);

          ctx.fillStyle = f.colore_rgba_sfondo || 'rgba(0,0,0,0.04)';
          ctx.fillRect(chartArea.left, topPx, chartArea.right - chartArea.left, botPx - topPx);

          // Linea orizzontale tratteggiata di soglia
          if (f.vpd_max !== null && f.vpd_max < yMax) {
            ctx.beginPath();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(71, 85, 105, 0.34)';
            ctx.lineWidth = 1;
            ctx.moveTo(chartArea.left, topPx);
            ctx.lineTo(chartArea.right, topPx);
            ctx.stroke();
          }
        });

        // Linee verticali di separazione giorno a mezzanotte (00:00)
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = 'rgba(71, 85, 105, 0.24)';
        ctx.lineWidth = 1;
        labels.forEach((ts, idx) => {
          if (idx > 0 && ts.slice(11, 16) === '00:00') {
            const xMidnight = xScale.getPixelForValue(idx);
            if (xMidnight >= chartArea.left && xMidnight <= chartArea.right) {
              ctx.beginPath();
              ctx.moveTo(xMidnight, chartArea.top);
              ctx.lineTo(xMidnight, chartArea.bottom);
              ctx.stroke();
            }
          }
        });

        // Linea verticale dello stato attuale (ORA -> PREVISIONE)
        if (currentIdx >= 0 && currentIdx < labels.length - 1) {
          const xNow = xScale.getPixelForValue(currentIdx);
          if (xNow >= chartArea.left && xNow <= chartArea.right) {
            ctx.beginPath();
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = '#4f46e5';
            ctx.lineWidth = 1.6;
            ctx.moveTo(xNow, chartArea.top);
            ctx.lineTo(xNow, chartArea.bottom);
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.fillStyle = '#4f46e5';
            ctx.font = '700 9.5px "Plus Jakarta Sans", sans-serif';
            const tagTxt = isMobile ? 'ORA → PREV' : 'ORA → PREV.';
            const tw = ctx.measureText(tagTxt).width + 10;
            const bx = Math.min(Math.max(chartArea.left + 2, xNow - tw / 2), chartArea.right - tw - 2);
            ctx.beginPath();
            if (ctx.roundRect) {
              ctx.roundRect(bx, chartArea.top + 4, tw, 16, 4);
            } else {
              ctx.rect(bx, chartArea.top + 4, tw, 16);
            }
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.fillText(tagTxt, bx + 5, chartArea.top + 15);
          }
        }
        ctx.restore();
      }
    };

    const formatYTick = (val) => {
      if (Math.abs(val) < 0.001) return '0';
      return Number(val).toFixed(1).replace('.', ',');
    };

    const yAxisCommon = {
      min: 0,
      max: yMax,
      grid: { display: false },
      border: { display: false },
      ticks: {
        stepSize,
        padding: 4,
        font: { family: 'JetBrains Mono', size: isMobile ? 9.5 : 10, weight: '700' },
        color: '#334155',
        callback: formatYTick
      }
    };

    const scalesCfg = {
      x: {
        grid: { display: false },
        border: { color: '#cbd5e1' },
        afterBuildTicks(axis) {
          if (allowedTickIndices.size > 0) {
            axis.ticks = Array.from(allowedTickIndices).map((idx) => ({ value: idx }));
          }
        },
        ticks: {
          maxRotation: 0,
          minRotation: 0,
          autoSkip: false,
          padding: 5,
          font: {
            family: 'Plus Jakarta Sans',
            size: isMobile ? (STATE.timeframe === 'full' ? 8.5 : 9.5) : 10.5,
            weight: '700'
          },
          color: '#334155',
          callback(val) {
            const ts = labels[val];
            if (!ts) return '';
            const hhmm = ts.slice(11, 16);
            const ymd = ts.slice(0, 10);
            const dt = parseTs(ts);
            const dd = String(dt.getDate()).padStart(2, '0');
            const mo = String(dt.getMonth() + 1).padStart(2, '0');
            const dayLbl = ymd === todayPrefix ? 'OGGI' : GIORNI_BREVE[dt.getDay()];

            if (STATE.timeframe === 'today') {
              if (hhmm === '12:00') {
                return [`${dayLbl} 12h`, `${dd}/${mo}`];
              }
              return hhmm;
            }
            if (isMobile && STATE.timeframe === 'full') {
              return [dayLbl, dd];
            }
            return [dayLbl, `${dd}/${mo}`];
          }
        }
      },
      y: {
        ...yAxisCommon,
        position: 'left',
        title: {
          display: !isMobile,
          text: 'VPD (kPa)',
          font: { family: 'Plus Jakarta Sans', size: 11, weight: '700' },
          color: '#475569'
        }
      }
    };

    // Nella vista -7gg scorrevole su smartphone mostriamo la scala Y anche a destra (lato ORA + Previsioni)
    if (isMobileScrollable) {
      scalesCfg.yRight = {
        ...yAxisCommon,
        position: 'right'
      };
    }

    const pointRadiusBase = 0;

    STATE.chart = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'Tendenza Media VPD diurno',
            data: diurnalTrend.values,
            borderColor: '#1e293b',
            backgroundColor: '#ffffff',
            borderWidth: isMobile ? 3.2 : 3.4,
            pointRadius: (ctx) => (diurnalTrend.values[ctx.dataIndex] !== null ? (isMobile ? 4.5 : 5) : 0),
            pointHoverRadius: 0,
            pointBackgroundColor: '#ffffff',
            pointBorderColor: '#1e293b',
            pointBorderWidth: 2.5,
            tension: 0.25,
            spanGaps: true,
            order: 0
          },
          {
            label: 'Rilevato Centralina CFR',
            data: realValues,
            borderColor: 'rgba(100, 116, 139, 0.52)',
            backgroundColor: 'rgba(100, 116, 139, 0.52)',
            borderWidth: isMobile ? 1.3 : 1.5,
            pointRadius: (ctx) => (!isCurrentFallback && ctx.dataIndex === currentIdx ? 4.5 : pointRadiusBase),
            pointHoverRadius: 0,
            pointBackgroundColor: (ctx) => (!isCurrentFallback && ctx.dataIndex === currentIdx ? '#facc15' : 'rgba(100, 116, 139, 0.52)'),
            pointBorderColor: '#1e293b',
            pointBorderWidth: 1.8,
            tension: 0.24,
            spanGaps: true,
            order: 1
          },
          {
            label: 'Previsione Open-Meteo (+2gg)',
            data: forecastValues,
            borderColor: 'rgba(99, 102, 241, 0.48)',
            backgroundColor: 'rgba(99, 102, 241, 0.48)',
            borderWidth: isMobile ? 1.3 : 1.5,
            borderDash: [4, 4],
            pointRadius: (ctx) => (isCurrentFallback && ctx.dataIndex === currentIdx ? 4.5 : pointRadiusBase),
            pointHoverRadius: 0,
            pointBackgroundColor: (ctx) => (isCurrentFallback && ctx.dataIndex === currentIdx ? '#facc15' : 'rgba(99, 102, 241, 0.48)'),
            pointBorderColor: '#1e293b',
            pointBorderWidth: 1.8,
            tension: 0.24,
            spanGaps: true,
            order: 2
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 220 },
        events: [],
        plugins: {
          legend: { display: false },
          tooltip: { enabled: false }
        },
        scales: scalesCfg
      },
      plugins: [vpdBandsPlugin]
    });

    // Consente lo scroll nativo fluido: orizzontale+verticale su -7gg mobile, verticale + scrub orizzontale sulle altre viste
    canvas.style.touchAction = isMobileScrollable ? 'pan-x pan-y' : 'pan-y';

    if (isMobileScrollable) {
      requestAnimationFrame(() => {
        outer.scrollLeft = outer.scrollWidth;
      });
    }

    // Render legenda fasce dinamica sotto il grafico (stesso colore del grafico, stato + titolo + dettaglio, senza kPa)
    const bandsEl = document.getElementById('bands-legend');
    if (bandsEl) {
      bandsEl.innerHTML = '';
      (cropCfg.fasce || []).forEach((f) => {
        const act = (f.azioni_suolo && f.azioni_suolo[soilKey]) || {
          titolo: f.stato_traspirativo,
          dettaglio: ''
        };
        const isActiveToday = Boolean(STATE.todayBandId && f.id === STATE.todayBandId);
        const div = document.createElement('div');
        div.className = isActiveToday ? 'band-chip is-active-today' : 'band-chip';
        div.style.background = f.colore_rgba_sfondo || '#f8fafc';
        div.style.borderColor = f.colore_hex || 'var(--border-light)';
        if (isActiveToday) {
          div.style.setProperty('--band-glow', hexToRgba(f.colore_hex, 0.34));
        }
        div.innerHTML = `
          <span class="band-dot" style="background:${f.colore_hex};"></span>
          <div class="band-chip-body">
            <div class="band-chip-head">
              <span class="band-chip-state">${f.stato_traspirativo}</span>
              <span class="band-chip-title">${act.titolo}</span>
            </div>
            ${act.dettaglio ? `<div class="band-chip-detail">${act.dettaglio}</div>` : ''}
          </div>
        `;
        bandsEl.appendChild(div);
      });

      const activeChip = bandsEl.querySelector('.band-chip.is-active-today');
      if (activeChip) {
        requestAnimationFrame(() => {
          if (bandsEl.scrollWidth > bandsEl.clientWidth) {
            const targetLeft = activeChip.offsetLeft - (bandsEl.clientWidth - activeChip.offsetWidth) / 2;
            bandsEl.scrollLeft = Math.max(0, targetLeft);
          }
        });
      }
    }
  }

  function renderAll() {
    if (!STATE.vpdConfig || !STATE.dataset) return;

    const stData = STATE.dataset.stations[STATE.station];
    const cropCfg = STATE.vpdConfig.colture[STATE.crop];
    const soilCfg = STATE.vpdConfig.suoli[STATE.soil];
    if (!stData || !cropCfg || !soilCfg) return;

    // Header cliente e stazione predefinita
    const defStObj = STATE.dataset.stations[CLIENT.defaultStation];
    const defStName = defStObj ? defStObj.name : CLIENT.defaultStation;
    const badgeEl = document.getElementById('client-badge');
    if (badgeEl) {
      badgeEl.textContent = `${CLIENT.companyName} • Zona: ${defStName}`;
    }

    // Controllo se l'utente sta simulando una combinazione diversa dai suoi default
    const isModified =
      STATE.station !== CLIENT.defaultStation ||
      STATE.soil !== CLIENT.defaultSoil ||
      STATE.crop !== CLIENT.defaultCrop;
    const resetBar = document.getElementById('sim-reset-bar');
    if (resetBar) {
      resetBar.classList.toggle('active', isModified);
    }

    // Riquadro Principale Neutro (VPD Istantaneo + Tendenza 3 Giorni + Consiglio Diurno)
    const cur = resolveEffectiveCurrent(stData);
    if (cur) {
      const srcTag = document.getElementById('hero-source-tag');
      if (srcTag) {
        srcTag.textContent = cur.is_fallback
          ? `🌤️ Stima oraria • ${formatTsShort(cur.ts)}`
          : `${formatTsShort(cur.ts)}`;
      }

      const vpdValEl = document.getElementById('hero-vpd-num');
      if (vpdValEl) vpdValEl.textContent = cur.vpd.toFixed(2);

      // Media VPD diurna odierna (09:00-19:00: dati reali passati + previsione Open-Meteo)
      const todayDiurnal = computeTodayDiurnalVpd(stData.hourly, cur.ts ? cur.ts.slice(0, 10) : null);
      const focusVpd = todayDiurnal.avgVpd !== null ? todayDiurnal.avgVpd : cur.vpd;
      const focusBand = getBandForVpd(cropCfg, focusVpd);
      STATE.todayBandId = focusBand ? focusBand.id : null;

      const trendBadgeEl = document.getElementById('trend-main-badge');
      if (trendBadgeEl) trendBadgeEl.textContent = 'Indicazioni VPD diurno odierno (09:00-19:00)';

      const todayValEl = document.getElementById('trend-today-val');
      if (todayValEl) {
        todayValEl.textContent = todayDiurnal.avgVpd !== null ? todayDiurnal.avgVpd.toFixed(2).replace('.', ',') : 'N.D.';
      }

      const todayDotEl = document.getElementById('trend-today-dot');
      if (todayDotEl) {
        todayDotEl.style.background = focusBand ? focusBand.colore_hex : '#64748b';
      }

      const todayStateEl = document.getElementById('trend-today-state');
      if (todayStateEl) {
        todayStateEl.textContent = focusBand ? focusBand.stato_traspirativo : 'N.D.';
      }

      // Il consiglio irriguo si basa sulla media diurna odierna 09:00-19:00
      const action = (focusBand && focusBand.azioni_suolo && focusBand.azioni_suolo[STATE.soil]) || {
        titolo: 'N.D.',
        dettaglio: ''
      };

      const adviceBox = document.getElementById('hero-advice-box');
      if (adviceBox && focusBand) {
        adviceBox.style.borderLeftColor = focusBand.colore_hex;
      }
      const adviceKicker = document.getElementById('hero-advice-kicker');
      if (adviceKicker) adviceKicker.textContent = 'INDICAZIONE IRRIGUA PER OGGI (DIURNO 09:00–19:00)';

      const actTitleEl = document.getElementById('hero-action-title');
      if (actTitleEl) actTitleEl.textContent = action.titolo;

      const actDetEl = document.getElementById('hero-action-detail');
      if (actDetEl) actDetEl.textContent = action.dettaglio;

      const fbNotice = document.getElementById('fallback-notice');
      if (fbNotice) {
        if (cur.is_fallback) {
          fbNotice.textContent = `⚠️ Centralina CFR ${stData.name} in ritardo di trasmissione (ultimo dato reale: ${formatTsShort(cur.last_cfr_ts)}). Visualizzata temporaneamente la stima modellistica oraria.`;
          fbNotice.classList.add('visible');
        } else {
          fbNotice.classList.remove('visible');
        }
      }

      const metricsHeaderEl = document.getElementById('metrics-header');
      if (metricsHeaderEl) {
        const refHour = cur.ts ? cur.ts.slice(11, 16) : '';
        metricsHeaderEl.textContent = `Dati riferiti all'ora precedente alla visualizzazione${refHour ? ` (ore ${refHour})` : ''}`;
      }

      document.getElementById('val-temp').textContent = `${cur.t.toFixed(1)} °C`;
      document.getElementById('val-rh').textContent = `${cur.rh.toFixed(0)} %`;
    }

    renderChart(stData, cropCfg, STATE.soil);

    // Box caratteristiche del terreno (senza Indicatore Chiave Coltura)
    const noteBox = document.getElementById('agro-note-box');
    if (noteBox) {
      const soilNote =
        (soilCfg.caratteristica_per_coltura && soilCfg.caratteristica_per_coltura[STATE.crop]) ||
        soilCfg.caratteristica ||
        '';
      const soilNoteHtml = soilNote.replace(/\n/g, '<br>');
      noteBox.innerHTML = `
        <div class="agro-note-title">🪨 Caratteristiche del Terreno (${soilCfg.nome_visualizzato})</div>
        <div class="agro-note-body">${soilNoteHtml}</div>
      `;
    }

    const footerSync = document.getElementById('footer-sync');
    if (footerSync) {
      footerSync.textContent = `Ultimo sync database: ${STATE.dataset.generated_at} • Rete CFR Toscana & Ensemble ECMWF/ICON-EU`;
    }
  }

  function destroyMeteoCharts() {
    ['temp', 'rh', 'rain'].forEach((k) => {
      if (STATE.meteoCharts[k]) {
        STATE.meteoCharts[k].destroy();
        STATE.meteoCharts[k] = null;
      }
    });
  }

  function computeDynamicRainScale(maxMm) {
    if (maxMm <= 0) return { yMax: 5, stepSize: 1 };
    if (maxMm <= 0.5) return { yMax: 1.0, stepSize: 0.2 };
    if (maxMm <= 1.5) return { yMax: 2.0, stepSize: 0.5 };
    if (maxMm <= 4) return { yMax: Math.ceil(maxMm * 1.25), stepSize: 1 };
    if (maxMm <= 10) return { yMax: Math.ceil((maxMm * 1.2) / 2) * 2, stepSize: 2 };
    if (maxMm <= 25) return { yMax: Math.ceil((maxMm * 1.2) / 5) * 5, stepSize: 5 };
    return { yMax: Math.ceil((maxMm * 1.18) / 10) * 10, stepSize: 10 };
  }

  function computeNiceTempScale(values) {
    const valid = values.filter((v) => v !== null && v !== undefined && !Number.isNaN(v));
    if (!valid.length) return { yMin: 0, yMax: 30, stepSize: 5 };
    const minVal = Math.min(...valid);
    const maxVal = Math.max(...valid);
    const span = maxVal - minVal;
    const stepSize = span <= 14 ? 2 : 5;
    let yMin = Math.floor((minVal - 1.5) / stepSize) * stepSize;
    let yMax = Math.ceil((maxVal + 1.5) / stepSize) * stepSize;
    if (yMax <= yMin) yMax = yMin + stepSize;
    return { yMin, yMax, stepSize };
  }

  function buildMeteoGridPlugin(labels, currentIdx, isMobile, showZeroLine) {
    return {
      id: 'meteoGridLines',
      beforeDraw(chart) {
        const { ctx, chartArea, scales } = chart;
        if (!chartArea || !scales.x || !scales.y) return;

        ctx.save();
        if (showZeroLine && scales.y.min < 0 && scales.y.max > 0) {
          const yZero = scales.y.getPixelForValue(0);
          ctx.beginPath();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(14, 165, 233, 0.55)';
          ctx.lineWidth = 1.2;
          ctx.moveTo(chartArea.left, yZero);
          ctx.lineTo(chartArea.right, yZero);
          ctx.stroke();
        }

        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = 'rgba(71, 85, 105, 0.22)';
        ctx.lineWidth = 1;
        labels.forEach((ts, idx) => {
          if (idx > 0 && ts.slice(11, 16) === '00:00') {
            const xMidnight = scales.x.getPixelForValue(idx);
            if (xMidnight >= chartArea.left && xMidnight <= chartArea.right) {
              ctx.beginPath();
              ctx.moveTo(xMidnight, chartArea.top);
              ctx.lineTo(xMidnight, chartArea.bottom);
              ctx.stroke();
            }
          }
        });

        if (currentIdx >= 0 && currentIdx < labels.length - 1) {
          const xNow = scales.x.getPixelForValue(currentIdx);
          if (xNow >= chartArea.left && xNow <= chartArea.right) {
            ctx.beginPath();
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = '#4f46e5';
            ctx.lineWidth = 1.5;
            ctx.moveTo(xNow, chartArea.top);
            ctx.lineTo(xNow, chartArea.bottom);
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.fillStyle = '#4f46e5';
            ctx.font = '700 9px "Plus Jakarta Sans", sans-serif';
            const tagTxt = isMobile ? 'ORA → PREV' : 'ORA → PREV.';
            const tw = ctx.measureText(tagTxt).width + 10;
            const bx = Math.min(Math.max(chartArea.left + 2, xNow - tw / 2), chartArea.right - tw - 2);
            ctx.beginPath();
            if (ctx.roundRect) {
              ctx.roundRect(bx, chartArea.top + 3, tw, 15, 4);
            } else {
              ctx.rect(bx, chartArea.top + 3, tw, 15);
            }
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.fillText(tagTxt, bx + 5, chartArea.top + 13.5);
          }
        }
        ctx.restore();
      }
    };
  }

  function buildMeteoLineChart(canvasId, cfg) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    const {
      labels,
      realSeries,
      foreSeries,
      realColor,
      yMin,
      yMax,
      stepSize,
      unitSuffix,
      currentIdx,
      isCurrentFallback,
      allowedTickIndices,
      todayPrefix,
      isMobile,
      showZeroLine
    } = cfg;

    return new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'Reale CFR',
            data: realSeries,
            borderColor: realColor,
            backgroundColor: realColor,
            borderWidth: isMobile ? 1.9 : 2.1,
            pointRadius: (ctx) => (!isCurrentFallback && ctx.dataIndex === currentIdx ? 4.3 : 0),
            pointHoverRadius: 0,
            pointBackgroundColor: (ctx) => (!isCurrentFallback && ctx.dataIndex === currentIdx ? '#facc15' : realColor),
            pointBorderColor: '#1e293b',
            pointBorderWidth: 1.8,
            tension: 0.24,
            spanGaps: true
          },
          {
            label: 'Prev. Open-Meteo',
            data: foreSeries,
            borderColor: '#6366f1',
            backgroundColor: '#6366f1',
            borderWidth: isMobile ? 1.8 : 2.0,
            borderDash: [5, 4],
            pointRadius: (ctx) => (isCurrentFallback && ctx.dataIndex === currentIdx ? 4.3 : 0),
            pointHoverRadius: 0,
            pointBackgroundColor: (ctx) => (isCurrentFallback && ctx.dataIndex === currentIdx ? '#facc15' : '#6366f1'),
            pointBorderColor: '#1e293b',
            pointBorderWidth: 1.8,
            tension: 0.24,
            spanGaps: true
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 200 },
        events: [],
        plugins: {
          legend: { display: false },
          tooltip: { enabled: false }
        },
        scales: {
          x: {
            grid: { display: false },
            border: { color: '#cbd5e1' },
            afterBuildTicks(axis) {
              if (allowedTickIndices.size > 0) {
                axis.ticks = Array.from(allowedTickIndices).map((idx) => ({ value: idx }));
              }
            },
            ticks: {
              maxRotation: 0,
              minRotation: 0,
              autoSkip: false,
              padding: 4,
              font: {
                family: 'Plus Jakarta Sans',
                size: isMobile ? 8.5 : 10,
                weight: '700'
              },
              color: '#334155',
              callback(val) {
                const ts = labels[val];
                if (!ts) return '';
                const ymd = ts.slice(0, 10);
                const dt = parseTs(ts);
                const dd = String(dt.getDate()).padStart(2, '0');
                const mo = String(dt.getMonth() + 1).padStart(2, '0');
                const dayLbl = ymd === todayPrefix ? 'OGGI' : GIORNI_BREVE[dt.getDay()];
                return isMobile ? [dayLbl, dd] : [dayLbl, `${dd}/${mo}`];
              }
            }
          },
          y: {
            min: yMin,
            max: yMax,
            grid: { color: 'rgba(148, 163, 184, 0.2)' },
            border: { display: false },
            ticks: {
              stepSize,
              padding: 4,
              font: { family: 'JetBrains Mono', size: isMobile ? 9.5 : 10, weight: '700' },
              color: '#334155',
              callback: (v) => `${v}${unitSuffix}`
            }
          }
        }
      },
      plugins: [buildMeteoGridPlugin(labels, currentIdx, isMobile, showZeroLine)]
    });
  }

  function renderMeteoDashboard() {
    if (!STATE.dataset) return;
    const stData = STATE.dataset.stations[STATE.station];
    if (!stData) return;

    const series = stData.hourly || [];
    if (series.length === 0) return;

    destroyMeteoCharts();

    const isMobile = isMobileViewport();
    const clk = getRomeClock();
    const effectiveCur = resolveEffectiveCurrent(stData);
    const curTs = (effectiveCur && effectiveCur.ts) || stData.last_real_ts || series[series.length - 1].ts;
    const todayPrefix = curTs ? curTs.slice(0, 10) : clk.ymd;

    const labels = series.map((r) => r.ts);
    let lastRealIdx = -1;
    series.forEach((r, idx) => {
      if (r.s === 'R') lastRealIdx = idx;
    });

    let currentIdx = -1;
    series.forEach((r, idx) => {
      if (r.ts <= curTs) currentIdx = idx;
    });
    if (currentIdx < 0) currentIdx = lastRealIdx >= 0 ? lastRealIdx : 0;
    const isCurrentFallback =
      Boolean(effectiveCur && effectiveCur.is_fallback) ||
      (series[currentIdx] && series[currentIdx].s === 'F');

    const allowedTickIndices = new Set();
    labels.forEach((ts, idx) => {
      if (ts.slice(11, 16) === '12:00') {
        allowedTickIndices.add(idx);
      }
    });

    // Serie Temperatura e Umidità Relativa (-7gg reali CFR + Prev. +2gg Open-Meteo)
    const realTemp = series.map((r) => (r.s === 'R' ? r.t : null));
    const foreTemp = series.map((r, idx) => (r.s === 'F' || idx === lastRealIdx ? r.t : null));
    const realRh = series.map((r) => (r.s === 'R' ? r.rh : null));
    const foreRh = series.map((r, idx) => (r.s === 'F' || idx === lastRealIdx ? r.rh : null));

    const allTemp = series.map((r) => r.t);
    const allTempMin = Math.min(...allTemp);
    const allTempMax = Math.max(...allTemp);

    const realRhValid = realRh.filter((v) => v !== null);
    const minRealRh = realRhValid.length ? Math.min(...realRhValid) : null;
    const maxRealRh = realRhValid.length ? Math.max(...realRhValid) : null;

    // Aggregazione Piovosità giornaliera rilevata (CFR s === 'R')
    const rainByDay = new Map();
    series.forEach((r) => {
      if (r.s !== 'R') return;
      const ymd = r.ts.slice(0, 10);
      const val = typeof r.rain === 'number' && !Number.isNaN(r.rain) ? r.rain : 0;
      rainByDay.set(ymd, (rainByDay.get(ymd) || 0) + val);
    });
    const rainDates = Array.from(rainByDay.keys()).sort();
    const rainValues = rainDates.map((d) => Number(rainByDay.get(d).toFixed(2)));
    const totRain = rainValues.reduce((acc, v) => acc + v, 0);
    const maxDayRain = rainValues.length ? Math.max(...rainValues) : 0;

    // Aggiorna riepilogo e badge
    const sumTempEl = document.getElementById('meteo-sum-temp');
    if (sumTempEl) {
      sumTempEl.textContent = effectiveCur ? `${effectiveCur.t.toFixed(1).replace('.', ',')} °C` : '--';
    }
    const sumRhEl = document.getElementById('meteo-sum-rh');
    if (sumRhEl) {
      sumRhEl.textContent = effectiveCur ? `${effectiveCur.rh.toFixed(0)}%` : '--';
    }
    const sumRainEl = document.getElementById('meteo-sum-rain');
    if (sumRainEl) {
      sumRainEl.textContent = `${totRain.toFixed(1).replace('.', ',')} mm`;
    }
    const sumDisclaimerEl = document.getElementById('meteo-sum-disclaimer');
    if (sumDisclaimerEl) {
      const refHour = effectiveCur && effectiveCur.ts ? effectiveCur.ts.slice(11, 16) : '';
      sumDisclaimerEl.textContent = `I dati attuali si riferiscono all'ora precedente alla visualizzazione${refHour ? ` (ore ${refHour})` : ''}`;
    }

    const tempRangeBadge = document.getElementById('badge-temp-range');
    if (tempRangeBadge) {
      tempRangeBadge.textContent = `Min ${allTempMin.toFixed(1).replace('.', ',')}° / Max ${allTempMax.toFixed(1).replace('.', ',')}°`;
    }
    const rhRangeBadge = document.getElementById('badge-rh-range');
    if (rhRangeBadge) {
      rhRangeBadge.textContent =
        minRealRh !== null
          ? `${minRealRh.toFixed(0)}% – ${maxRealRh.toFixed(0)}%`
          : '0% – 100%';
    }
    const rainTotalBadge = document.getElementById('badge-rain-total');
    if (rainTotalBadge) {
      rainTotalBadge.textContent = `Tot. ${totRain.toFixed(1).replace('.', ',')} mm`;
    }
    const rainNoteEl = document.getElementById('meteo-rain-note');
    if (rainNoteEl) {
      rainNoteEl.textContent =
        totRain <= 0
          ? 'Nessuna precipitazione rilevata negli ultimi 7 giorni (0,0 mm)'
          : `Cumulata giornaliera rilevata CFR • picco ${maxDayRain.toFixed(1).replace('.', ',')} mm/g`;
    }

    const tempScale = computeNiceTempScale(allTemp);
    STATE.meteoCharts.temp = buildMeteoLineChart('meteo-temp-chart', {
      labels,
      realSeries: realTemp,
      foreSeries: foreTemp,
      realColor: '#ea580c',
      yMin: tempScale.yMin,
      yMax: tempScale.yMax,
      stepSize: tempScale.stepSize,
      unitSuffix: '°',
      currentIdx,
      isCurrentFallback,
      allowedTickIndices,
      todayPrefix,
      isMobile,
      showZeroLine: true
    });

    STATE.meteoCharts.rh = buildMeteoLineChart('meteo-rh-chart', {
      labels,
      realSeries: realRh,
      foreSeries: foreRh,
      realColor: '#0284c7',
      yMin: 0,
      yMax: 100,
      stepSize: 20,
      unitSuffix: '%',
      currentIdx,
      isCurrentFallback,
      allowedTickIndices,
      todayPrefix,
      isMobile,
      showZeroLine: false
    });

    // Grafico 3: Piovosità a barre giornaliere con scala dinamica
    const rainCanvas = document.getElementById('meteo-rain-chart');
    if (rainCanvas) {
      const rainScale = computeDynamicRainScale(maxDayRain);
      const rainLabels = rainDates.map((ymd) => {
        const dt = parseTs(`${ymd} 12:00`);
        const dd = String(dt.getDate()).padStart(2, '0');
        const mo = String(dt.getMonth() + 1).padStart(2, '0');
        const dayLbl = ymd === todayPrefix ? 'OGGI' : GIORNI_BREVE[dt.getDay()];
        return isMobile ? [dayLbl, dd] : [dayLbl, `${dd}/${mo}`];
      });

      const rainBarLabelsPlugin = {
        id: 'rainBarLabels',
        afterDatasetsDraw(chart) {
          const { ctx, chartArea } = chart;
          const meta = chart.getDatasetMeta(0);
          if (!meta || !meta.data) return;
          ctx.save();
          ctx.font = `800 ${isMobile ? 9.5 : 10.5}px "JetBrains Mono", monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillStyle = '#1e40af';

          meta.data.forEach((bar, idx) => {
            const val = rainValues[idx];
            if (!val || val <= 0) return;
            const txt = val.toFixed(1).replace('.', ',');
            const yPos = Math.max(chartArea.top + 11, bar.y - 3);
            ctx.fillText(txt, bar.x, yPos);
          });
          ctx.restore();
        }
      };

      STATE.meteoCharts.rain = new Chart(rainCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: rainLabels,
          datasets: [
            {
              label: 'Pioggia (mm)',
              data: rainValues,
              backgroundColor: 'rgba(37, 99, 235, 0.78)',
              borderColor: '#1d4ed8',
              borderWidth: 1.2,
              borderRadius: { topLeft: 5, topRight: 5, bottomLeft: 0, bottomRight: 0 },
              maxBarThickness: 34
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 200 },
          events: [],
          layout: { padding: { top: 16 } },
          plugins: {
            legend: { display: false },
            tooltip: { enabled: false }
          },
          scales: {
            x: {
              grid: { display: false },
              border: { color: '#cbd5e1' },
              ticks: {
                maxRotation: 0,
                minRotation: 0,
                autoSkip: false,
                font: {
                  family: 'Plus Jakarta Sans',
                  size: isMobile ? 8.5 : 10,
                  weight: '700'
                },
                color: '#334155'
              }
            },
            y: {
              min: 0,
              max: rainScale.yMax,
              grid: { color: 'rgba(148, 163, 184, 0.22)' },
              border: { display: false },
              ticks: {
                stepSize: rainScale.stepSize,
                padding: 4,
                font: { family: 'JetBrains Mono', size: isMobile ? 9.5 : 10, weight: '700' },
                color: '#334155',
                callback: (v) => Number(v).toFixed(rainScale.stepSize < 1 ? 1 : 0).replace('.', ',')
              }
            }
          }
        },
        plugins: [rainBarLabelsPlugin]
      });
    }
  }

  function setupPwaInstall() {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    if (isStandalone) return;

    const banner = document.getElementById('pwa-banner');
    const txt = document.getElementById('pwa-banner-text');
    const btn = document.getElementById('pwa-install-btn');
    const closeBtn = document.getElementById('pwa-close-btn');
    if (!banner) return;

    const isIos = /iphone|ipad|ipod/i.test(window.navigator.userAgent);

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      STATE.deferredInstallPrompt = e;
      banner.classList.add('visible');
    });

    if (isIos) {
      if (txt) {
        txt.innerHTML = `<strong>Salva l'App sulla schermata Home</strong>Tocca <b>Condividi (⎋)</b> in basso e scegli <b>"Aggiungi alla schermata Home"</b>.`;
      }
      if (btn) btn.style.display = 'none';
      banner.classList.add('visible');
    }

    if (btn) {
      btn.addEventListener('click', async () => {
        if (!STATE.deferredInstallPrompt) return;
        STATE.deferredInstallPrompt.prompt();
        await STATE.deferredInstallPrompt.userChoice;
        STATE.deferredInstallPrompt = null;
        banner.classList.remove('visible');
      });
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', () => banner.classList.remove('visible'));
    }
  }

  function bindEvents() {
    document.getElementById('sel-station')?.addEventListener('change', (e) => {
      STATE.station = e.target.value;
      const selMeteo = document.getElementById('sel-station-meteo');
      if (selMeteo) selMeteo.value = STATE.station;
      renderAll();
    });
    document.getElementById('sel-station-meteo')?.addEventListener('change', (e) => {
      STATE.station = e.target.value;
      const selMain = document.getElementById('sel-station');
      if (selMain) selMain.value = STATE.station;
      renderMeteoDashboard();
    });
    document.getElementById('btn-go-meteo')?.addEventListener('click', () => {
      switchView('meteo', true);
    });
    document.getElementById('btn-back-vpd')?.addEventListener('click', () => {
      if (window.history && window.history.state && window.history.state.view === 'meteo') {
        window.history.back();
      } else {
        switchView('vpd', false);
      }
    });
    window.addEventListener('popstate', () => {
      if (STATE.activeView === 'meteo') {
        switchView('vpd', false);
      }
    });
    document.getElementById('sel-crop')?.addEventListener('change', (e) => {
      STATE.crop = e.target.value;
      renderAll();
    });
    document.getElementById('sel-soil')?.addEventListener('change', (e) => {
      STATE.soil = e.target.value;
      renderAll();
    });
    document.getElementById('btn-reset-defaults')?.addEventListener('click', () => {
      resetToClientDefaults(true);
    });
    document.getElementById('btn-refresh')?.addEventListener('click', () => {
      loadAllData(true);
    });

    syncTimeframePills();
    document.querySelectorAll('.tf-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        STATE.timeframe = pill.dataset.tf;
        syncTimeframePills();
        if (STATE.dataset && STATE.vpdConfig) {
          renderChart(
            STATE.dataset.stations[STATE.station],
            STATE.vpdConfig.colture[STATE.crop],
            STATE.soil
          );
        }
      });
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const nowMobile = isMobileViewport();
        if (nowMobile !== STATE.lastIsMobile) {
          STATE.lastIsMobile = nowMobile;
          if (STATE.dataset && STATE.vpdConfig) {
            if (STATE.activeView === 'meteo') {
              renderMeteoDashboard();
            } else {
              renderChart(
                STATE.dataset.stations[STATE.station],
                STATE.vpdConfig.colture[STATE.crop],
                STATE.soil
              );
            }
          }
        }
      }, 180);
    });

    // Ripristino automatico ai default del cliente quando l'app viene riaperta dal background
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        STATE.hiddenSince = Date.now();
      } else if (document.visibilityState === 'visible') {
        if (STATE.hiddenSince && Date.now() - STATE.hiddenSince >= BG_RESET_MS) {
          resetToClientDefaults(false);
          loadAllData(false);
        }
        STATE.hiddenSince = null;
      }
    });

    window.addEventListener('pageshow', (e) => {
      if (e.persisted) {
        resetToClientDefaults(false);
        loadAllData(false);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
      window.addEventListener('pagehide', () => {
        if (navigator.sendBeacon) {
          navigator.sendBeacon('/__shutdown');
        }
      });
    }
    bindEvents();
    setupPwaInstall();
    loadAllData(false);
  });
})();

