'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { HeartbeatServer } = require('./server');
const { HeartbeatClient } = require('./client');

// 内存网络 + 假时钟。up / down 可以篡改或丢弃消息（返回 null 即丢弃）。
function setup({ up = (x) => x, down = (x) => x, clientBlob } = {}) {
  const blob = crypto.randomBytes(50_000);
  const s = { t: 0, reports: [], game: [], got: [], wire: [], closed: null, answers: 0 };
  s.server = new HeartbeatServer({
    blob, now: () => s.t,
    send: (raw) => { const r = down(raw); if (r !== null) s.client.receive(r); },
    onGame: (d) => s.game.push(d), onReport: (r) => s.reports.push(r),
    onClose: (w) => { s.closed = w; },
  });
  s.client = new HeartbeatClient({
    ...s.server.credentials(), blob: clientBlob ? clientBlob(blob) : blob,
    onGame: (d) => s.got.push(d),
    send: (raw) => {
      if (JSON.parse(raw).type === 'answer') s.answers++;
      s.wire.push(raw);
      const r = up(raw); if (r !== null) s.server.receive(r);
    },
  });
  s.run = (ms) => { for (const end = s.t + ms; s.t < end; s.t += 250) s.server.tick(); };
  return s;
}
const isAnswer = (raw) => JSON.parse(raw).type === 'answer';

test('正常玩家一小时不掉线、不误报', () => {
  const s = setup();
  for (let i = 0; i < 360; i++) { s.client.sendGame({ i }); s.server.sendGame({ i }); s.run(10_000); }
  assert.equal(s.closed, null);
  assert.deepEqual(s.reports, []);
  assert.equal(s.game.length, 360);
  assert.equal(s.got.length, 360);
  assert.ok(s.answers > 250);
});

test('短暂丢失应答（网络卡顿）后恢复，不断开', () => {
  let stalled = [], stall = true;
  const s = setup({ up: (raw) => (stall ? (stalled.push(raw), null) : raw) });
  s.run(8_000);                       // 错过一次，消息在路上积压
  stall = false;
  stalled.forEach((raw) => s.server.receive(raw)); // 有序补到
  s.run(60_000);
  assert.equal(s.closed, null);
  assert.equal(s.server.misses, 0);
});

test('篡改操作内容 → 断开，且操作不生效', () => {
  const s = setup({ up: (raw) => raw.replace('fire', 'kill') });
  s.client.sendGame({ act: 'fire' });
  assert.equal(s.closed, 'bad_mac');
  assert.equal(s.game.length, 0);
});

test('重放旧消息 → 断开，且操作不重复生效', () => {
  const s = setup();
  s.client.sendGame({ act: 'fire' });
  s.server.receive(s.wire[0]);
  assert.equal(s.closed, 'replay');
  assert.equal(s.game.length, 1);
});

test('只拦心跳、放行游戏数据 → 序号断档，断开', () => {
  const s = setup({ up: (raw) => (isAnswer(raw) ? null : raw) });
  s.run(500);
  s.client.sendGame({ act: 'move' });
  assert.equal(s.closed, 'gap');
});

test('完全不应答 → 连续三次缺失后断开', () => {
  const s = setup({ up: () => null });
  s.run(14_000);
  assert.equal(s.closed, null);
  s.run(3_000);
  assert.equal(s.closed, 'heartbeat_lost');
});

test('把消息反射回服务器 → 拒绝（两个方向密钥不同）', () => {
  let first;
  const s = setup({ down: (raw) => { first ??= raw; return raw; } });
  s.server.sendGame({ x: 1 });
  s.server.receive(first);
  assert.equal(s.closed, 'bad_mac');
});

test('客户端文件被改 → 记可疑，但不自动断开', () => {
  const s = setup({ clientBlob: () => crypto.randomBytes(50_000) });
  s.run(500);
  assert.equal(s.reports[0].kind, 'integrity_mismatch');
  assert.equal(s.closed, null);
});

test('垃圾数据不会让服务器崩溃', () => {
  for (const raw of ['', 'null', '[]', '{}', '{"seq":1}', '{"seq":1,"type":"game","body":"1","mac":"zz"}']) {
    const s = setup();
    s.server.receive(raw);
    assert.notEqual(s.closed, null);
  }
});

test('已知局限：掌握密钥并保留原版文件的外挂能通过心跳', () => {
  const s = setup();
  s.client.sendGame({ damage: 9999 }); // 签名合法，内容违规
  s.run(60_000);
  assert.equal(s.closed, null);
  assert.deepEqual(s.reports, []);
  assert.deepEqual(s.game, [{ damage: 9999 }]); // 必须由游戏规则校验拦下
});
