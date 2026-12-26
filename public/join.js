import { el, foodFields, request, rupees } from './common.js';

const root = document.querySelector('#root');
const code = new URLSearchParams(location.search).get('g') ?? '';
const base = `/api/group/${encodeURIComponent(code)}`;
const error = el('p', { className: 'error', role: 'alert' });

const form = el('form', { className: 'card auth', onsubmit: async (e) => {
  e.preventDefault();
  const data = new FormData(form);
  try {
    const guest = await request(`${base}/join`, { method: 'POST', body: {
      name: data.get('name'), diet: data.get('diet'), allergens: data.getAll('allergens'),
    } });
    showMenu(guest);
  } catch (err) { error.textContent = err.message; }
} },
  el('h1', {}, 'Join the table'),
  el('p', {}, 'You will only see dishes that are safe for you.'),
  el('label', {}, 'Your name', el('input', { name: 'name', required: true, maxLength: 30 })),
  ...foodFields(),
  error,
  el('button', { className: 'primary' }, 'Show my menu'));

async function showMenu(guest) {
  const menu = await request(`${base}/menu?guest=${guest.id}`);
  const status = el('p', { className: 'error', role: 'status' });
  root.replaceChildren(el('div', { className: 'card auth' },
    el('h1', {}, menu.restaurant_name ?? 'Waiting for the host'),
    status,
    ...(menu.restaurant_name
      ? menu.dishes.map((d) => el('div', { className: 'line' },
        el('span', {}, d.name, ' ', '🌶'.repeat(d.spice_level)),
        el('b', {}, rupees(d.price)),
        el('button', { onclick: async () => {
          try {
            await request(`${base}/items`, { method: 'POST', body: { guest_id: guest.id, dish_id: d.dish_id } });
            status.textContent = `Added ${d.name} for ${guest.name}.`;
          } catch (err) { status.textContent = err.message; }
        } }, 'Add')))
      : [el('p', {}, 'The host has not picked a restaurant yet.'),
        el('button', { onclick: () => showMenu(guest) }, 'Check again')])));
}

root.replaceChildren(form);
