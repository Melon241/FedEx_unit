import { createHash, timingSafeEqual } from 'crypto';
import fs from 'fs';
import path from 'path';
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
} from './backend/controllers/navigationController';
import { listHouses } from './backend/controllers/houseController';
import {
  geocodeLocation,
  reverseGeocodeLocation,
} from './backend/controllers/geocodeController';
import {
  createPin,
  deletePin,
  getPin,
  listPins,
  updatePin,
} from './backend/controllers/pinController';
import { searchParking } from './backend/controllers/parkingController';
import {
  approveStepProposal,
  confirmPhotoUpload,
  createPhotoUpload,
  createStepProposal,
  deleteStepPhoto,
  getPinSteps,
  getPrivatePhoto,
  getUploadedPhoto,
  listStepProposals,
  putUploadedPhoto,
  rejectStepProposal,
  savePinSteps,
} from './backend/controllers/stepController';
import {
  adminLogin,
  createDriver,
  driverContinue,
  resetDriverPin,
  revokeDriverPin,
  listDrivers,
  me,
} from './backend/controllers/authController';
import {
  approveLocationRequest,
  createLocationRequest,
  listLocationRequests,
  rejectLocationRequest,
} from './backend/controllers/requestController';
import {
  clearPlanMark,
  deletePlan,
  getPinPlan,
  getPlanImage,
  listBuildings,
  setPlanMark,
  uploadPlan,
} from './backend/controllers/planController';
import {
  downloadRunCsv,
  downloadRunMotion,
  getRun,
  getTrackingConfig,
  listRuns,
  uploadRun,
  uploadRunMotion,
} from './backend/controllers/runController';
import { checkDatabaseHealth, closeDatabase, isDatabaseConfigured } from './backend/db';
import { closeR2 } from './backend/services/r2';
import { ensureSeeded } from './backend/store';
import { asyncHandler } from './backend/utils/asyncHandler';
import { assertAuthConfig, requireAuth, requireRole } from './backend/utils/auth';
import {
  checkOpenFreeMapAvailability,
  getGeoMetricsSnapshot,
  recordOpenFreeMapClientReport,
} from './backend/utils/geoMetrics';
import { logError, logInfo, logWarn, requestLoggerMiddleware } from './backend/utils/logger';
import { readBoundedString } from './backend/utils/validation';

dotenv.config();

const app = express();
const rawPort =
  process.env.NGINX_PORT && process.env.PORT === process.env.NGINX_PORT
    ? (process.env.DEFAULT_APP_PORT ?? '3000')
    : (process.env.PORT ?? '3000');
const PORT = Number(rawPort);
const rawHost = process.env.HOST?.trim();
const HOST =
  !rawHost ||
  /^host$/i.test(rawHost) ||
  rawHost.includes('<') ||
  rawHost.includes('[')
    ? '0.0.0.0'
    : rawHost;
const isProd = process.env.NODE_ENV === 'production' || process.argv.includes('--prod');

if (!Number.isInteger(PORT) || PORT <= 0) {
  throw new Error('PORT must be a positive integer');
}

