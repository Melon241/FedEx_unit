import { Request, Response } from 'express';

export const updateLocation = (_req: Request, res: Response) => {
  res.status(200).json({ status: 'success' });
};
