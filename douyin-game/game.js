'use strict';
// 双轨星屑 · 抖音小游戏版
// 入口文件。所有界面都画在一个 canvas 上，没有 DOM。

// ======== 配置 ========
// 在抖音开放平台开通流量主、创建激励视频广告位后，把广告位 ID 填在这里。
// 留空时“复活”按钮直接复活，方便开发调试。
const AD_UNIT_ID = '';

// ======== 基础 ========
const TAU = Math.PI * 2;
const C = {
  bg: '#0a0d1a', gem: '#ffc65c', hazard: '#ff4f7b', spark: '#7ef0ff',
  ink: '#e9edff', dim: '#7c86b5', panel: 'rgba(15,19,38,0.94)', line: 'rgba(126,240,255,0.22)',
  btnInk: '#06212a'
};
const FONT = '"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';

const sys = tt.getSystemInfoSync();
const W = sys.windowWidth;
const H = sys.windowHeight;
const DPR = Math.min(sys.pixelRatio || 2, 3);
const canvas = tt.createCanvas();
canvas.width = Math.round(W * DPR);
canvas.height = Math.round(H * DPR);
const ctx = canvas.getContext('2d');
ctx.scale(DPR, DPR);
const SAFE_TOP = (sys.safeArea && sys.safeArea.top) || sys.statusBarHeight || 24;

const cx = W / 2;
const cy = H / 2 + 16;
const R2 = Math.min(W, H - 80) * 0.4;
const R1 = R2 * 0.64;

// ======== 存储 ========
function load(key, def) {
  try { const v = tt.getStorageSync(key); return v === '' || v == null ? def : JSON.parse(v); } catch (e) { return def; }
}
function save(key, val) {
  try { tt.setStorageSync(key, JSON.stringify(val)); } catch (e) {}
}

// ======== 声音 ========
let muted = load('sx_mute', false);
const sounds = {};
['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'switch', 'die', 'start', 'combo'].forEach(name => {
  try {
    const a = tt.createInnerAudioContext();
    a.src = 'audio/' + name + '.wav';
    a.volume = 0.6;
    sounds[name] = a;
  } catch (e) {}
});
function play(name) {
  if (muted) return;
  const a = sounds[name];
  if (!a) return;
  try { a.stop(); a.play(); } catch (e) {}
}

function toast(title) {
  try { tt.showToast({ title, icon: 'none' }); } catch (e) {}
}

// ======== 激励视频广告 ========
let ad = null;
let adPending = false;
if (AD_UNIT_ID && tt.createRewardedVideoAd) {
  try {
    ad = tt.createRewardedVideoAd({ adUnitId: AD_UNIT_ID });
    ad.onClose(res => {
      adPending = false;
      // 旧版本基础库 res 可能为 undefined，视为看完
      if (!res || res.isEnded) revive();
      else toast('看完视频才能复活');
    });
    ad.onError(() => {});
  } catch (e) { ad = null; }
}
function requestRevive() {
  if (!ad) { revive(); return; }
  if (adPending) return;
  adPending = true;
  ad.show()
    .catch(() => ad.load().then(() => ad.show()))
    .catch(() => {
      adPending = false;
      toast('广告暂时加载不出来，这次免费复活');
      revive();
    });
}

try { tt.showShareMenu && tt.showShareMenu({}); } catch (e) {}

// ======== 游戏状态 ========
let best = load('sx_best', 0);
let st = 'menu'; // menu | play | dying | over
let a = 0, ring = 0, rp = 0, items = [], nextSpawn = 0;
let score = 0, combo = 0, maxCombo = 0, revived = false;
let shake = 0, inv = 0, flash = 0, overAt = 0, isNewRecord = false;
let parts = [], pops = [], trail = [];
const stars = Array.from({ length: 90 }, () => ({ x: Math.random(), y: Math.random(), s: Math.random() * 1.4 + 0.3, p: Math.random() * TAU }));

function reset() {
  a = 0; ring = 0; rp = 0; items = []; nextSpawn = 1.5;
  score = 0; combo = 0; maxCombo = 0; revived = false;
  shake = 0; inv = 0; flash = 0; parts = []; pops = []; trail = [];
}
const speed = () => Math.min(1.75 + score * 0.011, 4.4);
const mult = () => Math.min(1 + Math.floor(combo / 10), 5);
const ringR = r => (r ? R1 : R2);
const P = (ang, r) => [cx + r * Math.sin(ang), cy - r * Math.cos(ang)];

