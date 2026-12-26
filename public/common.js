/** Builds DOM nodes. Text is always set as text, so menu or user data can never run as HTML. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];
export const DIETS = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };
export const rupees = (n) => `₹${n.toLocaleString('en-IN')}`;

export async function request(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(path, {
    method,
    headers: {
      ...(body && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Request failed.'), { status: res.status });
  return data;
}

export function foodFields(profile = {}) {
  return [
    el('label', {}, 'Diet', el('select', { name: 'diet' },
      ...Object.entries(DIETS).map(([value, text]) => el('option', { value, selected: profile.diet === value }, text)))),
    el('fieldset', {}, el('legend', {}, 'Allergies'), ...ALLERGENS.map((a) => el('label', { className: 'chip' },
      el('input', { type: 'checkbox', name: 'allergens', value: a, checked: !!profile.allergens?.includes(a) }),
      a.replace('_', ' ')))),
  ];
}
