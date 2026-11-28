# Running & Editing GPS App on a Phone with Acode

This document lists everything needed to **edit** this repository in [Acode](https://acode.app) (Android code editor) and **run** both the Expo mobile app and the Node/Express server on the same phone.

> Note: the database is **PostgreSQL on Neon**. You need a `DATABASE_URL` connection string even for local development. Step photos are uploaded to Cloudflare R2.

---

## 1. Device requirements

| Item | Minimum | Recommended |
| --- | --- | --- |
| Android version | 8.0 | 10+ |
| RAM | 3 GB | 6 GB+ |
| Free storage | 2 GB | 4 GB+ (node_modules is large) |
| Network | Wi-Fi | Wi-Fi on the same LAN as any PC-based server |
| Screen | 5" | 6"+ (editing comfort) |

You also need permission to install APKs from unknown sources if you install Acode/Termux via F-Droid.

---

## 2. Required apps

1. **Acode** — editor. Install from Play Store or F-Droid.
   - Optional plugins: a terminal plugin (e.g. AcodeX / "Terminal") for running commands without leaving Acode.
   - Recommended: Git plugin (if available for your Acode version) to commit/push from the editor.
2. **Termux** — real Linux terminal for Node.js/npm/Expo. Install from **F-Droid** (the Play Store build is outdated). `https://f-droid.org/packages/com.termux/`
3. **Expo Go** — to preview the React Native app on the phone. Install from Play Store. Must match SDK 58.
4. Optional: **Git** (inside Termux) to clone/pull the repo.

Acode alone **cannot execute Node.js or Expo**. Acode is the editor; Termux is the runtime.

---

## 3. Required toolchain (inside Termux)

| Tool | Version | Install command |
| --- | --- | --- |
| Node.js LTS | 20.x or 22.x | `pkg install nodejs-lts` |
| npm | ships with Node | included |
| git | latest | `pkg install git` |
| npx/prisma | installed per-project | `npm install` |

Required **only if Prisma fails on Termux** (see §7):

- `proot-distro` + Ubuntu: `pkg install proot-distro && proot-distro install ubuntu`

---

## 4. Get the project onto the phone

```bash
pkg update && pkg upgrade -y
pkg install git nodejs-lts -y
node -v   # expect v20.x or v22.x
npm -v
git clone <YOUR_REPO_URL> ~/GPS_app
```

Or copy the folder from a PC via USB/Syncthing into a directory Acode can open, then open that folder in Acode.

---

## 5. Open and edit in Acode

1. Launch Acode → **Open Folder** → select `GPS_app`.
2. Enable **Show hidden files** so `.env`, `.env.local`, `.expo` are visible.
3. To reduce lag, do **not** index/open `node_modules`; it is huge. Acode may briefly hang the first time a big folder opens.

Key files you will likely edit:

| Path | Purpose |
| --- | --- |
| `mobile/App.tsx` | Main screen, search and pin lists |
| `mobile/src/config.ts` | API host detection / `EXPO_PUBLIC_API_URL` handling |
| `mobile/src/components/MapDisplay.tsx` | Map rendering (`react-native-maps`) |
| `mobile/src/api/client.ts` | Fetch wrapper with host fallback |
| `mobile/src/api/pins.ts` | Pin CRUD calls |
| `mobile/src/hooks/useLocation.ts` | GPS permissions + location |
| `mobile/.env.local` | API URL override (not committed) |
| `server/src/index.ts` | Express routes and port |
| `server/src/controllers/*.ts` | Endpoint logic |
| `server/prisma/schema.prisma` | Data model (PostgreSQL/Neon) |

After editing `schema.prisma`, always run a migration (§6).

---

## 6. Run the server (Termux)

Run in a dedicated Termux session:

```bash
cd ~/GPS_app/server
npm install
cp .env.example .env        # set DATABASE_URL to your Neon connection string
npx prisma generate
npx prisma migrate dev
npm run dev
```

The server binds `0.0.0.0:3000` by default, so it is reachable from the phone itself and from other devices on the LAN. Set `HOST=127.0.0.1` in `server/.env` to restrict it to the local device. Set `API_ACCESS_TOKEN` in `server/.env` and `EXPO_PUBLIC_API_TOKEN` in `mobile/.env.local` to require a shared bearer token; only expose the API on a trusted network and terminate HTTPS for anything beyond local testing.

Verify:

```bash
curl http://127.0.0.1:3000/api/pins
curl http://127.0.0.1:3000/api/health
```

### Hosted stack

- **Neon**: create a PostgreSQL project and use its pooled connection string as `DATABASE_URL`.
- **Cloudflare R2**: create a bucket + API token with object read/write access, enable a public domain, and set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, and `R2_PUBLIC_BASE_URL`.
- **Render**: deploy with `render.yaml`. It compiles TypeScript, runs `prisma migrate deploy`, exposes `/api/health`, and expects the secrets above as environment variables. Set `TRUST_PROXY=1` there.
- **EAS**: run `eas init` once to link the project, replace the `EXPO_PUBLIC_API_URL` placeholders in `mobile/eas.json`, and set `EXPO_PUBLIC_API_TOKEN` to the same value as Render's `API_ACCESS_TOKEN` if you enable the shared token.
- **WordPress**: host the blog separately; no repository configuration is needed.

---

## 7. Run the mobile app (Termux + Expo Go)

In a **second** Termux session:

```bash
cd ~/GPS_app/mobile
npm install
cp .env.local .env.local.bak 2>/dev/null || true
# Edit .env.local:
#   server on THIS phone  -> EXPO_PUBLIC_API_URL=http://127.0.0.1:3000
#   server on a PC        -> EXPO_PUBLIC_API_URL=http://<PC_LAN_IP>:3000
npx expo start
```

Then open **Expo Go** and scan the QR code shown in Termux.

Options:

- `npx expo start --lan` — same Wi-Fi as the PC running Metro (default).
- `npx expo start --tunnel` — works on mobile data; requires `@expo/ngrok` (Expo will prompt to install it).
- `npx expo start --web` — quick check in the phone browser (maps may be limited on web).

`mobile/src/config.ts` uses `EXPO_PUBLIC_API_URL` when it is set and does not probe any other host. When it is unset, development builds try, in order:

1. Metro's advertised host + `:3000`
2. `http://10.0.2.2:3000` (Android emulator)
3. `http://localhost:3000` / `http://127.0.0.1:3000`

Production builds never probe hosts; set `EXPO_PUBLIC_API_URL` to the HTTPS origin of the API. For local-only development, running the server on the same phone usually needs no config change.

---

## 8. Known limitations on Android/Termux

1. **Prisma engine errors** (`Query engine binary ... not found` / `not executable`): Prisma's engine does not run reliably under Termux's bionic libc. Fix:
   ```bash
   pkg install proot-distro
   proot-distro install ubuntu
   proot-distro login ubuntu
   # then install Node LTS + git inside Ubuntu and repeat §6
   ```
2. **`react-native-maps`**: works in Expo Go on Android for development. A **standalone build** requires a Google Maps API key injected at build time through your own dynamic Expo config or EAS secret. Do not commit a key to `app.json`.
3. **RAM**: running Metro + Express + Expo Go simultaneously needs ~2 GB free. Close other apps; if Metro crashes, use `npx expo start --no-dev --minify` or run the server on a PC.
4. **Battery saver / Doze** can kill Termux sessions. Disable battery optimization for Termux and keep it in the foreground while developing.
5. **Port 3000 conflicts**: if something else uses it, change `PORT` in `server/.env` and `API_PORT` in `mobile/src/config.ts`.

---

## 9. Alternative: edit on phone, run on PC

If Termux/Prisma is too slow or unstable:

1. Edit files in **Acode** on the phone (via Syncthing, USB, or git pull).
2. Run `server` and `mobile` on the PC as usual (`cd server && npm run dev`, `cd mobile && npx expo start`).
3. In Expo Go, scan the QR from the PC (same Wi-Fi).
4. Set `mobile/.env.local` to the PC's LAN IP, e.g. `EXPO_PUBLIC_API_URL=http://192.168.1.153:3000`.

This is the most reliable setup; Acode remains the editor.

---

## 10. Verification checklist

- [ ] `node -v` works in Termux
- [ ] `npm install` completes in `server/` and `mobile/`
- [ ] `server/.env` exists with `PORT=3000` and a Neon `DATABASE_URL`
- [ ] `npx prisma migrate dev` applied the migrations to Neon
- [ ] `curl http://127.0.0.1:3000/api/pins` returns JSON
- [ ] `mobile/.env.local` points at the right host
- [ ] `npx expo start` shows a QR code
- [ ] Expo Go loads the app and the map/pin list renders
- [ ] Location permission prompt appears (from `expo-location`)

---

## 11. Useful commands

```bash
# server
cd ~/GPS_app/server && npm run dev
cd ~/GPS_app/server && npm run typecheck
cd ~/GPS_app/server && npx prisma migrate dev --name <change>
cd ~/GPS_app/server && npx prisma studio     # DB UI (may need proot)

# mobile
cd ~/GPS_app/mobile && npx expo start --tunnel
cd ~/GPS_app/mobile && npm run typecheck

# repo
cd ~/GPS_app && git status && git pull
```
