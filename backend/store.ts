import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  disableDatabaseFallback,
  ensureDatabaseSchema,
  getPool,
  isDatabaseConfigured,
  isPostgisEnabled,
} from './db';
import type { BoundingBox } from './utils/validation';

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
  driverAccountId: string | null;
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

export type ZipAreaRecord = {
  id: string;
  zipCode: string;
  name: string;
  city: string;
  state: string;
  country: string;
  center: { latitude: number; longitude: number };
  bounds: { south: number; west: number; north: number; east: number };
  active: boolean;
  sortOrder: number;
  housesSyncedAt: string | null;
};

export type PaginatedResult<T> = {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextCursor: string | null;
};

export type HouseAddressRecord = {
  id: string;
  housenumber: string;
  street: string;
  zip: string;
  city: string;
  address: string;
  latitude: number;
  longitude: number;
  source?: string;
};

export type StoredPhotoBlob = {
  buffer: Buffer;
  contentType: string;
};

const nowIso = () => new Date().toISOString();
const toIso = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) return value;
  return nowIso();
};

const DRIVER_SESSION_TTL_DAYS = 30;
const DRIVER_CACHE_DIR = path.resolve(process.cwd(), '.cache');
const DRIVER_CACHE_FILE = path.join(DRIVER_CACHE_DIR, 'driver-users.json');

export const INITIAL_ZIP_AREAS: ZipAreaRecord[] = [
  {
    id: '91364',
    zipCode: '91364',
    name: 'ZIP 91364',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    center: { latitude: 34.1548, longitude: -118.5948 },
    bounds: { south: 34.138, west: -118.645, north: 34.172, east: -118.568 },
    active: true,
    sortOrder: 1,
    housesSyncedAt: null,
  },
  {
    id: '91365',
    zipCode: '91365',
    name: 'ZIP 91365',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    center: { latitude: 34.173, longitude: -118.606 },
    bounds: { south: 34.165, west: -118.622, north: 34.182, east: -118.59 },
    active: true,
    sortOrder: 2,
    housesSyncedAt: null,
  },
  {
    id: '91367',
    zipCode: '91367',
    name: 'ZIP 91367',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    center: { latitude: 34.178, longitude: -118.623 },
    bounds: { south: 34.172, west: -118.655, north: 34.205, east: -118.588 },
    active: true,
    sortOrder: 3,
    housesSyncedAt: null,
  },
  {
    id: '91371',
    zipCode: '91371',
    name: 'ZIP 91371',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    center: { latitude: 34.181, longitude: -118.571 },
    bounds: { south: 34.172, west: -118.588, north: 34.196, east: -118.56 },
    active: true,
    sortOrder: 4,
    housesSyncedAt: null,
  },
];

