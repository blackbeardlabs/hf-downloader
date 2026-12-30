# HF Downloader

Local Hugging Face repo and general file download manager. It uses Node.js, Express, SQLite, vanilla browser JavaScript, and the system `aria2c` binary.

The app runs locally on Linux, macOS, and Windows. There is no account system, cloud sync, telemetry, or external backend service.

## Screenshots

### Dashboard

<img src="img/3.png" alt="HF Downloader dashboard with Hugging Face and general file forms" width="100%">

### Jobs and File Progress

<img src="img/2.png" alt="HF Downloader jobs table and file progress detail" width="100%">

### Download Settings

<img src="img/1.png" alt="HF Downloader download settings modal" width="100%">

## Requirements

- Node.js 20 or newer
- npm
- `aria2c` on each machine that downloads files

Check Node.js:

```bash
node --version
```

## Install aria2

### Linux Mint / Ubuntu / Debian

```bash
sudo apt update
sudo apt install aria2
```

### macOS

With Homebrew:

```bash
brew install aria2
```

### Windows

With winget:

```powershell
winget install aria2.aria2
```

Or install aria2 manually and make sure `aria2c.exe` is available in `PATH`.

If `aria2c` is missing, the app still opens and shows a system dependency panel. Use `Install aria2` to let the app run the platform installer when supported:

- macOS: `brew install aria2`
- Windows: `winget install aria2.aria2`
- Debian/Ubuntu/Linux Mint: `apt-get` via `pkexec` when available

If the platform installer is unavailable, the app shows the manual command to run.

## Install App

Linux/macOS:

```bash
npm install
cp .env.example .env
npm start
```

Windows PowerShell:

```powershell
npm install
Copy-Item .env.example .env
npm start
```

`npm start` rebuilds the native SQLite dependency for the current Node.js runtime before starting the web server.

Open:

```txt
http://localhost:3021
```

The server listens only on `127.0.0.1` and rejects requests with a non-local `Host` header or a cross-origin `Origin` header, so the API is not exposed to other devices on your network.

## Tests

Run the test suite:

```bash
npm test
```

`better-sqlite3` is native. If tests fail with `ERR_DLOPEN_FAILED` after an Electron build or Node.js runtime change, rebuild it for the active Node.js version and rerun:

```bash
npm run test:rebuild
```

A GitHub Actions CI workflow template is available at `ci/templates/ci.yml` to run this test command on pushes and pull requests; copy it into `.github/workflows/` when pushing with workflow permission.

## Environment

Edit `.env`:

```env
PORT=3021
LOWEST_SPEED_LIMIT=50K
ARIA2_TIMEOUT=60
ARIA2_RETRY_WAIT=10
ARIA2_RETRY_BACKOFF_MS=5000
ARIA2_RETRY_MAX_BACKOFF_MS=60000
```

Failed downloads keep retrying indefinitely. Retry delays start at `ARIA2_RETRY_BACKOFF_MS` and double up to `ARIA2_RETRY_MAX_BACKOFF_MS`.

`HF_DOWNLOADER_DATA_DIR` sets the directory used for the SQLite database (`app.db`). It defaults to a `data` folder next to the server. The Electron desktop app stores it under `userData/data` automatically, so release users do not need to set it.

## Hugging Face Token

For private or gated repos, enter the token in the `Hugging Face API Token` box on the dashboard and click `Save token`.

The token is stored locally in the app SQLite database. When running in the Electron desktop app, it is encrypted at rest with Electron `safeStorage` (OS keychain/credential store) when available; legacy plaintext tokens are migrated automatically. In standalone Node mode the token remains in SQLite, and `app.db` plus its WAL/SHM files are restricted to owner-only `0600` permissions. The backend uses it for Hugging Face API calls and `aria2c` Authorization headers. The token value is never returned by API responses; the UI only receives whether a token exists.

For source-code development, `HF_TOKEN` in `.env` is still supported as a fallback, but release users should not need to edit `.env`.

