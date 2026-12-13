'use strict';
/*
 * KONKAN-251 game server
 * Run:  node server.js        (no npm install needed)
 * Env:  PORT=3000  DATA_FILE=./data/db.json  CONFIG_FILE=./config.json
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { RealtimeServer } = require('./lib/realtime');
const { Game, teamOf } = require('./lib/game');
const R = require('./lib/rules');
const { Store, profileOf } = require('./lib/store');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');
const CONFIG_FILE = process.env.CONFIG_FILE || path.join(__dirname, 'config.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

let overrides = {};
try { if (fs.existsSync(CONFIG_FILE)) overrides = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) {
  console.error('[config] invalid config.json:', e.message);
}
if (process.env.TURN_SECONDS) overrides.turnSeconds = Number(process.env.TURN_SECONDS);
if (process.env.ROUND_OVER_SECONDS) overrides.roundOverSeconds = Number(process.env.ROUND_OVER_SECONDS);
if (process.env.TARGET_SCORE) overrides.targetScore = Number(process.env.TARGET_SCORE);
const CONFIG = R.loadConfig(overrides);

const store = new Store(DATA_FILE);
const ok = (data) => ({ ok: true, data });
const fail = (code, message) => ({ ok: false, error: { code, message } });

/* =========================================================================
 * HTTP: REST API + static web build
 * ========================================================================= */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, authorization',
  'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
  'access-control-max-age': '86400',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 100_000) req.destroy(); else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

function authUser(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? store.byTokenGet(m[1].trim()) : null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  if (!fs.existsSync(PUBLIC_DIR)) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('KONKAN-251 server is running.');
    return;
  }
  let rel = decodeURIComponent(pathname);
  let file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (path.extname(rel)) { res.writeHead(404); res.end('Not found'); return; }
    file = path.join(PUBLIC_DIR, 'index.html'); // SPA fallback
  }
  const ext = path.extname(file);
  const headers = { 'content-type': MIME[ext] || 'application/octet-stream' };
  headers['cache-control'] = file.includes(`${path.sep}assets${path.sep}`) && !file.endsWith('.json') ? 'public, max-age=86400' : 'no-cache';
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/health') {
    return sendJson(res, 200, ok({ status: 'ok', time: Date.now(), rooms: rooms.size, online: userSockets.size }));
  }
  if (p === '/api/rules' && method === 'GET') return sendJson(res, 200, ok(R.publicConfig(CONFIG)));

  if (p === '/api/auth/guest' && method === 'POST') {
    const body = await readBody(req);
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    if (deviceId.length < 8 || deviceId.length > 100) return sendJson(res, 400, fail('BAD_DEVICE', 'معرّف الجهاز غير صالح'));
    const u = store.guest(deviceId, body.displayName);
    return sendJson(res, 200, ok({ token: u.token, profile: profileOf(u) }));
  }

  if (p.startsWith('/api/rooms/') && method === 'GET') {
    const code = p.slice('/api/rooms/'.length).toUpperCase();
    const room = rooms.get(code);
    if (!room) return sendJson(res, 404, fail('ROOM_NOT_FOUND', 'لا توجد غرفة بهذا الرمز'));
    return sendJson(res, 200, ok({ code: room.code, status: room.status, playerCount: room.players.length }));
  }

  const user = authUser(req);
  if (p === '/api/me' || p.startsWith('/api/me/')) {
    if (!user) return sendJson(res, 401, fail('UNAUTHORIZED', 'انتهت صلاحية الجلسة'));
    if (p === '/api/me' && method === 'GET') return sendJson(res, 200, ok(profileOf(user)));
    if (p === '/api/me' && method === 'PATCH') {
      const body = await readBody(req);
      store.update(user, body);
      // reflect new name in a waiting room
      const room = roomOfUser(user.id);
      if (room) {
        const pl = room.players.find((x) => x.id === user.id);
        if (pl && room.status === 'waiting') { pl.name = user.displayName; broadcastRoom(room); }
      }
      return sendJson(res, 200, ok(profileOf(user)));
    }
    if (p === '/api/me/history' && method === 'GET') {
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 30));
      return sendJson(res, 200, ok(store.historyFor(user.id, limit)));
    }
  }
  return sendJson(res, 404, fail('NOT_FOUND', 'غير موجود'));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
    if (io.handlesPath(url.pathname)) { io.handlePollingRequest(req, res); return; }
    if (url.pathname.startsWith('/api/')) { await handleApi(req, res, url); return; }
    serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error('[http]', e);
    if (!res.headersSent) sendJson(res, 500, fail('SERVER_ERROR', 'خطأ في الخادم'));
  }
});

/* =========================================================================
 * Realtime: rooms, matchmaking, game actions
 * ========================================================================= */
