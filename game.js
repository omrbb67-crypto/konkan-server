'use strict';
// KONKAN-251 server — single-file build. Run: node server.js
const __mods={};const __cache={};
function __req(n){if(__cache[n])return __cache[n].exports;const m={exports:{}};__cache[n]=m;__mods[n](m,m.exports);return m.exports;}
__mods["rules"]=function(module,exports){
/*
 * KONKAN-251 rules + meld validation.
 * The validation functions are a faithful port of the ones bundled in the
 * client, so the "✓" hint in the app and the server always agree.
 */

const DEFAULT_CONFIG = Object.freeze({
  targetScore: 251,
  handSize: 11,
  morPerTeam: 11,          // 22-card mor split 11 per team
  decks: 2,
  jokers: 4,
  taraqMeldThreshold: 30,  // team meld points needed before anyone can go out
  minRunLength: 3,
  minSetLength: 3,
  maxSetLength: 8,
  setRanks: ['3', 'A'],
  setTwoNaturalRanks: ['A', '3'], // 2 naturals + 1 wild allowed (A+A+J, 3+3+J)
  wildRanks: ['2'],
  naturalTwoInRun: true,
  aceHighRuns: false,
  allowPureJokerMeld: false,
  pureJokerMeldSize: 7,
  allowMorDraw: true,
  cardValues: { 3: 0.5, 4: 0.5, 5: 0.5, 6: 0.5, 7: 0.5, 8: 1, 9: 1, 10: 1, J: 1, Q: 1, K: 1, A: 1.5, 2: 1, JK: 1 },
  bonuses: {
    sevenCardRun: 20,
    sixCardsPlusWildRun: 10,
    sevenSameRankSet: 30,
    sixSameRankPlusJokerSet: 15,
    sevenJokers: 40,
  },
  turnSeconds: 45,
  disconnectedTurnSeconds: 10,
  botTurnMs: 1200,
  roundOverSeconds: 8,
  maxRounds: 40,           // safety cap: highest total wins after this many rounds
});

const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function loadConfig(overrides = {}) {
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  for (const [k, v] of Object.entries(overrides || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof cfg[k] === 'object' && !Array.isArray(cfg[k])) {
      cfg[k] = { ...cfg[k], ...v };
    } else {
      cfg[k] = v;
    }
  }
  return cfg;
}

/* ---------- card helpers (same semantics as the client) ---------- */
const isJoker = (c) => c.suit === 'joker' || c.rank === 'JK';

function rankNum(r, aceHigh = false) {
  if (r === 'JK') return 0;
  if (r === 'A') return aceHigh ? 14 : 1;
  if (r === 'J') return 11;
  if (r === 'Q') return 12;
  if (r === 'K') return 13;
  return Number(r);
}

const cardHalves = (c, values) => Math.round((values[c.rank] ?? 0) * 2);
const isWild = (c, cfg) => isJoker(c) || cfg.wildRanks.includes(c.rank);

function fail(reason) { return { valid: false, reason, wildCardIds: [], naturalIds: [] }; }

function validateMeld(cards, cfg) {
  if (cards.length === 0) return fail('EMPTY_MELD');
  if (new Set(cards.map((c) => c.id)).size !== cards.length) return fail('DUPLICATE_CARD');
  if (cards.every(isJoker)) {
    return cfg.allowPureJokerMeld && cards.length === cfg.pureJokerMeldSize
      ? { valid: true, kind: 'jokers', wildCardIds: [], naturalIds: cards.map((c) => c.id),
          valueHalves: cards.reduce((s, c) => s + cardHalves(c, cfg.cardValues), 0) }
      : fail('JOKER_MELD_NOT_ALLOWED');
  }
  const set = validateSet(cards, cfg);
  const run = validateRun(cards, cfg);
  if (set.valid && run.valid) return set.wildCardIds.length <= run.wildCardIds.length ? set : run;
  if (set.valid) return set;
  if (run.valid) return run;
  return fail(set.reason ?? run.reason ?? 'NOT_A_MELD');
}

function validateSet(cards, cfg) {
  if (cards.length < cfg.minSetLength) return fail('SET_TOO_SHORT');
  if (cards.length > cfg.maxSetLength) return fail('SET_TOO_LONG');
  const naturals = cards.filter((c) => !isWild(c, cfg));
  const wilds = cards.filter((c) => isWild(c, cfg));
  if (naturals.length === 0) return fail('SET_NEEDS_NATURAL');
  const rank = naturals[0].rank;
  if (!naturals.every((c) => c.rank === rank)) return fail('SET_MIXED_RANKS');
  if (!cfg.setRanks.includes(rank)) return fail('SET_RANK_NOT_ALLOWED');
  const twoPlusWild = (cfg.setTwoNaturalRanks || []).includes(rank) && naturals.length === 2 && wilds.length === 1;
  if (naturals.length < cfg.minSetLength && !twoPlusWild) return fail('SET_NEEDS_THREE_NATURAL');
  return {
    valid: true, kind: 'set',
    wildCardIds: wilds.map((c) => c.id), naturalIds: naturals.map((c) => c.id),
    valueHalves: cards.reduce((s, c) => s + cardHalves(c, cfg.cardValues), 0),
  };
}

function validateRun(cards, cfg) {
  if (cards.length < cfg.minRunLength) return fail('RUN_TOO_SHORT');
  const jokers = cards.filter(isJoker);
  const twos = cards.filter((c) => !isJoker(c) && c.rank === '2');
  const others = cards.filter((c) => !isJoker(c) && c.rank !== '2');
  if (others.length === 0) return fail('RUN_NEEDS_NATURAL');
  const suit = others[0].suit;
  if (!others.every((c) => c.suit === suit)) return fail('RUN_MIXED_SUITS');
  const sameSuitTwos = twos.filter((c) => c.suit === suit);
  const otherTwos = twos.filter((c) => c.suit !== suit);
  const maxNatTwos = cfg.naturalTwoInRun ? sameSuitTwos.length : 0;

  for (let u = maxNatTwos; u >= 0; u--) {
    const natTwos = sameSuitTwos.slice(0, u);
    const wildPool = [...sameSuitTwos.slice(u), ...otherTwos];
    const wildCount = wildPool.length + jokers.length;
    const naturalCount = cards.length - wildCount;
    const naturals = [...others, ...natTwos];
    if (naturals.length !== naturalCount) continue;
    const nums = naturals.map((c) => rankNum(c.rank, cfg.aceHighRuns));
    if (new Set(nums).size !== nums.length) continue;
    const lo = Math.min(...nums);
    const hi = Math.max(...nums);
    const gapsAvailable = cards.length - nums.length;
    const len = cards.length;
    let best = null;
    for (let start = Math.max(1, hi - len + 1); start <= lo; start++) {
      const end = start + len - 1;
      if (end > 13 || end < hi || start > lo) continue;
      const covered = nums.filter((n) => n >= start && n <= end).length;
      const gaps = len - covered;
      if (gaps === gapsAvailable && (!best || gaps < best.gapsNeeded)) best = { start, gapsNeeded: gaps };
    }
    if (!best || [...wildPool, ...jokers].slice(0, gapsAvailable).length !== gapsAvailable) continue;
    const byPos = new Map();
    naturals.forEach((c) => byPos.set(rankNum(c.rank, cfg.aceHighRuns), c));
    const sequence = [];
    const fillers = [...wildPool, ...jokers];
    for (let pos = best.start; pos < best.start + len; pos++) {
      const c = byPos.get(pos);
      if (c) sequence.push({ position: pos, cardId: c.id });
      else {
        const f = fillers.shift();
        if (!f) break;
        sequence.push({ position: pos, cardId: f.id });
      }
    }
    if (sequence.length !== len) continue;
    const wildIds = sequence
      .map((s) => cards.find((c) => c.id === s.cardId))
      .filter((c) => isWild(c, cfg) && !naturals.some((n) => n.id === c.id))
      .map((c) => c.id);
    return {
      valid: true, kind: 'run',
      wildCardIds: [...new Set(wildIds)], naturalIds: naturals.map((c) => c.id),
      sequence, valueHalves: cards.reduce((s, c) => s + cardHalves(c, cfg.cardValues), 0),
    };
  }
  return fail('RUN_NOT_CONSECUTIVE');
}

/** Bonus points (whole points) for a validated meld. */
function meldBonus(kind, cardCount, wildCount, cfg) {
  const b = cfg.bonuses;
  if (kind === 'jokers') return cardCount >= 7 ? b.sevenJokers : 0;
  if (cardCount < 7) return 0;
  if (kind === 'run') return wildCount === 0 ? b.sevenCardRun : wildCount === 1 ? b.sixCardsPlusWildRun : 0;
  if (kind === 'set') return wildCount === 0 ? b.sevenSameRankSet : wildCount === 1 ? b.sixSameRankPlusJokerSet : 0;
  return 0;
}

/** Order the meld's cards for display (runs by position, sets naturals first). */
function orderMeldCards(cards, result) {
  if (result.kind === 'run' && result.sequence) {
    return result.sequence.map((s) => cards.find((c) => c.id === s.cardId));
  }
  const wild = new Set(result.wildCardIds);
  return [...cards.filter((c) => !wild.has(c.id)), ...cards.filter((c) => wild.has(c.id))];
}

const REASON_AR = {
  EMPTY_MELD: 'لم تختر أي بطاقة',
  DUPLICATE_CARD: 'بطاقة مكررة',
  JOKER_MELD_NOT_ALLOWED: 'طلب الجوكرات وحدها غير مسموح',
  SET_TOO_SHORT: 'المجموعة تحتاج ٣ بطاقات على الأقل',
  SET_TOO_LONG: 'المجموعة أطول من المسموح',
  SET_NEEDS_NATURAL: 'المجموعة تحتاج بطاقات أصلية',
  SET_MIXED_RANKS: 'المجموعة يجب أن تكون من نفس الرتبة',
  SET_RANK_NOT_ALLOWED: 'المجموعات مسموحة فقط من الـ ٣ أو الآسات',
  SET_NEEDS_THREE_NATURAL: 'المجموعة تحتاج ٣ بطاقات أصلية على الأقل',
  RUN_TOO_SHORT: 'التسلسل يحتاج ٣ بطاقات على الأقل',
  RUN_NEEDS_NATURAL: 'التسلسل يحتاج بطاقات أصلية',
  RUN_MIXED_SUITS: 'التسلسل يجب أن يكون من نفس النوع',
  RUN_NOT_CONSECUTIVE: 'البطاقات غير متتالية',
  NOT_A_MELD: 'هذا ليس طلباً صحيحاً',
};

function buildDeck(cfg) {
  const deck = [];
  for (let d = 0; d < cfg.decks; d++) {
    for (const suit of SUITS) for (const rank of RANKS) deck.push({ id: `d${d}-${suit}-${rank}`, suit, rank });
  }
  for (let j = 1; j <= cfg.jokers; j++) deck.push({ id: `joker-${j}`, suit: 'joker', rank: 'JK', jokerIndex: j });
  return deck;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = require('crypto').randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Settings the client reads from view.config and /api/rules. */
function publicConfig(cfg) {
  const keys = ['targetScore', 'handSize', 'morPerTeam', 'taraqMeldThreshold', 'minRunLength', 'minSetLength',
    'maxSetLength', 'setRanks', 'setTwoNaturalRanks', 'wildRanks', 'naturalTwoInRun', 'aceHighRuns', 'allowPureJokerMeld',
    'pureJokerMeldSize', 'allowMorDraw', 'cardValues', 'bonuses', 'turnSeconds', 'decks', 'jokers'];
  const out = {};
  for (const k of keys) out[k] = cfg[k];
  return out;
}

module.exports = {
  DEFAULT_CONFIG, loadConfig, publicConfig, validateMeld, meldBonus, orderMeldCards,
  isJoker, isWild, cardHalves, buildDeck, shuffle, REASON_AR,
};

};
__mods["realtime"]=function(module,exports){
/*
 * Minimal socket.io-compatible server (Engine.IO v4 + Socket.IO v5 protocol)
 * over a built-in WebSocket implementation. No external dependencies.
 *
 * Supports what the KONKAN-251 client uses:
 *   - websocket transport, default namespace "/"
 *   - auth payload on connect ({ token })
 *   - events with acknowledgements (client -> server)
 *   - events from server -> client
 */
const crypto = require('crypto');
const { EventEmitter } = require('events');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 1_000_000;
const PING_INTERVAL = 25000;
const PING_TIMEOUT = 20000;

/* ------------------------------------------------------------------ */
/* WebSocket (RFC 6455) — server side, text frames                     */
/* ------------------------------------------------------------------ */
class WsConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.fragments = null;
    this.closed = false;
    socket.on('data', (d) => this._feed(d));
    socket.on('close', () => this._onClose());
    socket.on('error', () => this._onClose());
  }

  _feed(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        if (this.buf.readUInt32BE(2) !== 0) return this.destroy();
        len = this.buf.readUInt32BE(6);
        off = 10;
      }
      if (len > MAX_PAYLOAD) return this.destroy();
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < off + maskLen + len) return;
      let payload = Buffer.from(this.buf.subarray(off + maskLen, off + maskLen + len));
      if (masked) {
        const m = this.buf.subarray(off, off + 4);
        for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3];
      }
      this.buf = this.buf.subarray(off + maskLen + len);
      this._frame(fin, op, payload);
      if (this.closed) return;
    }
  }

  _frame(fin, op, payload) {
    if (op === 0x8) { // close
      this._writeFrame(0x8, payload.subarray(0, 2));
      this.destroy();
      return;
    }
    if (op === 0x9) { this._writeFrame(0xA, payload); return; } // ping -> pong
    if (op === 0xA) return; // pong
    if (op === 0x1 || op === 0x2) this.fragments = [payload];
    else if (op === 0x0 && this.fragments) this.fragments.push(payload);
    else return;
    if (fin) {
      const data = Buffer.concat(this.fragments);
      this.fragments = null;
      if (data.length > MAX_PAYLOAD) return this.destroy();
      this.emit('message', data.toString('utf8'));
    }
  }

  _writeFrame(op, payload) {
    if (this.closed || this.socket.destroyed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | op, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | op; header[1] = 126; header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | op; header[1] = 127;
      header.writeUInt32BE(0, 2); header.writeUInt32BE(len, 6);
    }
    this.socket.write(Buffer.concat([header, payload]));
  }

  send(text) { this._writeFrame(0x1, Buffer.from(text, 'utf8')); }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    try { this.socket.end(); } catch {}
    setTimeout(() => { try { this.socket.destroy(); } catch {} }, 1000).unref();
    this.emit('close');
  }

  _onClose() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }
}