function spawn() {
  const w = speed();
  while (nextSpawn < a + Math.PI * 1.45) {
    const diff = Math.min(score / 150, 1);
    const r = Math.random() < 0.5 ? 0 : 1;
    let s = nextSpawn;
    if (Math.random() < 0.34 - diff * 0.14) {
      const n = 3 + ((Math.random() * 3) | 0);
      for (let i = 0; i < n; i++) items.push({ k: 'g', a: s + i * 0.13, r });
      s += (n - 1) * 0.13;
    } else {
      const len = 0.34 + Math.random() * (0.3 + diff * 0.5);
      items.push({ k: 'h', a: s, len, r });
      const n = Math.max(2, Math.floor(len / 0.14));
      for (let i = 0; i < n; i++) items.push({ k: 'g', a: s + 0.07 + i * (len - 0.14) / (n - 1), r: 1 - r });
      s += len;
    }
    const gapT = 0.62 - diff * 0.26;
    nextSpawn = s + Math.max(0.4, w * gapT);
  }
}

function burst(x, y, col, n, sp) {
  for (let i = 0; i < n; i++) {
    const t = Math.random() * TAU, v = (Math.random() * 0.7 + 0.3) * sp;
    parts.push({ x, y, vx: Math.cos(t) * v, vy: Math.sin(t) * v, life: 1, c: col });
  }
}

function collect(it) {
  it.got = true; it.done = true;
  combo++; maxCombo = Math.max(maxCombo, combo);
  const m = mult();
  score += m;
  const [x, y] = P(it.a, ringR(it.r));
  burst(x, y, C.gem, 8, 140);
  pops.push({ x, y, t: 1, s: '+' + m });
  if (combo % 10 === 0) { flash = 1; play('combo'); }
  else play('n' + (combo % 6));
}

function die() {
  st = 'dying';
  const [x, y] = P(a, R2 + (R1 - R2) * rp);
  burst(x, y, C.hazard, 36, 260);
  burst(x, y, C.spark, 18, 180);
  shake = 16;
  play('die');
  try { tt.vibrateShort && tt.vibrateShort({}); } catch (e) {}
  isNewRecord = score > best;
  if (isNewRecord) { best = score; save('sx_best', best); }
  setTimeout(() => { st = 'over'; overAt = Date.now(); }, 650);
}

function start() { reset(); st = 'play'; play('start'); }
function revive() {
  revived = true; st = 'play'; inv = 1.6;
  items = items.filter(it => !(it.k === 'h' && it.a < a + 2.2));
  play('start');
}
function switchRing() { ring = 1 - ring; play('switch'); }

// ======== 输入 ========
let buttons = [];
tt.onTouchStart(e => {
  const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
  if (!t) return;
  const x = t.clientX != null ? t.clientX : t.x;
  const y = t.clientY != null ? t.clientY : t.y;
  if (st === 'play') { switchRing(); return; }
  if (st === 'over' && Date.now() - overAt < 350) return; // 防止死亡瞬间误触
  for (const b of buttons) {
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) { b.fn(); return; }
  }
});

let paused = false;
try { tt.onHide(() => { paused = true; }); tt.onShow(() => { paused = false; last = Date.now(); }); } catch (e) {}

// ======== 更新 ========
function update(dt) {
  if (st === 'menu') a += dt * 1.1;
  if (st === 'play') {
    a += speed() * dt;
    rp += (ring - rp) * Math.min(1, dt * 26);
    if (inv > 0) inv -= dt;
    spawn();
    const on = rp < 0.22 ? 0 : rp > 0.78 ? 1 : -1;
    for (const it of items) {
      if (it.done) continue;
      if (it.k === 'g') {
        if (Math.abs(a - it.a) < 0.075 && on === it.r) collect(it);
        else if (a > it.a + 0.1) {
          it.done = true;
          if (combo >= 3) pops.push({ x: cx, y: cy + R1 * 0.62, t: 1, s: '连击中断', c: C.dim });
          combo = 0;
        }
      } else {
        if (inv <= 0 && a >= it.a && a <= it.a + it.len && on === it.r) { die(); break; }
        if (a > it.a + it.len) it.done = true;
      }
    }
    items = items.filter(it => !it.got && it.a + (it.len || 0) > a - 0.9);
  }
  if (st === 'menu' || st === 'play') {
    trail.push({ a, pr: R2 + (R1 - R2) * rp });
    if (trail.length > 26) trail.shift();
  }
  for (const p of parts) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.96; p.vy *= 0.96; p.life -= dt * 1.6; }
  parts = parts.filter(p => p.life > 0);
  for (const p of pops) { p.t -= dt * 1.4; p.y -= dt * 30; }
  pops = pops.filter(p => p.t > 0);
  shake *= Math.pow(0.02, dt);
  if (shake < 0.3) shake = 0;
  flash = Math.max(0, flash - dt * 2);
}

