# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Structure
- `mobile/`: React Native (Expo) frontend for the GPS-based navigation.
- `server/`: Node.js/Express backend using Prisma with PostgreSQL (Neon) for pins, step details, and photo metadata. Step photos are stored in Cloudflare R2. Area data is in-memory; nearby parking is fetched from public Overpass/Photon mirrors.

## Common Development Tasks

### Setup and Backend
- Backend uses Prisma with PostgreSQL. Set `DATABASE_URL` to a Neon connection string in `server/.env` (see `.env.example`), then run:
  `cd server && npm ci && npx prisma generate && npx prisma migrate dev`
- Start the API with `cd server && npm run dev`. Set `HOST=127.0.0.1` to bind to loopback only, and `CORS_ORIGINS` to a comma-separated list of allowed web origins.
- For step photos, set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, and `R2_PUBLIC_BASE_URL`. The API returns presigned R2 upload URLs; the mobile app uploads the file directly and then stores the returned metadata server-side.
- Rate limits use per-process memory by default. Set `TRUST_PROXY=1` behind Render or another reverse proxy, and set `REDIS_URL` to share counters across multiple server processes.

### Hosting
- `render.yaml` defines the Render web service: compiled `dist/index.js`, `prisma migrate deploy` on start, and `/api/health` for health checks.
- Set `API_ACCESS_TOKEN` on Render and `EXPO_PUBLIC_API_TOKEN` in EAS to require a shared bearer token on all `/api` routes except `/api/health`.
- Replace the `EXPO_PUBLIC_API_URL` placeholders in `mobile/eas.json` with the Render service origin before building. The mobile app uses `@maplibre/maplibre-react-native` with OSM raster tiles and requires a custom dev client/EAS build rather than Expo Go. The WordPress blog is hosted separately and has no repository config.

### Frontend
- Frontend relies on Expo. To start the development server:
  `cd mobile && npx expo start`
- Set `EXPO_PUBLIC_API_URL` to the API origin. When set, the app uses only that origin and skips dev host probing.

## Architecture Notes
- The application follows a data-driven navigation architecture.
- Saved pins, step titles/order, and step photo metadata are server-side data. Pin creation and deletion remain unauthenticated by default for the single-admin local model; hosted deployments should set `API_ACCESS_TOKEN` rather than relying on CORS for access control.
- The server hardens responses with Helmet, a restrictive CORS allowlist, optional shared-token auth, rate limits, a 64 KB JSON body limit, strict decimal validation, and `Cache-Control: no-store` on `/api`.
- The frontend streams the user's location to `/api/parking`; use HTTPS for any deployment beyond local testing.
- Navigation logic is handled by the server (or a dedicated routing service) and rendered via `mobile/src/components/MapDisplay.tsx`.
