import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Load root .env (two levels up from apps/api/src/)
dotenv.config({ path: resolve(__dirname, '..', '..', '..', '.env') });

import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { authPlugin } from './plugins/auth.js';
import { authRoutes } from './routes/auth.js';
import { itemRoutes } from './routes/items.js';
import { imageRoutes } from './routes/images.js';
import { outfitRoutes } from './routes/outfits.js';
import { wearLogRoutes } from './routes/wear-logs.js';
import { statsRoutes } from './routes/stats.js';
import { suggestionRoutes } from './routes/suggestions.js';
import { storageLocationRoutes } from './routes/storage-locations.js';
// ---- P6 ----
import { wishlistRoutes } from './routes/wishlist.js';
import { wardrobeGapRoutes } from './routes/wardrobe-gaps.js';
import { p5Routes } from './routes/p5.js'; // P5
// ---- P3 ----
import { journalRoutes } from './routes/journal.js';
import { recapRoutes } from './routes/recap.js';
// ---- P2 ----
import { cutoutRoutes } from './routes/cutout.js';
import { analyzeRoutes } from './routes/analyze.js';
import { tryonRoutes } from './routes/tryon.js'; // T-CL-022
import { hangerRoutes } from './routes/hanger.js'; // T-CL-030
import { outfitCanvasRoutes } from './routes/outfit-canvas.js'; // ---- P4 ----

const app = Fastify({
  logger: {
    level: 'info',
    transport: {
      target: 'pino-pretty',
      options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
    },
  },
});

async function start() {
  // Plugins
  await app.register(cors, {
    origin: process.env.CORS_ORIGIN
      ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim())
      : ['http://localhost:8083'],
    credentials: true,
  });

  await app.register(multipart, {
    limits: {
      fileSize: 10 * 1024 * 1024, // 10MB
      files: 5,
    },
  });

  await app.register(rateLimit, {
    max: 100,
    timeWindow: '1 minute',
  });

  await app.register(authPlugin);

  // Routes
  await app.register(authRoutes);
  await app.register(itemRoutes);
  await app.register(imageRoutes);
  await app.register(outfitRoutes);
  await app.register(wearLogRoutes);
  await app.register(statsRoutes);
  await app.register(suggestionRoutes);
  await app.register(storageLocationRoutes);
  // ---- P6 ----
  await app.register(wishlistRoutes);
  await app.register(wardrobeGapRoutes);
  await app.register(p5Routes); // P5
  // ---- P3 ----
  await app.register(journalRoutes);
  await app.register(recapRoutes);
  // ---- P2 ----
  await app.register(cutoutRoutes);
  await app.register(analyzeRoutes);
  await app.register(tryonRoutes); // T-CL-022
  await app.register(hangerRoutes); // T-CL-030
  await app.register(outfitCanvasRoutes); // ---- P4 ----

  // Health check
  app.get('/api/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

  const port = parseInt(process.env.API_PORT || '3001');
  const host = process.env.API_HOST || '0.0.0.0';

  try {
    await app.listen({ port, host });
    app.log.info(`伺服器已啟動 http://${host}:${port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

start();