## Hugging Face Repo Download

For local downloads, set `Models root` in Settings before importing Hugging Face repos. The first folder in that list is also used as the Hugging Face download root. Repos are downloaded under `owner/repo-name` folders inside that root.

Example:

```txt
Models root: /home/you/Models
repoId: unsloth/MiniMax-M3-GGUF
download target: /home/you/Models/unsloth/MiniMax-M3-GGUF
```

Example model:

```txt
repoId: owner/model-name
repoType: model
revision: main
include: *.safetensors, *.json
exclude:
```

Example dataset:

```txt
repoId: owner/dataset-name
repoType: dataset
revision: main
include: *.parquet, *.json
exclude:
```

Use `Preview files` before importing when you want to choose files manually. The preview opens in a modal where you can filter, select all files, select only visible filtered files, or uncheck any file. `Import selected` creates a job only for the selected files. Include/exclude patterns are still available for quick filtering.

## General File Downloader

Use the General File Downloader form:

```txt
job name: manual-downloads
targetDir: /home/you/Downloads/manual
URLs:
https://example.com/file1.zip
https://example.com/file2.zip
```

Click `Create`, then `start`.

## Remote download hosts (SSH)

Each host downloads one file at a time. Different hosts can download in parallel, including **This machine**. Starting another job on the same host pauses the previous job. The speed cap applies separately to each active transfer.

1. Install the OpenSSH client on the machine running HF Downloader. Configure key-based login that works with `BatchMode=yes` without a password prompt. Load passphrase-protected keys into an SSH agent first.
2. On the remote host, provide a POSIX shell, `aria2c` in the non-interactive SSH session's `PATH`, a writable `/tmp` for temporary pidfiles, and write access to the destination.
3. In **Settings → Remote hosts (SSH)**, enter a name such as `Lab`, host `compute.example.org`, port `22`, and user `alex`. Leave User blank for the default SSH username. Optionally enter a local key file path such as `/home/alex/.ssh/id_ed25519`. Choose **Save host**, then **Test** to check the remote aria2 version.
4. Choose **Lab** under **Target host** in either download form. Enter the full remote folder, for example `/srv/models/owner/repo`, then create and start the job. Remote Hugging Face imports use that folder directly and preserve repository subfolders. The local Models root does not apply.

Only the key path is saved. Never paste the private key. SSH uses `StrictHostKeyChecking=accept-new`, which accepts an unknown host key on first use and rejects changed keys. Verify the fingerprint independently and add it to `known_hosts` beforehand if you need to authenticate the first connection.

Use only hosts you trust. For eligible Hugging Face HTTPS URLs, the remote process receives the Authorization header and URL through SSH stdin. The token stays off the command line. Pausing or cancelling uses a second SSH connection to stop the remote process. If connectivity is lost, check the remote process before resuming.

The Model Indexer still scans local folders only. Remove jobs that reference a host before deleting it from Settings.

## Pause, Resume, Cancel, Delete

Each job downloads files sequentially. Pause sends `SIGTERM` to the active `aria2c` process. Resume starts the same file again with `aria2c -c`, so existing partial files are reused.

If the server restarts while a job is running, active files are moved back to `queued` and the job is marked `paused`. Press `resume` to continue from the partial files.

`cancel` stops a job and leaves its row in the database with `cancelled` status. `delete` removes the job row and its file rows from SQLite, but it does not delete downloaded files from disk.

## Job Detail

Click a job name to open its detail panel. It lists every file in the job with status (`queued`, `downloading`, `paused`, `completed`), size, downloaded bytes, and live speed for the active file. Active file rows show the current `aria2c` phase (`connecting`, `allocating`, `downloading`, or `retrying`), and clicking a file's last error opens the full copyable message. The active job's speed is also shown in the jobs table.

## Speed and Auto Restart

The dashboard shows downloaded bytes and current speed. Active progress is read from aria2 progress output, not from filesystem file size, because some filesystems may preallocate or expose sparse files at their final size before all bytes are downloaded.

