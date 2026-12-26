/**
 * 真实录音采样 Web Audio 音效引擎（使用 CC0 真实骰子摇盅与落桌 WAV 录音）
 * - ./sounds/dice-shake.wav: 真实色盅摇骰子录音
 * - ./sounds/dice-throw-1.wav / dice-throw-2.wav: 真实骰子落桌滚动录音
 * - 手机晃动时实时切片播放真实摇盅录音；点击摇骰播放完整摇盅 + 落桌尾音
 */
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.buffers = {
      shake: null,
      throw1: null,
      throw2: null
    };
    this.loadingPromise = null;
    this.whiteBuffer = null;
  }

  unlock() {
    if (!this.enabled) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this._buildWhiteNoise(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this._preloadSamples();
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (this.enabled) this.unlock();
  }

  _buildWhiteNoise(ctx) {
    const len = Math.floor(ctx.sampleRate * 0.2);
    this.whiteBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.whiteBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  _preloadSamples() {
    if (this.loadingPromise || !this.ctx) return;
    const files = [
      ['shake', './sounds/dice-shake.wav'],
      ['throw1', './sounds/dice-throw-1.wav'],
      ['throw2', './sounds/dice-throw-2.wav']
    ];
    this.loadingPromise = Promise.all(
      files.map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          this.buffers[key] = await this.ctx.decodeAudioData(arr);
        } catch {
          // 加载失败时静默回退
        }
      })
    );
  }

  _playBuffer(buffer, { delay = 0, volume = 1, rate = 1, offset = 0, duration } = {}) {
    if (!this.enabled || !this.ctx || !buffer) return false;
    const now = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.setValueAtTime(rate, now);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0.01, volume), now);

    src.connect(gain);
    gain.connect(this.ctx.destination);

    if (duration && offset + duration < buffer.duration) {
      // 短片段末尾柔和淡出，避免硬切爆音
      gain.gain.setValueAtTime(Math.max(0.01, volume), now + Math.max(0.02, duration - 0.03));
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      src.start(now, offset, duration);
    } else {
      src.start(now, offset);
    }
    return true;
  }

  /**
   * 手机实时晃动时触发：从真实摇盅录音中截取一段动态播放
   */
  playDiceClack(intensity = 0.85, delay = 0) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx) return;

    const amp = Math.max(0.25, Math.min(1, intensity));
    if (this.buffers.shake) {
      const maxOffset = Math.max(0, this.buffers.shake.duration - 0.24);
      const offset = Math.random() * maxOffset;
      this._playBuffer(this.buffers.shake, {
        delay,
        volume: 0.9 * amp,
        rate: 0.94 + Math.random() * 0.14,
        offset,
        duration: 0.22
      });
    } else if (this.buffers.throw1) {
      this._playBuffer(this.buffers.throw1, { delay, volume: 0.8 * amp });
    }
  }

  /**
   * 完整摇骰子：真实色盅摇动录音 + 落桌滚动尾音
   */
  async playShakeSequence() {
    if (!this.enabled) return;
    this.unlock();
    if (this.loadingPromise) {
      try {
        await Promise.race([
          this.loadingPromise,
          new Promise((r) => setTimeout(r, 250))
        ]);
      } catch {}
    }

    if (this.buffers.shake) {
      const rate = 0.95 + Math.random() * 0.1;
      this._playBuffer(this.buffers.shake, { delay: 0, volume: 0.95, rate });
      const throwBuf = Math.random() < 0.5 ? this.buffers.throw1 : this.buffers.throw2;
      if (throwBuf) {
        const settleAt = Math.min(0.48, Math.max(0.28, this.buffers.shake.duration / rate - 0.15));
        this._playBuffer(throwBuf, {
          delay: settleAt,
          volume: 0.72,
          rate: 0.96 + Math.random() * 0.08
        });
      }
      this.playTableThud(0.56);
    } else if (this.buffers.throw1) {
      this._playBuffer(this.buffers.throw1, { delay: 0, volume: 0.9 });
      this.playTableThud(0.45);
    }
  }

  /**
   * 皮质色盅扣在绒布木桌上的厚重闷响
   */
  playTableThud(delay = 0) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx) return;
    const now = this.ctx.currentTime + delay;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.095);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.26, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  playCupLift() {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.whiteBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(380, now);
    filter.frequency.exponentialRampToValueAtTime(980, now + 0.12);
    filter.Q.setValueAtTime(1.4, now);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.07, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now);
    src.stop(now + 0.15);
  }

  playBid() {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now);
    osc.frequency.setValueAtTime(880, now + 0.055);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.1, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  playReveal(isPositive = true) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx) return;

    this.playCupLift();
    if (this.buffers.throw2) {
      this._playBuffer(this.buffers.throw2, { delay: 0.04, volume: 0.55 });
    }
    const notes = isPositive ? [523.25, 659.25, 783.99] : [392.0, 349.23, 293.66];
    notes.forEach((freq, i) => {
      const now = this.ctx.currentTime + 0.08 + i * 0.085;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.28);
    });
  }
}

export const soundEngine = new SoundEngine();