/* ------------------------------------------------------------------ */
/* Socket.IO packet helpers                                            */
/* ------------------------------------------------------------------ */
function parseSioPacket(str) {
  let i = 0;
  const type = Number(str[i++]);
  let nsp = '/';
  if (str[i] === '/') {
    const c = str.indexOf(',', i);
    if (c < 0) { nsp = str.slice(i); i = str.length; } else { nsp = str.slice(i, c); i = c + 1; }
  }
  let id = '';
  while (i < str.length && str[i] >= '0' && str[i] <= '9') id += str[i++];
  let data;
  if (i < str.length) data = JSON.parse(str.slice(i));
  return { type, nsp, id: id ? Number(id) : undefined, data };
}

/* ------------------------------------------------------------------ */
/* Client socket (one per connection)                                  */
/* ------------------------------------------------------------------ */
class ClientSocket {
  constructor(ws, server) {
    this.id = crypto.randomBytes(10).toString('base64url');
    this.ws = ws;
    this.server = server;
    this.handlers = new Map();
    this.connected = false;
    this.data = {};
    this._disconnectHandlers = [];
    this._lastPong = Date.now();

    ws.send('0' + JSON.stringify({
      sid: this.id, upgrades: [], pingInterval: PING_INTERVAL, pingTimeout: PING_TIMEOUT, maxPayload: MAX_PAYLOAD,
    }));
    this._ping = setInterval(() => {
      if (Date.now() - this._lastPong > PING_INTERVAL + PING_TIMEOUT) { this.ws.destroy(); return; }
      this.ws.send('2');
    }, PING_INTERVAL);
    ws.on('message', (m) => this._onEngine(m));
    ws.on('close', () => this._onClose());
  }

