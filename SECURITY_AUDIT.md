# Security Vulnerability Log

Audit date: 2026-11-26
Scope: static review of `mobile/` (Expo React Native) and `server/` (Express + Prisma/SQLite).
Method: source review, `git ls-files` checks, dependency inspection. No live scanning (Mozilla Observatory / SSL Labs) was performed because no deployed TLS endpoint or nginx/Docker config exists in the repo.

## Summary

| ID | Severity | Finding | Primary location |
| --- | --- | --- | --- |
| SEC-001 | Critical | Unauthenticated admin import/delete endpoints | `server/src/index.ts:29-31` |
| SEC-002 | High | All saved-pin CRUD endpoints are unauthenticated and have no ownership checks | `server/src/index.ts:23-27`, `server/src/controllers/pinController.ts:21-115` |
| SEC-003 | High | Precise location and pin data sent over plaintext HTTP | `mobile/src/config.ts:35-45`, `mobile/src/api/parking.ts:220-239` |
| SEC-004 | High | API host chosen by trust-on-first-response probing | `mobile/src/api/client.ts:37-58` |
| SEC-005 | Medium | Wildcard CORS on every route, including admin routes | `server/src/index.ts:14` |
| SEC-006 | Medium | No security headers; `X-Powered-By: Express` disclosed | `server/src/index.ts:11-15` |
| SEC-007 | Medium | `.env` files and SQLite database file tracked in git | `git ls-files`: `server/.env`, `mobile/.env`, `server/prisma/dev.db` |
| SEC-008 | Medium | No rate limiting and no request body size limit | `server/package.json:13-17`, `server/src/index.ts:15` |
| SEC-009 | Medium | Shallow/unbounded input validation | `server/src/controllers/pinController.ts:15-19`, `server/src/controllers/navigationController.ts:16-31` |
| SEC-010 | Medium | Sensitive data written to logs | `server/src/controllers/locationController.ts:7`, `server/src/index.ts:34` |
| SEC-011 | Low | Unencrypted local storage of pin steps, photos, and location cache | `mobile/src/hooks/usePinStepDetails.ts:17-26`, `mobile/src/api/parking.ts:1,116-140` |
| SEC-012 | Low | Internal server addresses exposed in client error messages | `mobile/src/api/client.ts:74` |
| SEC-013 | Low | Hardcoded API key slot in shipped app config | `mobile/app.json:29-33` |
| SEC-014 | Info | Server binds `0.0.0.0` HTTP; docs endorse LAN-wide access | `server/src/index.ts:38-39`, `ACODE_SETUP.md:103` |
| SEC-015 | Info | Architecture docs claim PostgreSQL/PostGIS; actual store is committed SQLite | `CLAUDE.md:7,12,21`, `server/prisma/schema.prisma:5-8` |

## Findings

### SEC-001 — Unauthenticated admin endpoints (Critical)
`server/src/index.ts:30-31` registers `POST /api/admin/import` and `DELETE /api/admin/data` with no authentication middleware. `navigationController.ts:54-63` appends arbitrary imported area objects to in-memory state; `navigationController.ts:65-68` wipes all dataset state. Any network peer can poison or destroy navigation data. No auth, JWT, session, or secret handling exists anywhere in `server/src`.
Remediation: require an authenticated admin role (token in `Authorization` header, verified server-side), deny by default, and audit every admin action.

### SEC-002 — Unauthenticated pin CRUD (High)
`server/src/index.ts:23-27` exposes list/create/read/update/delete of pins with no auth or ownership checks. `pinController.ts:21-23` returns every pin including `notes` and `address`; `pinController.ts:105-115` lets anyone delete any pin by id.
Remediation: associate pins with an owner, enforce authorization in every handler, and scope `findMany`/`findUnique` to the authenticated owner.

### SEC-003 — Cleartext transit of location data (High)
`mobile/src/config.ts:35-45` builds only `http://` API candidates. `mobile/src/api/parking.ts:220-239` places precise latitude/longitude and bbox in a query string; `MapDisplay.tsx:376-416` streams high-accuracy position updates. No TLS, ATS exception policy, or certificate pinning is configured.
Remediation: use HTTPS only in production, remove HTTP fallback candidates, add HSTS at the edge, and pin certificates for the production API host if feasible.

