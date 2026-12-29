# App-Wide Technical Review

- **Date:** 2026-12-29
- **Scope:** Full repository (`server.js`, `queue.js`, `aria2.js`, `db.js`, `hf.js`, `modelIndexer.js`, `paths.js`, `policy.js`, `settings.js`, `system.js`, `electron/main.js`, `main.js`, `public/`, `scripts/`, `ci/`, `test/`, `package.json`, `README.md`, `features.md`)
- **Version reviewed:** `1.4.2` (post `--file-allocation=none` and exact file size preservation patches)

---

## Executive Summary

HF Downloader is a clean, lightweight, dependency-minimal local download manager and model indexer with a clear architecture (Express + SQLite + `aria2c` + vanilla JS frontend + Electron wrapper). The codebase is small and easy to navigate, which is a major strength.

However, a full pass across the backend, frontend, Electron lifecycle, model indexer, and packaging reveals several **high-priority security, reliability, and performance issues**:

1. **Security / privacy**: The Express server binds to all network interfaces (`0.0.0.0` / `::`) with no Origin/Host/CSRF check; the Hugging Face bearer token is passed on the `aria2c` command line (visible via `ps aux`) and is sent to arbitrary non-Hugging Face URLs in General File Downloader jobs; Electron README link clicks bypass `shell.openExternal`.
2. **Reliability / lifecycle**: Closing the window on macOS shuts down Express while keeping Electron alive (breaking Dock reactivation); quitting Electron or killing the server orphans running `aria2c` downloads; non-auth download errors trigger an unthrottled infinite retry loop; rapid Pause → Resume causes a state race.
3. **Performance**: `GET /api/health` runs synchronous `spawnSync` (`which aria2c` + `aria2c --version`) every 2 seconds on the event loop; `GET /api/jobs` performs N+1 DB queries plus synchronous `fs.statSync` on every completed file every 2 seconds; `aria2c` stdout/stderr buffers grow unboundedly; `aria2c` runs single-connection by default (`-x 1`).
4. **Model Indexer correctness**: Re-scanning wipes user-toggled `ignored` flags; `domainFromDiffusers` misclassifies most full Diffusers pipelines (SD/SDXL/Flux) as `vae`; README lookup for top-level files scans across the entire models root; large GGUF headers (>16 MB) silently discard all parsed metadata.
5. **Testing & maintainability**: Only ~15 unit tests cover a narrow subset of helpers, with zero automated coverage for `DownloadQueue`, `db.js`, `hf.js`, `paths.js`, `policy.js`, `modelIndexer.js`, or HTTP API routes; an obsolete root `main.js` and unused `DOWNLOAD_ROOT` setting remain in the repo.

Findings below are grouped by domain and prioritized as **Critical**, **High**, **Medium**, or **Low**.

---

## 1. Security & Privacy

### [Critical] 1.1 Express server binds to all network interfaces without authentication or Origin checks
- **Location:** `server.js:529`, `server.js:196-515`
- **Issue:** `app.listen(port, ...)` omits the bind host (`'127.0.0.1'`). In Node.js, omitting the host listens on `::` / `0.0.0.0`, exposing the unauthenticated API to every device on the local network. Endpoints allow writing downloaded files to arbitrary filesystem paths (`POST /api/jobs`), scanning arbitrary directories (`PUT /api/settings/model-roots`, `POST /api/models/scan`), reading local `README.md` files (`GET /api/models/:id/readme`), invoking system package managers (`POST /api/system/aria2/install`), and clearing/replacing the HF token.
- **Additionally (CSRF / DNS rebinding):** Even on localhost, `POST /api/models/scan` and `POST /api/system/aria2/install` do not require a JSON body, meaning any website open in the user's browser can trigger them via a CORS-simple `POST` against `http://localhost:3021`.
- **Recommendation:**
  - Bind explicitly to `'127.0.0.1'` (`app.listen(port, '127.0.0.1', ...)`), with optional opt-in `HOST` env override only if explicitly documented.
  - Add middleware validating `Host` (`localhost` / `127.0.0.1`) and rejecting cross-origin `Origin` headers (or require a custom header / per-launch session token injected via Electron preload).

