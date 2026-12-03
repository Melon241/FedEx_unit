import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

const INITIAL_ZIP_AREAS = [
  {
    id: '91364',
    zipCode: '91364',
    name: 'ZIP 91364',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    centerLat: 34.1548,
    centerLng: -118.5948,
    south: 34.138,
    west: -118.645,
    north: 34.172,
    east: -118.568,
    active: true,
    sortOrder: 1,
  },
  {
    id: '91365',
    zipCode: '91365',
    name: 'ZIP 91365',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    centerLat: 34.173,
    centerLng: -118.606,
    south: 34.165,
    west: -118.622,
    north: 34.182,
    east: -118.59,
    active: true,
    sortOrder: 2,
  },
  {
    id: '91367',
    zipCode: '91367',
    name: 'ZIP 91367',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    centerLat: 34.178,
    centerLng: -118.623,
    south: 34.172,
    west: -118.655,
    north: 34.205,
    east: -118.588,
    active: true,
    sortOrder: 3,
  },
  {
    id: '91371',
    zipCode: '91371',
    name: 'ZIP 91371',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    centerLat: 34.181,
    centerLng: -118.571,
    south: 34.172,
    west: -118.588,
    north: 34.196,
    east: -118.56,
    active: true,
    sortOrder: 4,
  },
];