### SEC-004 — Trust-on-first-response host discovery (High)
`mobile/src/api/client.ts:37-58` probes each candidate with `GET /api/pins` and selects the first host that returns `200`, caching it for all subsequent requests. Any host on the LAN that answers that probe can silently become the recipient of all pin data and coordinates.
Remediation: use a single configured, authenticated, TLS-validated API origin; remove probing or restrict it to development builds only.

### SEC-005 — Wildcard CORS (Medium)
`server/src/index.ts:14` calls `app.use(cors())` globally, producing `Access-Control-Allow-Origin: *` for all endpoints including admin routes. Impact is limited today because there are no cookies/credentials, but it becomes dangerous as soon as auth is added.
Remediation: allowlist exact origins via `cors({ origin: [...], methods: [...], allowedHeaders: [...] })`, and apply stricter policy to `/api/admin/*`.

### SEC-006 — Missing security headers (Medium)
`server/src/index.ts:11-15` installs only `cors()` and `express.json()`. Helmet/CSP/HSTS/X-Frame-Options/X-Content-Type-Options/Referrer-Policy are absent and Express's `X-Powered-By` header is not disabled.
Remediation: add `helmet()` globally, set `app.disable('x-powered-by')`, and add HSTS with long `max-age` plus `includeSubDomains` behind TLS.

### SEC-007 — Tracked env files and database (Medium)
`git ls-files` shows `server/.env`, `mobile/.env`, and `server/prisma/dev.db` are committed. Current values are non-secret (`PORT`, SQLite URL, `EXPO_UNSTABLE_BONJOUR`), but this pattern will leak real secrets once added, and `dev.db` already contains user saved pin notes/addresses/coordinates. There is no `server/.gitignore` and no root `.gitignore`.
Remediation: untrack these files, add `.gitignore` entries for `.env`, `.env.*`, `*.db`, `*.db-journal`, and rotate anything previously committed.

### SEC-008 — No rate limiting or body size limit (Medium)
`server/package.json:13-17` has no rate-limit dependency; `server/src/index.ts:15` calls `express.json()` without a `limit`. `POST /api/admin/import` (`navigationController.ts:54-63`) pushes unconstrained objects into memory, enabling memory exhaustion; auth endpoints, once added, would be brute-forceable.
Remediation: set `express.json({ limit: '64kb' })`, add per-IP rate limits globally and stricter limits on auth/admin/import routes, and cap imported array lengths.

### SEC-009 — Shallow/unbounded input validation (Medium)
`pinController.ts:15-19` only trims strings; `name`, `notes`, and `address` have no maximum length. `navigationController.ts:16-31` type guards check only `id` and `name`; `entranceLat`, `entranceLng`, and extra fields pass through unvalidated. No schema validation library is in use.
Remediation: add Zod/Joi schemas with length, range, and shape checks on all request bodies and reject unknown fields.

### SEC-010 — Sensitive data in logs (Medium)
`server/src/controllers/locationController.ts:7` logs `userId` with precise coordinates (currently unregistered dead code). `server/src/index.ts:34` logs full error objects/stacks unredacted. Client responses are correctly generic.
Remediation: remove or redact user/location fields, use structured logging with levels and redaction, and keep internal stacks server-side only.

### SEC-011 — Unencrypted client-side storage (Low)
`mobile/src/api/parking.ts:1,116-140` caches location-derived results in plaintext `AsyncStorage`. `mobile/src/hooks/usePinStepDetails.ts:17-26,74-113,241-253` stores step titles and photo URIs in `AsyncStorage` and `Paths.document/pin-photos/`. `expo-secure-store` is not a dependency. Positive control: `safeSegment()` at `usePinStepDetails.ts:23` sanitizes path segments.
Remediation: use `expo-secure-store` for sensitive values, avoid persisting precise location longer than needed, and add retention/cleanup for cached photos.

### SEC-012 — Internal address disclosure in errors (Low)
`mobile/src/api/client.ts:74` embeds the resolved `baseUrl` in thrown errors, which are surfaced via `console.warn` in `App.tsx` and `MapDisplay.tsx`, revealing internal network addresses in logs.
Remediation: log a generic message plus a correlation id; keep host details behind debug builds.

