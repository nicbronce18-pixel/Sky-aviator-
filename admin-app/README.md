# AeroVault Standalone Admin Panel

This application is completely separated from the player-facing Aviator game client. It connects strictly to the isolated `/api/admin/*` endpoints on the shared backend using verified Firebase ID tokens (RBAC allowlist).

## Setup & Local Development

1. Copy `.env.example` to `.env` and fill in your Firebase web config and backend URL (`VITE_API_BASE_URL`).
2. Add your deployed admin origin to `ADMIN_PANEL_ORIGINS` on the backend server (by default `http://localhost:3001` and `http://127.0.0.1:3001` are allowed in local dev).
3. Install dependencies and start the standalone dashboard:

```bash
cd admin-app
npm install
npm run dev
```

## Production Build & Deployment

```bash
cd admin-app
npm run build
```

Deploy `admin-app/dist` to a separate host/domain from the player-facing game client.
