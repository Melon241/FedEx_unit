import type { Request, Response } from 'express';
import zlib from 'zlib';
import { store } from '../store';
import {
  getTrackingStopDate,
  isTrackingActive,
  TRACKING_MAX_RUN_MS,
  TRACKING_RADIUS_METERS,
} from '../services/tracking';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const END_REASONS = new Set(['arrived', 'stopped', 'left_area', 'time_limit', 'closed', 'interrupted']);
const EVENT_TYPES = new Set([
  'run_start',
  'step_shown',
  'arrived',
  'stopped',
  'left_area',
  'time_limit',
  'page_hidden',
  'page_visible',
]);
const MAX_FIXES = 12000;
const MAX_EVENTS = 3000;

const isNum = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const optNum = (v: unknown, min: number, max: number): number | null =>
  isNum(v, min, max) ? v : null;
const isoMs = (v: unknown): number | null => {
  if (typeof v !== 'string' || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

const MAX_MOTION_ROWS = 400000;
const MOTION_COLUMNS = ['t_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'heading'];
const HEADING_APIS = new Set(['webkitCompassHeading', 'deviceorientationabsolute', 'deviceorientation']);

/**
 * The motion file of a run: a JSON document, gzipped. The phone sends it gzipped; plain JSON is
 * accepted for phones that cannot compress, and gzipped here.
 */
export const uploadRunMotion = async (req: Request, res: Response) => {
  if (req.auth?.role !== 'driver') return res.status(403).json({ error: 'Forbidden' });
  const id = req.params.id;
  if (!UUID.test(id)) return res.status(400).json({ error: 'Invalid run id' });
  const owner = await store.getGuideRunOwner(id.toLowerCase());
  if (!owner) return res.status(404).json({ error: 'Run not found' });
  if (owner !== req.auth.driverId) return res.status(403).json({ error: 'Forbidden' });
  const body = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0) return res.status(400).json({ error: 'Empty motion file' });

  let text: string;
  try {
    const gz = body.length > 2 && body[0] === 0x1f && body[1] === 0x8b;
    text = (gz ? zlib.gunzipSync(body, { maxOutputLength: 80 * 1024 * 1024 }) : body).toString('utf8');
  } catch {
    return res.status(400).json({ error: 'Motion file is not valid' });
  }
  let doc: { rows?: unknown; headingApi?: unknown; columns?: unknown };
  try {
    doc = JSON.parse(text);
  } catch {
    return res.status(400).json({ error: 'Motion file is not valid' });
  }
  const rows = doc.rows;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_MOTION_ROWS) {
    return res.status(400).json({ error: 'Motion file is not valid' });
  }
  if (JSON.stringify(doc.columns) !== JSON.stringify(MOTION_COLUMNS)) {
    return res.status(400).json({ error: 'Motion columns are wrong' });
  }
  for (const row of rows) {
    if (
      !Array.isArray(row) ||
      row.length !== 8 ||
      !row.every((v, i) => (v === null && i > 0) || (typeof v === 'number' && Number.isFinite(v)))
    ) {
      return res.status(400).json({ error: 'Motion file has a bad row' });
    }
  }
  const headingApi = typeof doc.headingApi === 'string' && HEADING_APIS.has(doc.headingApi) ? doc.headingApi : null;
  const result = await store.saveGuideRunMotion({
    runId: id.toLowerCase(),
    data: zlib.gzipSync(Buffer.from(text, 'utf8')),
    sampleCount: rows.length,
    headingApi,
  });
  return res.status(result.created ? 201 : 200).json({ ok: true, duplicate: !result.created });
};

const readInt = (v: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof v === 'string' ? Number.parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Admin: recorded runs, newest first. */
export const listRuns = async (req: Request, res: Response) => {
  const limit = readInt(req.query.limit, 20, 1, 100);
  const offset = readInt(req.query.offset, 0, 0, 1_000_000);
  const driverAccountId = typeof req.query.driverId === 'string' ? req.query.driverId : undefined;
  const pinId = typeof req.query.pinId === 'string' ? req.query.pinId : undefined;
  const page = await store.listGuideRuns({ limit, offset, driverAccountId, pinId });
  return res.status(200).json({ ...page, hasMore: offset + page.runs.length < page.total });
};

/** Admin: one run with its location trail and step events. */
export const getRun = async (req: Request, res: Response) => {
  const run = await store.getGuideRun(req.params.id.toLowerCase());
  if (!run) return res.status(404).json({ error: 'Run not found' });
  return res.status(200).json({ run });
};

/** A spreadsheet would read a cell that starts with = + - @ as a formula, so defuse those. */
const csvCell = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s) && typeof value === 'string') s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvRow = (cells: unknown[]) => cells.map(csvCell).join(',');

