'use strict';
const crypto = require('node:crypto');
const { deriveKey, Sealer, Opener, answerChallenge } = require('./protocol');

const DEFAULTS = {
  intervalMs: 10_000, // 两次质询的平均间隔（实际 ±30% 随机）
  timeoutMs: 5_000,   // 单次应答时限
  maxMisses: 3,       // 连续缺失几次才断开
  ranges: 4,          // 每次抽查几段文件
  rangeBytes: 4096,
};

/**
 * 一个玩家连接对应一个实例。
 *   send(raw)      把字符串发给该玩家
 *   onGame(data)   通过签名和序号检查的游戏操作；内容合不合规则仍须由游戏服务器判定
 *   onReport(r)    { kind, detail }，记入可疑分，不要据此直接封号
 *   onClose(why)   要求关闭连接
 *   blob           该版本客户端文件的原始内容（Buffer），服务器自己保存
 */
class HeartbeatServer {
  constructor({ send, blob, onGame = () => {}, onReport = () => {}, onClose = () => {},
                now = Date.now, ...options }) {
    if (!Buffer.isBuffer(blob) || blob.length === 0) throw new Error('blob 必须是非空 Buffer');
    Object.assign(this, DEFAULTS, options, { send, blob, onGame, onReport, onClose, now });
    this.sessionId = crypto.randomUUID();
    this.sessionKey = crypto.randomBytes(32);
    this.out = new Sealer(deriveKey(this.sessionKey, this.sessionId, 's2c'));
    this.in = new Opener(deriveKey(this.sessionKey, this.sessionId, 'c2s'));
    this.pending = null;
    this.misses = 0;
    this.closed = false;
    this.nextAt = now();
  }

  /** 登录成功后，只能经 TLS（https / wss）发给客户端一次。 */
  credentials() {
    return { sessionId: this.sessionId, sessionKey: this.sessionKey.toString('hex') };
  }

  sendGame(data) { if (!this.closed) this.send(this.out.seal('game', data)); }

  /** 由服务器主循环定期调用，例如每 250 毫秒一次。 */
  tick() {
    if (this.closed) return;
    this.#expire();
    if (!this.closed && !this.pending && this.now() >= this.nextAt) this.#challenge();
  }

  receive(raw) {
    if (this.closed) return;
    const m = this.in.open(raw);
    if (m.error) return this.#close(m.error);
    if (m.type === 'game') return this.onGame(m.data);
    if (m.type === 'answer') return this.#answer(m.data);
    this.#close('unknown_type');
  }

  #challenge() {
    const length = Math.min(this.rangeBytes, this.blob.length);
    const ranges = Array.from({ length: this.ranges }, () =>
      [crypto.randomInt(this.blob.length - length + 1), length]);
    const c = { nonce: crypto.randomBytes(32).toString('hex'), ranges };
    this.pending = { nonce: c.nonce, expected: answerChallenge(this.blob, c),
                     deadline: this.now() + this.timeoutMs };
    this.send(this.out.seal('challenge', c));
  }

  #expire() {
    if (!this.pending || this.now() <= this.pending.deadline) return;
    this.pending = null;
    this.misses++;
    this.nextAt = this.now(); // 缺失后立刻重试
    if (this.misses >= this.maxMisses) this.#close('heartbeat_lost');
  }

  #answer(data) {
    this.#expire(); // 迟到的答案不依赖 tick 的时机，一律算缺失
    if (this.closed || !this.pending || data?.nonce !== this.pending.nonce) return;
    const ok = data.digest === this.pending.expected;
    this.pending = null;
    this.misses = 0;
    this.nextAt = this.now() + this.intervalMs * (0.7 + crypto.randomInt(601) / 1000);
    if (!ok) this.onReport({ kind: 'integrity_mismatch', detail: '客户端文件与服务器版本不一致' });
  }

  #close(why) {
    this.closed = true;
    this.pending = null;
    this.onReport({ kind: 'closed', detail: why });
    this.onClose(why);
  }
}

module.exports = { HeartbeatServer };
