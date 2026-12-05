import { createHash, timingSafeEqual } from 'crypto';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import rateLimit, { type Options } from 'express-rate-limit';
import {
  createArea,
  deleteArea,
  detectArea,
  importDataset,
  deleteMockData,
  searchDestinations,
  listAreas,
  updateArea,
  ensureZipAreasSeeded,
} from './controllers/navigationController';
import { geocodeLocation, reverseGeocodeLocation } from './controllers/geocodeController';
import { listHouses } from './controllers/houseController';
import { createPin, deletePin, getPin, listPins, updatePin } from './controllers/pinController';
import { searchParking } from './controllers/parkingController';
import {
  confirmPhotoUpload,
  createPhotoUpload,
  deleteStepPhoto,
  getPinSteps,
  savePinSteps,
} from './controllers/stepController';
import {
  adminLogin,
  driverContinue,
  driverSuggestions,
  listDrivers,
  me,
} from './controllers/authController';
import {
  approveLocationRequest,
  createLocationRequest,
  listLocationRequests,
  rejectLocationRequest,
} from './controllers/requestController';
import { prisma } from './database/prisma';
import { closeR2 } from './services/r2';
import { asyncHandler } from './utils/asyncHandler';
import { assertAuthConfig, requireAuth, requireRole } from './utils/auth';
import {
  checkOpenFreeMapAvailability,
  getGeoMetricsSnapshot,
  recordOpenFreeMapClientReport,
} from './utils/geoMetrics';
import { logError, logInfo, logWarn, requestLoggerMiddleware } from './utils/logger';
import { checkRedisHealth, closeRateLimitStore, createRateLimitStore } from './utils/rateLimitStore';
import { readBoundedString } from './utils/validation';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT ?? 3000);
const rawHost = process.env.HOST?.trim();
const HOST =
  !rawHost ||
  /^host$/i.test(rawHost) ||
  rawHost.includes('<') ||
  rawHost.includes('[')
    ? '0.0.0.0'
    : rawHost;

if (!Number.isInteger(PORT) || PORT <= 0) {
  throw new Error('PORT must be a positive integer');
}

const allowedOrigins = new Set(
  (process.env.CORS_ORIGINS ?? 'http://localhost:8081,http://127.0.0.1:8081')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);

const apiToken = process.env.API_ACCESS_TOKEN;

const tokenMatches = (provided: string): boolean => {
  if (!apiToken) return true;

  const expected = createHash('sha256').update(apiToken).digest();
  const received = createHash('sha256').update(provided).digest();
  return timingSafeEqual(expected, received);
};

const parseTrustProxy = (value?: string): boolean | number | string[] | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase() === 'false') return false;
  if (trimmed.toLowerCase() === 'true') return 1;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);

  const hosts = trimmed.split(',').map((host) => host.trim()).filter(Boolean);
  return hosts.length > 0 ? hosts : undefined;
};

const rateLimitHandler: Options['handler'] = (req, res, _next, options) => {
  logWarn('rate_limit_exceeded', {
    method: req.method,
    path: req.path,
  });
  res.status(options.statusCode).json({ error: 'Too many requests' });
};

