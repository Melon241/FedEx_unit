import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

export type AdminRecord = {
  id: string;
  email: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
};

export type DriverSessionRecord = {
  id: string;
  name: string;
  normalizedName: string;
  createdAt: string;
  updatedAt: string;
};

export type PinRecord = {
  id: string;
  name: string;
  notes: string | null;
  address: string | null;
  latitude: number;
  longitude: number;
  createdAt: string;
  updatedAt: string;
};

export type LocationRequestRecord = {
  id: string;
  type: 'add' | 'delete';
  status: 'pending' | 'approved' | 'rejected';
  pinId: string | null;
  name: string | null;
  address: string | null;
  notes: string | null;
  latitude: number | null;
  longitude: number | null;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
};

export type PinStepRecord = {
  id: string;
  pinId: string;
  stepKey: string;
  title: string | null;
  custom: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
};

export type StepPhotoRecord = {
  id: string;
  pinId: string;
  stepKey: string;
  objectKey: string;
  url: string;
  contentType: string;
  size: number;
  createdAt: string;
  updatedAt: string;
};

export type StoredPhotoBlob = {
  buffer: Buffer;
  contentType: string;
};

const nowIso = () => new Date().toISOString();

const DRIVER_CACHE_DIR = path.resolve(process.cwd(), '.cache');
const DRIVER_CACHE_FILE = path.join(DRIVER_CACHE_DIR, 'driver-users.json');

const admins = new Map<string, AdminRecord>();
const driverUsers = new Map<string, DriverSessionRecord>();
const driverIdByNormalizedName = new Map<string, string>();
const driverTokens = new Map<string, string>();
const pins = new Map<string, PinRecord>();
const locationRequests = new Map<string, LocationRequestRecord>();
const pinSteps = new Map<string, PinStepRecord[]>();
const stepPhotos = new Map<string, StepPhotoRecord[]>();
const photoBlobs = new Map<string, StoredPhotoBlob>();

let driverFlushChain: Promise<void> = Promise.resolve();