### [High] 1.2 Hugging Face token is leaked in `aria2c` command-line arguments (`argv`)
- **Location:** `aria2.js:126-128`
- **Issue:** `--header=Authorization: Bearer ${token}` is passed directly as a CLI argument to `aria2c`. Any local process, `ps aux`, Activity Monitor, or `/proc/<pid>/cmdline` inspection exposes the plaintext token for the entire duration of a download.
- **Recommendation:** Pass sensitive headers via `aria2c`'s stdin input mode (`-i -` with `header=Authorization: Bearer ...` written to child stdin, then closing stdin) or a temporary `0600` config file removed immediately after startup, so the token never appears in `argv`.

### [High] 1.3 Hugging Face token is sent to arbitrary third-party URLs
- **Location:** `aria2.js:126-128`, `queue.js:158-165`
- **Issue:** `runAria2` attaches the stored HF token to every download whenever a token is configured, regardless of whether the job is `hf_repo` or `url_list`. Downloading from any non-Hugging Face URL leaks the user's HF Bearer token to that third-party server.
- **Recommendation:** Restrict HF `Authorization` header injection strictly to verified Hugging Face hosts (`huggingface.co` and `*.huggingface.co`, HTTPS only).

### [High] 1.4 Electron README link clicks open inside Electron instead of system browser, without scheme validation
- **Location:** `public/app.js:763-772`, `electron/main.js:18-48`
- **Issue:** Clicking a link in the rendered model `README.md` calls `window.open(url, '_blank')`. Because `electron/main.js` defines neither `setWindowOpenHandler` nor `will-navigate`, Electron opens a new Electron `BrowserWindow` instead of the OS default browser (contradicting `CHANGELOG.md` 1.3.2), and does not restrict URL protocols to `http:` / `https:`. Additionally, rendered markdown `<img>` tags can trigger unintended external requests or local-network probes.
- **Recommendation:**
  - In `electron/main.js`, add `mainWindow.webContents.setWindowOpenHandler(({ url }) => ...)` that validates `https:`/`http:` and delegates to `shell.openExternal(url)`, returning `{ action: 'deny' }`.
  - Add a `will-navigate` listener blocking navigation away from the local server origin.
  - Validate `http:`/`https:` schemes in `public/app.js` before calling `window.open`, and consider stripping remote images or adding a strict Content-Security-Policy header.

### [Medium] 1.5 Hugging Face token is stored in plaintext in SQLite
- **Location:** `settings.js:132-139`, `db.js:41-45`
- **Issue:** `hfToken` is saved as unencrypted JSON in `app.db` with default file permissions.
- **Recommendation:** In Electron mode, encrypt the stored token using Electron's `safeStorage.encryptString` / `decryptString` (backed by macOS Keychain, Windows DPAPI, or Linux libsecret), falling back gracefully in standalone Node mode with `0600` file permissions on `app.db`.

### [Medium] 1.6 URL protocol validation and `aria2c` option terminator missing
- **Location:** `aria2.js:130`, `paths.js:44-56`, `hf.js:94-103`
- **Issue:**
  - `filenameFromUrl` validates syntax via `new URL(url)` but does not restrict the protocol to `http:` / `https:` (allowing `ftp:`, `file:`, etc.).
  - `buildAria2Args` appends `file.url` without a preceding `--` option terminator.
  - `fetchRepoFiles` only checks `repoId.includes('/')`, without enforcing `owner/repo` two-segment format or rejecting `?`, `#`, or `..` before building the HF API URL.
- **Recommendation:** Enforce `protocol === 'http:' || protocol === 'https:'` on manual URLs, add `'--'` before `file.url` in `buildAria2Args`, and validate `repoId` with a strict `^[^/\s?#]+/[^/\s?#]+$` pattern in `hf.js`.

