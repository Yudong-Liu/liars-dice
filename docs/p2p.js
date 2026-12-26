/**
 * 纯前端 WebRTC (PeerJS) 联机房间引擎（星型拓扑：房主浏览器充当权威主机）
 * - 零后端服务器，直接部署在 GitHub Pages 即可支持 2-6 人手机实时联机
 * - 内置完整经典酒吧大话骰规则（默认飞、叫1自动斋、叫斋后数量+2可变回飞）
 * - 房主只向每位玩家发送脱敏后的 room_state（开盅前他人看不到你的骰子）
 */

const DICE_PER_PLAYER = 5;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 6;
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'liars-dice-bar-v1-';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ]
};

function rollDice(count = DICE_PER_PLAYER) {
  const res = [];
  for (let i = 0; i < count; i++) {
    res.push(Math.floor(Math.random() * 6) + 1);
  }
  res.sort((a, b) => a - b);
  return res;
}

function getFaceRank(face, isZhai) {
  return isZhai && face === 1 ? 7 : face;
}

export function validateBid(currentBid, nextBid, playerCount) {
  const maxDice = playerCount * DICE_PER_PLAYER;
  const qty = Number(nextBid.quantity);
  const face = Number(nextBid.face);
  const isZhai = face === 1 ? true : Boolean(nextBid.isZhai);

  if (!Number.isInteger(qty) || qty < 2 || qty > maxDice) {
    return { valid: false, reason: `数量必须在 2 到 ${maxDice} 之间` };
  }
  if (!Number.isInteger(face) || face < 1 || face > 6) {
    return { valid: false, reason: '点数必须在 1 到 6 之间' };
  }

  const normalizedBid = { quantity: qty, face, isZhai };
  if (!currentBid) return { valid: true, normalizedBid };

  const { quantity: curQty, face: curFace, isZhai: curZhai } = currentBid;

  if (!curZhai) {
    if (!isZhai) {
      if (qty > curQty || (qty === curQty && getFaceRank(face, false) > getFaceRank(curFace, false))) {
        return { valid: true, normalizedBid };
      }
      return { valid: false, reason: `继续叫飞需要数量 > ${curQty}，或同数量点数 > ${curFace}` };
    }
    if (qty >= curQty) return { valid: true, normalizedBid };
    return { valid: false, reason: `从飞转斋，数量至少需要 ${curQty} 个` };
  }

  if (isZhai) {
    if (qty > curQty || (qty === curQty && getFaceRank(face, true) > getFaceRank(curFace, true))) {
      return { valid: true, normalizedBid };
    }
    return { valid: false, reason: `继续叫斋需要数量 > ${curQty}，或同数量点数更大（1点最大）` };
  }

  const minQtyToRevert = curQty + 2;
  if (qty >= minQtyToRevert) return { valid: true, normalizedBid };
  return { valid: false, reason: `叫斋后变回非斋（飞），数量必须至少 +2（至少 ${minQtyToRevert} 个）` };
}

function evaluatePlayerDice(dice, targetFace, isZhai) {
  const effectiveZhai = targetFace === 1 ? true : Boolean(isZhai);
  const matchedIndices = [];
  const wildIndices = [];

  dice.forEach((value, idx) => {
    if (value === targetFace) {
      matchedIndices.push(idx);
    } else if (!effectiveZhai && value === 1) {
      matchedIndices.push(idx);
      wildIndices.push(idx);
    }
  });

  return { count: matchedIndices.length, matchedIndices, wildIndices };
}

