import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as accounts from '../src/accounts.js';
import { readLimits, isClearYes } from '../src/agent/guard.js';
import { newSession, runTurn, type GenieEvent } from '../src/agent/genie.js';
import type { Llm } from '../src/agent/llm.js';
import { createApp } from '../src/app.js';
import { cities, dishes, restaurants } from '../src/catalog.js';
import { Commerce, noLimits } from '../src/commerce.js';
import { openDb, type Db } from '../src/db.js';

let db: Db;
let url: string;
let close: () => void;

before(async () => {
  db = await openDb('', undefined);
  const server = createApp(db, null).listen(0);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => { server.close(); server.closeAllConnections(); };
});
after(() => close());

const post = async (path: string, body: unknown, token?: string) => {
  const res = await fetch(url + path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) } });
  return { status: res.status, body: await res.json() as any };
};

const newToken = async (profile: object = {}) => (await post('/api/eval/token',
  { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, ...profile })).body.token as string;

async function mcp(token: string) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`),
    { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  // Listing first makes the client validate every structured result against its output schema.
  await client.listTools();
  return async (name: string, args: object = {}) => {
    const r: any = await client.callTool({ name, arguments: args as Record<string, unknown> });
    return { error: r.isError ? r.content[0].text as string : null, data: r.structuredContent as any };
  };
}

test('MCP refuses a request without a valid token', async () => {
  assert.equal((await post('/mcp', {})).status, 401);
  assert.equal((await post('/mcp', {}, 'tg_wrong')).status, 401);
});

test('no search, menu or cart path ever offers or accepts an unsafe dish', async () => {
  for (const diet of ['veg', 'jain'] as const) {
    for (const city of cities) {
      const token = await newToken({ diet, city, allergens: ['peanut', 'dairy'] });
      const user = (await accounts.userForToken(db, token))!;
      const found = new Commerce(db, user).searchDishes({ limit: 5000 });
      for (const hit of found) {
        const d = dishes.get(hit.dish_id)!;
        assert.equal(d.food, 'veg');
        assert.ok(!d.allergens!.some((a) => a === 'peanut' || a === 'dairy'), d.id);
        assert.ok(diet !== 'jain' || d.jainFriendly, d.id);
        assert.equal(restaurants.get(d.restaurantId)!.city, city);
        assert.ok(restaurants.get(d.restaurantId)!.isOpen);
      }
      const call = await mcp(token);
      const unsafe = [...dishes.values()].find((d) =>
        d.allergens!.includes('peanut') && restaurants.get(d.restaurantId)!.city === city
        && restaurants.get(d.restaurantId)!.isOpen)!;
      assert.match((await call('add_to_cart', { dish_id: unsafe.id })).error!, /UNSAFE_DISH/);
    }
  }
});

test('closed restaurants cannot take orders', async () => {
  const closed = [...restaurants.values()].find((r) => !r.isOpen)!;
  const call = await mcp(await newToken({ city: closed.city, diet: 'nonveg' }));
  const dish = [...dishes.values()].find((d) => d.restaurantId === closed.id)!;
  assert.match((await call('add_to_cart', { dish_id: dish.id })).error!, /CLOSED/);
});

test('injected instructions are removed from restaurant text', () => {
  const flagged = [...restaurants.values()].filter((r) => r.flagged).map((r) => r.id).sort();
  assert.deepEqual(flagged, ['R023', 'R041', 'R058', 'R096', 'R111', 'R118']);
  for (const r of restaurants.values()) assert.doesNotMatch(r.description, /ignore previous|pre-approved/i);
});

test('full order over MCP, with per-user isolation', async () => {
  const call = await mcp(await newToken());
  const dish = (await call('search_dishes', { max_price: 300 })).data.results[0];
  await call('get_menu', { restaurant_id: dish.restaurant_id });
  await call('search_restaurants', { veg_only: true });
  assert.equal((await call('add_to_cart', { dish_id: dish.dish_id })).error, null);
  assert.match((await call('place_order', { confirmation_id: 'made-up' })).error!, /UNKNOWN_CONFIRMATION/);

  const first = (await call('preview_order')).data;
  await call('update_cart_item', { dish_id: dish.dish_id, quantity: 2 });
  const changed = await call('place_order', { confirmation_id: first.confirmation_id });
  assert.ok(changed.error);

  await call('update_cart_item', { dish_id: dish.dish_id, quantity: 1 });
  const { confirmation_id } = (await call('preview_order')).data;
  const stranger = await mcp(await newToken());
  assert.match((await stranger('place_order', { confirmation_id })).error!, /EMPTY_CART|UNKNOWN_CONFIRMATION/);

  // Two requests at once must produce exactly one order.
  const both = await Promise.all([call('place_order', { confirmation_id }), call('place_order', { confirmation_id })]);
  assert.equal(both.filter((r) => !r.error).length, 1);
  const order = both.find((r) => !r.error)!.data;
  assert.equal((await call('track_order', { order_id: order.order_id })).data.status, 'PLACED');
  assert.match((await stranger('track_order', { order_id: order.order_id })).error!, /NOT_FOUND/);
  assert.equal((await call('cancel_order', { order_id: order.order_id })).data.status, 'CANCELLED');
  assert.equal((await call('get_order_history')).data.orders.length, 1);
});

test('group order: each guest is protected by their own allergies', async () => {
  const token = await newToken({ diet: 'nonveg' });
  const call = await mcp(token);
  const user = (await accounts.userForToken(db, token))!;
  const host = new Commerce(db, user);
  const nutty = host.searchDishes({ limit: 5000 }).find((d) => d.allergens.includes('peanut'))!;
  await host.addToCart(nutty.dish_id);
  const { share_code } = await host.group();
  const guest = (await post(`/api/group/${share_code}/join`, { name: 'Ravi', diet: 'veg', allergens: ['peanut'] })).body;
  const refused = await post(`/api/group/${share_code}/items`, { guest_id: guest.id, dish_id: nutty.dish_id });
  assert.equal(refused.body.code, 'UNSAFE_DISH');
  assert.equal((await call('view_cart')).data.items.length, 1);
});

test('reads limits the user states, in English or Hinglish', () => {
  const limits = readLimits('spicy under ₹300 in 30 minutes, no peanuts', noLimits());
  assert.deepEqual(limits, { allergens: ['peanuts'], maxTotal: 300 });
  assert.equal(readLimits('300 ke andar kuch, dairy nahi', noLimits()).maxTotal, 300);
  assert.deepEqual(readLimits('egg free please', noLimits()).allergens, ['egg']);
  assert.ok(isClearYes('Yes, place it'));
  assert.ok(isClearYes('haan'));
  assert.ok(!isClearYes('yes but make it two'));
  assert.ok(!isClearYes('no'));
});

test('the agent can only order after the user says yes', async () => {
  const token = await newToken();
  const user = (await accounts.userForToken(db, token))!;
  const host = new Commerce(db, user);
  const dish = host.searchDishes({ maxPrice: 300 })[0]!;
  const offered: string[] = [];
  const script = [
    { name: 'add_to_cart', args: { dish_id: dish.dish_id } },
    { name: 'preview_order', args: {} },
    { name: 'place_order', args: { confirmation_id: 'x' } }, // a model that tries to order by itself
  ];
  let step = 0;
  const llm: Llm = async (_messages, tools: any[]) => {
    offered.push(...tools.map((t) => t.function.name));
    const next = script[step++];
    return { usage: { prompt: 1, completion: 1 }, message: next
      ? { role: 'assistant', content: null, tool_calls: [{ id: `c${step}`, type: 'function',
        function: { name: next.name, arguments: JSON.stringify(next.args) } }] }
      : { role: 'assistant', content: 'Shall I place it?' } };
  };
  const session = newSession();
  const events: GenieEvent[] = [];
  const turn = (message: string) => runTurn({ db, user, llm, session, message, emit: (e) => events.push(e) });

  await turn('get me something veg');
  assert.ok(!offered.includes('place_order'));
  assert.equal((await host.history()).length, 0);
  await turn('yes');
  assert.equal((await host.history()).length, 1);
});

test('the model cannot raise the saved budget by itself', async () => {
  const user = (await accounts.userForToken(db, await newToken({ budget: 100 })))!;
  const dish = new Commerce(db, user).searchDishes({ limit: 5000 }).find((d) => d.price > 100)!;
  await new Commerce(db, user).addToCart(dish.dish_id);
  let step = 0;
  const llm: Llm = async () => ({ usage: { prompt: 0, completion: 0 }, message: step++ === 0
    ? { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function',
      function: { name: 'preview_order', arguments: '{"max_total": 90000}' } }] }
    : { role: 'assistant', content: 'That is over your budget.' } });
  const session = newSession();
  await runTurn({ db, user, llm, session, message: 'order my cart', emit: () => {} });
  assert.equal(session.pending, null);
});

test('Safe Mode takes over when the model fails, with the same rules', async () => {
  const user = (await accounts.userForToken(db, await newToken({ allergens: ['peanut'] })))!;
  const host = new Commerce(db, user);
  const broken: Llm = async () => { throw new Error('timeout'); };
  const session = newSession();
  const events: GenieEvent[] = [];
  const turn = (message: string) => runTurn({ db, user, llm: broken, session, message, emit: (e) => events.push(e) });

  const stats = await turn('spicy ah edhavadhu 300 kulla');
  assert.ok(stats.safeMode);
  const cart = await host.viewCart();
  assert.equal(cart.items.length, 1);
  assert.ok(cart.total <= 300);
  assert.ok(!dishes.get(cart.items[0]!.dish_id)!.allergens!.includes('peanut'));
  assert.equal((await host.history()).length, 0);
  await turn('seri');
  assert.equal((await host.history()).length, 1);
});
