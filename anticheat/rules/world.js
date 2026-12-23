'use strict';
// 服务器权威的对战规则。客户端只能上报操作，位置、射速、弹药、命中、伤害全在这里算。
// 平面（俯视）模型：单位为米，yaw 为弧度。

const { rayBox, region, hidden } = require('./visibility');

const DEFAULTS = {
  tickRate: 60,          // 服务器每秒步数；客户端每步发一条操作
  speed: 5,              // 米/秒
  radius: 0.4,           // 玩家半径
  maxBurst: 12,          // 网络抖动后最多一次补跑多少步（200 毫秒）
  maxRewind: 12,         // 延迟补偿最多回溯多少步（200 毫秒）
  lookahead: 12,         // 提前多少步发送即将露头的敌人（200 毫秒）
  reportSlack: 300,      // 操作数累计超出真实时间多少步才上报（5 秒）
  weapon: { damage: 25, cooldown: 6, magazine: 30, reload: 120, range: 100 }, // 时间单位：步
};
const FIELDS = new Set(['move', 'yaw', 'fire', 'reload', 'view']);

/** 射线到圆的距离；不相交返回 Infinity。 */
function rayCircle(ox, oy, dx, dy, cx, cy, r) {
  const x = cx - ox, y = cy - oy;
  const along = x * dx + y * dy;
  const gap = r * r - (x * x + y * y - along * along);
  if (gap < 0 || along + Math.sqrt(gap) < 0) return Infinity;
  return Math.max(0, along - Math.sqrt(gap));
}

class World {
  /** bounds 为地图边界，walls 为矩形列表，格式都是 {x1,y1,x2,y2}。 */
  constructor({ bounds, walls = [], onReport = () => {}, onHit = () => {}, weapon, ...options }) {
    Object.assign(this, DEFAULTS, options, { bounds, walls, onReport, onHit });
    this.weapon = { ...DEFAULTS.weapon, ...weapon };
    this.tickNo = 0;
    this.players = new Map();
  }

  /** 出生点由服务器决定。 */
  join(id, x, y) {
    if (this.players.has(id)) throw new Error(`玩家已存在：${id}`);
    if (this.#blocked(x, y)) throw new Error('出生点在墙里或地图外');
    this.players.set(id, {
      id, x, y, yaw: 0, hp: 100, ammo: this.weapon.magazine,
      clock: 0, readyAt: 0, reloadAt: null,        // 以该玩家已执行的步数计时
      budget: this.maxBurst, slack: this.reportSlack,
      history: [{ tick: this.tickNo, x, y }],
    });
  }

  leave(id) { this.players.delete(id); }

  /** 必须按 tickRate 固定频率调用；主循环卡顿后要补调相应次数。 */
  tick() {
    this.tickNo++;
    for (const p of this.players.values()) {
      p.budget = Math.min(this.maxBurst, p.budget + 1);
      p.slack = Math.min(this.reportSlack, p.slack + 1.01); // 容忍 1% 的时钟误差
      p.history.push({ tick: this.tickNo, x: p.x, y: p.y });
      if (p.history.length > this.maxRewind + 1) p.history.shift();
    }
  }

  /** 接在 HeartbeatServer 的 onGame 后面。返回这条操作是否被执行。 */
  input(id, data) {
    const p = this.players.get(id);
    if (!p) return false;
    if (--p.slack < 0) {
      p.slack = this.reportSlack;
      this.onReport({ id, kind: 'too_many_inputs', detail: '操作数长期超过真实时间（疑似加速）' });
    }
    if (p.budget < 1) return false; // 时间额度用完，直接丢弃
    p.budget--;
    if (!this.#valid(data)) {
      this.onReport({ id, kind: 'invalid_input', detail: '操作格式非法' });
      return false;
    }
    const extra = Object.keys(data).filter((k) => !FIELDS.has(k));
    if (extra.length) {
      this.onReport({ id, kind: 'unexpected_field', detail: extra.slice(0, 5).join(',').slice(0, 100) });
    }
    if (p.hp <= 0) return false;

    p.clock++;
    p.yaw = data.yaw;
    this.#move(p, data.move);
    this.#shoot(p, data);
    return true;
  }

  /**
   * 发给某个玩家的画面数据。绝不要把 players 里的其他内容直接发出去。
   * 敌人只含 id、位置和朝向；自己阵亡后不再收到敌人信息，免得给队友报点。
   */
  snapshot(id) {
    const p = this.players.get(id);
    if (!p) return null;
    const enemies = [];
    if (p.hp > 0) {
      const { eye } = this.#regions(p);
      for (const q of this.players.values()) {
        if (q === p || q.hp <= 0 || hidden(eye, this.#regions(q).body, this.walls)) continue;
        enemies.push({ id: q.id, x: q.x, y: q.y, yaw: q.yaw });
      }
    }
    return { tick: this.tickNo, enemies,
             self: { x: p.x, y: p.y, hp: p.hp, ammo: p.ammo, reloading: p.reloadAt !== null } };
  }

  /** 位置没变就复用上次结果。 */
  #regions(p) {
    if (p.regions?.x !== p.x || p.regions?.y !== p.y) {
      const reach = (this.speed / this.tickRate) * this.lookahead;
      const make = (grow) => region(p.x, p.y, reach, this.radius, grow, this.walls, this.bounds);
      p.regions = { x: p.x, y: p.y, eye: make(0), body: make(this.radius) };
    }
    return p.regions;
  }

  #valid(d) {
    return d !== null && typeof d === 'object' &&
      Array.isArray(d.move) && d.move.length === 2 && d.move.every(Number.isFinite) &&
      Number.isFinite(d.yaw) &&
      (d.view === undefined || Number.isSafeInteger(d.view));
  }

  #blocked(x, y) {
    const r = this.radius, b = this.bounds;
    return x - r < b.x1 || x + r > b.x2 || y - r < b.y1 || y + r > b.y2 ||
      this.walls.some((w) => x + r > w.x1 && x - r < w.x2 && y + r > w.y1 && y - r < w.y2);
  }

