import type { Response } from 'express';
import type { AuthRequest } from '../../middleware/authMiddleware.js';
import { listInventoryItems } from './inventory.service.js';

export const listInventory = async (req: AuthRequest, res: Response) => {
  try {
    res.json(await listInventoryItems(req.query));
  } catch (error) {
    console.error('[Inventory] Could not list items:', error);
    res.status(500).json({ error: 'Could not load the inventory list' });
  }
};
