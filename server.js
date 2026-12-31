const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1.5e7 });

app.use(express.static('public'));

const triviaQuestions = [
  { q: 'What is the capital of Italy? / ما هي عاصمة إيطاليا؟', a: ['rome', 'roma', 'روما'] },
  { q: 'How many continents are there? / كم عدد القارات في العالم؟', a: ['7', 'seven', 'سبعة', 'سبع'] },
  { q: 'What planet is known as the Red Planet? / ما هو الكوكب الأحمر؟', a: ['mars', 'marte', 'المريخ'] },
  { q: 'What is H2O? / ما هو الرمز الكيميائي للماء؟', a: ['water', 'acqua', 'الماء', 'ماء'] }
];

const roomGames = {};
const onlineUsers = new Map();
const activeLives = new Map();

io.on('connection', (socket) => {
  socket.currentRoom = null;
  socket.userEmail = null;

  socket.on('register_presence', (data) => {
    socket.userEmail = data.email;
    if (!data.hideOnline) {
      onlineUsers.set(data.email, socket.id);
    } else {
      onlineUsers.delete(data.email);
    }
    io.emit('online_list', Array.from(onlineUsers.keys()));
  });

  socket.on('join_private', (data) => {
    if (socket.currentRoom) socket.leave(socket.currentRoom);
    socket.join(data.room);
    socket.currentRoom = data.room;
  });

  socket.on('send_message', (data) => {
    const room = socket.currentRoom;
    if (!room) return;
    io.to(room).emit('receive_message', data);

    if (data.type === 'text' && roomGames[room]) {
      if (roomGames[room].a.includes(data.text.trim().toLowerCase())) {
        const winner = data.user;
        delete roomGames[room];
        io.to(room).emit('system_msg', '🏆 ' + winner + ' won the Trivia round!');
      }
    }
  });

  socket.on('delete_message', (data) => {
    if (socket.currentRoom) io.to(socket.currentRoom).emit('message_deleted', data.msgId);
  });

  socket.on('mark_read', (data) => {
    if (socket.currentRoom && !data.hideRead) {
      socket.to(socket.currentRoom).emit('messages_read');
    }
  });

  socket.on('typing', (data) => {
    if (socket.currentRoom) socket.to(socket.currentRoom).emit('user_typing', data);
  });

  socket.on('react_message', (data) => {
    if (socket.currentRoom) io.to(socket.currentRoom).emit('message_reacted', data);
  });

  socket.on('send_gift', (data) => {
    if (socket.currentRoom) io.to(socket.currentRoom).emit('gift_received', data);
  });

  socket.on('play_game', (data) => {
    const room = socket.currentRoom;
    if (!room) return;
    if (data.game === 'dice') {
      io.to(room).emit('system_msg', '🎲 ' + data.user + ' rolled: ' + (Math.floor(Math.random() * 6) + 1));
    } else if (data.game === 'coin') {
      io.to(room).emit('system_msg', '🪙 ' + data.user + ' flipped: ' + (Math.random() < 0.5 ? 'Heads' : 'Tails'));
    } else if (data.game === 'trivia') {
      const item = triviaQuestions[Math.floor(Math.random() * triviaQuestions.length)];
      roomGames[room] = item;
      io.to(room).emit('system_msg', '🧠 Trivia: ' + item.q);
    }
  });

  socket.on('call_user', (data) => {
    if (socket.currentRoom) socket.to(socket.currentRoom).emit('incoming_call', data);
  });
  socket.on('answer_call', (data) => {
    if (socket.currentRoom) socket.to(socket.currentRoom).emit('call_answered', data);
  });
  socket.on('ice_candidate', (data) => {
    if (socket.currentRoom) socket.to(socket.currentRoom).emit('ice_candidate', data);
  });
  socket.on('end_call', () => {
    if (socket.currentRoom) socket.to(socket.currentRoom).emit('call_ended');
  });

  socket.on('start_live', (data) => {
    activeLives.set(data.roomId, { roomId: data.roomId, hostName: data.hostName, hostEmail: data.hostEmail, title: data.title });
    io.emit('live_list', Array.from(activeLives.values()));
  });
  socket.on('stop_live', (roomId) => {
    activeLives.delete(roomId);
    io.emit('live_list', Array.from(activeLives.values()));
  });
  socket.on('get_lives', () => {
    socket.emit('live_list', Array.from(activeLives.values()));
  });

  socket.on('disconnect', () => {
    if (socket.userEmail) {
      onlineUsers.delete(socket.userEmail);
      io.emit('online_list', Array.from(onlineUsers.keys()));
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Server running on port ' + PORT));