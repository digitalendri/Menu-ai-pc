const { app, BrowserWindow, WebContentsView, ipcMain, Menu, Tray, globalShortcut, nativeImage, dialog } = require("electron");
const path = require("path");
const { comboFromInput, toAccelerator } = require("./keys");

// Set folder data khusus
app.setPath("userData", path.join(app.getPath("appData"), "MenuAI-Custom-Profile"));

// Samarkan sebagai Chrome biasa (harus dipasang sebelum app ready)
const CHROME_VER = process.versions.chrome;
const CHROME_MAJOR = CHROME_VER.split(".")[0];
const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + CHROME_VER + " Safari/537.36";
app.userAgentFallback = CHROME_UA;
app.commandLine.appendSwitch("disable-blink-features", "AutomationControlled");

const ICON_PATH = path.join(__dirname, "icon.png");
const STEALTH_PRELOAD = path.join(__dirname, "stealth.js");
let win = null, tray = null, trayOk = false, quitting = false, updateReady = null;
let forwardCombos = new Set(), globalAccel = null;
const views = new Map();
let seq = 0;

// ---------- Deep Link Protocol ----------
if (process.defaultApp) {
  if (process.argv.length >= 2) app.setAsDefaultProtocolClient("menuai", process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient("menuai");
}

function handleDeepLink(url) {
  // (Opsional) olah token/balikan dari browser di sini
}
app.on("open-url", (event, url) => { event.preventDefault(); handleDeepLink(url); });

// ---------- Jendela Utama ----------
function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1200, height: 820, minWidth: 700, minHeight: 500,
    title: "Menu AI", autoHideMenuBar: true, icon: ICON_PATH,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile("index.html");
  win.on("close", (e) => { if (!quitting && trayOk) { e.preventDefault(); win.hide(); } });
  win.on("session-end", () => { quitting = true; });
  win.on("closed", () => { win = null; views.clear(); });
}

function showWindow() { if (!win) createWindow(); else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } }
function toggleWindow() { if (win && win.isVisible() && win.isFocused()) win.hide(); else showWindow(); }
function quit() { quitting = true; app.quit(); }
function sendToUI(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }

// ---------- Webview ----------
const box = (a) => ({ x: Math.round(a.x), y: Math.round(a.y), width: Math.max(1, Math.round(a.width)), height: Math.max(1, Math.round(a.height)) });
function partitionOf(title) { const m = /^menuai-profile:(.+)$/.exec(title || ""); return "persist:menuai_" + (m ? m[1] : (title || "shared")).replace(/[^A-Za-z0-9_]/g, "_"); }

// webPreferences untuk view akun DAN popup login (stealth.js jalan di main world)
function viewPrefs(title) {
  return { partition: partitionOf(title), contextIsolation: false, nodeIntegration: false, sandbox: false, preload: STEALTH_PRELOAD };
}

// Ganti header di level jaringan, sekali per session
const patchedSessions = new WeakSet();
function applyChromeHeaders(wc) {
  wc.setUserAgent(CHROME_UA);
  const ses = wc.session;
  if (patchedSessions.has(ses)) return;
  patchedSessions.add(ses);
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const h = details.requestHeaders;
    h["User-Agent"] = CHROME_UA;
    delete h["X-Requested-With"];
    h["Sec-CH-UA"] = `"Chromium";v="${CHROME_MAJOR}", "Google Chrome";v="${CHROME_MAJOR}", "Not-A.Brand";v="99"`;
    h["Sec-CH-UA-Mobile"] = "?0";
    h["Sec-CH-UA-Platform"] = '"Windows"';
    cb({ requestHeaders: h });
  });
}

// Berlaku untuk semua webContents baru, termasuk popup login Google
app.on("web-contents-created", (e, wc) => { applyChromeHeaders(wc); });

function openActualWebView(a) {
  const v = new WebContentsView({ webPreferences: viewPrefs(a.title) });
  const id = "v" + (++seq);
  views.set(id, v);
  v.setBounds(box(a));
  if (win) win.contentView.addChildView(v);

  // Popup (mis. jendela login Google) memakai partisi + penyamaran yang sama
  v.webContents.setWindowOpenHandler(() => ({
    action: "allow",
    overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: viewPrefs(a.title) },
  }));
  v.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat) return;
    const c = comboFromInput(input);
    if (c && forwardCombos.has(c)) { event.preventDefault(); sendToUI("key", c); }
  });
  v.webContents.loadURL(a.url).catch(() => {});
  return { id };
}

const ops = {
  // Semua situs, termasuk Google, dibuka di dalam app (bukan browser eksternal)
  openWebView(a) { return openActualWebView(a); },
  hide(a) { const v = views.get(a.id); if (v) v.setVisible(false); },
  show(a) { const v = views.get(a.id); if (v) v.setVisible(true); },
  close(a) { const v = views.get(a.id); if (!v) return; try { if (win) win.contentView.removeChildView(v); v.webContents.close(); } catch (e) {} views.delete(a.id); },
  reload(a) { const v = views.get(a.id); if (v) v.webContents.reload(); },
  updateDimensions(a) { const v = views.get(a.id); if (v) v.setBounds(box(a)); },
  executeScript(a) { const v = views.get(a.id); return v ? v.webContents.executeJavaScript(a.code).then(() => null) : null; },
};

