import express, { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { config } from './config/index';
import { logger } from './utils/logger';
import { startScheduler, stopScheduler } from './scheduler/task.scheduler';
import { getWorkerStats } from './services/worker.service';
import taskRoutes from './api/routes/task.routes';
import repoRoutes from './api/routes/repo.routes';
import adminRoutes from './api/routes/admin.routes';
import { checkClaudeCli } from './utils/startup';

const app = express();

// ── Middleware ─────────────────────────────────────────────────────────────────
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

// Request logging
app.use((req: Request, _res: Response, next: NextFunction) => {
  logger.debug(`${req.method} ${req.path}`, { query: req.query });
  next();
});

// ── Routes ─────────────────────────────────────────────────────────────────────
app.use('/tasks', taskRoutes);
app.use('/repos', repoRoutes);
app.use('/admin', adminRoutes);

/** Health check — used by Railway's health probe and external monitors */
app.get('/health', (_req: Request, res: Response) => {
  const dbState = mongoose.connection.readyState; // 1 = connected
  res.json({
    status: dbState === 1 ? 'ok' : 'degraded',
    db: dbState === 1 ? 'connected' : 'disconnected',
    worker: getWorkerStats(),
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// ── Global error handler ───────────────────────────────────────────────────────
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  logger.error('Unhandled request error', { message: err.message, stack: err.stack });

  const status = (err as { status?: number }).status ?? 500;
  const message =
    config.server.nodeEnv === 'production' && status === 500
      ? 'Internal server error'
      : err.message;

  res.status(status).json({ error: message });
});

// ── Database + bootstrap ───────────────────────────────────────────────────────
async function bootstrap(): Promise<void> {
  logger.info('Connecting to MongoDB…');
  await mongoose.connect(config.mongodb.uri, {
    serverSelectionTimeoutMS: 10_000,
  });
  logger.info('MongoDB connected', { uri: config.mongodb.uri.replace(/\/\/.*@/, '//***@') });

  await checkClaudeCli();
  startScheduler();

  const server = app.listen(config.server.port, () => {
    logger.info(`HTTP server listening on port ${config.server.port}`, {
      env: config.server.nodeEnv,
    });
  });

  // ── Graceful shutdown ────────────────────────────────────────────────────────
  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal} — shutting down gracefully`);
    stopScheduler();

    server.close(async () => {
      await mongoose.disconnect();
      logger.info('Shutdown complete');
      process.exit(0);
    });

    // Force-kill if graceful shutdown takes too long
    setTimeout(() => {
      logger.error('Graceful shutdown timed out — forcing exit');
      process.exit(1);
    }, 15_000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', { reason });
  });

  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception — exiting', { message: err.message, stack: err.stack });
    process.exit(1);
  });
}

bootstrap().catch((err) => {
  logger.error('Bootstrap failed', { message: err.message, stack: err.stack });
  process.exit(1);
});

export default app;
