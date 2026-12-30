# Changelog

All notable changes to HF Downloader will be tracked here.

## 1.9.2 - 2026-12-30

### Added

- Added native OS release workflow templates for macOS, Windows x64, Linux x64, and Linux ARM64 under `ci/templates/`; each runs the test suite, rebuilds `better-sqlite3` natively, validates packaged native-module architecture and artifacts, smoke-tests Electron startup, and uploads the packages.
- Added `scripts/validate-native-package.js`, `scripts/smoke-electron.js`, and a `HF_DOWNLOADER_SMOKE_TEST=1` Electron startup smoke mode.

### Changed

- Documented native OS release builds as the authoritative release pipeline and `npm run dist:all` as local macOS smoke packaging only.

## 1.9.1 - 2026-12-30

### Changed

- Updated README API endpoint documentation and `features.md` to cover the Model Indexer, README viewer, model export, download speed and concurrency controls, current Hugging Face destination behavior, disk-space warnings, and native folder actions.

## 1.9.0 - 2026-12-30

### Added

- Added a `Concurrent files per host` setting (default 1, range 1–3) to run multiple files at once per host.
- Added a local disk-space pre-check that warns before starting jobs when known remaining bytes exceed available space.
- Added a 30-second timeout to Hugging Face API requests, LFS size fallback when the tree entry size is missing, and storage of LFS SHA-256 OIDs on downloaded files.

### Changed

- Standardized displayed download sizes to `KiB`/`MiB`/`GiB` to match the 1024-based calculations.

## 1.8.7 - 2026-12-30

### Removed

- Removed the obsolete root `main.js` duplicate and the unused `DOWNLOAD_ROOT` setting from the example environment file and documentation.

## 1.8.6 - 2026-12-30

### Fixed

- Model table sorting now treats `null`, `undefined`, and blank strings as missing values and keeps them at the bottom in both ascending and descending order.

## 1.8.5 - 2026-12-30

### Fixed

- Cleared cached `aria2c` binary and detection status when the cached executable no longer exists, so moving or uninstalling `aria2c` while the app is running no longer leaves a stale path.

## 1.8.4 - 2026-12-30

### Changed

- Added a GitHub Actions CI workflow template (`ci/templates/ci.yml`), an `npm run test:rebuild` helper for `better-sqlite3` Node/Electron ABI mismatches, and broader test coverage for download policy, paths, Hugging Face helpers, the model indexer, aria2 progress parsing, and remaining server API endpoints.

## 1.8.3 - 2026-12-30

### Changed

- API errors now preserve meaningful HTTP status codes: validation errors return `400`, not-found domain errors `404`, scan conflicts `409`, upstream Hugging Face failures `502`, missing system dependencies `503`, and unexpected errors default to `500`.

## 1.8.2 - 2026-12-30

### Changed

- Added a `PRAGMA user_version`-based schema migration sequence and an `initDb(dataDir)` factory in `db.js`, while keeping the default module export compatible with existing callers.

## 1.8.1 - 2026-12-30

### Changed

- Improved accessibility: modals now expose labelled headings, trap and restore focus, and close on backdrop click; model sort headers are keyboard accessible with `aria-sort` state; model action buttons have labels; and the Hugging Face preview is only cleared when repository fields actually change.

## 1.8.0 - 2026-12-30

### Added

- Active file rows now show the current `aria2c` phase (`connecting`, `allocating`, `downloading`, or `retrying`), and clicking a file's last error opens a readable, copyable error-details modal.

## 1.7.0 - 2026-12-29

### Added

- Added native folder picker buttons for local download target directories and model roots, plus "Open folder" actions for local jobs and indexed models in the Electron desktop app.

## 1.6.6 - 2026-12-29

### Changed

- Deleting a job or cancelling an active/incomplete job now requires confirmation in an in-app modal.

## 1.6.5 - 2026-12-29

### Changed

- Polling now updates job and file table rows in place, changing only cells whose content changed, so text selection and keyboard focus survive routine refreshes.

## 1.6.4 - 2026-12-29

### Changed

- Model Indexer scans now use asynchronous filesystem reads (`fs.promises`) for directory traversal, file stats, Diffusers sizes, and GGUF/SafeTensors headers so scanning no longer blocks the Express event loop.

## 1.6.3 - 2026-12-29

### Changed

- Reworked dashboard polling to use self-scheduling timeouts with in-flight guards, pause while the tab is hidden, refresh `/api/health` only on startup or after reconnecting, and remove duplicate listeners on the model filter selects.

## 1.6.2 - 2026-12-29

### Changed