  _onEngine(msg) {
    const t = msg[0];
    if (t === '3') { this._lastPong = Date.now(); return; }
    if (t === '2') { this.ws.send('3' + msg.slice(1)); return; }
    if (t === '1') { this.ws.destroy(); return; }
    if (t !== '4') return;
    this._lastPong = Date.now();
    let p;
    try { p = parseSioPacket(msg.slice(1)); } catch { return; }
    if (p.nsp !== '/') {
      if (p.type === 0) this.ws.send('44' + p.nsp + ',' + JSON.stringify({ message: 'Invalid namespace' }));
      return;
    }
    if (p.type === 0) return this._onConnect(p.data || {});
    if (p.type === 1) { this.ws.destroy(); return; }
    if (p.type === 2 && this.connected && Array.isArray(p.data)) return this._onEvent(p);
  }

  _onConnect(auth) {
    if (this.connected) return;
    let user = null;
    try { user = this.server.authenticate(auth); } catch { user = null; }
    if (!user) {
      this.ws.send('44' + JSON.stringify({ message: 'UNAUTHORIZED' }));
      return;
    }
    this.user = user;
    this.isVoice = !!(auth && auth.voice);
    this.connected = true;
    this.ws.send('40' + JSON.stringify({ sid: this.id }));
    this.server.emit('connection', this);
  }

  _onEvent(p) {
    const [name, ...args] = p.data;
    const handler = this.handlers.get(name);
    let acked = false;
    const ack = (resp) => {
      if (p.id === undefined || acked) return;
      acked = true;
      this.ws.send('43' + p.id + JSON.stringify([resp === undefined ? null : resp]));
    };
    if (!handler) { ack({ ok: false, error: { code: 'UNKNOWN_EVENT', message: 'طلب غير معروف' } }); return; }
    Promise.resolve()
      .then(() => handler(args[0], ack))
      .catch((err) => {
        console.error('[socket] handler error', name, err);
        ack({ ok: false, error: { code: 'SERVER_ERROR', message: 'خطأ في الخادم' } });
      });
  }

  on(event, fn) {
    if (event === 'disconnect') this._disconnectHandlers.push(fn);
    else this.handlers.set(event, fn);
    return this;
  }

  emit(event, data) {
    if (!this.connected) return;
    this.ws.send('42' + JSON.stringify(data === undefined ? [event] : [event, data]));
  }

  disconnect() { this.ws.destroy(); }

  _onClose() {
    clearInterval(this._ping);
    const was = this.connected;
    this.connected = false;
    if (was) for (const fn of this._disconnectHandlers) { try { fn(); } catch (e) { console.error(e); } }
  }
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */
class RealtimeServer extends EventEmitter {
  constructor(httpServer, { authenticate, path = '/socket.io' }) {
    super();
    this.authenticate = authenticate;
    this.path = path.replace(/\/$/, '');
    httpServer.on('upgrade', (req, socket, head) => this._upgrade(req, socket, head));
  }

  handlesPath(pathname) {
    return pathname === this.path || pathname === this.path + '/';
  }

