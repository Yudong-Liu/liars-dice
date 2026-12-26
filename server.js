const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const {
  DICE_PER_PLAYER,
  MIN_PLAYERS,
  MAX_PLAYERS,
  rollDice,
  validateBid,
  resolveChallenge
} = require('./game/rules');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  pingTimeout: 25000,
  pingInterval: 10000
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) });
});

// 内存房间表
const rooms = new Map();
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function createRoom(mode = 'turn') {
  const code = generateRoomCode();
  const room = {
    code,
    mode: mode === 'cup' ? 'cup' : 'turn', // 'turn' | 'cup'
    phase: 'lobby', // 'lobby' | 'rolling' | 'bidding' | 'cup_active' | 'revealed'
    round: 0,
    hostId: null,
    players: [],
    currentTurnIndex: 0,
    nextStarterId: null,
    currentBid: null,
    bidHistory: [],
    revealResult: null,
    revealedBy: null,
    createdAt: Date.now(),
    emptySince: null
  };
  rooms.set(code, room);
  return room;
}

function getPlayer(room, playerId) {
  return room.players.find((p) => p.id === playerId);
}

function sanitizeRoomForPlayer(room, viewerId) {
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
      // 仅在开盅后或对自己可见具体骰子点数
      dice: isRevealed || p.id === viewerId ? p.dice : null
    }))
  };
}

function broadcastRoom(room) {
  for (const player of room.players) {
    if (player.socketId) {
      io.to(player.socketId).emit('room_state', sanitizeRoomForPlayer(room, player.id));
    }
  }
}

