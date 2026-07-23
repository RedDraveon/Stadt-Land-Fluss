const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const crypto = require('crypto');
const Anthropic = require('@anthropic-ai/sdk');
const { validateAnswersFree } = require('./validation');

const PORT = process.env.PORT || 3000;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const EXCLUDED_LETTERS = ['Q', 'X', 'Y'];
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').filter(l => !EXCLUDED_LETTERS.includes(l));
const TOTAL_ROUNDS = 5;
const COUNTDOWN_MS = 3000;
const LETTER_ROULETTE_MS = 2000;
const LETTER_HOLD_MS = 3000;
const ROUND_INPUT_MS = 60000;
const RESULTS_DISPLAY_MS = 9000;
const MAX_CATEGORIES = 6;
const MIN_PLAYERS = 2;

const anthropic = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  : null;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/room/:code', (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  const room = rooms.get(code);
  if (!room) return res.json({ exists: false });
  res.json({ exists: true, joinable: room.state === 'lobby' });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

/** @type {Map<string, Room>} */
const rooms = new Map();

function genCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function genId() {
  return crypto.randomBytes(8).toString('hex');
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

class Room {
  constructor(code) {
    this.code = code;
    this.players = new Map(); // id -> player
    this.hostId = null;
    this.categories = [
      { name: 'Stadt' },
      { name: 'Land' },
      { name: 'Fluss' }
    ];
    this.state = 'lobby';
    this.round = 0;
    this.usedLetters = new Set();
    this.currentLetter = null;
    this.answers = new Map(); // playerId -> {category: text}
    this.roundTimer = null;
  }

  broadcast(msg, exceptId) {
    for (const p of this.players.values()) {
      if (p.id === exceptId) continue;
      send(p.ws, msg);
    }
  }

  playerList() {
    return Array.from(this.players.values()).map(p => ({
      id: p.id,
      name: p.name,
      color: p.color,
      isHost: p.id === this.hostId
    }));
  }
}

function publicError(ws, message) {
  send(ws, { type: 'error', message });
}

wss.on('connection', (ws) => {
  ws.playerId = null;
  ws.roomCode = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    handleMessage(ws, msg);
  });

  ws.on('close', () => handleDisconnect(ws));
});

function handleMessage(ws, msg) {
  switch (msg.type) {
    case 'create_room': return onCreateRoom(ws, msg);
    case 'join_room': return onJoinRoom(ws, msg);
    case 'update_categories': return onUpdateCategories(ws, msg);
    case 'start_game': return onStartGame(ws);
    case 'submit_answers': return onSubmitAnswers(ws, msg);
    case 'leave': return handleDisconnect(ws);
  }
}

function onCreateRoom(ws, msg) {
  const name = String(msg.name || '').trim().slice(0, 20) || 'Spieler';
  const color = String(msg.color || '#2ecc71');
  const code = genCode();
  const room = new Room(code);
  const id = genId();
  room.hostId = id;
  room.players.set(id, { id, ws, name, color, score: 0 });
  rooms.set(code, room);

  ws.playerId = id;
  ws.roomCode = code;

  send(ws, { type: 'room_created', code, playerId: id, isHost: true });
  send(ws, { type: 'categories_update', categories: room.categories });
  room.broadcast({ type: 'player_list', players: room.playerList() });
}

function onJoinRoom(ws, msg) {
  const code = String(msg.code || '').trim().toUpperCase();
  const room = rooms.get(code);
  if (!room) return publicError(ws, 'Diesen Raum gibt es nicht.');
  if (room.state !== 'lobby') return publicError(ws, 'Das Spiel läuft bereits.');

  const name = String(msg.name || '').trim().slice(0, 20) || 'Spieler';
  const color = String(msg.color || '#3498db');
  const id = genId();
  room.players.set(id, { id, ws, name, color, score: 0 });

  ws.playerId = id;
  ws.roomCode = code;

  send(ws, { type: 'joined', code, playerId: id, isHost: false });
  send(ws, { type: 'categories_update', categories: room.categories });
  room.broadcast({ type: 'player_list', players: room.playerList() });
}

function getRoom(ws) {
  if (!ws.roomCode) return null;
  return rooms.get(ws.roomCode) || null;
}

