import { soundEngine } from './audio.js?v=3';
import { ShakeDetector } from './motion.js?v=3';
import { P2PTransport } from './p2p.js?v=3';

// ===== 工具函数 =====
function getOrCreatePlayerId() {
  let id = sessionStorage.getItem('liars_dice_pid');
  if (!id) {
    id = 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    sessionStorage.setItem('liars_dice_pid', id);
  }
  return id;
}

// 3x3 网格的骰子点数坐标（1-9）
const PIP_LAYOUTS = {
  1: [5],
  2: [3, 7],
  3: [3, 5, 7],
  4: [1, 3, 7, 9],
  5: [1, 3, 5, 7, 9],
  6: [1, 3, 4, 6, 7, 9]
};

function createDieElement(value, { small = false, matched = false, dimmed = false, isWild = false, tilt = 0 } = {}) {
  const el = document.createElement('div');
  el.className = `die${small ? ' sm' : ''}${matched ? ' matched' : ''}${dimmed ? ' dimmed' : ''}`;
  if (tilt) el.style.setProperty('--die-rot', `${tilt}deg`);
  el.setAttribute('aria-label', `${value}点`);

  const positions = PIP_LAYOUTS[value] || [];
  const isRed = value === 1 || value === 4;

  for (let cell = 1; cell <= 9; cell++) {
    if (positions.includes(cell)) {
      const pip = document.createElement('span');
      pip.className = `pip${isRed ? ' red' : ''}${value === 1 ? ' big' : ''}`;
      el.appendChild(pip);
    } else {
      const spacer = document.createElement('span');
      el.appendChild(spacer);
    }
  }

  if (isWild) {
    const tag = document.createElement('span');
    tag.className = 'die-wild-tag';
    tag.textContent = '飞';
    el.appendChild(tag);
  }

  return el;
}

function showToast(message, isError = false) {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast${isError ? ' error' : ''}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.25s ease';
    setTimeout(() => toast.remove(), 260);
  }, 2400);
}

// 客户端本地镜像叫点校验（用于即时按钮提示）
function getFaceRank(face, isZhai) {
  return isZhai && face === 1 ? 7 : face;
}

function checkBidClient(currentBid, qty, face, isZhai, playerCount) {
  const maxDice = playerCount * 5;
  const effectiveZhai = face === 1 ? true : isZhai;
  if (qty < 2 || qty > maxDice) {
    return { valid: false, reason: `数量需在 2–${maxDice} 之间` };
  }
  if (!currentBid) {
    return { valid: true, reason: `首叫：${qty} 个 ${face}（${effectiveZhai ? '斋' : '飞'}）` };
  }

  const { quantity: curQty, face: curFace, isZhai: curZhai } = currentBid;
  if (!curZhai) {
    if (!effectiveZhai) {
      if (qty > curQty || (qty === curQty && getFaceRank(face, false) > getFaceRank(curFace, false))) {
        return { valid: true, reason: `叫点：${qty} 个 ${face}（飞 · 1点万能）` };
      }
      return { valid: false, reason: `继续叫飞需数量 > ${curQty}，或同数量点数 > ${curFace}` };
    } else {
      if (qty >= curQty) {
        return { valid: true, reason: `转斋：${qty} 个 ${face}（斋 · 1点失效）` };
      }
      return { valid: false, reason: `从飞转斋，数量至少需要 ${curQty} 个` };
    }
  } else {
    if (effectiveZhai) {
      if (qty > curQty || (qty === curQty && getFaceRank(face, true) > getFaceRank(curFace, true))) {
        return { valid: true, reason: `继续叫斋：${qty} 个 ${face}（斋）` };
      }
      return { valid: false, reason: `继续叫斋需数量 > ${curQty}，或同数量点数更大（1点最大）` };
    } else {
      const minRevert = curQty + 2;
      if (qty >= minRevert) {
        return { valid: true, reason: `斋变回飞：${qty} 个 ${face}（飞 · 1点万能）` };
      }
      return { valid: false, reason: `叫斋后变回非斋（飞），数量需至少 +2（≥ ${minRevert} 个）` };
    }
  }
}

// ===== 应用状态 =====
const socket = new P2PTransport();
const state = {
  playerId: getOrCreatePlayerId(),
  room: null,
  selectedCreateMode: 'turn',
  bidQty: 3,
  bidFace: 4,
  bidIsZhai: false,
  isPeeking: false,
  isShakingAnim: false,
  motionEnabled: false,
  soundEnabled: true,
  // 纯电子色盅模式开盅点算器
  counterFace: null,
  counterIsZhai: false,
  // 单机本地色盅模式（免建房）
  soloMode: false,
  soloDice: [1, 2, 3, 4, 5],
  soloRolls: 0,
  soloOpened: false,
  // 摇完后偷看/开盅即自动锁定，防止拿动手机误触发重摇
  diceLocked: false
};

// ===== DOM 引用 =====
const screens = {
  home: document.getElementById('screen-home'),
  lobby: document.getElementById('screen-lobby'),
  game: document.getElementById('screen-game')
};

const inputNickname = document.getElementById('input-nickname');
const inputRoomCode = document.getElementById('input-room-code');
const tabCreate = document.getElementById('tab-create');
const tabJoin = document.getElementById('tab-join');
const panelCreate = document.getElementById('panel-create');
const panelJoin = document.getElementById('panel-join');

const cupArena = document.getElementById('cup-arena');
const myDiceTray = document.getElementById('my-dice-tray');
const btnShakeDice = document.getElementById('btn-shake-dice');
const btnPeekCup = document.getElementById('btn-peek-cup');
const btnMotionToggle = document.getElementById('btn-motion-toggle');
const btnSoundToggle = document.getElementById('btn-sound-toggle');

