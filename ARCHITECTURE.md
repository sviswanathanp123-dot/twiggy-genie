# Architecture

```mermaid
flowchart LR
  Ext[Claude / Cursor / Inspector] -- "Streamable HTTP + bearer token" --> MCP
  Web[Genie web app] -- "REST + SSE" --> App[Express]
  App --> Genie[Agent loop]
  Genie -- "in-memory MCP transport" --> MCP[MCP tools]
  Genie <--> LLM[Model API]
  MCP --> C[Commerce service]
  App --> C
  C --> Rules[Safety, confirmation, ETA]
  C --> DB[(Postgres)]
  C --> Cat[Catalogue in memory]
```

One Node service holds all three pieces. The layers stay separate in code: `domain/` (pure rules), `commerce.ts` (use cases), `mcp.ts` and `app.ts` (transports), `agent/`.

## Data model

| Table | Holds |
|---|---|
| users | login, address, location, profile (diet, allergens, city, budget) |
| tokens | SHA-256 of each bearer token, with expiry |
| carts | one per user: lines, group guests, share code |
| confirmations | what was approved, expiry, used flag |
| orders | items, total, ETA, placed and cancelled times |

## Ordering safely

1. `add_to_cart` rejects unsafe dishes and closed restaurants.
2. `preview_order` re-checks the whole cart and the budget, then issues a confirmation id tied to a hash of the items, prices and eaters' food rules. It lasts 5 minutes.
3. `place_order` needs that id: same user, unused, unexpired, same hash, still safe. A conditional `UPDATE` makes it single use.
4. Above ₹2,000 the exact total must be sent back after asking the user again.

## Ask or act

The agent asks one question when the request names no food, cuisine, taste or meal. Otherwise it acts and shows a preview, because correcting a concrete cart is quicker than answering questions. This part is prompt-driven; the safety rules are not.

## When the model fails

If no model is configured, or a request errors or stays silent, `agent/planner.ts` handles the turn. It matches dish, cuisine, spice, time and quantity words, then calls the same MCP tools. It understands less than a model, and the user is told it is active.

## Prompt injection

Instruction-like sentences are removed from restaurant text, and the schema labels it untrusted. That filter is pattern-based and can miss things, so it is not the real defence: no tool changes the address, and ordering needs a confirmation and, in Genie, the user's yes.

## Trade-offs

- **Catalogue in memory.** 3,000 read-only dishes, simple and fast. A live catalogue would move to Postgres.
- **Derived order status.** Computed from the clock: no worker, survives restarts. Real kitchens would send events.
- **One instance.** Chat sessions, rate limits and cart locks are in process memory. Scaling out needs Redis or row locks.
- **Outside assistants.** The server cannot see whether a human said yes in a third-party client. It enforces preview before order and relies on the client's tool approval.
- **Location.** Users are placed at their city's centre. Geocoding the address is the next step.