---

## 2. Bugs & Reliability Issues

### [High] 2.1 Closing the Electron window on macOS kills the backend server and breaks Dock reactivation
- **Location:** `electron/main.js:92-108`
- **Issue:** On macOS (`process.platform === 'darwin'`), `window-all-closed` closes `serverHandle.server` while keeping the Electron app running. Clicking the Dock icon triggers `activate`, which checks `serverHandle?.server?.listening` — now `false` — so no window can ever be reopened until the app is fully quit.
- **Recommendation:** On macOS, keep the Express server running across `window-all-closed`, and close the server in `before-quit` instead.

### [High] 2.2 Quitting the app or stopping the server orphans running `aria2c` child processes
- **Location:** `electron/main.js:92-101`, `server.js:518-550`, `queue.js`
- **Issue:** Neither Electron (`before-quit` / `will-quit`) nor `server.js` (`SIGINT` / `SIGTERM`) terminates `queue.active.child` or closes SQLite cleanly. Closing the app while a download is active leaves `aria2c` running detached in the background, holding open files and network bandwidth (and potentially racing with a newly launched instance writing to the same file).
- **Recommendation:** Add a `queue.shutdown()` method that sends `SIGTERM` (and escalates to `SIGKILL` after a short grace timeout) to `this.active.child`, marks the interrupted file/job cleanly, closes the HTTP server, and closes `db`. Hook it into Electron's `before-quit` and Node's `SIGINT`/`SIGTERM`.

### [High] 2.3 Unthrottled infinite retry loop on persistent non-auth download failures
- **Location:** `queue.js:250-265`, `aria2.js:70-99`
- **Issue:** When `aria2c` exits non-zero for any reason other than HTTP 401/403 (e.g., 404 Not Found, disk full `ENOSPC`, unwritable external volume, bad TLS certificate, or missing `aria2c` binary), `classifyDownloadFailure` returns `nonRetryable: false`. `queue.js` immediately sets the file back to `queued` and calls `setImmediate(() => this.pump())` with **no delay and no attempt limit**. Since `aria2c` already handles transient retries internally (`--max-tries=0 --retry-wait=10`), an immediate non-zero exit is usually terminal or persistent, causing a tight loop that hammers CPU, disk, and SQLite.
- **Recommendation:**
  - Classify additional terminal `aria2c` exit codes (e.g., 404/410, exit code 3 resource not found, exit code 9 insufficient disk space, exit code 16/18 file/dir creation failure, `childError: true`) as non-retryable or capped.
  - Add exponential backoff (e.g., 5s → 15s → 60s) and a configurable max retry limit before transitioning the file and job to `failed`.

### [High] 2.4 Pause → immediate Resume race condition
- **Location:** `queue.js:40-77, 194-202`
- **Issue:** When `pauseJob(id)` runs, it sets `this.active.reason = 'paused'` and sends `SIGTERM` to `aria2c`. If the user clicks Resume before `aria2c` finishes closing, `startJob(id)` hits `if (this.active && this.active.jobId === nextJobId)` and sets job status back to `'running'` **without clearing `this.active.reason`** (and while the child is already dying). Moments later, `promise.then` observes `active.reason === 'paused'` and overwrites the job back to `paused`.
- **Recommendation:** Track pending intent cleanly (e.g., clear `this.active.reason` to `'restart'` / `'resume'` if the child is already being terminated, and re-pump on `close` instead of returning early).

### [High] 2.5 Auto-restart and speed-limit changes can unexpectedly switch to a different queued job
- **Location:** `queue.js:116-123, 178-183, 224-243`
- **Issue:** When `auto_restart` or `speed_limit_changed` restarts the active file, `queue.js` re-queues the file and calls `setImmediate(() => this.pump())`, which calls `findNextRunnableJob()` (`ORDER BY id ASC LIMIT 1`). Because `this.preferredJobId` is not set to `job.id`, if another queued job has a lower ID, the queue silently jumps away from the active job to the older job.
- **Recommendation:** Set `this.preferredJobId = job.id` before calling `setImmediate(() => this.pump())` on `auto_restart`, `speed_limit_changed`, and same-job file continuation.