// 恢复上次昵称 & 邀请链接里的房号
const savedNick = localStorage.getItem('liars_dice_nick');
if (savedNick) inputNickname.value = savedNick;

const urlRoom = new URLSearchParams(window.location.search).get('room');
if (urlRoom) {
  inputRoomCode.value = urlRoom.toUpperCase().slice(0, 4);
  switchHomeTab('join');
}

function showScreen(name) {
  Object.entries(screens).forEach(([key, el]) => {
    el.classList.toggle('active', key === name);
  });
}

function switchHomeTab(tab) {
  const isCreate = tab === 'create';
  tabCreate.classList.toggle('active', isCreate);
  tabJoin.classList.toggle('active', !isCreate);
  tabCreate.setAttribute('aria-selected', String(isCreate));
  tabJoin.setAttribute('aria-selected', String(!isCreate));
  panelCreate.classList.toggle('active', isCreate);
  panelJoin.classList.toggle('active', !isCreate);
}

tabCreate.addEventListener('click', () => switchHomeTab('create'));
tabJoin.addEventListener('click', () => switchHomeTab('join'));

document.querySelectorAll('.mode-option').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedCreateMode = btn.dataset.mode;
    document.querySelectorAll('.mode-option').forEach((b) => b.classList.toggle('active', b === btn));
  });
});

// 任意首次点击解锁 Web Audio
window.addEventListener(
  'pointerdown',
  () => {
    soundEngine.unlock();
  },
  { once: true }
);

// ===== 手机重力感应（倾斜 3D 透视 + 倾斜偷看 + 晃动摇骰） =====
let motionVisualTimer = null;
function applyGravityTilt(tx, ty) {
  cupArena.style.setProperty('--tilt-x', tx.toFixed(3));
  cupArena.style.setProperty('--tilt-y', ty.toFixed(3));
}

// 桌面端鼠标悬停模拟 3D 重力倾斜（未开启手机传感器时生效）
cupArena.addEventListener('pointermove', (e) => {
  if (state.motionEnabled || e.pointerType === 'touch') return;
  const rect = cupArena.getBoundingClientRect();
  const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
  applyGravityTilt(Math.max(-1, Math.min(1, nx)), Math.max(-1, Math.min(1, ny)));
});
cupArena.addEventListener('pointerleave', () => {
  if (!state.motionEnabled) applyGravityTilt(0, 0);
});

const shakeDetector = new ShakeDetector({
  onTilt(tx, ty) {
    applyGravityTilt(tx, ty);
  },
  onTiltPeek(shouldPeek) {
    if (state.isShakingAnim) return;
    if (state.soloMode) {
      if (!state.soloOpened) setPeeking(shouldPeek);
      return;
    }
    if (!state.room || state.room.phase === 'revealed') return;
    setPeeking(shouldPeek);
  },
  onShakeTick(intensity) {
    if (!canRollNow()) return;
    soundEngine.playDiceClack(intensity);
    cupArena.classList.add('shaking');
    setPeeking(false);
    clearTimeout(motionVisualTimer);
    motionVisualTimer = setTimeout(() => {
      cupArena.classList.remove('shaking');
    }, 360);
  },
  onShakeCommit() {
    if (!canRollNow()) return;
    soundEngine.playTableThud();
    commitRollToServer();
  }
});

btnMotionToggle.addEventListener('click', async () => {
  soundEngine.unlock();
  if (state.motionEnabled) {
    shakeDetector.disable();
    state.motionEnabled = false;
    btnMotionToggle.classList.remove('active');
    btnMotionToggle.textContent = '重力感应';
    showToast('已关闭重力感应');
    return;
  }

  const res = await shakeDetector.enable();
  if (res.ok) {
    state.motionEnabled = true;
    btnMotionToggle.classList.add('active');
    btnMotionToggle.textContent = '重力中';
    showToast('重力感应已开启！晃动摇骰 · 倾斜立体透视 · 立起自动偷看');
  } else {
    showToast(res.reason, true);
  }
});

btnSoundToggle.addEventListener('click', () => {
  state.soundEnabled = !state.soundEnabled;
  soundEngine.setEnabled(state.soundEnabled);
  btnSoundToggle.textContent = state.soundEnabled ? '音效开' : '已静音';
  btnSoundToggle.classList.toggle('active', state.soundEnabled);
});

// 规则弹窗
const modalRules = document.getElementById('modal-rules');
document.getElementById('btn-rules-modal').addEventListener('click', () => {
  modalRules.classList.remove('hidden');
});
document.getElementById('btn-close-rules').addEventListener('click', () => {
  modalRules.classList.add('hidden');
});
modalRules.addEventListener('click', (e) => {
  if (e.target === modalRules) modalRules.classList.add('hidden');
});

// ===== 建房 / 加入房间 =====
const btnCreateRoom = document.getElementById('btn-create-room');
const btnJoinRoom = document.getElementById('btn-join-room');

btnCreateRoom.addEventListener('click', () => {
  soundEngine.unlock();
  const name = inputNickname.value.trim();
  if (!name) {
    showToast('请先输入你的昵称', true);
    inputNickname.focus();
    return;
  }
  localStorage.setItem('liars_dice_nick', name);
  btnCreateRoom.disabled = true;
  btnCreateRoom.textContent = '创建中...';

  socket.emit(
    'create_room',
    { name, playerId: state.playerId, mode: state.selectedCreateMode },
    (res) => {
      btnCreateRoom.disabled = false;
      btnCreateRoom.textContent = '创建桌面';
      if (!res?.ok) return showToast(res?.error || '创建房间失败', true);
      updateUrlRoom(res.code);
      showToast(`房间 ${res.code} 已创建`);
    }
  );
});

