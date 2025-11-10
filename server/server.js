const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const { randomBytes } = require("crypto");

const app = express();
const server = http.createServer(app);
const io = require("socket.io")(server, { cors: { origin: "*" } });

// Serve static client files
app.use("/", express.static(path.join(__dirname, "..", "client")));

// Helpers
function makeName() { return `User-${randomBytes(2).toString("hex")}`; }
function makeColor() { const h = Math.floor(Math.random() * 360); return `hsl(${h}, 80%, 45%)`; }

// Persistence helpers
const DATA_DIR = path.join(__dirname, "data");
function roomFilename(room) {
  const safe = room.replace(/[^a-zA-Z0-9-_]/g, "_");
  return path.join(DATA_DIR, `canvas-${safe}.json`);
}
function loadRoomState(room) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);
    const fn = roomFilename(room);
    if (fs.existsSync(fn)) {
      const raw = fs.readFileSync(fn, "utf8");
      const parsed = JSON.parse(raw);
      return {
        history: Array.isArray(parsed.history) ? parsed.history : [],
        redoStack: Array.isArray(parsed.redoStack) ? parsed.redoStack : [],
        currentAction: {}
      };
    }
  } catch (err) {
    console.warn("Failed to load room state", room, err);
  }
  return { history: [], redoStack: [], currentAction: {} };
}
function saveRoomState(room, state) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);
    const fn = roomFilename(room);
    fs.writeFileSync(fn, JSON.stringify({ history: state.history, redoStack: state.redoStack }, null, 2));
  } catch (err) {
    console.error("Failed save room state", room, err);
  }
}
const rooms = {};
function ensureRoom(room) {
  if (!rooms[room]) {
    rooms[room] = loadRoomState(room);
  }
  return rooms[room];
}

// presence helpers
const users = {};
function broadcastPresence(room) {
  const list = Object.values(users).filter(u => u.room === room).map(u => ({ id: u.id, name: u.name, color: u.color }));
  io.to(room).emit("presence", list);
}
function emitHistoryMeta(room) {
  const state = ensureRoom(room);
  io.to(room).emit('history-meta', { historyLen: state.history.length, redoLen: state.redoStack.length });
}
function getRoomFromSocket(socket) {
  // check query param
  const q = (socket.handshake.query && socket.handshake.query.room) || null;
  if (q) return String(q);
  const ref = socket.handshake.headers.referer || '';
  try {
    const u = new URL(ref);
    const parts = u.pathname.split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : 'main';
  } catch (err) {
    return 'main';
  }
}

