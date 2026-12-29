import 'dotenv/config';
import http from 'node:http';
import app from './app.js';
import { connectDB } from './config/db.js';
import { attachSyncGateway } from './realtime/syncGateway.js';

const PORT = Number(process.env.PORT) || 5000;

async function startServer() {
  try {
    await connectDB();
    const httpServer = http.createServer(app);
    const syncGateway = attachSyncGateway(httpServer);
    app.locals.syncGateway = syncGateway;

    httpServer.listen(PORT, () => {
      console.log(`SyncDoc server listening on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('Failed to start SyncDoc server:', error.message);
    process.exit(1);
  }
}

startServer();