btnJoinRoom.addEventListener('click', () => {
  soundEngine.unlock();
  const name = inputNickname.value.trim();
  const code = inputRoomCode.value.trim().toUpperCase();
  if (!name) {
    showToast('请先输入你的昵称', true);
    inputNickname.focus();
    return;
  }
  if (code.length !== 4) {
    showToast('请输入 4 位房间号', true);
    inputRoomCode.focus();
    return;
  }
  localStorage.setItem('liars_dice_nick', name);
  btnJoinRoom.disabled = true;
  btnJoinRoom.textContent = '连接中...';

  socket.emit('join_room', { code, name, playerId: state.playerId }, (res) => {
    btnJoinRoom.disabled = false;
    btnJoinRoom.textContent = '进入房间';
    if (!res?.ok) return showToast(res?.error || '加入房间失败', true);
    updateUrlRoom(res.code);
    showToast(`已进入房间 ${res.code}`);
  });
});

function updateUrlRoom(code) {
  const url = new URL(window.location.href);
  if (code) {
    url.searchParams.set('room', code);
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState({}, '', url.toString());
}

// 复制邀请链接（兼容 GitHub Pages 子路径）
document.getElementById('btn-copy-invite').addEventListener('click', async () => {
  if (!state.room) return;
  const base = `${window.location.origin}${window.location.pathname}`;
  const inviteUrl = `${base}?room=${state.room.code}`;
  const text = `来玩大话骰！房号：${state.room.code}，点击加入：${inviteUrl}`;
  try {
    await navigator.clipboard.writeText(text);
    showToast('邀请链接与房号已复制！');
  } catch {
    showToast(`房号：${state.room.code}（可手动分享当前网址）`);
  }
});

// 大厅房主切换模式
document.querySelectorAll('[data-switch-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    socket.emit('set_mode', { mode: btn.dataset.switchMode }, (res) => {
      if (!res?.ok) showToast(res?.error || '切换失败', true);
    });
  });
});

document.getElementById('btn-start-game').addEventListener('click', () => {
  soundEngine.unlock();
  socket.emit('start_game', {}, (res) => {
    if (!res?.ok) showToast(res?.error || '无法开始游戏', true);
  });
});

function rollLocal5Dice() {
  return Array.from({ length: 5 }, () => Math.floor(Math.random() * 6) + 1).sort((a, b) => a - b);
}

document.getElementById('btn-solo-local').addEventListener('click', () => {
  soundEngine.unlock();
  state.soloMode = true;
  state.soloDice = rollLocal5Dice();
  state.soloRolls = 0;
  state.soloOpened = false;
  state.diceLocked = false;
  setPeeking(false);
  cupArena.classList.remove('opened');
  renderAll();
  showToast('已进入单机色盅！晃动手机或点击色盅即可摇骰');
});

document.getElementById('btn-solo-open').addEventListener('click', () => {
  if (!state.soloMode) return;
  soundEngine.unlock();
  state.soloOpened = !state.soloOpened;
  setPeeking(false);
  cupArena.classList.toggle('opened', state.soloOpened);
  if (state.soloOpened) {
    if (state.soloRolls > 0) state.diceLocked = true;
    soundEngine.playReveal(true);
  } else {
    soundEngine.playTableThud();
  }
  renderSoloGame();
});

function leaveCurrentRoom() {
  state.diceLocked = false;
  if (state.soloMode) {
    state.soloMode = false;
    state.soloOpened = false;
    setPeeking(false);
    cupArena.classList.remove('opened');
    showScreen('home');
    return;
  }
  socket.emit('leave_room');
  state.room = null;
  updateUrlRoom(null);
  showScreen('home');
}

document.getElementById('btn-lobby-leave').addEventListener('click', leaveCurrentRoom);
document.getElementById('btn-game-leave').addEventListener('click', leaveCurrentRoom);

// ===== 色盅摇骰、自动锁定与按住偷看 =====
function canRollNow() {
  if (state.diceLocked) return false;
  if (state.soloMode) return true;
  if (!state.room) return false;
  if (state.room.mode === 'turn') return state.room.phase === 'rolling';
  if (state.room.mode === 'cup') return state.room.phase === 'cup_active';
  return false;
}

function lockDiceAfterViewing() {
  if (state.diceLocked) return;
  const hasRolled = state.soloMode
    ? state.soloRolls > 0
    : Boolean(getMe()?.hasRolled && state.room && state.room.phase !== 'revealed');
  if (!hasRolled) return;

  state.diceLocked = true;
  showToast('🔒 点数已锁定（防误摇），继续摇请点「解锁重摇」');
  renderAll();
}

function triggerManualShake() {
  if (!canRollNow() || state.isShakingAnim) return;
  soundEngine.unlock();
  setPeeking(false);
  if (state.soloMode && state.soloOpened) {
    state.soloOpened = false;
    cupArena.classList.remove('opened');
  }
  state.isShakingAnim = true;
  cupArena.classList.add('shaking');
  soundEngine.playShakeSequence();
  if (navigator.vibrate) navigator.vibrate([30, 40, 30, 40, 50]);

  setTimeout(() => {
    cupArena.classList.remove('shaking');
    state.isShakingAnim = false;
    commitRollToServer();
  }, 660);
}