// socket handling
io.on('connection', (socket) => {
  const id = socket.id;
  const room = getRoomFromSocket(socket) || 'main';
  socket.join(room);

  // add user and broadcast presence in that room
  users[id] = { id, name: makeName(), color: makeColor(), room };
  socket.emit('me', users[id]);

  ensureRoom(room);
  console.log(`🟢 ${id} connected to room: ${room}`);

  // send room history & meta to this socket
  socket.emit('history', rooms[room].history);
  socket.emit('history-meta', { historyLen: rooms[room].history.length, redoLen: rooms[room].redoStack.length });

  // presence
  broadcastPresence(room);

  // DRAW events (room-scoped)
  socket.on('draw', (data) => {
    if (!data) return;
    const state = ensureRoom(room);

    // START (brush)
    if (data.type === 'start') {
      const action = {
        id: `${socket.id}-${Date.now()}`,
        owner: socket.id,
        type: 'stroke',
        color: data.color,
        brushSize: data.brushSize,
        isEraser: !!data.isEraser,
        points: [{ x: data.x, y: data.y }]
      };
      state.currentAction[socket.id] = action;
      state.history.push(action);
      state.redoStack = [];
      saveRoomState(room, state);
      emitHistoryMeta(room);
      socket.broadcast.to(room).emit('draw', { ...data, id: socket.id });
      return;
    }

    // BATCH (brush)
    if (data.type === 'batch' && Array.isArray(data.points)) {
      const action = state.currentAction[socket.id];
      if (action) {
        for (const p of data.points) action.points.push({ x: p.x, y: p.y, brushSize: p.brushSize, color: p.color, isEraser: p.isEraser });
      } else {
        // fallback - create action
        const first = data.points[0] || {};
        const newAction = {
          id: `${socket.id}-${Date.now()}`,
          owner: socket.id,
          type: 'stroke',
          color: first.color || '#000',
          brushSize: first.brushSize || 4,
          isEraser: !!first.isEraser,
          points: data.points.map(p => ({ x: p.x, y: p.y, brushSize: p.brushSize, color: p.color, isEraser: p.isEraser }))
        };
        state.currentAction[socket.id] = newAction;
        state.history.push(newAction);
      }
      state.redoStack = [];
      saveRoomState(room, state);
      emitHistoryMeta(room);
      socket.broadcast.to(room).emit('draw', { ...data, id: socket.id });
      return;
    }

    // MOVE (single point)
    if (data.type === 'move') {
      const action = state.currentAction[socket.id];
      if (action) action.points.push({ x: data.x, y: data.y });
      socket.broadcast.to(room).emit('draw', { ...data, id: socket.id });
      return;
    }

    // STOP
    if (data.type === 'stop') {
      delete state.currentAction[socket.id];
      socket.broadcast.to(room).emit('draw', { ...data, id: socket.id });
      // save persisted state (already saved on batches/start but ensure)
      saveRoomState(room, state);
      return;
    }

    // SHAPE (rect / circle)
    if (data.type === 'shape' && data.tool) {
      
      const action = {
        id: `${socket.id}-${Date.now()}`,
        owner: socket.id,
        type: 'shape',
        tool: data.tool, // 'rect' | 'circle'
        color: data.color,
        brushSize: data.brushSize,
        start: { x: data.start.x, y: data.start.y }, // normalized
        w: data.w, 
        h: data.h 
      };
      state.history.push(action);
      state.redoStack = [];
      saveRoomState(room, state);
      emitHistoryMeta(room);
      // broadcast to room
      io.to(room).emit('draw', { ...data, id: socket.id, _serverActionId: action.id });
      return;
    }

    // TEXT
    if (data.type === 'text' && typeof data.text === 'string') {
      const action = {
        id: `${socket.id}-${Date.now()}`,
        owner: socket.id,
        type: 'text',
        text: data.text,
        color: data.color,
        brushSize: data.brushSize,
        x: data.x,
        y: data.y
      };
      state.history.push(action);
      state.redoStack = [];
      saveRoomState(room, state);
      emitHistoryMeta(room);
      io.to(room).emit('draw', { ...data, id: socket.id, _serverActionId: action.id });
      return;
    }
  });

  // UNDO (per-room)
  socket.on('undo', () => {
    const state = ensureRoom(room);
    if (state.history.length === 0) {
      socket.emit('history-meta', { historyLen: state.history.length, redoLen: state.redoStack.length });
      return;
    }
    const popped = state.history.pop();
    state.redoStack.push(popped);
    io.to(room).emit('history', state.history);
    emitHistoryMeta(room);
    saveRoomState(room, state);
  });

  // REDO (per-room)
  socket.on('redo', () => {
    const state = ensureRoom(room);
    if (state.redoStack.length === 0) {
      socket.emit('history-meta', { historyLen: state.history.length, redoLen: state.redoStack.length });
      return;
    }
    const action = state.redoStack.pop();
    state.history.push(action);
    io.to(room).emit('history', state.history);
    emitHistoryMeta(room);
    saveRoomState(room, state);
  });

  // CLEAR (per-room)
  socket.on('clear', () => {
    const state = ensureRoom(room);
    state.history = [];
    state.redoStack = [];
    state.currentAction = {};
    io.to(room).emit('clear');
    emitHistoryMeta(room);
    saveRoomState(room, state);
  });

  // Cursor forwarding (room)
  socket.on('cursor', (d) => {
    socket.broadcast.to(room).emit('cursor', { ...d, id: socket.id, name: users[id]?.name, color: users[id]?.color });
  });

  // request-history (per-room)
  socket.on('request-history', () => {
    const state = ensureRoom(room);
    socket.emit('history', state.history);
    socket.emit('history-meta', { historyLen: state.history.length, redoLen: state.redoStack.length });
  });

  // name update
  socket.on('set-name', (name) => {
    if (typeof name === 'string' && name.trim()) {
      users[id].name = name.trim().slice(0, 24);
      broadcastPresence(room);
    }
  });

  socket.on('disconnect', () => {
    console.log('🔴 disconnected', id);
    // cleanup
    delete users[id];
    const state = ensureRoom(room);
    delete state.currentAction[socket.id];
    broadcastPresence(room);
    socket.broadcast.to(room).emit('user:leave', { id: socket.id });
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`🌍 Server running on http://localhost:${PORT}`));