// ======== 绘制 ========
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}
function text(s, x, y, size, color, weight, align) {
  ctx.font = (weight || 'normal') + ' ' + size + 'px ' + FONT;
  ctx.fillStyle = color;
  ctx.textAlign = align || 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(s, x, y);
}
function button(x, y, w, h, label, sub, kind, fn) {
  rr(x, y, w, h, 12);
  if (kind === 'primary') { ctx.fillStyle = C.spark; ctx.fill(); }
  else { ctx.strokeStyle = kind === 'ghost' ? C.gem : C.line; ctx.lineWidth = 1.5; ctx.stroke(); }
  const col = kind === 'primary' ? C.btnInk : kind === 'ghost' ? C.gem : C.dim;
  if (sub) {
    text(label, x + w / 2, y + h / 2 - 8, 16, col, 'bold');
    text(sub, x + w / 2, y + h / 2 + 12, 11, col);
  } else text(label, x + w / 2, y + h / 2, kind === 'small' ? 14 : 16, col, 'bold');
  buttons.push({ x, y, w, h, fn });
}

function alphaFor(d) {
  if (d < 0) return Math.max(0, 1 + d / 0.9) * 0.5;
  if (d > Math.PI) return Math.max(0.15, 1 - (d - Math.PI) / (Math.PI * 0.45));
  return 1;
}

