import { el, foodFields, request, rupees } from './common.js';

const root = document.querySelector('#root');
const nav = document.querySelector('#nav');
let token = readToken();
let me;
let speakReplies = false;
let ui = {};

function readToken() { try { return localStorage.getItem('tg_token'); } catch { return null; } }
function storeToken(value) {
  token = value;
  try { value ? localStorage.setItem('tg_token', value) : localStorage.removeItem('tg_token'); } catch { /* private mode */ }
}
const api = (path, options) => request(path, { ...options, token });

// ---------- sign in ----------

async function showAuth() {
  const cities = await request('/api/cities');
  nav.replaceChildren();
  let creating = true;
  const render = () => {
    const error = el('p', { className: 'error', role: 'alert' });
    const form = el('form', { className: 'card auth', onsubmit: async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const body = Object.fromEntries(data);
      if (creating) Object.assign(body, { allergens: data.getAll('allergens'), budget: Number(body.budget) });
      try {
        storeToken((await request(creating ? '/api/signup' : '/api/login', { method: 'POST', body })).token);
        start();
      } catch (e) { error.textContent = e.message; }
    } },
      el('h1', {}, creating ? 'Tell Genie what you can eat' : 'Welcome back'),
      el('p', {}, 'Your diet and allergies are checked on every dish, by the server.'),
      creating && el('label', {}, 'Name', el('input', { name: 'name', required: true })),
      el('label', {}, 'Email', el('input', { name: 'email', type: 'email', required: true })),
      el('label', {}, 'Password (8+ characters)', el('input', { name: 'password', type: 'password', minLength: 8, required: true })),
      ...(creating ? [
        el('label', {}, 'City', el('select', { name: 'city' }, ...cities.map((c) => el('option', {}, c)))),
        el('label', {}, 'Delivery address', el('input', { name: 'address', required: true })),
        ...foodFields(),
        el('label', {}, 'Usual budget (₹)', el('input', { name: 'budget', type: 'number', min: 50, value: 500 })),
      ] : []),
      error,
      el('button', { className: 'primary' }, creating ? 'Create account' : 'Log in'),
      el('button', { type: 'button', className: 'link', onclick: () => { creating = !creating; render(); } },
        creating ? 'I already have an account' : 'Create a new account'));
    root.replaceChildren(form);
  };
  render();
}

// ---------- main screen ----------

async function start() {
  if (!token) return showAuth();
  try { me = await api('/api/me'); } catch { storeToken(null); return showAuth(); }

  nav.replaceChildren(
    el('span', {}, `${me.profile.city} · ${me.profile.diet}`),
    el('button', { onclick: showProfile }, 'Food profile'),
    el('button', { onclick: showConnect }, 'Connect an assistant'),
    el('button', { onclick: () => { storeToken(null); start(); } }, 'Log out'));

  const log = el('div', { className: 'log', 'aria-live': 'polite' });
  const input = el('input', { placeholder: 'e.g. something spicy under 300, no peanuts', 'aria-label': 'Message Genie' });
  const send = el('button', { className: 'primary' }, 'Send');
  const chips = el('div', { className: 'suggestions' },
    ...suggestions().map((text) => el('button', { type: 'button', onclick: () => ask(text) }, text)));
  const form = el('form', { className: 'composer', onsubmit: (e) => { e.preventDefault(); ask(input.value); } },
    voiceButton(input),
    el('button', { type: 'button', title: 'Read replies aloud', 'aria-pressed': 'false', onclick: (e) => {
      speakReplies = !speakReplies;
      e.currentTarget.setAttribute('aria-pressed', String(speakReplies));
      if (!speakReplies) speechSynthesis.cancel();
    } }, '🔈'),
    input, send);
  const receipt = el('section', { className: 'receipt' });
  const orders = el('section', { className: 'card' });
  const shield = el('section', { className: 'card shield' });
  ui = { log, input, send, receipt, orders, shield };
  root.replaceChildren(el('div', { className: 'layout' },
    el('section', { className: 'chat' }, log, chips, form),
    el('aside', {}, receipt, shield, orders)));
  bubble('genie', `Hi ${me.name}. Tell me what you feel like eating. I will show the order before anything is placed.`);
  refreshCart();
  refreshOrders();
  refreshShield();
}

async function refreshShield() {
  const s = await api('/api/shield');
  ui.shield.replaceChildren(el('h3', {}, 'Safety Shield'),
    el('p', {}, el('b', {}, `${s.safe}`), ` of ${s.dishes} dishes in ${me.profile.city} are safe for you.`),
    el('small', {}, `Hidden: ${s.allergen} with your allergens, ${s.diet} outside your diet. `
      + (s.injections ? `${s.injections} restaurant descriptions with AI instructions neutralised.` : '')));
}

