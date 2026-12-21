import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { WebSocketServer } from 'ws';
import { createRailPulseApp } from './app.mjs';
import { getLiveRadarFleet } from './services/liveRadarEngine.mjs';

const PORT = Number(process.env.PORT || 3001);

let wss;
function broadcastWs(payload) {
  if (!wss) return;
  const raw = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(raw);
    }
  }
}

const app = createRailPulseApp({ broadcastWs, wsSupported: true });

// Serve built web app when dist/ exists
const DIST_DIR = path.join(process.cwd(), 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get(/^\/(?!api|ws).*/, (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

const server = http.createServer(app);
wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({
      type: 'RADAR_PULSE',
      trains: getLiveRadarFleet(45),
      timestamp: Date.now(),
    })
  );
});

setInterval(() => {
  if (wss.clients.size > 0) {
    broadcastWs({
      type: 'RADAR_PULSE',
      trains: getLiveRadarFleet(45),
      timestamp: Date.now(),
    });
  }
}, 5000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`RailPulse India Server (Real Mode) running on http://0.0.0.0:${PORT}`);
});