  _upgrade(req, socket, head) {
    const url = new URL(req.url, 'http://localhost');
    const key = req.headers['sec-websocket-key'];
    if (!this.handlesPath(url.pathname) || url.searchParams.get('transport') !== 'websocket' || !key ||
        (req.headers.upgrade || '').toLowerCase() !== 'websocket') {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    if (url.searchParams.get('EIO') !== '4') {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);
    const ws = new WsConnection(socket);
    // eslint-disable-next-line no-new
    new ClientSocket(ws, this);
    if (head && head.length) ws._feed(head);
  }

  /** Long-polling is not supported; answer like socket.io does for an unknown transport. */
  handlePollingRequest(req, res) {
    res.writeHead(400, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify({ code: 0, message: 'Transport unknown' }));
  }
}

module.exports = { RealtimeServer, parseSioPacket };

};
__mods["store"]=function(module,exports){
/*
 * JSON store for players, accounts, wallets and match history.
 * Persistence: local file (fast) + optional private GitHub repo (survives Render restarts).
 *   GH_TOKEN  fine-grained token with "Contents: read & write" on the data repo
 *   GH_REPO   owner/repo   (e.g. omrbb67-crypto/konkan-data)
 *   GH_PATH   file path in the repo (default db.json)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const emptyStats = () => ({ matchesPlayed: 0, matchesWon: 0, roundsPlayed: 0, pointsScored: 0, bestTeamScore: 0 });
const START_COINS = 40;
const WIN_COINS = 10;
const LOSS_COINS = 2;
const EMAIL_DOMAIN = 'konkan';

// Shop catalogue (prices must match the app)
const CATALOG = {
  'fr-none': ['frame', 0], 'fr-silver': ['frame', 40], 'fr-gold': ['frame', 100], 'fr-emerald': ['frame', 140],
  'fr-fire': ['frame', 180], 'fr-diamond': ['frame', 260], 'fr-rainbow': ['frame', 360],
  'tb-classic': ['table', 0], 'tb-royal': ['table', 60], 'tb-red': ['table', 80], 'tb-purple': ['table', 100],
  'tb-black': ['table', 160], 'tb-sand': ['table', 120],
  'back-teal': ['back', 0], 'back-midnight': ['back', 30], 'back-emerald': ['back', 30], 'back-crimson': ['back', 30],
  'back-kk-black': ['back', 90], 'back-kk-gold': ['back', 140], 'back-kk-purple': ['back', 90],
};

const GH = {
  token: (process.env.GH_TOKEN || '').trim(),
  repo: (process.env.GH_REPO || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, ''),
  path: (process.env.GH_PATH || 'db.json').trim(),
  api: (process.env.GH_API || 'https://api.github.com').replace(/\/$/, ''),
};
GH.enabled = !!(GH.token && GH.repo);

function ghHeaders(accept) {
  return { authorization: 'Bearer ' + GH.token, accept: accept || 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28', 'user-agent': 'konkan-server', 'content-type': 'application/json' };
}
async function ghGet() {
  const url = `${GH.api}/repos/${GH.repo}/contents/${encodeURIComponent(GH.path)}`;
  const r = await fetch(url, { headers: ghHeaders() });
  if (r.status === 404) return { status: 404 };
  if (!r.ok) throw new Error('GitHub GET ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  let text;
  if (j.content && j.encoding === 'base64') text = Buffer.from(j.content, 'base64').toString('utf8');
  else {
    const raw = await fetch(url, { headers: ghHeaders('application/vnd.github.raw+json') });
    if (!raw.ok) throw new Error('GitHub RAW ' + raw.status);
    text = await raw.text();
  }
  return { status: 200, sha: j.sha, text };
}
async function ghPut(text, sha) {
  const url = `${GH.api}/repos/${GH.repo}/contents/${encodeURIComponent(GH.path)}`;
  const body = { message: 'konkan db ' + new Date().toISOString(), content: Buffer.from(text, 'utf8').toString('base64') };
  if (sha) body.sha = sha;
  const r = await fetch(url, { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, sha: j && j.content && j.content.sha };
}

function hashPassword(pw, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return salt + ':' + h;
}
function checkPassword(pw, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, h] = stored.split(':');
  const a = Buffer.from(crypto.scryptSync(String(pw), salt, 32).toString('hex'));
  const b = Buffer.from(h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

class Store {
  constructor(file) {
    this.file = file;
    this.data = { users: {}, history: [], devices: {} };
    try {
      if (fs.existsSync(file)) this.data = this.normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      console.error('[store] could not read data file, starting fresh:', e.message);
    }
    this.index();
    this.saveTimer = null;
    this.remoteOk = !GH.enabled;   // never push to GitHub until we have loaded from it
    this.sha = null;
    this.dirty = false;
    this.pushing = null;
  }

  normalize(d) {
    d = d && typeof d === 'object' ? d : {};
    return { users: d.users || {}, history: Array.isArray(d.history) ? d.history : [], devices: d.devices || {} };
  }

  index() {
    this.byDevice = new Map();
    this.byToken = new Map();
    this.byUsername = new Map();
    for (const u of Object.values(this.data.users)) {
      if (u.deviceId) this.byDevice.set(u.deviceId, u);
      this.byToken.set(u.token, u);
      if (u.username) this.byUsername.set(u.username, u);
    }
  }

  async init() {
    if (!GH.enabled) { console.log('[store] GitHub persistence OFF (set GH_TOKEN + GH_REPO to keep accounts)'); return; }
    for (let attempt = 1; attempt <= 6 && !this.remoteOk; attempt++) {
      try {
        const r = await ghGet();
        if (r.status === 404) {
          console.log(`[store] ${GH.repo}/${GH.path} not found — it will be created`);
          this.remoteOk = true; this.dirty = true;
        } else {
          this.data = this.normalize(JSON.parse(r.text));
          this.sha = r.sha;
          this.index();
          this.remoteOk = true;
          this.flushLocal();
          console.log(`[store] loaded ${Object.keys(this.data.users).length} players from GitHub`);
        }
      } catch (e) {
        console.error(`[store] GitHub load failed (try ${attempt}):`, e.message);
        await new Promise((res) => setTimeout(res, 1500 * attempt));
      }
    }
    if (!this.remoteOk) console.error('[store] could not load from GitHub — NOT saving to GitHub this run (protects your data)');
    this.prune();
    setInterval(() => { this.pushRemote().catch(() => {}); }, 20000).unref();
  }

  // drop throw-away guests (never played, no account) older than 7 days
  prune() {
    const cutoff = Date.now() - 7 * 864e5;
    let n = 0;
    for (const [id, u] of Object.entries(this.data.users)) {
      if (!u.username && !(u.stats && u.stats.matchesPlayed) && !u.photo && Date.parse(u.createdAt || 0) < cutoff) {
        delete this.data.users[id]; n++;
      }
    }
    if (n) { this.index(); this.save(); console.log('[store] pruned', n, 'old guests'); }
  }

  save() {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flushLocal(); }, 1000);
  }
  flush() { this.flushLocal(); }

  flushLocal() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[store] save failed:', e.message);
    }
  }

  async pushRemote(force) {
    if (!GH.enabled || !this.remoteOk) return;
    if (!this.dirty && !force) return;
    if (this.pushing) return this.pushing;
    this.pushing = (async () => {
      this.dirty = false;
      const text = JSON.stringify(this.data);
      try {
        let r = await ghPut(text, this.sha);
        if (r.status === 409 || r.status === 422) {        // sha out of date: refresh and retry once
          const cur = await ghGet().catch(() => null);
          this.sha = cur && cur.sha;
          r = await ghPut(text, this.sha);
        }
        if (r.status === 200 || r.status === 201) this.sha = r.sha;
        else { this.dirty = true; console.error('[store] GitHub save failed:', r.status); }
      } catch (e) {
        this.dirty = true; console.error('[store] GitHub save error:', e.message);
      } finally { this.pushing = null; }
    })();
    return this.pushing;
  }

  newUser(deviceId, displayName) {
    const u = {
      id: 'u_' + crypto.randomBytes(8).toString('hex'),
      deviceId,
      token: crypto.randomBytes(24).toString('base64url'),
      displayName: cleanName(displayName) || 'لاعب ' + (1000 + crypto.randomInt(9000)),
      avatar: 'default',
      stats: emptyStats(),
      coins: START_COINS, owned: [], equipped: {},
      createdAt: new Date().toISOString(),
    };
    this.data.users[u.id] = u;
    this.byDevice.set(deviceId, u);
    this.byToken.set(u.token, u);
    this.data.devices[deviceId] = u.id;
    this.save();
    return u;
  }

  guest(deviceId, displayName) {
    const mapped = this.data.devices[deviceId];
    if (mapped && mapped !== '__new__' && this.data.users[mapped]) return this.wallet(this.data.users[mapped]);
    if (mapped !== '__new__') { const u = this.byDevice.get(deviceId); if (u) return this.wallet(u); }
    return this.newUser(deviceId, displayName);
  }

  wallet(u) {
    if (typeof u.coins !== 'number') u.coins = START_COINS;
    if (!Array.isArray(u.owned)) u.owned = [];
    if (!u.equipped || typeof u.equipped !== 'object') u.equipped = {};
    return u;
  }

  /* ---------------- accounts ---------------- */
  register(u, username, password) {
    const name = String(username || '').trim().toLowerCase().replace(/@.*$/, '');
    if (u.username) return { error: ['HAS_ACCOUNT', 'عندك حساب مسجّل: ' + u.username + '@' + EMAIL_DOMAIN] };
    if (!/^[a-z0-9_.]{3,20}$/.test(name)) return { error: ['BAD_USERNAME', 'اسم الحساب: 3 إلى 20 حرف إنكليزي أو رقم'] };
    if (typeof password !== 'string' || password.length < 4 || password.length > 64) return { error: ['BAD_PASSWORD', 'الرمز لازم يكون 4 أحرف أو أكثر'] };
    if (this.byUsername.has(name)) return { error: ['TAKEN', 'هذا الاسم مأخوذ، اختار غيره'] };
    u.username = name;
    u.pass = hashPassword(password);
    this.byUsername.set(name, u);
    this.save(); this.pushRemote(true).catch(() => {});
    return { user: u };
  }

  login(username, password, deviceId) {
    const name = String(username || '').trim().toLowerCase().replace(/@.*$/, '');
    const u = this.byUsername.get(name);
    if (!u || !checkPassword(password, u.pass)) return { error: ['BAD_LOGIN', 'اسم الحساب أو الرمز غلط'] };
    if (deviceId) this.data.devices[deviceId] = u.id;
    this.save();
    return { user: this.wallet(u) };
  }

  logout(deviceId) {
    if (deviceId) this.data.devices[deviceId] = '__new__';
    this.save();
  }

  /* ---------------- wallet / shop ---------------- */
  reward(u, won) { this.wallet(u); const add = won ? WIN_COINS : LOSS_COINS; u.coins += add; return add; }

  buy(u, item) {
    this.wallet(u);
    const it = CATALOG[item];
    if (!it) return { error: ['NO_ITEM', 'الغرض غير موجود'] };
    if (it[1] === 0 || u.owned.includes(item)) return { ok: true };
    if (u.coins < it[1]) return { error: ['NO_COINS', 'ما عندك عملات كافية'] };
    u.coins -= it[1];
    u.owned.push(item);
    this.save();
    return { ok: true };
  }

  equip(u, item) {
    this.wallet(u);
    const it = CATALOG[item];
    if (!it) return { error: ['NO_ITEM', 'الغرض غير موجود'] };
    if (it[1] !== 0 && !u.owned.includes(item)) return { error: ['NOT_OWNED', 'لازم تشتريه أول'] };
    u.equipped[it[0]] = item;
    if (it[0] === 'frame') { if (item === 'fr-none') delete u.frame; else u.frame = item; }
    this.save();
    return { ok: true };
  }

  byTokenGet(token) { return token ? this.byToken.get(token) || null : null; }
  get(id) { return this.data.users[id] || null; }

  update(u, { displayName, avatar }) {
    if (typeof displayName === 'string') u.displayName = cleanName(displayName) || u.displayName;
    if (typeof avatar === 'string' && avatar.length <= 16) u.avatar = avatar;
    this.save();
    return u;
  }

  addHistory(entry) {
    this.data.history.push(entry);
    if (this.data.history.length > 1500) this.data.history.splice(0, this.data.history.length - 1500);
    this.save();
  }

  historyFor(userId, limit) {
    const out = [];
    for (let i = this.data.history.length - 1; i >= 0 && out.length < limit; i--) {
      const h = this.data.history[i];
      if (h.players.some((p) => p.id === userId)) out.push(h);
    }
    return out;
  }
}

function cleanName(n) {
  if (typeof n !== 'string') return '';
  return n.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 20);
}

