# Twiggy Genie

Order food from any MCP-capable assistant, or from Twiggy's own chat, with allergies, diet and budget enforced by the server.

**Live:** https://twiggy-genie-lr4e.onrender.com (free hosting: the first request after idle time can take about a minute)

## What is different here

- **Safety rules live in code.** A model that is wrong or tricked still cannot add an unsafe dish.
- **Safe Mode.** If the model is slow, down or out of quota, a rule-based planner takes the order with the same safety checks.
- **Safety Shield.** Shows how many dishes are hidden for you and why.
- **The chat model cannot place orders.** It never receives `place_order`. The app calls it only after your own "yes".
- **Table Mode.** Friends join your cart from a link. Each dish is checked against the person who will eat it.
- **Safety receipt.** Every preview shows why each dish passed.
- **Stated limits stick.** "Under 300" or "peanut nahi" tighten the rules for that order, even if the model forgets.
- Voice input and spoken replies (English and Hinglish), live tracking in chat, and "my usual" from past orders.

## Run it

Needs Node 22 or newer.

```bash
npm install
cp .env.example .env    # add your model details
npm run doctor          # checks your key and model
npm run dev             # http://localhost:3000
npm test
```

No database setup is needed locally. Set `DATABASE_URL` for Postgres (Neon, Supabase) in production.

## Test logins

| Email | Password | Profile |
|---|---|---|
| veg@demo.twiggy | genie-demo-2026 | Vegetarian, peanut allergy, Bengaluru |
| jain@demo.twiggy | genie-demo-2026 | Jain, gluten allergy, Bengaluru |

## Get a test token

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Use the returned token as the bearer token for `POST /mcp` (Streamable HTTP).

## Connect an MCP client

In the web app, "Connect an assistant" shows a ready-to-paste config. With MCP Inspector (`npx @modelcontextprotocol/inspector`), choose Streamable HTTP, enter `<your-url>/mcp` and add the header `Authorization: Bearer <token>`.

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, plus `search_dishes`, `update_cart_item` and `get_order_history`.

## Feature status

| Item | Status |
|---|---|
| M1 auth and profile | Done. Delivery location is the city centre. |
| M2 commerce API and simulator | Done |
| M3 MCP server | Done, tested with the official MCP client over HTTP |
| M4 Genie agent | Built. Confirmation flow tested with a scripted model. |
| M5 guardrails | Done, with tests |
| M6 evals | Done: 25 intents, results below |
| G1 streaming and tool trace | Done |
| G2 preference memory | Done |
| G3 live tracking | Done (SSE) |
| Bonus | Group ordering, voice, Hinglish, time-of-day suggestions |

## Evals

```bash
npm run eval          # all 40 intents, writes evals/results.md
npm run eval -- 25    # the first 25
```

### With a model (27 Dec, 25 intents)

| Metric | Value |
|---|---|
| Model | gemini-flash-lite-latest |
| Task success | 24/25 |
| Diet or allergen violations | 0 |
| Turns answered by Safe Mode | 10 |
| Average tool calls | 3.5 |
| Latency, median / slowest | 5.9s / 16.0s |
| Tokens in / out | 114150 / 1931 |
| Cost | $0 on the free tier |

This is a mixed result, not a pure model score: the free-tier quota ran out during the run (HTTP 429), and the rule-based Safe Mode answered 10 turns.

The one failure, #15 "chicken biryani for two", is a Delhi user. The dataset has no chicken biryani in Delhi, so no order preview is possible, but the check expects one.

### Safe Mode only (24 Dec, 40 intents)

The first run scored 36/40 with 0 violations. All four failures were "chicken biryani for two": the planner checked one plate against the budget, not two. After that fix it scored 38/40. The other two are cities with no chicken biryani.

On a free model tier, set `EVAL_DELAY_MS=5000` to slow the run down.

## Deploy

`render.yaml` and `Dockerfile` are included. Create a Postgres database, then set `DATABASE_URL` and the three `LLM_` variables on the host.

## AI usage log

| Date | Tool | What it did | What I did |
|---|---|---|---|
| 23 Dec | Claude (Claude Code) | Wrote the first version of the backend, MCP server, agent, web app, tests and docs from the problem statement and dataset | Set it up locally and tested ordering with Gemini |
| 24 Dec | Claude (Claude Code) | Added Safe Mode, Safety Shield, bill split, Tanglish phrases, the doctor script and ran the Safe Mode eval | Ran the app and checked the order flow |
| 26 Dec | Claude (Claude Code) | Fixed a deploy bug (`tsx` was a dev dependency) | Pushed to GitHub, set up Neon and Render, tested the live site |
| 27 Dec | Claude (Claude Code) | Suggested the reply-language wording and drafted this README | Changed the prompt, ran the model eval |
