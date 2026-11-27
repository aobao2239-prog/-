// 生成游戏音效（16 位单声道 WAV），输出到 douyin-game/audio/
// 用法：node tools/gen-sounds.js
const fs = require('fs');
const path = require('path');

const RATE = 22050;
const out = path.join(__dirname, '..', 'douyin-game', 'audio');
fs.mkdirSync(out, { recursive: true });

const wave = {
  sine: p => Math.sin(p * 2 * Math.PI),
  triangle: p => 1 - 4 * Math.abs(Math.round(p - 0.25) - (p - 0.25)),
  square: p => (p % 1 < 0.5 ? 1 : -1),
  saw: p => 2 * (p % 1) - 1
};

function render(notes) {
  const dur = Math.max(...notes.map(n => (n.at || 0) + n.d));
  const len = Math.ceil(dur * RATE);
  const buf = new Float32Array(len);
  for (const n of notes) {
    const start = Math.floor((n.at || 0) * RATE);
    const count = Math.floor(n.d * RATE);
    let phase = 0;
    for (let i = 0; i < count && start + i < len; i++) {
      const t = i / RATE;
      const f = n.f + (n.slide || 0) * (t / n.d);
      phase += f / RATE;
      const env = Math.min(1, t / 0.004) * Math.exp(-t * (n.decay || 18));
      buf[start + i] += wave[n.type || 'sine'](phase) * env * (n.v || 0.5);
    }
  }
  return buf;
}

function writeWav(name, samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    data.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(path.join(out, name + '.wav'), Buffer.concat([h, data]));
}

// 连击音阶：C 大调五声音阶
const scale = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5];
scale.forEach((f, i) => writeWav('n' + i, render([{ f, d: 0.16, type: 'triangle', v: 0.45, decay: 22 }])));
writeWav('switch', render([{ f: 340, d: 0.06, type: 'square', v: 0.12, decay: 40, slide: 80 }]));
writeWav('start', render([
  { f: 659.25, d: 0.12, type: 'triangle', v: 0.4 },
  { f: 987.77, d: 0.2, type: 'triangle', v: 0.4, at: 0.08 }
]));
writeWav('combo', render([
  { f: 783.99, d: 0.14, type: 'triangle', v: 0.35 },
  { f: 1046.5, d: 0.14, type: 'triangle', v: 0.35, at: 0.07 },
  { f: 1318.5, d: 0.3, type: 'sine', v: 0.35, at: 0.14, decay: 10 }
]));
writeWav('die', render([{ f: 220, d: 0.5, type: 'saw', v: 0.35, decay: 7, slide: -150 }]));
console.log('音效已生成：' + out);