/** Who owes what in a group order. */
function split(items) {
  const owed = new Map();
  for (const item of items) owed.set(item.eater, (owed.get(item.eater) ?? 0) + item.line_total);
  if (owed.size < 2) return '';
  return el('small', {}, `Split: ${[...owed].map(([name, sum]) => `${name} ${rupees(sum)}`).join(' · ')}`);
}

function suggestions() {
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }));
  const meal = hour < 11 ? 'breakfast' : hour < 16 ? 'lunch' : hour < 19 ? 'an evening snack' : 'dinner';
  return [`Get me ${meal} under ₹300`, 'Something spicy in 30 minutes', 'My usual', 'Sweet edhavadhu, 150 kulla'];
}

const scroll = () => { ui.log.scrollTop = ui.log.scrollHeight; };

function bubble(who, text = '') {
  const node = el('div', { className: `bubble ${who}` }, text);
  ui.log.append(node);
  scroll();
  return node;
}

async function ask(text) {
  text = text.trim();
  if (!text || ui.send.disabled) return;
  ui.input.value = '';
  ui.send.disabled = true;
  bubble('user', text);
  let reply = null;
  let trace = null;
  let spoken = '';
  const rows = [];
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: text }),
    });
    if (!res.ok) throw new Error((await res.json()).error);
    await readEvents(res, (event) => {
      if (event.type === 'text') {
        reply ??= bubble('genie');
        reply.textContent += event.delta;
        spoken += event.delta;
      } else if (event.type === 'tool') {
        reply = null;
        if (!trace) ui.log.append(trace = el('details', { className: 'trace', open: true }, el('summary', {}, 'Tool calls')));
        const row = el('div', {}, `→ ${event.name} ${JSON.stringify(event.args)}`);
        rows.push(row);
        trace.append(row);
      } else if (event.type === 'tool_result') {
        const row = rows.at(-1);
        row.append(event.ok ? ' ✓' : ` ✗ ${event.detail}`);
        row.className = event.ok ? 'ok' : 'bad';
        if (/cart|order/.test(event.name)) refreshCart();
      } else if (event.type === 'confirm') {
        ui.log.append(confirmCard(event.preview));
      } else if (event.type === 'notice') {
        bubble('update', event.message);
      } else if (event.type === 'order') {
        refreshOrders();
        refreshCart();
      } else if (event.type === 'error') {
        bubble('genie error', event.message);
      }
      scroll();
    });
    if (speakReplies && spoken) speechSynthesis.speak(new SpeechSynthesisUtterance(spoken));
  } catch (e) {
    bubble('genie error', e.message);
  } finally {
    ui.send.disabled = false;
  }
}

async function readEvents(res, onEvent) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value;
    const parts = buffer.split('\n\n');
    buffer = parts.pop();
    for (const part of parts) if (part.startsWith('data: ')) onEvent(JSON.parse(part.slice(6)));
  }
}

/** The safety receipt: why every dish passed, before the user says yes. */
function confirmCard(preview) {
  return el('div', { className: 'card confirm' },
    el('h3', {}, `Safety check · ${preview.restaurant_name}`),
    ...preview.safety_receipt.map((line) => el('p', {},
      el('span', { className: 'stamp' }, line.passed ? 'PASS' : 'FAIL'),
      ` ${line.item} for ${line.eater}: ${line.diet}; avoiding ${line.avoided.join(', ') || 'nothing'}; `
      + `contains ${line.dish_allergens.join(', ') || 'no listed allergens'}`)),
    el('p', {}, `${rupees(preview.total)} of ${rupees(preview.budget)} budget · about ${preview.eta_minutes} min`),
    el('button', { className: 'primary', onclick: (e) => { e.currentTarget.disabled = true; ask('yes'); } },
      `Yes, order for ${rupees(preview.total)}`));
}

function voiceButton(input) {
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  return el('button', { type: 'button', title: 'Speak your order (English or Hinglish)', onclick: () => {
    if (!Recognition) return void bubble('genie error', 'Voice input is not supported in this browser. Try Chrome.');
    const recognition = new Recognition();
    recognition.lang = 'en-IN';
    recognition.onresult = (e) => { input.value = e.results[0][0].transcript; ask(input.value); };
    recognition.start();
  } }, '🎙');
}

