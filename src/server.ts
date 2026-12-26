import { signup } from './accounts.js';
import { llmFromEnv } from './agent/llm.js';
import { createApp } from './app.js';
import { openDb } from './db.js';

const db = await openDb(process.env.DATABASE_URL, process.env.PGLITE_DIR ?? '.pglite');
// Public demo logins listed in the README, so judges can try the app without signing up.
for (const [email, name, diet, allergens] of [
  ['veg@demo.twiggy', 'Asha', 'veg', ['peanut']],
  ['jain@demo.twiggy', 'Dev', 'jain', ['gluten']],
] as const) {
  await signup(db, { email, name, diet, allergens: [...allergens], city: 'Bengaluru', budget: 500,
    password: 'genie-demo-2026', address: 'Indiranagar, Bengaluru' })
    .catch((e) => { if (e.code !== 'EMAIL_TAKEN') throw e; });
}

const llm = llmFromEnv();
if (!llm) console.warn('LLM_API_KEY, LLM_BASE_URL or LLM_MODEL is missing: chat is disabled, MCP and the API work.');
const port = Number(process.env.PORT ?? 3000);
createApp(db, llm).listen(port, () => console.log(`Twiggy Genie on http://localhost:${port}`));