const io = new RealtimeServer(server, {
  authenticate: (auth) => store.byTokenGet(auth && auth.token),
});

const rooms = new Map();        // code -> room
const userRoom = new Map();     // userId -> code
const userSockets = new Map();  // userId -> Set<socket>
const mmQueue = [];             // userIds waiting for random match
const waitingDropTimers = new Map();

function emitToUser(userId, event, data) {
  const set = userSockets.get(userId);
  if (set) for (const s of set) s.emit(event, data);
}
const isOnline = (userId) => (userSockets.get(userId)?.size || 0) > 0;

function newRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let c = '';
    for (let i = 0; i < 6; i++) c += chars[crypto.randomInt(chars.length)];
    if (!rooms.has(c)) return c;
  }
}

function roomOfUser(userId) {
  const code = userRoom.get(userId);
  return code ? rooms.get(code) || null : null;
}

function roomState(room) {
  return {
    code: room.code,
    status: room.status,
    isPrivate: room.isPrivate,
    hostId: room.hostId,
    players: room.players.map((p) => ({
      id: p.id, name: p.name, seat: p.seat, team: teamOf(p.seat), ready: p.ready,
      connected: isOnline(p.id), isHost: p.id === room.hostId,
    })),
    rules: { targetScore: CONFIG.targetScore, taraqMeldThreshold: CONFIG.taraqMeldThreshold, handSize: CONFIG.handSize },
    matchId: room.game ? room.game.matchId : null,
  };
}

function broadcastRoom(room) {
  const st = roomState(room);
  for (const p of room.players) emitToUser(p.id, 'room:state', st);
}

function sendViews(room) {
  const g = room.game;
  if (!g) return;
  g.seats.forEach((s, seat) => {
    if (!s.left && userRoom.get(s.id) === room.code) emitToUser(s.id, 'game:view', g.viewFor(seat));
  });
}