const allowedOrigins = new Set(
  (process.env.CORS_ORIGINS ?? '')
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
  await ensureSeeded();
  assertAuthConfig();

  const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
  app.set('trust proxy', trustProxy ?? 1);

  app.disable('x-powered-by');

  app.use(
    requestLoggerMiddleware({
      skipPaths: (p) =>
        !isProd &&
        (p.startsWith('/@') ||
          p.startsWith('/node_modules/') ||
          p.startsWith('/src/')),
    })
  );

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      xFrameOptions: false,
      referrerPolicy: { policy: 'no-referrer' },
    })
  );

  if (allowedOrigins.size > 0) {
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
  } else {
    app.use(cors());
  }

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
      let dbCheck: { status: 'connected' | 'memory' | 'unavailable'; latencyMs?: number };
      if (isDatabaseConfigured()) {
        const healthy = await checkDatabaseHealth();
        dbCheck = {
          status: healthy ? 'connected' : 'unavailable',
          latencyMs: Date.now() - dbStart,
        };
      } else {
        dbCheck = { status: 'memory' };
      }

      const redisConfigured = Boolean(process.env.REDIS_URL?.trim());
      const redisCheck = {
        configured: redisConfigured,
        status: redisConfigured ? 'not_checked_in_preview' : 'not_configured',
      };

      const ready = dbCheck.status !== 'unavailable';
      return res.status(ready ? 200 : 503).json({
        status: ready ? 'ok' : 'degraded',
        checks: {
          database: dbCheck,
          redis: redisCheck,
        },
      });
    })
  );

  app.put(
    '/api/uploads/pins/:pinId/:fileName',
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '10mb' }),
    asyncHandler(putUploadedPhoto)
  );
  app.get('/api/uploads/pins/:pinId/:fileName', asyncHandler(getUploadedPhoto));

  app.use('/api', (req, res, next) => {
    if (
      req.path === '/health' ||
      req.path === '/ready' ||
      req.path === '/auth/admin/login' ||
      req.path === '/auth/driver' ||
      req.path.startsWith('/uploads/')
    ) {
      next();
      return;
    }
    if (apiToken && req.get('x-api-token') !== undefined) {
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
      limit: 600,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: rateLimitHandler,
    })
  );
  // A run carries a few thousand location points, so it gets a larger limit than the rest
  app.use('/api/runs', express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '64kb' }));

  // Failed sign-ins only: 10 per 15 minutes from one address, and 10 against one driver name
  const signInLimit = (keyGenerator?: Options['keyGenerator']) =>
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 10,
      skipSuccessfulRequests: true,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: rateLimitHandler,
      ...(keyGenerator ? { keyGenerator } : {}),
    });
  const driverNameKey = (req: Request) =>
    String(req.body?.name ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120);

  app.post('/api/auth/admin/login', signInLimit(), asyncHandler(adminLogin));
  app.post('/api/auth/driver', signInLimit(), signInLimit(driverNameKey), asyncHandler(driverContinue));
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
  app.get('/api/tracking/config', getTrackingConfig);
  app.post('/api/runs', requireRole('driver'), asyncHandler(uploadRun));
  app.post(
    '/api/runs/:id/motion',
    requireRole('driver'),
    express.raw({ type: '*/*', limit: '12mb' }),
    asyncHandler(uploadRunMotion)
  );
  app.get('/api/plans/:id/image', asyncHandler(getPlanImage));
  app.get('/api/pins/:id/plan', asyncHandler(getPinPlan));
  app.get('/api/admin/buildings', requireRole('admin'), asyncHandler(listBuildings));
  app.put(
    '/api/admin/plans',
    requireRole('admin'),
    express.raw({ type: ['image/jpeg', 'image/png', 'application/pdf', 'application/octet-stream'], limit: '4mb' }),
    asyncHandler(uploadPlan)
  );
  app.delete('/api/admin/plans/:id', requireRole('admin'), asyncHandler(deletePlan));
  app.put('/api/admin/pins/:id/plan-mark', requireRole('admin'), asyncHandler(setPlanMark));
  app.delete('/api/admin/pins/:id/plan-mark', requireRole('admin'), asyncHandler(clearPlanMark));
  app.get('/api/admin/runs', requireRole('admin'), asyncHandler(listRuns));
  app.get('/api/admin/runs/:id', requireRole('admin'), asyncHandler(getRun));
  app.get('/api/admin/runs/:id/csv', requireRole('admin'), asyncHandler(downloadRunCsv));
  app.get('/api/admin/runs/:id/motion', requireRole('admin'), asyncHandler(downloadRunMotion));
  app.put('/api/pins/:id/steps', requireRole('admin'), asyncHandler(savePinSteps));
  app.post('/api/pins/:id/photos/presign', requireRole('admin', 'driver'), asyncHandler(createPhotoUpload));
  app.post('/api/pins/:id/photos', requireRole('admin'), asyncHandler(confirmPhotoUpload));
  app.post('/api/pins/:id/proposals', requireRole('driver'), asyncHandler(createStepProposal));
  app.get('/api/files/pins/:pinId/:fileName', asyncHandler(getPrivatePhoto));
  app.delete('/api/pins/:id/photos/:stepKey', requireRole('admin'), asyncHandler(deleteStepPhoto));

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
  app.get('/api/admin/step-proposals', requireRole('admin'), asyncHandler(listStepProposals));
  app.post('/api/admin/step-proposals/:id/approve', requireRole('admin'), asyncHandler(approveStepProposal));
  app.post('/api/admin/step-proposals/:id/reject', requireRole('admin'), asyncHandler(rejectStepProposal));
  app.post('/api/admin/drivers', requireRole('admin'), asyncHandler(createDriver));
  app.post('/api/admin/drivers/:id/pin', requireRole('admin'), asyncHandler(resetDriverPin));
  app.delete('/api/admin/drivers/:id/pin', requireRole('admin'), asyncHandler(revokeDriverPin));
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

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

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

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  const server = app.listen(PORT, HOST, () => {
    logInfo('server_started', { host: HOST, port: PORT });
    void checkOpenFreeMapAvailability().catch(() => undefined);
  });
  server.on('error', (error: unknown) => {
    logError('server_listen_error', {
      message: error instanceof Error ? error.message : 'Unknown error',
    });
    process.exitCode = 1;
  });

  const shutdown = (signal: string) => {
    logInfo('shutdown', { signal });
    const forceExit = setTimeout(() => process.exit(1), 10000);
    forceExit.unref();
    server.close(async () => {
      try {
        await closeDatabase();
        closeR2();
      } finally {
        clearTimeout(forceExit);
        process.exit(0);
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
