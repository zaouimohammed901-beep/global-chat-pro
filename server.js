const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e7 // السماح بإرسال الصور والرسائل الصوتية حتى 10 ميجابايت
});

app.use(express.static('public'));

const triviaQuestions = [
  { q: 'What is the capital of Italy? / ما هي عاصمة إيطاليا؟', a: ['rome', 'roma', 'روما'] },
  { q: 'How many continents are there? / كم عدد القارات في العالم؟', a: ['7', 'seven', 'سبعة', 'سبع'] },
  { q: 'What planet is known as the Red Planet? / ما هو الكوكب الأحمر؟', a: ['mars', 'marte', 'المريخ'] },
  { q: 'What is H2O? / ما هو الرمز الكيميائي للماء؟', a: ['water', 'acqua', 'الماء', 'ماء'] },
  { q: 'Which animal is the King of the Jungle? / من هو ملك الغابة؟', a: ['lion', 'leone', 'الأسد', 'اسد'] }
];

const roomGames = {};

function updateRoomUsers(room) {
  const clients = io.sockets.adapter.rooms.get(room);
  const count = clients ? clients.size : 0;
  io.to(room).emit('room_users', count);
}

io.on('connection', (socket) => {
  socket.currentRoom = 'General';
  socket.username = 'User';

  socket.on('join_room', (data) => {
    const oldRoom = socket.currentRoom;
    const newRoom = (data.room || 'General').trim();
    socket.username = (data.user || 'User').trim();

    if (oldRoom) {
      socket.leave(oldRoom);
      socket.to(oldRoom).emit('system_msg', socket.username + ' left the room');
      updateRoomUsers(oldRoom);
    }

    socket.join(newRoom);
    socket.currentRoom = newRoom;
    io.to(newRoom).emit('system_msg', socket.username + ' joined "' + newRoom + '"');
    updateRoomUsers(newRoom);
  });

  socket.on('send_message', (data) => {
    const room = socket.currentRoom || 'General';
    io.to(room).emit('receive_message', data);

    // التحقق من إجابة لعبة الأسئلة
    if (data.type === 'text' && roomGames[room]) {
      const answer = data.text.trim().toLowerCase();
      if (roomGames[room].a.includes(answer)) {
        const winner = data.user;
        delete roomGames[room];
        io.to(room).emit('system_msg', '🏆 ' + winner + ' won the Trivia round!');
      }
    }
  });

  socket.on('typing', (data) => {
    const room = socket.currentRoom || 'General';
    socket.to(room).emit('user_typing', data);
  });

  socket.on('react_message', (data) => {
    const room = socket.currentRoom || 'General';
    io.to(room).emit('message_reacted', data);
  });

  socket.on('play_game', (data) => {
    const room = socket.currentRoom || 'General';
    if (data.game === 'dice') {
      const num = Math.floor(Math.random() * 6) + 1;
      io.to(room).emit('system_msg', '🎲 ' + data.user + ' rolled a dice: ' + num);
    } else if (data.game === 'coin') {
      const side = Math.random() < 0.5 ? 'Heads (وجه)' : 'Tails (كتابة)';
      io.to(room).emit('system_msg', '🪙 ' + data.user + ' flipped a coin: ' + side);
    } else if (data.game === 'trivia') {
      const item = triviaQuestions[Math.floor(Math.random() * triviaQuestions.length)];
      roomGames[room] = item;
      io.to(room).emit('system_msg', '🧠 Trivia: ' + item.q);
    }
  });

  socket.on('disconnect', () => {
    const room = socket.currentRoom;
    if (room) {
      socket.to(room).emit('system_msg', socket.username + ' disconnected');
      updateRoomUsers(room);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Server running on port ' + PORT);
});