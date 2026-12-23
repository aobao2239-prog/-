'use strict';
// 两端共用：密钥派生、消息签名、严格递增的序号。
const crypto = require('node:crypto');

const deriveKey = (sessionKey, sessionId, direction) =>
  Buffer.from(crypto.hkdfSync('sha256', sessionKey, sessionId, `heartbeat-v1:${direction}`, 32));

const mac = (key, seq, type, body) =>
  crypto.createHmac('sha256', key).update(JSON.stringify([seq, type, body])).digest();

/** 单向发送：每条消息带序号和签名。body 以字符串形式签名，避免两端 JSON 格式差异。 */
class Sealer {
  constructor(key) { this.key = key; this.seq = 0; }
  seal(type, data) {
    const seq = ++this.seq;
    const body = JSON.stringify(data);
    return JSON.stringify({ seq, type, body, mac: mac(this.key, seq, type, body).toString('hex') });
  }
}

/** 单向接收：先验签名，再要求序号恰好 +1。要求底层可靠有序（TCP / WebSocket）。 */
class Opener {
  constructor(key) { this.key = key; this.seq = 0; }
  open(raw) {
    let m, data;
    try { m = JSON.parse(raw); } catch { return { error: 'malformed' }; }
    if (!m || !Number.isSafeInteger(m.seq) || typeof m.type !== 'string' ||
        typeof m.body !== 'string' || typeof m.mac !== 'string') return { error: 'malformed' };
    const got = Buffer.from(m.mac, 'hex');
    const want = mac(this.key, m.seq, m.type, m.body);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return { error: 'bad_mac' };
    if (m.seq <= this.seq) return { error: 'replay' };
    if (m.seq !== this.seq + 1) return { error: 'gap' };
    this.seq = m.seq;
    try { data = JSON.parse(m.body); } catch { return { error: 'malformed' }; }
    return { type: m.type, data };
  }
}

/** 对随机抽查的文件片段计算摘要；nonce 每次不同，旧答案不能复用。 */
function answerChallenge(blob, { nonce, ranges }) {
  const h = crypto.createHmac('sha256', Buffer.from(nonce, 'hex'));
  for (const [offset, length] of ranges) h.update(blob.subarray(offset, offset + length));
  return h.digest('hex');
}

module.exports = { deriveKey, Sealer, Opener, answerChallenge };