### [Medium] 2.6 Stalled `DL:0B` speed displays stale phantom speed in the UI
- **Location:** `queue.js:161-167`
- **Issue:** `speedBps: progress.speedBps || this.progress.speedBps || 0` treats `0` as falsy, so when `aria2c` prints `DL:0B` during a stall, `this.progress.speedBps` retains the previous non-zero speed while `updatedAt` keeps refreshing every second — making a stalled download look like it is still transferring at full speed.
- **Recommendation:** Use `Number.isFinite(progress.speedBps) ? progress.speedBps : this.progress.speedBps || 0`.

### [Medium] 2.7 `aria2c` stdout and stderr strings grow unboundedly over long downloads
- **Location:** `aria2.js:154-166`
- **Issue:** `stdout += text.slice(-4000)` and `stderr += ...slice(-4000)` slice only the latest chunk and append forever, leaking memory continuously during multi-hour downloads with `--summary-interval=1`.
- **Recommendation:** Cap the total buffer: `stdout = (stdout + text).slice(-4000)` and `stderr = (stderr + masked).slice(-4000)`.

### [Medium] 2.8 `modelIndexer`: Re-scanning resets user-ignored models
- **Location:** `db.js:314-315`, `modelIndexer.js:613`
- **Issue:** `upsertModel` executes `ignored = excluded.ignored` unconditionally. During `Scan now`, `item.ignored` is only `true` for auto-ignored filename patterns (`mmproj`, `imatrix`), so every manually ignored model is silently un-ignored on the next scan.
- **Recommendation:** Separate `auto_ignored` vs `user_ignored`, or preserve `ignored = CASE WHEN excluded.ignored = 1 THEN 1 ELSE model_index.ignored END` on conflict.

### [Medium] 2.9 `modelIndexer`: `domainFromDiffusers` misclassifies full Diffusers pipelines as `vae`
- **Location:** `modelIndexer.js:369-378`
- **Issue:** `domainFromDiffusers` checks `if (componentKeys.includes('vae')) return 'vae';` before checking for full image pipeline components (`unet`, `transformer`, `scheduler`, `text_encoder`). Because almost every Stable Diffusion, SDXL, and Flux Diffusers folder includes a `vae` key in `model_index.json`, nearly all Diffusers image models are misclassified as `vae`.
- **Recommendation:** Check for full pipeline indicators (`unet`, `transformer`, `scheduler`, `pipeline` in `_class_name`) and return `'image'` (or `'video'` via `isVideoName`) before falling back to standalone `vae`/`lora`/`controlnet` checks.

### [Medium] 2.10 `modelIndexer`: README lookup for top-level files scans the entire models root
- **Location:** `server.js:290-335`
- **Issue:** When a `.gguf` or `.safetensors` file sits directly inside `rootDir` (e.g., `/Models/foo.gguf`), `path.relative(rootDir, containerDir)` is `''`, causing `searchDir` to become `rootDir` itself. `findReadme` then recursively searches up to depth 4 across the entire models root and returns an unrelated model's `README.md`.
- **Recommendation:** Only search `containerDir` directly (depth 0) when `containerDir === rootDir`, and cap recursion strictly to the specific model's subdirectory.

### [Medium] 2.11 `modelIndexer`: Large GGUF headers (>16 MB) discard all metadata
- **Location:** `modelIndexer.js:285-314`
- **Issue:** `readGgufMetadata` reads at most 16 MB and catches any `metadata exceeds read buffer` exception by returning `{}`. Models with large tokenizer vocabularies (which are often stored mid-header) exceed 16 MB and lose earlier-parsed fields (`general.name`, `general.architecture`, `context_length`, etc.). Additionally, `readGgufValue` loops up to `length` on GGUF arrays (`type === 9`) without a sanity cap, and discards `uint64`/`int64`/`float64` values (types 10–12).
- **Recommendation:** Return the partially accumulated `metadata` object if the buffer limit is reached during iteration; enforce a sensible max array length when skipping/reading; decode `float64`/`int64`/`uint64` scalar fields; and consider streaming/chunked reads for large headers.

