# Ludo relay server

Room-based WebSocket relay for the turn-based Ludo game. Plain Node.js + `ws` — no framework, no database, no accounts.

The game itself is a static page and cannot run server code, so this tiny relay is the server that passes game messages between browsers. One process, in-memory rooms only.

## Why no idle timeout

This relay is for a TURN-BASED game. A Ludo player may think for minutes between turns, so players are NEVER dropped for being idle. A socket is removed only when it closes, errors, or sends an explicit `leave`. (The H2R racing relay drops silent players after ~5 s — that behaviour would be wrong here.)

## Run it

```bash
npm install
npm start          # listens on $PORT (default 8080)
```

## Protocol

JSON over WebSocket. The game client implements the same.

Client → server:

- `{"type":"join","room":"CODE","name":"..."}` — create or join a room. The code is normalized to UPPERCASE. Max 4 players per room; a 5th joiner gets `{"type":"error","message":"Room is full"}`.
- `{"type":"game","room":"CODE","data":{...}}` — a game message. The `data` is opaque to the relay; the server forwards it to every OTHER player in the same room as `{"type":"game","from":"<sender name>","data":{...}}`. The room the socket joined is authoritative for routing (the `room` field in a game message is not trusted).
- `{"type":"leave"}` — leave the room.

Server → client:

- `{"type":"joined","room":"CODE","players":[...]}` — on join, player names in join order.
- `{"type":"players","players":[...]}` — broadcast when the roster changes.
- `{"type":"game","from":"...","data":{...}}` — a forwarded game message from another player in the room.
- `{"type":"left","name":"..."}` — when a player leaves or disconnects.
- `{"type":"error","message":"..."}` — e.g. room full, or join without a room code.

Rooms: a room is created by the first joiner and deleted when its last player leaves. There is NO public room list — a room exists only by its code, so only people with the room link can enter.

Malformed messages are ignored and never crash the server.

## Status page

`GET /` answers `{"ok":true,"service":"ludo-relay","rooms":N,"players":N}`.

## Test

```bash
npm test
```

`test-local.mjs` starts the server on port 18081 and proves: (1) GET / answers ok; (2) a game message from one player reaches the other player in the same room; (3) a player in a different room does not receive it; (4) a disconnect triggers "left" for the others; (5) a 5th joiner to a full 4-player room gets an error; (6) a client idle for 10+ seconds is NOT dropped.

## Deploy

Not deployed. To host it, push this folder to a host that runs Node (e.g. Railway) and point the game's relay address at it.
