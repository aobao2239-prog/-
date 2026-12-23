'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { World } = require('./world');
const { HeartbeatServer } = require('../heartbeat/server');
const { HeartbeatClient } = require('../heartbeat/client');

const BOUNDS = { x1: 0, y1: 0, x2: 1000, y2: 100 };
const idle = { move: [0, 0], yaw: 0 };
const run = { move: [1, 0], yaw: 0 };
const fire = { move: [0, 0], yaw: 0, fire: true };

// 每个玩家都经过真实的心跳协议。外挂同样持有密钥和原版文件。
function setup(options = {}) {
  const blob = crypto.randomBytes(10_000);
  const s = { reports: [], hits: [], links: [] };
  s.world = new World({ bounds: BOUNDS, onReport: (r) => s.reports.push(r),
                        onHit: (h) => s.hits.push(h), ...options });
  s.add = (id, x, y) => {
    s.world.join(id, x, y);
    let client;
    const server = new HeartbeatServer({
      blob, now: () => s.world.tickNo * 1000 / 60,
      send: (raw) => client.receive(raw),
      onGame: (d) => s.world.input(id, d),
      onReport: (r) => s.reports.push({ id, ...r }),
    });
    client = new HeartbeatClient({ ...server.credentials(), blob, send: (raw) => server.receive(raw) });
    s.links.push(server);
    return { send: (d) => client.sendGame(d), state: s.world.players.get(id) };
  };
  s.tick = () => { s.world.tick(); s.links.forEach((l) => l.tick()); };
  s.heartbeatOk = () => s.links.every((l) => !l.closed);
  return s;
}

test('正常玩家：带网络抖动跑动射击 10 分钟，零误报，速度正确', (t) => {
  const s = setup();
  const a = s.add('a', 1, 50);
  const queue = [];
  let hold = 0, sent = 0;
  for (let i = 0; i < 36_000; i++) {
    s.tick();
    queue.push({ move: [i % 1200 < 600 ? 1 : -1, 0], yaw: i / 100, fire: i % 50 < 30, view: s.world.tickNo - 5 });
    if (hold > 0) hold--;
    else if (crypto.randomInt(100) === 0) hold = crypto.randomInt(1, 11); // 最多卡约 170 毫秒，再一起到达
    if (hold === 0) while (queue.length) { a.send(queue.shift()); sent++; }
  }
  assert.deepEqual(s.reports, []);
  assert.equal(a.state.clock, sent); // 一条操作也没被误丢
  assert.ok(s.heartbeatOk());
  t.diagnostic(`执行 ${sent} 条操作，丢弃 0，上报 0`);
});

test('正常玩家：断网 3 秒后积压操作一起到达，不会被当成加速', () => {
  const s = setup();
  const a = s.add('a', 1, 50);
  for (let i = 0; i < 180; i++) s.tick();
  for (let i = 0; i < 180; i++) a.send(run);
  assert.deepEqual(s.reports, []);
  assert.ok(a.state.x - 1 <= 1.01); // 但最多只补跑 200 毫秒（1 米）
});

test('正常玩家：客户端时钟快 0.5%，30 分钟不误报', () => {
  const s = setup();
  const a = s.add('a', 1, 50);
  for (let i = 0; i < 108_000; i++) { s.tick(); a.send(idle); if (i % 200 === 0) a.send(idle); }
  assert.deepEqual(s.reports, []);
});

test('外挂：伤害 9999 → 仍按 25 计算，并上报', () => {
  const s = setup();
  const a = s.add('a', 1, 50), b = s.add('b', 11, 50);
  s.tick();
  a.send({ ...fire, damage: 9999, target: 'b' });
  assert.equal(b.state.hp, 75);
  assert.equal(s.reports[0].kind, 'unexpected_field');
  assert.ok(s.heartbeatOk()); // 心跳确实没拦住它，是规则拦的
});

test('外挂：上报坐标瞬移、超长方向向量 → 无效', () => {
  const s = setup();
  const a = s.add('a', 1, 50);
  s.tick(); a.send({ ...idle, x: 900, y: 50 });
  assert.equal(a.state.x, 1);
  s.tick(); a.send({ move: [1e6, 0], yaw: 0 });
  assert.ok(a.state.x - 1 < 0.084);
  s.tick(); a.send({ move: [1e308, 1e308], yaw: 0 });
  assert.ok(a.state.x - 1 < 0.17);
});

test('外挂：3 倍加速 30 秒 → 位移与正常玩家相同，并上报', (t) => {
  const s = setup();
  const a = s.add('a', 1, 50), b = s.add('b', 1, 20);
  for (let i = 0; i < 1800; i++) { s.tick(); a.send(run); a.send(run); a.send(run); b.send(run); }
  const cheat = a.state.x - 1, normal = b.state.x - 1;
  t.diagnostic(`加速外挂 ${cheat.toFixed(1)} 米，正常玩家 ${normal.toFixed(1)} 米`);
  assert.ok(cheat - normal <= 1.01); // 最多占到一次突发额度
  assert.ok(s.reports.some((r) => r.id === 'a' && r.kind === 'too_many_inputs'));
  assert.ok(s.reports.every((r) => r.id === 'a'));
});