### [Low] 2.12 `system.js` caches `aria2BinaryCache` permanently and diverges from `checkAria2()`
- **Location:** `system.js:36-64`
- **Issue:** `getAria2Binary()` caches the resolved path for process lifetime, whereas `checkAria2()` re-resolves every call. If `aria2c` is moved/uninstalled while the app is running, `getAria2Binary()` returns a stale path.
- **Recommendation:** Verify `fs.existsSync(aria2BinaryCache)` before returning the cached path, and share a timed/invalidatable cache between `getAria2Binary()` and `checkAria2()`.

### [Low] 2.13 `public/app.js` table sort treats `null` / empty strings as numeric `0`
- **Location:** `public/app.js:244-249`
- **Issue:** `Number(null)` and `Number('')` evaluate to `0` (`Number.isFinite(0) === true`), which can cause inconsistent sort ordering when mixing empty values with numeric columns.
- **Recommendation:** Explicitly treat `null`, `undefined`, and `''` as missing values and sort them consistently to the bottom regardless of sort direction.

### [Low] 2.14 Dead root `main.js` file and unused `DOWNLOAD_ROOT` config
- **Location:** `main.js`, `.env.example:2`, `README.md:99-112`
- **Issue:** Root `main.js` is an outdated duplicate of `electron/main.js` (missing `saveTextFile` and referencing `require('../server')` which would fail if invoked from root). `DOWNLOAD_ROOT` is documented in `.env.example` and `README.md` but is not read anywhere in the code.
- **Recommendation:** Remove root `main.js` and remove or implement `DOWNLOAD_ROOT` (e.g., as a default suggestion for General File Downloader or fallback Models root).

---

## 3. Performance & Scalability

### [High] 3.1 `GET /api/health` spawns `which` + `aria2c --version` synchronously every 2 seconds
- **Location:** `public/app.js:972, 1390`, `server.js:204`, `system.js:46-64`
- **Issue:** The frontend polls `/api/health` every 2 seconds. Every request executes `spawnSync('which', ['aria2c'])` and `spawnSync(foundPath, ['--version'])`, spawning ~3,600 synchronous child processes per hour and blocking the Express event loop on every poll.
- **Recommendation:** Cache `checkAria2()` in memory (re-checking only on startup, on `/api/system/aria2/install`, or when explicitly requested via `/api/system/aria2?refresh=1`).

### [High] 3.2 N+1 DB queries + synchronous `fs.statSync` per completed file on every 2-second poll
- **Location:** `server.js:68-76, 338-340`
- **Issue:** `GET /api/jobs` calls `listJobs()` (which already joins/aggregates `files`), then loops over every job calling `listFiles(job.id)` AND `fs.statSync()` on every completed file on disk. With many completed model shards on an external or sleeping USB drive, this executes hundreds of blocking syscalls every 2 seconds.
- **Recommendation:**
  - Fix any legacy corrupted file sizes once during startup migration (or on file completion) instead of re-statting every completed file on every poll.
  - Rely on the aggregated columns already computed by `listJobs()` instead of calling `listFiles(job.id)` for every job row.

### [Medium] 3.3 Single-connection `aria2c` defaults limit Hugging Face download throughput
- **Location:** `aria2.js:101-133`
- **Issue:** `buildAria2Args` does not pass `-x` (`--max-connection-per-server`) or `-s` (`--split`), so `aria2c` defaults to 1 connection per server. For large multi-GB GGUF/SafeTensors files over high-latency links to Hugging Face/CloudFront, single-stream TCP frequently caps speeds well below available bandwidth.
- **Recommendation:** Expose a configurable "Connections per file" setting (e.g., default `4`, range `1–16`, mapped to `-x N -s N --min-split-size=4M`), noting that `--file-allocation=none` pairs well with multi-connection downloads on ExFAT/APFS/ext4.

