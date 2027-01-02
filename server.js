const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const zlib = require('zlib');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 15 * 1024 * 1024
});

const PORT = process.env.PORT || 3000;

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat(new Array(typeBuf, data))), 0);
  return Buffer.concat(new Array(len, typeBuf, data, crcBuf));
}

function createRelayIcon(size) {
  const rowBytes = size * 4 + 1;
  const raw = Buffer.alloc(rowBytes * size);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const c1x = size * 0.37, c1y = size * 0.47, r1 = size * 0.21;
  const c2x = size * 0.63, c2y = size * 0.47, r2 = size * 0.21;
  const ringW = size * 0.055;

  for (let y = 0; y < size; y++) {
    raw[y * rowBytes] = 0;
    for (let x = 0; x < size; x++) {
      const idx = y * rowBytes + 1 + x * 4;
      const d1 = Math.hypot(x - c1x, y - c1y);
      const d2 = Math.hypot(x - c2x, y - c2y);

      const onRing1 = Math.abs(d1 - r1) <= ringW && !(x > c1x + r1 * 0.2 && Math.abs(y - c1y) < r1 * 0.45);
      const onRing2 = Math.abs(d2 - r2) <= ringW && !(x < c2x - r2 * 0.2 && Math.abs(y - c2y) < r2 * 0.45);
      const tail1 = (x > size * 0.20 && x < size * 0.32 && y > size * 0.58 && y < size * 0.72 && Math.abs((y - size * 0.70) + (x - size * 0.20)) < size * 0.045);
      const tail2 = (x > size * 0.68 && x < size * 0.80 && y > size * 0.58 && y < size * 0.72 && Math.abs((y - size * 0.70) - (size * 0.80 - x)) < size * 0.045);
      const bridge = (Math.abs(y - cy) < size * 0.032 && x > size * 0.36 && x < size * 0.64);
      const arrowHead = (x >= size * 0.55 && x <= size * 0.65 && Math.abs(y - cy) <= (size * 0.65 - x) * 0.9);
      const dot = Math.hypot(x - size * 0.34, y - cy) <= size * 0.036;

      if (onRing1 || onRing2 || tail1 || tail2 || bridge || arrowHead || dot) {
        const t = x / size;
        raw[idx] = Math.round(56 * (1 - t) + 129 * t);
        raw[idx + 1] = Math.round(211 * (1 - t) + 140 * t);
        raw[idx + 2] = Math.round(238 * (1 - t) + 248 * t);
        raw[idx + 3] = 255;
      } else {
        raw[idx] = 11;
        raw[idx + 1] = 17;
        raw[idx + 2] = 33;
        raw[idx + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}


const icon192 = createRelayIcon(192);
const icon512 = createRelayIcon(512);

// وضع مسارات التثبيت قبل static لضمان عمل التثبيت المباشر
app.get('/icon-192.png', (req, res) => res.type('png').send(icon192));
app.get('/icon-512.png', (req, res) => res.type('png').send(icon512));

app.get('/manifest.json', (req, res) => {
  res.json({
    id: '/relay-chat-v1',
    name: 'Relay · Chat & Connect',
    short_name: 'Relay',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0b1121',
    theme_color: '#0b1121',
    icons: new Array(
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
    )
  });
});

app.get('/sw.js', (req, res) => {
  res.type('application/javascript').send(
    "self.addEventListener('install', function(e) { self.skipWaiting(); });\n" +
    "self.addEventListener('activate', function(e) { e.waitUntil(clients.claim()); });\n" +
    "self.addEventListener('fetch', function(e) { e.respondWith(fetch(e.request).catch(function() { return caches.match(e.request); })); });"
  );
});

app.use(express.static(path.join(__dirname, 'public')));

const onlineUsers = new Map();
const roomHistory = new Map();
const callRooms = new Map();
const triviaBank = [
  { q: 'What is the capital of Italy?', a: 'Rome' },
  { q: 'How many continents are there?', a: '7' },
  { q: 'What is the fastest land animal?', a: 'Cheetah' },
  { q: 'Which planet is known as the Red Planet?', a: 'Mars' },
  { q: 'How many players are on a football team?', a: '11' }
];

function normPhone(p) {
  let s = String(p || '').replace(/\s+/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('+00')) s = '+' + s.slice(3);
  if (s && !s.startsWith('+') && /^\d+$/.test(s)) s = '+' + s;
  return s;
}

function normRoom(r) {
  const s = String(r || '');
  if (!s.startsWith('dm_')) return s;
  const parts = s.slice(3).split('_').map(normPhone).sort();
  return 'dm_' + parts.join('_');
}

io.on('connection', (socket) => {
  socket.on('register_user', (user) => {
    if (!user || !user.id) return;
    const uid = normPhone(user.id);
    socket.userData = { ...user, id: uid, phone: uid };
    socket.join('user_' + uid);
    if (!user.hideOnline) {
      onlineUsers.set(uid, { socketId: socket.id, name: user.name, id: uid });
    } else {
      onlineUsers.delete(uid);
    }
    io.emit('online_users', Array.from(onlineUsers.values()));
  });

  socket.on('join_chat', (roomId) => {
    const r = normRoom(roomId);
    if (!r) return;
    socket.join(r);
    const history = roomHistory.get(r) || [];
    socket.emit('chat_history', { roomId: r, messages: history });
  });

  socket.on('send_msg', (msg) => {
    if (!msg || !msg.roomId) return;
    const r = normRoom(msg.roomId);
    const cleanMsg = { ...msg, roomId: r, senderId: normPhone(msg.senderId), senderPhone: normPhone(msg.senderPhone) };
    const list = roomHistory.get(r) || [];
    if (!list.some((m) => m.msgId === cleanMsg.msgId)) {
      list.push(cleanMsg);
      if (list.length > 100) list.shift();
      roomHistory.set(r, list);
    }
    io.to(r).emit('receive_msg', cleanMsg);
    const target = normPhone(msg.targetPhone);
    if (target) {
      socket.to('user_' + target).emit('new_dm_notify', cleanMsg);
    }
  });

  socket.on('delete_msg', (data) => {
    if (!data || !data.roomId || !data.msgId) return;
    const r = normRoom(data.roomId);
    const list = roomHistory.get(r) || [];
    roomHistory.set(r, list.filter((m) => m.msgId !== data.msgId));
    io.to(r).emit('msg_deleted', data.msgId);
  });

  socket.on('mark_read', (data) => {
    if (data && data.roomId) socket.to(normRoom(data.roomId)).emit('msgs_read', data);
  });

  socket.on('ring_peer', (data) => {
    if (!data || !data.callId || !data.callerName) return;
    const cleanCall = { ...data, callId: normRoom(data.callId), roomId: normRoom(data.roomId) };
    const target = normPhone(data.targetPhone);
    if (target) io.to('user_' + target).emit('incoming_call', cleanCall);
    if (cleanCall.roomId) socket.to(cleanCall.roomId).emit('incoming_call', cleanCall);
  });
  socket.on('decline_call', (data) => {
    if (data && data.callerSocketId) {
      io.to(data.callerSocketId).emit('call_declined');
    }
  });
  socket.on('end_call', (data) => {
    if (!data) return;
    const cId = normRoom(data.callId || data.roomId);
    if (cId) io.to(cId).emit('call_ended', { callId: cId });
    const target = normPhone(data.targetPhone);
    if (target) io.to('user_' + target).emit('call_ended', { callId: cId });
  });
  socket.on('join_call', (data) => {
    if (!data || !data.callId || !data.user) return;
    const callId = data.callId;
    const user = data.user;
    if (!callRooms.has(callId)) {
      callRooms.set(callId, { hostId: user.id, members: new Array(), game: null });
    }
    const room = callRooms.get(callId);
    if (room.members.length >= 6) {
      socket.emit('call_full');
      return;
    }
    socket.join('call_' + callId);
    socket.currentCall = callId;
    room.members = room.members.filter((m) => m.id !== user.id);
    room.members.push({ socketId: socket.id, id: user.id, name: user.name });

    socket.emit('call_state', {
      hostId: room.hostId,
      members: room.members,
      game: room.game,
      isVideo: data.isVideo
    });
    socket.to('call_' + callId).emit('peer_joined', {
      socketId: socket.id,
      user: user,
      members: room.members
    });
  });

  socket.on('webrtc_signal', (data) => {
    if (data && data.toSocketId) {
      io.to(data.toSocketId).emit('webrtc_signal', { fromSocketId: socket.id, signal: data.signal });
    }
  });

  socket.on('start_call_game', (data) => {
    if (!data) return;
    const room = callRooms.get(data.callId);
    if (!room || !socket.userData || room.hostId !== socket.userData.id) return;

    const scores = {};
    if (data.mode === '2v2') {
      scores['Team A'] = 0;
      scores['Team B'] = 0;
    } else {
      room.members.forEach((m) => { scores[m.name] = 0; });
    }

    const question = data.gameType === 'trivia'
      ? triviaBank[Math.floor(Math.random() * triviaBank.length)]
      : null;

    room.game = { gameType: data.gameType, mode: data.mode, scores: scores, question: question, lastEvent: 'Match started!' };
    io.to('call_' + data.callId).emit('game_updated', room.game);
  });

  socket.on('play_game_turn', (data) => {
    if (!data) return;
    const room = callRooms.get(data.callId);
    if (!room || !room.game) return;
    const g = room.game;
    const key = g.mode === '2v2' ? (data.team || 'Team A') : data.playerName;

    if (g.gameType === 'dice') {
      const roll = Math.floor(Math.random() * 6) + 1;
      g.scores[key] = (g.scores[key] || 0) + (roll === 6 ? 1 : 0);
      g.lastEvent = '🎲 ' + data.playerName + ' rolled (' + roll + ')';
    } else if (g.gameType === 'cards') {
      const card = Math.floor(Math.random() * 13) + 1;
      g.scores[key] = (g.scores[key] || 0) + (card >= 10 ? 1 : 0);
      g.lastEvent = '🃏 ' + data.playerName + ' drew card (' + card + ')';
    } else if (g.gameType === 'trivia') {
      g.scores[key] = (g.scores[key] || 0) + 1;
      g.question = triviaBank[Math.floor(Math.random() * triviaBank.length)];
      g.lastEvent = '🧠 +1 point for ' + key + '!';
    }
    io.to('call_' + data.callId).emit('game_updated', g);
  });

  socket.on('leave_call', () => {
    const callId = socket.currentCall;
    if (!callId || !callRooms.has(callId)) return;
    const room = callRooms.get(callId);
    room.members = room.members.filter((m) => m.socketId !== socket.id);
    socket.leave('call_' + callId);
    socket.currentCall = null;
    if (room.members.length === 0) {
      callRooms.delete(callId);
    } else {
      if (room.hostId === (socket.userData && socket.userData.id)) {
        room.hostId = room.members.at(0).id;
      }
      io.to('call_' + callId).emit('peer_left', {
        socketId: socket.id,
        hostId: room.hostId,
        members: room.members
      });
    }
  });

  socket.on('disconnect', () => {
    if (socket.userData) {
      onlineUsers.delete(socket.userData.id);
      io.emit('online_users', Array.from(onlineUsers.values()));
    }
    if (socket.currentCall && callRooms.has(socket.currentCall)) {
      const room = callRooms.get(socket.currentCall);
      room.members = room.members.filter((m) => m.socketId !== socket.id);
      if (room.members.length === 0) callRooms.delete(socket.currentCall);
      else io.to('call_' + socket.currentCall).emit('peer_left', { socketId: socket.id, hostId: room.hostId, members: room.members });
    }
  });
});

server.listen(PORT, () => console.log('Relay server running on port ' + PORT));