Set `Maximum download speed` in the dashboard `Settings` modal to cap the active download. Use `0` for unlimited, or enter a value such as `500K`, `10M`, or `1G`. Changing the limit resumes the active partial file immediately with the new cap.

Set `Connections per file` in the same modal to split each file across 1–16 connections per host. The default is 4, mapped to `aria2c -x N -s N --min-split-size=4M`. The value is read when a file starts or restarts.

Set `Concurrent files per host` to download 1–3 files at once on each host (default 1). Before starting a local job, the app checks free space in the target folder and asks for confirmation if the known remaining bytes exceed available space.

Auto restart can be configured from the dashboard `Settings` modal. It supports:

- low-speed rule
- average-drop rule
- `any/all` rule matching
- restart limits per file/job
- cooldown seconds

Auto restart is disabled by default.

The dashboard `Settings` modal also manages the Hugging Face token and includes `Reset defaults` to restore the auto-restart configuration. The download forms persist their last values in the browser, so a refresh keeps your previously typed repo, target dir, and patterns.

## Model Indexer

Use the `Models` button to open the local model index. Configure model roots in `Settings` under `Model Indexer`, one directory per line, for example:

```txt
/home/you/Models
```

The first folder is used as the default Hugging Face download root, and all listed folders are scanned by the Model Indexer. Click `Scan now` in the Models modal to recursively scan those roots. The scan status and progress bar show discovery and indexing progress while large model folders are being processed. The indexer detects:

- `.gguf` files
- `.safetensors` files
- Diffusers folders containing `model_index.json`

The model table shows domain, format, architecture, creator, base/fine-tune hints, quantization, precision, and size. Click a model table header to sort by that column. Hover over a model name to see its local path. Metadata is read from GGUF headers, SafeTensors headers, Diffusers configs, and filename/folder-name heuristics. Multi-part GGUF and SafeTensors shards such as `00001-of-00009` are grouped into one model row with a combined size. Some fields are best-effort because many local model files do not store creator, base model, or fine-tune information explicitly.

## API Endpoints

Both `POST /api/jobs` and `POST /api/hf/import` accept an optional numeric `host_id` from `GET /api/hosts`. Omitting it selects this machine.

```txt
GET    /api/health
GET    /api/hosts
POST   /api/hosts
PUT    /api/hosts/:id
DELETE /api/hosts/:id
POST   /api/hosts/:id/test
GET    /api/system/aria2
POST   /api/system/aria2/install
POST   /api/system/pick-directory
GET    /api/settings/hf-token
PUT    /api/settings/hf-token
DELETE /api/settings/hf-token
GET    /api/settings/download-policy
PUT    /api/settings/download-policy
GET    /api/settings/model-roots
PUT    /api/settings/model-roots
GET    /api/models
GET    /api/models/:id
GET    /api/models/:id/readme
PUT    /api/models/:id/toggle-ignored
POST   /api/models/:id/open-folder
POST   /api/models/export-file
POST   /api/models/scan
GET    /api/models/scan/status
GET    /api/jobs
GET    /api/jobs/:id
POST   /api/jobs
POST   /api/jobs/:id/open-folder
POST   /api/hf/files
POST   /api/hf/import
PUT    /api/jobs/:id/start
PUT    /api/jobs/:id/pause
PUT    /api/jobs/:id/resume
PUT    /api/jobs/:id/cancel
DELETE /api/jobs/:id
GET    /api/jobs/:id/files
GET    /api/jobs/:id/disk-space
```

`GET /api/system/aria2` returns the cached detection result; add `?refresh=1` to re-run `aria2c` detection after installing it manually.

`POST /api/system/pick-directory`, `POST /api/models/:id/open-folder`, and `POST /api/jobs/:id/open-folder` use Electron's native dialog and shell APIs. In standalone Node mode they return `501`.

## Electron Desktop App