test('外挂：无冷却、无限弹药 → 射速和弹匣不变', (t) => {
  const s = setup({ weapon: { damage: 0 } });
  const a = s.add('a', 1, 50), b = s.add('b', 1, 20);
  s.add('ta', 11, 50); s.add('tb', 11, 20);
  for (let i = 0; i < 1800; i++) {
    s.tick();
    for (let k = 0; k < 10; k++) a.send({ ...fire, ammo: 999, cooldown: 0 });
    b.send(fire);
  }
  const cheat = s.hits.filter((h) => h.from === 'a').length;
  const normal = s.hits.filter((h) => h.from === 'b').length;
  t.diagnostic(`无冷却外挂命中 ${cheat} 发，正常按住开火 ${normal} 发`);
  assert.ok(normal > 100);
  assert.ok(cheat - normal <= 2);
});

test('外挂：隔墙射击、穿墙移动 → 都被挡住', () => {
  const s = setup({ walls: [{ x1: 5, y1: 0, x2: 6, y2: 100 }] });
  const a = s.add('a', 1, 50), b = s.add('b', 11, 50);
  for (let i = 0; i < 600; i++) { s.tick(); a.send({ ...run, fire: true }); }
  assert.equal(b.state.hp, 100);
  assert.ok(a.state.x + 0.4 <= 5);
});

test('延迟补偿：200 毫秒内采信，谎报更早的画面无效', () => {
  const shot = (ago) => {
    const s = setup();
    const a = s.add('a', 1, 50), b = s.add('b', 11, 50);
    for (let i = 0; i < 60; i++) { s.tick(); b.send({ move: [0, 1], yaw: 0 }); }
    const seen = s.world.tickNo - Math.min(ago, 12);
    const pos = b.state.history.find((h) => h.tick === seen);
    // ago ≤ 12：瞄准当时位置；更早：瞄准目标起点
    a.send({ ...fire, yaw: ago <= 12 ? Math.atan2(pos.y - 50, pos.x - 1) : 0, view: s.world.tickNo - ago });
    return b.state.hp;
  };
  assert.equal(shot(10), 75);
  assert.equal(shot(59), 100);
});

test('畸形输入不崩溃、不生效', () => {
  const s = setup();
  const a = s.add('a', 1, 50);
  const bad = [null, 1, 'x', [], {}, { move: [1], yaw: 0 }, { move: ['1', 0], yaw: 0 },
    { move: [NaN, 0], yaw: 0 }, { move: [0, 0], yaw: null }, { ...idle, view: 1.5 }, { ...idle, view: 'x' }];
  for (const d of bad) { s.tick(); a.send(d); }
  assert.equal(a.state.clock, 0);
  assert.equal(s.reports.length, bad.length);
});

test('死亡后不能移动或开火', () => {
  const s = setup({ weapon: { damage: 100 } });
  const a = s.add('a', 1, 50), b = s.add('b', 11, 50);
  s.tick(); a.send(fire);
  s.tick(); b.send({ move: [-1, 0], yaw: Math.PI, fire: true });
  assert.equal(b.state.x, 11);
  assert.equal(a.state.hp, 100);
});

test('随机乱发 20 万条：始终不进墙、不出界、不超速', () => {
  const walls = [{ x1: 10, y1: 10, x2: 12, y2: 40 }, { x1: 20, y1: 0, x2: 21, y2: 30 }];
  const s = setup({ walls, bounds: { x1: 0, y1: 0, x2: 50, y2: 50 } });
  s.world.join('p', 5, 5);
  const p = s.world.players.get('p');
  const trail = [];
  for (let i = 0; i < 40_000; i++) {
    s.world.tick();
    for (let k = 0; k < 5; k++) {
      s.world.input('p', { move: [(Math.random() - 0.4) * 50, (Math.random() - 0.5) * 50], yaw: Math.random() * 7 });
    }
    assert.ok(p.x >= 0.4 && p.x <= 49.6 && p.y >= 0.4 && p.y <= 49.6);
    assert.ok(!walls.some((w) => p.x + 0.4 > w.x1 && p.x - 0.4 < w.x2 && p.y + 0.4 > w.y1 && p.y - 0.4 < w.y2));
    trail.push([p.x, p.y]);
    if (i >= 60) assert.ok(Math.hypot(p.x - trail[i - 60][0], p.y - trail[i - 60][1]) <= 6.01);
  }
});

test('已知局限：完美自瞄的每一步都合法，规则校验拦不住', () => {
  const s = setup();
  const a = s.add('a', 1, 50), b = s.add('b', 30, 50);
  for (let i = 0; i < 60; i++) {
    s.tick();
    b.send({ move: [0, 1], yaw: 0 });
    a.send({ move: [0, 0], yaw: Math.atan2(b.state.history.at(-1).y - 50, 29), fire: true });
  }
  assert.equal(b.state.hp, 0);
  assert.deepEqual(s.reports, []);
});
