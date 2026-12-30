# Features

HF Downloader is a local download manager for Hugging Face repositories and any other files. The dashboard runs on your machine — no account, no cloud, no telemetry.

## Download from Hugging Face

- Download models, datasets, and spaces by repo ID.
- Choose a revision (branch or commit).
- Save local Hugging Face downloads under the configured Models root; SSH jobs save to the remote target directory you choose.
- Filter files with `include` and `exclude` patterns (for example `*.safetensors, *.json`).
- Preview the file list before downloading and select exactly the files you want.
- Use the preview to select all, select only the visible (filtered) files, or uncheck items.
- Preview README files from the model index or open the native folder picker when selecting a target directory.

## Download any file by URL

- Paste a list of URLs and download them all into one folder.
- Give the job a name to keep things organized.

## Download control

- Configure and test remote SSH hosts for Hugging Face and URL downloads.
- Run downloads in parallel across hosts, with 1–3 configurable concurrent files per host.
- Set a maximum download speed, connections per file, and the number of concurrent files per host.
- Start, pause, resume, cancel, and delete jobs.
- Resume continues from partial files — no re-downloading what you already have.
- If the app closes mid-download, your job stays paused and ready to resume.
- Before starting a local job, get a warning when known remaining bytes exceed free disk space.

## Live progress

- See downloaded bytes, total size, percentage, and current speed for active files.
- The jobs table shows each active download’s speed and remote host.
- A job detail view lists every file with its status, size, downloaded amount, transfer phase, and full error details.

## Model Indexer

- Configure one or more local model roots in Settings and scan them recursively.
- Index GGUF files, SafeTensors files, and Diffusers folders containing `model_index.json`.
- Group multi-part GGUF and SafeTensors shards into one model row with a combined size.
- View domain, format, architecture, creator, base/fine-tune hints, quantization, precision, and size, with sortable columns.
- Open a model README, ignore or restore individual models, open the native model folder, and export the model list to a text file.

## Smart auto-restart

- Automatically restart downloads that stall or slow down.
- Two rules: low-speed and average-drop, with `any` or `all` matching.
- Set limits on restarts per file and per job, plus a cooldown.
- Disabled by default — turn it on in Settings.

## Private by design

- Your Hugging Face token is stored locally. Trusted remote hosts receive it over SSH stdin for Hugging Face downloads.
- The token is never sent back to the browser or shown again after saving.
- No accounts, no sync, no cloud services, no tracking.

## Remembers your input

- The app saves what you typed in the forms, so a refresh keeps your repo, folder, and filters.
- A `Reset defaults` button restores the auto-restart settings.
- Settings persist the download policy, model roots, and Hugging Face token.

## Desktop app

- Available for Windows, macOS, and Linux.
- Linux builds come in `.deb` and `.AppImage` for both 64-bit (x64) and ARM (arm64) computers.
- Windows builds come as an installer or a portable executable.
- macOS builds come as a `.dmg`.
- If `aria2c` (the download engine) is missing, the app shows a one-click installer button when supported on your platform, or shows the command to run manually.
- Use the native folder picker for local targets and open job/model folders from the app.

## Easy to run

- Just install and open — no configuration required for normal use.
- Advanced options (port, download speed, connections, aria2 timeouts) are available for those who want them.