async function refreshCart() {
  const cart = await api('/api/cart');
  const link = `${location.origin}/join.html?g=${cart.share_code}`;
  const change = async (item, quantity) => {
    await api(`/api/cart/items/${item.dish_id}`, { method: 'PATCH', body: { quantity, eater_id: item.eater_id } })
      .catch((e) => bubble('genie error', e.message));
    refreshCart();
  };
  ui.receipt.replaceChildren(
    el('h2', {}, cart.restaurant_name ?? 'Your cart'),
    ...(cart.items.length ? cart.items.map((item) => el('div', { className: 'line' },
      el('span', {}, item.name, item.eater !== 'You' && el('em', {}, ` for ${item.eater}`)),
      el('span', { className: 'qty' },
        el('button', { 'aria-label': `One less ${item.name}`, onclick: () => change(item, item.quantity - 1) }, '−'),
        String(item.quantity),
        el('button', { 'aria-label': `One more ${item.name}`, onclick: () => change(item, item.quantity + 1) }, '+')),
      el('b', {}, rupees(item.line_total))))
      : [el('p', {}, 'Empty. Ask Genie for something.')]),
    el('div', { className: 'line total' }, el('span', {}, 'Total'), el('b', {}, rupees(cart.total))),
    split(cart.items),
    cart.items.length ? el('small', {}, `Arrives in about ${cart.eta_minutes} min`) : '',
    el('div', { className: 'group' },
      el('strong', {}, `Table Mode${cart.guests.length ? ` · ${cart.guests.map((g) => g.name).join(', ')}` : ''}`),
      el('small', {}, 'Friends add their own dishes, checked against their own allergies.'),
      el('button', { onclick: (e) => { navigator.clipboard.writeText(link); e.currentTarget.textContent = 'Link copied'; } }, 'Copy invite link'),
      el('button', { onclick: refreshCart }, 'Refresh')));
}

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const watching = new Set();

async function refreshOrders() {
  const orders = await api('/api/orders');
  ui.orders.replaceChildren(el('h3', {}, 'Orders'),
    ...(orders.length ? orders.slice(0, 3).map(orderRow) : [el('p', {}, 'No orders yet.')]));
  for (const order of orders.slice(0, 3)) {
    if (!['DELIVERED', 'CANCELLED'].includes(order.status)) track(order);
  }
}

function orderRow(order) {
  return el('div', { className: 'order', 'data-id': order.order_id },
    el('b', {}, `${order.order_id} · ${order.restaurant_name}`),
    el('small', {}, `${order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')} · ${rupees(order.total)}`),
    el('progress', { max: 4, value: Math.max(STEPS.indexOf(order.status), 0) }),
    el('span', {}, order.status.replaceAll('_', ' ')),
    order.can_cancel && el('button', { onclick: async () => {
      await api(`/api/orders/${order.order_id}/cancel`, { method: 'POST' }).catch((e) => bubble('genie error', e.message));
      refreshOrders();
    } }, 'Cancel'));
}

/** Follows one order over server-sent events and posts updates into the chat. */
async function track(order) {
  if (watching.has(order.order_id)) return;
  watching.add(order.order_id);
  let last = order.status;
  try {
    const res = await fetch(`/api/orders/${order.order_id}/events`, { headers: { authorization: `Bearer ${token}` } });
    await readEvents(res, (next) => {
      if (next.status !== last) bubble('update', `${next.order_id} is now ${next.status.replaceAll('_', ' ').toLowerCase()}.`);
      last = next.status;
      [...ui.orders.children].find((n) => n.dataset.id === next.order_id)?.replaceWith(orderRow(next));
    });
  } finally {
    watching.delete(order.order_id);
  }
}

// ---------- dialogs ----------

function dialog(title, ...content) {
  const node = el('dialog', { onclose: () => node.remove() }, el('h2', {}, title), ...content,
    el('button', { onclick: () => node.close() }, 'Close'));
  document.body.append(node);
  node.showModal();
  return node;
}

function showProfile() {
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault();
    const data = new FormData(form);
    await api('/api/me', { method: 'PUT', body: {
      diet: data.get('diet'), allergens: data.getAll('allergens'),
      city: me.profile.city, budget: Number(data.get('budget')),
    } });
    node.close();
    start();
  } },
    ...foodFields(me.profile),
    el('label', {}, 'Usual budget (₹)', el('input', { name: 'budget', type: 'number', value: me.profile.budget })),
    el('button', { className: 'primary' }, 'Save'));
  const node = dialog('Food profile', form);
}

function showConnect() {
  const config = JSON.stringify({ mcpServers: { twiggy: {
    url: `${location.origin}/mcp`, headers: { Authorization: `Bearer ${token}` },
  } } }, null, 2);
  dialog('Order from your own assistant',
    el('p', {}, 'Paste this into an MCP client such as Cursor. It contains your private token, so do not share it.'),
    el('pre', {}, config));
}

start();
