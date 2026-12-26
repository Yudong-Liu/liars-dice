/**
 * 手机晃动传感器（DeviceMotionEvent）管理器
 * - 兼容 iOS 13+ 必须由用户手势触发 requestPermission() 的安全策略
 * - 实时检测晃动加速度，边摇边触发清脆骰子声与色盅晃动，停稳后自动提交摇骰结果
 */
export class ShakeDetector {
  constructor({ onShakeTick, onShakeCommit }) {
    this.onShakeTick = onShakeTick;
    this.onShakeCommit = onShakeCommit;
    this.enabled = false;
    this.listening = false;
    this.lastAcc = { x: 0, y: 0, z: 0 };
    this.lastTickTime = 0;
    this.shakeBurstCount = 0;
    this.commitTimer = null;
    this.cooldownUntil = 0;

    this._handleMotion = this._handleMotion.bind(this);
  }

  static isSupported() {
    return typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
  }

  async enable() {
    if (!ShakeDetector.isSupported()) {
      return { ok: false, reason: '当前浏览器不支持重力感应，可直接点击色盅摇骰' };
    }

    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      try {
        const res = await DeviceMotionEvent.requestPermission();
        if (res !== 'granted') {
          return { ok: false, reason: '未授予动作传感器权限，可直接点击色盅摇骰' };
        }
      } catch (_err) {
        return { ok: false, reason: 'iOS 需在 HTTPS 环境下通过点击授权摇一摇' };
      }
    }

    this.enabled = true;
    if (!this.listening) {
      window.addEventListener('devicemotion', this._handleMotion, { passive: true });
      this.listening = true;
    }
    return { ok: true };
  }

  disable() {
    this.enabled = false;
    if (this.listening) {
      window.removeEventListener('devicemotion', this._handleMotion);
      this.listening = false;
    }
    if (this.commitTimer) {
      clearTimeout(this.commitTimer);
      this.commitTimer = null;
    }
  }

  _handleMotion(event) {
    if (!this.enabled) return;
    const now = Date.now();
    if (now < this.cooldownUntil) return;

    const acc = event.accelerationIncludingGravity || event.acceleration;
    if (!acc || acc.x === null) return;

    const dx = Math.abs(acc.x - this.lastAcc.x);
    const dy = Math.abs(acc.y - this.lastAcc.y);
    const dz = Math.abs(acc.z - this.lastAcc.z);
    this.lastAcc = { x: acc.x, y: acc.y, z: acc.z };

    const delta = dx + dy + dz;
    if (delta > 16) {
      if (now - this.lastTickTime > 95) {
        this.lastTickTime = now;
        this.shakeBurstCount += 1;
        const intensity = Math.min(1, delta / 35);
        this.onShakeTick?.(intensity);

        if (navigator.vibrate) {
          navigator.vibrate(18);
        }

        if (this.commitTimer) clearTimeout(this.commitTimer);
        this.commitTimer = setTimeout(() => {
          if (this.shakeBurstCount >= 2) {
            this.cooldownUntil = Date.now() + 900;
            this.onShakeCommit?.();
          }
          this.shakeBurstCount = 0;
        }, 320);
      }
    }
  }
}
