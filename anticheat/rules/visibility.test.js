'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { World } = require('./world');
const { segmentHits } = require('./visibility');
const { HeartbeatServer } = require('../heartbeat/server');
const { HeartbeatClient } = require('../heartbeat/client');

const sees = (w, id, other) => w.snapshot(id).enemies.some((e) => e.id === other);

// 独立的真值：从眼睛到身体边缘和内部的密集采样，任何一条不被墙挡住就算看得见。
function reallyVisible(w, a, b) {
  const pts = [[b.x, b.y]];
  for (let i = 0; i < 24; i++) {
    const t = (i * Math.PI) / 12;
    pts.push([b.x + Math.cos(t) * w.radius, b.y + Math.sin(t) * w.radius]);
  }
  return pts.some((q) => !w.walls.some((box) => segmentHits([a.x, a.y], q, box)));
}

// 固定随机种子，失败可复现。
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function randomWorld(rand, players, wallCount, size, fixedWalls) {
  const walls = fixedWalls ?? Array.from({ length: wallCount }, () => {
    const x1 = rand() * (size - 10), y1 = rand() * (size - 10), long = 3 + rand() * 7, thin = 0.3 + rand();
    return rand() < 0.5 ? { x1, y1, x2: x1 + long, y2: y1 + thin } : { x1, y1, x2: x1 + thin, y2: y1 + long };
  });
  const w = new World({ bounds: { x1: 0, y1: 0, x2: size, y2: size }, walls });
  for (let i = 0; i < players;) {
    try { w.join(`p${i}`, 1 + rand() * (size - 2), 1 + rand() * (size - 2)); i++; } catch { /* 落在墙里，换个点 */ }
  }
  return w;
}

test('空地上看得见；隔着长墙不发送', () => {
  const w = new World({ bounds: { x1: 0, y1: 0, x2: 60, y2: 60 }, walls: [{ x1: 20, y1: 10, x2: 20.3, y2: 50 }] });
  w.join('a', 10, 30); w.join('b', 30, 30); w.join('c', 10, 40);
  assert.ok(sees(w, 'a', 'c'));
  assert.ok(!sees(w, 'a', 'b'));
});

test('双方都贴着薄墙，也不会透过去', () => {
  const w = new World({ bounds: { x1: 0, y1: 0, x2: 60, y2: 60 }, walls: [{ x1: 20, y1: 10, x2: 20.3, y2: 50 }] });
  w.join('a', 19.6, 30); w.join('b', 20.7, 30);
  assert.ok(!sees(w, 'a', 'b'));
});

test('不泄露敌人血量弹药；阵亡后收不到敌人', () => {
  const w = new World({ bounds: { x1: 0, y1: 0, x2: 60, y2: 60 } });
  w.join('a', 10, 30); w.join('b', 30, 30);
  assert.deepEqual(Object.keys(w.snapshot('a').enemies[0]).sort(), ['id', 'x', 'y', 'yaw']);
  w.players.get('a').hp = 0;
  assert.deepEqual(w.snapshot('a').enemies, []);
  assert.deepEqual(w.snapshot('b').enemies, []);
});

test('透视外挂读取收到的全部数据，也没有墙后敌人', () => {
  const blob = crypto.randomBytes(5000), stolen = [];
  const w = new World({ bounds: { x1: 0, y1: 0, x2: 60, y2: 60 }, walls: [{ x1: 20, y1: 10, x2: 20.3, y2: 50 }] });
  w.join('cheat', 10, 30); w.join('victim', 30, 30);
  let client;
  const server = new HeartbeatServer({ blob, send: (raw) => { stolen.push(raw); client.receive(raw); } });
  client = new HeartbeatClient({ ...server.credentials(), blob, send: (raw) => server.receive(raw) });
  for (let i = 0; i < 100; i++) { w.tick(); server.tick(); server.sendGame(w.snapshot('cheat')); }
  assert.ok(stolen.length >= 100);
  assert.ok(!stolen.join().includes('victim'));
});

// 3×3 栋 14 米见方的楼，街道宽 4.5 米。
const blocks = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => {
  const x1 = 4.5 + i * 18.5, y1 = 4.5 + j * 18.5;
  return { x1, y1, x2: x1 + 14, y2: y1 + 14 };
}));

for (const [name, seed, map] of [['碎墙 1', 1], ['碎墙 2', 2], ['碎墙 3', 3], ['碎墙 4', 4],
  ['街区 1', 5, blocks], ['街区 2', 6, blocks]]) {
  test(`${name}：露头前 200 毫秒必已发送，并统计透视剩余信息`, (t) => {
    const rand = rng(seed), w = randomWorld(rand, 8, 30, 60, map);
    const ids = [...w.players.keys()], dir = new Map(), since = new Map(), was = new Map();
    let visible = 0, hiddenPairs = 0, leaked = 0;
    const early = [];
    for (let n = 0; n < 2400; n++) {
      w.tick();
      for (const id of ids) {
        if (!dir.has(id) || rand() < 0.03) { const a = rand() * 7; dir.set(id, [Math.cos(a), Math.sin(a)]); }
        w.input(id, { move: dir.get(id), yaw: 0 });
      }
      for (const a of ids) {
        const sent = new Set(w.snapshot(a).enemies.map((e) => e.id));
        for (const b of ids) {
          if (a === b) continue;
          const key = a + b, now = reallyVisible(w, w.players.get(a), w.players.get(b));
          if (!sent.has(b)) since.delete(key); else if (!since.has(key)) since.set(key, n);
          if (now) {
            visible++;
            assert.ok(since.has(key), '看得见却没发送');
            const lead = n - since.get(key);
            assert.ok(lead >= Math.min(12, n), `只提前了 ${lead} 步`);
            if (was.get(key) === false) early.push(lead / 60);
          } else { hiddenPairs++; if (sent.has(b)) leaked++; }
          was.set(key, now);
        }
      }
    }
    early.sort((x, y) => x - y);
    assert.ok(visible > 1000 && hiddenPairs > 1000 && early.length > 20);
    t.diagnostic(`看不见的时间里仍收到位置：${(100 * leaked / hiddenPairs).toFixed(1)}%（不过滤是 100%）；` +
      `露头前提前知道：中位 ${early[early.length >> 1].toFixed(2)} 秒，九成在 ${early[Math.floor(early.length * 0.9)].toFixed(2)} 秒内（${early.length} 次）`);
  });
}

test('性能：32 人、60 面墙', (t) => {
  const rand = rng(9), w = randomWorld(rand, 32, 60, 100);
  const start = process.hrtime.bigint();
  for (let n = 0; n < 120; n++) {
    w.tick();
    for (const id of w.players.keys()) w.input(id, { move: [rand() - 0.5, rand() - 0.5], yaw: 0 });
    for (const id of w.players.keys()) w.snapshot(id);
  }
  t.diagnostic(`为全部 32 人各算一次画面：平均 ${(Number(process.hrtime.bigint() - start) / 1e6 / 120).toFixed(2)} 毫秒`);
});