- Added SQLite indexes for file/job/model lookups and configured a 5-second `busy_timeout` to reduce query scans and transient lock failures.

## 1.6.1 - 2026-12-29

### Fixed

- Removed the duplicate model scan and oversized `metadata_json` payload from `GET /api/models`: list counts now use a dedicated `COUNT(*)` query and model metadata is returned only by the model detail endpoint.

## 1.6.0 - 2026-12-29

### Added

- Added a `Connections per file` setting (default 4, range 1–16) that splits each download across multiple `aria2c` connections using `-x N -s N --min-split-size=4M`, applied to local and remote hosts.

## 1.5.3 - 2026-12-29

### Changed

- Removed the application retry limit (`ARIA2_MAX_RETRIES`): failed downloads, including terminal errors and missing-binary failures, now stay queued and keep retrying indefinitely with the capped exponential backoff instead of failing the file or job.

## 1.5.2 - 2026-12-29

### Fixed

- Improved GGUF metadata parsing: metadata parsed before the 16 MB read-buffer limit is preserved, oversized metadata arrays are rejected, and `uint64`/`int64`/`float64` values are now decoded instead of discarded.

## 1.5.1 - 2026-12-29

### Fixed

- Fixed model README lookup for top-level model files so it only checks the model root directory and no longer scans unrelated model folders for a README.

## 1.5.0 - 2026-12-29

### Added

- Configure and test SSH hosts in Settings, then choose a local or remote destination for Hugging Face and URL jobs.
- Download in parallel across hosts with independent progress, pause, resume, retry and speed controls for one active file per host.

## 1.4.19 - 2026-12-29

### Fixed

- Fixed Diffusers pipeline detection so Stable Diffusion, SDXL, Flux, and other full pipelines are classified as image/video models instead of being misclassified as standalone `vae` folders.

## 1.4.18 - 2026-12-29

### Fixed

- Preserved manually ignored models across model rescans instead of resetting the ignore flag during indexing.

## 1.4.17 - 2026-12-29

### Fixed

- Capped the retained `aria2c` stdout/stderr tail buffers at 4,000 characters so long-running downloads no longer grow memory without bound.

## 1.4.16 - 2026-12-29

### Fixed

- Fixed stalled `aria2c` downloads showing a stale phantom speed: a `DL:0B` progress update now replaces the previous non-zero speed with 0 B/s.

## 1.4.15 - 2026-12-29

### Fixed

- Restricted general download URLs to `http:` and `https:` protocols and validated Hugging Face repo IDs with a strict `owner/repo-name` pattern before creating jobs, target directories, or API requests.

## 1.4.14 - 2026-12-29

### Fixed

- Encrypted the stored Hugging Face token with Electron `safeStorage` when available, automatically migrating legacy plaintext tokens, and restricted `app.db` plus its WAL/SHM files to owner-only `0600` permissions in standalone Node mode.

## 1.4.13 - 2026-12-29

### Fixed

- Repaired legacy corrupted completed file sizes once at server startup and switched job summaries to the existing SQL aggregate columns, removing the per-poll `listFiles` N+1 queries and synchronous `fs.statSync` calls from `GET /api/jobs`, job details, and the selected job's file list.

## 1.4.12 - 2026-12-29

### Fixed

- Cached `aria2c` detection in memory and refreshed it only at server startup, after an installer run, or when `/api/system/aria2?refresh=1` is requested, removing the synchronous `which` and `aria2c --version` subprocesses from the two-second `/api/health` polling loop.

## 1.4.11 - 2026-12-29

### Fixed

- Kept the active job in control after auto-restarts, speed-limit changes, retry scheduling, and file completion so older queued jobs can no longer take over the queue.

## 1.4.10 - 2026-12-29

### Fixed

- Fixed a pause/resume race where resuming a job before the exiting `aria2c` process closed would leave the job paused; resume now waits for the process to finish exiting and restarts the download.

## 1.4.9 - 2026-12-29

### Fixed

- Stopped persistent download failures from looping endlessly: terminal `aria2c` failures (HTTP 404/410, missing resource, disk/file/directory errors, and missing or unstartable `aria2c`) now fail the job immediately, while retryable failures use exponential backoff and a configurable retry limit (`ARIA2_MAX_RETRIES`, `ARIA2_RETRY_BACKOFF_MS`, `ARIA2_RETRY_MAX_BACKOFF_MS`).

## 1.4.8 - 2026-12-29

### Fixed

- Added graceful shutdown: active `aria2c` downloads now receive `SIGTERM` with a `SIGKILL` fallback, interrupted jobs are marked paused, and the HTTP server and SQLite connection are closed on Electron quit and on Node `SIGINT`/`SIGTERM`.

