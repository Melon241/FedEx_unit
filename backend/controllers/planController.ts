import type { Request, Response } from 'express';
import { store } from '../store';
import { validateImageMagicBytes } from '../utils/imageValidation';

const MAX_PLAN_BYTES = 3 * 1024 * 1024;
const MAX_PLAN_DIMENSION = 4000;
const MAX_BUILDING_LENGTH = 80;
const PLAN_TYPES = new Set(['image/jpeg', 'image/png']);

const dim = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number.parseInt(v, 10) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= MAX_PLAN_DIMENSION ? n : null;
};

const planUrl = (id: string, updatedAt: string) => `/api/plans/${id}/image?v=${Date.parse(updatedAt)}`;

/** Admin: every building a room uses, and whether it has a plan yet. */
export const listBuildings = async (_req: Request, res: Response) => {
  const buildings = await store.listBuildings();
  return res.status(200).json({
    buildings: buildings.map((b) => ({
      building: b.building,
      roomCount: b.roomCount,
      plan: b.plan ? { ...b.plan, imageUrl: planUrl(b.plan.id, b.plan.updatedAt) } : null,
    })),
  });
};

/** Admin: upload or replace a building's plan. The phone has already resized it. JPG or PNG only. */
export const uploadPlan = async (req: Request, res: Response) => {
  const building = typeof req.query.building === 'string' ? req.query.building.trim() : '';
  const width = dim(req.query.w);
  const height = dim(req.query.h);
  const contentType = String(req.headers['content-type'] ?? '').split(';')[0].trim();
  if (!building || building.length > MAX_BUILDING_LENGTH || width === null || height === null) {
    return res.status(400).json({ error: 'Invalid plan details' });
  }
  if (!PLAN_TYPES.has(contentType)) {
    return res.status(400).json({ error: 'Only JPG and PNG plans are accepted. PDF is not supported.' });
  }
  const body = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0) return res.status(400).json({ error: 'Empty file' });
  if (body.length > MAX_PLAN_BYTES) return res.status(413).json({ error: 'The plan is too large (3 MB at most)' });
  if (!validateImageMagicBytes(new Uint8Array(body.subarray(0, 32)), contentType).ok) {
    return res.status(400).json({ error: 'Invalid or corrupted image file' });
  }
  const plan = await store.saveBuildingPlan({ building, contentType, data: body, width, height });
  return res.status(200).json({ plan: { ...plan, imageUrl: planUrl(plan.id, plan.updatedAt) } });
};

export const deletePlan = async (req: Request, res: Response) => {
  const ok = await store.deleteBuildingPlan(req.params.id);
  return ok ? res.status(200).json({ ok: true }) : res.status(404).json({ error: 'Plan not found' });
};

/** Any signed-in user: the plan picture. It is a reference image, never a public file. */
export const getPlanImage = async (req: Request, res: Response) => {
  const image = await store.getBuildingPlanImage(req.params.id);
  if (!image) return res.status(404).json({ error: 'Plan not found' });
  res.setHeader('Content-Type', image.contentType);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.status(200).send(image.data);
};

/** The plan for a room's building, and where the room is marked on it. */
export const getPinPlan = async (req: Request, res: Response) => {
  if (!(await store.getPin(req.params.id))) return res.status(404).json({ error: 'Pin not found' });
  const { plan, mark } = await store.getPlanForPin(req.params.id);
  return res.status(200).json({
    plan: plan ? { ...plan, imageUrl: planUrl(plan.id, plan.updatedAt) } : null,
    mark,
  });
};

/** Admin: mark the room on the plan by hand. x and y are fractions of the image (0 to 1). */
export const setPlanMark = async (req: Request, res: Response) => {
  const x = req.body?.x;
  const y = req.body?.y;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  if (!ok(x) || !ok(y)) return res.status(400).json({ error: 'x and y must be between 0 and 1' });
  if (!(await store.getPin(req.params.id))) return res.status(404).json({ error: 'Pin not found' });
  const { plan } = await store.getPlanForPin(req.params.id);
  if (!plan) return res.status(400).json({ error: "This room's building has no floor plan yet" });
  await store.setPinPlanMark(req.params.id, { x, y });
  return res.status(200).json({ mark: { x, y } });
};

export const clearPlanMark = async (req: Request, res: Response) => {
  if (!(await store.getPin(req.params.id))) return res.status(404).json({ error: 'Pin not found' });
  await store.setPinPlanMark(req.params.id, null);
  return res.status(200).json({ ok: true });
};
