/* =======================================================================
   SMT 贴片定位图 — canvas viewer
   data: #pcb-data (JSON) embedded by build.py
   ======================================================================= */
(function () {
  'use strict';

  // ------------------------------------------------------------------ data
  const DATA = JSON.parse(document.getElementById('pcb-data').textContent);
  const COMPS = DATA.components;
  const PADS = DATA.pads;
  const BOARD = {
    x0: DATA.bbox[0], y0: DATA.bbox[1], x1: DATA.bbox[2], y1: DATA.bbox[3]
  };
  BOARD.w = BOARD.x1 - BOARD.x0;
  BOARD.h = BOARD.y1 - BOARD.y0;

  const LAYER_COPPER = { 1: 'top', 2: 'mid1', 3: 'mid2', 32: 'bottom' };
  const N_TOP = COMPS.filter(c => c.side === 'top').length;
  const N_BOT = COMPS.length - N_TOP;

  // per component: pads
  COMPS.forEach(c => { c.pads = []; });
  PADS.forEach(p => { if (COMPS[p.c]) COMPS[p.c].pads.push(p); });
  COMPS.forEach(c => {
    c.n = c.pads.length;
    c.bb = c.bb || [c.x, c.y, c.x, c.y];
    const bb = c.bb;
    c.w = Math.max(0.3, bb[2] - bb[0]);
    c.h = Math.max(0.3, bb[3] - bb[1]);
    c.cx = (bb[0] + bb[2]) / 2;
    c.cy = (bb[1] + bb[3]) / 2;
    c.area = c.w * c.h;
    c.disp = (c.value && c.value.trim()) ? c.value.trim() : (c.comment || c.val || '');
  });
  // Reserve real references first. A legacy reference identifies just the
  // first physical copy, even if the source rows are later reordered.
  const BY_KEY = new Map(COMPS.map(c => [c.d, null]));
  const collator = new Intl.Collator('en', { numeric: true });
  function partSignature(c) {
    const pads = c.pads.map(p => JSON.stringify(p, Object.keys(p).filter(k => k !== 'c').sort()));
    return JSON.stringify([c.fp, c.value, c.val, c.comment, c.mpn, pads.sort()]);
  }

  function compareCoincident(a, b) {
    const left = partSignature(a);
    const right = partSignature(b);
    return left < right ? -1 : left > right ? 1 : 0;
  }

  const sorted = COMPS.slice().sort((a, b) =>
    cmpDes(a.d, b.d) || a.d.localeCompare(b.d) || a.side.localeCompare(b.side) ||
    a.x - b.x || a.y - b.y || a.rot - b.rot || compareCoincident(a, b));
  let copyNumber = 1;
  for (const c of sorted) {
    c.key = c.d;
    if (BY_KEY.get(c.d)) {
      do {
        c.key = c.d + '#' + (++copyNumber);
      } while (BY_KEY.has(c.key));
    } else {
      copyNumber = 1;
    }
    BY_KEY.set(c.key, c);
  }

  // ------------------------------------------------------------------ utils
  const $ = s => document.querySelector(s);
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const fmt = (v, n) => (Math.round(v * Math.pow(10, n)) / Math.pow(10, n)).toFixed(n);

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('on'), 1800);
  }

  // --------------------------------------------------------------- storage
  const LS_KEY = 'smt-placed:v2:' + DATA.boardId;
  const placed = new Set();
  const storageStatus = $('#storage-status');
  const storageWarning = '进度未保存，请手动备份';

  function loadPlaced() {
    let raw;
    try {
      raw = localStorage.getItem(LS_KEY);
      const legacy = raw === null;
      if (legacy) raw = localStorage.getItem('smt-placed:' + (DATA.title || 'pcb'));
      if (raw === null) return;
      const saved = JSON.parse(raw);
      if (!Array.isArray(saved)) throw new Error();
      const valid = saved.filter(d => BY_KEY.has(d));
      // V1 keyed by title only. Never silently apply it to a new board.
      if (!legacy || (valid.length && confirm('检测到同名板的旧版进度，恢复匹配的位号吗？'))) {
        valid.forEach(d => placed.add(d));
      }
      if (legacy) savePlaced();
      if (placed.size) toast('已恢复 ' + placed.size + ' 个已贴元件');
    } catch (error) {
      storageStatus.textContent = raw != null ? '进度记录损坏，请从备份恢复' : storageWarning;
    }
  }

  function savePlaced() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify([...placed]));
      storageStatus.textContent = '';
    } catch (error) {
      storageStatus.textContent = storageWarning;
    }
  }

  // ------------------------------------------------------------ geometry state
  const S = {
    side: 'top',
    z: 12, tx: 0, ty: 0,
    sel: null, hover: null,
    showSilk: true, showCu: true, showGhost: true, showLabels: true, showGrid: true,
    bom: false, filterSide: 'cur', onlyUnplaced: false,
    q: '',
    flash: 0, flashStart: 0
  };
  function ax() { return S.side === 'top' ? 1 : -1; }

  // ------------------------------------------------------------------ canvas
  const cv = $('#cv');
  const ctx = cv.getContext('2d');
  const stage = $('#stage');
  let W = 0, H = 0, DPR = 1;

  function resize() {
    const r = stage.getBoundingClientRect();
    if (!r.width || !r.height) return; // search can temporarily fill a short viewport
    const oldW = W, oldH = H;
    DPR = Math.min(window.devicePixelRatio || 1, 2.5);
    W = Math.max(1, Math.round(r.width));
    H = Math.max(1, Math.round(r.height));
    cv.width = Math.round(W * DPR);
    cv.height = Math.round(H * DPR);
    if (oldW && oldH && (oldW !== W || oldH !== H)) {
      // keep the visible centre stable ...
      S.tx += (W - oldW) / 2;
      S.ty += (H - oldH) / 2;
      // ... and if the whole board was on screen, keep it that way
      if (!S.sel && S.fitZoom && S.z <= S.fitZoom * 1.03) { fit(); return; }
    }
    draw();
  }

  const w2s = (x, y) => [ax() * x * S.z + S.tx, -y * S.z + S.ty];
  const s2w = (sx, sy) => [(sx - S.tx) / (ax() * S.z), (S.ty - sy) / S.z];

  function applyWorld() {
    ctx.setTransform(DPR * ax() * S.z, 0, 0, -DPR * S.z, DPR * S.tx, DPR * S.ty);
  }
  function applyScreen() {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }

  function fit(margin) {
    const ml = 26, mr = 26, mt = 22;
    const mb = margin ?? ($('#legend').offsetHeight ? 74 : 32);
    const z = Math.min((W - ml - mr) / BOARD.w, (H - mt - mb) / BOARD.h);
    S.z = Math.max(0.1, z);
    S.fitZoom = S.z;
    const cx = (BOARD.x0 + BOARD.x1) / 2, cy = (BOARD.y0 + BOARD.y1) / 2;
    S.tx = ml + (W - ml - mr) / 2 - ax() * cx * S.z;
    S.ty = mt + (H - mt - mb) / 2 + cy * S.z;
    draw();
  }

  function zoomAt(factor, sx, sy) {
    if (sx == null) { sx = W / 2; sy = H / 2; }
    const z0 = S.z;
    const z1 = clamp(z0 * factor, Math.min(2, S.fitZoom), 1400);
    if (z1 === z0) return;
    const [wx, wy] = s2w(sx, sy);
    S.z = z1;
    S.tx = sx - ax() * wx * z1;
    S.ty = sy + wy * z1;
    draw();
  }

  // ------------------------------------------------------------- paths
  // Path2D objects are built once in board mm (Y up) and drawn under the
  // world transform.
  const paths = {};

  function polyPath(contours) {
    const p = new Path2D();
    (contours || []).forEach(c => {
      if (!c || c.length < 2) return;
      p.moveTo(c[0][0], c[0][1]);
      for (let i = 1; i < c.length; i++) p.lineTo(c[i][0], c[i][1]);
      p.closePath();
    });
    return p;
  }

  function buildPaths() {
    paths.board = polyPath(DATA.outline);
    // pours: one merged path per side so overlapping polygons do not
    // accumulate alpha (they are a union on the real board)
    const pours = { top: new Path2D(), bottom: new Path2D(), mid: new Path2D() };
    (DATA.polygons || []).forEach(pg => {
      const L = (pg.layer || '').toUpperCase();
      const target = L === 'TOP' ? pours.top : (L === 'BOTTOM' ? pours.bottom : pours.mid);
      (pg.contours || []).forEach(c => {
        if (!c || c.length < 3) return;
        target.moveTo(c[0][0], c[0][1]);
        for (let i = 1; i < c.length; i++) target.lineTo(c[i][0], c[i][1]);
        target.closePath();
      });
    });
    paths.pours = pours;

    // copper tracks: one path per layer
    paths.cu = {};
    (DATA.tracks || []).forEach(t => {
      const L = t[5];
      let p = paths.cu[L];
      if (!p) p = paths.cu[L] = new Path2D();
      p.moveTo(t[0], t[1]);
      p.lineTo(t[2], t[3]);
    });
    // copper arcs
    (DATA.arcs || []).forEach(a => {
      const L = a[6];
      let p = paths.cu[L];
      if (!p) p = paths.cu[L] = new Path2D();
      arcTo(p, a[0], a[1], a[2], a[3], a[4]);
    });

    // silk
    paths.silk = {};
    (DATA.silk || []).forEach(t => {
      const L = t[5];
      let p = paths.silk[L];
      if (!p) p = paths.silk[L] = new Path2D();
      p.moveTo(t[0], t[1]);
      p.lineTo(t[2], t[3]);
    });
    (DATA.silkarcs || []).forEach(a => {
      const L = a[6];
      let p = paths.silk[L];
      if (!p) p = paths.silk[L] = new Path2D();
      arcTo(p, a[0], a[1], a[2], a[3], a[4]);
    });
  }

  function arcTo(p, cx, cy, r, a0, a1, ccw) {
    if (!(r > 0)) return;
    const A0 = a0 * Math.PI / 180, A1 = a1 * Math.PI / 180;
    p.moveTo(cx + r * Math.cos(A0), cy + r * Math.sin(A0));
    p.arc(cx, cy, r, A0, A1, false);
  }

  // ------------------------------------------------------------- drawing
  const COL = {
    board: '#1b2a21',
    boardEdge: '#5c8a6c',
    grid1: 'rgba(200,255,220,.045)',
    grid5: 'rgba(200,255,220,.095)',
    cuTop: 'rgba(236,120,86,.95)',
    cuBot: 'rgba(102,158,244,.95)',
    pourTop: 'rgba(236,120,86,.075)',
    pourBot: 'rgba(102,158,244,.075)',
    fillTop: 'rgba(236,120,86,.20)',
    fillBot: 'rgba(102,158,244,.20)',
    silk: 'rgba(226,232,240,.70)',
    padTop: '#ffa074',
    padBot: '#8bbcff',
    padMulti: '#f0d47c',
    padMask: 'rgba(8,12,16,.55)',
    via: '#cdbb80',
    viaHole: '#0b0f14',
    box: 'rgba(126,255,176,.34)',
    boxFill: 'rgba(126,255,176,.05)',
    sel: '#4be48e',
    selFill: 'rgba(75,228,142,.16)',
    ghost: 'rgba(255,255,255,.06)',
    label: '#e2ffe9'
  };

  function drawBoardFill() {
    applyWorld();
    ctx.fillStyle = COL.board;
    ctx.fill(paths.board);
    ctx.lineWidth = Math.max(0.06, 1.6 / S.z);
    ctx.strokeStyle = COL.boardEdge;
    ctx.stroke(paths.board);
  }

  function drawGrid() {
    if (S.z < 5.5) return;
    applyWorld();
    const step1 = 1, step5 = 5;
    ctx.lineWidth = Math.max(0.02, 0.7 / S.z);
    for (const [step, col] of [[step1, COL.grid1], [step5, COL.grid5]]) {
      ctx.beginPath();
      for (let x = Math.ceil(BOARD.x0 / step) * step; x <= BOARD.x1; x += step) {
        ctx.moveTo(x, BOARD.y0); ctx.lineTo(x, BOARD.y1);
      }
      for (let y = Math.ceil(BOARD.y0 / step) * step; y <= BOARD.y1; y += step) {
        ctx.moveTo(BOARD.x0, y); ctx.lineTo(BOARD.x1, y);
      }
      ctx.strokeStyle = col;
      ctx.stroke();
    }
  }

  function drawPours(side) {
    applyWorld();
    const path = side === 'top' ? paths.pours.top : paths.pours.bottom;
    ctx.fillStyle = side === 'top' ? COL.pourTop : COL.pourBot;
    ctx.fill(path);
    ctx.lineWidth = Math.max(0.02, 0.8 / S.z);
    ctx.strokeStyle = side === 'top' ? 'rgba(255,168,120,.30)' : 'rgba(150,190,255,.30)';
    ctx.stroke(path);
  }

  let trackGroups = null;
  function addTo(map, w, t) {
    let m = map.get(w);
    if (!m) { m = new Path2D(); map.set(w, m); }
    m.moveTo(t[0], t[1]); m.lineTo(t[2], t[3]);
  }

  function buildTrackGroups() {
    trackGroups = {
      top: { route: new Map(), fill: new Map() },
      bottom: { route: new Map(), fill: new Map() }
    };
    (DATA.tracks || []).forEach(t => {
      const L = t[5];
      if (L !== 1 && L !== 32) return;
      const side = L === 1 ? 'top' : 'bottom';
      addTo(trackGroups[side].route, Math.round(t[4] * 1000) / 1000, t);
    });
    (DATA.filltracks || []).forEach(t => {
      const L = t[5];
      if (L !== 1 && L !== 32) return;
      const side = L === 1 ? 'top' : 'bottom';
      addTo(trackGroups[side].fill, Math.round(t[4] * 1000) / 1000, t);
    });
    (DATA.arcs || []).forEach(a => {
      const L = a[6];
      if (L !== 1 && L !== 32) return;
      const side = L === 1 ? 'top' : 'bottom';
      const w = Math.round(a[5] * 1000) / 1000;
      let m = trackGroups[side].route.get(w);
      if (!m) { m = new Path2D(); trackGroups[side].route.set(w, m); }
      arcTo(m, a[0], a[1], a[2], a[3], a[4]);
    });
  }

  function strokeWidthGroups(side) {
    const g = trackGroups[side];
    if (!g) return;
    // copper pour scan-lines first, dim
    ctx.strokeStyle = side === 'top' ? COL.fillTop : COL.fillBot;
    g.fill.forEach((path, w) => {
      ctx.lineWidth = Math.max(w, 0.02);
      ctx.stroke(path);
    });
    // real routing on top, bright
    ctx.strokeStyle = side === 'top' ? COL.cuTop : COL.cuBot;
    g.route.forEach((path, w) => {
      ctx.lineWidth = Math.max(w, 0.02);
      ctx.stroke(path);
    });
  }

  function drawGhost(side) {
    if (!S.showGhost) return;
    const other = side === 'top' ? 'bottom' : 'top';
    applyWorld();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const g = trackGroups[other];
    if (g) {
      ctx.strokeStyle = other === 'top' ? 'rgba(236,120,86,.075)' : 'rgba(102,158,244,.075)';
      g.fill.forEach((path, w) => { ctx.lineWidth = Math.max(w, 0.02); ctx.stroke(path); });
      ctx.strokeStyle = 'rgba(255,255,255,.10)';
      g.route.forEach((path, w) => { ctx.lineWidth = Math.max(w, 0.02); ctx.stroke(path); });
    }
    // other side pads
    const c = other === 'top' ? 'rgba(240,138,99,.20)' : 'rgba(110,168,255,.20)';
    ctx.fillStyle = c;
    PADS.forEach(p => {
      if (p.l !== (other === 'top' ? 'TOP' : 'BOTTOM')) return;
      padPath(p);
    });
  }

  function roundedRectPath(p, w, h, r) {
    r = Math.min(r, Math.min(w, h) / 2);
    p.moveTo(-w / 2 + r, -h / 2);
    p.lineTo(w / 2 - r, -h / 2);
    p.arcTo(w / 2, -h / 2, w / 2, -h / 2 + r, r);
    p.lineTo(w / 2, h / 2 - r);
    p.arcTo(w / 2, h / 2, w / 2 - r, h / 2, r);
    p.lineTo(-w / 2 + r, h / 2);
    p.arcTo(-w / 2, h / 2, -w / 2, h / 2 - r, r);
    p.lineTo(-w / 2, -h / 2 + r);
    p.arcTo(-w / 2, -h / 2, -w / 2 + r, -h / 2, r);
    p.closePath();
  }

  // draw one pad in world coordinates
  function padPath(p) {
    const w = Math.max(p.w, 0.03), h = Math.max(p.h, 0.03);
    ctx.save();
    ctx.translate(p.x, p.y);
    if (p.r) ctx.rotate(p.r * Math.PI / 180);
    if (p.s === 1) {
      ctx.beginPath();
      ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
    } else {
      ctx.beginPath();
      roundedRectPath(ctx, w, h, 0);
    }
    ctx.fill();
    ctx.restore();
  }

  function drawPads(side) {
    applyWorld();
    const wantLayer = side === 'top' ? 'TOP' : 'BOTTOM';
    // Cull offscreen pads using a conservative bound for rotated shapes.
    const [cx, cy] = s2w(W / 2, H / 2);
    const halfW = W / (2 * S.z), halfH = H / (2 * S.z);
    function visible(p) {
      const radius = Math.max(p.w, p.h, p.hole || 0) + 0.2;
      return Math.abs(p.x - cx) <= halfW + radius && Math.abs(p.y - cy) <= halfH + radius;
    }
    const list = PADS.filter(p => p.l === wantLayer && visible(p));
    // solder-mask opening halo makes the pads read clearly on top of copper
    ctx.fillStyle = COL.padMask;
    list.forEach(p => {
      const g = 0.07;
      ctx.save();
      ctx.translate(p.x, p.y);
      if (p.r) ctx.rotate(p.r * Math.PI / 180);
      ctx.beginPath();
      roundedRectPath(ctx, Math.max(p.w, 0.03) + 2 * g, Math.max(p.h, 0.03) + 2 * g, Math.min(p.w, p.h) * 0.45 + g);
      ctx.fill();
      ctx.restore();
    });
    ctx.fillStyle = side === 'top' ? COL.padTop : COL.padBot;
    list.forEach(p => padPath(p));
    // multilayer (through hole) on top of both
    PADS.forEach(p => {
      if (p.l !== 'MULTILAYER' || !visible(p)) return;
      ctx.fillStyle = COL.padMask;
      ctx.save();
      ctx.translate(p.x, p.y);
      if (p.r) ctx.rotate(p.r * Math.PI / 180);
      ctx.beginPath();
      roundedRectPath(ctx, Math.max(p.w, 0.03) + 0.16, Math.max(p.h, 0.03) + 0.16, 0.2);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = COL.padMulti;
      padPath(p);
      if (p.hole > 0) {
        ctx.fillStyle = COL.viaHole;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(p.hole / 2, 0.03), 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }

  function drawVias() {
    applyWorld();
    const g = new Path2D(), holes = new Path2D();
    (DATA.vias || []).forEach(v => {
      const r = Math.max(v[2] / 2, 0.05);
      g.moveTo(v[0] + r, v[1]);
      g.arc(v[0], v[1], r, 0, Math.PI * 2);
      if (v[3] > 0) {
        const rh = Math.max(v[3] / 2, 0.04);
        holes.moveTo(v[0] + rh, v[1]);
        holes.arc(v[0], v[1], rh, 0, Math.PI * 2);
      }
    });
    ctx.fillStyle = COL.via;
    ctx.globalAlpha = 0.55;
    ctx.fill(g);
    ctx.globalAlpha = 1;
    ctx.fillStyle = COL.viaHole;
    ctx.fill(holes);
  }

  function drawSilk(side) {
    if (!S.showSilk) return;
    applyWorld();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = COL.silk;
    const layer = side === 'top' ? 33 : 34;
    const p = paths.silk[layer];
    if (p) {
      ctx.lineWidth = 0.13;
      ctx.stroke(p);
    }
  }

  // ------------------------------------------------------------- hit test
  function hitTest(sx, sy) {
    const [wx, wy] = s2w(sx, sy);
    let best = null, bestA = 1e9;
    for (const c of COMPS) {
      if (c.side !== S.side) continue;
      const pad = c.np ? 0.28 : 0.75;
      if (wx >= c.bb[0] - pad && wx <= c.bb[2] + pad && wy >= c.bb[1] - pad && wy <= c.bb[3] + pad) {
        if (c.area < bestA) { bestA = c.area; best = c; }
      }
    }
    return best;
  }

  // ------------------------------------------------------------- labels
  const FONT_LABEL = '600 11px "SF Mono",ui-monospace,Menlo,Consolas,monospace';

  function labelText(c) { return c.key; }

  const byArea = COMPS.slice().sort((a, b) => b.area - a.area);
  function drawOverlays() {
    const zoom = S.z;
    const drawn = [];
    const order = byArea.filter(c => c.side === S.side || c === S.sel || c === S.hover);

    // component boxes: only for hover / selection (the real silkscreen
    // outline is already drawn, so boxes would only add clutter)
    applyWorld();
    for (const c of order) {
      const isSel = S.sel === c, isHov = S.hover === c;
      if (S.bom && S.sel && c.group === S.sel.group) {
        const w = Math.max(c.w, 8 / zoom) + 4 / zoom;
        const h = Math.max(c.h, 8 / zoom) + 4 / zoom;
        ctx.lineWidth = 2 / zoom;
        ctx.strokeStyle = '#58d9ff';
        ctx.fillStyle = 'rgba(88,217,255,.18)';
        ctx.fillRect(c.cx - w / 2, c.cy - h / 2, w, h);
        ctx.strokeRect(c.cx - w / 2, c.cy - h / 2, w, h);
      }
      if (!c.np) {
        // formats without pad attribution (e.g. Gerber + centroid): draw a
        // crosshair at the component origin instead of a (meaningless) box
        const r = Math.max(0.35, 7 / zoom);
        ctx.lineWidth = isSel ? 0.09 : 0.05;
        ctx.strokeStyle = isSel ? COL.sel : (isHov ? 'rgba(126,255,176,.8)' : 'rgba(190,230,255,.55)');
        ctx.beginPath();
        ctx.moveTo(c.cx - r, c.cy); ctx.lineTo(c.cx + r, c.cy);
        ctx.moveTo(c.cx, c.cy - r); ctx.lineTo(c.cx, c.cy + r);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(c.cx, c.cy, r * 0.45, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (isSel || isHov) {
        ctx.beginPath();
        const x0 = c.bb[0] - 0.14, y0 = c.bb[1] - 0.14;
        const x1 = c.bb[2] + 0.14, y1 = c.bb[3] + 0.14;
        ctx.rect(x0, y0, Math.max(x1 - x0, 0.3), Math.max(y1 - y0, 0.24));
        ctx.lineWidth = isSel ? 0.09 : 0.06;
        ctx.strokeStyle = isSel ? COL.sel : 'rgba(126,255,176,.6)';
        ctx.fillStyle = isSel ? COL.selFill : 'rgba(126,255,176,.07)';
        ctx.fill();
        ctx.stroke();
      }
      // pin-1 dot (screen-constant size)
      if (c.pin1 && zoom > 12) {
        const r = 2.4 / zoom;
        ctx.beginPath();
        ctx.arc(c.pin1[0], c.pin1[1], r, 0, Math.PI * 2);
        ctx.fillStyle = isSel ? '#eafff2' : 'rgba(150,240,255,.92)';
        ctx.fill();
      }
    }

    // placed badges (screen space)
    applyScreen();
    for (const c of order) {
      if (!placed.has(c.key)) continue;
      const [bx, by] = w2s(c.bb[2], c.bb[1]);
      ctx.beginPath();
      ctx.arc(bx, by, 6, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(22,110,66,.95)';
      ctx.fill();
      ctx.strokeStyle = '#9dffc6';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.strokeStyle = '#eafff2';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx - 2.6, by + 0.2);
      ctx.lineTo(bx - 0.6, by + 2.3);
      ctx.lineTo(bx + 2.8, by - 2.2);
      ctx.stroke();
    }

    // labels (screen space)
    applyScreen();
    ctx.font = FONT_LABEL;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const pad = 3;
    function tryLabel(c, force) {
      const t = labelText(c);
      const [sx, sy] = w2s(c.cx, c.cy);
      const lx = sx, ly = sy - (c.h * S.z) / 2 - 9;
      if (ly < -8 || ly > H + 8) return;
      const tw = ctx.measureText(t).width;
      const box = [lx - tw / 2 - pad, ly - 8, lx + tw / 2 + pad, ly + 8];
      if (box[2] < -20 || box[0] > W + 20 || box[3] < 0 || box[1] > H) return;
      if (!force) {
        for (const r of drawn) {
          if (box[0] < r[2] && box[2] > r[0] && box[1] < r[3] && box[3] > r[1]) return;
        }
      }
      drawn.push(box);
      // leader
      ctx.strokeStyle = force ? 'rgba(75,228,142,.85)' : 'rgba(180,220,200,.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(lx, ly + 7);
      ctx.lineTo(sx, sy - (c.h * S.z) / 2 - 1);
      ctx.stroke();
      // text
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(6,10,14,.92)';
      ctx.lineWidth = 3.2;
      ctx.strokeText(t, lx, ly);
      ctx.fillStyle = force ? '#eafff2' : COL.label;
      ctx.fillText(t, lx, ly);
    }
    if (S.showLabels) {
      const minZ = 6;
      for (const c of order) {
        if (S.z < minZ) break;
        if (c === S.sel || c === S.hover) continue;
        // small parts need more zoom
        if (c.area < 1.0 && S.z < 16) continue;
        if (c.area < 2.5 && S.z < 9) continue;
        tryLabel(c, false);
      }
    }
    if (S.hover && S.hover !== S.sel) tryLabel(S.hover, true);
    if (S.sel) tryLabel(S.sel, true);

    // selection crosshair / flash
    if (S.sel) drawSelection(S.sel);
  }

  let flashFrame;
  function drawSelection(c) {
    applyScreen();
    const [sx, sy] = w2s(c.cx, c.cy);
    const bw = Math.max(c.w * S.z, 22), bh = Math.max(c.h * S.z, 14);
    // brackets
    const ex = bw / 2 + 7, ey = bh / 2 + 7, len = 9;
    ctx.strokeStyle = COL.sel;
    ctx.lineWidth = 2;
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([dx, dy]) => {
      ctx.beginPath();
      ctx.moveTo(sx + dx * ex, sy + dy * ey - dy * len);
      ctx.lineTo(sx + dx * ex, sy + dy * ey);
      ctx.lineTo(sx + dx * ex - dx * len, sy + dy * ey);
      ctx.stroke();
    });
    // flash animation
    const age = performance.now() - S.flashStart;
    if (S.flash && age < 900) {
      const t = age / 900;
      const rad = (Math.max(bw, bh) / 2 + 4) * (1 + t * 0.9);
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(75,228,142,' + (0.75 * (1 - t)).toFixed(3) + ')';
      ctx.lineWidth = 2.5 * (1 - t) + 0.5;
      ctx.stroke();
      cancelAnimationFrame(flashFrame);
      flashFrame = requestAnimationFrame(draw);
    } else {
      S.flash = 0;
    }
  }

  // ------------------------------------------------------------- main draw
  function draw() {
    if (!W) return;
    applyScreen();
    ctx.clearRect(0, 0, W, H);

    if (!paths.board) { buildPaths(); buildTrackGroups(); }

    drawBoardFill();

    // clip copper / silk to the board
    ctx.save();
    applyWorld();
    ctx.clip(paths.board);

    if (S.showCu) drawPours(S.side);
    if (S.showGrid) drawGrid();
    drawGhost(S.side);
    if (S.showCu) {
      applyWorld();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      strokeWidthGroups(S.side);
    }
    drawPads(S.side);
    drawVias();
    drawSilk(S.side);
    ctx.restore();

    drawOverlays();
    updateHud();
  }

  // ------------------------------------------------------------- hud
  let sbLen = 10;
  function updateHud() {
    // scale bar
    const cands = [0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
    let best = 10, bestD = 1e9;
    for (const v of cands) {
      const d = Math.abs(v * S.z - 88);
      if (d < bestD) { bestD = d; best = v; }
    }
    sbLen = best;
    const ln = document.querySelector('#scalebar .ln');
    if (ln) ln.style.width = Math.min(best * S.z, 230).toFixed(1) + 'px';
    const lbl = $('#sblabel');
    if (lbl) lbl.textContent = (best < 1 ? best.toFixed(1) : best) + ' mm';
    renderReadout();
  }

  const tipEl = $('#tip');
  function updateTip(c, sx, sy) {
    if (!c) { tipEl.classList.remove('on'); return; }
    tipEl.innerHTML = '<b>' + esc(c.key) + '</b>' +
      esc(c.disp || '—') +
      '<span class="m"> · ' + (c.side === 'top' ? '顶层' : '底层') +
      ' · ' + ((Math.round(c.rot) % 360 + 360) % 360) + '°</span>';
    tipEl.style.left = sx + 'px';
    tipEl.style.top = sy + 'px';
    tipEl.classList.add('on');
  }

  function renderReadout() {
    const el = $('#readout');
    if (!el) return;
    const w = S.lastWorld;
    if (!w) { el.textContent = '—'; return; }
    el.textContent = '板内 ' + fmt(w[0] - BOARD.x0, 2) + ', ' +
      fmt(w[1] - BOARD.y0, 2) + ' mm   ·   ' + Math.round(S.z) + ' px/mm';
  }

  function updateReadout(wx, wy) {
    S.lastWorld = (wx == null) ? null : [wx, wy];
    renderReadout();
  }

  // ------------------------------------------------------------- selection
  function select(desOrComp, opts) {
    opts = opts || {};
    const c = typeof desOrComp === 'string' ? BY_KEY.get(desOrComp) : desOrComp;
    if (!c) return;
    S.sel = c;
    S.flash = 1;
    S.flashStart = performance.now();
    const switching = c.side !== S.side && !opts.noSideSwitch;
    if (switching) setSide(c.side, false);
    if (opts.zoom !== false) {
      // pick a zoom that shows ~20 mm of context around the part
      const target = clamp(Math.min(W, H) / 19, 12, 140);
      if (target > S.z || S.z > target * 2.2) S.z = Math.max(S.fitZoom, target);
      S.tx = W / 2 - ax() * c.cx * S.z;
      S.ty = H / 2 + c.cy * S.z;
    }
    if (switching && S.filterSide === 'cur') renderList();
    syncSelection();
    renderDetail();
    hideHint();
    draw();
  }

  function deselect() {
    S.sel = null;
    syncSelection();
    renderDetail();
    draw();
  }

  function setSide(side, refresh = true) {
    if (side === S.side) return;
    const bcx = (BOARD.x0 + BOARD.x1) / 2;
    const oldAx = ax();
    const pxOld = oldAx * bcx * S.z + S.tx;
    if (S.sel && S.sel.side !== side) S.sel = null;
    S.hover = null;
    S.side = side;
    S.tx = pxOld - ax() * bcx * S.z;
    document.querySelector('.sideseg').dataset.side = side;
    document.querySelectorAll('.sideseg button').forEach(b =>
      b.classList.toggle('on', b.dataset.side === side));
    if (!refresh) return;
    renderList();
    renderDetail();
    draw();
  }

  // ------------------------------------------------------------- list
  const listEl = $('#list');
  const searchEl = $('#search');

  const normalize = text => text.normalize('NFKC').toLowerCase().replace(/μ/g, 'u');
  const groups = [];
  const groupByKey = new Map();
  for (const c of sorted) {
    c.search = normalize([c.key, c.disp, c.comment, c.val, c.mpn, c.fp, c.n].join(' '));
    c.ref = normalize(c.key);
    const value = String(c.value || c.val || c.comment || '').trim();
    const model = String(c.mpn || '').trim() || String(c.comment || '').trim();
    const fp = String(c.fp || '').trim();
    const key = JSON.stringify([value, fp, model, c.side]);
    if (!groupByKey.has(key)) {
      const group = { value, fp, model, side: c.side, parts: [], id: groups.length };
      groups.push(group);
      groupByKey.set(key, group);
    }
    c.group = groupByKey.get(key);
    c.group.parts.push(c);
  }

  function filtered() {
    const q = normalize(S.q);
    const tokens = q.split(/\s+/);
    const buckets = [[], [], [], []];
    for (const c of sorted) {
      if (S.filterSide === 'cur' && c.side !== S.side) continue;
      if (!S.bom && S.onlyUnplaced && placed.has(c.key)) continue;
      if (q && !tokens.every(t => c.search.includes(t))) continue;
      let rank = 3;
      if (c.ref === q) rank = 0;
      else if (c.ref.startsWith(q)) rank = 1;
      else if (c.ref.includes(q)) rank = 2;
      buckets[rank].push(c);
    }
    return buckets.flat();
  }

  function unplaced(c) { return !placed.has(c.key); }
  function remaining(group) { return group.parts.filter(unplaced); }
  function sideName(side) { return side === 'top' ? '顶层' : '底层'; }

  function groupRow(group) {
    const left = remaining(group).length;
    const total = group.parts.length;
    const row = document.createElement('div');
    row.className = 'group';
    row.dataset.group = group.id;
    const refs = group.parts.map(c => c.key).join('、');
    const model = group.model === group.value ? '' : group.model;
    const spec = [group.fp, model].filter(Boolean).join(' · ');
    row.innerHTML =
      '<button class="overview" title="' + esc(spec + ' ' + refs) + '">' +
      '<strong>' + esc(group.value || '未标值') + '</strong>' +
      '<span class="face ' + group.side + '">' + sideName(group.side) + '</span>' +
      '<span class="spec">' + esc(spec || '—') + '</span>' +
      '<span class="refs">' + esc(refs) + '</span>' +
      '<span class="counts">共 ' + total + '　已贴 ' + (total - left) +
      '　<em>剩余 ' + left + '</em></span></button>' +
      '<button class="next" aria-label="' + esc(group.value + ' ' + spec + ' ' + sideName(group.side)) +
      ' 下一颗未贴" ' + (left ? '>下一颗' : 'disabled>已完成') + '</button>';
    return row;
  }

  function partRow(c) {
    const row = document.createElement('div');
    const done = placed.has(c.key);
    row.className = 'row' + (done ? ' placed' : '');
    row.dataset.d = c.key;
    row.innerHTML =
      '<input class="chk" type="checkbox"' + (done ? ' checked' : '') +
      ' aria-label="标记 ' + esc(c.key) + ' 已贴">' +
      '<button class="des" title="' + esc(c.key) + '">' + esc(c.key) + '</button>' +
      '<span class="mid"><span class="val">' + esc(c.disp || '—') + '</span>' +
      '<span class="fp">' + esc(c.fp || '') + '</span></span>' +
      '<span class="sb ' + c.side + '">' + (c.side === 'top' ? '顶' : '底') + '</span>';
    return row;
  }

  // Bound DOM work while keeping the full result set for navigation and exports.
  const pageSize = 60;
  let entries = [];
  let pageIndex = 0;
  function renderList(matches = filtered()) {
    entries = matches;
    if (S.bom) {
      entries = [...new Set(matches.map(c => c.group))];
      if (S.onlyUnplaced) entries = entries.filter(g => g.parts.some(unplaced));
    }
    $('#results').textContent = entries.length + (S.bom ? ' 组' : ' 项');
    showPage(Math.min(pageIndex, Math.max(0, Math.ceil(entries.length / pageSize) - 1)));
    updateProgress();
  }

  function selectedEntry() {
    return S.bom && S.sel ? S.sel.group : S.sel;
  }

  function showPage(index) {
    const start = index * pageSize;
    const rows = entries.slice(start, start + pageSize).map(entry => {
      const row = S.bom ? groupRow(entry) : partRow(entry);
      row.classList.toggle('sel', entry === selectedEntry());
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = S.q ? '没有匹配的元件' : (S.onlyUnplaced ? '范围内无未贴元件' : '没有元件');
      rows.push(empty);
    }
    listEl.replaceChildren(...rows);
    if (index !== pageIndex) listEl.scrollTop = 0;
    pageIndex = index;
    $('#pages').hidden = entries.length <= pageSize;
    $('#page-number').textContent = (index + 1) + ' / ' + Math.ceil(entries.length / pageSize);
    $('#page-prev').disabled = !index;
    $('#page-next').disabled = start + pageSize >= entries.length;
  }
  $('#page-prev').onclick = () => showPage(pageIndex - 1);
  $('#page-next').onclick = () => showPage(pageIndex + 1);

  function syncSelection() {
    const followCheckbox = document.activeElement.matches('#list .sel input.chk');
    const i = entries.indexOf(selectedEntry());
    if (i >= 0 && Math.floor(i / pageSize) !== pageIndex) showPage(Math.floor(i / pageSize));
    const previous = listEl.querySelector('.sel');
    if (previous) previous.classList.remove('sel');
    if (i >= 0) {
      const row = listEl.children[i % pageSize];
      row.classList.add('sel');
      if (followCheckbox && !S.bom) row.querySelector('input.chk').focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest' });
    }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, ch =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  }

  function updateProgress() {
    const p = placed.size, n = COMPS.length;
    $('#pbar').style.width = (n ? (p / n * 100) : 0).toFixed(1) + '%';
    $('#ptext').textContent = p + ' / ' + n;
    $('#cnt-all').textContent = n;
    $('#cnt-top').textContent = N_TOP;
    $('#cnt-bot').textContent = N_BOT;
  }

  // ------------------------------------------------------------- detail card
  const detailEl = $('#detail');
  let pvCanvas = null;

  function renderDetail() {
    const c = S.sel;
    if (!c) {
      detailEl.classList.remove('expanded');
      detailEl.classList.add('hide');
      return;
    }
    detailEl.classList.remove('hide');
    const xin = c.x - BOARD.x0, yin = c.y - BOARD.y0;
    const rot = ((c.rot % 360) + 360) % 360;
    const rots = { 0: '0°', 90: '90°', 180: '180°', 270: '270°' };
    detailEl.innerHTML =
      '<div class="ch"><span class="des">' + esc(c.key) + '</span>' +
      '<span class="summary">' + esc(c.disp) + ' · ' + fmt(rot, 1) + '°</span>' +
      '<button id="dt-more" aria-expanded="false">详情</button>' +
      '<span class="sb ' + c.side + '">' + (c.side === 'top' ? '顶层' : '底层') + '</span>' +
      '<button class="x" id="dt-close" title="关闭 (Esc)">×</button></div>' +
      '<div class="pv"><canvas id="pv"></canvas><span class="tag">封装预览</span></div>' +
      '<dl>' +
      '<dt>值</dt><dd>' + esc(c.disp || '—') + '</dd>' +
      '<dt>型号</dt><dd class="small" title="' + esc(c.group.model) + '">' + esc(c.group.model || '—') + '</dd>' +
      '<dt>封装</dt><dd class="small" title="' + esc(c.fp) + '">' + esc(c.fp || '—') + '</dd>' +
      '<dt>焊盘</dt><dd>' + c.n + ' 个</dd>' +
      '<dt>板内</dt><dd>' + fmt(xin, 2) + ', ' + fmt(yin, 2) + ' mm</dd>' +
      '<dt>原始坐标</dt><dd class="small">' + fmt(c.x, 3) + ', ' + fmt(c.y, 3) + ' mm</dd>' +
      '<dt>旋转</dt><dd>' + (rots[Math.round(rot)] || (rot.toFixed(1) + '°')) + '</dd>' +
      '</dl>' +
      '<div class="acts">' +
      '<button id="dt-prev" title="上一个 (↑)">◀</button>' +
      '<button id="dt-check" class="' + (placed.has(c.key) ? '' : 'primary') + '">' +
      (placed.has(c.key) ? '✓ 已贴' : '标记已贴') + '</button>' +
      '<button id="dt-next" title="下一个 (↓)">▶</button>' +
      '</div>';
    detailEl.classList.remove('expanded');
    $('#dt-more').onclick = e => {
      const expanded = detailEl.classList.toggle('expanded');
      e.target.setAttribute('aria-expanded', expanded);
      e.target.textContent = expanded ? '收起' : '详情';
      if (expanded) drawPreview(c);
    };
    $('#dt-close').onclick = deselect;
    $('#dt-prev').onclick = () => step(-1);
    $('#dt-next').onclick = () => step(1);
    $('#dt-check').onclick = () => togglePlaced(c);
    pvCanvas = $('#pv');
    drawPreview(c);
  }

  function stepNextUnplaced(group) {
    const arr = group ? remaining(group) : entries.filter(unplaced);
    if (!arr.length) return;
    const cur = S.sel;
    const sameGroup = !group || (cur && cur.group === group);
    const index = arr.indexOf(cur);
    if (index >= 0) select(arr[(index + 1) % arr.length]);
    else if (sameGroup && cur) select(arr.find(c => cmpDes(c.key, cur.key) > 0) || arr[0]);
    else select(arr[0]);
  }

  function cmpDes(a, b) {
    return collator.compare(a, b);
  }

  function step(dir) {
    let arr = entries;
    if (S.bom) {
      const group = S.sel && entries.includes(S.sel.group) ? S.sel.group : entries[0];
      arr = group ? group.parts : [];
      if (S.onlyUnplaced) arr = arr.filter(unplaced);
    }
    if (!arr.length) return;
    let i = S.sel ? arr.indexOf(S.sel) : -1;
    if (i < 0) i = 0;
    else i = (i + dir + arr.length) % arr.length;
    select(arr[i]);
  }

  function drawPreview(c) {
    const cnv = pvCanvas;
    if (!cnv) return;
    const rect = cnv.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.max(60, Math.round(rect.width)), h = Math.max(40, Math.round(rect.height));
    cnv.width = Math.round(w * dpr);
    cnv.height = Math.round(h * dpr);
    const g = cnv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    // bbox of pads (+ silk lines of this component)
    const bb0 = c.bb || [c.x, c.y, c.x, c.y];
    let x0 = bb0[0], y0 = bb0[1], x1 = bb0[2], y1 = bb0[3];
    (DATA.silk || []).forEach(t => {
      if (t[6] !== COMPS.indexOf(c)) return;
      x0 = Math.min(x0, t[0], t[2]); x1 = Math.max(x1, t[0], t[2]);
      y0 = Math.min(y0, t[1], t[3]); y1 = Math.max(y1, t[1], t[3]);
    });
    const pad = 12;
    const z = Math.min((w - 2 * pad) / Math.max(x1 - x0, 0.4),
      (h - 2 * pad) / Math.max(y1 - y0, 0.4));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const tx = w / 2 + cx * z, ty = h / 2 - cy * z;
    const T = (x, y) => [tx - x * z, ty + y * z];

    g.lineWidth = 1;
    // grid cross
    g.strokeStyle = 'rgba(255,255,255,.06)';
    g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
    g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.stroke();

    // silk
    g.strokeStyle = 'rgba(226,232,240,.55)';
    g.lineWidth = 1.2;
    (DATA.silk || []).forEach(t => {
      if (t[6] !== COMPS.indexOf(c)) return;
      const a = T(t[0], t[1]), b = T(t[2], t[3]);
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
    });
    // pads
    c.pads.forEach(p => {
      g.save();
      const [px, py] = T(p.x, p.y);
      g.translate(px, py);
      g.rotate(-p.r * Math.PI / 180);
      const pw = Math.max(p.w * z, 1.2), ph = Math.max(p.h * z, 1.2);
      g.fillStyle = (p.l === 'MULTILAYER') ? COL.padMulti
        : (p.l === 'TOP' ? COL.padTop : COL.padBot);
      g.beginPath();
      if (p.s === 1) g.ellipse(0, 0, pw / 2, ph / 2, 0, 0, Math.PI * 2);
      else g.rect(-pw / 2, -ph / 2, pw, ph);
      g.fill();
      g.restore();
    });
    // pin1 marker
    if (c.pin1) {
      const [px, py] = T(c.pin1[0], c.pin1[1]);
      g.fillStyle = '#4be48e';
      g.beginPath(); g.arc(px, py, 2.4, 0, Math.PI * 2); g.fill();
      g.font = '9px ui-monospace,monospace';
      g.fillStyle = 'rgba(126,255,176,.9)';
      g.fillText('1', px + 4, py - 3);
    }
    // rotation arrow (component +X direction)
    const [ox, oy] = T(c.x, c.y);
    const a = c.rot * Math.PI / 180;
    const dx = Math.cos(a), dy = Math.sin(a);
    const len = Math.min(w, h) * 0.30;
    g.strokeStyle = 'rgba(122,240,255,.85)';
    g.lineWidth = 1.6;
    g.beginPath(); g.moveTo(ox, oy); g.lineTo(ox + dx * len, oy - dy * len); g.stroke();
    g.beginPath();
    g.arc(ox + dx * len, oy - dy * len, 2.6, 0, Math.PI * 2);
    g.fillStyle = 'rgba(122,240,255,.85)'; g.fill();
    // side tag
    g.font = '9px ui-monospace,monospace';
    g.fillStyle = 'rgba(147,164,184,.75)';
    g.fillText((c.side === 'top' ? 'TOP' : 'BOT') + ' · ' + (c.fp || ''), 6, h - 6);
  }

  // ------------------------------------------------------------- placed
  function togglePlaced(c) {
    if (placed.has(c.key)) placed.delete(c.key); else placed.add(c.key);
    savePlaced();
    if (S.onlyUnplaced) renderList();
    else {
      const index = entries.indexOf(S.bom ? c.group : c) - pageIndex * pageSize;
      const old = listEl.children[index];
      if (old) {
        const row = S.bom ? groupRow(c.group) : partRow(c);
        row.classList.toggle('sel', old.classList.contains('sel'));
        const focused = old.contains(document.activeElement);
        old.replaceWith(row);
        if (focused) row.querySelector('input,button').focus({ preventScroll: true });
      }
      updateProgress();
    }
    renderDetail();
    draw();
    if (placed.has(c.key)) {
      const mode = S.bom;
      toast(c.key + ' 已标记为已贴');
      setTimeout(() => {
        if (S.sel === c && placed.has(c.key) && !files.open && S.bom === mode) {
          stepNextUnplaced(mode ? c.group : null);
        }
      }, 140);
    }
  }

  // ------------------------------------------------------------- events
  // canvas pointer
  let drag = null;
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, tx: S.tx, ty: S.ty, moved: false };
    cv.classList.add('drag');
  });
  cv.addEventListener('pointermove', e => {
    const r = cv.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.moved) {
        S.tx = drag.tx + dx; S.ty = drag.ty + dy;
        tipEl.classList.remove('on');
        draw();
        return;
      }
    }
    const h = hitTest(sx, sy);
    if (h !== S.hover) {
      S.hover = h;
      cv.classList.toggle('pick', !!h);
      draw();
    }
    updateTip(h, sx, sy);
    const [wx, wy] = s2w(sx, sy);
    updateReadout(wx, wy);
  });
  cv.addEventListener('pointerup', e => {
    const r = cv.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    cv.classList.remove('drag');
    const moved = drag && drag.moved;
    drag = null;
    if (!moved) {
      const h = hitTest(sx, sy);
      if (h) select(h, { zoom: true, pad: 60 });
      else deselect();
    }
  });
  cv.addEventListener('pointerleave', () => {
    drag = null; S.hover = null; cv.classList.remove('drag', 'pick');
    updateTip(null);
    updateReadout(null);
    draw();
  });
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const r = cv.getBoundingClientRect();
    const f = Math.exp(-e.deltaY * 0.0016);
    zoomAt(f, e.clientX - r.left, e.clientY - r.top);
    hideHint();
  }, { passive: false });
  cv.addEventListener('dblclick', e => {
    const r = cv.getBoundingClientRect();
    zoomAt(1.7, e.clientX - r.left, e.clientY - r.top);
  });

  function updateCursorCoords(wx, wy) {
    // no-op placeholder for potential crosshair
  }

  // side buttons
  document.querySelectorAll('.sideseg button').forEach(b => {
    b.onclick = () => setSide(b.dataset.side);
  });

  // toolbar
  $('#zoom-in').onclick = () => zoomAt(1.4);
  $('#zoom-out').onclick = () => zoomAt(1 / 1.4);
  const layersButton = $('#layers-btn');
  function showLayers(open) {
    layersButton.setAttribute('aria-expanded', open);
  }
  layersButton.onclick = () => showLayers(layersButton.getAttribute('aria-expanded') !== 'true');
  document.addEventListener('click', e => {
    if (!e.target.closest('#layers, #layers-btn')) showLayers(false);
  });
  $('#tg-silk').onchange = e => { S.showSilk = e.target.checked; draw(); };
  $('#tg-cu').onchange = e => { S.showCu = e.target.checked; draw(); };
  $('#tg-ghost').onchange = e => { S.showGhost = e.target.checked; draw(); };
  $('#tg-labels').onchange = e => { S.showLabels = e.target.checked; draw(); };
  $('#tg-grid').onchange = e => { S.showGrid = e.target.checked; draw(); };
  $('#btn-fit').onclick = () => fit();
  $('#btn-csv').onclick = openFiles;
  $('#manage').onclick = openFiles;

  // list interactions
  listEl.addEventListener('click', e => {
    const groupRow = e.target.closest('.group');
    if (groupRow) {
      const group = groups[groupRow.dataset.group];
      if (e.target.closest('.next')) stepNextUnplaced(group);
      else {
        select(group.parts.find(unplaced) || group.parts[0], { zoom: false });
        fit();
      }
      return;
    }
    const row = e.target.closest('.row');
    if (!row) return;
    const c = BY_KEY.get(row.dataset.d);
    if (!c) return;
    if (e.target.classList.contains('chk')) {
      togglePlaced(c);
      return;
    }
    select(c);
  });
  listEl.addEventListener('mouseover', e => {
    const row = e.target.closest('.row');
    if (!row) return;
    const c = BY_KEY.get(row.dataset.d);
    if (c && S.hover !== c) { S.hover = c; draw(); }
  });

  listEl.addEventListener('mouseleave', () => {
    S.hover = null;
    draw();
  });

  $('#bom').onclick = () => {
    S.bom = !S.bom;
    $('#bom').setAttribute('aria-pressed', S.bom);
    $('#bom').textContent = S.bom ? '位号' : 'BOM';
    pageIndex = 0;
    listEl.scrollTop = 0;
    renderList();
    syncSelection();
    draw();
  };

  // search
  let browseSide = 'cur';
  function setFilter(side) {
    pageIndex = 0;
    S.filterSide = side;
    document.querySelectorAll('#sidefilter button').forEach(b =>
      b.classList.toggle('on', b.dataset.f === side));
    listEl.scrollTop = 0;
  }

  function search() {
    const wasSearching = !!S.q;
    S.q = searchEl.value.trim();
    $('.searchbox').classList.toggle('hasq', !!searchEl.value);
    // Start each query across both sides, then honour explicit narrowing.
    if (!S.q) setFilter(browseSide);
    else if (!wasSearching) setFilter('all');
    listEl.scrollTop = 0;
    pageIndex = 0;
    const matches = filtered();
    renderList(matches);
    if (!S.bom && S.q && matches.length === 1) select(matches[0]);
    else if (S.sel && !entries.includes(selectedEntry())) deselect();
  }
  searchEl.addEventListener('input', search);
  $('#search-clear').onclick = () => {
    searchEl.value = '';
    search();
    searchEl.focus();
  };
  document.querySelectorAll('#sidefilter button').forEach(b => {
    b.onclick = () => {
      if (!S.q) browseSide = b.dataset.f;
      setFilter(b.dataset.f);
      renderList();
    };
  });
  $('#only-unplaced').onchange = e => { S.onlyUnplaced = e.target.checked; renderList(); };
  $('#btn-reset').onclick = () => {
    if (!placed.size) return;
    if (confirm('确定要清除所有「已贴」标记吗？')) {
      placed.clear(); savePlaced(); renderList(); renderDetail(); draw();
      toast('已清除全部标记');
    }
  };

  // help dialog
  const helpEl = $('#help');
  $('#helpbtn').onclick = () => helpEl.classList.add('on');
  $('#helpclose').onclick = () => helpEl.classList.remove('on');
  helpEl.addEventListener('click', e => { if (e.target === helpEl) helpEl.classList.remove('on'); });

  // keyboard
  document.addEventListener('keydown', e => {
    if (e.isComposing || files.open || e.defaultPrevented) return;
    if (e.repeat && (e.key === ' ' || e.key === 'Enter') && e.target !== searchEl) {
      e.preventDefault();
      return;
    }
    if (e.altKey || ((e.ctrlKey || e.metaKey) && e.key !== 'f')) return;
    if (e.key === 'Escape') showLayers(false);
    if (e.key === ' ' && e.target.tagName === 'BUTTON') return;
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = e.target === searchEl || tag === 'textarea';
    if (e.key === ' ' && tag === 'input') return;
    if (helpEl.classList.contains('on')) {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        helpEl.classList.remove('on');
      }
      return;                      // modal swallows all other keys
    }
    if (e.key === 'Escape') {
      if (typing) { searchEl.blur(); }
      if (S.sel) deselect();
      return;
    }
    if ((e.key === '/' || (e.key === 'f' && (e.ctrlKey || e.metaKey))) && !typing) {
      e.preventDefault(); searchEl.focus(); searchEl.select(); return;
    }
    if (typing) {
      if (e.target === searchEl && e.key === 'Enter') {
        if (S.bom && entries.length) {
          const first = entries[0];
          const exact = first.parts.find(c => c.ref === normalize(S.q));
          select(exact && (!S.onlyUnplaced || unplaced(exact)) ? exact : first.parts.find(unplaced) || first.parts[0]);
        } else if (entries.length) select(entries[0]);
        searchEl.blur();
      }
      return;
    }
    switch (e.key) {
      case 'g': case 'G': $('#bom').click(); break;
      case 'n': case 'N':
        if (S.bom && entries.length) {
          stepNextUnplaced(S.sel && entries.includes(S.sel.group) ? S.sel.group : entries[0]);
        }
        break;
      case 'ArrowDown': e.preventDefault(); step(1); break;
      case 'ArrowUp': e.preventDefault(); step(-1); break;
      case 't': case 'T': setSide('top'); break;
      case 'b': case 'B': setSide('bottom'); break;
      case 'f': case 'F': fit(); break;
      case '+': case '=': zoomAt(1.25); break;
      case '-': case '_': zoomAt(0.8); break;
      case ' ':
        if (S.sel) { e.preventDefault(); togglePlaced(S.sel); }
        break;
    }
  });

  // hint auto hide
  let hintTimer = null;
  function hideHint() {
    const h = $('#hint');
    if (!h || h.classList.contains('gone')) return;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => h.classList.add('gone'), 600);
  }

  // ------------------------------------------------------------- export
  const files = $('#files');
  const scope = $('#scope');
  const csvButton = $('#download-csv');
  const fileInput = $('#progress-file');

  function exportParts() {
    if (scope.value === 'filtered') {
      if (!S.bom) return entries;
      return entries.flatMap(group => S.onlyUnplaced ? remaining(group) : group.parts);
    }
    if (scope.value === 'remaining') return sorted.filter(c => !placed.has(c.key));
    return sorted;
  }

  function updateExportCount() {
    const n = exportParts().length;
    csvButton.textContent = '下载 CSV · ' + n + ' 项';
    csvButton.disabled = !n;
  }

  function openFiles() {
    $('#file-error').textContent = '';
    scope.value = 'all';
    updateExportCount();
    files.showModal();
  }

  function download(text, type, suffix) {
    try {
      const blob = new Blob([text], { type });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (DATA.title || 'pcb') + suffix;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      files.close();
      toast('已请求下载 ' + a.download);
    } catch (error) {
      $('#file-error').textContent = '下载失败：' + error.message;
    }
  }

  $('#backup').onclick = () => {
    const progress = { version: 2, boardId: DATA.boardId, placed: [...placed] };
    download(JSON.stringify(progress), 'application/json', '_贴装进度.json');
  };
  $('#restore').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    if (!file) return;
    fileInput.value = '';
    $('#file-error').textContent = '';
    try {
      const saved = JSON.parse(await file.text());
      if (saved.version !== 2 || saved.boardId !== DATA.boardId ||
          !Array.isArray(saved.placed) || !saved.placed.every(d => BY_KEY.has(d))) {
        throw new Error();
      }
      const next = new Set(saved.placed);
      if (!files.open || !confirm('恢复 ' + next.size + ' 个已贴元件，覆盖当前进度？')) return;
      placed.clear();
      next.forEach(d => placed.add(d));
      savePlaced();
      renderList();
      renderDetail();
      draw();
      files.close();
      toast('已恢复贴装进度');
    } catch (error) {
      $('#file-error').textContent = '备份格式错误或与本板不匹配，未更改进度';
    }
  };

  scope.onchange = updateExportCount;
  csvButton.onclick = exportCsv;
  function exportCsv() {
    const rows = [['位号', '层', '值', '型号', '封装', '板内X(mm)', '板内Y(mm)',
      '原始X(mm)', '原始Y(mm)', '旋转', '焊盘数', '已贴']];
    for (const c of exportParts()) {
      rows.push([c.d, c.side === 'top' ? '顶层' : '底层', c.disp || '', c.group.model,
        c.fp || '', fmt(c.x - BOARD.x0, 3), fmt(c.y - BOARD.y0, 3),
        fmt(c.x, 3), fmt(c.y, 3), Number(((c.rot % 360 + 360) % 360).toFixed(3)),
        c.n, placed.has(c.key) ? '是' : '']);
    }
    const csv = encodeCsv(rows);
    const suffix = { all: '', filtered: '_筛选', remaining: '_未贴' }[scope.value];
    download(csv, 'text/csv;charset=utf-8', '_贴片清单' + suffix + '.csv');
  }

  function encodeCsv(rows) {
    function cell(value, column) {
      let text = String(value);
      // Both exports put free text in columns 0–4 and numeric data after it.
      if (column < 5 && /^\s*[=+@＝＋＠－-]/u.test(text)) text = "'" + text;
      return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
    }
    return '\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n');
  }

  function summaryRows() {
    const rows = [['值', '封装', '型号', '层', '未贴位号', '总数', '已贴', '未贴']];
    for (const group of groups) {
      const left = remaining(group);
      const total = group.parts.length;
      rows.push([group.value, group.fp, group.model, sideName(group.side),
        left.map(c => c.key).join('、'), total, total - left.length, left.length]);
    }
    return rows;
  }

  $('#bom-csv').onclick = () => {
    download(encodeCsv(summaryRows()), 'text/csv;charset=utf-8', '_BOM汇总.csv');
  };

  $('#report').onclick = () => {
    const [head, ...rows] = summaryRows();
    const title = esc(DATA.title || 'PCB') + ' · 贴装进度';
    const total = COMPS.length;
    const rowHtml = (row, tag) => '<tr>' +
      row.map(value => '<' + tag + '>' + esc(value) + '</' + tag + '>').join('') + '</tr>';
    const report = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  @page{size:landscape;margin:12mm}
  body{margin:2em auto;padding:0 1em;max-width:1200px;color:#172b38;font:14px/1.5 system-ui,sans-serif}
  h1{font-size:1.5em;overflow-wrap:anywhere}
  section{overflow:auto}
  table{border-collapse:collapse;width:100%;min-width:760px;text-align:left}
  th,td{border:1px solid #a5b4bf;padding:.45em;vertical-align:top}
  th{background:#e3edf0;white-space:nowrap}
  td{overflow-wrap:anywhere;white-space:pre-wrap}
  td:nth-child(5){width:30%}
  td:nth-last-child(-n+3){text-align:right;font-variant-numeric:tabular-nums}
  tr{break-inside:avoid}
  @media print{body{margin:0;padding:0;font-size:9pt}section{overflow:visible}table{min-width:0}}
</style>
<h1>${title}</h1>
<p>${esc(new Date().toLocaleString('zh-CN'))}　全板 ${rows.length} 组 · 共 ${total} 颗 · 已贴 ${placed.size} · 未贴 ${total - placed.size}</p>
<section><table><thead>${rowHtml(head, 'th')}</thead>
<tbody>${rows.map(row => rowHtml(row, 'td')).join('')}</tbody></table></section></html>`;
    download(report, 'text/html;charset=utf-8', '_贴装进度.html');
  };

  // ------------------------------------------------------------- boot
  function boot() {
    loadPlaced();
    document.querySelector('.sideseg').dataset.side = S.side;
    // header dims
    const dims = document.querySelector('.dims');
    if (dims) dims.textContent = BOARD.w.toFixed(1) + ' × ' + BOARD.h.toFixed(1) + ' mm';
    document.title = (DATA.title || 'PCB') + ' · SMT 贴片定位图';
    const h1 = document.querySelector('.brand h1');
    if (h1) h1.textContent = DATA.title || 'PCB';
    const hs = document.querySelector('#help-sub');
    if (hs) hs.textContent = (DATA.title || 'PCB') + ' · ' + hs.textContent;
    buildPaths();
    buildTrackGroups();
    renderList();
    resize();
    fit();
    // expose for tests
    window.__SMT = {
      get state() { return S; },
      comps: COMPS,
      select: d => select(d, { zoom: true }),
      setSide,
      fit,
      togglePlaced: d => togglePlaced(BY_KEY.get(d)),
      zoomAt
    };
    window.__SMT_READY = true;
    hideHint();
  }

  const stageObserver = new ResizeObserver(resize);
  stageObserver.observe(stage);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
