import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

type LogLevel = 'info' | 'warn' | 'error';

const requestContext = new AsyncLocalStorage<{ requestId: string }>();
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.-]{8,64}$/;

export const getRequestId = (): string | undefined => requestContext.getStore()?.requestId;

const emitLog = (level: LogLevel, event: string, fields?: Record<string, unknown>): void => {
  const requestId = getRequestId();
  const payload = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...(requestId ? { requestId } : {}),
    ...fields,
  };
  const line = JSON.stringify(payload);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
};

export const logInfo = (event: string, fields?: Record<string, unknown>): void =>
  emitLog('info', event, fields);

export const logWarn = (event: string, fields?: Record<string, unknown>): void =>
  emitLog('warn', event, fields);

export const logError = (event: string, fields?: Record<string, unknown>): void =>
  emitLog('error', event, fields);

export const requestLoggerMiddleware = (options?: {
  skipPaths?: (path: string) => boolean;
}) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.get('x-request-id')?.trim();
    const requestId = incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();

    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const startNs = process.hrtime.bigint();
    const requestPath = req.originalUrl.split('?')[0] || req.path;

    res.on('finish', () => {
      if (options?.skipPaths?.(requestPath)) return;
      const durationMs = Number(((Number(process.hrtime.bigint() - startNs)) / 1e6).toFixed(2));
      const fields: Record<string, unknown> = {
        method: req.method,
        path: requestPath,
        status: res.statusCode,
        durationMs,
        ip: req.ip,
      };
      if (req.auth) {
        fields.authRole = req.auth.role;
        fields.actorId = req.auth.role === 'admin' ? req.auth.adminId : req.auth.driverId;
      }
      const level: LogLevel =
        res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      emitLog(level, 'http_request', fields);
    });

    requestContext.run({ requestId }, () => {
      next();
    });
  };
};