const persistDriverUsers = () => {
  const snapshot = Array.from(driverUsers.values());
  driverFlushChain = driverFlushChain
    .then(async () => {
      await fs.promises.mkdir(DRIVER_CACHE_DIR, { recursive: true });
      const tmp = `${DRIVER_CACHE_FILE}.${process.pid}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(snapshot), 'utf8');
      await fs.promises.rename(tmp, DRIVER_CACHE_FILE);
    })
    .catch(() => {
      // Non-fatal persistence error; in-memory user registry stays active
    });
};

const loadPersistedDriverUsers = () => {
  try {
    if (!fs.existsSync(DRIVER_CACHE_FILE)) return;
    const raw = fs.readFileSync(DRIVER_CACHE_FILE, 'utf8');
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as DriverSessionRecord).id === 'string' &&
        typeof (item as DriverSessionRecord).name === 'string'
      ) {
        const record = item as DriverSessionRecord;
        const cleanName = record.name.trim().replace(/\s+/g, ' ');
        const normalizedName = (record.normalizedName || cleanName).trim().toLowerCase();
        if (!cleanName || !normalizedName || driverIdByNormalizedName.has(normalizedName)) continue;
        const hydrated: DriverSessionRecord = {
          id: record.id,
          name: cleanName,
          normalizedName,
          createdAt: typeof record.createdAt === 'string' ? record.createdAt : nowIso(),
          updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : nowIso(),
        };
        driverUsers.set(hydrated.id, hydrated);
        driverIdByNormalizedName.set(normalizedName, hydrated.id);
      }
    }
  } catch {
    // Ignore unreadable cache file
  }
};

let seeded = false;

export const ensureSeeded = async (): Promise<void> => {
  if (seeded) return;
  seeded = true;
  loadPersistedDriverUsers();

  const seedAdmins = [
    { email: 'admin1@gpsapp.local', password: 'Admin123!' },
    { email: 'admin2@gpsapp.local', password: 'Admin123!' },
  ];

  for (const admin of seedAdmins) {
    const hash = await bcrypt.hash(admin.password, 10);
    const ts = nowIso();
    const record: AdminRecord = {
      id: randomUUID(),
      email: admin.email,
      passwordHash: hash,
      createdAt: ts,
      updatedAt: ts,
    };
    admins.set(record.id, record);
  }

  const ts = nowIso();
  const samplePins: Array<Omit<PinRecord, 'id' | 'createdAt' | 'updatedAt'>> = [
    {
      name: 'Building A - Loading Dock',
      address: '21800 Oxnard St, Woodland Hills, CA 91367',
      notes: 'Enter via north service gate. Ring bell #2 at the bay door.',
      latitude: 34.1784,
      longitude: -118.6032,
    },
    {
      name: 'Oakridge Apartments - Locker Room',
      address: '22120 Ventura Blvd, Woodland Hills, CA 91364',
      notes: 'Gate code #4412. Parcel lockers are left of the leasing office.',
      latitude: 34.1656,
      longitude: -118.6089,
    },
    {
      name: 'Warner Center Suite 140',
      address: '21550 Burbank Blvd, Woodland Hills, CA 91367',
      notes: 'Park in 15-min courier zone on the east side.',
      latitude: 34.1728,
      longitude: -118.5994,
    },
  ];

  for (const item of samplePins) {
    const id = randomUUID();
    pins.set(id, { id, ...item, createdAt: ts, updatedAt: ts });
  }

  const reqId = randomUUID();
  locationRequests.set(reqId, {
    id: reqId,
    type: 'add',
    status: 'pending',
    pinId: null,
    name: 'Westfield Rear Receiving',
    address: '6600 Topanga Canyon Blvd, Canoga Park, CA 91303',
    notes: 'Use Owensmouth Ave alley entrance before 11am.',
    latitude: 34.1903,
    longitude: -118.6058,
    requestedBy: 'Sample Driver',
    createdAt: ts,
    updatedAt: ts,
  });
};

export const store = {
  findAdminByEmail(email: string): AdminRecord | undefined {
    const target = email.toLowerCase();
    for (const admin of admins.values()) {
      if (admin.email === target) return admin;
    }
    return undefined;
  },
  findAdminById(id: string): AdminRecord | undefined {
    return admins.get(id);
  },
  findOrCreateDriverSession(
    rawName: string,
    token: string
  ): { driver: DriverSessionRecord; created: boolean } {
    const cleanName = rawName.trim().replace(/\s+/g, ' ');
    const normalizedName = cleanName.toLowerCase();
    const existingId = driverIdByNormalizedName.get(normalizedName);
    const ts = nowIso();

    if (existingId) {
      const existing = driverUsers.get(existingId);
      if (existing) {
        existing.updatedAt = ts;
        driverTokens.set(token, existing.id);
        persistDriverUsers();
        return { driver: existing, created: false };
      }
    }

    const record: DriverSessionRecord = {
      id: randomUUID(),
      name: cleanName,
      normalizedName,
      createdAt: ts,
      updatedAt: ts,
    };
    driverUsers.set(record.id, record);
    driverIdByNormalizedName.set(normalizedName, record.id);
    driverTokens.set(token, record.id);
    persistDriverUsers();
    return { driver: record, created: true };
  },
  findDriverByToken(token: string): DriverSessionRecord | undefined {
    const driverId = driverTokens.get(token);
    return driverId ? driverUsers.get(driverId) : undefined;
  },
  listDriverNameSuggestions(query: string, limit = 8): string[] {
    const q = query.trim().replace(/\s+/g, ' ').toLowerCase();
    const all = Array.from(driverUsers.values()).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
    const matching = q
      ? all.filter((d) => d.normalizedName.includes(q))
      : all;
    matching.sort((a, b) => {
      if (q) {
        const aPrefix = a.normalizedName.startsWith(q) ? 0 : 1;
        const bPrefix = b.normalizedName.startsWith(q) ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return matching.slice(0, limit).map((d) => d.name);
  },
  listDrivers(): Array<Pick<DriverSessionRecord, 'id' | 'name' | 'createdAt' | 'updatedAt'>> {
    return Array.from(driverUsers.values())
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ id, name, createdAt, updatedAt }) => ({ id, name, createdAt, updatedAt }));
  },
  listPins(): PinRecord[] {
    return Array.from(pins.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  getPin(id: string): PinRecord | undefined {
    return pins.get(id);
  },
  createPin(input: {
    name: string;
    notes: string | null;
    address: string | null;
    latitude: number;
    longitude: number;
  }): PinRecord {
    const ts = nowIso();
    const pin: PinRecord = {
      id: randomUUID(),
      name: input.name,
      notes: input.notes,
      address: input.address,
      latitude: input.latitude,
      longitude: input.longitude,
      createdAt: ts,
      updatedAt: ts,
    };
    pins.set(pin.id, pin);
    return pin;
  },
  updatePin(
    id: string,
    data: Partial<Pick<PinRecord, 'name' | 'notes' | 'address' | 'latitude' | 'longitude'>>
  ): PinRecord | undefined {
    const existing = pins.get(id);
    if (!existing) return undefined;
    const updated: PinRecord = {
      ...existing,
      ...data,
      updatedAt: nowIso(),
    };
    pins.set(id, updated);
    return updated;
  },
  deletePin(id: string): string[] {
    const photos = stepPhotos.get(id) ?? [];
    const keys = photos.map((p) => p.objectKey);
    for (const key of keys) photoBlobs.delete(key);
    stepPhotos.delete(id);
    pinSteps.delete(id);
    pins.delete(id);
    return keys;
  },
  listLocationRequests(): LocationRequestRecord[] {
    return Array.from(locationRequests.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
  },
  getLocationRequest(id: string): LocationRequestRecord | undefined {
    return locationRequests.get(id);
  },
  createLocationRequest(input: {
    type: 'add' | 'delete';
    pinId: string | null;
    name: string | null;
    address: string | null;
    notes: string | null;
    latitude: number | null;
    longitude: number | null;
    requestedBy: string;
  }): LocationRequestRecord {
    const ts = nowIso();
    const record: LocationRequestRecord = {
      id: randomUUID(),
      type: input.type,
      status: 'pending',
      pinId: input.pinId,
      name: input.name,
      address: input.address,
      notes: input.notes,
      latitude: input.latitude,
      longitude: input.longitude,
      requestedBy: input.requestedBy,
      createdAt: ts,
      updatedAt: ts,
    };
    locationRequests.set(record.id, record);
    return record;
  },
  updateLocationRequestStatus(
    id: string,
    status: 'approved' | 'rejected'
  ): LocationRequestRecord | undefined {
    const existing = locationRequests.get(id);
    if (!existing) return undefined;
    const updated: LocationRequestRecord = {
      ...existing,
      status,
      updatedAt: nowIso(),
    };
    locationRequests.set(id, updated);
    return updated;
  },
  getPinSteps(pinId: string): PinStepRecord[] {
    return [...(pinSteps.get(pinId) ?? [])].sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return a.createdAt.localeCompare(b.createdAt);
    });
  },
  getPinPhotos(pinId: string): StepPhotoRecord[] {
    return [...(stepPhotos.get(pinId) ?? [])];
  },
  findPinPhoto(pinId: string, stepKey: string): StepPhotoRecord | undefined {
    return (stepPhotos.get(pinId) ?? []).find((p) => p.stepKey === stepKey);
  },
  savePinStepsAndPrune(
    pinId: string,
    keys: string[],
    details: Record<string, { title?: string; photoKey?: string }>,
    customSteps: string[]
  ): string[] {
    const existing = pinSteps.get(pinId) ?? [];
    const existingMap = new Map(existing.map((s) => [s.stepKey, s]));
    const ts = nowIso();

    const nextSteps: PinStepRecord[] = keys.map((stepKey, index) => {
      const prev = existingMap.get(stepKey);
      const detail = details[stepKey];
      return {
        id: prev?.id ?? randomUUID(),
        pinId,
        stepKey,
        title: detail?.title ?? null,
        custom: customSteps.includes(stepKey),
        position: index,
        createdAt: prev?.createdAt ?? ts,
        updatedAt: ts,
      };
    });
    pinSteps.set(pinId, nextSteps);

    const keptKeys = new Set(keys);
    const referencedPhotoKeys = new Set(
      Object.values(details)
        .map((d) => d.photoKey)
        .filter((k): k is string => Boolean(k))
    );
    const currentPhotos = stepPhotos.get(pinId) ?? [];
    const stale = currentPhotos.filter(
      (p) => !keptKeys.has(p.stepKey) || !referencedPhotoKeys.has(p.objectKey)
    );
    const staleIds = new Set(stale.map((p) => p.id));
    stepPhotos.set(
      pinId,
      currentPhotos.filter((p) => !staleIds.has(p.id))
    );
    for (const p of stale) photoBlobs.delete(p.objectKey);
    return stale.map((p) => p.objectKey);
  },
  upsertStepPhoto(input: {
    pinId: string;
    stepKey: string;
    objectKey: string;
    url: string;
    contentType: string;
    size: number;
  }): { previousObjectKey?: string; photo: StepPhotoRecord } {
    const current = stepPhotos.get(input.pinId) ?? [];
    const existing = current.find((p) => p.stepKey === input.stepKey);
    const ts = nowIso();
    const nextPhoto: StepPhotoRecord = {
      id: existing?.id ?? randomUUID(),
      pinId: input.pinId,
      stepKey: input.stepKey,
      objectKey: input.objectKey,
      url: input.url,
      contentType: input.contentType,
      size: input.size,
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
    };
    const filtered = current.filter((p) => p.stepKey !== input.stepKey);
    filtered.push(nextPhoto);
    stepPhotos.set(input.pinId, filtered);

    const previousObjectKey =
      existing && existing.objectKey !== input.objectKey ? existing.objectKey : undefined;
    if (previousObjectKey) photoBlobs.delete(previousObjectKey);
    return { previousObjectKey, photo: nextPhoto };
  },
  deleteStepPhoto(pinId: string, stepKey: string): string | null {
    const current = stepPhotos.get(pinId) ?? [];
    const target = current.find((p) => p.stepKey === stepKey);
    if (!target) return null;
    stepPhotos.set(
      pinId,
      current.filter((p) => p.id !== target.id)
    );
    photoBlobs.delete(target.objectKey);
    return target.objectKey;
  },
  putPhotoBlob(key: string, buffer: Buffer, contentType: string): void {
    photoBlobs.set(key, { buffer, contentType });
  },
  getPhotoBlob(key: string): StoredPhotoBlob | undefined {
    return photoBlobs.get(key);
  },
  hasPhotoBlob(key: string): boolean {
    return photoBlobs.has(key);
  },
};
