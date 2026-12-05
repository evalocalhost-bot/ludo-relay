// Ludo multiplayer relay — room-based WebSocket server.
//
// Plain Node.js + `ws`. No framework, no database, no accounts.
// The game itself is a static page and cannot run server code, so this
// tiny relay is the server that passes game messages between browsers.
// One process, in-memory rooms only: a room is created by the first
// player who joins its code, and deleted when its last player leaves.
// There is NO public room list — a room exists only by its code, so
// only people with the room link can enter.
//
// Turn-based game: players are NEVER dropped for being idle. A Ludo
// player may think for minutes between turns, so a socket is removed
// only on WebSocket close/error or an explicit leave message.
//
// Protocol (the game client implements the same):
//   Client -> server:
//     {"type":"join","room":"CODE","name":"..."}
//     {"type":"game","room":"CODE","data":{...}}   (opaque game message;
//          forwarded to every OTHER player in the room as
//          {"type":"game","from":"<sender name>","data":{...}})
//     {"type":"leave"}
//   Server -> client:
//     {"type":"joined","room":"CODE","players":[...]}   (on join, names
//          in join order)
//     {"type":"players","players":[...]}   (broadcast when the roster
//          changes)
//     {"type":"game","from":"...","data":{...}}   (forwarded game message)
//     {"type":"left","name":"..."}   (when a player leaves / disconnects)
//     {"type":"error","message":"..."}   (e.g. room full)
//
// Port from $PORT (default 8080). GET / answers the status JSON.
'use strict';

const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 8080;
const MAX_NAME = 24;
const MAX_ROOM = 32;
const MAX_PLAYERS_PER_ROOM = 4;

// rooms: Map<roomCode, Map<playerId, player>>
// player: { ws, name }
const rooms = new Map();
let nextPlayerId = 1;

function cleanStr(value, max, fallback) {
  if (typeof value !== 'string') return fallback;
  const s = value.trim().slice(0, max);
  return s.length ? s : fallback;
}

function roster(room) {
  const players = [];
  for (const p of room.values()) players.push(p.name);
  return players;
}

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
    } catch (err) {
      // The close handler cleans the player up; never crash on a send.
    }
  }
}

function broadcastToRoom(room, obj, exceptWs) {
  for (const p of room.values()) {
    if (exceptWs && p.ws === exceptWs) continue;
    send(p.ws, obj);
  }
}

// Remove a socket from whatever room it is in. Broadcasts a "left" to the
// players who remain, and deletes the room when it becomes empty.
function removePlayer(ws) {
  const roomCode = ws._roomCode;
  const playerId = ws._playerId;
  if (!roomCode || !playerId) return;
  const room = rooms.get(roomCode);
  if (!room) return;
  const player = room.get(playerId);
  room.delete(playerId);
  ws._roomCode = null;
  ws._playerId = null;
  if (player) {
    console.log(`[leave] ${player.name} left room ${roomCode} (${room.size} left)`);
    if (room.size > 0) {
      broadcastToRoom(room, { type: 'left', name: player.name });
      broadcastToRoom(room, { type: 'players', players: roster(room) });
    }
  }
  if (room.size === 0) rooms.delete(roomCode);
}

function handleJoin(ws, msg) {
  const roomCode = cleanStr(msg.room, MAX_ROOM, '').toUpperCase();
  if (!roomCode) {
    send(ws, { type: 'error', message: 'join needs a room code' });
    return;
  }
  // Re-joining (new room, new name) leaves the old room first.
  if (ws._roomCode) removePlayer(ws);

  let room = rooms.get(roomCode);
  if (!room) {
    room = new Map();
    rooms.set(roomCode, room);
    console.log(`[room] created ${roomCode}`);
  }
  if (room.size >= MAX_PLAYERS_PER_ROOM) {
    send(ws, { type: 'error', message: 'Room is full' });
    return;
  }

  const player = {
    ws,
    name: cleanStr(msg.name, MAX_NAME, 'Player'),
  };
  const playerId = nextPlayerId++;
  room.set(playerId, player);
  ws._roomCode = roomCode;
  ws._playerId = playerId;

  console.log(`[join] ${player.name} joined room ${roomCode} (${room.size} in room)`);
  send(ws, { type: 'joined', room: roomCode, players: roster(room) });
  // Let the players already in the room know the roster changed.
  broadcastToRoom(room, { type: 'players', players: roster(room) }, ws);
}

function handleGame(ws, msg) {
  const roomCode = ws._roomCode;
  const playerId = ws._playerId;
  if (!roomCode || !playerId) return; // must join before sending game messages
  const room = rooms.get(roomCode);
  if (!room) return;
  const player = room.get(playerId);
  if (!player) return;
  if (typeof msg.data !== 'object' || msg.data === null) return;
  // Forward to every OTHER player in the same room. The data is opaque
  // to the relay — it is passed through unchanged. The room the socket
  // joined is authoritative for routing (msg.room is not trusted).
  broadcastToRoom(room, { type: 'game', from: player.name, data: msg.data }, ws);
}

// --- HTTP server: only a tiny status page. All game traffic is WebSocket.
const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/health') {
    let players = 0;
    for (const room of rooms.values()) players += room.size;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'ludo-relay', rooms: rooms.size, players }));
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found\n');
  }
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  ws._roomCode = null;
  ws._playerId = null;

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (err) {
      return; // malformed message: ignore, never crash
    }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'join') handleJoin(ws, msg);
    else if (msg.type === 'game') handleGame(ws, msg);
    else if (msg.type === 'leave') removePlayer(ws);
    // Unknown message types are ignored.
  });

  ws.on('close', () => removePlayer(ws));
  ws.on('error', () => removePlayer(ws));
});

server.listen(PORT, () => {
  console.log(`ludo-relay listening on port ${PORT}`);
});

function shutdown(signal) {
  console.log(`received ${signal}, shutting down`);
  wss.close(() => server.close(() => process.exit(0)));
  // Force exit if connections linger.
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