/** Admin: the exact coordinates of a run, or its events with `?type=events`. */
export const downloadRunCsv = async (req: Request, res: Response) => {
  const run = await store.getGuideRun(req.params.id.toLowerCase());
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const events = req.query.type === 'events';
  const lines: string[] = [];
  if (events) {
    lines.push('run_id,driver,room,t_ms,time_utc,event,step_index,step_key,via,direction');
    for (const e of run.events as Record<string, unknown>[]) {
      lines.push(csvRow([run.id, run.driverName, run.pinName, e.tMs, e.at, e.type, e.stepIndex, e.stepKey, e.via, e.direction]));
    }
  } else {
    lines.push('run_id,driver,room,t_ms,time_utc,latitude,longitude,accuracy_m,speed_mps,heading_deg');
    for (const f of run.fixes as Record<string, unknown>[]) {
      lines.push(csvRow([run.id, run.driverName, run.pinName, f.tMs, f.at, f.lat, f.lng, f.accuracy, f.speed, f.heading]));
    }
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="run-${run.id}-${events ? 'events' : 'coordinates'}.csv"`);
  return res.status(200).send(lines.join('\r\n') + '\r\n');
};

/** Admin: the motion file of one run, as it was recorded. */
export const downloadRunMotion = async (req: Request, res: Response) => {
  const data = await store.getGuideRunMotion(req.params.id.toLowerCase());
  if (!data) return res.status(404).json({ error: 'No motion file for this run' });
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="run-${req.params.id.replace(/[^0-9a-f-]/gi, '')}-motion.json.gz"`);
  return res.status(200).send(data);
};

export const getTrackingConfig = (_req: Request, res: Response) => {
  res.status(200).json({
    active: isTrackingActive(),
    stopDate: getTrackingStopDate(),
    radiusMeters: TRACKING_RADIUS_METERS,
    maxRunMinutes: TRACKING_MAX_RUN_MS / 60000,
  });
};

/** A driver's finished run, sent from the phone. Sending the same run twice changes nothing. */
export const uploadRun = async (req: Request, res: Response) => {
  if (req.auth?.role !== 'driver') return res.status(403).json({ error: 'Forbidden' });
  const body = req.body ?? {};

  const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id.toLowerCase() : null;
  const startedMs = isoMs(body.startedAt);
  const endedMs = isoMs(body.endedAt);
  const endReason = typeof body.endReason === 'string' ? body.endReason : '';
  const pinId = typeof body.pinId === 'string' && body.pinId.length <= 80 ? body.pinId : null;
  if (!id || !pinId || startedMs === null || endedMs === null || !END_REASONS.has(endReason)) {
    return res.status(400).json({ error: 'Invalid run' });
  }
  if (endedMs < startedMs || endedMs - startedMs > TRACKING_MAX_RUN_MS + 5 * 60 * 1000) {
    return res.status(400).json({ error: 'Invalid run length' });
  }
  if (!isTrackingActive(new Date(startedMs))) {
    return res.status(403).json({ error: 'Tracking has ended' });
  }
  if (!Array.isArray(body.fixes) || !Array.isArray(body.events)) {
    return res.status(400).json({ error: 'Invalid run' });
  }
  if (body.fixes.length > MAX_FIXES || body.events.length > MAX_EVENTS) {
    return res.status(413).json({ error: 'Run is too large' });
  }

  const fixes = [];
  for (const f of body.fixes) {
    if (!f || !isNum(f.lat, -90, 90) || !isNum(f.lng, -180, 180) || !isNum(f.tMs, 0, 1e9)) {
      return res.status(400).json({ error: 'Invalid location point' });
    }
    fixes.push({
      tMs: f.tMs,
      at: isoMs(f.at) !== null ? f.at : null,
      lat: f.lat,
      lng: f.lng,
      accuracy: optNum(f.accuracy, 0, 1e6),
      speed: optNum(f.speed, 0, 1000),
      heading: optNum(f.heading, 0, 360),
    });
  }
  const events = [];
  for (const e of body.events) {
    if (!e || !EVENT_TYPES.has(e.type) || !isNum(e.tMs, 0, 1e9)) {
      return res.status(400).json({ error: 'Invalid event' });
    }
    events.push({
      type: e.type as string,
      tMs: e.tMs,
      at: isoMs(e.at) !== null ? (e.at as string) : null,
      stepKey: typeof e.stepKey === 'string' ? e.stepKey.slice(0, 80) : null,
      stepIndex: optNum(e.stepIndex, 0, 1000),
      via: e.via === 'swipe' || e.via === 'button' ? (e.via as string) : null,
      direction: e.direction === 'next' || e.direction === 'back' ? (e.direction as string) : null,
    });
  }

  const pin = await store.getPin(pinId);
  if (!pin) return res.status(404).json({ error: 'Room not found' });

  const device = typeof body.device === 'string' ? body.device.slice(0, 200) : null;
  const result = await store.saveGuideRun({
    id,
    driverAccountId: req.auth.driverId,
    pinId,
    pinName: pin.name,
    startedAt: new Date(startedMs).toISOString(),
    endedAt: new Date(endedMs).toISOString(),
    endReason,
    fixes,
    events,
    device,
  });
  if (result.ownerId !== req.auth.driverId) return res.status(409).json({ error: 'Run id already used' });
  return res.status(result.created ? 201 : 200).json({ ok: true, duplicate: !result.created });
};
