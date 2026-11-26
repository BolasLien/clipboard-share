// 首屏舞台：所有東西都在同一個方格上。QR 的方塊拆開、飛過去、拼成字或圖。
(() => {
  const DEMO_QR_ROWS = [
    "111111101100100010011101001111111",
    "100000101000101001000011001000001",
    "101110100100111010110011001011101",
    "101110101101000100100000101011101",
    "101110100110110011100101101011101",
    "100000100010111111000100001000001",
    "111111101010101010101010101111111",
    "000000001000001111010011000000000",
    "101101110111101101100100001001011",
    "111100000110110011111001001101111",
    "000111101010110010101011001111011",
    "010011000001100001010000000101000",
    "011011110001001010010000010001000",
    "001110001100011001001011101101010",
    "000111100010101000110010001100000",
    "101011010011110100000110111001100",
    "101000101101101000001110111010100",
    "101101001011110100001101111011011",
    "100001110010100110101100011110110",
    "001000000111110001111011011010010",
    "010100101111110010010001110101101",
    "110001001101011111000110001100101",
    "000111110010010100101101001111011",
    "010000010001111100000011001000011",
    "100100110011100001001010111110000",
    "000000001101001110010001100011000",
    "111111101010101011111001101010010",
    "100000101110010101101101100011110",
    "101110100010001111110011111110111",
    "101110101010000010011010000100001",
    "101110101100110110000111001101000",
    "100000100100110001110000110110001",
    "111111101111001001110110000010000"
  ];

  const cv = document.getElementById('stage');
  if (!cv) return;
  const cx = cv.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const INK = '#17130A', Y = '#FFC400', YD = '#E8AC00', W = '#FFFFFF', BL = '#2F55FF', GR = '#1FA463', RD = '#F2452E';
  let cell = 8, cols = 0, rows = 54, dpr = 1, L, Ph, parts = [], anim = null;
  const PIC = [
    'bbbbbbbbbbbbbbbbbbbbbbbbbb', 'bbbbbbbbbbbbbbbbbbbooobbbb', 'bbbbwwwbbbbbbbbbbbooooobbb',
    'bbbwwwwwwbbbbbbbbbooooobbb', 'bbbbbbbbbbbbbbbbbbbooobbbb', 'bbbbbbbbbbbwbbbbbbbbbbbbbb',
    'bbbbbbbbbbwwwbbbbbbbbbbbbb', 'bbbbbbbbb#####bbbbbbwbbbbb', 'bbbbbbbb#######bbbbwwwbbbb',
    'bbbbbbb#########bb#####bbb', 'bbbbbb##########b#######bb', 'bbbbb###########.########b',
    'bbbgggggggggggggggggggbbbb', 'bggggggggggggggggggggggggb', 'gggggggggggrrggggggggggggg',
    'ggggggggggrrrrgggggggggggg', 'gggggggggggwwggggggggggggg', 'gggggggggggwwggggggggggggg'
  ];
  const C = { '#': INK, o: Y, w: W, b: BL, g: GR, r: RD, '.': INK };

  function layout() {
    const w = cv.parentElement.clientWidth;
    dpr = Math.min(2, devicePixelRatio || 1);
    cell = Math.max(3, Math.min(8, Math.floor(w / 95)));
    cols = Math.ceil(w / cell);
    rows = cell >= 6 ? 53 : 54;
    cv.width = cols * cell * dpr;
    cv.height = rows * cell * dpr;
    cv.style.width = cols * cell + 'px';
    cv.style.height = rows * cell + 'px';
    cx.setTransform(cell * dpr, 0, 0, cell * dpr, 0, 0);
    const total = cell >= 6 ? Math.min(cols - 20, 128) : 93;
    const x0 = Math.floor((cols - total) / 2);
    const g = rows - 5;
    L = { x: x0 + 4, y: g - 44, w: 53, h: 39, ix: x0 + 6, iy: g - 42, iw: 49, ih: 35 };
    Ph = { x: x0 + total - 28, y: g - 48, w: 28, h: 48, ix: x0 + total - 26, iy: g - 44, iw: 24, ih: 40 };
    set(now || 'qr');
  }

  function tQR() {
    const r = DEMO_QR_ROWS, n = r.length, ox = L.ix + Math.floor((L.iw - n) / 2), oy = L.iy + 1, o = [];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (r[y][x] === '1') o.push([ox + x, oy + y, INK]);
      }
    }
    return o;
  }

  function tText(s) {
    const c = document.createElement('canvas'), W2 = Ph.iw, H2 = Ph.ih;
    c.width = W2;
    c.height = H2;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.font = '11px Cubic, "PingFang TC", sans-serif';
    g.textBaseline = 'top';
    const lines = [];
    let cur = '';
    for (const ch of s) {
      if (g.measureText(cur + ch).width > W2 + 0.5) {
        lines.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    if (cur) lines.push(cur);
    const ls = lines.slice(0, 3), top = Math.floor((H2 - ls.length * 13) / 2);
    ls.forEach((l, i) => g.fillText(l, Math.floor((W2 - g.measureText(l).width) / 2), top + i * 13));
    const d = g.getImageData(0, 0, W2, H2).data, o = [];
    for (let y = 0; y < H2; y++) {
      for (let x = 0; x < W2; x++) {
        if (d[(y * W2 + x) * 4 + 3] > 120) o.push([Ph.ix + x, Ph.iy + y, INK]);
      }
    }
    return o.length ? o : [[Ph.ix + 12, Ph.iy + 20, INK]];
  }

  function tPic(where) {
    const b = where === 'phone'
      ? { x: Ph.ix - 1, y: Ph.iy + 11 }
      : { x: L.ix + Math.floor((L.iw - 26) / 2), y: L.iy + 8 };
    const o = [];
    PIC.forEach((r, y) => {
      for (let x = 0; x < 26; x++) {
        if (!(where === 'phone' && (x === 0 || x === 25))) {
          o.push([b.x + x, b.y + y, C[r[x]]]);
        }
      }
    });
    return o;
  }

  let text = '我到了', now = 'qr';
  const tgt = (s) => (s === 'qr' ? tQR() : s === 'text' ? tText(text) : s === 'picP' ? tPic('phone') : tPic('laptop'));
  const N = 1100;

  function set(s) {
    now = s;
    const t = tgt(s);
    parts = [];
    for (let i = 0; i < N; i++) {
      const q = t[i % t.length];
      parts.push({ x: q[0], y: q[1], c: q[2] });
    }
    draw();
  }

  function morph(s, done) {
    const t = tgt(s);
    now = s;
    if (reduce) {
      set(s);
      return done && done();
    }
    const a = parts.slice().sort((p, q) => p.x - q.x || p.y - q.y);
    const b = Array.from({ length: N }, (_, i) => t[i % t.length]).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const span = Math.abs(b[0][0] - a[0].x);
    const mv = a.map((p, i) => ({
      x0: p.x, y0: p.y, x1: b[i][0], y1: b[i][1], c0: p.c, c1: b[i][2],
      d: Math.random() * 520 + (span > 20 ? (i / N) * -160 + 160 : 0),
      h: span > 20 ? 9 + Math.random() * 20 : 2 + Math.random() * 4
    }));
    const t0 = performance.now(), D = span > 20 ? 1050 : 650;
    cancelAnimationFrame(anim);
    (function f(n) {
      let live = false;
      parts = mv.map((m) => {
        let k = (n - t0 - m.d) / D;
        k = k < 0 ? 0 : k > 1 ? 1 : k;
        if (k < 1) live = true;
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        return {
          x: Math.round(m.x0 + (m.x1 - m.x0) * e),
          y: Math.round(m.y0 + (m.y1 - m.y0) * e - Math.sin(Math.PI * e) * m.h),
          c: e > 0.5 ? m.c1 : m.c0
        };
      });
      draw();
      if (live) anim = requestAnimationFrame(f);
      else done && done();
    })(t0);
  }

  function R(x, y, w, h, c) {
    cx.fillStyle = c;
    cx.fillRect(x, y, w, h);
  }

  function draw() {
    cx.clearRect(0, 0, cols, rows);
    const g = rows - 5;
    R(0, g, cols, 5, INK);
    for (let x = 0; x < cols; x++) {
      if ((x * 7) % 11 < 3) R(x, g - 1, 1, 1, YD);
      if ((x + 1) % 2) R(x, g - 2, 1, 1, YD);
    }
    R(L.x, L.y, L.w, L.h, INK);
    R(L.ix, L.iy, L.iw, L.ih, W);
    R(L.x - 4, L.y + L.h, L.w + 8, 2, INK);
    R(L.x - 4, L.y + L.h + 2, L.w + 8, 3, INK);
    R(L.x + 20, L.y + L.h + 1, 13, 1, YD);
    R(Ph.x, Ph.y + 1, Ph.w, Ph.h - 2, INK);
    R(Ph.x + 1, Ph.y, Ph.w - 2, Ph.h, INK);
    R(Ph.ix, Ph.iy - 2, Ph.iw, Ph.ih + 2, W);
    R(Ph.x + 11, Ph.y + 1, 6, 1, YD);
    if (now !== 'qr') R(Ph.ix, Ph.iy - 2, Ph.iw, 2, GR);
    if (now === 'qr') {
      const a = Ph.ix + 3, b = Ph.iy + 9, s = 18;
      for (const [x, y, dx, dy] of [[a, b, 1, 1], [a + s - 1, b, -1, 1], [a, b + s - 1, 1, -1], [a + s - 1, b + s - 1, -1, -1]]) {
        for (let i = 0; i < 5; i++) {
          R(x + dx * i, y, 1, 1, INK);
          R(x, y + dy * i, 1, 1, INK);
        }
      }
      R(a - 1, b + s / 2, s + 2, 1, RD);
    }
    for (const p of parts) R(p.x, p.y, 1, 1, p.c);
  }

  const loop = ['text', 'picP', 'picL', 'qr'];
  const words = ['我到了', '6QX9PL', '嗨', '末三碼482'];
  let li = 0, wi = 0, hold = 0, running = false, tm;

  function next() {
    clearTimeout(tm);
    tm = setTimeout(() => {
      if (document.hidden || scrollY > innerHeight || performance.now() < hold || running) return next();
      running = true;
      const s = loop[li];
      li = (li + 1) % loop.length;
      if (s === 'text') {
        text = words[wi];
        wi = (wi + 1) % words.length;
      }
      if (s === 'picP') {
        morph('picP', () => { running = false; next(); });
      } else {
        morph(s, () => { running = false; next(); });
      }
    }, now === 'picP' ? 700 : 1500);
  }

  const sayForm = document.getElementById('say');
  if (sayForm) {
    sayForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = document.getElementById('saytxt').value.trim();
      if (!v) return;
      hold = performance.now() + 6500;
      text = v;
      li = 1;
      cancelAnimationFrame(anim);
      running = true;
      const cap = document.getElementById('cap');
      cap.textContent = '配對好了，傳送中…';
      const go = () => morph('text', () => {
        running = false;
        cap.textContent = '手機收到：' + v;
      });
      if (now !== 'qr') morph('qr', () => setTimeout(go, 350));
      else go();
      cv.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    });
  }

  layout();
  let rt;
  addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      if (cv.parentElement.clientWidth !== cols * cell) layout();
    }, 120);
  });
  (document.fonts ? document.fonts.load('12px Cubic', '我') : Promise.resolve()).then(() => {
    layout();
    if (!reduce) next();
  });

  const ec = document.getElementById('endc');
  if (ec) {
    const ex = ec.getContext('2d');
    function endDraw() {
      const w = ec.clientWidth, h = ec.clientHeight, s = Math.max(8, Math.round(w / 90)), k = Math.min(2, devicePixelRatio || 1);
      ec.width = w * k;
      ec.height = h * k;
      ex.setTransform(k, 0, 0, k, 0, 0);
      ex.fillStyle = INK;
      const F = (x, y) => {
        for (let j = 0; j < 7; j++) {
          for (let i = 0; i < 7; i++) {
            const e = i === 0 || j === 0 || i === 6 || j === 6;
            const m = i > 1 && i < 5 && j > 1 && j < 5;
            if (e || m) ex.fillRect(x + i * s, y + j * s, s, s);
          }
        }
      };
      const m = s * 3;
      F(m, m);
      F(Math.floor((w - m - 7 * s) / s) * s, m);
      F(m, Math.floor((h - m - 7 * s - 70) / s) * s);
      let r = 7;
      const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
      const C0 = Math.ceil(w / s), R0 = Math.ceil((h - 70) / s);
      for (let y = 0; y < R0; y++) {
        for (let x = 0; x < C0; x++) {
          const dx = Math.abs(x / C0 - 0.5) * 2, dy = Math.abs(y / R0 - 0.5) * 2, edge = Math.max(dx, dy);
          const inF = (x < 12 && y < 12) || (x > C0 - 13 && y < 12) || (x < 12 && y > R0 - 13);
          if (inF) continue;
          if (edge > 0.82 && rnd() < (edge - 0.78) * 1.6) ex.fillRect(x * s, y * s, s, s);
        }
      }
    }
    endDraw();
    addEventListener('resize', endDraw);
  }
})();
