import { prisma } from '../database/prisma';

let cachedSupport: boolean | null = null;

export const hasPostgisSpatialColumns = async (): Promise<boolean> => {
  if (cachedSupport !== null) return cachedSupport;
  try {
    const rows = await prisma.$queryRaw<Array<{ enabled: boolean }>>`
      SELECT (
        to_regtype('geometry') IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'Pin'
            AND column_name = 'geom'
        )
      ) AS enabled
    `;
    cachedSupport = Boolean(rows[0]?.enabled);
  } catch {
    cachedSupport = false;
  }
  return cachedSupport;
};