Electron support is included. The Electron main process starts the local Express server on an available localhost port, opens a BrowserWindow, and shuts the server down when the app exits.

Run the desktop app during development:

```bash
npm run electron
```

Build an individual release target:

```bash
npm run dist:mac      # macOS .dmg
npm run dist:win      # Windows x64 .exe installer + portable
npm run dist:linux    # Linux x64 .deb + .AppImage
npm run dist:linux:arm64 # Linux ARM64 .deb + .AppImage
```

For local smoke packaging on macOS, build every configured release target at once:

```bash
npm run dist:all
```

The all-target build runs macOS, Windows x64, Linux x64, and Linux ARM64 sequentially. It clears the previously generated `better-sqlite3` build before each target so Electron Builder cannot reuse a same-architecture binary from another operating system. After each target it checks that the packaged native module matches the intended operating system and CPU architecture. The command stops immediately if a build or native-module check fails, then restores the local Node.js native module so normal development commands continue to work. Treat `dist:all` as local smoke packaging only; native OS CI builds are the authoritative release pipeline.

Configured targets:

- Windows: `.exe` installer and portable executable (x64)
- Linux: `.deb` and `.AppImage` (x64, ARM64 via `dist:linux:arm64`)
- macOS: `.dmg`

Native OS release workflow templates are available as disabled files in `ci/templates/`:

- `ci/templates/build-macos.yml` — macOS `.dmg` on a macOS runner
- `ci/templates/build-windows.yml` — Windows x64 installer and portable executable on a Windows runner
- `ci/templates/build-linux.yml` — Linux x64 `.deb` and `.AppImage` on an Ubuntu x64 runner
- `ci/templates/build-linux-arm64.yml` — Linux ARM64 `.deb` and `.AppImage` on an Ubuntu 24.04 ARM64 runner

Copy the relevant templates into `.github/workflows/` only when the repository credential has permission to modify workflows. These workflows are the authoritative release pipeline: each runs the test suite, rebuilds `better-sqlite3` natively for the target OS, validates packaged native-module architecture and artifacts, smoke-tests Electron startup on that platform, and uploads the packages. The Debian package is recommended on Ubuntu and Debian systems, including NVIDIA DGX Spark. The AppImage uses a static runtime and does not require FUSE 2; on systems that restrict unprivileged user namespaces, its launcher applies Electron's compatibility fallback automatically.

Packaging notes:

- Packaging with electron-builder requires Node.js 22.12 or newer; running the app from source continues to support Node.js 20 or newer.
- `aria2c` must either be bundled per platform or detected as a system dependency.
- Current implementation detects system `aria2c`; bundling platform-specific `aria2c` binaries can be added later for a smoother release.
- `better-sqlite3` is native. `npm start` rebuilds it for Node.js, while Electron packaging rebuilds it for each target. `npm run dist:all` deliberately packages targets sequentially and validates the native binary to prevent cross-platform rebuild races, but it is only a local macOS smoke-packaging convenience. Release artifacts should be built with the native OS workflow templates (`build-macos.yml`, `build-windows.yml`, `build-linux.yml`, and `build-linux-arm64.yml`), which build, validate, and smoke-test on their target operating systems.
- Packaged startup smoke checks run the Electron app with `HF_DOWNLOADER_SMOKE_TEST=1`; the app starts its local server, exits before opening a window, and uses a non-zero exit code on failure.
- macOS `.dmg` signing/notarization requires Apple Developer tooling for a polished public release.
- Windows signing is optional for testing but useful for reducing security warnings.

## Notes

- No CORS is used. The frontend is served by the same Express server.
- No TypeScript, bundler, frontend framework, account system, sync, cloud service, or telemetry is used.
- Physical downloaded files are not deleted when a job is cancelled or deleted from the UI.
- Each host runs one download at a time.
- Press `Esc` to close the file preview, Models, and Settings modals.
- Modals can be resized from the bottom-right corner. Modal sizes are remembered for the current browser session.
