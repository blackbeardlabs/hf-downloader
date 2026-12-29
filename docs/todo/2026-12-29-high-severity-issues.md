# High-Severity Issues Todo List

- **Date:** 2026-12-29
- **Source Review:** [2026-12-29-app-wide-review.md](../review/2026-12-29-app-wide-review.md)
- **Scope:** All `Critical` and `High` severity findings from the 2026-12-29 app-wide review.

---

## Security & Privacy

- [x] **[Critical] Bind Express to `127.0.0.1` and enforce `Host`/`Origin` validation** *(Review 1.1)*
  - **Files:** `server.js:196-515`, `server.js:529`
  - **Tasks:**
    - Bind `app.listen(port, '127.0.0.1', ...)` by default instead of listening on all interfaces (`0.0.0.0` / `::`).
    - Add Express middleware validating the `Host` header (`localhost` / `127.0.0.1`) and rejecting cross-origin `Origin` headers to prevent LAN exposure, CSRF on bodyless `POST` routes (`/api/models/scan`, `/api/system/aria2/install`), and DNS rebinding.
    - Add tests verifying cross-origin and non-localhost `Host` requests are rejected.

- [x] **[High] Remove Hugging Face token from `aria2c` command-line arguments (`argv`)** *(Review 1.2)*
  - **Files:** `aria2.js:101-166`
  - **Tasks:**
    - Stop passing `--header=Authorization: Bearer <token>` via `argv` (which exposes the token in `ps aux`, Activity Monitor, and `/proc/<pid>/cmdline`).
    - Pass download URL and auth header via `aria2c` stdin (`-i -`) or a `0600` temporary config file cleaned up immediately after launch.
    - Add unit tests confirming the token never appears in spawned CLI arguments.

- [x] **[High] Restrict Hugging Face token header strictly to Hugging Face hosts** *(Review 1.3)*
  - **Files:** `aria2.js:126-128`, `queue.js:158-165`
  - **Tasks:**
    - Only attach the HF `Authorization` header when `file.url` is an `https:` URL hosted on `huggingface.co` or `*.huggingface.co`.
    - Ensure General File Downloader (`url_list`) jobs targeting third-party hosts never receive the stored HF token.
    - Add tests covering HF URLs, subdomains, HTTP downgrade attempts, and third-party URLs.

- [x] **[High] Route Electron README links to the system browser and enforce URL scheme validation** *(Review 1.4)*
  - **Files:** `electron/main.js:18-48`, `public/app.js:763-772`
  - **Tasks:**
    - Add `mainWindow.webContents.setWindowOpenHandler` in `electron/main.js` allowing only `http:` / `https:` URLs via `shell.openExternal(url)` and returning `{ action: 'deny' }`.
    - Add a `will-navigate` guard blocking navigation away from the local server origin.
    - Validate `http:` / `https:` schemes in `public/app.js` `openReadme()` before calling `window.open`.

---

## Reliability & Lifecycle

- [ ] **[High] Fix macOS `window-all-closed` shutting down Express and breaking Dock reactivation** *(Review 2.1)*
  - **Files:** `electron/main.js:92-108`
  - **Tasks:**
    - Keep `serverHandle.server` listening on `darwin` when all windows are closed so clicking the Dock icon (`activate`) cleanly reopens `BrowserWindow`.
    - Move server shutdown to `app.on('before-quit', ...)`.

- [ ] **[High] Terminate active `aria2c` child processes and close SQLite on app quit / server shutdown** *(Review 2.2)*
  - **Files:** `queue.js`, `server.js:518-550`, `electron/main.js:92-108`
  - **Tasks:**
    - Add `queue.shutdown()` to terminate `this.active.child` (`SIGTERM` with fallback `SIGKILL` timeout) and mark interrupted work cleanly.
    - Wire `queue.shutdown()`, `server.close()`, and `db.close()` into Electron's `before-quit` and Node's `SIGINT`/`SIGTERM` handlers so `aria2c` is never orphaned.

- [ ] **[High] Stop unthrottled infinite retry loops on persistent non-auth download failures** *(Review 2.3)*
  - **Files:** `queue.js:250-265`, `aria2.js:70-99`
  - **Tasks:**
    - Classify terminal `aria2c` exit codes and errors (e.g., HTTP 404/410, exit code 3 not found, exit code 9 out of disk space, exit codes 16/18 file/dir errors, `childError: true`) as non-retryable.
    - Add exponential retry backoff and a max-retry cap before failing the file and job instead of calling `setImmediate(() => this.pump())` in a tight loop.
    - Add unit tests for terminal failures and retry backoff/limits.

- [ ] **[High] Fix Pause → immediate Resume race condition** *(Review 2.4)*
  - **Files:** `queue.js:40-77`, `queue.js:194-202`
  - **Tasks:**
    - Handle `startJob(jobId)` when `this.active` belongs to the same `jobId` but is currently exiting with `reason === 'paused'` (convert intent to resume/restart instead of returning early while `aria2c` is dying).
    - Add a unit test simulating Pause followed immediately by Resume before child exit.

- [ ] **[High] Preserve active job priority on `auto_restart` and `speed_limit_changed`** *(Review 2.5)*
  - **Files:** `queue.js:116-123`, `queue.js:178-183`, `queue.js:224-243`
  - **Tasks:**
    - Set `this.preferredJobId = job.id` before re-pumping after `auto_restart`, `speed_limit_changed`, or normal file completion within the same job so older queued jobs do not hijack the active job.
    - Add a unit test verifying job continuity when another lower-ID job is queued.

---

## Performance & Scalability

- [ ] **[High] Cache `checkAria2()` instead of spawning `which` + `aria2c --version` every 2 seconds** *(Review 3.1)*
  - **Files:** `system.js:36-64`, `server.js:204-214`, `public/app.js:972, 1390`
  - **Tasks:**
    - Cache `checkAria2()` result in `system.js` and refresh only on startup, after `installAria2()`, or on explicit refresh (`/api/system/aria2?refresh=1`).
    - Stop polling `/api/health` on every 2-second UI tick (or make `/api/health` purely in-memory).

- [ ] **[High] Eliminate N+1 DB queries and per-poll synchronous `fs.statSync` calls in `GET /api/jobs`** *(Review 3.2)*
  - **Files:** `server.js:68-120`, `server.js:338-340`, `db.js:80-99`
  - **Tasks:**
    - Repair legacy corrupted completed file sizes once at startup (or on file completion) instead of calling `fs.statSync()` on every completed file on every 2-second poll.
    - Use the aggregated SQL columns already returned by `listJobs()` / `getJobWithStats()` rather than querying `listFiles(job.id)` for every job in `GET /api/jobs`.
