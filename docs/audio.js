/**
 * 物理建模 Web Audio 音效引擎（无外部音频依赖，手机端秒响）
 * - 真实硬质树脂/象牙骰子互撞：超短瞬态冲击 + 多组高 Q 非谐振共振峰（2.4k/4.1k/6.3kHz）
 * - 真实皮质色盅内壁闷弹：低中频空腔阻尼共振（240-480Hz）
 * - 真实 5 颗骰子摇动节奏：每次甩腕形成 3-5 次密集微撞击簇 + 落桌弹跳衰减尾音
 */
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.whiteBuffer = null;
    this.impulseBuffer = null;
  }

  unlock() {
    if (!this.enabled) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this._buildBuffers(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (this.enabled) this.unlock();
  }

  _buildBuffers(ctx) {
    // 1. 0.25s 白噪声缓冲（用于皮革摩擦、盅壁闷声）
    const wLen = Math.floor(ctx.sampleRate * 0.25);
    this.whiteBuffer = ctx.createBuffer(1, wLen, ctx.sampleRate);
    const wData = this.whiteBuffer.getChannelData(0);
    for (let i = 0; i < wLen; i++) {
      wData[i] = Math.random() * 2 - 1;
    }

    // 2. 12ms 指数衰减硬质瞬态冲击缓冲（模拟硬质树脂骰子碰撞瞬间）
    const iLen = Math.floor(ctx.sampleRate * 0.012);
    this.impulseBuffer = ctx.createBuffer(1, iLen, ctx.sampleRate);
    const iData = this.impulseBuffer.getChannelData(0);
    for (let i = 0; i < iLen; i++) {
      const env = Math.exp(-i / (ctx.sampleRate * 0.0018));
      iData[i] = (Math.random() * 2 - 1) * env;
    }
  }

  /**
   * 一次真实硬质骰子互撞声（树脂/象牙清脆 "咔哒" 瞬态，无电子滑音感）
   */
  _playDieClick(intensity = 0.8, delay = 0) {
    if (!this.enabled || !this.ctx || !this.impulseBuffer) return;
    const now = this.ctx.currentTime + delay;
    const amp = Math.max(0.15, Math.min(1, intensity));

    // 两到三个高 Q 非谐振共振峰，模拟硬塑料/象牙骰子的真实泛音结构
    const modes = [
      { freq: 2350 + Math.random() * 650, q: 9.5, gain: 0.42 },
      { freq: 4100 + Math.random() * 950, q: 11.0, gain: 0.34 },
      { freq: 6400 + Math.random() * 1400, q: 7.5, gain: 0.2 }
    ];

    modes.forEach((m) => {
      const src = this.ctx.createBufferSource();
      src.buffer = this.impulseBuffer;

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(m.freq, now);
      bp.Q.setValueAtTime(m.q, now);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(m.gain * amp, now);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.022);

      src.connect(bp);
      bp.connect(g);
      g.connect(this.ctx.destination);
      src.start(now);
      src.stop(now + 0.024);
    });
  }

  /**
   * 骰子撞击皮质色盅内壁的空腔闷响
   */
  _playLeatherWallHit(intensity = 0.7, delay = 0) {
    if (!this.enabled || !this.ctx || !this.whiteBuffer) return;
    const now = this.ctx.currentTime + delay;
    const amp = Math.max(0.15, Math.min(1, intensity));

    // 皮壁低中频空腔滤波噪声
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(320 + Math.random() * 160, now);
    bp.Q.setValueAtTime(2.1, now);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.28 * amp, now + 0.003);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.042);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.ctx.destination);
    src.start(now);
    src.stop(now + 0.046);
  }

  /**
   * 晃动手机时的单次实时触发：一小簇 2-3 颗骰子互撞 + 皮质盅壁共鸣
   */
  playDiceClack(intensity = 0.8, delay = 0) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx) return;

    this._playLeatherWallHit(intensity * 0.85, delay);
    const subHits = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < subHits; i++) {
      const jitter = delay + i * (0.011 + Math.random() * 0.014);
      this._playDieClick(intensity * (0.7 + Math.random() * 0.3), jitter);
    }
  }

  /**
   * 完整摇骰子：4 次甩腕撞击簇 + 扣桌闷响 + 桌面上 5 颗骰子最后弹跳落定尾音
   */
  playShakeSequence() {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx) return;

    // 4 次来回甩腕（每次甩到盅顶/盅壁产生一簇 3-4 颗骰子撞击）
    const strokeOffsets = [0.0, 0.135, 0.275, 0.415];
    strokeOffsets.forEach((base, sIdx) => {
      const strokeAmp = sIdx === 3 ? 0.78 : 0.92;
      this._playLeatherWallHit(strokeAmp, base);
      const count = 3 + (sIdx % 2);
      for (let i = 0; i < count; i++) {
        const dt = base + 0.006 + i * (0.012 + Math.random() * 0.012);
        this._playDieClick(strokeAmp * (0.65 + Math.random() * 0.35), dt);
      }
    });

    // 0.54s 色盅重重扣在绒布桌上
    this.playTableThud(0.54);

    // 0.56s - 0.68s 盅内骰子最后弹跳静止（越跳越轻、间隔拉长）
    this._playDieClick(0.55, 0.565);
    this._playDieClick(0.38, 0.595);
    this._playDieClick(0.24, 0.635);
    this._playDieClick(0.14, 0.68);
  }

  /**
   * 皮质色盅扣在绒布木桌上的厚重闷响
   */
  playTableThud(delay = 0) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx) return;
    const now = this.ctx.currentTime + delay;

    // 低频木桌共鸣
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(118, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.095);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.34, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);

    // 绒布/皮边触桌瞬间短噪声
    if (this.whiteBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.whiteBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(520, now);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, now);
      ng.gain.linearRampToValueAtTime(0.18, now + 0.004);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      n.connect(lp);
      lp.connect(ng);
      ng.connect(this.ctx.destination);
      n.start(now);
      n.stop(now + 0.055);
    }
  }

  /**
   * 掀起色盅时的轻微皮革摩擦气流声
   */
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
    gain.gain.linearRampToValueAtTime(0.08, now + 0.03);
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
    this._playDieClick(0.4, 0.05);
    const notes = isPositive ? [523.25, 659.25, 783.99] : [392.0, 349.23, 293.66];
    notes.forEach((freq, i) => {
      const now = this.ctx.currentTime + 0.08 + i * 0.085;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.12, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.28);
    });
  }
}

export const soundEngine = new SoundEngine();
