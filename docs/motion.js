/**
 * 手机重力感应 + 陀螺仪（DeviceMotionEvent + DeviceOrientationEvent）管理器
 * - 兼容 iOS 13+ 必须在用户点击手势内请求权限的策略（需 HTTPS，Render 自动提供）
 * - 实时输出三轴倾斜向量 (tx, ty) 驱动色盅 3D 透视、阴影偏移与骰子重力微滑
 * - 支持「抬起手机倾斜偷看」与「晃动手机摇骰子 + 实时碰撞音效」
 */
export class GravitySensor {
  constructor({ onShakeTick, onShakeCommit, onTilt, onTiltPeek }) {
    this.onShakeTick = onShakeTick;
    this.onShakeCommit = onShakeCommit;
    this.onTilt = onTilt;
    this.onTiltPeek = onTiltPeek;

    this.enabled = false;
    this.listening = false;
    this.lastAcc = { x: 0, y: 0, z: 0 };
    this.lastTickTime = 0;
    this.shakeBurstCount = 0;
    this.commitTimer = null;
    this.cooldownUntil = 0;

    this.baseBeta = null;
    this.smoothX = 0;
    this.smoothY = 0;
    this.isTiltPeeking = false;

    this._handleMotion = this._handleMotion.bind(this);
    this._handleOrientation = this._handleOrientation.bind(this);
  }

  static isSupported() {
    return (
      typeof window !== 'undefined' &&
      ('DeviceMotionEvent' in window || 'DeviceOrientationEvent' in window)
    );
  }

  async enable() {
    if (!GravitySensor.isSupported()) {
      return { ok: false, reason: '当前浏览器不支持重力感应，已自动启用触控与鼠标 3D 交互' };
    }

    try {
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        const res = await DeviceMotionEvent.requestPermission();
        if (res !== 'granted') {
          return { ok: false, reason: '未授予动作传感器权限，可直接点击色盅摇骰' };
        }
      }
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') {
          return { ok: false, reason: '未授予方向传感器权限，仅支持点击摇骰' };
        }
      }
    } catch (_err) {
      return { ok: false, reason: 'iOS 需在 HTTPS 网页（如部署到 Render 后）通过点击授权重力感应' };
    }

    this.enabled = true;
    this.baseBeta = null;
    if (!this.listening) {
      window.addEventListener('devicemotion', this._handleMotion, { passive: true });
      window.addEventListener('deviceorientation', this._handleOrientation, { passive: true });
      this.listening = true;
    }
    return { ok: true };
  }

  disable() {
    this.enabled = false;
    if (this.listening) {
      window.removeEventListener('devicemotion', this._handleMotion);
      window.removeEventListener('deviceorientation', this._handleOrientation);
      this.listening = false;
    }
    if (this.commitTimer) {
      clearTimeout(this.commitTimer);
      this.commitTimer = null;
    }
    this.isTiltPeeking = false;
    this.onTilt?.(0, 0);
    this.onTiltPeek?.(false);
  }

  _handleOrientation(event) {
    if (!this.enabled) return;
    const { beta, gamma } = event;
    if (beta === null || gamma === null) return;

    if (this.baseBeta === null) {
      // 以开启时的自然握持角度为基准（限制在合理区间）
      this.baseBeta = Math.max(15, Math.min(60, beta));
    }

    const rawX = Math.max(-1, Math.min(1, gamma / 32));
    const rawY = Math.max(-1, Math.min(1, (beta - this.baseBeta) / 32));

    // 低通滤波让 3D 倾斜丝滑无抖动
    this.smoothX += (rawX - this.smoothX) * 0.22;
    this.smoothY += (rawY - this.smoothY) * 0.22;
    this.onTilt?.(this.smoothX, this.smoothY);

    // 倾斜立起手机（面向自己 > 68°）自动掀开偷看，放平（< 54°）自动盖回
    if (!this.isTiltPeeking && beta > 68 && beta < 120) {
      this.isTiltPeeking = true;
      this.onTiltPeek?.(true);
    } else if (this.isTiltPeeking && beta < 54) {
      this.isTiltPeeking = false;
      this.onTiltPeek?.(false);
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
    if (delta > 15) {
      if (now - this.lastTickTime > 90) {
        this.lastTickTime = now;
        this.shakeBurstCount += 1;
        const intensity = Math.min(1, delta / 34);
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

// 兼容旧导入名
export const ShakeDetector = GravitySensor;