## 1.4.7 - 2026-12-29

### Fixed

- Kept the local server running on macOS after all windows are closed so clicking the Dock icon reopens the app, and moved server shutdown to application quit.

## 1.4.6 - 2026-12-29

### Fixed

- Opened README links from the Electron desktop app in the system browser, blocked in-window navigation away from the local server origin, and limited link opening to `http:`/`https:` URLs in both the Electron and web clients.

## 1.4.5 - 2026-12-29

### Fixed

- Restricted the Hugging Face authorization header to HTTPS URLs on `huggingface.co` and its subdomains, so General File Downloader jobs targeting third-party hosts no longer receive the stored HF token.

## 1.4.4 - 2026-12-29

### Fixed

- Passed the `aria2c` download URL, output filename, and Hugging Face authorization header through stdin input (`-i -`) instead of command-line arguments, so the HF token no longer appears in process listings such as `ps aux` or Activity Monitor.

## 1.4.3 - 2026-12-29

### Fixed

- Bound the local API server to `127.0.0.1` and added `Host`/`Origin` validation that rejects non-local hosts and cross-origin requests, preventing LAN exposure, CSRF, and DNS-rebinding attacks.

## 1.4.2 - 2026-12-29

### Fixed

- Disabled `aria2c` file preallocation (`--file-allocation=none`) so large downloads start transferring immediately on ExFAT and external drives instead of stalling while zero-filling the target file.
- Preserved exact known file sizes (such as sizes returned by the Hugging Face API) during downloads instead of overwriting them with `aria2c`'s coarse rounded totals (for example `33GiB`).

## 1.4.1 - 2026-10-05

### Fixed

- `npm run dist:all` now builds macOS, Windows x64, Linux x64, and Linux ARM64 releases sequentially, forces a clean native-module rebuild for every target, and verifies the packaged `better-sqlite3` binary after each build, preventing native modules from one platform leaking into another platform's package.

## 1.4.0 - 2026-10-05

### Added

- Added a persisted maximum download speed setting with K/M/G units and an unlimited option. Changing the limit resumes the active partial download with the new cap.

## 1.3.5 - 2026-10-05

### Added

- Added a reusable native Ubuntu 24.04 ARM64 GitHub Actions template with architecture checks and an Electron startup smoke test. It is stored outside `.github/workflows/` so repository-only credentials can push it without workflow permission.

### Changed

- Linux AppImages now use the static AppImage runtime, so ARM64 systems such as NVIDIA DGX Spark no longer need the legacy FUSE 2 library.
- Linux ARM64 release artifacts are built on a native ARM64 Linux runner to ensure `better-sqlite3` is packaged for the correct operating system and architecture.
- ARM64 artifact names now include `linux-arm64` for AppImages and `arm64` for Debian packages.

### Fixed

- Fixed Electron AppImage startup on Ubuntu 24.04 systems that restrict unprivileged user namespaces by using the runtime's automatic sandbox compatibility fallback.


## 1.3.4 - 2026-06-29

### Added

- Added ignore/unignore toggle icons for each model row — click to mark a model as ignored or restore it.
- Confirmation dialog before toggling a model's ignore status.
- README search now starts from the model's top-level folder (e.g., `glm5.2/`) instead of the file's parent directory.

### Changed

- Ignored models have non-clickable names and do not open the README viewer.
- Model count header is hidden when the "Show ignored files" filter is active.

## 1.3.3 - 2026-06-29

### Added

- Added `Show ignored files` checkbox in the Models modal to reveal filtered files (mmproj, imatrix) that are hidden by default.
- Ignored models are displayed with muted styling to distinguish them from regular models.


## 1.3.2 - 2026-06-29

### Added

- README links show the target URL on hover.
- Clicking a README link asks for confirmation before opening it in the default browser. The app never navigates to links internally.


## 1.3.1 - 2026-06-29

### Changed

- Minimum Node.js version is now 20 (required by marked@18).
- README content is rendered as sanitized markdown (headings, code blocks, tables, lists, images, etc.).
- DOMPurify is used to sanitize HTML output and prevent XSS from untrusted README content.


## 1.3.0 - 2026-06-29

### Added

- Clicking a model name in the Models modal opens a README viewer for the model's `README.md` if available.
- Shows a toast notification when a model has no `README.md`.
- Filtered `imatrix` files from model index scans, matching the existing `mmproj` filter.


## 1.2.0 - 2026-06-29

### Added

- Added a shared Models root setting for Hugging Face imports and Model Indexer scanning.
- Hugging Face repo imports now derive their target folder from the first Models root and repo ID, such as `Models/owner/repo-name`.