function startNewRound(room) {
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

function maybeAdvanceToBidding(room) {
  if (room.mode !== 'turn' || room.phase !== 'rolling') return;
  const activePlayers = room.players.filter((p) => p.connected);
  if (activePlayers.length > 0 && activePlayers.every((p) => p.hasRolled)) {
    room.phase = 'bidding';
    io.to(room.code).emit('game_event', {
      type: 'bidding_started',
      starterName: room.players[room.currentTurnIndex]?.name || ''
    });
  }
}

io.on('connection', (socket) => {
  let boundRoomCode = null;
  let boundPlayerId = null;

  socket.on('create_room', ({ name, playerId, mode }, callback) => {
    const cleanName = String(name || '').trim().slice(0, 12);
    if (!cleanName) {
      return callback?.({ ok: false, error: '请输入昵称' });
    }
    const pid = String(playerId || socket.id);
    const room = createRoom(mode);
    const player = {
      id: pid,
      socketId: socket.id,
      name: cleanName,
      connected: true,
      dice: rollDice(DICE_PER_PLAYER),
      hasRolled: false,
      shakeCount: 0,
      drinks: 0,
      wins: 0
    };
    room.players.push(player);
    room.hostId = pid;
    room.emptySince = null;

    boundRoomCode = room.code;
    boundPlayerId = pid;
    socket.join(room.code);

    callback?.({ ok: true, code: room.code, playerId: pid });
    broadcastRoom(room);
  });

  socket.on('join_room', ({ code, name, playerId }, callback) => {
    const roomCode = String(code || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) {
      return callback?.({ ok: false, error: '房间不存在，请检查 4 位房间号' });
    }

    const pid = String(playerId || socket.id);
    const existing = getPlayer(room, pid);

    if (existing) {
      // 断线重连回到原座位
      existing.socketId = socket.id;
      existing.connected = true;
      if (name && String(name).trim()) {
        existing.name = String(name).trim().slice(0, 12);
      }
      room.emptySince = null;
      boundRoomCode = room.code;
      boundPlayerId = pid;
      socket.join(room.code);
      callback?.({ ok: true, code: room.code, playerId: pid, reconnected: true });
      broadcastRoom(room);
      return;
    }

    const cleanName = String(name || '').trim().slice(0, 12);
    if (!cleanName) {
      return callback?.({ ok: false, error: '请输入昵称' });
    }
    if (room.players.length >= MAX_PLAYERS) {
      return callback?.({ ok: false, error: `房间已满（最多 ${MAX_PLAYERS} 人）` });
    }
    if (room.phase !== 'lobby' && room.mode === 'turn') {
      return callback?.({ ok: false, error: '本局回合已开始，请等房主回到大厅或开新房' });
    }

    const player = {
      id: pid,
      socketId: socket.id,
      name: cleanName,
      connected: true,
      dice: rollDice(DICE_PER_PLAYER),
      hasRolled: false,
      shakeCount: 0,
      drinks: 0,
      wins: 0
    };
    room.players.push(player);
    room.emptySince = null;

    boundRoomCode = room.code;
    boundPlayerId = pid;
    socket.join(room.code);

    callback?.({ ok: true, code: room.code, playerId: pid });
    broadcastRoom(room);
  });

  socket.on('set_mode', ({ mode }, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.hostId !== boundPlayerId) {
      return callback?.({ ok: false, error: '只有房主可以切换模式' });
    }
    if (room.phase !== 'lobby' && room.phase !== 'revealed') {
      return callback?.({ ok: false, error: '当前对局进行中，无法切换模式' });
    }
    room.mode = mode === 'cup' ? 'cup' : 'turn';
    broadcastRoom(room);
    callback?.({ ok: true });
  });

  socket.on('start_game', (_payload, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.hostId !== boundPlayerId) {
      return callback?.({ ok: false, error: '只有房主可以开始游戏' });
    }
    if (room.mode === 'turn' && room.players.length < MIN_PLAYERS) {
      return callback?.({ ok: false, error: `回合叫点模式至少需要 ${MIN_PLAYERS} 名玩家` });
    }
    startNewRound(room);
    io.to(room.code).emit('game_event', { type: 'round_started', round: room.round });
    broadcastRoom(room);
    callback?.({ ok: true });
  });

  socket.on('roll_dice', (_payload, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room) return callback?.({ ok: false, error: '房间不存在' });
    const player = getPlayer(room, boundPlayerId);
    if (!player) return callback?.({ ok: false, error: '未加入房间' });

    if (room.mode === 'turn' && room.phase !== 'rolling') {
      return callback?.({ ok: false, error: '叫点已开始，不能再重摇骰子' });
    }
    if (room.mode === 'cup' && room.phase !== 'cup_active') {
      return callback?.({ ok: false, error: '请先开始新一局再摇骰子' });
    }

    player.dice = rollDice(DICE_PER_PLAYER);
    player.hasRolled = true;
    player.shakeCount += 1;

    io.to(room.code).emit('player_shook', {
      playerId: player.id,
      playerName: player.name,
      shakeCount: player.shakeCount
    });

    maybeAdvanceToBidding(room);
    broadcastRoom(room);
    callback?.({ ok: true, dice: player.dice });
  });

  socket.on('force_start_bidding', (_payload, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.hostId !== boundPlayerId) {
      return callback?.({ ok: false, error: '只有房主可以操作' });
    }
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
    io.to(room.code).emit('game_event', {
      type: 'bidding_started',
      starterName: room.players[room.currentTurnIndex]?.name || ''
    });
    broadcastRoom(room);
    callback?.({ ok: true });
  });

  socket.on('place_bid', ({ quantity, face, isZhai }, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.mode !== 'turn' || room.phase !== 'bidding') {
      return callback?.({ ok: false, error: '当前不在叫点阶段' });
    }
    const activePlayer = room.players[room.currentTurnIndex];
    if (!activePlayer || activePlayer.id !== boundPlayerId) {
      return callback?.({ ok: false, error: '还没轮到你叫点' });
    }

    const check = validateBid(room.currentBid, { quantity, face, isZhai }, room.players.length);
    if (!check.valid) {
      return callback?.({ ok: false, error: check.reason });
    }

    const bidRecord = {
      ...check.normalizedBid,
      playerId: activePlayer.id,
      playerName: activePlayer.name,
      timestamp: Date.now()
    };
    room.currentBid = bidRecord;
    room.bidHistory.push(bidRecord);
    room.currentTurnIndex = (room.currentTurnIndex + 1) % room.players.length;

    io.to(room.code).emit('game_event', { type: 'bid_placed', bid: bidRecord });
    broadcastRoom(room);
    callback?.({ ok: true });
  });

  socket.on('challenge', (_payload, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.mode !== 'turn' || room.phase !== 'bidding') {
      return callback?.({ ok: false, error: '当前不能开盅' });
    }
    if (!room.currentBid) {
      return callback?.({ ok: false, error: '还没有人叫点，不能直接开盅' });
    }
    const activePlayer = room.players[room.currentTurnIndex];
    if (!activePlayer || activePlayer.id !== boundPlayerId) {
      return callback?.({ ok: false, error: '轮到你时才能开上一家的盅' });
    }

    const result = resolveChallenge(room.players, room.currentBid, activePlayer);
    const loser = getPlayer(room, result.loserId);
    const winner = getPlayer(room, result.winnerId);
    if (loser) loser.drinks += 1;
    if (winner) winner.wins += 1;

    room.revealResult = result;
    room.revealedBy = activePlayer.name;
    room.nextStarterId = result.loserId;
    room.phase = 'revealed';

    io.to(room.code).emit('game_event', { type: 'revealed', result });
    broadcastRoom(room);
    callback?.({ ok: true });
  });

  // 纯电子色盅模式：全员同步开盅
  socket.on('cup_reveal_all', (_payload, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.mode !== 'cup' || room.phase !== 'cup_active') {
      return callback?.({ ok: false, error: '当前无法开盅' });
    }
    const actor = getPlayer(room, boundPlayerId);
    room.phase = 'revealed';
    room.revealedBy = actor ? actor.name : '玩家';
    room.revealResult = null;

    io.to(room.code).emit('game_event', { type: 'cup_revealed', by: room.revealedBy });
    broadcastRoom(room);
    callback?.({ ok: true });
  });

  // 纯电子色盅模式：手动记录某位玩家喝一杯
  socket.on('add_drink', ({ targetPlayerId }, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room) return callback?.({ ok: false, error: '房间不存在' });
    const target = getPlayer(room, targetPlayerId);
    if (!target) return callback?.({ ok: false, error: '玩家不存在' });
    target.drinks += 1;
    broadcastRoom(room);
    callback?.({ ok: true });
  });

  socket.on('next_round', (_payload, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.phase !== 'revealed') {
      return callback?.({ ok: false, error: '当前不能开启下一局' });
    }
    startNewRound(room);
    io.to(room.code).emit('game_event', { type: 'round_started', round: room.round });
    broadcastRoom(room);
    callback?.({ ok: true });
  });

  socket.on('return_lobby', (_payload, callback) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.hostId !== boundPlayerId) {
      return callback?.({ ok: false, error: '只有房主可以返回大厅' });
    }
    room.phase = 'lobby';
    room.currentBid = null;
    room.bidHistory = [];
    room.revealResult = null;
    broadcastRoom(room);
    callback?.({ ok: true });
  });

  socket.on('leave_room', () => {
    handleLeave(true);
  });

  socket.on('disconnect', () => {
    handleLeave(false);
  });

  function handleLeave(explicit) {
    if (!boundRoomCode || !boundPlayerId) return;
    const room = rooms.get(boundRoomCode);
    if (!room) return;

    const idx = room.players.findIndex((p) => p.id === boundPlayerId);
    if (idx === -1) return;

    if (explicit || room.phase === 'lobby') {
      room.players.splice(idx, 1);
      if (room.hostId === boundPlayerId && room.players.length > 0) {
        room.hostId = room.players[0].id;
      }
      if (room.currentTurnIndex >= room.players.length) {
        room.currentTurnIndex = 0;
      }
    } else {
      room.players[idx].connected = false;
      room.players[idx].socketId = null;
    }

    const anyConnected = room.players.some((p) => p.connected);
    if (!anyConnected) {
      room.emptySince = Date.now();
    } else {
      maybeAdvanceToBidding(room);
      broadcastRoom(room);
    }

    socket.leave(boundRoomCode);
    boundRoomCode = null;
    boundPlayerId = null;
  }
});

// 定期清理空房间（超过 10 分钟无人在线）
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (room.emptySince && now - room.emptySince > 10 * 60 * 1000) {
      rooms.delete(code);
    }
  }
}, 60 * 1000);

server.listen(PORT, () => {
  console.log(`Liar's Dice server listening on http://localhost:${PORT}`);
});
