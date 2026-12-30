import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { connectDB } from './config/db.js';
import documentRoutes from './routes/documentRoutes.js';
import { apiRateLimiter, sanitizeRequestInputs } from './middleware/security.js';

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/+$/, '');
}

export function getAllowedOrigins() {
  const configured = process.env.CLIENT_ORIGIN
    ? process.env.CLIENT_ORIGIN.split(',').map(normalizeOrigin).filter(Boolean)
    : [];
  return [...new Set([...DEFAULT_ALLOWED_ORIGINS, ...configured])];
}

let pendingConnectPromise = null;

async function requireDatabaseConnection(_req, res, next) {
  if (mongoose.connection.readyState === 1) {
    return next();
  }

  // In environments where `app.js` handles requests directly (or after a transient drop),
  // attempt a single deduplicated reconnect when MONGO_URI is explicitly configured.
  if (process.env.MONGO_URI) {
    try {
      if (!pendingConnectPromise) {
        pendingConnectPromise = connectDB(process.env.MONGO_URI).finally(() => {
          pendingConnectPromise = null;
        });
      }
      await pendingConnectPromise;
      if (mongoose.connection.readyState === 1) {
        return next();
      }
    } catch (err) {
      console.error('[SyncDoc DB Connect Error]', err.name, err.message);
    }
  }

  return res.status(503).json({
    error: 'Database connection unavailable. Verify MONGO_URI and MongoDB Atlas Network Access.',
  });
}

const app = express();

// Trust the first reverse-proxy hop (Render / Railway / Vercel) for rate-limiting client IPs.
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || getAllowedOrigins().includes(normalizeOrigin(origin))) {
        return callback(null, true);
      }
      return callback(new Error('Origin not allowed by CORS'));
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'x-doc-access-key'],
    exposedHeaders: ['Content-Disposition'],
  })
);
app.use(express.json({ limit: '2mb' }));
app.use(sanitizeRequestInputs);

app.get('/api/health', (_req, res) => {
  const dbReadyState = mongoose.connection.readyState;
  res.json({
    status: 'ok',
    dbConnected: dbReadyState === 1,
    dbReadyState,
  });
});

app.use('/api', apiRateLimiter);
app.use('/api/documents', requireDatabaseConnection, documentRoutes);

app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

app.use((err, _req, res, _next) => {
  if (err.message === 'Origin not allowed by CORS') {
    return res.status(403).json({ error: 'CORS origin denied' });
  }

  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body' });
  }

  if (
    err.name === 'AstValidationError' ||
    err.name === 'ValidationError' ||
    err.name === 'CastError'
  ) {
    return res.status(400).json({ error: err.message });
  }

  if (
    err.name === 'MongoServerSelectionError' ||
    err.name === 'MongoNetworkError' ||
    err.name === 'MongoNotConnectedError' ||
    (err.name === 'MongooseError' && /buffering timed out|connect/i.test(err.message))
  ) {
    console.error('[SyncDoc DB Error]', err.name, err.message);
    return res.status(503).json({
      error: 'Database connection unavailable. Verify MONGO_URI and MongoDB Atlas Network Access.',
    });
  }

  if (
    err.name === 'MongoServerError' &&
    (err.code === 8000 || err.code === 13 || /auth|not authorized/i.test(err.message))
  ) {
    console.error('[SyncDoc DB Auth Error]', err.name, err.code, err.message);
    return res.status(503).json({
      error: 'Database authorization failed. Verify MongoDB Atlas user credentials and permissions.',
    });
  }

  const statusCode = err.statusCode || err.status || 500;
  if (statusCode >= 500) {
    console.error('[SyncDoc API Error]', err.name, err.message);
  }
  res.status(statusCode).json({
    error: statusCode >= 500 ? 'Internal server error' : err.message,
  });
});

export default app;