function profileOf(u) {
  return { id: u.id, displayName: u.displayName, avatar: u.avatar, hasPhoto: !!u.photo, photoV: u.photoV || 0, frame: u.frame || null,
    username: u.username || null, email: u.username ? u.username + '@' + EMAIL_DOMAIN : null,
    coins: typeof u.coins === 'number' ? u.coins : START_COINS, owned: u.owned || [], equipped: u.equipped || {},
    stats: { ...emptyStats(), ...u.stats } };
}

module.exports = { Store, profileOf, GH, CATALOG };

};
__mods["game"]=function(module,exports){
/*
 * Server-authoritative KONKAN-251 match.
 * Seats 0 & 2 = team A, seats 1 & 3 = team B.
 */
const crypto = require('crypto');
const R = __req('rules');

const teamOf = (seat) => (seat % 2 === 0 ? 'A' : 'B');
const err = (code, message) => ({ ok: false, error: { code, message } });

class Game {
  /**
   * @param {object} opts
   * @param {{id:string,name:string}[]} opts.players  index = seat
   * @param {object} opts.config
   * @param {(game:Game)=>void} opts.onUpdate        called after every state change
   * @param {(game:Game, result:object)=>void} opts.onMatchEnd
   */
  constructor({ players, config, onUpdate, onMatchEnd }) {
    this.matchId = 'm_' + crypto.randomBytes(9).toString('hex');
    this.cfg = config;
    this.publicCfg = R.publicConfig(config);
    this.onUpdate = onUpdate || (() => {});
    this.onMatchEnd = onMatchEnd || (() => {});
    this.seats = players.map((p, i) => ({
      id: p.id, name: p.name, team: teamOf(i), hand: [], connected: true, left: false,
    }));
    this.totals = { A: 0, B: 0 }; // in halves
    this.roundNumber = 0;
    this.dealer = crypto.randomInt(4);
    this.status = 'playing';
    this.melds = [];
    this.stock = [];
    this.dira = [];
    this.mor = { A: [], B: [] };
    this.log = [];
    this.lastRound = null;
    this.turn = { seat: 0, phase: 'draw', deadline: 0 };
    this.timer = null;
    this.meldSeq = 0;
    this.startedAt = new Date().toISOString();
    this.finished = false;
    this.startRound();
  }

  /* ------------------------------ lifecycle ------------------------------ */
  startRound() {
    this.roundNumber += 1;
    this.dealer = (this.dealer + 1) % 4;
    const deck = R.shuffle(R.buildDeck(this.cfg));
    for (const s of this.seats) s.hand = deck.splice(0, this.cfg.handSize);
    this.mor = { A: deck.splice(0, this.cfg.morPerTeam), B: deck.splice(0, this.cfg.morPerTeam) };
    this.stock = deck;
    this.dira = [];
    this.melds = [];
    this.status = 'playing';
    this.addLog('deal');
    this.setTurn((this.dealer + 1) % 4, 'draw');
  }

  destroy() {
    clearTimeout(this.timer);
    this.timer = null;
    this.finished = true;
  }

  addLog(type, seat, extra) {
    this.log.push({ type, seat, at: Date.now(), ...(extra || {}) });
    if (this.log.length > 40) this.log.splice(0, this.log.length - 40);
  }

  turnMsFor(seat) {
    const s = this.seats[seat];
    if (s.left) return this.cfg.botTurnMs;
    if (!s.connected) return Math.min(this.cfg.turnSeconds, this.cfg.disconnectedTurnSeconds) * 1000;
    return this.cfg.turnSeconds * 1000;
  }

  setTurn(seat, phase) {
    clearTimeout(this.timer);
    if (phase === 'draw' && this.cannotDraw(seat)) {
      this.endRound('exhausted');
      return;
    }
    const ms = this.turnMsFor(seat);
    this.turn = { seat, phase, deadline: Date.now() + ms };
    this.timer = setTimeout(() => this.autoPlay(seat), ms);
  }

  /** Re-arm the timer when a seat's connection/bot status changes. */
  refreshTimer() {
    if (this.status !== 'playing') return;
    const { seat, phase } = this.turn;
    const remaining = this.turn.deadline - Date.now();
    const ms = this.turnMsFor(seat);
    if (ms < remaining) {
      clearTimeout(this.timer);
      this.turn = { seat, phase, deadline: Date.now() + ms };
      this.timer = setTimeout(() => this.autoPlay(seat), ms);
    }
  }

  cannotDraw(seat) {
    const team = teamOf(seat);
    return this.stock.length === 0 && (!this.cfg.allowMorDraw || this.mor[team].length === 0);
  }

  setConnected(seat, connected) {
    const s = this.seats[seat];
    if (!s || s.connected === connected) return;
    s.connected = connected;
    if (this.turn.seat === seat) this.refreshTimer();
    this.onUpdate(this);
  }

  setLeft(seat) {
    const s = this.seats[seat];
    if (!s || s.left) return;
    s.left = true;
    s.connected = false;
    if (this.turn.seat === seat) this.refreshTimer();
    this.onUpdate(this);
  }

  humansRemaining() { return this.seats.filter((s) => !s.left).length; }

  /* ------------------------------ scoring ------------------------------- */
  teamMeldHalves(team) {
    return this.melds.filter((m) => m.teamId === team).reduce((s, m) => s + m.valueHalves, 0);
  }

  /** Team has a "20": a clean 7+ card run. */
  has20(team) {
    return this.melds.some((m) => m.teamId === team && m.kind === 'run' && m.bonusPoints >= 20);
  }

  /** A "10" (run of 6 + one wild) only counts if the team also has a "20". */
  effectiveBonus(m) {
    if (m.kind === 'run' && m.bonusPoints === 10 && !this.has20(m.teamId)) return 0;
    return m.bonusPoints;
  }

  teamBonusHalves(team) {
    return this.melds.filter((m) => m.teamId === team).reduce((s, m) => s + this.effectiveBonus(m) * 2, 0);
  }

  qualified(team, extraHalves = 0) {
    return this.teamMeldHalves(team) + extraHalves >= this.cfg.taraqMeldThreshold * 2;
  }

  endRound(reason, wentOutSeat) {
    clearTimeout(this.timer);
    const round = { roundNumber: this.roundNumber, reason, wentOutSeat: wentOutSeat ?? null };
    for (const team of ['A', 'B']) {
      const meldCardsHalves = this.teamMeldHalves(team);
      const bonusHalves = this.teamBonusHalves(team);
      const deadwoodHalves = this.seats
        .filter((s) => s.team === team)
        .reduce((sum, s) => sum + s.hand.reduce((a, c) => a + R.cardHalves(c, this.cfg.cardValues), 0), 0);
      const roundHalves = meldCardsHalves + bonusHalves - deadwoodHalves;
      this.totals[team] += roundHalves;
      round[team] = { meldCardsHalves, bonusHalves, deadwoodHalves, roundHalves, totalHalves: this.totals[team] };
    }
    this.lastRound = round;
    this.status = 'round-over';
    this.turn = { ...this.turn, deadline: Date.now() + this.cfg.roundOverSeconds * 1000 };
    this.addLog('round-end', wentOutSeat);
    this.onUpdate(this);

    this.timer = setTimeout(() => {
      const target = this.cfg.targetScore * 2;
      const tooLong = this.cfg.maxRounds > 0 && this.roundNumber >= this.cfg.maxRounds;
      if (this.totals.A >= target || this.totals.B >= target || tooLong) this.finishMatch(false);
      else { this.startRound(); this.onUpdate(this); }
    }, this.cfg.roundOverSeconds * 1000);
  }

  finishMatch(aborted) {
    if (this.finished) return;
    clearTimeout(this.timer);
    this.finished = true;
    this.status = 'match-over';
    let winnerTeam = null;
    if (!aborted) {
      if (this.totals.A > this.totals.B) winnerTeam = 'A';
      else if (this.totals.B > this.totals.A) winnerTeam = 'B';
    }
    this.addLog('match-end');
    const result = {
      matchId: this.matchId,
      winnerTeam,
      aborted: !!aborted,
      scoreA: this.totals.A / 2,
      scoreB: this.totals.B / 2,
      rounds: this.lastRound ? this.lastRound.roundNumber : this.roundNumber,
    };
    this.result = result;
    this.onUpdate(this);
    this.onMatchEnd(this, result);
  }

  /* ------------------------------ actions ------------------------------- */
  action(seat, a) {
    if (this.status !== 'playing') return err('NOT_PLAYING', 'الجولة غير جارية الآن');
    if (this.turn.seat !== seat) return err('NOT_YOUR_TURN', 'ليس دورك');
    if (!a || typeof a !== 'object') return err('BAD_ACTION', 'إجراء غير صالح');
    let res;
    switch (a.type) {
      case 'draw': res = this.doDraw(seat, a.source); break;
      case 'meld': res = this.doMeld(seat, a.cardIds); break;
      case 'addToMeld': res = this.doAddToMeld(seat, a.meldId, a.cardIds); break;
      case 'swapWild': res = this.doSwapWild(seat, a.meldId, a.wildCardId, a.cardIds); break;
      case 'discard': res = this.doDiscard(seat, a.cardId); break;
      default: res = err('BAD_ACTION', 'إجراء غير معروف');
    }
    if (res.ok) this.onUpdate(this);
    return res;
  }

  takeFromHand(seat, ids) {
    const hand = this.seats[seat].hand;
    if (!Array.isArray(ids) || ids.length === 0) return null;
    if (new Set(ids).size !== ids.length) return null;
    const cards = ids.map((id) => hand.find((c) => c.id === id));
    if (cards.some((c) => !c)) return null;
    return cards;
  }

  removeFromHand(seat, ids) {
    const set = new Set(ids);
    this.seats[seat].hand = this.seats[seat].hand.filter((c) => !set.has(c.id));
  }

  doDraw(seat, source) {
    if (this.turn.phase !== 'draw') return err('WRONG_PHASE', 'سحبت بالفعل — أعلن طلباً أو ارمِ بطاقة');
    const team = teamOf(seat);
    let card;
    if (source === 'mor') {
      if (!this.cfg.allowMorDraw) return err('MOR_DISABLED', 'السحب من المور غير مسموح');
      if (this.mor[team].length === 0) return err('MOR_EMPTY', 'مور فريقك فارغ');
      card = this.mor[team].pop();
    } else {
      if (this.stock.length === 0) return err('STOCK_EMPTY', 'الكومة فارغة — اسحب من المور');
      card = this.stock.pop();
    }
    this.seats[seat].hand.push(card);
    this.addLog('draw', seat, { source: source === 'mor' ? 'mor' : 'stock' });
    this.setTurn(seat, 'play');
    return { ok: true };
  }

  /** Cards that must stay in hand after a meld: 1 to discard; 2 if the team still isn't qualified. */
  checkRemaining(seat, remaining, team, extraHalves) {
    if (remaining < 1) return err('NEED_DISCARD_CARD', 'يجب أن تبقى بطاقة واحدة على الأقل لترميها');
    if (remaining < 2 && !this.qualified(team, extraHalves)) {
      return err('TARAQ_NOT_REACHED', `لا يمكنك إنهاء يدك قبل أن يصل فريقك إلى ${this.cfg.taraqMeldThreshold} نقطة طلبات`);
    }
    return null;
  }

  makeMeld(team, cards, v) {
    return {
      id: 'meld_' + (++this.meldSeq),
      teamId: team,
      kind: v.kind,
      cards: R.orderMeldCards(cards, v),
      wildCardIds: v.wildCardIds,
      valueHalves: v.valueHalves,
      bonusPoints: R.meldBonus(v.kind, cards.length, v.wildCardIds.length, this.cfg),
    };
  }

  doMeld(seat, cardIds) {
    if (this.turn.phase !== 'play') return err('WRONG_PHASE', 'اسحب بطاقة أولاً');
    const cards = this.takeFromHand(seat, cardIds);
    if (!cards) return err('CARD_NOT_IN_HAND', 'البطاقات المختارة ليست في يدك');
    const v = R.validateMeld(cards, this.cfg);
    if (!v.valid) return err(v.reason, R.REASON_AR[v.reason] || 'طلب غير صحيح');
    const team = teamOf(seat);
    const bad = this.checkRemaining(seat, this.seats[seat].hand.length - cards.length, team, v.valueHalves);
    if (bad) return bad;
    this.removeFromHand(seat, cardIds);
    this.melds.push(this.makeMeld(team, cards, v));
    this.addLog('meld', seat);
    return { ok: true };
  }

  doAddToMeld(seat, meldId, cardIds) {
    if (this.turn.phase !== 'play') return err('WRONG_PHASE', 'اسحب بطاقة أولاً');
    const team = teamOf(seat);
    const idx = this.melds.findIndex((m) => m.id === meldId);
    if (idx < 0) return err('MELD_NOT_FOUND', 'الطلب غير موجود');
    const meld = this.melds[idx];
    if (meld.teamId !== team) return err('NOT_YOUR_MELD', 'يمكنك الإضافة إلى طلبات فريقك فقط');
    const cards = this.takeFromHand(seat, cardIds);
    if (!cards) return err('CARD_NOT_IN_HAND', 'البطاقات المختارة ليست في يدك');
    const combined = [...meld.cards, ...cards];
    const v = R.validateMeld(combined, this.cfg);
    if (!v.valid) return err('CANNOT_ADD', 'لا يمكن إضافة هذه البطاقات إلى هذا الطلب');
    const bad = this.checkRemaining(seat, this.seats[seat].hand.length - cards.length, team, v.valueHalves - meld.valueHalves);
    if (bad) return bad;
    this.removeFromHand(seat, cardIds);
    const updated = this.makeMeld(team, combined, v);
    updated.id = meld.id;
    this.melds[idx] = updated;
    this.addLog('add', seat);
    return { ok: true };
  }

  doSwapWild(seat, meldId, wildCardId, cardIds) {
    if (this.turn.phase !== 'play') return err('WRONG_PHASE', 'اسحب بطاقة أولاً');
    const team = teamOf(seat);
    const idx = this.melds.findIndex((m) => m.id === meldId);
    if (idx < 0) return err('MELD_NOT_FOUND', 'الطلب غير موجود');
    const meld = this.melds[idx];
    if (meld.teamId !== team) return err('NOT_YOUR_MELD', 'يمكنك الاستبدال في طلبات فريقك فقط');
    if (!meld.wildCardIds.includes(wildCardId)) return err('NOT_A_WILD', 'هذه البطاقة ليست بديلاً');
    const cards = this.takeFromHand(seat, cardIds);
    if (!cards || cards.length !== 1) return err('PICK_ONE', 'اختر بطاقة أصلية واحدة');
    if (R.isWild(cards[0], this.cfg)) return err('NEED_NATURAL', 'اختر بطاقة أصلية وليس بديلاً');
    const wildCard = meld.cards.find((c) => c.id === wildCardId);
    const combined = [...meld.cards.filter((c) => c.id !== wildCardId), cards[0]];
    const v = R.validateMeld(combined, this.cfg);
    if (!v.valid) return err('SWAP_INVALID', 'هذه البطاقة لا تحل مكان البديل');
    const hand = this.seats[seat].hand;
    if (hand.length === 1 && !this.qualified(team, v.valueHalves - meld.valueHalves)) {
      return err('TARAQ_NOT_REACHED', 'هذا الاستبدال يُنزل فريقك تحت حد الطرق');
    }
    this.removeFromHand(seat, cardIds);
    this.seats[seat].hand.push(wildCard);
    const updated = this.makeMeld(team, combined, v);
    updated.id = meld.id;
    this.melds[idx] = updated;
    this.addLog('swap', seat);
    return { ok: true };
  }

  doDiscard(seat, cardId) {
    if (this.turn.phase !== 'play') return err('WRONG_PHASE', 'اسحب بطاقة أولاً');
    const hand = this.seats[seat].hand;
    const card = hand.find((c) => c.id === cardId);
    if (!card) return err('CARD_NOT_IN_HAND', 'البطاقة ليست في يدك');
    const team = teamOf(seat);
    if (hand.length === 1 && !this.qualified(team)) {
      return err('TARAQ_NOT_REACHED', `لا يمكنك الخروج قبل أن يصل فريقك إلى ${this.cfg.taraqMeldThreshold} نقطة طلبات`);
    }
    this.removeFromHand(seat, [cardId]);
    this.dira.push(card);
    this.addLog('discard', seat);
    if (this.seats[seat].hand.length === 0) {
      this.endRound('went-out', seat);
      return { ok: true };
    }
    this.setTurn((seat + 1) % 4, 'draw');
    return { ok: true };
  }

  /* -------------------------- timeout / bot play -------------------------- */
  autoPlay(seat) {
    if (this.status !== 'playing' || this.turn.seat !== seat || this.finished) return;
    const s = this.seats[seat];
    if (!s.left) this.addLog('timeout', seat);
    if (this.turn.phase === 'draw') {
      const team = teamOf(seat);
      const source = this.stock.length ? 'stock' : 'mor';
      const r = this.doDraw(seat, source);
      if (!r.ok && this.mor[team].length === 0 && this.stock.length === 0) { this.endRound('exhausted'); return; }
    }
    if (s.left) this.botMelds(seat);
    if (this.status === 'playing' && this.turn.seat === seat && this.turn.phase === 'play') {
      const card = this.pickDiscard(seat);
      const r = this.doDiscard(seat, card.id);
      if (!r.ok) {
        // Should not happen; fall back to any other card.
        const other = this.seats[seat].hand.find((c) => c.id !== card.id);
        if (other) this.doDiscard(seat, other.id);
      }
    }
    this.onUpdate(this);
  }

  /** Simple bot: lay down valid 3-card sets/runs, then extend its team's melds. */
  botMelds(seat) {
    for (let guard = 0; guard < 6; guard++) {
      const found = findSimpleMeld(this.seats[seat].hand, this.cfg);
      if (!found) break;
      if (!this.doMeld(seat, found.map((c) => c.id)).ok) break;
    }
    const team = teamOf(seat);
    for (let guard = 0; guard < 10; guard++) {
      let added = false;
      for (const meld of this.melds.filter((m) => m.teamId === team)) {
        for (const card of this.seats[seat].hand) {
          if (R.isWild(card, this.cfg)) continue;
          if (R.validateMeld([...meld.cards, card], this.cfg).valid &&
              this.doAddToMeld(seat, meld.id, [card.id]).ok) { added = true; break; }
        }
        if (added) break;
      }
      if (!added) break;
    }
  }

  pickDiscard(seat) {
    const hand = this.seats[seat].hand;
    const naturals = hand.filter((c) => !R.isWild(c, this.cfg));
    const pool = naturals.length ? naturals : hand;
    return pool.reduce((best, c) =>
      (R.cardHalves(c, this.cfg.cardValues) > R.cardHalves(best, this.cfg.cardValues) ? c : best), pool[0]);
  }

  /* ------------------------------- views -------------------------------- */
  viewFor(seat) {
    const me = this.seats[seat];
    const team = teamOf(seat);
    const isMyTurn = this.status === 'playing' && this.turn.seat === seat;
    const phase = this.turn.phase;
    const meldPoints = this.teamMeldHalves(team) / 2;
    return {
      matchId: this.matchId,
      status: this.status,
      seat,
      team,
      roundNumber: this.roundNumber,
      hand: me.hand,
      turn: { ...this.turn },
      config: this.publicCfg,
      legal: {
        isMyTurn,
        phase,
        canDrawStock: isMyTurn && phase === 'draw' && this.stock.length > 0,
        canDrawMor: isMyTurn && phase === 'draw' && this.cfg.allowMorDraw && this.mor[team].length > 0,
        canMeld: isMyTurn && phase === 'play',
        canDiscard: isMyTurn && phase === 'play',
      },
      players: this.seats.map((s, i) => ({
        id: s.id, name: s.name, seat: i, team: s.team, cardCount: s.hand.length,
        connected: s.connected && !s.left, isBot: s.left,
      })),
      melds: this.melds.map((m) => ({
        id: m.id, teamId: m.teamId, kind: m.kind, cards: m.cards,
        wildCardIds: m.wildCardIds, bonusPoints: m.bonusPoints, points: m.valueHalves / 2,
      })),
      scores: {
        totals: { A: this.totals.A / 2, B: this.totals.B / 2 },
        teamMeldPoints: { A: this.teamMeldHalves('A') / 2, B: this.teamMeldHalves('B') / 2 },
        myTaraqProgress: {
          meldPoints,
          required: this.cfg.taraqMeldThreshold,
          qualified: meldPoints >= this.cfg.taraqMeldThreshold,
        },
        round: this.lastRound,
      },
      stockCount: this.stock.length,
      dira: { topCard: this.dira[this.dira.length - 1] || null, count: this.dira.length },
      morCounts: { A: this.mor.A.length, B: this.mor.B.length },
      log: this.log.slice(-20),
      result: this.result || null,
    };
  }
}

/** Finds a valid 3-card meld in a hand (used by the bot). */
function findSimpleMeld(hand, cfg) {
  const naturals = hand.filter((c) => !R.isWild(c, cfg));
  // sets of 3 / A
  for (const rank of cfg.setRanks) {
    const same = naturals.filter((c) => c.rank === rank);
    if (same.length >= cfg.minSetLength) return same.slice(0, cfg.minSetLength);
  }
  // natural runs of 3
  for (let i = 0; i < naturals.length; i++) {
    for (let j = 0; j < naturals.length; j++) {
      for (let k = 0; k < naturals.length; k++) {
        if (i === j || j === k || i === k) continue;
        const trio = [naturals[i], naturals[j], naturals[k]];
        const v = R.validateMeld(trio, cfg);
        if (v.valid && v.wildCardIds.length === 0) return trio;
      }
    }
  }
  return null;
}

module.exports = { Game, teamOf };

};
/*
 * KONKAN-251 game server
 * Run:  node server.js        (no npm install needed)
 * Env:  PORT=3000  DATA_FILE=./data/db.json  CONFIG_FILE=./config.json
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { RealtimeServer } = __req('realtime');
const { Game, teamOf } = __req('game');
const R = __req('rules');
const { Store, profileOf, GH } = __req('store');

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
    return sendJson(res, 200, ok({ status: 'ok', time: Date.now(), rooms: rooms.size, online: userSockets.size, storage: GH.enabled ? (store.remoteOk ? 'github' : 'github-error') : 'local-only', players: Object.keys(store.data.users).length }));
  }
  if (p === '/api/rules' && method === 'GET') return sendJson(res, 200, ok(R.publicConfig(CONFIG)));

  if (p === '/api/looks' && method === 'GET') {
    const ids = String(url.searchParams.get('ids') || '').split(',').filter(Boolean).slice(0, 12);
    const out = {};
    for (const id of ids) { const u = store.get(id); if (u) out[id] = { frame: u.frame || null, photoV: u.photoV || 0, hasPhoto: !!u.photo }; }
    return sendJson(res, 200, ok(out));
  }

  if (p.startsWith('/api/photo/') && method === 'GET') {
    const id = decodeURIComponent(p.slice('/api/photo/'.length));
    const u = store.get(id);
    if (!u || !u.photo) { res.writeHead(404, { 'cache-control': 'no-store', ...CORS }); res.end(); return; }
    const buf = Buffer.from(u.photo, 'base64');
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': buf.length,
      'cache-control': 'public, max-age=300', etag: '"' + (u.photoV || 0) + '"', ...CORS });
    res.end(buf);
    return;
  }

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

  /* ---------- accounts ---------- */
  if (p === '/api/auth/login' && method === 'POST') {
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const now = Date.now(), rl = loginTries.get(ip) || { n: 0, t: now };
    if (now - rl.t > 5 * 60_000) { rl.n = 0; rl.t = now; }
    if (++rl.n > 12) { loginTries.set(ip, rl); return sendJson(res, 429, fail('TOO_MANY', 'محاولات كثيرة، انتظر 5 دقائق')); }
    loginTries.set(ip, rl);
    const body = await readBody(req);
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().slice(0, 100) : '';
    const r = store.login(body.username, body.password, deviceId);
    if (r.error) return sendJson(res, 401, fail(r.error[0], r.error[1]));
    return sendJson(res, 200, ok({ token: r.user.token, profile: profileOf(r.user) }));
  }
  if (p === '/api/auth/register' && method === 'POST') {
    if (!user) return sendJson(res, 401, fail('UNAUTHORIZED', 'انتهت صلاحية الجلسة'));
    const body = await readBody(req);
    const r = store.register(user, body.username, body.password);
    if (r.error) return sendJson(res, 400, fail(r.error[0], r.error[1]));
    return sendJson(res, 200, ok(profileOf(r.user)));
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    const body = await readBody(req);
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().slice(0, 100) : '';
    if (user) { leaveRoom(user.id, 'logout'); removeFromQueue(user.id); }
    store.logout(deviceId);
    return sendJson(res, 200, ok(null));
  }

  /* ---------- shop ---------- */
  if (p === '/api/shop' && method === 'GET') {
    if (!user) return sendJson(res, 401, fail('UNAUTHORIZED', 'انتهت صلاحية الجلسة'));
    return sendJson(res, 200, ok(profileOf(store.wallet(user))));
  }
  if ((p === '/api/shop/buy' || p === '/api/shop/equip') && method === 'POST') {
    if (!user) return sendJson(res, 401, fail('UNAUTHORIZED', 'انتهت صلاحية الجلسة'));
    const body = await readBody(req);
    const item = String(body.item || '');
    let r = store.buy(user, item);
    if (!r.error && (p === '/api/shop/equip' || body.equip)) r = store.equip(user, item);
    if (r.error) return sendJson(res, 400, fail(r.error[0], r.error[1]));
    return sendJson(res, 200, ok(profileOf(user)));
  }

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
    if (p === '/api/me/look' && method === 'POST') {
      const body = await readBody(req);
      const f = body.frame;
      const r = store.equip(user, (f === null || f === '' || f === undefined) ? 'fr-none' : String(f));
      if (r.error) return sendJson(res, 400, fail(r.error[0], r.error[1]));
      return sendJson(res, 200, ok(profileOf(user)));
    }
    if (p === '/api/me/photo' && method === 'POST') {
      const body = await readBody(req);
      if (body.data === null || body.data === '') {
        delete user.photo; user.photoV = Date.now(); store.save();
        return sendJson(res, 200, ok(profileOf(user)));
      }
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data || ''));
      if (!m) return sendJson(res, 400, fail('BAD_PHOTO', 'صيغة الصورة غير صالحة'));
      const buf = Buffer.from(m[1], 'base64');
      if (buf.length > 60000 || buf[0] !== 0xff || buf[1] !== 0xd8) return sendJson(res, 400, fail('BAD_PHOTO', 'الصورة كبيرة أو غير صالحة'));
      user.photo = m[1]; user.photoV = Date.now(); store.save();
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
const loginTries = new Map();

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
      if (!p.left) store.reward(u, result.winnerTeam === p.team);
    }
    store.save();
    store.pushRemote(true).catch(() => {});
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
/* ------------------------------ voice chat ------------------------------ */
// A separate socket per player (auth.voice = true) carries mic audio only.
// Audio chunks are relayed to the other players in the same room.
const voiceSockets = new Map(); // userId -> Set<socket>
const MAX_VOICE_CHUNK = 16000;   // base64 chars (~1s of 12kHz mu-law max)