function onUpdateCategories(ws, msg) {
  const room = getRoom(ws);
  if (!room || ws.playerId !== room.hostId || room.state !== 'lobby') return;
  let categories = Array.isArray(msg.categories) ? msg.categories : [];
  categories = categories
    .map(c => ({
      name: String(c.name || '').trim().slice(0, 24)
    }))
    .filter(c => c.name.length > 0)
    .slice(0, MAX_CATEGORIES);
  if (categories.length === 0) return;
  room.categories = categories;
  room.broadcast({ type: 'categories_update', categories: room.categories });
}

function onStartGame(ws) {
  const room = getRoom(ws);
  if (!room || ws.playerId !== room.hostId || room.state !== 'lobby') return;
  if (room.players.size < MIN_PLAYERS) {
    return publicError(ws, `Es werden mindestens ${MIN_PLAYERS} Spieler benötigt.`);
  }
  runGame(room).catch(err => console.error('Game error:', err));
}

async function runGame(room) {
  room.state = 'countdown';
  room.round = 0;
  room.usedLetters.clear();
  for (const p of room.players.values()) p.score = 0;

  for (let round = 1; round <= TOTAL_ROUNDS; round++) {
    room.round = round;

    room.broadcast({ type: 'countdown_start', round, totalRounds: TOTAL_ROUNDS });
    await delay(COUNTDOWN_MS);

    const letter = pickLetter(room);
    room.currentLetter = letter;
    const letterPhaseMs = LETTER_ROULETTE_MS + LETTER_HOLD_MS;
    room.broadcast({
      type: 'round_letter',
      round, letter, totalRounds: TOTAL_ROUNDS,
      rouletteMs: LETTER_ROULETTE_MS, holdMs: LETTER_HOLD_MS
    });
    await delay(letterPhaseMs);

    room.answers = new Map();
    const bgHue = Math.floor(Math.random() * 360);
    room.state = 'input';
    room.broadcast({
      type: 'round_start',
      round, letter, totalRounds: TOTAL_ROUNDS,
      categories: room.categories,
      duration: ROUND_INPUT_MS,
      bgHue
    });

    await waitForAnswers(room, ROUND_INPUT_MS);

    room.state = 'scoring';
    await scoreRound(room);

    room.state = 'results';
    await delay(RESULTS_DISPLAY_MS);
  }

  room.state = 'over';
  const ranking = Array.from(room.players.values())
    .map(p => ({ name: p.name, color: p.color, score: p.score }))
    .sort((a, b) => b.score - a.score);
  room.broadcast({ type: 'game_over', ranking });

  // Reset room back to lobby so it could theoretically be reused
  room.state = 'lobby';
}

function pickLetter(room) {
  const available = ALPHABET.filter(l => !room.usedLetters.has(l));
  const pool = available.length > 0 ? available : ALPHABET;
  const letter = pool[Math.floor(Math.random() * pool.length)];
  room.usedLetters.add(letter);
  return letter;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function waitForAnswers(room, maxMs) {
  return new Promise(resolve => {
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, maxMs);
    room._roundResolve = () => {
      if (room.answers.size >= room.players.size) finish();
    };
  });
}

function onSubmitAnswers(ws, msg) {
  const room = getRoom(ws);
  if (!room || room.state !== 'input') return;
  const player = room.players.get(ws.playerId);
  if (!player || room.answers.has(player.id)) return;

  const raw = msg.answers || {};
  const answers = {};
  for (const cat of room.categories) {
    answers[cat.name] = String(raw[cat.name] || '').trim().slice(0, 60);
  }
  room.answers.set(player.id, answers);
  send(ws, { type: 'answers_received' });
  if (room._roundResolve) room._roundResolve();
}

