/** The one place that says when route tracking stops. Set TRACKING_STOP_DATE (YYYY-MM-DD) to change it. */
const DEFAULT_STOP_DATE = '2027-03-18';

const readStopDate = (): string => {
  const raw = process.env.TRACKING_STOP_DATE?.trim();
  return raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(raw)) ? raw : DEFAULT_STOP_DATE;
};

export const TRACKING_RADIUS_METERS = 1500;
export const TRACKING_MAX_RUN_MS = 3 * 60 * 60 * 1000;

export const getTrackingStopDate = (): string => readStopDate();

/** Tracking is on through the whole stop date (UTC). Nothing already collected is deleted. */
export const isTrackingActive = (at: Date = new Date()): boolean =>
  at.getTime() < Date.parse(`${readStopDate()}T00:00:00Z`) + 24 * 60 * 60 * 1000;
