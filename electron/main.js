const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, dialog, shell } = require('electron');
const { isAllowedExternalUrl, isSameOriginUrl } = require('./navigation');

let serverHandle = null;
let shutdownServerFn = null;
let mainWindow = null;
let logFile = null;
let quitShutdownStarted = false;
let quitReady = false;
const smokeTest = process.env.HF_DOWNLOADER_SMOKE_TEST === '1';

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  if (logFile) {
    try {
      fs.appendFileSync(logFile, line);
    } catch {}
  }
}

function openExternalUrl(url) {
  shell.openExternal(url).catch((error) => {
    log(`openExternal failed for ${url}: ${error.message}`);
  });
}

function createWindow(url) {
  const appOrigin = new URL(url).origin;
  log(`creating window for ${url}`);
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 680,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (isAllowedExternalUrl(targetUrl)) {
      openExternalUrl(targetUrl);
    } else {
      log(`blocked window open for unsupported URL: ${targetUrl}`);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (isSameOriginUrl(targetUrl, appOrigin)) return;
    event.preventDefault();
    log(`blocked navigation to ${targetUrl}`);
  });

  mainWindow.webContents.on('did-fail-load', (event, code, description, failedUrl) => {
    log(`did-fail-load code=${code} description=${description} url=${failedUrl}`);
    mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`
      <html>
        <body style="font-family: system-ui; padding: 24px;">
          <h2>HF Downloader failed to load</h2>
          <p>${description}</p>
          <p>${failedUrl}</p>
          <p>Check the Electron log file in the app data directory.</p>
        </body>
      </html>
    `)}`);
  });

  mainWindow.loadURL(url).catch((error) => {
    log(`loadURL error: ${error.message}`);
  });
}

async function start() {
  process.env.HF_DOWNLOADER_DATA_DIR = path.join(app.getPath('userData'), 'data');
  logFile = path.join(app.getPath('userData'), 'main.log');
  log('app starting');

  try {
    const { startServer, shutdownServer } = require('../server');
    shutdownServerFn = shutdownServer;
    serverHandle = startServer({
      port: 0,
      log: false,
      saveTextFile: async ({ text, suggestedName }) => {
        const result = await dialog.showSaveDialog(mainWindow, {
          title: 'Export Models',
          defaultPath: suggestedName || 'hf-downloader-models.txt',
          filters: [{ name: 'Text files', extensions: ['txt'] }]
        });
        if (result.canceled || !result.filePath) return { ok: false, canceled: true };
        await fs.promises.writeFile(result.filePath, text, 'utf8');
        return { ok: true, path: result.filePath };
      },
      pickDirectory: async ({ title, defaultPath } = {}) => {
        const result = await dialog.showOpenDialog(mainWindow, {
          title: title || 'Select folder',
          defaultPath: defaultPath || undefined,
          properties: ['openDirectory']
        });
        if (result.canceled || !result.filePaths?.length) return { canceled: true };
        return { path: result.filePaths[0] };
      },
      openFolder: async (targetPath) => {
        const stat = await fs.promises.stat(targetPath);
        if (stat.isDirectory()) {
          const error = await shell.openPath(targetPath);
          if (error) throw new Error(error);
          return;
        }
        shell.showItemInFolder(targetPath);
      }
    });
    log('server start requested');
  } catch (error) {
    log(`server start failed: ${error.stack || error.message}`);
    if (smokeTest) {
      console.error(`Electron smoke test failed: ${error.stack || error.message}`);
      app.exit(1);
      return;
    }
    dialog.showErrorBox('HF Downloader', error.message);
    app.quit();
    return;
  }

  const openWindow = () => {
    const address = serverHandle.server.address();
    log(`server listening on ${address.port}`);
    if (smokeTest) {
      log('smoke test passed');
      console.log('smoke test passed');
      app.quit();
      return;
    }
    createWindow(`http://127.0.0.1:${address.port}`);
  };

  if (serverHandle.server.listening) {
    openWindow();
  } else {
    serverHandle.server.once('listening', openWindow);
  }
}

app.whenReady().then(start);

app.on('window-all-closed', () => {
  log('window-all-closed');
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  log('before-quit');
  if (quitReady || !serverHandle) return;
  event.preventDefault();
  if (quitShutdownStarted) return;
  quitShutdownStarted = true;
  const handle = serverHandle;
  Promise.resolve(shutdownServerFn ? shutdownServerFn(handle) : undefined)
    .catch((error) => {
      log(`shutdown failed: ${error.stack || error.message}`);
    })
    .finally(() => {
      log('shutdown complete');
      quitReady = true;
      app.quit();
    });
});

app.on('activate', () => {
  if (smokeTest) return;
  if (BrowserWindow.getAllWindows().length === 0 && serverHandle?.server?.listening) {
    const address = serverHandle.server.address();
    createWindow(`http://127.0.0.1:${address.port}`);
  }
});