async function scoreRound(room) {
  const letter = room.currentLetter;
  const players = Array.from(room.players.values());

  // Gather candidate answers that start with the correct letter
  const candidates = []; // {playerId, category, answer, normalized}
  for (const p of players) {
    const answers = room.answers.get(p.id) || {};
    for (const cat of room.categories) {
      const answer = (answers[cat.name] || '').trim();
      const startsRight = answer.length > 0 && answer[0].toUpperCase() === letter;
      if (startsRight) {
        candidates.push({
          playerId: p.id,
          category: cat.name,
          answer,
          normalized: answer.toLowerCase()
        });
      }
    }
  }

  const validityMap = await validateAnswers(candidates, letter);

  // Group valid answers per category by normalized text
  const groups = new Map(); // category -> Map<normalized, count>
  for (const c of candidates) {
    if (!validityMap.get(c)) continue;
    if (!groups.has(c.category)) groups.set(c.category, new Map());
    const g = groups.get(c.category);
    g.set(c.normalized, (g.get(c.normalized) || 0) + 1);
  }

  // Build per-player results and update scores
  for (const p of players) {
    const answers = room.answers.get(p.id) || {};
    const breakdown = [];
    let roundTotal = 0;
    for (const cat of room.categories) {
      const answer = (answers[cat.name] || '').trim();
      const candidate = candidates.find(c => c.playerId === p.id && c.category === cat.name);
      const valid = candidate ? validityMap.get(candidate) : false;
      let points = 0;
      if (valid) {
        const count = groups.get(cat.name)?.get(candidate.normalized) || 1;
        points = count === 1 ? 10 : 5;
      }
      roundTotal += points;
      breakdown.push({ category: cat.name, answer, valid: !!valid, points });
    }
    p.score += roundTotal;
    send(p.ws, {
      type: 'round_results',
      round: room.round,
      letter,
      breakdown,
      roundTotal,
      gameTotal: p.score
    });
  }
}

async function validateAnswers(candidates, letter) {
  if (candidates.length === 0) return new Map();

  if (!anthropic) {
    return validateAnswersFree(candidates);
  }

  const items = candidates.map((c, i) => ({
    id: i,
    category: c.category,
    answer: c.answer
  }));

  const prompt = `Du bewertest Antworten aus dem Spiel "Stadt, Land, Fluss". Der aktuelle Buchstabe ist "${letter}".
Für jedes Element prüfst du, ob die Antwort ein gültiger, real existierender bzw. plausibler Begriff für die genannte Kategorie ist UND ob die Antwort mit dem Buchstaben "${letter}" beginnt (Groß-/Kleinschreibung ignorieren).
Sei bei freien/erfundenen Kategorien (die nicht Stadt, Land oder Fluss heißen) grundzügig, aber lehne Unsinn, leere oder offensichtlich falsche Antworten ab.

Elemente (JSON):
${JSON.stringify(items)}

Antworte AUSSCHLIESSLICH mit einem JSON-Array ohne Markdown-Formatierung, z.B.:
[{"id":0,"valid":true},{"id":1,"valid":false}]`;

  try {
    const response = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }]
    });
    const text = response.content.map(b => b.text || '').join('');
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : text);
    const byId = new Map(parsed.map(r => [Number(r.id), !!r.valid]));
    const result = new Map();
    candidates.forEach((c, i) => result.set(c, byId.get(i) ?? false));
    return result;
  } catch (err) {
    console.error('KI-Prüfung fehlgeschlagen, nutze kostenlose Prüfung stattdessen:', err.message);
    return validateAnswersFree(candidates);
  }
}

function handleDisconnect(ws) {
  const room = getRoom(ws);
  if (!room || !ws.playerId) return;
  room.players.delete(ws.playerId);

  if (room.players.size === 0) {
    rooms.delete(room.code);
    return;
  }

  if (ws.playerId === room.hostId) {
    room.broadcast({ type: 'error', message: 'Der Host hat den Raum verlassen.' });
    room.broadcast({ type: 'room_closed' });
    rooms.delete(room.code);
    return;
  }

  room.broadcast({ type: 'player_list', players: room.playerList() });
  if (room._roundResolve) room._roundResolve();
}

server.listen(PORT, () => {
  console.log(`Stadt, Land, Fluss läuft auf http://localhost:${PORT}`);
  if (anthropic) {
    console.log('ANTHROPIC_API_KEY gesetzt – nutze KI-Prüfung (mit kostenloser Prüfung als Fallback).');
  } else {
    console.log('Kein ANTHROPIC_API_KEY gesetzt – nutze kostenlose Prüfung (Wikidata + Länderliste).');
  }
});
