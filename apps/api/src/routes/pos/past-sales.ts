import { attempt } from '../../lib/db.js';
import { page } from '../../lib/pagination.js';
import { pastSales } from '../../lib/pastSales.js';
import { createRouter } from '../../lib/router.js';
import { readShop } from '../../lib/shopScope.js';
import { requireStaff, requirePermission } from '../../middleware/auth.js';
import { pastSalesQuerySchema } from '../../schemas.js';

export const posPastSalesRouter = createRouter();
const router = posPastSalesRouter;

/**
 * Old receipts at this till's shop, newest first, for printing one again (POST /print/jobs).
 *
 * `pos.operate`, the same permission that prints a sale receipt. A refund's receipt needs `returns.manage`
 * there, so refunds are only listed for someone who holds it.
 */
router.get('/past-sales', requireStaff, requirePermission('pos.operate'), async (req, res) => {
  const parsed = pastSalesQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const { limit, offset } = parsed.data;
  const shopId = readShop(req);
  // A null scope means all shops in the query. Only a fully signed-in owner can use it.
  if (!shopId && (req.user?.staffRole !== 'owner' || req.user.posOnly)) {
    return res.status(403).json({ error: 'Sign in with a shop account to see past sales.' });
  }

  const { data, error } = await attempt(() =>
    pastSales({
      ...parsed.data,
      shopId,
      includeRefunds: req.user?.permissions?.includes('returns.manage') ?? false,
    }),
  );
  if (error) return res.status(500).json({ error: 'Could not load past sales.' });
  return res.json(page(data.items, data.total, limit, offset));
});
