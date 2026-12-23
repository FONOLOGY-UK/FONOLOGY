import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../lib/db.js';

/**
 * Print-agent authentication.
 * =========================================================================
 * Everywhere else this API authenticates PEOPLE — a session cookie resolved to a staff
 * or customer row (lib/session.ts). The print agent
 * is a device: an unattended process on a shop PC in Glasgow that nobody signs
 * into.
 *
 * So it gets its own credential, and a deliberately feeble one. An agent token
 * reaches ONLY the endpoints mounted behind `requireAgent` — it cannot read a
 * product, a sale, or a customer, and it cannot act as staff. That restraint is
 * the point: this token lives in a config file on a machine behind a shop
 * counter that anyone can walk up to. Assume it will leak eventually, and make
 * leaking it boring.
 *
 * WHY SHA-256 AND NOT BCRYPT
 * `password.ts` uses bcrypt, correctly, for 4-digit PINs — a slow hash is what
 * makes 10,000 combinations expensive to grind. An agent token is 32 random
 * bytes; there is nothing to grind. A fast hash is both sufficient and
 * necessary here, because we look the agent UP by hash, and you cannot look
 * anything up by a bcrypt hash. Same reasoning and same primitive as the
 * sell-request acceptance tokens in sell.routes.ts.
 *
 * The agent is attached as `req.agent`, never as `req.user`. Keeping them in
 * separate places means a handler cannot accidentally treat a printer as a
 * member of staff — `requireStaff` will still reject an agent outright.
 */

export interface ApiPrintAgent {
  id: string;
  name: string;
  isPrimary: boolean;
  /** The shop this agent prints for. It only ever claims that shop's jobs. */
  shopId: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      agent?: ApiPrintAgent;
    }
  }
}

/** Hash a token for storage or lookup. Never store or log the token itself. */
export function hashAgentToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** Issue a fresh token. Shown to the owner once and never recoverable after. */
export function generateAgentToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** The live (non-revoked) agent behind this request's bearer token, or null. */
async function findAgent(req: Request): Promise<ApiPrintAgent | null> {
  const header = req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;

  const agent = await db
    .selectFrom('print_agents')
    .select(['id', 'name', 'is_primary', 'revoked_at', 'shop_id'])
    .where('token_hash', '=', hashAgentToken(token))
    .executeTakeFirst();
  if (!agent || agent.revoked_at) return null;

  return {
    id: agent.id,
    name: agent.name,
    isPrimary: agent.is_primary,
    shopId: agent.shop_id,
  };
}

/**
 * The shop a print agent works for, or null when the caller is not one. For the public `GET /shop`,
 * which every agent already calls with its token: it says whose address heads the receipt, and
 * nothing more. A bad token is simply an ordinary public caller there.
 */
export async function agentShopId(req: Request): Promise<string | null> {
  return (await findAgent(req))?.shopId ?? null;
}

/**
 * Rejects unless the caller presents a valid, non-revoked agent token.
 *
 * Does NOT require the agent to be primary — a non-primary agent must still be
 * able to authenticate so that it can heartbeat and therefore be VISIBLE in the
 * admin screen. That is what turns "someone quietly installed a second copy"
 * from an invisible double-printing bug into a row on a page. Leasing is where
 * primary is enforced (in `claim_print_job`, in the database, so it holds even
 * if a future endpoint forgets).
 */
export async function requireAgent(req: Request, res: Response, next: NextFunction) {
  if (!req.header('authorization')?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Print agent token required.' });
  }

  // One message for "no such token" and "revoked token" on purpose — telling
  // a caller which of the two it was tells them whether they have guessed a
  // real token.
  const agent = await findAgent(req);
  if (!agent) return res.status(401).json({ error: 'Print agent token is not valid.' });

  req.agent = agent;
  next();
}