### SEC-013 — API key slot in app bundle (Low)
`mobile/app.json:29-33` contains `"apiKey": "YOUR_ANDROID_GOOGLE_MAPS_API_KEY"`; `mobile/eas.json:12-14` uses `EXPO_PUBLIC_API_URL`. Any real `EXPO_PUBLIC_*` or hardcoded key is embedded in the shipped bundle and extractable.
Remediation: keep secrets server-side, restrict Google Maps keys by package name/sha1 and API, and inject only public-safe config at build time.

### SEC-014 — LAN-wide plaintext exposure (Info)
`server/src/index.ts:38-39` binds to `0.0.0.0` over HTTP, and `ACODE_SETUP.md:103` documents that this makes the unauthenticated server reachable from every device on the LAN.
Remediation: bind to loopback for local development, and terminate TLS with authenticated access control for any non-local deployment.

### SEC-015 — Misleading architecture documentation (Info)
`CLAUDE.md:7,12,21` describes PostgreSQL/PostGIS, while `server/prisma/schema.prisma:5-8` uses SQLite and no PostGIS code exists. Reviewers may assume database-level access controls that are not present.
Remediation: update documentation to match the actual deployment.

## Positive controls observed
- All Prisma calls are parameterized; no `$queryRaw`/`$executeRaw`, `eval`, or dynamic SQL sinks.
- Coordinates and bbox values are numerically range-validated before use.
- Parking cache is bounded (`parkingController.ts:64,297-313`, max 500 entries).
- Error responses to clients are generic (`index.ts:35`).
- No WebView, deep-link scheme, or certificate override is configured in the mobile app.

## Remediation priority
1. SEC-001, SEC-002: implement authentication/authorization before any deployment.
2. SEC-003, SEC-004: enforce one HTTPS origin; remove host probing from production builds.
3. SEC-005, SEC-006, SEC-008: add Helmet, strict CORS, body limits, and rate limiting.
4. SEC-007, SEC-010: untrack secrets/data and clean up logging.
5. SEC-009, SEC-011, SEC-012, SEC-013, SEC-014, SEC-015: validation hardening, safe storage, and docs.

Verification after remediation: re-run this static review, then run `npm run typecheck` in `server/` and `mobile/`, and test the deployed endpoint with Mozilla Observatory, Security Headers, and SSL Labs once TLS is configured.

## Remediation status (2026-11-26)

| ID | Status | Applied change |
| --- | --- | --- |
| SEC-001 | Intentionally unchanged | Admin endpoints remain unauthenticated to preserve the one-admin product model; import is now bounded and rate limited. |
| SEC-002 | Intentionally unchanged | Pin CRUD remains unauthenticated for the same reason; input validation and rate limits were added. |
| SEC-003 | Partially fixed | `EXPO_PUBLIC_API_URL` is now the single production origin; HTTP remains for local development. TLS must be terminated at deployment. |
| SEC-004 | Fixed | Host probing is development-only and skipped whenever an API URL is configured. |
| SEC-005 | Fixed | CORS uses an exact-origin allowlist from `CORS_ORIGINS` and restricts methods/headers. |
| SEC-006 | Fixed | Helmet, CSP, HSTS, `X-Content-Type-Options`, referrer policy, and `x-powered-by` removal are global. |
| SEC-007 | Fixed | `.env` files, `dev.db`, and tracked `node_modules` were untracked; root/server `.gitignore` files added. |
| SEC-008 | Fixed | 64 KB JSON limit, three rate-limit tiers, and capped import/area sizes. |
| SEC-009 | Fixed | Shared strict decimal and bounded-string validation in `server/src/utils/validation.ts`. |
| SEC-010 | Fixed | Location logging removed; error logs emit sanitized event records only. |
| SEC-011 | Partially fixed | Parking cache TTL reduced to 6 hours; stored step data/photo URIs validated. Photos stay on-device by design. |
| SEC-012 | Fixed | Client errors no longer disclose the resolved base URL. |
| SEC-013 | Fixed | Hardcoded key placeholder removed; build-time injection documented. |
| SEC-014 | Partially fixed | `HOST` is configurable; TLS at the edge is still required for non-local use. |
| SEC-015 | Fixed | Documentation now describes SQLite and the intentional authorization model. |

Verified locally: `npm audit` reports 0 vulnerabilities in both apps; `npm run typecheck` passes in both apps; the API returns `Cache-Control: no-store`, Helmet/CORS headers, `400` for malformed bodies, and `413` for oversized bodies.
