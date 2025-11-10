const canvas = document.getElementById('drawingCanvas');
const ctx = canvas.getContext('2d');

let drawing = false;
let color = '#000000';
let brushSize = 4;
let isEraser = false;
let points = []; // store points for current stroke

function resizeCanvas() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight - document.getElementById('toolbar').offsetHeight;
}
window.addEventListener('resize', resizeCanvas);
resizeCanvas();

function startDrawing(e) {
  drawing = true;
  points = [{ x: e.offsetX, y: e.offsetY }];
}

function stopDrawing() {
  drawing = false;
  points = [];
  ctx.beginPath(); // reset path
}

function draw(e) {
  if (!drawing) return;

  const x = e.offsetX;
  const y = e.offsetY;
  points.push({ x, y });

  ctx.strokeStyle = isEraser ? '#ffffff' : color;
  ctx.lineWidth = brushSize;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Draw smooth line using quadratic curve
  if (points.length < 3) {
    const b = points[0];
    ctx.beginPath();
    ctx.arc(b.x, b.y, ctx.lineWidth / 2, 0, Math.PI * 2, !0);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fill();
    ctx.closePath();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);

  for (let i = 1; i < points.length - 2; i++) {
    const c = (points[i].x + points[i + 1].x) / 2;
    const d = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, c, d);
  }

  // For the last 2 points
  const lastPoint = points[points.length - 1];
  ctx.lineTo(lastPoint.x, lastPoint.y);
  ctx.stroke();
}

// Event listeners
canvas.addEventListener('mousedown', startDrawing);
canvas.addEventListener('mouseup', stopDrawing);
canvas.addEventListener('mouseout', stopDrawing);
canvas.addEventListener('mousemove', draw);

// Toolbar functions
function setColor(newColor) {
  color = newColor;
  isEraser = false;
}
function setBrushSize(size) {
  brushSize = size;
}
function toggleEraser() {
  isEraser = !isEraser;
}
function clearCanvas() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}
