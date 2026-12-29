# Medium-Severity Issues Todo List

- **Date:** 2026-12-29
- **Source Review:** [2026-12-29-app-wide-review.md](../review/2026-12-29-app-wide-review.md)
- **Scope:** All `Medium` severity findings from the 2026-12-29 app-wide review.

---

## Security & Privacy

- [x] **[Medium] Encrypt the Hugging Face token at rest and restrict database permissions** *(Review 1.5)*
  - **Files:** `settings.js`, `db.js`, `electron/main.js`
  - **Tasks:**
    - In Electron mode, encrypt the stored token with `safeStorage.encryptString` / `decryptString` (macOS Keychain, Windows DPAPI, Linux libsecret), preserving the existing stored token via migration where possible.
    - In standalone Node mode, fall back gracefully and ensure `app.db` is created with `0600` permissions so the token is not readable by other local users.

- [x] **[Medium] Enforce URL protocol validation and strict Hugging Face repo IDs** *(Review 1.6)*
  - **Files:** `paths.js`, `hf.js`
  - **Tasks:**
    - Restrict manual download URLs in `filenameFromUrl()` to `http:` and `https:` protocols and reject `ftp:`, `file:`, and other schemes.
    - Validate `repoId` in `fetchRepoFiles()` with a strict `^[^/\s?#]+/[^/\s?#]+$` pattern to reject extra path segments, whitespace, `?`, `#`, and `..`.
    - **Note:** The `aria2c` argv option-terminator part of this finding is already resolved by passing the download URL through stdin (`-i -`) with newline validation.

---

## Bugs & Reliability Issues

- [x] **[Medium] Fix stale phantom speed when `aria2c` reports `DL:0B`** *(Review 2.6)*
  - **Files:** `queue.js`
  - **Tasks:**
    - Replace the truthy speed fallback with `Number.isFinite(progress.speedBps) ? progress.speedBps : this.progress.speedBps || 0` so `0 B/s` updates the displayed speed instead of refreshing the old value.
    - Add a unit test covering a stalled `DL:0B` progress update.

- [ ] **[Medium] Cap `aria2c` stdout and stderr buffers** *(Review 2.7)*
  - **Files:** `aria2.js`
  - **Tasks:**
    - Replace `stdout += text.slice(-4000)` and the stderr equivalent with total-length caps such as `(stdout + text).slice(-4000)` and `(stderr + masked).slice(-4000)`.
    - Add a test verifying long-running output cannot grow the buffers beyond the cap.

- [ ] **[Medium] Preserve user-ignored models across rescans** *(Review 2.8)*
  - **Files:** `db.js`, `modelIndexer.js`
  - **Tasks:**
    - Stop overwriting manual ignore choices during `upsertModel()`; separate auto-ignored and user-ignored state or preserve the existing flag with a conditional update (`CASE WHEN excluded.ignored = 1 THEN 1 ELSE model_index.ignored END`).
    - Add a test that marks a model ignored, rescans, and verifies the ignored flag persists.

- [ ] **[Medium] Fix Diffusers pipeline classification returning `vae`** *(Review 2.9)*
  - **Files:** `modelIndexer.js`
  - **Tasks:**
    - Check full pipeline indicators (`unet`, `transformer`, `scheduler`, or `pipeline` in `_class_name`) and return `image` or `video` before falling back to standalone `vae`/`lora`/`controlnet` checks in `domainFromDiffusers()`.
    - Add tests for SD/SDXL/Flux-style pipelines and standalone VAE folders.

- [ ] **[Medium] Restrict top-level file README lookup to the model location** *(Review 2.10)*
  - **Files:** `server.js`
  - **Tasks:**
    - When a model file sits directly inside the models root (`containerDir === rootDir`), search only that directory at depth 0 instead of recursively scanning the entire models root.
    - Cap README recursion strictly to the model's own container/subdirectory so an unrelated model's README is never returned.

- [ ] **[Medium] Preserve partial metadata for large GGUF headers** *(Review 2.11)*
  - **Files:** `modelIndexer.js`
  - **Tasks:**
    - Return the partially accumulated metadata object when the GGUF read buffer limit is reached instead of discarding everything.
    - Enforce a sane maximum array length in `readGgufValue()` when reading or skipping arrays.
    - Decode `float64`, `int64`, and `uint64` scalar values, and consider chunked/streaming reads for very large headers.

---

## Performance & Scalability

- [ ] **[Medium] Add configurable multi-connection `aria2c` downloads** *(Review 3.3)*
  - **Files:** `aria2.js`, `settings.js`, `queue.js`, `server.js`, `public/app.js`, `public/index.html`
  - **Tasks:**
    - Expose a configurable "Connections per file" setting (default `4`, range `1–16`) and map it to `-x N -s N --min-split-size=4M`.
    - Persist the setting, pass it through the queue to `buildAria2Args()`, and add validation and argument tests.

- [ ] **[Medium] Remove the full-table scan and double query in `GET /api/models`** *(Review 3.4)*
  - **Files:** `server.js`, `db.js`
  - **Tasks:**
    - Add a dedicated `countModels()`/`COUNT(*)` query instead of calling `listModels({}).length`.
    - Omit `metadata_json` from the list query and load it only for `GET /api/models/:id`.
    - Add tests verifying filtered counts and list/detail responses.