### [Medium] 3.4 Unnecessary full-table scan and double query in `GET /api/models`
- **Location:** `server.js:250-258`, `db.js:244-275`
- **Issue:** `GET /api/models` executes `listModels(filters)` and then `listModels({}).length`, deserializing every row (including full `metadata_json`) twice per request.
- **Recommendation:** Add a dedicated `countModels()` query (`SELECT COUNT(*) AS count FROM model_index WHERE ignored = 0`) and omit `metadata_json` from the list query (return it only on `GET /api/models/:id`).

### [Medium] 3.5 Missing SQLite indexes and `busy_timeout`
- **Location:** `db.js:8-66`
- **Issue:** No indexes exist on `files(job_id)`, `files(job_id, status)`, `jobs(status)`, or `model_index(ignored, domain, format)`. `busy_timeout` is also not configured.
- **Recommendation:** Add indexes on `files(job_id, status)`, `jobs(status)`, and `model_index(ignored, domain, format)`, and set `db.pragma('busy_timeout = 5000')`.

### [Medium] 3.6 Polling continues when hidden/idle and can overlap slow requests
- **Location:** `public/app.js:970-998, 1390-1395`
- **Issue:** `setInterval(refresh, 2000)` fires even when the tab/window is hidden (`document.hidden`), does not guard against overlapping in-flight fetches, and polls `/api/health` on every tick. Additionally, `modelDomainEl` and `modelFormatEl` bind both `input` and `change` listeners (`public/app.js:1089-1099`), firing duplicate `GET /api/models` requests on every change.
- **Recommendation:** Switch to a self-scheduling `setTimeout` loop with an in-flight guard, slow down or pause polling when `document.hidden`, poll `/api/health` only on startup/reconnect, and remove the duplicate `input` listener on `<select>` elements. Consider Server-Sent Events (SSE) for live download progress instead of 2-second polling.

### [Medium] 3.7 Synchronous filesystem I/O during Model Indexer scans
- **Location:** `modelIndexer.js:36-49, 285-336, 380-399`
- **Issue:** `directorySize`, `fs.readdirSync`, `readGgufMetadata` (up to 16 MB sync read), and `readSafeTensorsHeader` (up to 64 MB sync read) run synchronously on the main thread, causing UI/API stalls when scanning external USB drives or NAS mounts.
- **Recommendation:** Migrate scanner reads to `fs.promises` (`opendir`, `stat`, `open`/`read`), or run scans in a Node `worker_threads` worker so the Express API stays responsive.

---

## 4. UX & Frontend Improvements

### [Medium] 4.1 Full `innerHTML` re-render every 2 seconds disrupts text selection and keyboard focus
- **Location:** `public/app.js:385-415`
- **Issue:** `renderJobs` and `renderFiles` replace the entire `<tbody>` HTML every 2 seconds. Users cannot highlight/copy long error messages in the `Last error` column, and focused action buttons lose focus on every poll tick.
- **Recommendation:** Key rows by `job.id` / `file.id` and update changed cell values in place (or only re-render when serialized row state actually changed).

### [Medium] 4.2 Destructive job actions (`Delete` / `Cancel`) have no confirmation
- **Location:** `public/app.js:1322-1350`
- **Issue:** Clicking the trash icon immediately deletes a job and its file history without confirmation (even though `ignore-model` has a confirmation dialog).
- **Recommendation:** Prompt for confirmation (ideally via an in-app modal rather than `window.confirm()`) before deleting or cancelling active/incomplete jobs.

