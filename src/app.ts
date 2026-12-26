import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import * as accounts from './accounts.js';
import { newSession, runTurn, type Session } from './agent/genie.js';
import type { Llm } from './agent/llm.js';
import { cities } from './catalog.js';
import { Commerce } from './commerce.js';
import type { Db } from './db.js';
import { OrderError } from './domain/confirmation.js';
import { createMcpServer } from './mcp.js';

const STATUS: Record<string, number> = { NOT_FOUND: 404, BAD_LOGIN: 401, EMAIL_TAKEN: 409 };

function rateLimit(max: number, windowMs = 60_000) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const key = req.ip ?? '';
    const entry = hits.get(key);
    if (!entry || entry.reset < now) hits.set(key, { count: 1, reset: now + windowMs });
    else if (++entry.count > max) return void res.status(429).json({ error: 'Too many requests. Wait a minute.' });
    next();
  };
}

function openStream(res: Response) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  return (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
}

export function createApp(db: Db, llm: Llm | null) {
  const app = express();
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.set({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' });
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  const sessions = new Map<string, Session>();
  const busy = new Set<string>();

  async function authenticate(req: Request, res: Response): Promise<accounts.User | null> {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const user = token ? await accounts.userForToken(db, token) : null;
    if (!user) res.status(401).set('www-authenticate', 'Bearer').json({ error: 'Missing or invalid token.' });
    return user;
  }

  /** A route that needs a signed-in user. */
  const authed = (run: (req: Request, commerce: Commerce, user: accounts.User) => unknown) =>
    async (req: Request, res: Response) => {
      const user = await authenticate(req, res);
      if (user) res.json(await run(req, new Commerce(db, user), user));
    };

  app.get('/health', (_req, res) => void res.json({ ok: true, agent: llm !== null }));
  app.get('/api/cities', (_req, res) => void res.json(cities));

  app.post('/api/signup', rateLimit(10), async (req, res) => {
    res.json({ token: await accounts.signup(db, accounts.signupSchema.parse(req.body)) });
  });
  app.post('/api/login', rateLimit(10), async (req, res) => {
    const body = z.object({ email: z.string(), password: z.string().max(200) }).parse(req.body);
    res.json({ token: await accounts.login(db, body.email, body.password) });
  });
  // Required by the hackathon contract: a fresh user for each automated test.
  app.post('/api/eval/token', rateLimit(120), async (req, res) => {
    const profile = accounts.profileSchema.parse(req.body);
    res.json({ token: await accounts.signup(db, {
      ...profile, name: 'Test user', email: `eval-${randomUUID()}@eval.local`,
      password: randomUUID(), address: `${profile.city} test address`,
    }) });
  });

  app.all('/mcp', async (req, res) => {
    const user = await authenticate(req, res);
    if (!user) return;
    if (req.method !== 'POST') return void res.status(405).set('allow', 'POST').end();
    const server = createMcpServer(new Commerce(db, user));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  app.get('/api/me', authed((_req, _c, user) => user));
  app.put('/api/me', authed(async (req, _c, user) => {
    await accounts.updateProfile(db, user.id, accounts.profileSchema.parse(req.body));
    sessions.delete(user.id);
    return { ok: true };
  }));

  app.get('/api/restaurants', authed((req, c) => c.searchRestaurants({
    query: String(req.query.q ?? '') || undefined, cuisine: String(req.query.cuisine ?? '') || undefined,
    vegOnly: req.query.veg === 'true', maxPrice: Number(req.query.max_price) || undefined,
    minRating: Number(req.query.min_rating) || undefined, maxEta: Number(req.query.max_eta) || undefined,
  })));
  app.get('/api/restaurants/:id/menu', authed((req, c) => c.getMenu(String(req.params.id))));

  app.get('/api/cart', authed(async (_req, c) => ({ ...await c.viewCart(), ...await c.group() })));
  app.post('/api/cart/items', authed((req, c) => {
    const b = z.object({ dish_id: z.string(), quantity: z.number().int().min(1).max(50).default(1),
      replace_cart: z.boolean().default(false) }).parse(req.body);
    return c.addToCart(b.dish_id, b.quantity, b.replace_cart);
  }));
  app.patch('/api/cart/items/:dishId', authed((req, c) => {
    const b = z.object({ quantity: z.number().int().min(0).max(50), eater_id: z.string().optional() }).parse(req.body);
    return c.updateCartItem(String(req.params.dishId), b.quantity, b.eater_id || undefined);
  }));

  app.post('/api/orders/preview', authed((req, c) =>
    c.previewOrder(z.object({ max_total: z.number().positive().optional() }).parse(req.body ?? {}).max_total)));
  app.post('/api/orders', authed((req, c) => {
    const b = z.object({ confirmation_id: z.string(), acknowledged_total: z.number().optional() }).parse(req.body);
    return c.placeOrder(b.confirmation_id, b.acknowledged_total);
  }));
  app.get('/api/orders', authed((_req, c) => c.history(10)));
  app.get('/api/shield', authed((_req, c) => c.shield()));
  app.get('/api/orders/:id', authed((req, c) => c.trackOrder(String(req.params.id))));
  app.post('/api/orders/:id/cancel', authed((req, c) => c.cancelOrder(String(req.params.id))));

  // Live tracking: pushes each status change until the order is finished.
  app.get('/api/orders/:id/events', async (req, res) => {
    const user = await authenticate(req, res);
    if (!user) return;
    const commerce = new Commerce(db, user);
    let order = await commerce.trackOrder(String(req.params.id));
    const send = openStream(res);
    send(order);
    let last = order.status;
    const timer = setInterval(async () => {
      try {
        order = await commerce.trackOrder(order.order_id);
        if (order.status !== last) send(order);
        else res.write(': keep-alive\n\n');
        last = order.status;
        if (last === 'DELIVERED' || last === 'CANCELLED') res.end();
      } catch (error) {
        console.error('tracking', error);
        res.end();
      }
    }, 3000);
    res.on('close', () => clearInterval(timer));
  });

  app.post('/api/chat', rateLimit(30), async (req, res) => {
    const user = await authenticate(req, res);
    if (!user) return;
    const { message } = z.object({ message: z.string().trim().min(1).max(1000) }).parse(req.body);
    if (busy.has(user.id)) return void res.status(409).json({ error: 'Genie is still answering.' });
    busy.add(user.id);
    const session = sessions.get(user.id) ?? newSession();
    sessions.set(user.id, session);
    const send = openStream(res);
    const before = session.history.length;
    try {
      await runTurn({ db, user, llm, session, message, emit: send });
    } catch (error) {
      console.error('chat', error);
      // Drop the half-finished turn so the next request is not sent a broken history.
      session.history.length = Math.min(before, session.history.length);
      send({ type: 'error', message: 'Genie could not reach the model. Please try again.' });
    } finally {
      busy.delete(user.id);
      res.end();
    }
  });

  // ---- group ordering: guests use the share code, no account needed ----

  async function hostOf(code: string): Promise<Commerce> {
    const [row] = await db.query(
      'SELECT u.* FROM carts c JOIN users u ON u.id = c.user_id WHERE c.share_code = $1', [code]);
    if (!row) throw new OrderError('NOT_FOUND', 'This group link is not valid.');
    return new Commerce(db, { id: row.id, name: row.name, email: row.email, address: row.address,
      lat: row.lat, lng: row.lng, profile: row.profile });
  }

  app.post('/api/group/:code/join', rateLimit(20), async (req, res) => {
    const guest = z.object({
      name: z.string().trim().min(1).max(30), diet: accounts.profileSchema.shape.diet,
      allergens: accounts.profileSchema.shape.allergens,
    }).parse(req.body);
    res.json(await (await hostOf(String(req.params.code))).join(guest));
  });
  app.get('/api/group/:code/menu', async (req, res) => {
    res.json(await (await hostOf(String(req.params.code))).guestMenu(String(req.query.guest)));
  });
  app.post('/api/group/:code/items', rateLimit(60), async (req, res) => {
    const b = z.object({ guest_id: z.string().min(1), dish_id: z.string() }).parse(req.body);
    const host = await hostOf(String(req.params.code));
    await host.addToCart(b.dish_id, 1, false, b.guest_id);
    res.json({ ok: true });
  });

  app.use((error: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return void res.end();
    if (error instanceof OrderError) {
      return void res.status(STATUS[error.code] ?? 422).json({ code: error.code, error: error.message });
    }
    if (error instanceof z.ZodError) {
      return void res.status(400).json({ error: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    }
    if (error.type === 'entity.parse.failed') return void res.status(400).json({ error: 'Invalid JSON.' });
    console.error(error);
    res.status(500).json({ error: 'Something went wrong.' });
  });

  return app;
}
