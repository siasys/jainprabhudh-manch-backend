# Run the app on local test data

Everything here is for testing on this PC only. It never touches the live
database, storage, SMS, email or payments. The backend code is not changed.

## One-time setup (already done on this PC)
- `Backend` → `npm ci` (backend packages)
- `Backend/localdev` → `npm install` (local MongoDB runner)
- `Frontend` → `npm ci` (app packages)

## Every test session
Open three windows (double-click the files in this folder):

1. `1-start-db.cmd` – local MongoDB on port 27017. Keep it open.
2. `2-seed.cmd` – only when you want fresh test data (wipes local data).
3. `3-start-server.cmd` – backend on port 4000 + seed images on port 4001. Keep it open.

Then connect the emulator or USB phone and run `adb-reverse.cmd`
(again after every reconnect). Start the app as a debug build:

```
cd Frontend
npx react-native run-android
```

Log in with an account from `TEST-ACCOUNTS.md`.

## How the app picks the server
`Frontend/src/Config/ApiConfig.js`
- `USE_LIVE_SERVER = false` → **debug** builds use `http://localhost:4000` (this PC).
- **Release** APKs always use the live server, whatever the switch says.
- Set `USE_LIVE_SERVER = true` to test a debug build against the live server.

## Why Node 22
The backend's login token library crashes on Node 26 (`SlowBuffer` was removed).
The `.cmd` files use Node 22 from nvm. Ask the senior which Node version the live
server runs and keep local on the same one.

## What works locally and what does not
| Works | Not available locally (needs real test keys) |
|---|---|
| Login, feed, posts, polls, likes, comments | Uploading new photos/videos (cloud storage) |
| Stories (fresh + 30-hour-old to test expiry) | Push notifications (Firebase) |
| Follow, private account requests, close friends | SMS / email OTP (sign-up, reset password) |
| Chat (socket), notifications list | Payments (Razorpay) – not tested locally on purpose |
| Scheduled post (should stay hidden) | Redis cache is replaced by an in-memory cache |

## Files
- `local.env` – local settings and throwaway secrets (local only)
- `loadLocalEnv.js` – loads `local.env`, refuses any non-local database
- `start-local-db.js` – local MongoDB, data kept in `db-data/`
- `seed.js` – test data, images written to `media/`
- `start-backend.js` – runs `../index.js` with local settings
