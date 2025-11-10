# 🧠 ARCHITECTURE.md — Real-Time Collaborative Drawing Canvas

This document describes the internal architecture, data flow, and real-time synchronization model for the **Collaborative Canvas** project.

---

## ⚙️ Overview

The app enables multiple users to draw together on a shared canvas in real-time.  
Each room (`/`, `/roomA`, `/roomB`, etc.) represents an **independent whiteboard** with its own drawing history, undo/redo stack, and active users.

- **Frontend:** Vanilla JavaScript + HTML5 Canvas
- **Backend:** Node.js + Express + Socket.io
- **Persistence:** JSON-based per-room files in `/server/data`
- **Transport:** WebSocket (bi-directional real-time events)

---

## 🧩 Data Flow

1️⃣ User Action → Canvas → Socket Emit
When a user draws:
- The client captures mouse/touch coordinates.
- These are normalized (`x / canvas.width`, `y / canvas.height`) and sent via:
  ```js
  socket.emit("draw", { type: "batch", points: [...] });

2️⃣ Server → Broadcast

The server:

 Receives the drawing event.
 Appends it to the current room’s history array.
 Broadcasts it to all other users in the same room using:

   io.to(room).emit("draw", data);

3️⃣ New User → Sync

On joining a room, the client sends:

   socket.emit("request-history");

The server responds with the full canvas history and metadata (historyLen, redoLen), allowing the user to reconstruct the full canvas state instantly.

🔁 Undo / Redo Mechanism

 Each room maintains two arrays:

   history → list of past drawing actions

   redoStack → temporarily stores undone actions

| Operation | Description                                                         |
| --------- | ------------------------------------------------------------------- |
| **Undo**  | Pops the last entry from `history` → pushes it to `redoStack`       |
| **Redo**  | Pops the last entry from `redoStack` → pushes it back to `history`  |
| **Sync**  | After each operation, server emits updated `history` to all clients |
  
This ensures global consistency across all users in the room — everyone sees the same canvas state after any undo/redo.

🧑‍🤝‍🧑 Room System

 Each socket connection is automatically assigned a room name based on the URL:

 const room = getRoomFromSocket(socket);
 socket.join(room);

Rooms are fully isolated:
Each room has its own history, redoStack, and data file.
Users in one room do not receive events from another room.

Example:

/roomA → stored in data/roomA.json
/roomB → stored in data/roomB.json

🖊️ Shape & Text Handling

 brush, rect, circle, and text tools are handled on the client.
 When stopped (mouseup), shape or text data is emitted to the server as a single atomic draw action:

 socket.emit('draw', { type: 'shape', tool: 'rect', start, w, h, color, brushSize });

 The server saves it like any other draw operation, ensuring it’s visible to all users and persists after refresh.


⚡ Performance & Optimizations

| Area                    | Strategy                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------- |
| **Drawing Batching**    | Client batches points every 30ms before emitting to reduce network load.                                  |
| **Canvas Rebuild**      | When history changes, the client redraws from a minimal array of strokes instead of replaying all events. |
| **Latency Measurement** | Client pings server every 3s (`ping-check`/`pong-check`) and displays latency in ms.                      |
| **FPS Counter**         | Uses `requestAnimationFrame()` loop to compute current render FPS.                                        |

🧱 File Persistence

Each room’s state is stored as:

server/data/<room>.json
{
  "history": [...],
  "redoStack": [...]
}

Automatically loaded on startup and updated after every draw, undo, redo, or clear.


🧩 Key Socket.io Events

| Event                      | Direction           | Purpose                             |
| -------------------------- | ------------------- | ----------------------------------- |
| `draw`                     | ↔️ Client ↔️ Server | Send/receive draw actions           |
| `cursor`                   | ↔️                  | Broadcast cursor position and color |
| `undo`, `redo`, `clear`    | ↔️                  | Modify room history                 |
| `presence`                 | 🔄 Server → Clients | Broadcast connected users           |
| `history`, `history-meta`  | 🔄                  | Send full canvas + undo/redo counts |
| `request-history`          | Client → Server     | Request full canvas rebuild         |
| `ping-check`, `pong-check` | ↔️                  | Latency measurement                 |


🧭 Summary

1.Architecture: Event-driven, room-isolated, persistent whiteboard
2.Scalability: Each room operates independently — horizontally scalable
3.Reliability: Full persistence and consistent undo/redo synchronization
4.Performance: Batched events + lightweight canvas operations

This design balances simplicity and performance while providing a robust real-time collaboration experience.


