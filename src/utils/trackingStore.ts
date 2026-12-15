/** Runs are written to this phone first, then uploaded. IndexedDB survives a closed tab. */
export type RunFix = {
  tMs: number;
  at: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
};

export type RunEvent = {
  type: string;
  tMs: number;
  at: string;
  stepKey?: string | null;
  stepIndex?: number | null;
  via?: 'swipe' | 'button' | null;
  direction?: 'next' | 'back' | null;
};

export type RunRecord = {
  id: string;
  driverId: string;
  pinId: string;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  lastSeenAt: string;
  fixes: RunFix[];
  events: RunEvent[];
  device: string;
  /** Set once the run itself reached the server, so only the motion file is left to send */
  runSent?: boolean;
  motion?: { count: number; headingApi: string | null };
};

const DB_NAME = 'gps-tracking';
const STORE = 'runs';
const MOTION = 'motion';

const open = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('No local storage'));
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(MOTION)) {
        db.createObjectStore(MOTION, { keyPath: 'seq', autoIncrement: true }).createIndex('runId', 'runId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
};

export const putRun = (record: RunRecord) => run('readwrite', (s) => s.put(record)).then(() => undefined);
export const deleteRun = (id: string) => run('readwrite', (s) => s.delete(id)).then(() => undefined);
export const listRuns = () => run<RunRecord[]>('readonly', (s) => s.getAll());

/** Motion samples are saved in chunks so a long run never has to be rewritten as a whole. */
export const addMotionChunk = async (runId: string, rows: (number | null)[][]): Promise<void> => {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(MOTION, 'readwrite');
      tx.objectStore(MOTION).add({ runId, rows });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
};

export const readMotionRows = async (runId: string): Promise<(number | null)[][]> => {
  const db = await open();
  try {
    const chunks = await new Promise<{ seq: number; rows: (number | null)[][] }[]>((resolve, reject) => {
      const req = db.transaction(MOTION).objectStore(MOTION).index('runId').getAll(runId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return chunks.sort((a, b) => a.seq - b.seq).flatMap((c) => c.rows);
  } finally {
    db.close();
  }
};

export const deleteMotion = async (runId: string): Promise<void> => {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(MOTION, 'readwrite');
      const req = tx.objectStore(MOTION).index('runId').openKeyCursor(IDBKeyRange.only(runId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          tx.objectStore(MOTION).delete(cursor.primaryKey);
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
};
