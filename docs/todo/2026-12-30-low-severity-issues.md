# Low-Severity Issues Todo List

- **Date:** 2026-12-30
- **Source Review:** [2026-12-29-app-wide-review.md](../review/2026-12-29-app-wide-review.md)
- **Scope:** All `Low` severity findings from the 2026-12-29 app-wide review.

---

## Bugs & Reliability Issues

- [x] **[Low] Handle stale `aria2c` binary cache entries** *(Review 2.12)*
  - **Files:** `system.js`
  - **Tasks:**
    - Verify the cached binary path still exists before returning it from `getAria2Binary()`; clear and re-resolve the cache when the binary was moved or removed.
    - Keep `getAria2Binary()` and `checkAria2()` cache invalidation aligned (refresh already clears both caches; add stale-file fallback and consider timed refresh).
    - Add a test covering a cached `aria2c` path that disappears at runtime.

- [x] **[Low] Sort missing table values consistently** *(Review 2.13)*
  - **Files:** `public/app.js`
  - **Tasks:**
    - Update `compareValues()` so `null`, `undefined`, and empty strings are treated as missing values instead of numeric `0`.
    - Keep missing values at the bottom for both ascending and descending sorts.
    - Add coverage for numeric and textual model-table columns containing mixed empty values.

- [x] **[Low] Remove the dead root `main.js` and unused `DOWNLOAD_ROOT` setting** *(Review 2.14)*
  - **Files:** `main.js`, `.env.example`, `README.md`, `features.md`
  - **Tasks:**
    - Delete the obsolete root `main.js` duplicate; the packaged Electron entry is `electron/main.js`.
    - Remove `DOWNLOAD_ROOT` from `.env.example` and documentation unless it is implemented as a default suggestion for the General File Downloader or as a fallback Models root.
    - Verify no code or documentation references `DOWNLOAD_ROOT` after removal.

---

## UX & Frontend Improvements

- [x] **[Low] Add optional quality-of-life download improvements** *(Review 4.6)*
  - **Files:** `hf.js`, `queue.js`, `server.js`, `settings.js`, `public/app.js`
  - **Tasks:**
    - Add optional per-host file concurrency (beyond the existing one-active-file-per-host behavior), with a safe default and documented range.
    - Add `AbortSignal.timeout(30000)` to the Hugging Face API fetch and fall back to `entry.lfs?.size` when `entry.size` is missing.
    - Store LFS `oid` SHA-256 values and consider optional post-download integrity verification.
    - Add a local disk-space pre-check before starting jobs and warn when free space is insufficient.
    - Standardize binary/decimal unit labels (`KiB`/`MiB`/`GiB` versus `KB`/`MB`/`GB`) to match the 1024-based math used in the UI.

---

## Architecture, Database, Testing & Packaging

- [x] **[Low] Sync README and `features.md` with current behavior** *(Review 5.4)*
  - **Files:** `README.md`, `features.md`
  - **Tasks:**
    - Add the missing API endpoints to the README list: `PUT /api/models/:id/toggle-ignored`, `GET /api/models/:id/readme`, and `POST /api/models/export-file`; audit the rest of the list against `server.js`.
    - Update `features.md` to cover the Model Indexer, README viewer, model export, maximum download speed and connections-per-file settings, and the current Hugging Face destination behavior (Models root for local jobs, explicit remote target directories for SSH jobs).
    - Remove outdated references to manual local destination selection for HF repositories.

- [ ] **[Low] Make native OS release builds authoritative for `better-sqlite3` packaging** *(Review 5.5)*
  - **Files:** `.github/workflows/`, `ci/templates/`, `scripts/build-all.js`, `README.md`, `package.json`
  - **Tasks:**
    - Expand native release workflows for macOS, Windows x64, Linux x64, and Linux ARM64 (using native runners or cross-OS matrices) with native `better-sqlite3` rebuilds and packaged-binary validation.
    - Treat those native OS CI builds as the authoritative release pipeline and document that `npm run dist:all` is for local smoke packaging only.
    - Ensure the release workflows also run the test suite and startup smoke checks for their target platform.