### [Medium] 4.3 Missing native folder picker and "Reveal in Finder / Explorer" actions
- **Location:** `electron/main.js`, `public/index.html`, `public/app.js`
- **Issue:** Users must manually type absolute paths for `Models root` and `Target dir`. There is also no shortcut to open a completed job's target folder or an indexed model's directory in Finder/Explorer.
- **Recommendation:** Expose an Electron-backed `/api/system/pick-directory` endpoint (via `dialog.showOpenDialog({ properties: ['openDirectory'] })`) with Browse buttons next to folder inputs, and an "Open folder" action (via `shell.showItemInFolder` / `shell.openPath`).

### [Medium] 4.4 No visibility into `aria2c` phases (connecting, allocating, retrying) or full error inspection
- **Location:** `aria2.js:31-52`, `public/app.js:401-415`
- **Issue:** When `aria2c` is connecting, waiting on retry backoff, or allocating, the UI only shows `downloading` with `-` speed and `0%`. Long multi-line error messages (such as Hugging Face gated repo instructions) are truncated to a single line in the `Last error` cell.
- **Recommendation:** Parse and expose sub-status (`connecting`, `downloading`, `retrying`, `allocating`) from `aria2c` output, and allow clicking an error cell to open a readable/copyable error detail modal.

### [Medium] 4.5 Accessibility and modal ergonomics gaps
- **Location:** `public/index.html`, `public/app.js:887, 1353-1380`
- **Issue:**
  - Modals lack `aria-labelledby`, focus management/trapping, and click-outside-to-close.
  - The model ignore/unignore button (`.model-ignore-btn`) has no `aria-label` on the `<button>` itself.
  - Sortable headers in `.models-table` are `<th>` elements without keyboard accessibility (`<button>` or `tabindex="0"` + `aria-sort`).
  - `hfForm` clears the loaded file preview silently on any `input` event (`public/app.js:1054-1057`), including typing in unrelated fields.
- **Recommendation:** Add `aria-label` / `aria-labelledby` / `aria-sort`, focus management for modals, backdrop click dismissal, and only invalidate HF preview when `repoId`, `repoType`, `revision`, `include`, or `exclude` actually changes.

### [Low] 4.6 Extra quality-of-life improvements worth considering
- **Per-job or global concurrency option**: Currently strictly 1 file at a time; optional concurrency (e.g., 1–3 files) can speed up repos with many small config/JSON files.
- **Hugging Face API fetch timeout & LFS size fallback**: Add `AbortSignal.timeout(30000)` in `hf.js:105` and fall back to `entry.lfs?.size` when `entry.size` is missing.
- **SHA-256 / LFS OID verification**: Hugging Face tree API includes `entry.lfs.oid` (SHA-256); storing it allows optional post-download integrity verification for multi-GB model files.
- **Disk space pre-check**: Before starting a job, check available disk space on `target_dir` (`fs.statfsSync`) against remaining job bytes and warn the user early if free space is insufficient.
- **Consistent binary vs decimal units**: `public/app.js` uses `1024`-based math with `KB/MB/GB` labels; consider labeling `KiB/MiB/GiB` (matching `aria2c`) or making unit style consistent.

---

## 5. Architecture, Database, Testing & Packaging

### [Medium] 5.1 Module-load side effects in `db.js` and lack of schema migration versioning
- **Location:** `db.js:5-72`
- **Issue:** Requiring `db.js` immediately creates directories and opens a singleton SQLite connection, complicating isolated tests and clean restarts. Schema changes rely on ad-hoc `try { ALTER TABLE ... } catch {}` blocks.
- **Recommendation:** Introduce a `PRAGMA user_version`-based migration sequence and an `initDb(dataDir)` factory (while keeping a default export wrapper if needed for backward compatibility).

### [Medium] 5.2 Error HTTP status codes collapse to `400`
- **Location:** `server.js:509-513`
- **Issue:** The Express error handler responds with `400` for every thrown error, masking `500` unexpected bugs, `502` upstream Hugging Face failures, and `503` missing system dependencies.
- **Recommendation:** Attach explicit `statusCode` properties to domain/validation errors and default unexpected errors to `500`.