ipcMain.handle("ib", (e, { m, a }) => { if (!ops[m]) throw new Error("Perintah tidak dikenal: " + m); return ops[m](a || {}); });
ipcMain.handle("keys", (e, a) => { forwardCombos = new Set((a && Array.isArray(a.combos) ? a.combos : []).filter((c) => typeof c === "string").slice(0, 200)); return true; });

function setGlobalKey(combo) {
  if (globalAccel) { try { globalShortcut.unregister(globalAccel); } catch (e) {} globalAccel = null; }
  if (!combo) return { ok: true, empty: true };
  const accel = toAccelerator(combo);
  if (!accel) return { ok: false, reason: "format" };
  try { if (!globalShortcut.register(accel, toggleWindow)) return { ok: false, reason: "dipakai" }; globalAccel = accel; return { ok: true }; } catch (e) { return { ok: false, reason: "format" }; }
}
ipcMain.handle("gkey", (e, a) => setGlobalKey(a && a.combo));

// ---------- Tray ----------
function refreshTray() {
  if (!tray) return;
  const items = [{ label: "Buka Menu AI", click: showWindow }];
  if (updateReady) items.push({ label: "Pasang pembaruan v" + updateReady + " dan mulai ulang", click: installUpdate }); else items.push({ label: "Periksa pembaruan", click: () => checkUpdates(true) });
  items.push({ type: "separator" }, { label: "Keluar", click: quit });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}
function createTray() { let img = nativeImage.createFromPath(ICON_PATH); if (!img.isEmpty()) img = img.resize({ width: 32, height: 32 }); tray = new Tray(img); tray.setToolTip("Menu AI"); tray.on("click", showWindow); trayOk = true; refreshTray(); }

// ---------- Auto update ----------
let autoUpdater = null, manualCheck = false;
function msg(options) { const parent = win && !win.isDestroyed() && win.isVisible() ? win : null; return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options); }
function installUpdate() { if (!autoUpdater) return; quitting = true; autoUpdater.quitAndInstall(true, true); }
function checkUpdates(manual) { if (!autoUpdater) { if (manual) msg({ type: "info", title: "Menu AI", message: "Pembaruan otomatis hanya aktif di aplikasi yang sudah dipasang." }); return; } manualCheck = !!manual; autoUpdater.checkForUpdates().catch(() => {}); }

function setupUpdater() {
  if (!app.isPackaged) return;
  try { autoUpdater = require("electron-updater").autoUpdater; } catch (e) { return; }
  autoUpdater.autoDownload = true; autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-available", (info) => { if (manualCheck) msg({ type: "info", title: "Menu AI", message: "Versi " + info.version + " ditemukan.", detail: "Sedang diunduh di latar belakang." }); manualCheck = false; });
  autoUpdater.on("download-progress", (p) => { if (win && !win.isDestroyed()) win.setTitle(`Mengunduh Update... ${Math.round(p.percent)}% (${(p.transferred / 1024 / 1024).toFixed(1)} MB / ${(p.total / 1024 / 1024).toFixed(1)} MB)`); });
  autoUpdater.on("update-not-available", () => { if (manualCheck) msg({ type: "info", title: "Menu AI", message: "Kamu sudah memakai versi terbaru (v" + app.getVersion() + ")." }); manualCheck = false; });
  autoUpdater.on("error", () => { if (manualCheck) msg({ type: "warning", title: "Menu AI", message: "Tidak bisa memeriksa pembaruan." }); manualCheck = false; });
  autoUpdater.on("update-downloaded", (info) => { updateReady = info.version; if (win && !win.isDestroyed()) win.setTitle("Menu AI"); refreshTray(); msg({ type: "question", title: "Menu AI", buttons: ["Perbarui sekarang", "Nanti"], defaultId: 0, cancelId: 1, message: "Versi " + info.version + " siap dipasang.", detail: "Aplikasi akan tertutup sebentar." }).then((r) => { if (r.response === 0) installUpdate(); }); });
  setTimeout(() => checkUpdates(false), 8000); setInterval(() => checkUpdates(false), 4 * 60 * 60 * 1000);
}

// ---------- Start ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (event, commandLine) => {
    showWindow();
    const url = commandLine[commandLine.length - 1];
    if (typeof url === "string" && url.startsWith("menuai://")) handleDeepLink(url);
  });
  app.whenReady().then(() => { createWindow(); try { createTray(); } catch (e) { tray = null; trayOk = false; } setupUpdater(); });
}
app.on("before-quit", () => { quitting = true; });
app.on("will-quit", () => { globalShortcut.unregisterAll(); });
app.on("window-all-closed", () => { if (quitting) app.quit(); });