const start = async () => {
  assertAuthConfig();

  const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);

  await ensureZipAreasSeeded().catch((error: unknown) => {
    logWarn('zip_seed_skipped', {
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  });

  app.disable('x-powered-by');
  app.use(requestLoggerMiddleware());

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      xFrameOptions: { action: 'deny' },
      hsts: { maxAge: 31536000, includeSubDomains: true },
      referrerPolicy: { policy: 'no-referrer' },
    })
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'x-api-token'],
      maxAge: 600,
    })
  );

  app.get('/api/health', (_req, res) => {
    return res.status(200).json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.get(
    '/api/ready',
    asyncHandler(async (_req, res) => {
      const dbStart = Date.now();
      let dbStatus: { status: 'connected' | 'unavailable'; latencyMs: number };
      try {
        await prisma.$queryRaw`SELECT 1`;
        dbStatus = { status: 'connected', latencyMs: Date.now() - dbStart };
      } catch {
        dbStatus = { status: 'unavailable', latencyMs: Date.now() - dbStart };
      }

      const redisStatus = await checkRedisHealth();
      const ready =
        dbStatus.status === 'connected' &&
        (!redisStatus.configured || redisStatus.status === 'connected');

      return res.status(ready ? 200 : 503).json({
        status: ready ? 'ok' : 'degraded',
        checks: {
          database: dbStatus,
          redis: redisStatus,
        },
      });
    })
  );

  app.use('/api', (req, res, next) => {
    if (
      req.path === '/health' ||
      req.path === '/ready' ||
      req.path === '/auth/admin/login' ||
      req.path === '/auth/driver' ||
      req.path === '/auth/driver/suggestions'
    ) {
      next();
      return;
    }
    if (apiToken) {
      const shared = req.get('x-api-token') ?? '';
      if (!shared || !tokenMatches(shared.trim())) {
        logWarn('unauthorized_request', { method: req.method, path: req.path });
        return res.status(401).json({ error: 'Unauthorized' });
      }
    }
    return requireAuth(req, res, next);
  });

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.vary('Authorization');
    next();
  });

  app.use(
    '/api',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 300,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: rateLimitHandler,
      store: await createRateLimitStore('global'),
    })
  );
  app.use(
    '/api/pins',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 120,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: rateLimitHandler,
      store: await createRateLimitStore('pins'),
    })
  );
  app.use(
    '/api/admin',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 20,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: rateLimitHandler,
      store: await createRateLimitStore('admin'),
    })
  );
  app.use(
    '/api/auth',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: rateLimitHandler,
      store: await createRateLimitStore('auth'),
    })
  );
  app.use(
    '/api/requests',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: rateLimitHandler,
      store: await createRateLimitStore('requests'),
    })
  );
  app.use(
    '/api/geocode',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: rateLimitHandler,
      store: await createRateLimitStore('geocode'),
    })
  );
  app.use(
    '/api/reverse-geocode',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: rateLimitHandler,
      store: await createRateLimitStore('reverse-geocode'),
    })
  );
  app.use(express.json({ limit: '64kb' }));

  app.post('/api/auth/admin/login', asyncHandler(adminLogin));
  app.post('/api/auth/driver', asyncHandler(driverContinue));
  app.get('/api/auth/driver/suggestions', asyncHandler(driverSuggestions));
  app.get('/api/auth/me', requireAuth, asyncHandler(me));

  app.post('/api/detect-area', asyncHandler(detectArea));
  app.get('/api/areas', asyncHandler(listAreas));
  app.post('/api/areas', requireRole('admin'), asyncHandler(createArea));
  app.put('/api/areas/:id', requireRole('admin'), asyncHandler(updateArea));
  app.delete('/api/areas/:id', requireRole('admin'), asyncHandler(deleteArea));
  app.get('/api/houses', asyncHandler(listHouses));
  app.get('/api/search', asyncHandler(searchDestinations));
  app.get('/api/geocode', asyncHandler(geocodeLocation));
  app.get('/api/reverse-geocode', asyncHandler(reverseGeocodeLocation));
  app.get('/api/parking', asyncHandler(searchParking));

  app.get('/api/pins', asyncHandler(listPins));
  app.post('/api/pins', requireRole('admin'), asyncHandler(createPin));
  app.get('/api/pins/:id', asyncHandler(getPin));
  app.put('/api/pins/:id', requireRole('admin'), asyncHandler(updatePin));
  app.delete('/api/pins/:id', requireRole('admin'), asyncHandler(deletePin));

  app.get('/api/pins/:id/steps', asyncHandler(getPinSteps));
  app.put('/api/pins/:id/steps', requireRole('admin', 'driver'), asyncHandler(savePinSteps));
  app.post('/api/pins/:id/photos/presign', requireRole('admin', 'driver'), asyncHandler(createPhotoUpload));
  app.post('/api/pins/:id/photos', requireRole('admin', 'driver'), asyncHandler(confirmPhotoUpload));
  app.delete('/api/pins/:id/photos/:stepKey', requireRole('admin', 'driver'), asyncHandler(deleteStepPhoto));

  app.get('/api/requests', requireRole('admin'), asyncHandler(listLocationRequests));
  app.post('/api/requests', requireRole('driver', 'admin'), asyncHandler(createLocationRequest));
  app.post('/api/requests/:id/approve', requireRole('admin'), asyncHandler(approveLocationRequest));
  app.post('/api/requests/:id/reject', requireRole('admin'), asyncHandler(rejectLocationRequest));

  app.post('/api/geo/tile-status', (req, res) => {
    if (typeof req.body?.ok !== 'boolean') {
      return res.status(400).json({ error: 'ok boolean is required' });
    }
    const detail = readBoundedString(req.body?.detail, 240);
    recordOpenFreeMapClientReport(req.body.ok, detail.ok ? (detail.value ?? undefined) : undefined);
    return res.status(204).send();
  });

  app.get('/api/admin/drivers', requireRole('admin'), asyncHandler(listDrivers));
  app.get(
    '/api/admin/geo-metrics',
    requireRole('admin'),
    asyncHandler(async (req, res) => {
      await checkOpenFreeMapAvailability(req.query.probe === 'true');
      return res.status(200).json(getGeoMetricsSnapshot());
    })
  );
  app.post('/api/admin/import', requireRole('admin'), asyncHandler(importDataset));
  app.delete('/api/admin/data', requireRole('admin'), deleteMockData);

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const candidate = err as { status?: unknown };
    const status =
      typeof candidate?.status === 'number' && candidate.status >= 400 && candidate.status < 500
        ? candidate.status
        : 500;

    logWarn('request_error', {
      method: req.method,
      path: req.path,
      status,
      message: err instanceof Error ? err.message : 'Unknown error',
    });

    if (status === 400) return res.status(400).json({ error: 'Malformed request body' });
    if (status === 413) return res.status(413).json({ error: 'Request entity too large' });
    return res.status(500).json({ error: 'Internal server error' });
  });

  const server = app.listen(PORT, HOST, () => {
    logInfo('server_started', { host: HOST, port: PORT });
    void checkOpenFreeMapAvailability().catch(() => undefined);
  });

  const shutdown = (signal: string) => {
    logInfo('shutdown', { signal });
    const forceExit = setTimeout(() => process.exit(1), 10000);
    forceExit.unref();

    server.close(async () => {
      try {
        await prisma.$disconnect();
        await closeRateLimitStore();
        closeR2();
        clearTimeout(forceExit);
        process.exit(0);
      } catch (error) {
        logError('shutdown_failed', {
          message: error instanceof Error ? error.message : 'Unknown error',
        });
        process.exit(1);
      }
    });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
};

void start().catch((error: unknown) => {
  console.error('Failed to start server', error);
  process.exitCode = 1;
});