export const INITIAL_SEEDED_HOUSES: HouseAddressRecord[] = [
  { id: 'seed:91364:20929', housenumber: '20929', street: 'Ventura Boulevard', zip: '91364', city: 'Woodland Hills', address: '20929 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.1666776, longitude: -118.5891453, source: 'seed' },
  { id: 'seed:91364:21700', housenumber: '21700', street: 'Ventura Boulevard', zip: '91364', city: 'Woodland Hills', address: '21700 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.168479, longitude: -118.6008, source: 'seed' },
  { id: 'seed:91364:22120', housenumber: '22120', street: 'Ventura Boulevard', zip: '91364', city: 'Woodland Hills', address: '22120 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.1656, longitude: -118.6089, source: 'seed' },
  { id: 'seed:91364:21241', housenumber: '21241', street: 'Ventura Boulevard', zip: '91364', city: 'Woodland Hills', address: '21241 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.1674, longitude: -118.5949, source: 'seed' },
  { id: 'seed:91364:4900', housenumber: '4900', street: 'Llano Drive', zip: '91364', city: 'Woodland Hills', address: '4900 Llano Drive, Woodland Hills, CA 91364', latitude: 34.1562, longitude: -118.5945, source: 'seed' },
  { id: 'seed:91365:6100', housenumber: '6100', street: 'Canoga Avenue', zip: '91365', city: 'Woodland Hills', address: '6100 Canoga Avenue, Woodland Hills, CA 91365', latitude: 34.1795, longitude: -118.5975, source: 'seed' },
  { id: 'seed:91365:21600', housenumber: '21600', street: 'Oxnard Street', zip: '91365', city: 'Woodland Hills', address: '21600 Oxnard Street, Woodland Hills, CA 91365', latitude: 34.1783294, longitude: -118.60027, source: 'seed' },
  { id: 'seed:91365:5900', housenumber: '5900', street: 'Canoga Avenue', zip: '91365', city: 'Woodland Hills', address: '5900 Canoga Avenue, Woodland Hills, CA 91365', latitude: 34.1742, longitude: -118.5974, source: 'seed' },
  { id: 'seed:91365:21801', housenumber: '21801', street: 'Burbank Boulevard', zip: '91365', city: 'Woodland Hills', address: '21801 Burbank Boulevard, Woodland Hills, CA 91365', latitude: 34.1722, longitude: -118.6031, source: 'seed' },
  { id: 'seed:91367:21800', housenumber: '21800', street: 'Oxnard Street', zip: '91367', city: 'Woodland Hills', address: '21800 Oxnard Street, Woodland Hills, CA 91367', latitude: 34.1788256, longitude: -118.6028922, source: 'seed' },
  { id: 'seed:91367:21850', housenumber: '21850', street: 'Oxnard Street', zip: '91367', city: 'Woodland Hills', address: '21850 Oxnard Street, Woodland Hills, CA 91367', latitude: 34.1786969, longitude: -118.603642, source: 'seed' },
  { id: 'seed:91367:21550', housenumber: '21550', street: 'Burbank Boulevard', zip: '91367', city: 'Woodland Hills', address: '21550 Burbank Boulevard, Woodland Hills, CA 91367', latitude: 34.1728, longitude: -118.5994, source: 'seed' },
  { id: 'seed:91367:6300', housenumber: '6300', street: 'Variel Avenue', zip: '91367', city: 'Woodland Hills', address: '6300 Variel Avenue, Woodland Hills, CA 91367', latitude: 34.1849214, longitude: -118.5910991, source: 'seed' },
  { id: 'seed:91367:22400', housenumber: '22400', street: 'Victory Boulevard', zip: '91367', city: 'Woodland Hills', address: '22400 Victory Boulevard, Woodland Hills, CA 91367', latitude: 34.1865, longitude: -118.6152, source: 'seed' },
  { id: 'seed:91367:6350', housenumber: '6350', street: 'Topanga Canyon Boulevard', zip: '91367', city: 'Woodland Hills', address: '6350 Topanga Canyon Boulevard, Woodland Hills, CA 91367', latitude: 34.1862, longitude: -118.6059, source: 'seed' },
  { id: 'seed:91371:6201', housenumber: '6201', street: 'Winnetka Avenue', zip: '91371', city: 'Woodland Hills', address: '6201 Winnetka Avenue, Woodland Hills, CA 91371', latitude: 34.1833973, longitude: -118.5797892, source: 'seed' },
  { id: 'seed:91371:20600', housenumber: '20600', street: 'Victory Boulevard', zip: '91371', city: 'Woodland Hills', address: '20600 Victory Boulevard, Woodland Hills, CA 91371', latitude: 34.1865, longitude: -118.5825, source: 'seed' },
  { id: 'seed:91371:6100', housenumber: '6100', street: 'Winnetka Avenue', zip: '91371', city: 'Woodland Hills', address: '6100 Winnetka Avenue, Woodland Hills, CA 91371', latitude: 34.1808, longitude: -118.5712, source: 'seed' },
  { id: 'seed:91371:20400', housenumber: '20400', street: 'Mason Avenue', zip: '91371', city: 'Woodland Hills', address: '20400 Mason Avenue, Woodland Hills, CA 91371', latitude: 34.1825, longitude: -118.5685, source: 'seed' },
];

// Fallback in-memory maps used only when DATABASE_URL is not configured
const admins = new Map<string, AdminRecord>();
const driverUsers = new Map<string, DriverSessionRecord>();
const driverIdByNormalizedName = new Map<string, string>();
const driverTokens = new Map<string, string>();
const pins = new Map<string, PinRecord>();
const locationRequests = new Map<string, LocationRequestRecord>();
const pinSteps = new Map<string, PinStepRecord[]>();
const stepPhotos = new Map<string, StepPhotoRecord[]>();
const photoBlobs = new Map<string, StoredPhotoBlob>();
const zipAreas = new Map<string, ZipAreaRecord>();
const houseAddresses = new Map<string, HouseAddressRecord>();

let driverFlushChain: Promise<void> = Promise.resolve();

const persistDriverUsersLocal = () => {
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

const loadPersistedDriverUsersLocal = () => {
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

const mapPinRow = (row: Record<string, unknown>): PinRecord => ({
  id: String(row.id),
  name: String(row.name),
  notes: row.notes != null ? String(row.notes) : null,
  address: row.address != null ? String(row.address) : null,
  latitude: Number(row.latitude),
  longitude: Number(row.longitude),
  createdAt: toIso(row.createdAt),
  updatedAt: toIso(row.updatedAt),
});

const mapRequestRow = (row: Record<string, unknown>): LocationRequestRecord => ({
  id: String(row.id),
  type: String(row.type) === 'delete' ? 'delete' : 'add',
  status:
    row.status === 'approved' || row.status === 'rejected'
      ? (row.status as 'approved' | 'rejected')
      : 'pending',
  pinId: row.pinId != null ? String(row.pinId) : null,
  name: row.name != null ? String(row.name) : null,
  address: row.address != null ? String(row.address) : null,
  notes: row.notes != null ? String(row.notes) : null,
  latitude: row.latitude != null ? Number(row.latitude) : null,
  longitude: row.longitude != null ? Number(row.longitude) : null,
  requestedBy: String(row.requestedBy),
  driverAccountId: row.driverAccountId != null ? String(row.driverAccountId) : null,
  createdAt: toIso(row.createdAt),
  updatedAt: toIso(row.updatedAt),
});

const mapZipRow = (row: Record<string, unknown>): ZipAreaRecord => ({
  id: String(row.id),
  zipCode: String(row.zipCode || row.id),
  name: String(row.name),
  city: String(row.city ?? ''),
  state: String(row.state ?? ''),
  country: String(row.country ?? 'US'),
  center: { latitude: Number(row.centerLat), longitude: Number(row.centerLng) },
  bounds: {
    south: Number(row.south),
    west: Number(row.west),
    north: Number(row.north),
    east: Number(row.east),
  },
  active: Boolean(row.active),
  sortOrder: Number(row.sortOrder ?? 0),
  housesSyncedAt: row.housesSyncedAt ? toIso(row.housesSyncedAt) : null,
});

const mapHouseRow = (row: Record<string, unknown>): HouseAddressRecord => ({
  id: String(row.id),
  housenumber: String(row.housenumber),
  street: String(row.street),
  zip: String(row.zipId),
  city: String(row.city ?? ''),
  address: String(row.address),
  latitude: Number(row.latitude),
  longitude: Number(row.longitude),
  source: row.source != null ? String(row.source) : 'seed',
});

const encodeCursor = (createdAt: string, id: string): string =>
  Buffer.from(`${createdAt}|${id}`, 'utf8').toString('base64url');

const decodeCursor = (cursor?: string): { createdAt: Date; id: string } | null => {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const sep = raw.indexOf('|');
    if (sep <= 0) return null;
    const ts = raw.slice(0, sep);
    const id = raw.slice(sep + 1);
    const parsedDate = new Date(ts);
    if (!id || Number.isNaN(parsedDate.getTime())) return null;
    return { createdAt: parsedDate, id };
  } catch {
    return null;
  }
};

const haversineMeters = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const r = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const inBbox = (lat: number, lng: number, bbox: BoundingBox): boolean =>
  lat >= bbox.south && lat <= bbox.north && lng >= bbox.west && lng <= bbox.east;

let seeded = false;

export const ensureSeeded = async (): Promise<void> => {
  if (seeded) return;
  seeded = true;

  if (isDatabaseConfigured()) {
    try {
      await ensureDatabaseSchema();
      const db = getPool();

    const adminEmail = process.env.ADMIN_SEED_EMAIL?.trim().toLowerCase();
    const adminPassword = process.env.ADMIN_SEED_PASSWORD;
    if (adminEmail && adminPassword) {
      const hash = await bcrypt.hash(adminPassword, 10);
      await db.query(
        `INSERT INTO "Admin" ("id", "email", "passwordHash", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT ("email") DO UPDATE SET "passwordHash" = EXCLUDED."passwordHash", "updatedAt" = CURRENT_TIMESTAMP`,
        [randomUUID(), adminEmail, hash]
      );
    } else if (process.env.NODE_ENV !== 'production') {
      const existingAdmins = await db.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM "Admin"');
      if (Number(existingAdmins.rows[0]?.count ?? 0) === 0) {
        const devHash = await bcrypt.hash('Admin123!', 10);
        await db.query(
          `INSERT INTO "Admin" ("id", "email", "passwordHash", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT ("email") DO NOTHING`,
          [randomUUID(), 'admin1@gpsapp.local', devHash]
        );
      }
    }

    const areaCount = await db.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM "ZipArea"');
    if (Number(areaCount.rows[0]?.count ?? 0) === 0) {
      for (const area of INITIAL_ZIP_AREAS) {
        await db.query(
          `INSERT INTO "ZipArea" ("id", "zipCode", "name", "city", "state", "country", "centerLat", "centerLng", "south", "west", "north", "east", "active", "sortOrder", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT ("id") DO NOTHING`,
          [
            area.id,
            area.zipCode,
            area.name,
            area.city,
            area.state,
            area.country,
            area.center.latitude,
            area.center.longitude,
            area.bounds.south,
            area.bounds.west,
            area.bounds.north,
            area.bounds.east,
            area.active,
            area.sortOrder,
          ]
        );
      }
    }

    const houseCount = await db.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM "HouseAddress"');
    if (Number(houseCount.rows[0]?.count ?? 0) === 0) {
      for (const house of INITIAL_SEEDED_HOUSES) {
        await db.query(
          `INSERT INTO "HouseAddress" ("id", "zipId", "housenumber", "street", "city", "address", "latitude", "longitude", "source", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT ("id") DO NOTHING`,
          [
            house.id,
            house.zip,
            house.housenumber,
            house.street,
            house.city,
            house.address,
            house.latitude,
            house.longitude,
            house.source ?? 'seed',
          ]
        );
      }
    }

    const pinCount = await db.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM "Pin"');
    if (Number(pinCount.rows[0]?.count ?? 0) === 0) {
      const samplePins = [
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
        await db.query(
          `INSERT INTO "Pin" ("id", "name", "notes", "address", "latitude", "longitude", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
          [randomUUID(), item.name, item.notes, item.address, item.latitude, item.longitude]
        );
      }
    }
      return;
    } catch (error) {
      if (process.env.NODE_ENV === 'production') {
        throw error;
      }
      await disableDatabaseFallback(error instanceof Error ? error.message : 'Database connection failed');
    }
  }

  // Local fallback seeding when DATABASE_URL is not configured
  loadPersistedDriverUsersLocal();

  for (const area of INITIAL_ZIP_AREAS) {
    zipAreas.set(area.id, area);
  }
  for (const house of INITIAL_SEEDED_HOUSES) {
    houseAddresses.set(house.id, house);
  }

  const seedAdmins = [
    { email: 'admin1@gpsapp.local', password: 'Admin123!' },
    { email: 'admin2@gpsapp.local', password: 'Admin123!' },
  ];
  const configuredEmail = process.env.ADMIN_SEED_EMAIL?.trim().toLowerCase();
  const configuredPassword = process.env.ADMIN_SEED_PASSWORD;
  if (configuredEmail && configuredPassword) {
    seedAdmins.unshift({ email: configuredEmail, password: configuredPassword });
  }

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
    driverAccountId: null,
    createdAt: ts,
    updatedAt: ts,
  });
};

export const store = {
  async findAdminByEmail(email: string): Promise<AdminRecord | undefined> {
    const target = email.toLowerCase();
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        'SELECT "id", "email", "passwordHash", "createdAt", "updatedAt" FROM "Admin" WHERE LOWER("email") = $1 LIMIT 1',
        [target]
      );
      const row = res.rows[0];
      if (!row) return undefined;
      return {
        id: String(row.id),
        email: String(row.email),
        passwordHash: String(row.passwordHash),
        createdAt: toIso(row.createdAt),
        updatedAt: toIso(row.updatedAt),
      };
    }
    for (const admin of admins.values()) {
      if (admin.email === target) return admin;
    }
    return undefined;
  },

  async findAdminById(id: string): Promise<AdminRecord | undefined> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        'SELECT "id", "email", "passwordHash", "createdAt", "updatedAt" FROM "Admin" WHERE "id" = $1 LIMIT 1',
        [id]
      );
      const row = res.rows[0];
      if (!row) return undefined;
      return {
        id: String(row.id),
        email: String(row.email),
        passwordHash: String(row.passwordHash),
        createdAt: toIso(row.createdAt),
        updatedAt: toIso(row.updatedAt),
      };
    }
    return admins.get(id);
  },

  async findOrCreateDriverSession(
    rawName: string,
    token: string
  ): Promise<{ driver: DriverSessionRecord; created: boolean }> {
    const cleanName = rawName.trim().replace(/\s+/g, ' ');
    const normalizedName = cleanName.toLowerCase();

    if (isDatabaseConfigured()) {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        const existingRes = await client.query(
          'SELECT "id", "name", "normalizedName", "createdAt", "updatedAt" FROM "DriverAccount" WHERE "normalizedName" = $1 LIMIT 1',
          [normalizedName]
        );
        let driverRow = existingRes.rows[0];
        let created = false;

        if (driverRow) {
          const updatedRes = await client.query(
            'UPDATE "DriverAccount" SET "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $1 RETURNING "id", "name", "normalizedName", "createdAt", "updatedAt"',
            [driverRow.id]
          );
          driverRow = updatedRes.rows[0];
        } else {
          created = true;
          const insertedRes = await client.query(
            `INSERT INTO "DriverAccount" ("id", "name", "normalizedName", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT ("normalizedName") DO UPDATE SET "updatedAt" = CURRENT_TIMESTAMP
             RETURNING "id", "name", "normalizedName", "createdAt", "updatedAt"`,
            [randomUUID(), cleanName, normalizedName]
          );
          driverRow = insertedRes.rows[0];
        }

        const expiresAt = new Date(Date.now() + DRIVER_SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
        await client.query(
          `INSERT INTO "DriverSession" ("id", "name", "token", "driverAccountId", "expiresAt", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
          [randomUUID(), String(driverRow.name), token, String(driverRow.id), expiresAt]
        );
        await client.query('COMMIT');

        return {
          driver: {
            id: String(driverRow.id),
            name: String(driverRow.name),
            normalizedName: String(driverRow.normalizedName),
            createdAt: toIso(driverRow.createdAt),
            updatedAt: toIso(driverRow.updatedAt),
          },
          created,
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    const existingId = driverIdByNormalizedName.get(normalizedName);
    const ts = nowIso();
    if (existingId) {
      const existing = driverUsers.get(existingId);
      if (existing) {
        existing.updatedAt = ts;
        driverTokens.set(token, existing.id);
        persistDriverUsersLocal();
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
    persistDriverUsersLocal();
    return { driver: record, created: true };
  },

  async findDriverByToken(token: string): Promise<DriverSessionRecord | undefined> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        `SELECT
           COALESCE(da."id", ds."id") AS "id",
           COALESCE(da."name", ds."name") AS "name",
           COALESCE(da."normalizedName", LOWER(ds."name")) AS "normalizedName",
           COALESCE(da."createdAt", ds."createdAt") AS "createdAt",
           COALESCE(da."updatedAt", ds."updatedAt") AS "updatedAt"
         FROM "DriverSession" ds
         LEFT JOIN "DriverAccount" da ON da."id" = ds."driverAccountId"
         WHERE ds."token" = $1
           AND (ds."expiresAt" IS NULL OR ds."expiresAt" > CURRENT_TIMESTAMP)
         LIMIT 1`,
        [token]
      );
      const row = res.rows[0];
      if (!row) return undefined;
      return {
        id: String(row.id),
        name: String(row.name),
        normalizedName: String(row.normalizedName),
        createdAt: toIso(row.createdAt),
        updatedAt: toIso(row.updatedAt),
      };
    }

    const driverId = driverTokens.get(token);
    return driverId ? driverUsers.get(driverId) : undefined;
  },

  async listDriverNameSuggestions(query: string, limit = 8): Promise<string[]> {
    const q = query.trim().replace(/\s+/g, ' ').toLowerCase();
    if (isDatabaseConfigured()) {
      const res = q
        ? await getPool().query(
            `SELECT "name"
             FROM "DriverAccount"
             WHERE "normalizedName" LIKE $1
             ORDER BY CASE WHEN "normalizedName" LIKE $2 THEN 0 ELSE 1 END ASC, "updatedAt" DESC
             LIMIT $3`,
            [`%${q}%`, `${q}%`, limit]
          )
        : await getPool().query(
            `SELECT "name" FROM "DriverAccount" ORDER BY "updatedAt" DESC LIMIT $1`,
            [limit]
          );
      return res.rows.map((row) => String(row.name));
    }

    const all = Array.from(driverUsers.values()).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
    const matching = q ? all.filter((d) => d.normalizedName.includes(q)) : all;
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

  async listDriversPaginated(options?: {
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<PaginatedResult<Pick<DriverSessionRecord, 'id' | 'name' | 'createdAt' | 'updatedAt'>>> {
    const limit = options?.limit ?? 50;
    const offset = options?.offset ?? 0;
    const q = options?.query?.trim().replace(/\s+/g, ' ').toLowerCase() ?? '';

    if (isDatabaseConfigured()) {
      const params: unknown[] = [];
      const whereParts: string[] = [];
      if (q) {
        params.push(`%${q}%`);
        whereParts.push(`"normalizedName" LIKE $${params.length}`);
      }
      const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
      const countRes = await getPool().query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM "DriverAccount" ${whereSql}`,
        params
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const dataRes = await getPool().query(
        `SELECT "id", "name", "createdAt", "updatedAt"
         FROM "DriverAccount"
         ${whereSql}
         ORDER BY "updatedAt" DESC, "id" DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );
      const items = dataRes.rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        createdAt: toIso(row.createdAt),
        updatedAt: toIso(row.updatedAt),
      }));
      return {
        items,
        total,
        limit,
        offset,
        hasMore: offset + items.length < total,
        nextCursor: null,
      };
    }

    const filtered = Array.from(driverUsers.values())
      .filter((d) => !q || d.normalizedName.includes(q))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
    const slice = filtered.slice(offset, offset + limit).map(({ id, name, createdAt, updatedAt }) => ({
      id,
      name,
      createdAt,
      updatedAt,
    }));
    return {
      items: slice,
      total: filtered.length,
      limit,
      offset,
      hasMore: offset + slice.length < filtered.length,
      nextCursor: null,
    };
  },

  async listDrivers(): Promise<Array<Pick<DriverSessionRecord, 'id' | 'name' | 'createdAt' | 'updatedAt'>>> {
    const result = await this.listDriversPaginated({ limit: 200, offset: 0 });
    return result.items;
  },

  async listPinsPaginated(options?: {
    bbox?: BoundingBox;
    lat?: number;
    lng?: number;
    radiusMeters?: number;
    query?: string;
    limit?: number;
    offset?: number;
    cursor?: string;
  }): Promise<PaginatedResult<PinRecord>> {
    const limit = options?.limit ?? 200;
    const offset = options?.cursor ? 0 : (options?.offset ?? 0);
    const q = options?.query?.trim() ?? '';
    const cursor = decodeCursor(options?.cursor);

    if (isDatabaseConfigured()) {
      const baseParams: unknown[] = [];
      const baseWhere: string[] = [];

      if (options?.bbox) {
        const { south, west, north, east } = options.bbox;
        if (isPostgisEnabled()) {
          baseParams.push(west, south, east, north);
          const idx = baseParams.length - 3;
          baseWhere.push(
            `"geom" && ST_MakeEnvelope($${idx}, $${idx + 1}, $${idx + 2}, $${idx + 3}, 4326)`
          );
        } else {
          baseParams.push(south, north, west, east);
          const idx = baseParams.length - 3;
          baseWhere.push(
            `"latitude" BETWEEN $${idx} AND $${idx + 1} AND "longitude" BETWEEN $${idx + 2} AND $${idx + 3}`
          );
        }
      }

      if (
        options?.lat != null &&
        options?.lng != null &&
        options?.radiusMeters != null
      ) {
        if (isPostgisEnabled()) {
          baseParams.push(options.lng, options.lat, options.radiusMeters);
          const idx = baseParams.length - 2;
          baseWhere.push(
            `ST_DWithin("geom"::geography, ST_SetSRID(ST_MakePoint($${idx}, $${idx + 1}), 4326)::geography, $${idx + 2})`
          );
        } else {
          const latDelta = options.radiusMeters / 111320;
          const lngDelta =
            options.radiusMeters /
            (111320 * Math.max(Math.cos((options.lat * Math.PI) / 180), 0.01));
          baseParams.push(
            options.lat - latDelta,
            options.lat + latDelta,
            options.lng - lngDelta,
            options.lng + lngDelta
          );
          const idx = baseParams.length - 3;
          baseWhere.push(
            `"latitude" BETWEEN $${idx} AND $${idx + 1} AND "longitude" BETWEEN $${idx + 2} AND $${idx + 3}`
          );
        }
      }

      if (q) {
        baseParams.push(`%${q}%`);
        const p = `$${baseParams.length}`;
        baseWhere.push(
          `("name" ILIKE ${p} OR COALESCE("address", '') ILIKE ${p} OR COALESCE("notes", '') ILIKE ${p})`
        );
      }

      const baseWhereSql = baseWhere.length > 0 ? `WHERE ${baseWhere.join(' AND ')}` : '';
      const countRes = await getPool().query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM "Pin" ${baseWhereSql}`,
        baseParams
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const pageWhere = [...baseWhere];
      const pageParams = [...baseParams];
      if (cursor) {
        pageParams.push(cursor.createdAt, cursor.id);
        const cIdx = pageParams.length - 1;
        pageWhere.push(
          `("createdAt" < $${cIdx} OR ("createdAt" = $${cIdx} AND "id" < $${cIdx + 1}))`
        );
      }

      const pageWhereSql = pageWhere.length > 0 ? `WHERE ${pageWhere.join(' AND ')}` : '';
      pageParams.push(limit + 1);
      const limitParam = `$${pageParams.length}`;
      const offsetSql = cursor ? '' : `OFFSET $${pageParams.length + 1}`;
      if (!cursor) pageParams.push(offset);

      const rowsRes = await getPool().query(
        `SELECT "id", "name", "notes", "address", "latitude", "longitude", "createdAt", "updatedAt"
         FROM "Pin"
         ${pageWhereSql}
         ORDER BY "createdAt" DESC, "id" DESC
         LIMIT ${limitParam} ${offsetSql}`,
        pageParams
      );

      const hasMore = rowsRes.rows.length > limit;
      const items = rowsRes.rows.slice(0, limit).map(mapPinRow);
      const last = items[items.length - 1];
      return {
        items,
        total,
        limit,
        offset,
        hasMore,
        nextCursor: hasMore && last ? encodeCursor(last.createdAt, last.id) : null,
      };
    }

    const qLower = q.toLowerCase();
    let filtered = Array.from(pins.values()).sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
    );
    if (options?.bbox) {
      const box = options.bbox;
      filtered = filtered.filter((p) => inBbox(p.latitude, p.longitude, box));
    }
    if (
      options?.lat != null &&
      options?.lng != null &&
      options?.radiusMeters != null
    ) {
      const { lat, lng, radiusMeters } = options;
      filtered = filtered.filter(
        (p) => haversineMeters(lat, lng, p.latitude, p.longitude) <= radiusMeters
      );
    }
    if (qLower) {
      filtered = filtered.filter(
        (p) =>
          p.name.toLowerCase().includes(qLower) ||
          (p.address ?? '').toLowerCase().includes(qLower) ||
          (p.notes ?? '').toLowerCase().includes(qLower)
      );
    }

    const total = filtered.length;
    let pagedSource = filtered;
    if (cursor) {
      const cIso = cursor.createdAt.toISOString();
      pagedSource = filtered.filter(
        (p) => p.createdAt < cIso || (p.createdAt === cIso && p.id < cursor.id)
      );
    } else if (offset > 0) {
      pagedSource = filtered.slice(offset);
    }

    const items = pagedSource.slice(0, limit);
    const hasMore = pagedSource.length > limit;
    const last = items[items.length - 1];
    return {
      items,
      total,
      limit,
      offset,
      hasMore,
      nextCursor: hasMore && last ? encodeCursor(last.createdAt, last.id) : null,
    };
  },

  async listPins(): Promise<PinRecord[]> {
    const result = await this.listPinsPaginated({ limit: 500, offset: 0 });
    return result.items;
  },

  async getPin(id: string): Promise<PinRecord | undefined> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        'SELECT "id", "name", "notes", "address", "latitude", "longitude", "createdAt", "updatedAt" FROM "Pin" WHERE "id" = $1 LIMIT 1',
        [id]
      );
      return res.rows[0] ? mapPinRow(res.rows[0]) : undefined;
    }
    return pins.get(id);
  },

  async createPin(input: {
    name: string;
    notes: string | null;
    address: string | null;
    latitude: number;
    longitude: number;
  }): Promise<PinRecord> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        `INSERT INTO "Pin" ("id", "name", "notes", "address", "latitude", "longitude", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         RETURNING "id", "name", "notes", "address", "latitude", "longitude", "createdAt", "updatedAt"`,
        [randomUUID(), input.name, input.notes, input.address, input.latitude, input.longitude]
      );
      return mapPinRow(res.rows[0]);
    }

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

  async updatePin(
    id: string,
    data: Partial<Pick<PinRecord, 'name' | 'notes' | 'address' | 'latitude' | 'longitude'>>
  ): Promise<PinRecord | undefined> {
    if (isDatabaseConfigured()) {
      const existing = await this.getPin(id);
      if (!existing) return undefined;
      const res = await getPool().query(
        `UPDATE "Pin"
         SET "name" = $2, "notes" = $3, "address" = $4, "latitude" = $5, "longitude" = $6, "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = $1
         RETURNING "id", "name", "notes", "address", "latitude", "longitude", "createdAt", "updatedAt"`,
        [
          id,
          data.name !== undefined ? data.name : existing.name,
          data.notes !== undefined ? data.notes : existing.notes,
          data.address !== undefined ? data.address : existing.address,
          data.latitude !== undefined ? data.latitude : existing.latitude,
          data.longitude !== undefined ? data.longitude : existing.longitude,
        ]
      );
      return res.rows[0] ? mapPinRow(res.rows[0]) : undefined;
    }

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

  async deletePin(id: string): Promise<string[]> {
    if (isDatabaseConfigured()) {
      const photosRes = await getPool().query(
        'SELECT "objectKey" FROM "StepPhoto" WHERE "pinId" = $1',
        [id]
      );
      const keys = photosRes.rows.map((r) => String(r.objectKey));
      await getPool().query('DELETE FROM "Pin" WHERE "id" = $1', [id]);
      for (const key of keys) photoBlobs.delete(key);
      return keys;
    }

    const photos = stepPhotos.get(id) ?? [];
    const keys = photos.map((p) => p.objectKey);
    for (const key of keys) photoBlobs.delete(key);
    stepPhotos.delete(id);
    pinSteps.delete(id);
    pins.delete(id);
    return keys;
  },

  async listLocationRequestsPaginated(options?: {
    status?: 'pending' | 'approved' | 'rejected';
    limit?: number;
    offset?: number;
  }): Promise<PaginatedResult<LocationRequestRecord>> {
    const limit = options?.limit ?? 50;
    const offset = options?.offset ?? 0;

    if (isDatabaseConfigured()) {
      const params: unknown[] = [];
      const whereParts: string[] = [];
      if (options?.status) {
        params.push(options.status);
        whereParts.push(`"status" = $${params.length}`);
      }
      const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
      const countRes = await getPool().query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM "LocationRequest" ${whereSql}`,
        params
      );
      const total = Number(countRes.rows[0]?.total ?? 0);
      const res = await getPool().query(
        `SELECT "id", "type", "status", "pinId", "name", "address", "notes", "latitude", "longitude", "requestedBy", "driverAccountId", "createdAt", "updatedAt"
         FROM "LocationRequest"
         ${whereSql}
         ORDER BY "createdAt" DESC, "id" DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );
      const items = res.rows.map(mapRequestRow);
      return {
        items,
        total,
        limit,
        offset,
        hasMore: offset + items.length < total,
        nextCursor: null,
      };
    }

    const filtered = Array.from(locationRequests.values())
      .filter((r) => !options?.status || r.status === options.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const items = filtered.slice(offset, offset + limit);
    return {
      items,
      total: filtered.length,
      limit,
      offset,
      hasMore: offset + items.length < filtered.length,
      nextCursor: null,
    };
  },

  async listLocationRequests(): Promise<LocationRequestRecord[]> {
    const result = await this.listLocationRequestsPaginated({ limit: 200, offset: 0 });
    return result.items;
  },

  async getLocationRequest(id: string): Promise<LocationRequestRecord | undefined> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        'SELECT "id", "type", "status", "pinId", "name", "address", "notes", "latitude", "longitude", "requestedBy", "driverAccountId", "createdAt", "updatedAt" FROM "LocationRequest" WHERE "id" = $1 LIMIT 1',
        [id]
      );
      return res.rows[0] ? mapRequestRow(res.rows[0]) : undefined;
    }
    return locationRequests.get(id);
  },

  async createLocationRequest(input: {
    type: 'add' | 'delete';
    pinId: string | null;
    name: string | null;
    address: string | null;
    notes: string | null;
    latitude: number | null;
    longitude: number | null;
    requestedBy: string;
    driverAccountId?: string | null;
  }): Promise<LocationRequestRecord> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        `INSERT INTO "LocationRequest" ("id", "type", "status", "pinId", "name", "address", "notes", "latitude", "longitude", "requestedBy", "driverAccountId", "createdAt", "updatedAt")
         VALUES ($1, $2, 'pending', $3, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         RETURNING "id", "type", "status", "pinId", "name", "address", "notes", "latitude", "longitude", "requestedBy", "driverAccountId", "createdAt", "updatedAt"`,
        [
          randomUUID(),
          input.type,
          input.pinId,
          input.name,
          input.address,
          input.notes,
          input.latitude,
          input.longitude,
          input.requestedBy,
          input.driverAccountId ?? null,
        ]
      );
      return mapRequestRow(res.rows[0]);
    }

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
      driverAccountId: input.driverAccountId ?? null,
      createdAt: ts,
      updatedAt: ts,
    };
    locationRequests.set(record.id, record);
    return record;
  },

  async approveLocationRequest(
    request: LocationRequestRecord
  ): Promise<{ updated: LocationRequestRecord; deletedPhotoKeys: string[] }> {
    if (isDatabaseConfigured()) {
      const client = await getPool().connect();
      const deletedPhotoKeys: string[] = [];
      try {
        await client.query('BEGIN');
        if (request.type === 'add') {
          await client.query(
            `INSERT INTO "Pin" ("id", "name", "notes", "address", "latitude", "longitude", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
            [
              randomUUID(),
              request.name,
              request.notes,
              request.address,
              request.latitude,
              request.longitude,
            ]
          );
        } else if (request.type === 'delete' && request.pinId) {
          const photosRes = await client.query(
            'SELECT "objectKey" FROM "StepPhoto" WHERE "pinId" = $1',
            [request.pinId]
          );
          for (const row of photosRes.rows) {
            deletedPhotoKeys.push(String(row.objectKey));
          }
          await client.query('DELETE FROM "Pin" WHERE "id" = $1', [request.pinId]);
        }

        const updatedRes = await client.query(
          `UPDATE "LocationRequest" SET "status" = 'approved', "updatedAt" = CURRENT_TIMESTAMP
           WHERE "id" = $1
           RETURNING "id", "type", "status", "pinId", "name", "address", "notes", "latitude", "longitude", "requestedBy", "driverAccountId", "createdAt", "updatedAt"`,
          [request.id]
        );
        await client.query('COMMIT');
        for (const key of deletedPhotoKeys) photoBlobs.delete(key);
        return { updated: mapRequestRow(updatedRes.rows[0]), deletedPhotoKeys };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    let deletedPhotoKeys: string[] = [];
    if (request.type === 'add' && request.latitude != null && request.longitude != null && request.name) {
      await this.createPin({
        name: request.name,
        notes: request.notes,
        address: request.address,
        latitude: request.latitude,
        longitude: request.longitude,
      });
    } else if (request.type === 'delete' && request.pinId) {
      deletedPhotoKeys = await this.deletePin(request.pinId);
    }

    const updated = (await this.updateLocationRequestStatus(request.id, 'approved'))!;
    return { updated, deletedPhotoKeys };
  },

  async updateLocationRequestStatus(
    id: string,
    status: 'approved' | 'rejected'
  ): Promise<LocationRequestRecord | undefined> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        `UPDATE "LocationRequest" SET "status" = $2, "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = $1
         RETURNING "id", "type", "status", "pinId", "name", "address", "notes", "latitude", "longitude", "requestedBy", "driverAccountId", "createdAt", "updatedAt"`,
        [id, status]
      );
      return res.rows[0] ? mapRequestRow(res.rows[0]) : undefined;
    }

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

  async getPinSteps(pinId: string): Promise<PinStepRecord[]> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        `SELECT "id", "pinId", "stepKey", "title", "custom", "position", "createdAt", "updatedAt"
         FROM "PinStep"
         WHERE "pinId" = $1
         ORDER BY "position" ASC, "createdAt" ASC`,
        [pinId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        pinId: String(r.pinId),
        stepKey: String(r.stepKey),
        title: r.title != null ? String(r.title) : null,
        custom: Boolean(r.custom),
        position: Number(r.position),
        createdAt: toIso(r.createdAt),
        updatedAt: toIso(r.updatedAt),
      }));
    }

    return [...(pinSteps.get(pinId) ?? [])].sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return a.createdAt.localeCompare(b.createdAt);
    });
  },

  async getPinPhotos(pinId: string): Promise<StepPhotoRecord[]> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        `SELECT "id", "pinId", "stepKey", "objectKey", "url", "contentType", "size", "createdAt", "updatedAt"
         FROM "StepPhoto"
         WHERE "pinId" = $1`,
        [pinId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        pinId: String(r.pinId),
        stepKey: String(r.stepKey),
        objectKey: String(r.objectKey),
        url: String(r.url),
        contentType: String(r.contentType),
        size: Number(r.size),
        createdAt: toIso(r.createdAt),
        updatedAt: toIso(r.updatedAt),
      }));
    }
    return [...(stepPhotos.get(pinId) ?? [])];
  },

  async findPinPhoto(pinId: string, stepKey: string): Promise<StepPhotoRecord | undefined> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        `SELECT "id", "pinId", "stepKey", "objectKey", "url", "contentType", "size", "createdAt", "updatedAt"
         FROM "StepPhoto"
         WHERE "pinId" = $1 AND "stepKey" = $2 LIMIT 1`,
        [pinId, stepKey]
      );
      const r = res.rows[0];
      if (!r) return undefined;
      return {
        id: String(r.id),
        pinId: String(r.pinId),
        stepKey: String(r.stepKey),
        objectKey: String(r.objectKey),
        url: String(r.url),
        contentType: String(r.contentType),
        size: Number(r.size),
        createdAt: toIso(r.createdAt),
        updatedAt: toIso(r.updatedAt),
      };
    }
    return (stepPhotos.get(pinId) ?? []).find((p) => p.stepKey === stepKey);
  },

  async savePinStepsAndPrune(
    pinId: string,
    keys: string[],
    details: Record<string, { title?: string; photoKey?: string }>,
    customSteps: string[]
  ): Promise<string[]> {
    if (isDatabaseConfigured()) {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        const existingStepsRes = await client.query(
          'SELECT "stepKey" FROM "PinStep" WHERE "pinId" = $1',
          [pinId]
        );
        const existingPhotosRes = await client.query(
          'SELECT "id", "stepKey", "objectKey" FROM "StepPhoto" WHERE "pinId" = $1',
          [pinId]
        );

        for (const [index, stepKey] of keys.entries()) {
          const detail = details[stepKey];
          await client.query(
            `INSERT INTO "PinStep" ("id", "pinId", "stepKey", "title", "custom", "position", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT ("pinId", "stepKey")
             DO UPDATE SET "title" = EXCLUDED."title", "custom" = EXCLUDED."custom", "position" = EXCLUDED."position", "updatedAt" = CURRENT_TIMESTAMP`,
            [
              randomUUID(),
              pinId,
              stepKey,
              detail?.title ?? null,
              customSteps.includes(stepKey),
              index,
            ]
          );
        }

        const keptKeys = new Set(keys);
        const removedKeys = existingStepsRes.rows
          .map((r) => String(r.stepKey))
          .filter((k) => !keptKeys.has(k));

        if (removedKeys.length > 0) {
          await client.query(
            'DELETE FROM "PinStep" WHERE "pinId" = $1 AND "stepKey" = ANY($2::text[])',
            [pinId, removedKeys]
          );
        }

        const referencedPhotoKeys = new Set(
          Object.values(details)
            .map((d) => d.photoKey)
            .filter((k): k is string => Boolean(k))
        );

        const stale = existingPhotosRes.rows.filter((r) => {
          const sk = String(r.stepKey);
          const ok = String(r.objectKey);
          return !keptKeys.has(sk) || !referencedPhotoKeys.has(ok);
        });

        if (stale.length > 0) {
          const staleIds = stale.map((r) => String(r.id));
          await client.query(
            'DELETE FROM "StepPhoto" WHERE "id" = ANY($1::text[])',
            [staleIds]
          );
        }

        await client.query('COMMIT');
        const staleObjectKeys = stale.map((r) => String(r.objectKey));
        for (const key of staleObjectKeys) photoBlobs.delete(key);
        return staleObjectKeys;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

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

  async upsertStepPhoto(input: {
    pinId: string;
    stepKey: string;
    objectKey: string;
    url: string;
    contentType: string;
    size: number;
  }): Promise<{ previousObjectKey?: string; photo: StepPhotoRecord }> {
    if (isDatabaseConfigured()) {
      const prev = await this.findPinPhoto(input.pinId, input.stepKey);
      const res = await getPool().query(
        `INSERT INTO "StepPhoto" ("id", "pinId", "stepKey", "objectKey", "url", "contentType", "size", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT ("pinId", "stepKey")
         DO UPDATE SET "objectKey" = EXCLUDED."objectKey", "url" = EXCLUDED."url", "contentType" = EXCLUDED."contentType", "size" = EXCLUDED."size", "updatedAt" = CURRENT_TIMESTAMP
         RETURNING "id", "pinId", "stepKey", "objectKey", "url", "contentType", "size", "createdAt", "updatedAt"`,
        [
          randomUUID(),
          input.pinId,
          input.stepKey,
          input.objectKey,
          input.url,
          input.contentType,
          input.size,
        ]
      );
      const r = res.rows[0];
      const previousObjectKey =
        prev && prev.objectKey !== input.objectKey ? prev.objectKey : undefined;
      if (previousObjectKey) photoBlobs.delete(previousObjectKey);
      return {
        previousObjectKey,
        photo: {
          id: String(r.id),
          pinId: String(r.pinId),
          stepKey: String(r.stepKey),
          objectKey: String(r.objectKey),
          url: String(r.url),
          contentType: String(r.contentType),
          size: Number(r.size),
          createdAt: toIso(r.createdAt),
          updatedAt: toIso(r.updatedAt),
        },
      };
    }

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

  async deleteStepPhoto(pinId: string, stepKey: string): Promise<string | null> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        'DELETE FROM "StepPhoto" WHERE "pinId" = $1 AND "stepKey" = $2 RETURNING "objectKey"',
        [pinId, stepKey]
      );
      const objectKey = res.rows[0]?.objectKey ? String(res.rows[0].objectKey) : null;
      if (objectKey) photoBlobs.delete(objectKey);
      return objectKey;
    }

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

  // ZIP / Geographic Area & House persistence
  async listZipAreasPaginated(options?: {
    activeOnly?: boolean;
    query?: string;
    bbox?: BoundingBox;
    limit?: number;
    offset?: number;
  }): Promise<PaginatedResult<ZipAreaRecord>> {
    const activeOnly = options?.activeOnly ?? true;
    const limit = options?.limit ?? 100;
    const offset = options?.offset ?? 0;
    const q = options?.query?.trim() ?? '';

    if (isDatabaseConfigured()) {
      const params: unknown[] = [];
      const whereParts: string[] = [];
      if (activeOnly) {
        whereParts.push('"active" = true');
      }
      if (q) {
        params.push(`%${q}%`);
        const p = `$${params.length}`;
        whereParts.push(
          `("id" ILIKE ${p} OR "zipCode" ILIKE ${p} OR "name" ILIKE ${p} OR "city" ILIKE ${p} OR "state" ILIKE ${p})`
        );
      }
      if (options?.bbox) {
        const { south, west, north, east } = options.bbox;
        if (isPostgisEnabled()) {
          params.push(west, south, east, north);
          const idx = params.length - 3;
          whereParts.push(
            `"geom" && ST_MakeEnvelope($${idx}, $${idx + 1}, $${idx + 2}, $${idx + 3}, 4326)`
          );
        } else {
          params.push(north, south, east, west);
          const idx = params.length - 3;
          whereParts.push(
            `"south" <= $${idx} AND "north" >= $${idx + 1} AND "west" <= $${idx + 2} AND "east" >= $${idx + 3}`
          );
        }
      }

      const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
      const countRes = await getPool().query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM "ZipArea" ${whereSql}`,
        params
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const res = await getPool().query(
        `SELECT "id", "zipCode", "name", "city", "state", "country", "centerLat", "centerLng", "south", "west", "north", "east", "active", "sortOrder", "housesSyncedAt"
         FROM "ZipArea"
         ${whereSql}
         ORDER BY "sortOrder" ASC, "id" ASC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );
      const items = res.rows.map(mapZipRow);
      return {
        items,
        total,
        limit,
        offset,
        hasMore: offset + items.length < total,
        nextCursor: null,
      };
    }

    const qLower = q.toLowerCase();
    let items = Array.from(zipAreas.values());
    if (activeOnly) items = items.filter((z) => z.active);
    if (qLower) {
      items = items.filter((z) =>
        `${z.id} ${z.zipCode} ${z.name} ${z.city} ${z.state}`.toLowerCase().includes(qLower)
      );
    }
    if (options?.bbox) {
      const b = options.bbox;
      items = items.filter(
        (z) =>
          z.bounds.south <= b.north &&
          z.bounds.north >= b.south &&
          z.bounds.west <= b.east &&
          z.bounds.east >= b.west
      );
    }
    items.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
    const slice = items.slice(offset, offset + limit);
    return {
      items: slice,
      total: items.length,
      limit,
      offset,
      hasMore: offset + slice.length < items.length,
      nextCursor: null,
    };
  },

  async listZipAreas(activeOnly = true): Promise<ZipAreaRecord[]> {
    const res = await this.listZipAreasPaginated({ activeOnly, limit: 500, offset: 0 });
    return res.items;
  },

  async getZipArea(id: string): Promise<ZipAreaRecord | undefined> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        `SELECT "id", "zipCode", "name", "city", "state", "country", "centerLat", "centerLng", "south", "west", "north", "east", "active", "sortOrder", "housesSyncedAt"
         FROM "ZipArea" WHERE "id" = $1 LIMIT 1`,
        [id]
      );
      return res.rows[0] ? mapZipRow(res.rows[0]) : undefined;
    }
    return zipAreas.get(id);
  },

  async detectZipArea(lat: number, lng: number): Promise<ZipAreaRecord | undefined> {
    if (isDatabaseConfigured() && isPostgisEnabled()) {
      const res = await getPool().query(
        `SELECT "id", "zipCode", "name", "city", "state", "country", "centerLat", "centerLng", "south", "west", "north", "east", "active", "sortOrder", "housesSyncedAt"
         FROM "ZipArea"
         WHERE "active" = true
           AND ST_Covers("geom", ST_SetSRID(ST_MakePoint($1, $2), 4326))
         ORDER BY "sortOrder" ASC, "id" ASC
         LIMIT 1`,
        [lng, lat]
      );
      if (res.rows[0]) return mapZipRow(res.rows[0]);
    }

    const areas = await this.listZipAreas(true);
    return (
      areas.find(
        (a) =>
          lat >= a.bounds.south &&
          lat <= a.bounds.north &&
          lng >= a.bounds.west &&
          lng <= a.bounds.east
      ) ??
      areas.find(
        (a) =>
          Math.abs(a.center.latitude - lat) <= 0.05 &&
          Math.abs(a.center.longitude - lng) <= 0.05
      )
    );
  },

  async upsertZipArea(area: ZipAreaRecord): Promise<ZipAreaRecord> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query(
        `INSERT INTO "ZipArea" ("id", "zipCode", "name", "city", "state", "country", "centerLat", "centerLng", "south", "west", "north", "east", "active", "sortOrder", "housesSyncedAt", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT ("id") DO UPDATE SET
           "zipCode" = EXCLUDED."zipCode",
           "name" = EXCLUDED."name",
           "city" = EXCLUDED."city",
           "state" = EXCLUDED."state",
           "country" = EXCLUDED."country",
           "centerLat" = EXCLUDED."centerLat",
           "centerLng" = EXCLUDED."centerLng",
           "south" = EXCLUDED."south",
           "west" = EXCLUDED."west",
           "north" = EXCLUDED."north",
           "east" = EXCLUDED."east",
           "active" = EXCLUDED."active",
           "sortOrder" = EXCLUDED."sortOrder",
           "updatedAt" = CURRENT_TIMESTAMP
         RETURNING "id", "zipCode", "name", "city", "state", "country", "centerLat", "centerLng", "south", "west", "north", "east", "active", "sortOrder", "housesSyncedAt"`,
        [
          area.id,
          area.zipCode || area.id,
          area.name,
          area.city,
          area.state,
          area.country || 'US',
          area.center.latitude,
          area.center.longitude,
          area.bounds.south,
          area.bounds.west,
          area.bounds.north,
          area.bounds.east,
          area.active,
          area.sortOrder,
          area.housesSyncedAt ? new Date(area.housesSyncedAt) : null,
        ]
      );
      return mapZipRow(res.rows[0]);
    }
    zipAreas.set(area.id, area);
    return area;
  },

  async deleteZipArea(id: string): Promise<boolean> {
    if (isDatabaseConfigured()) {
      const res = await getPool().query('DELETE FROM "ZipArea" WHERE "id" = $1 RETURNING "id"', [id]);
      return (res.rowCount ?? 0) > 0;
    }
    const existed = zipAreas.delete(id);
    if (existed) {
      for (const [houseId, house] of houseAddresses.entries()) {
        if (house.zip === id) houseAddresses.delete(houseId);
      }
    }
    return existed;
  },

  async markZipAreaSynced(zipId: string): Promise<void> {
    const ts = nowIso();
    if (isDatabaseConfigured()) {
      await getPool().query(
        'UPDATE "ZipArea" SET "housesSyncedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $1',
        [zipId]
      );
      return;
    }
    const existing = zipAreas.get(zipId);
    if (existing) {
      zipAreas.set(zipId, { ...existing, housesSyncedAt: ts });
    }
  },

  async listHousesPaginated(options?: {
    areaId?: string;
    bbox?: BoundingBox;
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<PaginatedResult<HouseAddressRecord>> {
    const limit = options?.limit ?? 200;
    const offset = options?.offset ?? 0;
    const q = options?.query?.trim() ?? '';

    if (isDatabaseConfigured()) {
      const params: unknown[] = [];
      const whereParts: string[] = [];

      if (options?.areaId) {
        params.push(options.areaId);
        whereParts.push(`"zipId" = $${params.length}`);
      }
      if (options?.bbox) {
        const { south, west, north, east } = options.bbox;
        if (isPostgisEnabled()) {
          params.push(west, south, east, north);
          const idx = params.length - 3;
          whereParts.push(
            `"geom" && ST_MakeEnvelope($${idx}, $${idx + 1}, $${idx + 2}, $${idx + 3}, 4326)`
          );
        } else {
          params.push(south, north, west, east);
          const idx = params.length - 3;
          whereParts.push(
            `"latitude" BETWEEN $${idx} AND $${idx + 1} AND "longitude" BETWEEN $${idx + 2} AND $${idx + 3}`
          );
        }
      }
      if (q) {
        const tokens = q.split(/\s+/).filter(Boolean).slice(0, 6);
        for (const token of tokens) {
          params.push(`%${token}%`);
          const p = `$${params.length}`;
          whereParts.push(
            `("housenumber" ILIKE ${p} OR "street" ILIKE ${p} OR "zipId" ILIKE ${p} OR "address" ILIKE ${p})`
          );
        }
      }

      const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
      const countRes = await getPool().query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM "HouseAddress" ${whereSql}`,
        params
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const res = await getPool().query(
        `SELECT "id", "zipId", "housenumber", "street", "city", "address", "latitude", "longitude", "source"
         FROM "HouseAddress"
         ${whereSql}
         ORDER BY "zipId" ASC, "housenumber" ASC, "id" ASC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );
      const items = res.rows.map(mapHouseRow);
      return {
        items,
        total,
        limit,
        offset,
        hasMore: offset + items.length < total,
        nextCursor: null,
      };
    }

    let items = Array.from(houseAddresses.values());
    if (options?.areaId) items = items.filter((h) => h.zip === options.areaId);
    if (options?.bbox) {
      const box = options.bbox;
      items = items.filter((h) => inBbox(h.latitude, h.longitude, box));
    }
    if (q) {
      const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
      items = items.filter((h) => {
        const haystack = `${h.housenumber} ${h.street} ${h.zip} ${h.address}`.toLowerCase();
        return tokens.every((token) => haystack.includes(token));
      });
    }
    items.sort((a, b) => a.zip.localeCompare(b.zip) || a.housenumber.localeCompare(b.housenumber));
    const slice = items.slice(offset, offset + limit);
    return {
      items: slice,
      total: items.length,
      limit,
      offset,
      hasMore: offset + slice.length < items.length,
      nextCursor: null,
    };
  },

  async listHouses(areaId?: string, limit = 400): Promise<HouseAddressRecord[]> {
    const res = await this.listHousesPaginated({ areaId, limit, offset: 0 });
    return res.items;
  },

  async upsertHouses(records: HouseAddressRecord[]): Promise<void> {
    if (records.length === 0) return;
    if (isDatabaseConfigured()) {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        for (const h of records) {
          await client.query(
            `INSERT INTO "HouseAddress" ("id", "zipId", "housenumber", "street", "city", "address", "latitude", "longitude", "source", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT ("id") DO UPDATE SET
               "housenumber" = EXCLUDED."housenumber",
               "street" = EXCLUDED."street",
               "city" = EXCLUDED."city",
               "address" = EXCLUDED."address",
               "latitude" = EXCLUDED."latitude",
               "longitude" = EXCLUDED."longitude",
               "updatedAt" = CURRENT_TIMESTAMP`,
            [
              h.id,
              h.zip,
              h.housenumber,
              h.street,
              h.city,
              h.address,
              h.latitude,
              h.longitude,
              h.source ?? 'osm',
            ]
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
      return;
    }

    for (const h of records) {
      houseAddresses.set(h.id, h);
    }
  },
};
