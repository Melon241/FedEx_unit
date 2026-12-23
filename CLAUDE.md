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
- Tests: `npm test` (route finders for the Burbank and Avalon 3D guides, complex search)
- Burbank 3D model: `npm run model` regenerates `src/data/burbank-site.json` from `scripts/burbank/build-layout.mjs`, then Blender (`blender` must be on PATH, or run `scripts/burbank/build_model.py` with the full path to `blender.exe`) exports `public/models/burbank.glb`. Lower unit number = floor 1. Buildings are traced in picture points (0.1064 m) in both scripts; the layout is placed on the OpenStreetMap outline. Two-storey stacks share their stairs in pairs (`stairOf`, `stairWith`). `scripts/burbank/around.json` (neighbouring houses and streets) is from OpenStreetMap and is checked in.
- Avalon Woodland Hills 3D model: `npm run model:avalon` runs `scripts/avalon/build_layout.py` (needs numpy, scipy, shapely, pillow; writes `src/data/avalon-site.json` and the git-ignored `scripts/avalon/build/`), then Blender exports `public/models/avalon.glb`. `scripts/avalon/plan.json` is read from the community plan PDF by `extract_plan.py` and is checked in. First digit of the unit = floor; unit numbers repeat in all 12 buildings, so a unit is always street number + unit. Buildings 9 and 12 have `courtFloor: 2`: their courtyard is floor 2, so use `entryFloor`/`needsLift`/`floorHeightAt` instead of comparing floors with 1.
- Mapped complexes are listed in `COMPLEXES` (`src/utils/siteModel.ts`). Avalon's places come from its plan (`planPins`, ids `plan:avalon:…`) and are not on the server; a saved pin for the same unit takes their place.

## Environment & Deployment
- Configure `.env` from `.env.example`. Set `DATABASE_URL` for PostgreSQL/PostGIS persistence and `R2_*` for Cloudflare R2 step photo storage; without them, the server falls back to in-memory storage.
- `render.yaml` deploys the root web service (`npm ci && npm run build`, `npm start`, health check `/api/health`).
- Browser Geolocation, DeviceOrientation, Camera, and Service Worker features require HTTPS in production (or `localhost` in development).
