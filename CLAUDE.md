# CLAUDE.md

This file provides guidance when working in this repository.

## Project Structure
- `src/`: React 19 + TypeScript + Vite web/PWA frontend (`maplibre-gl` vector map, browser Geolocation, DeviceOrientation compass, Screen Wake Lock, and camera/file photo upload with client-side compression).
- `backend/`: Express controllers, PostgreSQL/PostGIS pool (`backend/db.ts`) with in-memory fallback (`backend/store.ts`), and Cloudflare R2 / local upload storage (`backend/services/r2.ts`).
- `server.ts`: Unified Express + Vite (dev) / `dist/` static (production) server.

## Common Development Tasks
- Install dependencies: `npm install`
- Typecheck: `npm run lint`
- Development server: `npm run dev` (serves API + Vite SPA on `http://localhost:3000`)
- Production build & start: `npm run build` then `npm start` (`tsx server.ts --prod`)
- Tests: `npm test` (route finder for the Burbank 3D guide)
- Burbank 3D model: `npm run model` regenerates `src/data/burbank-site.json` from `scripts/burbank/build-layout.mjs`, then Blender (`blender` must be on PATH, or run `scripts/burbank/build_model.py` with the full path to `blender.exe`) exports `public/models/burbank.glb`. Lower unit number = floor 1.

## Environment & Deployment
- Configure `.env` from `.env.example`. Set `DATABASE_URL` for PostgreSQL/PostGIS persistence and `R2_*` for Cloudflare R2 step photo storage; without them, the server falls back to in-memory storage.
- `render.yaml` deploys the root web service (`npm ci && npm run build`, `npm start`, health check `/api/health`).
- Browser Geolocation, DeviceOrientation, Camera, and Service Worker features require HTTPS in production (or `localhost` in development).
