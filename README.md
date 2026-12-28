# D5 Store — Backend API

Node + Express + Mongoose backend for the D5 3D store (Saudi Arabia, SAR, 15% VAT, cash on delivery).

Companion repo: `d5-store-front` (storefront taken from `D5-3D-Trial` + admin dashboard).

## What it does

- **Products** — the 21 showroom products seeded from the store's `commerce-config.js` (same SKUs, prices, stock).
- **Orders** — created by the storefront; the server prices the cart, applies the coupon, adds shipping and 15% VAT, reserves stock atomically and gives the order its `D5-1000xx` number. Cash on delivery only.
- **Stock** — reserved when the order is placed, released on cancel, settled on delivery/return.
- **Agents** — JWT auth, role `admin` or `agent`, agent sees only his city's available orders, atomic claim so two agents can never take the same order.
- **Events** — every visitor action (`page_view`, `product_view`, `add_to_cart`, `checkout_start`) and every order event (`order_placed`, `order_cancelled`, `order_delivered`, `returned_after_order`) is stored from day one, which is what the stats page is built on.
- **Stats** — overview, funnel (browsed/carted/checked-out without ordering), top products, agent performance.

## Run locally

```bash
npm install
cp .env.example .env      # optional; without MONGODB_URI it runs on an in-memory MongoDB
npm run seed              # seeds products + settings + first admin
npm start                 # http://localhost:8080/api/health
npm test                  # 15 API tests on an in-memory MongoDB
```

## Environment

| Variable | Meaning |
|---|---|
| `PORT` | HTTP port (Render sets it) |
| `MONGODB_URI` | Mongo connection string. Unset or `memory` = in-process demo DB (data resets on restart). |
| `JWT_SECRET` | signing secret for admin/agent tokens |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | first admin, created by `npm run seed` |
| `CORS_ORIGINS` | comma separated, `*` for any |

## API

Public: `GET /api/products`, `GET /api/settings`, `POST /api/orders`, `GET /api/orders/track?orderNumber=&phone=`, `POST /api/events`, `GET /api/health`.

Auth: `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/change-password`.

Admin: `/api/admin/orders`, `/api/admin/orders/:id/status`, `/api/admin/orders/:id/assign`, `/api/admin/agents`, `/api/admin/products`, `/api/admin/settings`, `/api/admin/stats/*`.

Agent: `GET /api/agent/orders/available`, `GET /api/agent/orders/mine`, `POST /api/agent/orders/:id/claim`, `POST /api/agent/orders/:id/status`.

## Status flow

`new → awaiting_confirm → confirmed → assigned → out_for_delivery → delivered`, plus `cancelled` (before delivery) and `returned` (after assignment).

## Not in this repo yet

- Telegram bot for agents (phase 4) — needs a bot token from BotFather.
- Real Atlas cluster — one env var switch (`MONGODB_URI`).