### [Medium] 5.3 Test coverage and native ABI friction
- **Location:** `test/`, `package.json:9-15`
- **Issue:**
  - Only a handful of unit tests exist (`aria2.test.js`, `build-all.test.js`, `server-settings.test.js`, `settings.test.js`, `queue.test.js`). Critical modules (`db.js`, `hf.js`, `paths.js`, `policy.js`, `modelIndexer.js`, `DownloadQueue` state transitions, `parseAria2Progress`, `classifyDownloadFailure`, and Express API endpoints) have no automated tests.
  - `npm test` fails with `ERR_DLOPEN_FAILED` whenever `node_modules/better-sqlite3` was last rebuilt for Electron instead of the active Node runtime.
- **Recommendation:**
  - Add unit and integration tests for `paths.js`, `hf.js`, `policy.js`, `aria2.js` (`parseAria2Progress`, `classifyDownloadFailure`), `modelIndexer.js` (GGUF/SafeTensors/Diffusers/sharding/ignore persistence), `DownloadQueue` state transitions (pause/resume/switch/retry/auto-restart), and Express endpoints.
  - Add a CI workflow in `.github/workflows/` running `npm test` on PRs and pushes.
  - Document or handle `better-sqlite3` Node rebuild before running tests (e.g., a helpful error check or `test:rebuild` script).

### [Low] 5.4 Documentation drift
- **Location:** `README.md:214-240`, `features.md`
- **Issue:**
  - `README.md` API endpoint list omits `PUT /api/models/:id/toggle-ignored`, `GET /api/models/:id/readme`, and `POST /api/models/export-file`, and still documents unused `DOWNLOAD_ROOT`.
  - `features.md` omits Model Indexer, README viewer, model export, and max download speed limits, and still describes manual destination selection for HF repos.
- **Recommendation:** Sync `README.md` and `features.md` with current behavior.

### [Low] 5.5 Cross-platform packaging risk with native `better-sqlite3`
- **Location:** `scripts/build-all.js`, `package.json`
- **Issue:** `npm run dist:all` builds Windows x64, Linux x64, and Linux ARM64 packages on macOS, relying on prebuilt `better-sqlite3` binaries matching Electron's exact ABI. If Electron is bumped before upstream prebuilds are published, cross-target packaging breaks or falls back unexpectedly.
- **Recommendation:** Keep native OS CI builds (like `ci/templates/build-linux-arm64.yml`, expanded to macOS, Windows, and Linux x64) as the authoritative release pipeline, using `dist:all` primarily for local smoke packaging.

---

## Suggested Remediation Roadmap

1. **Immediate (Security & Lifecycle):** Bind Express to `127.0.0.1` + add Origin/Host validation; remove HF token from `aria2c` `argv` and restrict it to `huggingface.co` URLs; fix macOS `window-all-closed` server shutdown and kill `aria2c` cleanly on app quit; route Electron README links through `shell.openExternal`.
2. **Next (Reliability & Performance):** Fix infinite retry loop (backoff + terminal exit codes + retry cap), Pause→Resume race, `DL:0B` stale speed, and unbounded `stdout`/`stderr`; cache `checkAria2()`; eliminate per-poll `fs.statSync` + N+1 `listFiles` in `GET /api/jobs`; add SQLite indexes.
3. **Then (Model Indexer & Throughput):** Preserve user-ignored models across scans; fix `domainFromDiffusers` (`vae` vs `image`); fix top-level README search scope; handle >16 MB GGUF headers gracefully; add configurable multi-connection `aria2c` (`-x`/`-s`).
4. **Ongoing (UX & Quality):** Incremental DOM updates instead of `innerHTML` polling wipes; native directory picker + reveal-in-folder; confirmation for Delete/Cancel; disk space pre-check; expanded test suite + CI workflow; remove dead `main.js` and sync docs.