function commitRollToServer() {
  if (state.soloMode) {
    state.soloDice = rollLocal5Dice();
    state.soloRolls += 1;
    state.soloOpened = false;
    cupArena.classList.remove('opened');
    renderSoloGame();
    return;
  }
  socket.emit('roll_dice', {}, (res) => {
    if (!res?.ok && res?.error) {
      showToast(res.error, true);
    }
  });
}

function setPeeking(flag) {
  if (flag === state.isPeeking) return;
  state.isPeeking = flag;
  cupArena.classList.toggle('peeking', flag);
  if (flag) {
    soundEngine.playCupLift();
    // 摇完后只要掀开偷看，立即锁定点数防止晃动误刷
    lockDiceAfterViewing();
  }
}

btnShakeDice.addEventListener('click', () => {
  soundEngine.unlock();
  if (state.diceLocked) {
    state.diceLocked = false;
    if (state.soloMode && state.soloOpened) {
      state.soloOpened = false;
      cupArena.classList.remove('opened');
    }
    renderAll();
    if (state.motionEnabled) {
      showToast('🔓 已解锁！现在晃动手机或再点「摇骰子」重新摇');
    } else {
      triggerManualShake();
    }
    return;
  }
  triggerManualShake();
});

// 彻底阻止 iOS Safari 长按选中文本或弹出放大镜/系统菜单
document.addEventListener('selectstart', (e) => {
  if (!e.target?.closest?.('input, textarea')) {
    e.preventDefault();
  }
});
cupArena.addEventListener('contextmenu', (e) => e.preventDefault());
btnPeekCup.addEventListener('contextmenu', (e) => e.preventDefault());
btnShakeDice.addEventListener('contextmenu', (e) => e.preventDefault());

function handlePeekStart(e) {
  e.preventDefault();
  soundEngine.unlock();
  if (state.soloMode && state.soloOpened) return;
  setPeeking(true);
}

function handleCupStart(e) {
  e.preventDefault();
  soundEngine.unlock();
  if (state.soloMode) {
    if (state.soloOpened) return;
    if (state.soloRolls === 0) {
      triggerManualShake();
    } else {
      setPeeking(true);
    }
    return;
  }
  const me = getMe();
  if (canRollNow() && me && !me.hasRolled) {
    triggerManualShake();
    return;
  }
  setPeeking(true);
}

// 按住偷看（同时监听 touchstart passive:false 与 pointerdown，彻底屏蔽 iOS 选字）
btnPeekCup.addEventListener('touchstart', handlePeekStart, { passive: false });
btnPeekCup.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') handlePeekStart(e);
});
window.addEventListener('touchend', () => setPeeking(false));
window.addEventListener('touchcancel', () => setPeeking(false));
window.addEventListener('pointerup', () => setPeeking(false));
window.addEventListener('pointercancel', () => setPeeking(false));

// 在色盅本身：如果还没摇过，轻点摇骰子；摇过后按住即可偷看
cupArena.addEventListener('touchstart', handleCupStart, { passive: false });
cupArena.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') handleCupStart(e);
});

document.getElementById('btn-force-bid').addEventListener('click', () => {
  socket.emit('force_start_bidding', {}, (res) => {
    if (!res?.ok) showToast(res?.error || '操作失败', true);
  });
});

// ===== 叫点控制器（回合模式） =====
const bidQtyVal = document.getElementById('bid-qty-val');
const btnModeFei = document.getElementById('btn-mode-fei');
const btnModeZhai = document.getElementById('btn-mode-zhai');
const facePicker = document.getElementById('face-picker');
const bidHintLine = document.getElementById('bid-hint-line');
const btnPlaceBid = document.getElementById('btn-place-bid');
const btnChallenge = document.getElementById('btn-challenge');

function initFacePicker() {
  facePicker.innerHTML = '';
  for (let face = 1; face <= 6; face++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'face-btn';
    btn.dataset.face = String(face);
    btn.appendChild(createDieElement(face, { small: true }));
    btn.addEventListener('click', () => {
      state.bidFace = face;
      if (face === 1) {
        state.bidIsZhai = true;
      }
      renderBidControls();
    });
    facePicker.appendChild(btn);
  }
}
initFacePicker();

document.getElementById('btn-qty-minus').addEventListener('click', () => {
  state.bidQty = Math.max(2, state.bidQty - 1);
  renderBidControls();
});

document.getElementById('btn-qty-plus').addEventListener('click', () => {
  const maxDice = (state.room?.players.length || 6) * 5;
  state.bidQty = Math.min(maxDice, state.bidQty + 1);
  renderBidControls();
});

btnModeFei.addEventListener('click', () => {
  state.bidIsZhai = false;
  if (state.bidFace === 1) state.bidFace = 2;
  // 若当前处于斋，自动把数量跳到 curQty + 2 方便操作
  if (state.room?.currentBid?.isZhai) {
    const minRevert = state.room.currentBid.quantity + 2;
    if (state.bidQty < minRevert) state.bidQty = minRevert;
  }
  renderBidControls();
});

btnModeZhai.addEventListener('click', () => {
  state.bidIsZhai = true;
  renderBidControls();
});

btnPlaceBid.addEventListener('click', () => {
  soundEngine.unlock();
  socket.emit(
    'place_bid',
    {
      quantity: state.bidQty,
      face: state.bidFace,
      isZhai: state.bidFace === 1 ? true : state.bidIsZhai
    },
    (res) => {
      if (!res?.ok) showToast(res?.error || '叫点不合法', true);
    }
  );
});