function voicePeersOf(userId) {
  const room = roomOfUser(userId);
  if (!room || room.status === 'finished') return null;
  return { room, others: room.players.filter((p) => p.id !== userId) };
}

function setupVoiceSocket(socket) {
  const user = socket.user;
  if (!voiceSockets.has(user.id)) voiceSockets.set(user.id, new Set());
  voiceSockets.get(user.id).add(socket);
  let lastRate = Date.now();
  let bytesThisSecond = 0;

  socket.on('voice:hello', (_d, ack) => {
    const peers = voicePeersOf(user.id);
    if (typeof ack === 'function') {
      ack({ ok: true, data: { inRoom: !!peers, code: peers ? peers.room.code : null,
        players: peers ? peers.room.players.map((p) => ({ id: p.id, name: p.name })) : [] } });
    }
  });

  socket.on('voice:chunk', (data) => {
    if (!data || typeof data.d !== 'string' || data.d.length === 0 || data.d.length > MAX_VOICE_CHUNK) return;
    const now = Date.now();
    if (now - lastRate > 1000) { lastRate = now; bytesThisSecond = 0; }
    bytesThisSecond += data.d.length;
    if (bytesThisSecond > 60000) return; // simple flood guard
    const peers = voicePeersOf(user.id);
    if (!peers) return;
    const msg = { from: user.id, name: user.displayName, sr: Number(data.sr) || 12000, d: data.d };
    for (const p of peers.others) {
      const set = voiceSockets.get(p.id);
      if (set) for (const s of set) s.emit('voice:chunk', msg);
    }
  });

  socket.on('voice:state', (data) => {
    const peers = voicePeersOf(user.id);
    if (!peers) return;
    const msg = { from: user.id, name: user.displayName, on: !!(data && data.on) };
    for (const p of peers.others) {
      const set = voiceSockets.get(p.id);
      if (set) for (const s of set) s.emit('voice:state', msg);
    }
  });

  socket.on('disconnect', () => {
    const set = voiceSockets.get(user.id);
    if (set) { set.delete(socket); if (set.size === 0) voiceSockets.delete(user.id); }
  });
}

io.on('connection', (socket) => {
  if (socket.isVoice) { setupVoiceSocket(socket); return; }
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
store.init().finally(() => server.listen(PORT, HOST, () => {
  console.log(`KONKAN-251 server listening on http://${HOST}:${PORT}`);
  console.log(`  web build: ${fs.existsSync(PUBLIC_DIR) ? PUBLIC_DIR : '(none)'}`);
  console.log(`  data file: ${DATA_FILE}`);
  console.log(`  GitHub save: ${GH.enabled ? GH.repo + '/' + GH.path : 'OFF'}`);
}));

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('Saving data and shutting down…');
  store.flush();
  setTimeout(() => process.exit(0), 9000).unref();
  store.pushRemote(true).catch(() => {}).finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { server, rooms, CONFIG };