### Changed

- Hugging Face repo target directory is now shown as a read-only computed path in the import form.
- Hugging Face repo target directory now shows the Models root when the repo ID is empty and updates as soon as a partial repo ID is typed.
- The Hugging Face target placeholder is only shown when no Models root is configured.
- Removed the separate Hugging Face download root setting; the first Models root is used instead.
- General File Downloader target paths remain manually selected per job.

## 1.1.3 - 2026-06-28

### Fixed

- Detect Hugging Face gated/auth download failures and stop retrying them endlessly.
- Improved Hugging Face API error messages for authentication and gated repo access.

## 1.1.2 - 2026-06-25

### Added

- Added Models export flow with selectable rows and editable export text before saving.
- Added export formats for aligned TXT, CSV, and TSV.
- Added Electron native save dialog support for model list exports.

### Changed

- Model table sort indicators now use FontAwesome arrows and only appear on the active sorted column.
- Model export defaults to aligned plain text so column headers and values line up in monospaced editors.

### Fixed

- Fixed Settings modal resize handle placement after scrolling long modal content.
- Fixed modal action buttons so they stay attached to the bottom of the modal while the body content scrolls.

## 1.1.1 - 2026-06-25

### Bug fix

- Now, instead of using the entire JSON.stringify(config) field, only component keys (unet, vae, lora, etc.) and the folder name are used.

## 1.1.0 - 2026-06-25

### Added

- Added local Model Index modal inspired by LM Studio-style model lists.
- Added configurable model roots in Settings.
- Added recursive model scanner for GGUF files, SafeTensors files, and Diffusers folders.
- Added model metadata extraction for architecture, creator, base/fine-tune hints, quantization, precision, size, and local path.
- Added model search and domain/format filters.
- Added model index API endpoints and scan status polling.
- Grouped multi-part GGUF and SafeTensors shards into a single model row.
- Added model scan progress status and progress bar, with scanner yields to keep the app responsive during large scans.
- Added sortable columns in the Models modal.
- Added resizable modals with per-session size persistence.
- Improved creator inference for local model folders by preferring the parent of model container directories.

## 1.0.8 - 2026-06-24

### Fixed

- Fixed aria2 progress parsing so log timestamps like `06/24` are no longer treated as `6 B / 24 B` download progress.
- Fixed completed file display when old corrupted byte values were already stored in SQLite.
- Completed files now prefer the actual disk file size when finalizing progress.
- Prevented suspicious tiny parsed sizes from overwriting known Hugging Face file sizes.

## 1.0.6 - 2026-06-24

### Changed

- Starting or resuming a job now pauses the currently running job and switches priority to the selected job.
- Queue still runs with single-job concurrency, but the user's selected job now takes precedence.

## 1.0.5 - 2026-06-24

### Added

- Added toast notifications in the top-right corner for app errors, saved settings, token changes, job actions, and job completion/failure.
- Removed duplicate inline success/error messages so notifications are shown in one place.

## 1.0.4 - 2026-06-24

### Added

- Added FontAwesome icons for job action buttons.
- Added adjustable table columns for jobs and file detail tables.
- Added persisted column width preferences in browser local storage.
- Added screenshots to the README.

### Changed

- Kept job action buttons in a single row.
- Improved table layout stability so changing speed/ETA text does not resize nearby columns.

## 1.0.3 - 2026-06-24

### Added

- Added job-level and file-level progress bars.
- Added job-level and file-level ETA display based on current speed and known file sizes.
- Added total downloaded/total size display for jobs and files.

### Changed

- Reorganized job action buttons into primary lifecycle actions plus cancel/delete actions.

## 1.0.2 - 2026-06-23

### Added

- Added Electron packaging support for desktop builds.
- Added local Hugging Face token management from the UI.
- Added automatic aria2 detection and install helper flow.

### Changed

- Release users no longer need to edit `.env` for the Hugging Face token.

## 1.0.1 - 2026-06-23

### Added

- Added Hugging Face repo file preview modal with manual file selection.
- Added include/exclude filtering support before import.
- Added configurable auto-restart policies for low speed and average speed drop.
- Added separate cancel and delete actions.

## 1.0.0 - 2026-06-23

### Added

- Initial local downloader MVP.
- Node.js/Express backend with SQLite persistence.
- Vanilla HTML/CSS/JavaScript dashboard.
- Hugging Face repo import.
- General URL list downloads.
- Sequential aria2c download queue with pause/resume support.
- Local-only data model with no accounts, cloud sync, or telemetry.
