# 🖌️ Real-Time Collaborative Drawing Canvas

A multi-user, **room-based collaborative whiteboard** built with **Node.js**, **Socket.io**, and **vanilla HTML5 Canvas**.

---

## ✨ Features

- 🖊️ Real-time drawing with brush, eraser, shapes (rectangle, circle), and text
- 🧑‍🤝‍🧑 Room-based collaboration (`/` or `/room-name`)
- ♻️ Global Undo/Redo across all users in a room
- 👥 Live user presence and remote cursor tracking
- 💾 Persistent drawing data (auto-saved per room)
- 📱 Mobile and touch-screen support
- ⚡ Performance metrics (FPS, latency display)

---

## 🚀 Setup & Running

1. Clone this repository  
   ```bash
   git clone <repo-url>
   cd collaborative-canvas
2. Install Dependencies
  ```bash
npm install
3. Start the server
  ```bash
  node server/server.js
4. Open your browser and visit
  ```bash
  http://localhost:3000
  
🧪 How to Test with Multiple Users

Open http://localhost:3000 in one tab.

Open the same URL in another tab or incognito window.

Draw in one tab — you’ll see updates in real-time in the other.

To test rooms, open:

http://localhost:3000/room1

http://localhost:3000/room2
Each room has its own isolated canvas and history.

⚠️ Known Limitations

None currently known
(Performance may slow slightly with extremely large histories — thousands of strokes.)

🕒 Time Spent

Approximately 20 hours over 2 days (including debugging and polishing).

🧠 Tech Stack

Frontend: HTML5 Canvas, Vanilla JS

Backend: Node.js, Express, Socket.io

Persistence: JSON per-room history files