function createRoom(isPrivate, hostId) {
  const room = { code: newRoomCode(), isPrivate, hostId, status: 'waiting', players: [], game: null, createdAt: Date.now() };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(room, user) {
  const taken = new Set(room.players.map((p) => p.seat));
  let seat = 0;
  while (taken.has(seat)) seat++;
  room.players.push({ id: user.id, name: user.displayName, seat, ready: false });
  userRoom.set(user.id, room.code);
  removeFromQueue(user.id);
}

function deleteRoom(room) {
  if (room.game) room.game.destroy();
  if (room.startTimer) clearTimeout(room.startTimer);
  rooms.delete(room.code);
  for (const p of room.players) if (userRoom.get(p.id) === room.code) userRoom.delete(p.id);
}

function maybeStart(room) {
  if (room.status !== 'waiting' || room.startTimer) return;
  if (room.players.length === 4 && room.players.every((p) => p.ready)) {
    room.startTimer = setTimeout(() => {
      room.startTimer = null;
      if (room.status === 'waiting' && room.players.length === 4 && room.players.every((p) => p.ready)) startMatch(room);
    }, 800);
  }
}

function startMatch(room) {
  const bySeat = [...room.players].sort((a, b) => a.seat - b.seat);
  room.status = 'playing';
  room.game = new Game({
    players: bySeat.map((p) => ({ id: p.id, name: p.name })),
    config: CONFIG,
    onUpdate: () => sendViews(room),
    onMatchEnd: (game, result) => onMatchEnd(room, game, result),
  });
  room.game.seats.forEach((s, seat) => { if (!isOnline(s.id)) room.game.setConnected(seat, false); });
  console.log(`[match] ${room.game.matchId} started in room ${room.code}`);
  broadcastRoom(room);
  for (const p of room.players) emitToUser(p.id, 'match:started', { matchId: room.game.matchId, code: room.code });
  sendViews(room);
}

function onMatchEnd(room, game, result) {
  room.status = 'finished';
  const players = game.seats.map((s, seat) => ({ id: s.id, name: s.name, seat, team: s.team, left: s.left }));
  store.addHistory({ id: result.matchId, roomCode: room.code, players, winnerTeam: result.winnerTeam,
    aborted: result.aborted, scoreA: result.scoreA, scoreB: result.scoreB, rounds: result.rounds,
    startedAt: game.startedAt, finishedAt: new Date().toISOString() });
  if (!result.aborted) {
    for (const p of players) {
      const u = store.get(p.id);
      if (!u) continue;
      const teamScore = p.team === 'A' ? result.scoreA : result.scoreB;
      u.stats.matchesPlayed += 1;
      if (result.winnerTeam === p.team) u.stats.matchesWon += 1;
      u.stats.roundsPlayed += result.rounds;
      u.stats.pointsScored += teamScore;
      u.stats.bestTeamScore = Math.max(u.stats.bestTeamScore || 0, teamScore);
    }
    store.save();
  }
  console.log(`[match] ${result.matchId} ended — A ${result.scoreA} / B ${result.scoreB}${result.aborted ? ' (aborted)' : ''}`);
  for (const s of game.seats) if (userRoom.get(s.id) === room.code) emitToUser(s.id, 'match:ended', result);
  broadcastRoom(room);
  // Clean the finished room up after a while.
  setTimeout(() => { if (rooms.get(room.code) === room) deleteRoom(room); }, 10 * 60 * 1000).unref();
}

function leaveRoom(userId, reason) {
  const room = roomOfUser(userId);
  if (!room) return;
  userRoom.delete(userId);
  if (room.status === 'waiting') {
    room.players = room.players.filter((p) => p.id !== userId);
    if (room.startTimer) { clearTimeout(room.startTimer); room.startTimer = null; }
    if (room.players.length === 0) { deleteRoom(room); return; }
    if (room.hostId === userId) room.hostId = room.players[0].id;
    broadcastRoom(room);
    return;
  }
  if (room.status === 'playing' && room.game) {
    const seat = room.game.seats.findIndex((s) => s.id === userId);
    if (seat >= 0) room.game.setLeft(seat);
    console.log(`[room ${room.code}] seat ${seat + 1} left (${reason || 'leave'}) — bot takes over`);
    if (room.game.humansRemaining() < 2) {
      room.game.finishMatch(true);
    }
    return;
  }
  // finished
  room.players = room.players.filter((p) => p.id !== userId);
  if (room.players.every((p) => userRoom.get(p.id) !== room.code)) deleteRoom(room);
}

/* ------------------------------ matchmaking ------------------------------ */
function removeFromQueue(userId) {
  const i = mmQueue.indexOf(userId);
  if (i >= 0) { mmQueue.splice(i, 1); broadcastQueue(); }
}

function broadcastQueue() {
  for (const id of mmQueue) emitToUser(id, 'mm:status', { waiting: mmQueue.length });
}

function processQueue() {
  while (mmQueue.length >= 4) {
    const ids = mmQueue.splice(0, 4);
    const room = createRoom(false, ids[0]);
    for (const id of ids) {
      const u = store.get(id);
      addPlayer(room, u);
    }
    room.players.forEach((p) => { p.ready = true; });
    for (const id of ids) emitToUser(id, 'mm:status', { waiting: 4, roomCode: room.code });
    startMatch(room);
  }
  broadcastQueue();
}

/* ------------------------------ connections ------------------------------ */
io.on('connection', (socket) => {
  const user = socket.user;
  if (!userSockets.has(user.id)) userSockets.set(user.id, new Set());
  userSockets.get(user.id).add(socket);
  if (waitingDropTimers.has(user.id)) { clearTimeout(waitingDropTimers.get(user.id)); waitingDropTimers.delete(user.id); }

  // Resume: send current room / game
  const room = roomOfUser(user.id);
  if (room) {
    if (room.game && room.status === 'playing') {
      const seat = room.game.seats.findIndex((s) => s.id === user.id);
      if (seat >= 0) {
        room.game.setConnected(seat, true);
        socket.emit('game:view', room.game.viewFor(seat));
      }
    } else if (room.status === 'waiting') {
      broadcastRoom(room);
    }
  }

  const requireRoom = () => roomOfUser(user.id);

  socket.on('room:create', (data, ack) => {
    if (roomOfUser(user.id)) leaveRoom(user.id, 'switch');
    const room = createRoom(data?.isPrivate !== false, user.id);
    addPlayer(room, user);
    broadcastRoom(room);
    ack(ok(roomState(room)));
  });

  socket.on('room:join', (data, ack) => {
    const code = String(data?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const room = rooms.get(code);
    if (!room) return ack(fail('ROOM_NOT_FOUND', 'لا توجد غرفة بهذا الرمز'));
    if (room.players.some((p) => p.id === user.id)) {
      userRoom.set(user.id, room.code);
      if (room.game && room.status === 'playing') {
        const seat = room.game.seats.findIndex((s) => s.id === user.id);
        if (seat >= 0 && !room.game.seats[seat].left) socket.emit('game:view', room.game.viewFor(seat));
      }
      broadcastRoom(room);
      return ack(ok(roomState(room)));
    }
    if (room.status !== 'waiting') return ack(fail('ROOM_STARTED', 'المباراة في هذه الغرفة بدأت بالفعل'));
    if (room.players.length >= 4) return ack(fail('ROOM_FULL', 'الغرفة ممتلئة'));
    if (roomOfUser(user.id)) leaveRoom(user.id, 'switch');
    addPlayer(room, user);
    broadcastRoom(room);
    ack(ok(roomState(room)));
  });

  socket.on('room:leave', (_d, ack) => {
    leaveRoom(user.id, 'leave');
    removeFromQueue(user.id);
    ack(ok(null));
  });

  socket.on('room:ready', (data, ack) => {
    const room = requireRoom();
    if (!room) return ack(fail('NO_ROOM', 'لست في غرفة'));
    if (room.status !== 'waiting') return ack(fail('ROOM_STARTED', 'المباراة بدأت'));
    const p = room.players.find((x) => x.id === user.id);
    p.ready = !!data?.ready;
    if (!p.ready && room.startTimer) { clearTimeout(room.startTimer); room.startTimer = null; }
    broadcastRoom(room);
    maybeStart(room);
    ack(ok(roomState(room)));
  });

  socket.on('room:kick', (data, ack) => {
    const room = requireRoom();
    if (!room) return ack(fail('NO_ROOM', 'لست في غرفة'));
    if (room.hostId !== user.id) return ack(fail('NOT_HOST', 'فقط صاحب الغرفة يمكنه الإخراج'));
    if (room.status !== 'waiting') return ack(fail('ROOM_STARTED', 'لا يمكن الإخراج بعد بدء المباراة'));
    const target = data?.playerId;
    if (!target || target === user.id || !room.players.some((p) => p.id === target)) {
      return ack(fail('BAD_PLAYER', 'لاعب غير موجود'));
    }
    leaveRoom(target, 'kicked');
    emitToUser(target, 'room:closed', { reason: 'kicked', code: room.code });
    ack(ok(rooms.has(room.code) ? roomState(room) : null));
  });

  socket.on('mm:join', (_d, ack) => {
    const room = roomOfUser(user.id);
    if (room && room.status === 'playing') return ack(fail('IN_MATCH', 'أنت في مباراة جارية'));
    if (room) leaveRoom(user.id, 'matchmaking');
    if (!mmQueue.includes(user.id)) mmQueue.push(user.id);
    ack(ok({ waiting: Math.min(mmQueue.length, 4) }));
    processQueue();
  });

  socket.on('mm:cancel', (_d, ack) => {
    removeFromQueue(user.id);
    ack(ok(null));
  });

  socket.on('game:action', (data, ack) => {
    const room = requireRoom();
    if (!room || !room.game || room.status !== 'playing') return ack(fail('NO_MATCH', 'لا توجد مباراة جارية'));
    const seat = room.game.seats.findIndex((s) => s.id === user.id);
    if (seat < 0 || room.game.seats[seat].left) return ack(fail('NOT_IN_MATCH', 'لست لاعباً في هذه المباراة'));
    const res = room.game.action(seat, data?.action);
    ack(res);
  });

  socket.on('game:sync', (_d, ack) => {
    const room = requireRoom();
    if (!room || !room.game) return ack(fail('NO_MATCH', 'لا توجد مباراة جارية'));
    const seat = room.game.seats.findIndex((s) => s.id === user.id);
    if (seat < 0) return ack(fail('NOT_IN_MATCH', 'لست لاعباً في هذه المباراة'));
    const view = room.game.viewFor(seat);
    socket.emit('game:view', view);
    ack(ok(view));
  });

  socket.on('disconnect', () => {
    const set = userSockets.get(user.id);
    if (set) { set.delete(socket); if (set.size === 0) userSockets.delete(user.id); }
    if (isOnline(user.id)) return;
    removeFromQueue(user.id);
    const r = roomOfUser(user.id);
    if (!r) return;
    if (r.status === 'playing' && r.game) {
      const seat = r.game.seats.findIndex((s) => s.id === user.id);
      if (seat >= 0) r.game.setConnected(seat, false);
    } else if (r.status === 'waiting') {
      const p = r.players.find((x) => x.id === user.id);
      if (p) p.ready = false;
      broadcastRoom(r);
      // drop from a waiting room if not back within 60 s
      waitingDropTimers.set(user.id, setTimeout(() => {
        waitingDropTimers.delete(user.id);
        if (!isOnline(user.id)) leaveRoom(user.id, 'timeout');
      }, 60_000));
    }
  });
});

/* ========================================================================= */
server.listen(PORT, HOST, () => {
  console.log(`KONKAN-251 server listening on http://${HOST}:${PORT}`);
  console.log(`  web build: ${fs.existsSync(PUBLIC_DIR) ? PUBLIC_DIR : '(none)'}`);
  console.log(`  data file: ${DATA_FILE}`);
});

function shutdown() {
  console.log('Saving data and shutting down…');
  store.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { server, rooms, CONFIG };