  #move(p, [mx, my]) {
    const len = Math.hypot(mx, my);
    if (!(len > 0) || !Number.isFinite(len)) return;
    const step = (this.speed / this.tickRate) / Math.max(1, len); // 方向向量最长按 1 算
    const x = p.x + mx * step, y = p.y + my * step;
    if (!this.#blocked(x, p.y)) p.x = x; // 分轴移动，可以贴墙滑行
    if (!this.#blocked(p.x, y)) p.y = y;
  }

  #shoot(p, { fire, reload, view }) {
    const w = this.weapon;
    if (p.reloadAt !== null) {
      if (p.clock < p.reloadAt) return;
      p.reloadAt = null;
      p.ammo = w.magazine;
    }
    if ((reload === true && p.ammo < w.magazine) || (fire === true && p.ammo === 0)) {
      p.reloadAt = p.clock + w.reload;
      return;
    }
    if (fire !== true || p.clock < p.readyAt) return; // 按住开火很正常，不上报
    p.readyAt = p.clock + w.cooldown;
    p.ammo--;

    const dx = Math.cos(p.yaw), dy = Math.sin(p.yaw);
    let best = Math.min(w.range, ...this.walls.map((b) => rayBox(p.x, p.y, dx, dy, b)));
    let target = null;
    // 客户端声称自己看到的是第 view 步的画面；只在允许范围内采信。
    const seen = Math.max(this.tickNo - this.maxRewind, Math.min(this.tickNo, view ?? this.tickNo));
    for (const q of this.players.values()) {
      if (q === p || q.hp <= 0) continue;
      const pos = q.history.find((h) => h.tick === seen);
      if (!pos) continue;
      const d = rayCircle(p.x, p.y, dx, dy, pos.x, pos.y, this.radius);
      if (d < best) { best = d; target = q; }
    }
    if (!target) return;
    target.hp = Math.max(0, target.hp - w.damage);
    this.onHit({ from: p.id, to: target.id, damage: w.damage, hp: target.hp, tick: this.tickNo });
  }
}

module.exports = { World };
