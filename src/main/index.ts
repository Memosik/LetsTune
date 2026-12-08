import { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { registerIpc } from './ipc'
import { getSettings } from './store'
import { info, warn } from './logger'
import { stopEngine } from './engine'
import { relaunchElevated, isElevated } from './elevation'
import { checkForUpdates } from './update'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false

// Icons live in extraResources in packaged builds and in build/ in dev.
function resourcePath(name: string): string {
  return app.isPackaged ? join(process.resourcesPath, name) : join(__dirname, '../../build', name)
}

// Only one instance may own the engine; a second copy would share/tear down
// the same tunnel and cause the "drops" users see.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => { mainWindow?.show(); mainWindow?.focus() })
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 980,
    minHeight: 620,
    show: false,
    frame: false,
    backgroundColor: '#0b1020',
    title: 'LetsTune',
    icon: resourcePath('icon.ico'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    // Stay in tray only for autostart, --hidden, or the user's setting.
    const hiddenLaunch = process.argv.includes('--hidden') ||
      app.getLoginItemSettings().wasOpenedAsHidden === true ||
      getSettings().startMinimized
    if (hiddenLaunch) return
    mainWindow?.show()
    mainWindow?.focus()
  })
  mainWindow.on('close', e => {
    if (!quitting) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function createTray() {
  const image = nativeImage.createFromPath(resourcePath('tray.png'))
  tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image)
  tray.setToolTip('LetsTune')
  const menu = Menu.buildFromTemplate([
    { label: 'Открыть LetsTune', click: () => { mainWindow?.show(); mainWindow?.focus() } },
    { label: 'Скрыть', click: () => mainWindow?.hide() },
    { type: 'separator' },
    { label: 'О приложении', click: () => { mainWindow?.show(); mainWindow?.focus(); mainWindow?.webContents.send('event:navigate', 'about') } },
    { type: 'separator' },
    { label: 'Выход', click: () => { quitting = true; app.quit() } }
  ])
  tray.setContextMenu(menu)
  tray.on('double-click', () => { mainWindow?.show(); mainWindow?.focus() })
}

app.whenReady().then(async () => {
  if (!gotLock) return

  // Always ask for administrator rights before showing anything. If UAC is
  // declined, start anyway so the user sees a clear notice in the UI.
  if (process.platform === 'win32' && !process.argv.includes('--elevated')) {
    if (!(await isElevated())) {
      const started = await relaunchElevated()
      if (started) {
        quitting = true
        app.quit()
        return
      }
      warn('app', 'Права администратора не предоставлены')
    }
  }

  const settings = getSettings()
  if (settings.autoStart) {
    const exe = process.env['PORTABLE_EXECUTABLE_FILE'] || process.execPath
    app.setLoginItemSettings({ openAtLogin: true, path: exe, args: ['--hidden'] })
  } else {
    app.setLoginItemSettings({ openAtLogin: false })
  }
  createWindow()
  createTray()
  registerIpc(() => mainWindow?.hide())
  ipcMain.handle('app:is-elevated', () => isElevated())
  ipcMain.handle('app:relaunch-elevated', async () => {
    const started = await relaunchElevated()
    if (started) setTimeout(() => { quitting = true; app.quit() }, 600)
    return started
  })
  info('app', `LetsTune ${app.getVersion()} запущен`)

  // Always check updates at startup (silently unless one is available).
  mainWindow?.webContents.once('did-finish-load', () => { checkForUpdates(true).catch(() => {}) })
})

app.on('window-all-closed', () => {
  if (quitting) app.quit()
})

app.on('before-quit', async () => {
  quitting = true
  await stopEngine().catch((e: unknown) => warn('app', String(e)))
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
  else mainWindow?.show()
})