function resolveChallenge(players, currentBid, challenger) {
  let totalCount = 0;
  const breakdown = players.map((p) => {
    const evalResult = evaluatePlayerDice(p.dice, currentBid.face, currentBid.isZhai);
    totalCount += evalResult.count;
    return {
      playerId: p.id,
      playerName: p.name,
      dice: p.dice,
      matchedCount: evalResult.count,
      matchedIndices: evalResult.matchedIndices,
      wildIndices: evalResult.wildIndices
    };
  });

  const bidSucceeded = totalCount >= currentBid.quantity;
  const loserId = bidSucceeded ? challenger.id : currentBid.playerId;
  const loserName = bidSucceeded ? challenger.name : currentBid.playerName;
  const winnerId = bidSucceeded ? currentBid.playerId : challenger.id;
  const winnerName = bidSucceeded ? currentBid.playerName : challenger.name;

  return {
    bid: currentBid,
    challengerId: challenger.id,
    challengerName: challenger.name,
    totalCount,
    bidSucceeded,
    loserId,
    loserName,
    winnerId,
    winnerName,
    breakdown
  };
}

function randomCode() {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
  }
  return code;
}

/**
 * 与 Socket.IO 客户端完全兼容的 P2P 传输层
 * 支持 .on(event, fn) 和 .emit(event, payload, callback)
 */
export class P2PTransport {
  constructor() {
    this.listeners = new Map();
    this.peer = null;
    this.role = null; // 'host' | 'guest'
    this.hostConn = null; // guest -> host DataConnection
    this.guestConns = new Map(); // host: playerId -> DataConnection
    this.pendingCallbacks = new Map();
    this.reqSeq = 1;
    this.room = null;
    this.myPlayerId = null;
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
  }

  _dispatch(event, payload) {
    const fns = this.listeners.get(event) || [];
    fns.forEach((fn) => fn(payload));
  }

  _ensurePeerLib() {
    if (typeof window.Peer === 'undefined') {
      throw new Error('联机组件尚未加载完成，请稍等 1 秒或刷新重试');
    }
  }

  _cleanup() {
    this.guestConns.forEach((c) => {
      try { c.close(); } catch {}
    });
    this.guestConns.clear();
    if (this.hostConn) {
      try { this.hostConn.close(); } catch {}
      this.hostConn = null;
    }
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    this.role = null;
    this.room = null;
  }

  emit(event, payload = {}, callback) {
    if (event === 'create_room') {
      this._createRoom(payload, callback);
      return;
    }
    if (event === 'join_room') {
      this._joinRoom(payload, callback);
      return;
    }
    if (event === 'leave_room') {
      if (this.role === 'guest' && this.hostConn?.open) {
        this.hostConn.send({ type: 'action', event: 'leave_room', payload: {}, playerId: this.myPlayerId });
      }
      this._cleanup();
      callback?.({ ok: true });
      return;
    }

    if (this.role === 'host') {
      this._handleHostAction(this.myPlayerId, event, payload, callback);
      return;
    }

    if (this.role === 'guest' && this.hostConn?.open) {
      const reqId = this.reqSeq++;
      if (typeof callback === 'function') {
        this.pendingCallbacks.set(reqId, callback);
        setTimeout(() => {
          if (this.pendingCallbacks.has(reqId)) {
            this.pendingCallbacks.delete(reqId);
            callback({ ok: false, error: '请求超时，请检查房主是否在线' });
          }
        }, 8000);
      }
      this.hostConn.send({
        type: 'action',
        reqId,
        event,
        payload,
        playerId: this.myPlayerId
      });
      return;
    }

    callback?.({ ok: false, error: '未连接到房间' });
  }

