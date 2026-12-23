'use strict';
const { deriveKey, Sealer, Opener, answerChallenge } = require('./protocol');

/** blob 是客户端自身文件的内容，必须和服务器保存的版本逐字节一致。 */
class HeartbeatClient {
  constructor({ sessionId, sessionKey, blob, send, onGame = () => {}, onClose = () => {} }) {
    const key = Buffer.from(sessionKey, 'hex');
    this.out = new Sealer(deriveKey(key, sessionId, 'c2s'));
    this.in = new Opener(deriveKey(key, sessionId, 's2c'));
    Object.assign(this, { blob, send, onGame, onClose, closed: false });
  }

  sendGame(data) { if (!this.closed) this.send(this.out.seal('game', data)); }

  receive(raw) {
    if (this.closed) return;
    const m = this.in.open(raw);
    if (m.error) { this.closed = true; return this.onClose(m.error); }
    if (m.type === 'game') return this.onGame(m.data);
    if (m.type === 'challenge') {
      this.send(this.out.seal('answer',
        { nonce: m.data.nonce, digest: answerChallenge(this.blob, m.data) }));
    }
  }
}

module.exports = { HeartbeatClient };
