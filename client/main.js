document.addEventListener('DOMContentLoaded', () => {

  const ROOM = (function(){
    const q = new URLSearchParams(window.location.search).get('room');
    if (q) return q;
    const parts = location.pathname.split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : 'main';
  })();

  const socket = io({ query: { room: ROOM } });
  console.log('Joining room:', ROOM);

  // DOM
  const canvas = document.getElementById('drawingCanvas');
  const ctx = canvas.getContext('2d');

  const colorPicker = document.getElementById('colorPicker');
  const brushSizeInput = document.getElementById('brushSize');
  const eraserBtn = document.getElementById('eraser');
  const clearBtn = document.getElementById('clear');
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');

  const historyCounter = document.getElementById('historyCounter');
  const redoCounter = document.getElementById('redoCounter');

  const cursorPreview = document.getElementById('cursorPreview');
  const cursorDot = document.getElementById('cursorDot');
  const cursorEmoji = document.getElementById('cursorEmoji');

  const meBadge = document.getElementById('meBadge');
  const userList = document.getElementById('userList');

  const toastContainer = document.getElementById('toastContainer');

  // state
  let me = { id: null, name: null, color: null };
  let drawing = false;
  let color = '#000000';
  let brushSize = Number(brushSizeInput.value) || 4;
  let isEraser = false;
  let currentTool = 'brush';

    const toolButtons = {
    brush: document.getElementById('tool-brush'),
    rect: document.getElementById('tool-rect'),
    circle: document.getElementById('tool-circle'),
    text: document.getElementById('tool-text'),
  };

  Object.entries(toolButtons).forEach(([tool, btn]) => {
    if (!btn) return;
    btn.addEventListener('click', () => {
      currentTool = tool;
      Object.values(toolButtons).forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  
  // smoothing & batching
  let points = [];
  let sendBuffer = [];
  let sendTimer = null;
  const FLUSH_MS = 30;

  // remote state
  const remoteLast = {};      
  const remoteCursors = {};

  // history meta for UI
  let historyLen = 0;
  let redoLen = 0;

  // network state + pending guards
  let connected = false;
  let pendingUndoRedo = false;
  let lastEmittedShape = null;

  // resize canvas
  function resizeCanvas() {
    const toolbarHeight = document.getElementById('toolbar').offsetHeight || 0;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight - toolbarHeight;
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();


  window.addEventListener('resize', () => {
    resizeCanvas();
    if (socket && socket.connected) socket.emit('request-history');
  });

  // draw helpers
  function drawDot(x, y, size, fillStyle) {
    ctx.beginPath();
    ctx.fillStyle = fillStyle;
    ctx.arc(x, y, size / 2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Toast
  function showToast(message, { duration = 1400 } = {}) {
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = message;
    toastContainer.appendChild(div);
    setTimeout(() => {
      div.classList.add('fade-out');
      setTimeout(() => div.remove(), 220);
    }, duration);
  }

  // Update history UI
  function updateHistoryUI(meta = { historyLen: 0, redoLen: 0 }) {
    historyLen = meta.historyLen || 0;
    redoLen = meta.redoLen || 0;
    historyCounter.textContent = `History: ${historyLen}`;
    redoCounter.textContent = `(Redo: ${redoLen})`;

  // disable when no history or disconnected or a pending undo/redo in flight
    undoBtn.disabled = historyLen === 0 || !connected || pendingUndoRedo;
    redoBtn.disabled = redoLen === 0 || !connected || pendingUndoRedo;
  }
  function setControlsEnabled(enabled) {
    [colorPicker, brushSizeInput, eraserBtn, clearBtn].forEach(c => {
      if (c) c.disabled = !enabled;
    });
    // update undo/redo according to meta
    updateHistoryUI({ historyLen, redoLen });
  }

  // Local drawing functions
  function startDrawing(e) {
    drawing = true;
    const rect = canvas.getBoundingClientRect();
    const startX = e.clientX - rect.left;
    const startY = e.clientY - rect.top;
    points = [{ x: startX, y: startY }];

    if (currentTool === 'brush') {
      drawDot(startX, startY, brushSize, isEraser ? '#ffffff' : color);
      socket.emit('draw', { type: 'start', x: startX / canvas.width, y: startY / canvas.height, color, brushSize, isEraser });
    }
  }

  function drawLocal(e) {
    if (!drawing) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (currentTool === 'brush') {
      // existing smooth brush logic
      points.push({ x, y });
      ctx.strokeStyle = isEraser ? '#ffffff' : color;
      ctx.lineWidth = brushSize;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const prev = points[points.length - 2];
      if (prev) {
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(x, y);
      }
      ctx.stroke();
      sendBuffer.push({ x: x / canvas.width, y: y / canvas.height, color, brushSize, isEraser });
      if (!sendTimer) sendTimer = setTimeout(flushBuffer, FLUSH_MS);
    } else if (currentTool === 'rect' || currentTool === 'circle') {
      const start = points[0];
      if (!canvas.__snapshot) canvas.__snapshot = ctx.getImageData(0, 0, canvas.width, canvas.height);
      // restore base
      ctx.putImageData(canvas.__snapshot, 0, 0);
      const w = x - start.x;
      const h = y - start.y;
      ctx.strokeStyle = color;
      ctx.lineWidth = brushSize;
      ctx.beginPath();
      if (currentTool === 'rect') {
        ctx.rect(start.x, start.y, w, h);
      } else {
        // draw ellipse consistent with server and history replay: interpret
        // start as top-left of bounding box and draw ellipse centered at
        // start+(w/2,h/2) with radii |w/2|, |h/2|. This prevents preview/final
        // mismatches that caused double circles.
        const cx = start.x + w / 2;
        const cy = start.y + h / 2;
        const rx = Math.abs(w / 2);
        const ry = Math.abs(h / 2);
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      }
      ctx.stroke();
    }
  }

  function stopDrawing(e) {
    if (!drawing) return;
    drawing = false;
    if (currentTool === 'brush') {
      flushBuffer();
      socket.emit('draw', { type: 'stop' });
    } else if (currentTool === 'rect' || currentTool === 'circle') {
      const rectBox = canvas.getBoundingClientRect();
      const endX = (e && typeof e.clientX === 'number') ? (e.clientX - rectBox.left) : points[points.length - 1].x;
      const endY = (e && typeof e.clientY === 'number') ? (e.clientY - rectBox.top) : points[points.length - 1].y;
      const start = points[0];
      const w = endX - start.x;
      const h = endY - start.y;
      if (canvas.__snapshot) {
        ctx.putImageData(canvas.__snapshot, 0, 0);
        delete canvas.__snapshot;
      }
      const normStart = { x: start.x / canvas.width, y: start.y / canvas.height };
      const normW = w / canvas.width;
      const normH = h / canvas.height;
     
      const px = (normStart.x || 0) * canvas.width;
      const py = (normStart.y || 0) * canvas.height;
      const pw = (normW || 0) * canvas.width;
      const ph = (normH || 0) * canvas.height;
      ctx.strokeStyle = color || '#000';
      ctx.lineWidth = brushSize || 4;
      ctx.beginPath();
      if (currentTool === 'rect') {
        ctx.strokeRect(px, py, pw, ph);
      } else {
      
        const cx = px + pw / 2;
        const cy = py + ph / 2;
        const rx = Math.abs(pw / 2);
        const ry = Math.abs(ph / 2);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      
      lastEmittedShape = { start: normStart, w: normW, h: normH, tool: currentTool, color, brushSize, ts: Date.now() };
  
      socket.emit('draw', {
        type: 'shape',
        tool: currentTool,          
        color,
        brushSize,
        start: normStart,
        w: normW,
        h: normH
      });
    } else if (currentTool === 'text') {
      const text = prompt("Enter text:");
      if (text) {
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        ctx.font = `${brushSize * 4}px sans-serif`;
        ctx.fillStyle = color;
        ctx.fillText(text, x, y);
        socket.emit('draw', { type: 'text', text, x: x / canvas.width, y: y / canvas.height, color, brushSize });
      }
    }
  }


  function flushBuffer() {
    if (sendBuffer.length > 0 && connected) {
      socket.emit('draw', { type: 'batch', points: sendBuffer });
      sendBuffer = [];
    }
    if (sendTimer) { clearTimeout(sendTimer); sendTimer = null; }
  }
  socket.on('draw', (data) => {
    if (!data) return;
    if (data.type === 'batch' && Array.isArray(data.points)) {
      const id = data.id || 'anon';
      for (const pt of data.points) {
        const x = pt.x * canvas.width;
        const y = pt.y * canvas.height;
        if (!remoteLast[id]) {
          ctx.beginPath();
          ctx.fillStyle = pt.isEraser ? '#ffffff' : (pt.color || '#000');
          ctx.arc(x, y, (pt.brushSize || 4) / 2, 0, Math.PI * 2);
          ctx.fill();
          remoteLast[id] = { x, y, brushSize: pt.brushSize, color: pt.color, isEraser: pt.isEraser };
          continue;
        }
        const prev = remoteLast[id];
        ctx.strokeStyle = pt.isEraser ? '#ffffff' : (pt.color || prev.color || '#000');
        ctx.lineWidth = pt.brushSize || prev.brushSize || 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(x, y);
        ctx.stroke();
        remoteLast[id] = { x, y, brushSize: pt.brushSize, color: pt.color, isEraser: pt.isEraser };
      }
      return;
    }

    // START / MOVE / STOP 
    const id = data.id || 'anon';
    if (data.type === 'start') {
      const x = data.x * canvas.width;
      const y = data.y * canvas.height;
      remoteLast[id] = { x, y, brushSize: data.brushSize, color: data.color, isEraser: data.isEraser };
      ctx.beginPath();
      ctx.fillStyle = data.isEraser ? '#ffffff' : (data.color || '#000');
      ctx.arc(x, y, (data.brushSize || 4) / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    if (data.type === 'move') {
      const x = data.x * canvas.width;
      const y = data.y * canvas.height;
      if (!remoteLast[id]) {
        remoteLast[id] = { x, y, brushSize: data.brushSize, color: data.color, isEraser: data.isEraser };
        ctx.beginPath();
        ctx.fillStyle = data.isEraser ? '#ffffff' : (data.color || '#000');
        ctx.arc(x, y, (data.brushSize || 4) / 2, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      const prev = remoteLast[id];
      ctx.strokeStyle = data.isEraser ? '#ffffff' : (data.color || prev.color || '#000');
      ctx.lineWidth = data.brushSize || prev.brushSize || 4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      const cx = (prev.x + x) / 2;
      const cy = (prev.y + y) / 2;
      ctx.quadraticCurveTo(prev.x, prev.y, cx, cy);
      ctx.lineTo(x, y);
      ctx.stroke();
      remoteLast[id] = { x, y, brushSize: data.brushSize, color: data.color, isEraser: data.isEraser };
      return;
    }
    if (data.type === 'stop') {
      if (remoteLast[id]) delete remoteLast[id];
      return;
    }
    if (data.type === 'shape' && data.tool) {
      const sx = data.start.x * canvas.width;
      const sy = data.start.y * canvas.height;
      const w = (data.w || 0) * canvas.width;
      const h = (data.h || 0) * canvas.height;

      ctx.strokeStyle = data.color || '#000';
      ctx.lineWidth = data.brushSize || 4;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      if (data.tool === 'rect') {
        ctx.strokeRect(sx, sy, w, h);
      } else if (data.tool === 'circle') {
        const cx = sx + w / 2;
        const cy = sy + h / 2;
        ctx.ellipse(cx, cy, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      return;
    }
    if (data.type === 'text' && typeof data.text === 'string') {
      const x = (data.x || 0) * canvas.width;
      const y = (data.y || 0) * canvas.height;
      const size = (data.brushSize || 4) * 4; 
      ctx.font = `${size}px sans-serif`;
      ctx.fillStyle = data.color || '#000';
      ctx.fillText(data.text, x, y);
      return;
    }
  });

  // rebuild from history (server authoritative)
  function rebuildFromHistory(h) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!Array.isArray(h)) return;

    for (const action of h) {
      if (action.type === 'stroke' || (!action.type && action.points)) {
        const pts = (action.points || []).map(p => ({ x: p.x * canvas.width, y: p.y * canvas.height, brushSize: p.brushSize || action.brushSize, color: p.color || action.color, isEraser: p.isEraser || action.isEraser }));
        if (!pts.length) continue;
        ctx.beginPath();
        ctx.fillStyle = action.isEraser ? '#fff' : (action.color || '#000');
        ctx.arc(pts[0].x, pts[0].y, (action.brushSize || pts[0].brushSize || 4) / 2, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = action.isEraser ? '#fff' : (action.color || '#000');
        ctx.lineWidth = action.brushSize || 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (pts.length > 1) {
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length - 1; i++) {
            const c = (pts[i].x + pts[i + 1].x) / 2;
            const d = (pts[i].y + pts[i + 1].y) / 2;
            ctx.quadraticCurveTo(pts[i].x, pts[i].y, c, d);
          }
          const lastPoint = pts[pts.length - 1];
          ctx.lineTo(lastPoint.x, lastPoint.y);
          ctx.stroke();
        }
        continue;
      }

      // shapes
      if (action.type === 'shape') {
        const sx = (action.start.x || 0) * canvas.width;
        const sy = (action.start.y || 0) * canvas.height;
        const w = (action.w || 0) * canvas.width;
        const h = (action.h || 0) * canvas.height;
        ctx.strokeStyle = action.color || '#000';
        ctx.lineWidth = action.brushSize || 4;
        ctx.beginPath();
        if (action.tool === 'rect') {
          ctx.strokeRect(sx, sy, w, h);
        } else if (action.tool === 'circle') {
          const cx = sx + w / 2;
          const cy = sy + h / 2;
          ctx.ellipse(cx, cy, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        continue;
      }

      // text
      if (action.type === 'text') {
        const x = (action.x || 0) * canvas.width;
        const y = (action.y || 0) * canvas.height;
        const size = (action.brushSize || 4) * 4;
        ctx.font = `${size}px sans-serif`;
        ctx.fillStyle = action.color || '#000';
        ctx.fillText(action.text || '', x, y);
        continue;
      }
    }
  }

  // Socket history/meta handlers
  socket.on('history', (h) => {
    rebuildFromHistory(h);
    historyLen = Array.isArray(h) ? h.length : 0;
    pendingUndoRedo = false;
    updateHistoryUI({ historyLen, redoLen });
  });

  socket.on('history-meta', (meta) => {
    // server authoritative for counts
    pendingUndoRedo = false;
    updateHistoryUI(meta || {});
  });

  socket.on('clear', () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    updateHistoryUI({ historyLen: 0, redoLen: 0 });
    showToast('Canvas cleared');
  });

  // presence handlers
  let currentPresence = [];
  socket.on('me', (user) => {
    me = user;
    if (user.color) color = user.color;
    renderPresence(currentPresence);
  });

  socket.on('presence', (list) => {
    currentPresence = list;
    renderPresence(list);
  });

  socket.on('user:leave', ({ id }) => {
    if (remoteLast[id]) delete remoteLast[id];
    removeRemoteCursor(id);
  });

  // remote cursors
  socket.on('cursor', (msg) => {
    if (!msg || !msg.id) return;
    const id = msg.id;
    const x = (msg.x || 0) * canvas.width + canvas.getBoundingClientRect().left;
    const y = (msg.y || 0) * canvas.height + canvas.getBoundingClientRect().top;
    const rc = ensureRemoteCursor(id, { name: msg.name || id, color: msg.color || '#000' });
    rc.el.style.left = x + 'px';
    rc.el.style.top = y + 'px';
    rc.avatar.style.background = msg.color || rc.avatar.style.background;
    rc.tag.textContent = msg.name || rc.tag.textContent;
  });

  // Presence UI
  function renderPresence(list) {
    currentPresence = list;
    meBadge.innerHTML = '';
    userList.innerHTML = '';
    if (me && me.id) {
      const el = document.createElement('div');
      el.style.display = 'flex';
      el.style.alignItems = 'center';
      el.style.gap = '6px';
      el.innerHTML = `<div style="width:12px;height:12px;border-radius:50%;background:${me.color};box-shadow:0 0 0 2px white inset;"></div><strong style="font-size:12px">${me.name}</strong>`;
      meBadge.appendChild(el);
    }
    for (const u of list) {
      if (u.id === me.id) continue;
      const item = document.createElement('div');
      item.style.display = 'flex';
      item.style.alignItems = 'center';
      item.style.gap = '6px';
      const swatch = document.createElement('div');
      swatch.style.width = '12px';
      swatch.style.height = '12px';
      swatch.style.borderRadius = '50%';
      swatch.style.background = u.color;
      swatch.style.boxShadow = '0 0 0 2px white inset';
      const name = document.createElement('div');
      name.textContent = u.name;
      name.style.fontSize = '12px';
      name.style.color = '#222';
      item.appendChild(swatch);
      item.appendChild(name);
      userList.appendChild(item);
    }
  }

  // Remote cursor DOM
  const remoteCursorsMap = {};
  function ensureRemoteCursor(id, meta) {
    if (remoteCursorsMap[id]) return remoteCursorsMap[id];
    const el = document.createElement('div');
    el.className = 'remote-cursor';
    el.style.position = 'absolute';
    el.style.pointerEvents = 'none';
    el.style.zIndex = 2000;
    el.style.display = 'flex';
    el.style.flexDirection = 'column';
    el.style.alignItems = 'center';
    el.style.transform = 'translate(-50%, -120%)';

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.style.width = '22px';
    avatar.style.height = '22px';
    avatar.style.borderRadius = '50%';
    avatar.style.display = 'flex';
    avatar.style.alignItems = 'center';
    avatar.style.justifyContent = 'center';
    avatar.style.color = 'white';
    avatar.style.fontSize = '12px';
    avatar.style.background = meta?.color || '#666';
    avatar.textContent = (meta?.name || 'U').slice(0,2).toUpperCase();

    const tag = document.createElement('div');
    tag.className = 'tag';
    tag.textContent = meta?.name || 'user';
    tag.style.marginTop = '6px';
    tag.style.background = 'rgba(255,255,255,0.95)';
    tag.style.padding = '4px 8px';
    tag.style.borderRadius = '8px';
    tag.style.fontSize = '11px';
    tag.style.boxShadow = '0 2px 6px rgba(0,0,0,0.08)';

    el.appendChild(avatar);
    el.appendChild(tag);
    document.body.appendChild(el);
    remoteCursorsMap[id] = { el, avatar, tag };
    return remoteCursorsMap[id];
  }
  function removeRemoteCursor(id) {
    if (!remoteCursorsMap[id]) return;
    remoteCursorsMap[id].el.remove();
    delete remoteCursorsMap[id];
  }

  // Emit cursor from this client
  function emitCursor(e) {
    if (!connected) return;
    const rect = canvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / canvas.width;
    const ny = (e.clientY - rect.top) / canvas.height;
    socket.emit('cursor', {
      x: nx,
      y: ny,
      brushSize,
      color: me?.color || color,
      isEraser,
      name: me?.name || undefined
    });
  }

  // Local cursor preview
  function updateCursor(pageX, pageY) {
    if (!cursorPreview) return;
    cursorPreview.style.left = pageX + 'px';
    cursorPreview.style.top = pageY + 'px';
    const dotSize = Math.max(6, brushSize * 1.1);
    cursorPreview.style.width = dotSize + 'px';
    cursorPreview.style.height = dotSize + 'px';
    if (cursorDot) cursorDot.style.backgroundColor = isEraser ? '#ddd' : color;
    if (cursorEmoji) cursorEmoji.textContent = isEraser ? '🩹' : '✏️';
    if (cursorEmoji) cursorEmoji.style.fontSize = Math.max(12, Math.min(brushSize * 1.4, 36)) + 'px';
  }

  // Events wiring
 // --- MOUSE EVENTS ---
canvas.addEventListener("mousedown", (e) => {
  startDrawing(e);
  updateCursor(e.pageX, e.pageY);
});
canvas.addEventListener("mouseup", stopDrawing);
canvas.addEventListener("mouseout", stopDrawing);
canvas.addEventListener("mousemove", (e) => {
  drawLocal(e);
  updateCursor(e.pageX, e.pageY);
  emitCursor(e);
});

// --- TOUCH EVENTS ---
canvas.addEventListener("touchstart", (e) => {
  e.preventDefault();
  const t = e.touches[0];
  if (!t) return;
  const touchEvent = { clientX: t.clientX, clientY: t.clientY };
  startDrawing(touchEvent);
  updateCursor(t.clientX, t.clientY);
});

canvas.addEventListener("touchmove", (e) => {
  e.preventDefault();
  const t = e.touches[0];
  if (!t) return;
  const touchEvent = { clientX: t.clientX, clientY: t.clientY };
  drawLocal(touchEvent);
  updateCursor(t.clientX, t.clientY);
  emitCursor(touchEvent);
});

canvas.addEventListener("touchend", (e) => {
  e.preventDefault();
  const t = (e.changedTouches && e.changedTouches[0]) || null;
  const touchEvent = t ? { clientX: t.clientX, clientY: t.clientY } : undefined;
  stopDrawing(touchEvent);
});

  colorPicker.addEventListener('input', (e) => { color = e.target.value; isEraser = false; });
  brushSizeInput.addEventListener('input', (e) => { brushSize = Number(e.target.value) || 4; });
  eraserBtn.addEventListener('click', () => { isEraser = !isEraser; showToast(isEraser ? 'Eraser on' : 'Eraser off'); });

  // Clear
  clearBtn.addEventListener('click', () => {
    if (!connected) { showToast('Disconnected — cannot clear'); return; }
    ctx.clearRect(0,0,canvas.width,canvas.height);
    socket.emit('clear');
    showToast('Canvas cleared');
  });

  // Undo / Redo (guard pending)
  undoBtn.addEventListener('click', () => {
    if (!connected) { showToast('Disconnected — cannot undo'); return; }
    if (undoBtn.disabled) { showToast('Nothing to undo'); return; }
    pendingUndoRedo = true;
    updateHistoryUI({ historyLen, redoLen });
    socket.emit('undo');
    showToast('Undo requested');
  });
  redoBtn.addEventListener('click', () => {
    if (!connected) { showToast('Disconnected — cannot redo'); return; }
    if (redoBtn.disabled) { showToast('Nothing to redo'); return; }
    pendingUndoRedo = true;
    updateHistoryUI({ historyLen, redoLen });
    socket.emit('redo');
    showToast('Redo requested');
  });

  // keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const isMac = navigator.platform.toUpperCase().includes('MAC');
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (!mod) return;
    if (e.key === 'z' || e.key === 'Z') {
      e.preventDefault();
      if (!connected) { showToast('Disconnected — cannot undo'); return; }
      if (undoBtn.disabled) { showToast('Nothing to undo'); return; }
      pendingUndoRedo = true;
      updateHistoryUI({ historyLen, redoLen });
      socket.emit('undo'); showToast('Undo requested');
    }
    if (e.key === 'y' || (e.shiftKey && (e.key === 'Z'))) {
      e.preventDefault();
      if (!connected) { showToast('Disconnected — cannot redo'); return; }
      if (redoBtn.disabled) { showToast('Nothing to redo'); return; }
      pendingUndoRedo = true;
      updateHistoryUI({ historyLen, redoLen });
      socket.emit('redo'); showToast('Redo requested');
    }
  });

  window.addEventListener('beforeunload', () => { flushBuffer(); });

  // debug
  window.__flushDrawBuffer = flushBuffer;
if ('ontouchstart' in window) {
  cursorPreview.style.display = 'none';
}

  updateCursor(window.innerWidth/2, (window.innerHeight - document.getElementById('toolbar').offsetHeight)/2);
  socket.on('connect', () => {
    connected = true;
    showToast('Connected');
    setControlsEnabled(true);
    socket.emit('request-history');
  });

  socket.on('connect_error', (err) => {
    connected = false;
    setControlsEnabled(false);
    showToast('Connection error — retrying');
  });

  socket.on('disconnect', (reason) => {
    connected = false;
    setControlsEnabled(false);
    pendingUndoRedo = false;
    updateHistoryUI({ historyLen, redoLen });
    showToast('Disconnected — reconnecting...');
  });
  socket.on('request-history', () => {
    socket.emit('request-history');
  });
  const fpsValue = document.getElementById('fpsValue');
  const latencyValue = document.getElementById('latencyValue');

  // --- FPS counter ---
  let lastFrameTime = performance.now();
  let frames = 0;
  let fps = 0;
  function updateFPS(now) {
    frames++;
    if (now - lastFrameTime >= 1000) {
      fps = frames;
      frames = 0;
      lastFrameTime = now;
      if (fpsValue) fpsValue.textContent = fps.toString();
    }
    requestAnimationFrame(updateFPS);
  }
  requestAnimationFrame(updateFPS);

  // --- Latency (ping-pong) ---
  let lastPing = Date.now();
  socket.on('pong-check', (start) => {
    const latency = Date.now() - start;
    if (latencyValue) latencyValue.textContent = latency;
  });
  setInterval(() => {
    lastPing = Date.now();
    socket.emit('ping-check', lastPing);
  }, 3000);

});
