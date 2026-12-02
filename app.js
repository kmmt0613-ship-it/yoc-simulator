(function () {
  'use strict';

  var TAX_RATE = 0.20315;
  var COLOR_NAVY = '#1e3a8a';
  var COLOR_EMERALD = '#059669';

  // 入力項目の定義（範囲・刻み・デフォルト・URLキー）
  var FIELDS = {
    initial: { min: 0, max: 10000, step: 1, def: 100, q: 'i', decimals: 0 },
    annual: { min: 0, max: 1000, step: 1, def: 30, q: 'a', decimals: 0 },
    yield: { min: 0.1, max: 15, step: 0.1, def: 3.5, q: 'y', decimals: 1 },
    growth: { min: 0, max: 20, step: 0.5, def: 5.0, q: 'g', decimals: 1 },
    years: { min: 1, max: 40, step: 1, def: 20, q: 'n', decimals: 0 },
    // 併用時の新NISA枠
    nisaInitial: { min: 0, max: 1200, step: 1, def: 100, q: 'ni', decimals: 0, combo: true },
    nisaAnnual: { min: 0, max: 240, step: 1, def: 120, q: 'na', decimals: 0, combo: true },
    nisaYield: { min: 0.1, max: 15, step: 0.1, def: 3.5, q: 'ny', decimals: 1, combo: true },
    nisaGrowth: { min: 0, max: 20, step: 0.5, def: 5.0, q: 'ng', decimals: 1, combo: true }
  };

  var NISA_GROWTH_CAP = 1200; // 成長投資枠の上限（万円）
  var ACCOUNTS = ['nisa', 'taxable', 'combo'];

  var PRESETS = {
    stable: { initial: 100, annual: 30, yield: 4.0, growth: 3.0, years: 20, account: 'nisa', reinvest: true },
    growth: { initial: 100, annual: 30, yield: 2.5, growth: 10.0, years: 20, account: 'nisa', reinvest: true },
    combo: {
      initial: 200, annual: 0, yield: 4.0, growth: 3.0, years: 20, account: 'combo', reinvest: true,
      nisaInitial: 120, nisaAnnual: 120, nisaYield: 3.5, nisaGrowth: 5.0
    }
  };

  var state = { account: 'nisa', reinvest: true };
  Object.keys(FIELDS).forEach(function (k) { state[k] = FIELDS[k].def; });

  var chart = null;
  var $ = function (id) { return document.getElementById(id); };

  /* ---------- ユーティリティ ---------- */
  function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }

  function normalize(key, raw) {
    var f = FIELDS[key];
    var v = parseFloat(raw);
    if (!isFinite(v)) v = f.def;
    v = clamp(v, f.min, f.max);
    var p = Math.pow(10, f.decimals);
    return Math.round(v * p) / p;
  }

  var fmtCache = {};
  function fmt(v, d) {
    if (!fmtCache[d]) {
      fmtCache[d] = new Intl.NumberFormat('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d });
    }
    return fmtCache[d].format(v);
  }

  /* ---------- 計算ロジック ---------- */
  // 1口座分の年次計算。p.cap を指定すると、自己資金累計（初期＋追加）が cap に達した以降は追加投資を停止
  function simulateAccount(p) {
    var T = p.tax;
    var y0 = p.yield / 100;
    var g = p.growth / 100;
    var cap = p.cap == null ? Infinity : p.cap;
    var rows = [];
    var principal = 0, pre = 0, post = 0, cum = 0;

    for (var t = 1; t <= p.years; t++) {
      var added;
      if (t === 1) {
        added = Math.min(p.initial, cap);
        principal = added;
        pre = principal * y0;
      } else {
        var reinvestAmt = p.reinvest ? post : 0; // 前年の税引後配当
        added = Math.min(p.annual, Math.max(0, cap - principal));
        principal = principal + added;
        pre = pre * (1 + g) + (added + reinvestAmt) * y0;
      }
      post = pre * (1 - T);
      cum += post;
      rows.push({
        year: t,
        added: added,
        principal: principal,
        pre: pre,
        post: post,
        yoc: principal > 0 ? (pre / principal) * 100 : 0,
        cum: cum,
        capReached: principal >= cap
      });
    }
    return rows;
  }

  function simulate(s) {
    if (s.account !== 'combo') {
      return simulateAccount({
        initial: s.initial, annual: s.annual, yield: s.yield, growth: s.growth,
        years: s.years, reinvest: s.reinvest, tax: s.account === 'taxable' ? TAX_RATE : 0
      });
    }

    // 併用：特定口座（課税）と新NISA枠（非課税・上限あり）を別々に計算して合算
    var taxable = simulateAccount({
      initial: s.initial, annual: s.annual, yield: s.yield, growth: s.growth,
      years: s.years, reinvest: s.reinvest, tax: TAX_RATE
    });
    var nisa = simulateAccount({
      initial: s.nisaInitial, annual: s.nisaAnnual, yield: s.nisaYield, growth: s.nisaGrowth,
      years: s.years, reinvest: s.reinvest, tax: 0, cap: NISA_GROWTH_CAP
    });

    var rows = taxable.map(function (a, i) {
      var b = nisa[i];
      var principal = a.principal + b.principal;
      var pre = a.pre + b.pre;
      return {
        year: a.year,
        principal: principal,
        pre: pre,
        post: a.post + b.post,
        yoc: principal > 0 ? (pre / principal) * 100 : 0,
        cum: a.cum + b.cum,
        taxablePost: a.post,
        nisaPost: b.post
      };
    });
    rows.taxable = taxable;
    rows.nisa = nisa;
    return rows;
  }

  // NISA枠が上限に達した年（未到達なら 0）
  function nisaCapYear(nisaRows) {
    for (var i = 0; i < nisaRows.length; i++) if (nisaRows[i].capReached) return nisaRows[i].year;
    return 0;
  }

  /* ---------- 描画 ---------- */
  function renderSummary(rows) {
    var last = rows[rows.length - 1];
    $('sum-final-div').textContent = fmt(last.post, 1);
    $('sum-monthly').textContent = fmt(last.post / 12, 2);
    $('sum-yoc').textContent = fmt(last.yoc, 2);
    if (state.account === 'combo') {
      // 併用時は1年目の合算YOC（加重平均の初期利回り）を起点として表示
      $('sum-yield0-label').textContent = '1年目の合算';
      $('sum-yield0').textContent = fmt(rows[0].yoc, 2);
    } else {
      $('sum-yield0-label').textContent = '初期利回り';
      $('sum-yield0').textContent = fmt(state.yield, 1);
    }
    $('sum-total').textContent = fmt(last.cum, 1);
    $('sum-principal').textContent = fmt(last.principal, 0);
  }

  function renderTable(rows) {
    var nisa = state.account === 'combo' ? rows.nisa : null;
    // 併用時は合算値の下に「うちNISA」の内訳を2段目として添える
    function cell(total, nisaVal, d) {
      var html = '<span class="cell-main">' + fmt(total, d) + '</span>';
      if (nisa) html += '<span class="cell-sub">（うちNISA ' + fmt(nisaVal, d) + '）</span>';
      return '<td>' + html + '</td>';
    }

    var html = '';
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var n = nisa ? nisa[i] : {};
      html += '<tr>' +
        '<td>' + r.year + '</td>' +
        cell(r.principal, n.principal, 0) +
        cell(r.pre, n.pre, 2) +
        cell(r.post, n.post, 2) +
        '<td class="yoc">' + fmt(r.yoc, 2) + '</td>' +
        cell(r.cum, n.cum, 2) +
        '</tr>';
    }
    var body = $('table-body');
    body.parentNode.classList.toggle('is-split', !!nisa);
    body.innerHTML = html;
  }

  var COLOR_NISA = '#60a5fa';
  var chartMode = '';

  var LEGENDS = {
    single: '<span class="legend-item"><i class="lg-bar"></i>年間配当金（税引後・万円）</span>' +
      '<span class="legend-item"><i class="lg-line"></i>YOC（%）</span>',
    combo: '<span class="legend-item"><i class="lg-bar"></i>特定口座（税引後）</span>' +
      '<span class="legend-item"><i class="lg-bar lg-bar--nisa"></i>新NISA（非課税）</span>' +
      '<span class="legend-item"><i class="lg-line"></i>合算YOC（%）</span>'
  };

  function round2(v) { return Math.round(v * 100) / 100; }

  function barDataset(label, data, color, hover) {
    return {
      type: 'bar',
      label: label,
      data: data,
      yAxisID: 'yDiv',
      stack: 'div',
      backgroundColor: color,
      hoverBackgroundColor: hover,
      borderRadius: 4,
      maxBarThickness: 28,
      order: 2
    };
  }

  function buildDatasets(rows, combo, pointRadius) {
    var yocs = rows.map(function (r) { return round2(r.yoc); });
    var bars = combo
      ? [
        barDataset('特定口座（税引後）', rows.map(function (r) { return round2(r.taxablePost); }), 'rgba(30, 58, 138, 0.85)', COLOR_NAVY),
        barDataset('新NISA（非課税）', rows.map(function (r) { return round2(r.nisaPost); }), 'rgba(96, 165, 250, 0.9)', COLOR_NISA)
      ]
      : [barDataset('年間配当金（税引後）', rows.map(function (r) { return round2(r.post); }), 'rgba(30, 58, 138, 0.85)', COLOR_NAVY)];
    return bars.concat([{
      type: 'line',
      label: combo ? '合算YOC' : 'YOC',
      data: yocs,
      yAxisID: 'yYoc',
      borderColor: COLOR_EMERALD,
      backgroundColor: COLOR_EMERALD,
      borderWidth: 2.5,
      pointRadius: pointRadius,
      pointHoverRadius: 5,
      pointBackgroundColor: '#fff',
      pointBorderWidth: 2,
      tension: 0.25,
      order: 1
    }]);
  }

  function renderChart(rows) {
    if (typeof Chart === 'undefined') return; // CDN読み込み失敗時もテーブル等は動作させる

    var combo = state.account === 'combo';
    var mode = combo ? 'combo' : 'single';
    var labels = rows.map(function (r) { return r.year + '年目'; });
    var isMobile = window.matchMedia('(max-width: 720px)').matches;
    var pointRadius = rows.length > 25 || isMobile ? 0 : 3;

    if (mode !== chartMode) $('chart-legend').innerHTML = LEGENDS[mode];

    // 同じモードならデータだけ差し替え（アニメーションを維持）
    if (chart && mode === chartMode) {
      var next = buildDatasets(rows, combo, pointRadius);
      chart.data.labels = labels;
      for (var i = 0; i < next.length; i++) {
        chart.data.datasets[i].data = next[i].data;
        chart.data.datasets[i].pointRadius = next[i].pointRadius;
      }
      chart.update();
      return;
    }

    // モードが変わったらデータセット構成が違うので作り直す
    if (chart) chart.destroy();
    chartMode = mode;

    Chart.defaults.font.family = '"Noto Sans JP", -apple-system, BlinkMacSystemFont, sans-serif';
    Chart.defaults.color = '#6b7280';

    chart = new Chart($('chart'), {
      data: { labels: labels, datasets: buildDatasets(rows, combo, pointRadius) },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#0f1d47',
            padding: 10,
            titleFont: { weight: '700' },
            callbacks: {
              label: function (ctx) {
                return ctx.dataset.yAxisID === 'yYoc'
                  ? ' ' + ctx.dataset.label + ': ' + fmt(ctx.parsed.y, 2) + '%'
                  : ' ' + ctx.dataset.label + ': ' + fmt(ctx.parsed.y, 2) + '万円';
              },
              footer: combo ? function (items) {
                var total = 0;
                items.forEach(function (it) { if (it.dataset.yAxisID === 'yDiv') total += it.parsed.y; });
                return '合計（税引後）: ' + fmt(total, 2) + '万円';
              } : undefined
            }
          }
        },
        scales: {
          x: {
            stacked: combo,
            grid: { display: false },
            ticks: { autoSkip: true, maxRotation: 0, autoSkipPadding: 8 }
          },
          yDiv: {
            type: 'linear',
            position: 'left',
            stacked: combo,
            beginAtZero: true,
            grid: { color: '#eef0f4' },
            border: { display: false },
            title: { display: !isMobile, text: '年間配当金（万円）', color: COLOR_NAVY },
            ticks: { color: COLOR_NAVY, callback: function (v) { return fmt(v, 0); } }
          },
          yYoc: {
            type: 'linear',
            position: 'right',
            beginAtZero: true,
            grid: { drawOnChartArea: false },
            border: { display: false },
            title: { display: !isMobile, text: combo ? '合算YOC（%）' : 'YOC（%）', color: COLOR_EMERALD },
            ticks: { color: COLOR_EMERALD, callback: function (v) { return v + '%'; } }
          }
        }
      }
    });
  }

  // 併用モードの表示切り替えとNISA上限の到達状況
  function renderAccountMode(rows) {
    var combo = state.account === 'combo';
    document.body.classList.toggle('is-combo', combo);
    $('nisa-panel').hidden = !combo;
    if (!combo) return;
    var y = nisaCapYear(rows.nisa);
    var last = rows.nisa[rows.nisa.length - 1];
    $('nisa-cap-status').textContent = y
      ? '→ この条件では ' + y + '年目に上限1,200万円に到達し、以降のNISA追加投資は停止します。'
      : '→ ' + state.years + '年目時点のNISA枠の累計投資額は ' + fmt(last.principal, 0) + '万円です（上限1,200万円まで残り ' + fmt(NISA_GROWTH_CAP - last.principal, 0) + '万円）。';
  }

  var rafId = 0;
  function update() {
    // 連続したスライダー操作を1フレームにまとめる
    if (rafId) return;
    rafId = requestAnimationFrame(function () {
      rafId = 0;
      var rows = simulate(state);
      renderAccountMode(rows);
      renderSummary(rows);
      renderChart(rows);
      renderTable(rows);
    });
  }

  /* ---------- 入力UIとの同期 ---------- */
  function setRangeFill(el) {
    var min = parseFloat(el.min), max = parseFloat(el.max);
    var pct = ((parseFloat(el.value) - min) / (max - min)) * 100;
    el.style.setProperty('--pct', clamp(pct, 0, 100) + '%');
  }

  function syncField(key, skipNumber) {
    var v = state[key];
    var range = $(key + '-range');
    var num = $(key + '-num');
    range.value = v;
    setRangeFill(range);
    if (!skipNumber) num.value = FIELDS[key].decimals ? v.toFixed(FIELDS[key].decimals) : String(v);
  }

  function syncAll() {
    Object.keys(FIELDS).forEach(function (k) { syncField(k); });
    var radios = document.querySelectorAll('input[name="account"]');
    for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === state.account;
    $('reinvest').checked = state.reinvest;
    $('reinvest-text').textContent = state.reinvest ? 'ON' : 'OFF';
  }

  function markActivePreset() {
    var btns = document.querySelectorAll('.preset-btn');
    for (var i = 0; i < btns.length; i++) {
      var p = PRESETS[btns[i].getAttribute('data-preset')];
      var match = Object.keys(p).every(function (k) { return p[k] === state[k]; });
      btns[i].classList.toggle('active', match);
      btns[i].setAttribute('aria-pressed', match ? 'true' : 'false');
    }
  }

  function onChange() {
    markActivePreset();
    clearShareMsg();
    update();
  }

  function bindInputs() {
    Object.keys(FIELDS).forEach(function (key) {
      var range = $(key + '-range');
      var num = $(key + '-num');

      range.addEventListener('input', function () {
        state[key] = normalize(key, range.value);
        syncField(key);
        onChange();
      });

      // 入力途中（空欄など）はnumber欄を書き換えずに計算だけ反映
      num.addEventListener('input', function () {
        if (num.value === '' || !isFinite(parseFloat(num.value))) return;
        state[key] = normalize(key, num.value);
        syncField(key, true);
        onChange();
      });

      // フォーカスが外れたら範囲内の値に整形
      num.addEventListener('change', function () {
        state[key] = normalize(key, num.value);
        syncField(key);
        onChange();
      });
    });

    var radios = document.querySelectorAll('input[name="account"]');
    for (var i = 0; i < radios.length; i++) {
      radios[i].addEventListener('change', function (e) {
        if (e.target.checked) { state.account = e.target.value; onChange(); }
      });
    }

    $('reinvest').addEventListener('change', function (e) {
      state.reinvest = e.target.checked;
      $('reinvest-text').textContent = state.reinvest ? 'ON' : 'OFF';
      onChange();
    });

    var presetBtns = document.querySelectorAll('.preset-btn');
    for (var j = 0; j < presetBtns.length; j++) {
      presetBtns[j].addEventListener('click', function (e) {
        var p = PRESETS[e.currentTarget.getAttribute('data-preset')];
        Object.keys(p).forEach(function (k) { state[k] = p[k]; });
        syncAll();
        onChange();
      });
    }

    $('share-btn').addEventListener('click', share);
  }

  /* ---------- URL共有 ---------- */
  function buildQuery() {
    var params = new URLSearchParams();
    Object.keys(FIELDS).forEach(function (k) {
      if (FIELDS[k].combo && state.account !== 'combo') return; // NISA枠は併用時のみ
      params.set(FIELDS[k].q, String(state[k]));
    });
    params.set('acc', state.account);
    params.set('r', state.reinvest ? '1' : '0');
    return params.toString();
  }

  function restoreFromQuery() {
    var params = new URLSearchParams(window.location.search);
    Object.keys(FIELDS).forEach(function (k) {
      if (params.has(FIELDS[k].q)) state[k] = normalize(k, params.get(FIELDS[k].q));
    });
    var acc = params.get('acc');
    if (ACCOUNTS.indexOf(acc) !== -1) state.account = acc;
    var r = params.get('r');
    if (r === '0' || r === '1') state.reinvest = r === '1';
  }

  var shareTimer = 0;
  function showShareMsg(msg) {
    var el = $('share-msg');
    el.textContent = msg;
    clearTimeout(shareTimer);
    shareTimer = setTimeout(function () { el.textContent = ''; }, 4000);
  }
  function clearShareMsg() {
    if ($('share-msg').textContent) { clearTimeout(shareTimer); $('share-msg').textContent = ''; }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function share() {
    var url = window.location.origin + window.location.pathname + '?' + buildQuery();
    try { history.replaceState(null, '', url); } catch (e) { /* file:// 等では無視 */ }

    var done = function () { showShareMsg('URLをコピーしました。このURLを開くと同じ条件で表示されます。'); };
    var fail = function () { showShareMsg(fallbackCopy(url) ? 'URLをコピーしました。' : 'コピーできませんでした。アドレスバーのURLをご利用ください。'); };

    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(done, fail);
    } else {
      fail();
    }
  }

  /* ---------- 年間配当金から初期配当利回りを逆算 ---------- */
  var DIV_CALC_HELP = '年間配当金 ÷ 初期投資額 × 100 で利回りを計算します。';

  // 入力済みの年間配当金から利回りを計算して反映。反映したら true を返す
  function applyDividendCalc() {
    var input = $('div-calc-input');
    var msg = $('div-calc-msg');
    if ($('div-calc').hidden || input.value === '') { msg.textContent = DIV_CALC_HELP; return false; }
    var div = parseFloat(input.value);
    if (!isFinite(div) || div <= 0) { msg.textContent = '0より大きい金額を入力してください。'; return false; }
    if (!(state.initial > 0)) { msg.textContent = '初期投資額を入力すると計算できます。'; return false; }

    var raw = div / state.initial * 100;
    state.yield = normalize('yield', raw);
    syncField('yield');
    var note = '';
    if (raw < FIELDS.yield.min || raw > FIELDS.yield.max) {
      note = '（計算値 ' + fmt(raw, 2) + '% は設定範囲外のため調整）';
    }
    msg.textContent = '→ 初期配当利回り ' + fmt(state.yield, 1) + '% を反映しました' + note;
    return true;
  }

  function bindDividendCalc() {
    var toggle = $('div-calc-toggle');
    var panel = $('div-calc');
    var input = $('div-calc-input');

    toggle.addEventListener('click', function () {
      var open = panel.hidden;
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        input.focus();
        if (applyDividendCalc()) onChange();
      }
    });

    input.addEventListener('input', function () {
      if (applyDividendCalc()) onChange();
    });

    // 開いている間は、初期投資額を変えたら利回りも追従させる
    ['initial-range', 'initial-num'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        if (applyDividendCalc()) onChange();
      });
    });
  }

  /* ---------- 初期化 ---------- */
  function init() {
    $('year').textContent = new Date().getFullYear();
    restoreFromQuery();
    syncAll();
    bindInputs();
    bindDividendCalc();
    markActivePreset();
    update();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
