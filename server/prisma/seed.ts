import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

const admins = [
  { email: 'admin1@gpsapp.local', password: 'Admin123!' },
  { email: 'admin2@gpsapp.local', password: 'Admin123!' },
];

async function main() {
  for (const admin of admins) {
    const passwordHash = await bcrypt.hash(admin.password, 10);
    await prisma.admin.upsert({
      where: { email: admin.email },
      update: { passwordHash },
      create: { email: admin.email, passwordHash },
    });
  }
  console.log('Seeded admin accounts:', admins.map((a) => a.email).join(', '));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