btnChallenge.addEventListener('click', () => {
  soundEngine.unlock();
  socket.emit('challenge', {}, (res) => {
    if (!res?.ok) showToast(res?.error || '当前无法开盅', true);
  });
});

// 纯电子色盅模式：全员开盅
document.getElementById('btn-cup-reveal-all').addEventListener('click', () => {
  soundEngine.unlock();
  socket.emit('cup_reveal_all', {}, (res) => {
    if (!res?.ok) showToast(res?.error || '无法开盅', true);
  });
});

document.getElementById('btn-next-round').addEventListener('click', () => {
  soundEngine.unlock();
  state.counterFace = null;
  state.counterIsZhai = false;
  socket.emit('next_round', {}, (res) => {
    if (!res?.ok) showToast(res?.error || '无法开启下一局', true);
  });
});

document.getElementById('btn-back-lobby').addEventListener('click', () => {
  socket.emit('return_lobby', {}, (res) => {
    if (!res?.ok) showToast(res?.error || '无法返回大厅', true);
  });
});

// 纯电子色盅开盅点算器
document.getElementById('counter-fei').addEventListener('click', () => {
  state.counterIsZhai = false;
  if (state.counterFace === 1) state.counterFace = 2;
  renderRevealPanel();
});
document.getElementById('counter-zhai').addEventListener('click', () => {
  state.counterIsZhai = true;
  renderRevealPanel();
});

function syncDefaultBidForNewTurn(room) {
  const playerCount = room.players.length;
  const maxDice = playerCount * 5;
  const cur = room.currentBid;
  if (!cur) {
    state.bidQty = Math.max(2, playerCount);
    state.bidFace = 4;
    state.bidIsZhai = false;
    return;
  }

  state.bidIsZhai = cur.isZhai;
  if (cur.isZhai) {
    // 斋模式下默认找下一个合法斋叫点
    if (cur.face === 1) {
      state.bidQty = Math.min(maxDice, cur.quantity + 1);
      state.bidFace = 2;
    } else if (cur.face === 6) {
      state.bidQty = cur.quantity;
      state.bidFace = 1;
    } else {
      state.bidQty = cur.quantity;
      state.bidFace = cur.face + 1;
    }
  } else {
    if (cur.face < 6) {
      state.bidQty = cur.quantity;
      state.bidFace = cur.face + 1;
    } else {
      state.bidQty = Math.min(maxDice, cur.quantity + 1);
      state.bidFace = 2;
    }
  }
}

function getMe() {
  if (!state.room) return null;
  return state.room.players.find((p) => p.id === state.playerId) || null;
}

// ===== 渲染函数 =====
function renderAll() {
  if (state.soloMode) {
    showScreen('game');
    renderSoloGame();
    return;
  }

  const room = state.room;
  if (!room) {
    showScreen('home');
    return;
  }

  if (room.phase === 'lobby') {
    showScreen('lobby');
    renderLobby();
    return;
  }

  showScreen('game');
  renderGame();
}

function renderSoloGame() {
  document.getElementById('game-room-code').textContent = '单机';
  document.getElementById('game-round-badge').textContent = `已摇 ${state.soloRolls} 次`;

  document.getElementById('players-strip').classList.add('hidden');
  document.getElementById('bid-banner').classList.add('hidden');
  document.getElementById('bid-controls').classList.add('hidden');
  document.getElementById('cup-mode-controls').classList.add('hidden');
  document.getElementById('reveal-panel').classList.add('hidden');
  document.getElementById('btn-force-bid').classList.add('hidden');

  document.getElementById('cup-stage').classList.remove('hidden');
  document.getElementById('solo-mode-controls').classList.remove('hidden');

  myDiceTray.innerHTML = '';
  const trayTilts = [-6, 4, -3, 6, -5];
  state.soloDice.forEach((d, idx) => {
    myDiceTray.appendChild(createDieElement(d, { tilt: trayTilts[idx % trayTilts.length] }));
  });

  btnShakeDice.disabled = false;
  if (state.diceLocked) {
    btnShakeDice.textContent = '🔓 解锁重摇';
  } else {
    btnShakeDice.textContent = state.soloRolls > 0 ? '再摇一次' : '摇骰子';
  }

  const btnSoloOpen = document.getElementById('btn-solo-open');
  btnSoloOpen.textContent = state.soloOpened ? '盖回色盅' : '开盅亮牌';
  btnSoloOpen.className = state.soloOpened ? 'btn btn-secondary btn-lg' : 'btn btn-danger btn-lg';

  const statusEl = document.getElementById('turn-status-text');
  if (state.soloOpened) {
    statusEl.textContent = '🔒 已开盅亮牌！下一局请点「解锁重摇」';
  } else if (state.soloRolls === 0) {
    statusEl.textContent = '晃动手机或点击色盅开始摇骰子';
  } else if (state.diceLocked) {
    statusEl.textContent = '🔒 已锁定（晃动不会重摇）· 可随时偷看，重摇点「解锁重摇」';
  } else {
    statusEl.textContent = '已摇好！按住色盅（或立起手机）偷看后将自动锁定';
  }
}