const SEEDED_HOUSES = [
  { id: 'seed:91364:20929', zipId: '91364', housenumber: '20929', street: 'Ventura Boulevard', city: 'Woodland Hills', address: '20929 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.1666776, longitude: -118.5891453 },
  { id: 'seed:91364:21700', zipId: '91364', housenumber: '21700', street: 'Ventura Boulevard', city: 'Woodland Hills', address: '21700 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.168479, longitude: -118.6008 },
  { id: 'seed:91364:22120', zipId: '91364', housenumber: '22120', street: 'Ventura Boulevard', city: 'Woodland Hills', address: '22120 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.1656, longitude: -118.6089 },
  { id: 'seed:91364:21241', zipId: '91364', housenumber: '21241', street: 'Ventura Boulevard', city: 'Woodland Hills', address: '21241 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.1674, longitude: -118.5949 },
  { id: 'seed:91364:4900', zipId: '91364', housenumber: '4900', street: 'Llano Drive', city: 'Woodland Hills', address: '4900 Llano Drive, Woodland Hills, CA 91364', latitude: 34.1562, longitude: -118.5945 },
  { id: 'seed:91365:6100', zipId: '91365', housenumber: '6100', street: 'Canoga Avenue', city: 'Woodland Hills', address: '6100 Canoga Avenue, Woodland Hills, CA 91365', latitude: 34.1795, longitude: -118.5975 },
  { id: 'seed:91365:21600', zipId: '91365', housenumber: '21600', street: 'Oxnard Street', city: 'Woodland Hills', address: '21600 Oxnard Street, Woodland Hills, CA 91365', latitude: 34.1783294, longitude: -118.60027 },
  { id: 'seed:91365:5900', zipId: '91365', housenumber: '5900', street: 'Canoga Avenue', city: 'Woodland Hills', address: '5900 Canoga Avenue, Woodland Hills, CA 91365', latitude: 34.1742, longitude: -118.5974 },
  { id: 'seed:91365:21801', zipId: '91365', housenumber: '21801', street: 'Burbank Boulevard', city: 'Woodland Hills', address: '21801 Burbank Boulevard, Woodland Hills, CA 91365', latitude: 34.1722, longitude: -118.6031 },
  { id: 'seed:91367:21800', zipId: '91367', housenumber: '21800', street: 'Oxnard Street', city: 'Woodland Hills', address: '21800 Oxnard Street, Woodland Hills, CA 91367', latitude: 34.1788256, longitude: -118.6028922 },
  { id: 'seed:91367:21850', zipId: '91367', housenumber: '21850', street: 'Oxnard Street', city: 'Woodland Hills', address: '21850 Oxnard Street, Woodland Hills, CA 91367', latitude: 34.1786969, longitude: -118.603642 },
  { id: 'seed:91367:21550', zipId: '91367', housenumber: '21550', street: 'Burbank Boulevard', city: 'Woodland Hills', address: '21550 Burbank Boulevard, Woodland Hills, CA 91367', latitude: 34.1728, longitude: -118.5994 },
  { id: 'seed:91367:6300', zipId: '91367', housenumber: '6300', street: 'Variel Avenue', city: 'Woodland Hills', address: '6300 Variel Avenue, Woodland Hills, CA 91367', latitude: 34.1849214, longitude: -118.5910991 },
  { id: 'seed:91367:22400', zipId: '91367', housenumber: '22400', street: 'Victory Boulevard', city: 'Woodland Hills', address: '22400 Victory Boulevard, Woodland Hills, CA 91367', latitude: 34.1865, longitude: -118.6152 },
  { id: 'seed:91367:6350', zipId: '91367', housenumber: '6350', street: 'Topanga Canyon Boulevard', city: 'Woodland Hills', address: '6350 Topanga Canyon Boulevard, Woodland Hills, CA 91367', latitude: 34.1862, longitude: -118.6059 },
  { id: 'seed:91371:6201', zipId: '91371', housenumber: '6201', street: 'Winnetka Avenue', city: 'Woodland Hills', address: '6201 Winnetka Avenue, Woodland Hills, CA 91371', latitude: 34.1833973, longitude: -118.5797892 },
  { id: 'seed:91371:20600', zipId: '91371', housenumber: '20600', street: 'Victory Boulevard', city: 'Woodland Hills', address: '20600 Victory Boulevard, Woodland Hills, CA 91371', latitude: 34.1865, longitude: -118.5825 },
  { id: 'seed:91371:6100', zipId: '91371', housenumber: '6100', street: 'Winnetka Avenue', city: 'Woodland Hills', address: '6100 Winnetka Avenue, Woodland Hills, CA 91371', latitude: 34.1808, longitude: -118.5712 },
  { id: 'seed:91371:20400', zipId: '91371', housenumber: '20400', street: 'Mason Avenue', city: 'Woodland Hills', address: '20400 Mason Avenue, Woodland Hills, CA 91371', latitude: 34.1825, longitude: -118.5685 },
];

async function main() {
  const adminEmail = process.env.ADMIN_SEED_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_SEED_PASSWORD;
  if (adminEmail && adminPassword) {
    const passwordHash = await bcrypt.hash(adminPassword, 10);
    await prisma.admin.upsert({
      where: { email: adminEmail },
      update: { passwordHash },
      create: { email: adminEmail, passwordHash },
    });
    console.log('Upserted configured admin:', adminEmail);
  } else if (process.env.NODE_ENV !== 'production') {
    const devEmail = 'admin1@gpsapp.local';
    const existing = await prisma.admin.findUnique({ where: { email: devEmail } });
    if (!existing) {
      const passwordHash = await bcrypt.hash('Admin123!', 10);
      await prisma.admin.create({ data: { email: devEmail, passwordHash } });
    }
  }

  const areaCount = await prisma.zipArea.count();
  if (areaCount === 0) {
    await prisma.zipArea.createMany({
      data: INITIAL_ZIP_AREAS,
      skipDuplicates: true,
    });
  }

  const houseCount = await prisma.houseAddress.count();
  if (houseCount === 0) {
    await prisma.houseAddress.createMany({
      data: SEEDED_HOUSES.map((house) => ({ ...house, source: 'seed' })),
      skipDuplicates: true,
    });
  }

  const pinCount = await prisma.pin.count();
  if (pinCount === 0) {
    await prisma.pin.createMany({
      data: [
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
      ],
    });
  }

  console.log('Seeded ZIP areas, house addresses, and initial pins.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