- [ ] **[Medium] Add SQLite indexes and `busy_timeout`** *(Review 3.5)*
  - **Files:** `db.js`
  - **Tasks:**
    - Add indexes on `files(job_id, status)`, `jobs(status)`, and `model_index(ignored, domain, format)`.
    - Set `db.pragma('busy_timeout = 5000')` to reduce transient lock failures.

- [ ] **[Medium] Make UI polling visibility-aware and non-overlapping** *(Review 3.6)*
  - **Files:** `public/app.js`
  - **Tasks:**
    - Replace `setInterval(refresh, 2000)` with a self-scheduling `setTimeout` loop guarded by an in-flight flag so slow requests cannot overlap.
    - Slow down or pause polling while `document.hidden` is true, and refresh `/api/health` only on startup or after reconnect.
    - Remove the duplicate `input` listeners on `<select>` elements (`modelDomainEl`, `modelFormatEl`) that currently fire alongside their `change` listeners.
    - Consider Server-Sent Events for live download progress instead of 2-second polling.

- [ ] **[Medium] Move Model Indexer filesystem I/O off the main thread** *(Review 3.7)*
  - **Files:** `modelIndexer.js`
  - **Tasks:**
    - Migrate synchronous scanner reads (`directorySize`, `readdirSync`, GGUF and SafeTensors header reads) to `fs.promises` (`opendir`, `stat`, `open`/`read`) or a `worker_threads` worker.
    - Keep the Express event loop responsive during scans of slow external or network volumes and add progress yielding where needed.

---

## UX & Frontend Improvements

- [ ] **[Medium] Stop replacing full job/file tables on every poll** *(Review 4.1)*
  - **Files:** `public/app.js`
  - **Tasks:**
    - Key rows by `job.id` / `file.id` and update changed cell values in place, or only re-render when the serialized row state actually changes so text selection and keyboard focus survive polling.

- [ ] **[Medium] Confirm destructive job actions** *(Review 4.2)*
  - **Files:** `public/app.js`, `public/index.html`
  - **Tasks:**
    - Prompt for confirmation before deleting a job or cancelling an active/incomplete job, ideally with an in-app modal rather than `window.confirm()`.

- [ ] **[Medium] Add native folder picker and "Open folder" actions** *(Review 4.3)*
  - **Files:** `electron/main.js`, `server.js`, `public/index.html`, `public/app.js`
  - **Tasks:**
    - Expose an Electron-backed directory picker endpoint (for example `/api/system/pick-directory` via `dialog.showOpenDialog({ properties: ['openDirectory'] })`) with Browse buttons next to folder inputs.
    - Add an "Open folder" action using `shell.showItemInFolder` / `shell.openPath` for completed jobs and indexed models.

- [ ] **[Medium] Expose `aria2c` phases and full error details** *(Review 4.4)*
  - **Files:** `aria2.js`, `queue.js`, `server.js`, `public/app.js`
  - **Tasks:**
    - Parse and expose sub-statuses such as `connecting`, `downloading`, `retrying`, and `allocating` from `aria2c` output instead of showing only `downloading`.
    - Allow opening a readable, copyable error-detail modal for multi-line errors instead of truncating them in the `Last error` cell.

- [ ] **[Medium] Improve accessibility and modal ergonomics** *(Review 4.5)*
  - **Files:** `public/index.html`, `public/app.js`
  - **Tasks:**
    - Add `aria-labelledby`, focus management/trapping, and click-outside dismissal to modals.
    - Add an `aria-label` to the model ignore/unignore button.
    - Make sortable table headers keyboard accessible (`<button>` or `tabindex="0"` with `aria-sort`).
    - Only invalidate the HF preview when `repoId`, `repoType`, `revision`, `include`, or `exclude` actually changes.

---

## Architecture, Database, Testing & Packaging

- [ ] **[Medium] Add schema migrations and a testable database initializer** *(Review 5.1)*
  - **Files:** `db.js`
  - **Tasks:**
    - Introduce a `PRAGMA user_version`-based migration sequence for schema changes instead of ad-hoc `ALTER TABLE` try/catch blocks.
    - Add an `initDb(dataDir)` factory while keeping a backward-compatible default export for existing callers, so tests can use isolated databases.

- [ ] **[Medium] Return accurate HTTP error status codes** *(Review 5.2)*
  - **Files:** `server.js`
  - **Tasks:**
    - Attach explicit `statusCode` values to validation/domain errors instead of collapsing every error to `400`.
    - Map unexpected errors to `500`, upstream Hugging Face failures to `502` where appropriate, and missing system dependencies to `503`.
    - Add tests for the error-handler status mapping.

- [ ] **[Medium] Close test coverage gaps and handle native ABI friction** *(Review 5.3)*
  - **Files:** `test/`, `package.json`, `.github/workflows/`
  - **Tasks:**
    - Add unit and integration tests for the remaining uncovered modules: `paths.js`, `hf.js`, `policy.js`, `parseAria2Progress`, `modelIndexer.js` (GGUF/SafeTensors/Diffusers/sharding/ignore persistence), and remaining Express endpoints.
    - Add a CI workflow that runs `npm test` on pull requests and pushes.
    - Document or handle rebuilding `better-sqlite3` for the active Node runtime before tests (for example a `test:rebuild` script or a helpful error check).