function renderLobby() {
  const room = state.room;
  const isHost = room.hostId === state.playerId;

  document.getElementById('lobby-room-code').textContent = room.code;
  document.getElementById('lobby-mode-title').textContent =
    room.mode === 'turn' ? '完整回合叫点模式' : '面对面纯电子色盅模式';
  document.getElementById('lobby-mode-desc').textContent =
    room.mode === 'turn'
      ? '轮流叫点、质疑开盅、自动算牌（默认飞，叫斋后+2可变回飞）'
      : '线下口头叫点，手机只管摇骰子、按住偷看、一键全员开盅';

  const hostSwitch = document.getElementById('lobby-host-mode-switch');
  hostSwitch.classList.toggle('hidden', !isHost);
  hostSwitch.querySelectorAll('[data-switch-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.switchMode === room.mode);
  });

  document.getElementById('lobby-player-count').textContent = `${room.players.length} / 6`;

  const list = document.getElementById('lobby-players-list');
  list.innerHTML = '';
  room.players.forEach((p) => {
    const li = document.createElement('li');
    li.className = 'lobby-player-item';
    li.innerHTML = `
      <div class="lobby-player-left">
        <span class="avatar-circle">${escapeHtml(p.name.slice(0, 1))}</span>
        <div>
          <strong>${escapeHtml(p.name)}${p.id === state.playerId ? '（我）' : ''}</strong>
        </div>
      </div>
      ${p.isHost ? '<span class="tag-badge">房主</span>' : ''}
    `;
    list.appendChild(li);
  });

  const btnStart = document.getElementById('btn-start-game');
  const waitHint = document.getElementById('lobby-wait-hint');
  btnStart.classList.toggle('hidden', !isHost);
  waitHint.classList.toggle('hidden', isHost);

  if (isHost) {
    const minNeeded = room.mode === 'turn' ? 2 : 1;
    btnStart.disabled = room.players.length < minNeeded;
    btnStart.textContent =
      room.players.length < minNeeded ? `至少需要 ${minNeeded} 人才能开始` : '开始游戏';
  }
}

function renderGame() {
  const room = state.room;
  const me = getMe();
  const isHost = room.hostId === state.playerId;

  document.getElementById('game-room-code').textContent = room.code;
  document.getElementById('game-round-badge').textContent = `第 ${room.round} 局`;
  document.getElementById('solo-mode-controls').classList.add('hidden');
  cupArena.classList.remove('opened');

  // 渲染玩家条
  const strip = document.getElementById('players-strip');
  strip.classList.remove('hidden');
  strip.innerHTML = '';
  room.players.forEach((p) => {
    const isTurn = room.currentTurnPlayerId === p.id;
    const chip = document.createElement('div');
    chip.className = `player-chip${isTurn ? ' is-turn' : ''}${p.id === state.playerId ? ' is-me' : ''}${!p.connected ? ' disconnected' : ''}`;

    let statusText = '';
    let dotClass = '';
    if (room.phase === 'rolling') {
      statusText = p.hasRolled ? '已摇好' : '摇骰中';
      dotClass = p.hasRolled ? 'ready' : '';
    } else if (room.phase === 'bidding') {
      statusText = isTurn ? '叫点中' : `🍺 ${p.drinks}`;
      dotClass = isTurn ? 'turn' : 'ready';
    } else if (room.phase === 'cup_active') {
      statusText = p.shakeCount > 0 ? `已摇${p.shakeCount}次` : '未摇';
      dotClass = p.hasRolled ? 'ready' : '';
    } else {
      statusText = `🍺 ${p.drinks}`;
      dotClass = 'ready';
    }

    chip.innerHTML = `
      <div class="player-chip-top">
        <span class="player-chip-name">${escapeHtml(p.name)}</span>
        <span class="status-dot ${dotClass}"></span>
      </div>
      <div class="player-chip-meta">
        <span>${statusText}</span>
        ${room.phase === 'bidding' && isTurn ? `<span>🍺${p.drinks}</span>` : ''}
      </div>
    `;
    strip.appendChild(chip);
  });

  // 渲染自己的 5 颗骰子（藏在色盅下，带自然随机微倾角）
  myDiceTray.innerHTML = '';
  const trayTilts = [-6, 4, -3, 6, -5];
  if (me?.dice) {
    me.dice.forEach((d, idx) => {
      myDiceTray.appendChild(createDieElement(d, { tilt: trayTilts[idx % trayTilts.length] }));
    });
  }

  const isRevealed = room.phase === 'revealed';
  const bidBanner = document.getElementById('bid-banner');
  const cupStage = document.getElementById('cup-stage');
  const bidControls = document.getElementById('bid-controls');
  const cupModeControls = document.getElementById('cup-mode-controls');
  const revealPanel = document.getElementById('reveal-panel');

  // 控制各区域显隐
  cupStage.classList.toggle('hidden', isRevealed);
  revealPanel.classList.toggle('hidden', !isRevealed);
  bidBanner.classList.toggle('hidden', room.mode !== 'turn' || isRevealed);

  if (isRevealed) {
    bidControls.classList.add('hidden');
    cupModeControls.classList.add('hidden');
    renderRevealPanel();
    return;
  }

  // 非开盅状态：渲染叫点横幅
  if (room.mode === 'turn') {
    const valEl = document.getElementById('bid-banner-value');
    const pillEl = document.getElementById('bid-rule-pill');
    if (room.currentBid) {
      const b = room.currentBid;
      valEl.textContent = `${b.playerName}：${b.quantity} 个 ${b.face}`;
      pillEl.textContent = b.isZhai ? '斋 · 1点失效' : '飞 · 1点万能';
      pillEl.className = `rule-state-pill ${b.isZhai ? 'zhai' : 'fei'}`;
    } else {
      valEl.textContent = room.phase === 'rolling' ? '全员摇骰子中...' : '等待首家叫点...';
      pillEl.textContent = '飞 · 1点万能';
      pillEl.className = 'rule-state-pill fei';
    }
  }

  // 状态文案与摇骰按钮
  const statusEl = document.getElementById('turn-status-text');
  const btnForceBid = document.getElementById('btn-force-bid');
  btnForceBid.classList.add('hidden');

  if (room.mode === 'turn') {
    if (room.phase === 'rolling') {
      btnShakeDice.disabled = false;
      btnShakeDice.textContent = state.diceLocked
        ? '🔓 解锁重摇'
        : me?.hasRolled
          ? '再摇一次'
          : '摇骰子';
      statusEl.textContent = state.diceLocked
        ? '🔒 已锁定（防误摇）· 等待其他玩家，重摇请点「解锁重摇」'
        : me?.hasRolled
          ? '已摇好！按住色盅偷看后将自动锁定，等待其他玩家...'
          : '晃动手机或点击色盅摇骰子';
      if (isHost && room.players.some((p) => !p.hasRolled)) {
        btnForceBid.classList.remove('hidden');
      }
    } else if (room.phase === 'bidding') {
      btnShakeDice.disabled = true;
      btnShakeDice.textContent = '🔒 已锁定';
      const activeP = room.players.find((p) => p.id === room.currentTurnPlayerId);
      const isMyTurn = room.currentTurnPlayerId === state.playerId;
      statusEl.textContent = isMyTurn
        ? '轮到你了！按住色盅偷看，然后叫点或开盅'
        : `等待 ${activeP?.name || '玩家'} 叫点...（你随时可按住色盅偷看）`;
    }
  } else {
    // 纯电子色盅模式
    btnShakeDice.disabled = false;
    btnShakeDice.textContent = state.diceLocked
      ? '🔓 解锁重摇'
      : me?.hasRolled
        ? '重摇骰子'
        : '摇骰子';
    statusEl.textContent = state.diceLocked
      ? '🔒 已锁定（防误摇）· 可随时偷看，口头叫点后点下方开盅'
      : me?.hasRolled
        ? '已摇好！按住色盅偷看后将自动锁定'
        : '晃动手机或点击色盅开始摇骰子';
  }

  // 回合叫点面板 vs 纯电子色盅面板
  const showBidControls =
    room.mode === 'turn' &&
    room.phase === 'bidding' &&
    room.currentTurnPlayerId === state.playerId;

  bidControls.classList.toggle('hidden', !showBidControls);
  cupModeControls.classList.toggle('hidden', room.mode !== 'cup');

  if (showBidControls) {
    renderBidControls();
  }
}

