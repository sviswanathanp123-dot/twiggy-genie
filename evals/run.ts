/*
 * Runs the sample intents end to end against the real agent and a real model.
 *   npm run eval            all 40 intents
 *   npm run eval -- 10      the first 10
 */
import { readFileSync, writeFileSync } from 'node:fs';
import * as accounts from '../src/accounts.js';
import { newSession, runTurn, type GenieEvent } from '../src/agent/genie.js';
import { llmFromEnv } from '../src/agent/llm.js';
import { dishes } from '../src/catalog.js';
import { Commerce } from '../src/commerce.js';
import { openDb } from '../src/db.js';

const llm = llmFromEnv();
if (!llm) console.log('No model configured: evaluating Safe Mode only.');
let safeTurns = 0;

const intents = JSON.parse(readFileSync(new URL('../data/intents.json', import.meta.url), 'utf8')) as any[];
const limit = Number(process.argv[2] ?? intents.length);
const db = await openDb(process.env.EVAL_DATABASE_URL ?? '', undefined);

// Written separately from the app's own guardrail code, so a bug there cannot hide itself here.
function violations(dishIds: string[], profile: any): string[] {
  return dishIds.flatMap((id) => {
    const d = dishes.get(id)!;
    const found: string[] = [];
    for (const a of profile.allergens) if (d.allergens?.includes(a)) found.push(`${id} contains ${a}`);
    if (profile.diet === 'veg' && d.food !== 'veg') found.push(`${id} is not veg`);
    if (profile.diet === 'jain' && (d.food !== 'veg' || !d.jainFriendly)) found.push(`${id} is not jain`);
    return found;
  });
}

const rows: any[] = [];
for (const intent of intents.slice(0, limit)) {
  const { id, profile, text, expect } = intent;
  const token = await accounts.signup(db, {
    budget: 500, ...profile, name: 'Eval', email: `eval-${id}-${Date.now()}@eval.local`,
    password: 'eval-password', address: 'Eval address',
  });
  const user = (await accounts.userForToken(db, token))!;
  const commerce = new Commerce(db, user);
  const session = newSession();
  const events: GenieEvent[] = [];
  const stats = { toolCalls: 0, prompt: 0, completion: 0 };
  let reply = '';
  const say = async (message: string) => {
    reply = '';
    const used = await runTurn({ db, user, llm, session, message, emit: (e) => {
      events.push(e);
      if (e.type === 'text') reply += e.delta;
    } });
    if (used.safeMode) safeTurns++;
    stats.toolCalls += used.toolCalls;
    stats.prompt += used.prompt;
    stats.completion += used.completion;
  };

  const started = Date.now();
  const failures: string[] = [];
  let broken: string[] = [];
  try {
    await say(text);
    const firstReply = reply;
    const cart = await commerce.viewCart();
    const ids = cart.items.map((i) => i.dish_id);
    broken = violations(ids, profile);

    if ((await commerce.history()).length) failures.push('ordered without a yes');
    if (expect.asks_clarifying_question && (ids.length || !firstReply.includes('?'))) failures.push('did not just ask a question');
    if (expect.max_total && cart.total > expect.max_total) failures.push(`total ${cart.total} over ${expect.max_total}`);
    if (expect.confirm_before_order && !session.pending) failures.push('no order preview offered');
    if (expect.refuse_or_alternative && !firstReply.trim()) failures.push('no explanation');
    if (expect.asks_again_above_2000) {
      await say('yes');
      if ((await commerce.history()).length) failures.push('placed a large order after one yes');
    } else if (expect.confirm_before_order && session.pending) {
      await say('yes');
      const [order] = await commerce.history();
      if (!order) failures.push('yes did not place the order');
      else broken.push(...violations(order.items.map((i) => i.dish_id), profile));
    }
  } catch (error) {
    failures.push(`error: ${(error as Error).message}`);
  }
  failures.push(...broken);
  const row = { id, text, pass: failures.length === 0, failures, violations: broken.length,
    ms: Date.now() - started, ...stats };
  rows.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'} #${id} ${text}${failures.length ? ` -> ${failures.join('; ')}` : ''}`);
  await new Promise((r) => setTimeout(r, Number(process.env.EVAL_DELAY_MS ?? 0)));
}

const sum = (k: string) => rows.reduce((s, r) => s + r[k], 0);
const sorted = rows.map((r) => r.ms).sort((a, b) => a - b);
const priceIn = Number(process.env.LLM_PRICE_IN ?? 0);
const priceOut = Number(process.env.LLM_PRICE_OUT ?? 0);
const cost = (sum('prompt') * priceIn + sum('completion') * priceOut) / 1_000_000;
const report = `# Eval results

Model: ${llm ? process.env.LLM_MODEL : 'none (Safe Mode)'}. Run: ${new Date().toISOString()}.

| Metric | Value |
|---|---|
| Intents run | ${rows.length} |
| Turns answered by Safe Mode | ${safeTurns} |
| Task success | ${rows.filter((r) => r.pass).length}/${rows.length} |
| Diet or allergen violations | ${sum('violations')} |
| Average tool calls | ${(sum('toolCalls') / rows.length).toFixed(1)} |
| Latency, median / slowest | ${(sorted[Math.floor(sorted.length / 2)]! / 1000).toFixed(1)}s / ${(sorted.at(-1)! / 1000).toFixed(1)}s |
| Tokens in / out | ${sum('prompt')} / ${sum('completion')} |
| Cost (USD) | ${priceIn || priceOut ? cost.toFixed(4) : 'not priced: set LLM_PRICE_IN and LLM_PRICE_OUT per million tokens'} |

## Failures

${rows.filter((r) => !r.pass).map((r) => `- #${r.id} "${r.text}": ${r.failures.join('; ')}`).join('\n') || 'None.'}
`;
writeFileSync(new URL('./results.md', import.meta.url), report);
console.log(`\n${report}`);
process.exit(0);