  _createRoom({ name, playerId, mode }, callback) {
    try {
      this._ensurePeerLib();
    } catch (e) {
      return callback?.({ ok: false, error: e.message });
    }

    const cleanName = String(name || '').trim().slice(0, 12);
    if (!cleanName) return callback?.({ ok: false, error: '请输入昵称' });

    this._cleanup();
    const code = randomCode();
    const peerId = PEER_PREFIX + code;
    this.myPlayerId = String(playerId);

    const peer = new window.Peer(peerId, { config: ICE_CONFIG, debug: 0 });
    this.peer = peer;
    let settled = false;

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        this._cleanup();
        callback?.({ ok: false, error: '连接信令服务器超时，请稍后重试（或直接使用单机本地色盅）' });
      }
    }, 10000);

    peer.on('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);

      this.role = 'host';
      this.room = {
        code,
        mode: mode === 'cup' ? 'cup' : 'turn',
        phase: 'lobby',
        round: 0,
        hostId: this.myPlayerId,
        players: [
          {
            id: this.myPlayerId,
            name: cleanName,
            connected: true,
            dice: rollDice(DICE_PER_PLAYER),
            hasRolled: false,
            shakeCount: 0,
            drinks: 0,
            wins: 0
          }
        ],
        currentTurnIndex: 0,
        nextStarterId: null,
        currentBid: null,
        bidHistory: [],
        revealResult: null,
        revealedBy: null
      };

      peer.on('connection', (conn) => this._bindGuestConnection(conn));

      callback?.({ ok: true, code, playerId: this.myPlayerId });
      this._broadcastRoom();
    });

    peer.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        this._cleanup();
        callback?.({ ok: false, error: `创建房间失败（${err?.type || '网络异常'}），请重试` });
      }
    });
  }

  _bindGuestConnection(conn) {
    let guestPlayerId = null;

    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'join') {
        const { name, playerId } = msg;
        const pid = String(playerId || conn.peer);
        const room = this.room;
        if (!room) {
          conn.send({ type: 'join_ack', ok: false, error: '房间已关闭' });
          return;
        }

        const existing = room.players.find((p) => p.id === pid);
        if (existing) {
          existing.connected = true;
          if (name && String(name).trim()) existing.name = String(name).trim().slice(0, 12);
          guestPlayerId = pid;
          this.guestConns.set(pid, conn);
          conn.send({ type: 'join_ack', ok: true, code: room.code, playerId: pid, reconnected: true });
          this._broadcastRoom();
          return;
        }

        const cleanName = String(name || '').trim().slice(0, 12);
        if (!cleanName) {
          conn.send({ type: 'join_ack', ok: false, error: '请输入昵称' });
          return;
        }
        if (room.players.length >= MAX_PLAYERS) {
          conn.send({ type: 'join_ack', ok: false, error: `房间已满（最多 ${MAX_PLAYERS} 人）` });
          return;
        }
        if (room.phase !== 'lobby' && room.mode === 'turn') {
          conn.send({ type: 'join_ack', ok: false, error: '本局回合已开始，请等房主回到大厅或开新房' });
          return;
        }

        room.players.push({
          id: pid,
          name: cleanName,
          connected: true,
          dice: rollDice(DICE_PER_PLAYER),
          hasRolled: false,
          shakeCount: 0,
          drinks: 0,
          wins: 0
        });
        guestPlayerId = pid;
        this.guestConns.set(pid, conn);
        conn.send({ type: 'join_ack', ok: true, code: room.code, playerId: pid });
        this._broadcastRoom();
        return;
      }

      if (msg.type === 'action') {
        const pid = guestPlayerId || msg.playerId;
        this._handleHostAction(pid, msg.event, msg.payload || {}, (res) => {
          if (msg.reqId && conn.open) {
            conn.send({ type: 'ack', reqId: msg.reqId, res });
          }
        });
      }
    });

    conn.on('close', () => {
      if (!guestPlayerId || !this.room) return;
      this.guestConns.delete(guestPlayerId);
      const idx = this.room.players.findIndex((p) => p.id === guestPlayerId);
      if (idx !== -1) {
        if (this.room.phase === 'lobby') {
          this.room.players.splice(idx, 1);
        } else {
          this.room.players[idx].connected = false;
        }
        this._maybeAdvanceToBidding();
        this._broadcastRoom();
      }
    });
  }

  _joinRoom({ code, name, playerId }, callback) {
    try {
      this._ensurePeerLib();
    } catch (e) {
      return callback?.({ ok: false, error: e.message });
    }

    const roomCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim().slice(0, 12);
    if (!cleanName) return callback?.({ ok: false, error: '请输入昵称' });
    if (roomCode.length !== 4) return callback?.({ ok: false, error: '请输入 4 位房间号' });

    this._cleanup();
    this.myPlayerId = String(playerId);

    const peer = new window.Peer(undefined, { config: ICE_CONFIG, debug: 0 });
    this.peer = peer;
    let settled = false;

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        this._cleanup();
        callback?.({ ok: false, error: '连接房间超时，请确认房号正确且房主保持页面在线' });
      }
    }, 12000);

    peer.on('open', () => {
      const conn = peer.connect(PEER_PREFIX + roomCode, { reliable: true });
      this.hostConn = conn;

      conn.on('open', () => {
        conn.send({ type: 'join', name: cleanName, playerId: this.myPlayerId });
      });

      conn.on('data', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'join_ack') {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          if (msg.ok) {
            this.role = 'guest';
            callback?.({ ok: true, code: msg.code, playerId: msg.playerId, reconnected: msg.reconnected });
          } else {
            this._cleanup();
            callback?.({ ok: false, error: msg.error || '无法加入房间' });
          }
          return;
        }
        if (msg.type === 'ack' && msg.reqId) {
          const cb = this.pendingCallbacks.get(msg.reqId);
          if (cb) {
            this.pendingCallbacks.delete(msg.reqId);
            cb(msg.res);
          }
          return;
        }
        if (msg.type === 'event') {
          this._dispatch(msg.event, msg.payload);
        }
      });

      conn.on('close', () => {
        if (this.role === 'guest') {
          this._dispatch('disconnect');
        }
      });

      conn.on('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          this._cleanup();
          callback?.({ ok: false, error: '连接房主失败，请检查房号或网络' });
        }
      });
    });

    peer.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        this._cleanup();
        const hint =
          err?.type === 'peer-unavailable'
            ? '房间不存在或房主已离开，请核对 4 位房号'
            : `连接失败（${err?.type || '网络异常'}）`;
        callback?.({ ok: false, error: hint });
      }
    });
  }

  // ===== 房主权威游戏引擎逻辑 =====
  _sanitizeFor(viewerId) {
    const room = this.room;
    const isRevealed = room.phase === 'revealed';
    return {
      code: room.code,
      mode: room.mode,
      phase: room.phase,
      round: room.round,
      hostId: room.hostId,
      currentTurnPlayerId:
        room.phase === 'bidding' && room.players[room.currentTurnIndex]
          ? room.players[room.currentTurnIndex].id
          : null,
      currentBid: room.currentBid,
      bidHistory: room.bidHistory.slice(-12),
      revealResult: room.revealResult,
      revealedBy: room.revealedBy,
      dicePerPlayer: DICE_PER_PLAYER,
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
        hasRolled: p.hasRolled,
        shakeCount: p.shakeCount,
        drinks: p.drinks,
        wins: p.wins,
        isHost: p.id === room.hostId,
        dice: isRevealed || p.id === viewerId ? p.dice : null
      }))
    };
  }

  _broadcastRoom() {
    if (!this.room) return;
    this._dispatch('room_state', this._sanitizeFor(this.myPlayerId));
    for (const [pid, conn] of this.guestConns.entries()) {
      if (conn.open) {
        conn.send({ type: 'event', event: 'room_state', payload: this._sanitizeFor(pid) });
      }
    }
  }

  _broadcastEvent(event, payload) {
    this._dispatch(event, payload);
    for (const conn of this.guestConns.values()) {
      if (conn.open) {
        conn.send({ type: 'event', event, payload });
      }
    }
  }

  _startNewRound() {
    const room = this.room;
    room.round += 1;
    room.currentBid = null;
    room.bidHistory = [];
    room.revealResult = null;
    room.revealedBy = null;

    for (const p of room.players) {
      p.dice = rollDice(DICE_PER_PLAYER);
      p.hasRolled = false;
      p.shakeCount = 0;
    }

    if (room.mode === 'cup') {
      room.phase = 'cup_active';
    } else {
      room.phase = 'rolling';
      let starterIdx = 0;
      if (room.nextStarterId) {
        const idx = room.players.findIndex((p) => p.id === room.nextStarterId);
        if (idx !== -1) starterIdx = idx;
      }
      room.currentTurnIndex = starterIdx;
    }
  }

  _maybeAdvanceToBidding() {
    const room = this.room;
    if (!room || room.mode !== 'turn' || room.phase !== 'rolling') return;
    const active = room.players.filter((p) => p.connected);
    if (active.length > 0 && active.every((p) => p.hasRolled)) {
      room.phase = 'bidding';
      this._broadcastEvent('game_event', {
        type: 'bidding_started',
        starterName: room.players[room.currentTurnIndex]?.name || ''
      });
    }
  }

  _handleHostAction(actorId, event, payload, callback) {
    const room = this.room;
    if (!room) return callback?.({ ok: false, error: '房间不存在' });
    const actor = room.players.find((p) => p.id === actorId);

    if (event === 'leave_room') {
      const idx = room.players.findIndex((p) => p.id === actorId);
      if (idx !== -1 && actorId !== room.hostId) {
        room.players.splice(idx, 1);
        this.guestConns.delete(actorId);
        if (room.currentTurnIndex >= room.players.length) room.currentTurnIndex = 0;
        this._maybeAdvanceToBidding();
        this._broadcastRoom();
      }
      return callback?.({ ok: true });
    }

    if (event === 'set_mode') {
      if (actorId !== room.hostId) return callback?.({ ok: false, error: '只有房主可以切换模式' });
      if (room.phase !== 'lobby' && room.phase !== 'revealed') {
        return callback?.({ ok: false, error: '当前对局进行中，无法切换模式' });
      }
      room.mode = payload.mode === 'cup' ? 'cup' : 'turn';
      this._broadcastRoom();
      return callback?.({ ok: true });
    }

    if (event === 'start_game') {
      if (actorId !== room.hostId) return callback?.({ ok: false, error: '只有房主可以开始游戏' });
      if (room.mode === 'turn' && room.players.length < MIN_PLAYERS) {
        return callback?.({ ok: false, error: `回合叫点模式至少需要 ${MIN_PLAYERS} 名玩家` });
      }
      this._startNewRound();
      this._broadcastEvent('game_event', { type: 'round_started', round: room.round });
      this._broadcastRoom();
      return callback?.({ ok: true });
    }

    if (event === 'roll_dice') {
      if (!actor) return callback?.({ ok: false, error: '未加入房间' });
      if (room.mode === 'turn' && room.phase !== 'rolling') {
        return callback?.({ ok: false, error: '叫点已开始，不能再重摇骰子' });
      }
      if (room.mode === 'cup' && room.phase !== 'cup_active') {
        return callback?.({ ok: false, error: '请先开始新一局再摇骰子' });
      }
      actor.dice = rollDice(DICE_PER_PLAYER);
      actor.hasRolled = true;
      actor.shakeCount += 1;
      this._broadcastEvent('player_shook', {
        playerId: actor.id,
        playerName: actor.name,
        shakeCount: actor.shakeCount
      });
      this._maybeAdvanceToBidding();
      this._broadcastRoom();
      return callback?.({ ok: true, dice: actor.dice });
    }

    if (event === 'force_start_bidding') {
      if (actorId !== room.hostId) return callback?.({ ok: false, error: '只有房主可以操作' });
      if (room.mode !== 'turn' || room.phase !== 'rolling') {
        return callback?.({ ok: false, error: '当前不在摇骰阶段' });
      }
      for (const p of room.players) {
        if (!p.hasRolled) {
          p.dice = rollDice(DICE_PER_PLAYER);
          p.hasRolled = true;
          p.shakeCount = 1;
        }
      }
      room.phase = 'bidding';
      this._broadcastEvent('game_event', {
        type: 'bidding_started',
        starterName: room.players[room.currentTurnIndex]?.name || ''
      });
      this._broadcastRoom();
      return callback?.({ ok: true });
    }

    if (event === 'place_bid') {
      if (room.mode !== 'turn' || room.phase !== 'bidding') {
        return callback?.({ ok: false, error: '当前不在叫点阶段' });
      }
      const active = room.players[room.currentTurnIndex];
      if (!active || active.id !== actorId) {
        return callback?.({ ok: false, error: '还没轮到你叫点' });
      }
      const check = validateBid(room.currentBid, payload, room.players.length);
      if (!check.valid) return callback?.({ ok: false, error: check.reason });

      const bidRecord = {
        ...check.normalizedBid,
        playerId: active.id,
        playerName: active.name,
        timestamp: Date.now()
      };
      room.currentBid = bidRecord;
      room.bidHistory.push(bidRecord);
      room.currentTurnIndex = (room.currentTurnIndex + 1) % room.players.length;

      this._broadcastEvent('game_event', { type: 'bid_placed', bid: bidRecord });
      this._broadcastRoom();
      return callback?.({ ok: true });
    }

    if (event === 'challenge') {
      if (room.mode !== 'turn' || room.phase !== 'bidding') {
        return callback?.({ ok: false, error: '当前不能开盅' });
      }
      if (!room.currentBid) return callback?.({ ok: false, error: '还没有人叫点，不能直接开盅' });
      const active = room.players[room.currentTurnIndex];
      if (!active || active.id !== actorId) {
        return callback?.({ ok: false, error: '轮到你时才能开上一家的盅' });
      }
      const result = resolveChallenge(room.players, room.currentBid, active);
      const loser = room.players.find((p) => p.id === result.loserId);
      const winner = room.players.find((p) => p.id === result.winnerId);
      if (loser) loser.drinks += 1;
      if (winner) winner.wins += 1;

      room.revealResult = result;
      room.revealedBy = active.name;
      room.nextStarterId = result.loserId;
      room.phase = 'revealed';

      this._broadcastEvent('game_event', { type: 'revealed', result });
      this._broadcastRoom();
      return callback?.({ ok: true });
    }

    if (event === 'cup_reveal_all') {
      if (room.mode !== 'cup' || room.phase !== 'cup_active') {
        return callback?.({ ok: false, error: '当前无法开盅' });
      }
      room.phase = 'revealed';
      room.revealedBy = actor ? actor.name : '玩家';
      room.revealResult = null;
      this._broadcastEvent('game_event', { type: 'cup_revealed', by: room.revealedBy });
      this._broadcastRoom();
      return callback?.({ ok: true });
    }

    if (event === 'add_drink') {
      const target = room.players.find((p) => p.id === payload.targetPlayerId);
      if (!target) return callback?.({ ok: false, error: '玩家不存在' });
      target.drinks += 1;
      this._broadcastRoom();
      return callback?.({ ok: true });
    }

    if (event === 'next_round') {
      if (room.phase !== 'revealed') return callback?.({ ok: false, error: '当前不能开启下一局' });
      this._startNewRound();
      this._broadcastEvent('game_event', { type: 'round_started', round: room.round });
      this._broadcastRoom();
      return callback?.({ ok: true });
    }

    if (event === 'return_lobby') {
      if (actorId !== room.hostId) return callback?.({ ok: false, error: '只有房主可以返回大厅' });
      room.phase = 'lobby';
      room.currentBid = null;
      room.bidHistory = [];
      room.revealResult = null;
      this._broadcastRoom();
      return callback?.({ ok: true });
    }

    callback?.({ ok: false, error: '未知操作' });
  }
}