function drawScene(time) {
  ctx.save();
  if (shake) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
  ctx.fillStyle = C.bg; ctx.fillRect(-30, -30, W + 60, H + 60);
  for (const s of stars) {
    ctx.globalAlpha = 0.25 + 0.25 * Math.sin(time * 0.001 + s.p);
    ctx.fillStyle = C.ink; ctx.fillRect(s.x * W, s.y * H, s.s, s.s);
  }
  ctx.globalAlpha = 1;
  const fever = st === 'play' && mult() >= 2;
  const ringCol = fever ? 'rgba(255,198,92,' : 'rgba(126,240,255,';
  for (const R of [R1, R2]) {
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU);
    ctx.strokeStyle = ringCol + (0.18 + flash * 0.5) + ')'; ctx.lineWidth = 2; ctx.stroke();
  }
  ctx.lineCap = 'round';
  for (const it of items) {
    const R = ringR(it.r), d = it.a - a;
    ctx.globalAlpha = alphaFor(it.k === 'h' ? Math.max(d, Math.min(0, d + it.len)) : d) * (it.done && it.k === 'g' ? 0.35 : 1);
    if (it.k === 'h') {
      ctx.beginPath(); ctx.arc(cx, cy, R, it.a - Math.PI / 2, it.a + it.len - Math.PI / 2);
      ctx.strokeStyle = C.hazard; ctx.lineWidth = 11; ctx.shadowColor = C.hazard; ctx.shadowBlur = 16; ctx.stroke();
      ctx.shadowBlur = 0; ctx.strokeStyle = 'rgba(255,220,230,0.7)'; ctx.lineWidth = 2; ctx.stroke();
    } else {
      const [x, y] = P(it.a, R), s = 5.5 + Math.sin(time * 0.008 + it.a * 3) * 0.8;
      ctx.save(); ctx.translate(x, y); ctx.rotate(it.a + time * 0.002);
      ctx.fillStyle = C.gem; ctx.shadowColor = C.gem; ctx.shadowBlur = it.done ? 0 : 12;
      ctx.beginPath(); ctx.moveTo(0, -s); ctx.lineTo(s * 0.8, 0); ctx.lineTo(0, s); ctx.lineTo(-s * 0.8, 0); ctx.closePath(); ctx.fill();
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1; ctx.shadowBlur = 0;
  if (st === 'menu' || st === 'play') {
    for (let i = 0; i < trail.length; i++) {
      const t = trail[i], k = i / trail.length, [x, y] = P(t.a, t.pr);
      ctx.globalAlpha = k * 0.55; ctx.fillStyle = fever ? C.gem : C.spark;
      ctx.beginPath(); ctx.arc(x, y, 2 + k * 5, 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = inv > 0 && Math.floor(inv * 10) % 2 ? 0.35 : 1;
    const [x, y] = P(a, R2 + (R1 - R2) * rp);
    ctx.fillStyle = '#ffffff'; ctx.shadowColor = fever ? C.gem : C.spark; ctx.shadowBlur = 24;
    ctx.beginPath(); ctx.arc(x, y, 7.5, 0, TAU); ctx.fill(); ctx.shadowBlur = 0;
  }
  ctx.globalAlpha = 1;
  for (const p of parts) { ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.c; ctx.fillRect(p.x - 2, p.y - 2, 4, 4); }
  ctx.globalAlpha = 1;
  if (st !== 'menu') {
    text(String(score), cx, cy - R1 * 0.06, Math.round(R1 * 0.52), C.ink, 'bold');
    if (combo > 0) text('连击 ' + combo + (mult() >= 2 ? '  ×' + mult() : ''), cx, cy + R1 * 0.3, Math.round(R1 * 0.15), mult() >= 2 ? C.gem : C.dim);
  }
  for (const p of pops) { ctx.globalAlpha = Math.max(0, p.t); text(p.s, p.x, p.y - 14, 15, p.c || C.gem, 'bold'); }
  ctx.globalAlpha = 1;
  ctx.restore();
  text('最高 ' + best, 16, SAFE_TOP + 22, 14, C.dim, 'normal', 'left');
}

function card(h) {
  ctx.fillStyle = 'rgba(6,8,18,0.45)'; ctx.fillRect(0, 0, W, H);
  const w = Math.min(320, W - 32), x = (W - w) / 2, y = Math.max(SAFE_TOP + 40, (H - h) / 2);
  rr(x, y, w, h, 18); ctx.fillStyle = C.panel; ctx.fill();
  ctx.strokeStyle = C.line; ctx.lineWidth = 1; ctx.stroke();
  return { x, y, w };
}

function drawMenu() {
  const { x, y, w } = card(372);
  ctx.font = 'bold 32px ' + FONT;
  const t1 = '双轨', t2 = '星屑';
  const w1 = ctx.measureText(t1).width, w2 = ctx.measureText(t2).width, tx = cx - (w1 + w2) / 2;
  text(t1, tx, y + 44, 32, C.ink, 'bold', 'left');
  text(t2, tx + w1, y + 44, 32, C.gem, 'bold', 'left');
  text('光点沿着两条轨道不停绕圈', cx, y + 86, 14, C.dim);
  text('点一下屏幕，换到另一条轨道', cx, y + 108, 14, C.dim);
  const rules = [[C.gem, '吃金色星屑得分，连击越高倍数越高'], [C.hazard, '碰到红色裂隙就结束'], [C.spark, '越到后面转得越快']];
  rules.forEach((r, i) => {
    const ry = y + 146 + i * 28;
    ctx.fillStyle = r[0]; ctx.beginPath(); ctx.arc(x + 28, ry, 5, 0, TAU); ctx.fill();
    text(r[1], x + 42, ry, 14, C.ink, 'normal', 'left');
  });
  button(x + 20, y + 244, w - 40, 50, '开始', null, 'primary', start);
  button(x + 20, y + 306, w - 40, 40, muted ? '声音：关' : '声音：开', null, 'small', () => { muted = !muted; save('sx_mute', muted); });
}

function drawOver() {
  const h = revived ? 372 : 436;
  const { x, y, w } = card(h);
  text('本局结束', cx, y + 38, 24, C.ink, 'bold');
  if (isNewRecord) {
    rr(cx - 40, y + 60, 80, 22, 11); ctx.fillStyle = C.gem; ctx.fill();
    text('新纪录', cx, y + 71, 12, C.bg, 'bold');
  }
  const stats = [['得分', score], ['最高', best], ['最长连击', maxCombo], ['绕圈', Math.floor(a / TAU)]];
  const cw = (w - 50) / 2;
  stats.forEach((s, i) => {
    const sx = x + 20 + (i % 2) * (cw + 10), sy = y + 94 + Math.floor(i / 2) * 74;
    rr(sx, sy, cw, 64, 12); ctx.strokeStyle = C.line; ctx.lineWidth = 1; ctx.stroke();
    text(s[0], sx + cw / 2, sy + 18, 12, C.dim);
    text(String(s[1]), sx + cw / 2, sy + 42, 24, C.ink, 'bold');
  });
  const gap = best - score;
  const tip = isNewRecord ? '刷新了自己的纪录。' : gap <= 10 ? '只差 ' + gap + ' 分就破纪录了。' : '连击到 10 以后分数翻倍，试着别漏。';
  text(tip, cx, y + 260, 14, C.dim);
  button(x + 20, y + 292, w - 40, 50, '再来一局', null, 'primary', start);
  if (!revived) button(x + 20, y + 354, w - 40, 56, '复活一次', ad ? '看一段视频' : '调试模式：未配置广告位', 'ghost', requestRevive);
}

// ======== 主循环 ========
let last = Date.now();
function frame() {
  const now = Date.now();
  const dt = paused ? 0 : Math.min(0.033, (now - last) / 1000);
  last = now;
  update(dt);
  buttons = [];
  drawScene(now);
  if (st === 'menu') drawMenu();
  if (st === 'over') drawOver();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