function renderBidControls() {
  const room = state.room;
  if (!room) return;

  bidQtyVal.textContent = String(state.bidQty);
  const effectiveZhai = state.bidFace === 1 ? true : state.bidIsZhai;

  btnModeFei.classList.toggle('active', !effectiveZhai);
  btnModeZhai.classList.toggle('active', effectiveZhai);

  facePicker.querySelectorAll('.face-btn').forEach((btn) => {
    const face = Number(btn.dataset.face);
    btn.classList.toggle('active', face === state.bidFace);
  });

  const check = checkBidClient(
    room.currentBid,
    state.bidQty,
    state.bidFace,
    effectiveZhai,
    room.players.length
  );

  bidHintLine.textContent = check.reason;
  bidHintLine.classList.toggle('warn', !check.valid);
  btnPlaceBid.disabled = !check.valid;
  btnChallenge.disabled = !room.currentBid;
}

function renderRevealPanel() {
  const room = state.room;
  const summaryEl = document.getElementById('reveal-summary');
  const counterBar = document.getElementById('cup-counter-bar');
  const listEl = document.getElementById('reveal-players-list');
  const isHost = room.hostId === state.playerId;

  document.getElementById('btn-back-lobby').classList.toggle('hidden', !isHost);

  if (room.mode === 'turn' && room.revealResult) {
    counterBar.classList.add('hidden');
    const r = room.revealResult;
    const modeLabel = r.bid.isZhai ? '斋 · 1点不万能' : '飞 · 1点万能';
    summaryEl.innerHTML = `
      <h3>${escapeHtml(r.challengerName)} 开盅！全场共 ${r.totalCount} 个 ${r.bid.face}</h3>
      <p>叫点：${escapeHtml(r.bid.playerName)} 叫了 <strong>${r.bid.quantity} 个 ${r.bid.face}</strong>（${modeLabel}）</p>
      <div class="reveal-loser-tag">🍺 ${escapeHtml(r.loserName)} 输了，喝一杯！</div>
    `;

    listEl.innerHTML = '';
    r.breakdown.forEach((entry, idx) => {
      const playerObj = room.players.find((p) => p.id === entry.playerId);
      const card = document.createElement('div');
      card.className = `reveal-player-card${entry.playerId === r.loserId ? ' is-loser' : ''}`;
      card.style.animationDelay = `${idx * 60}ms`;

      const head = document.createElement('div');
      head.className = 'reveal-player-head';
      head.innerHTML = `
        <strong>${escapeHtml(entry.playerName)}${entry.playerId === state.playerId ? '（我）' : ''}</strong>
        <span>命中 ${entry.matchedCount} 颗 · 累计 🍺 ${playerObj?.drinks ?? 0}</span>
      `;

      const diceRow = document.createElement('div');
      diceRow.className = 'reveal-player-dice';
      entry.dice.forEach((d, dIdx) => {
        const isMatched = entry.matchedIndices.includes(dIdx);
        const isWild = entry.wildIndices.includes(dIdx);
        diceRow.appendChild(
          createDieElement(d, {
            matched: isMatched,
            dimmed: !isMatched,
            isWild
          })
        );
      });

      card.appendChild(head);
      card.appendChild(diceRow);
      listEl.appendChild(card);
    });
  } else {
    // 面对面纯电子色盅模式：全员开盅 + 交互式点算条
    summaryEl.innerHTML = `
      <h3>全员已开盅！（由 ${escapeHtml(room.revealedBy || '玩家')} 开启）</h3>
      <p>点击下方点数即可一键高亮统计全桌数量</p>
    `;

    counterBar.classList.remove('hidden');
    const effZhai = state.counterFace === 1 ? true : state.counterIsZhai;
    document.getElementById('counter-fei').classList.toggle('active', !effZhai);
    document.getElementById('counter-zhai').classList.toggle('active', effZhai);

    const counterFaces = document.getElementById('counter-faces');
    counterFaces.innerHTML = '';
    for (let f = 1; f <= 6; f++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `face-btn${state.counterFace === f ? ' active' : ''}`;
      btn.appendChild(createDieElement(f, { small: true }));
      btn.addEventListener('click', () => {
        state.counterFace = state.counterFace === f ? null : f;
        if (state.counterFace === 1) state.counterIsZhai = true;
        renderRevealPanel();
      });
      counterFaces.appendChild(btn);
    }

    let totalMatched = 0;
    listEl.innerHTML = '';

    room.players.forEach((p, idx) => {
      const dice = p.dice || [];
      let pMatched = 0;

      const card = document.createElement('div');
      card.className = 'reveal-player-card';
      card.style.animationDelay = `${idx * 60}ms`;

      const diceRow = document.createElement('div');
      diceRow.className = 'reveal-player-dice';
      dice.forEach((d) => {
        let matched = false;
        let isWild = false;
        if (state.counterFace) {
          if (d === state.counterFace) {
            matched = true;
          } else if (!effZhai && d === 1) {
            matched = true;
            isWild = true;
          }
          if (matched) {
            pMatched += 1;
            totalMatched += 1;
          }
        }
        diceRow.appendChild(
          createDieElement(d, {
            matched,
            dimmed: Boolean(state.counterFace && !matched),
            isWild
          })
        );
      });

      const head = document.createElement('div');
      head.className = 'reveal-player-head';
      head.innerHTML = `
        <strong>${escapeHtml(p.name)}${p.id === state.playerId ? '（我）' : ''}</strong>
        <div style="display:flex;align-items:center;gap:8px;">
          <span>${state.counterFace ? `命中 ${pMatched} 颗 · ` : ''}🍺 ${p.drinks}</span>
          <button type="button" class="drink-add-btn" data-drink-id="${p.id}">+1 喝一杯</button>
        </div>
      `;
      head.querySelector('.drink-add-btn').addEventListener('click', () => {
        socket.emit('add_drink', { targetPlayerId: p.id });
      });

      card.appendChild(head);
      card.appendChild(diceRow);
      listEl.appendChild(card);
    });

    const counterResult = document.getElementById('counter-result-text');
    if (state.counterFace) {
      counterResult.textContent = `全桌共有 ${totalMatched} 个 ${state.counterFace}（${effZhai ? '斋 · 不含1' : '飞 · 1点万能'}）`;
    } else {
      counterResult.textContent = '点选上方 1–6 即可高亮统计';
    }
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ===== Socket.IO 事件监听 =====
socket.on('room_state', (room) => {
  const prevTurnId = state.room?.currentTurnPlayerId;
  const prevBidTs = state.room?.currentBid?.timestamp;
  state.room = room;

  // 当轮到自己叫点或有人刚叫完点时，智能更新默认叫点选项
  if (
    room.mode === 'turn' &&
    room.phase === 'bidding' &&
    room.currentTurnPlayerId === state.playerId &&
    (prevTurnId !== state.playerId || prevBidTs !== room.currentBid?.timestamp)
  ) {
    syncDefaultBidForNewTurn(room);
  }

  renderAll();
});

socket.on('player_shook', ({ playerId, playerName }) => {
  if (playerId !== state.playerId) {
    soundEngine.playDiceClack(0.45);
    showToast(`${playerName} 摇了骰子`);
  }
});

socket.on('game_event', (evt) => {
  if (evt.type === 'round_started') {
    state.diceLocked = false;
    setPeeking(false);
    showToast(`第 ${evt.round} 局开始，快摇骰子吧！`);
  } else if (evt.type === 'bidding_started') {
    soundEngine.playBid();
    showToast(`全员摇好！由 ${evt.starterName} 先叫点`);
  } else if (evt.type === 'bid_placed') {
    soundEngine.playBid();
    const b = evt.bid;
    showToast(`${b.playerName} 叫了 ${b.quantity} 个 ${b.face}（${b.isZhai ? '斋' : '飞'}）`);
  } else if (evt.type === 'revealed') {
    const iLost = evt.result?.loserId === state.playerId;
    soundEngine.playReveal(!iLost);
  } else if (evt.type === 'cup_revealed') {
    soundEngine.playReveal(true);
    showToast(`${evt.by} 发起了全员开盅！`);
  }
});

socket.on('disconnect', () => {
  if (state.room) {
    showToast('连接暂时断开，正在自动重连...', true);
  }
});

socket.on('connect', () => {
  // 断线重连后自动回到原房间
  if (state.room) {
    const name = localStorage.getItem('liars_dice_nick') || '玩家';
    socket.emit(
      'join_room',
      { code: state.room.code, name, playerId: state.playerId },
      (res) => {
        if (res?.ok) showToast('已自动重连回房间');
      }
    );
  }
});
