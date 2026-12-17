const { app, BrowserWindow, Menu, ipcMain, dialog, shell, net } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const fsSync = require('node:fs')
const crypto = require('node:crypto')
const git = require('./git')
const { isNewer } = require('./version')

if (require('electron-squirrel-startup')) app.quit() // atajos del instalador de Windows

let win = null

// ---------- Repos recientes ----------

const recentFile = () => path.join(app.getPath('userData'), 'recent.json')

async function loadRecent() {
    try {
        const list = JSON.parse(await fs.readFile(recentFile(), 'utf8'))
        return Array.isArray(list) ? list : []
    } catch {
        return []
    }
}

async function addRecent(repo) {
    const list = (await loadRecent()).filter((r) => r !== repo)
    list.unshift(repo)
    await fs.mkdir(path.dirname(recentFile()), { recursive: true })
    await fs.writeFile(recentFile(), JSON.stringify(list.slice(0, 15), null, 2))
    buildMenu()
}

async function removeRecent(repo) {
    const list = (await loadRecent()).filter((r) => r !== repo)
    await fs.writeFile(recentFile(), JSON.stringify(list, null, 2))
    buildMenu()
}

// ---------- Vigilar cambios en el repositorio abierto ----------

let watcher = null
let watchTimer = null

// Ignora lo que cambia constantemente sin afectar a lo que muestra la app.
function ignoredChange(rel) {
    if (!rel) return false
    const parts = rel.split(/[\\/]/)
    if (parts.includes('node_modules')) return true
    if (parts[0] === '.git') {
        if (parts[1] === 'objects' || parts[1] === 'logs' || rel.endsWith('.lock')) return true
        return false
    }
    return false
}

function watchRepo(repo) {
    if (watcher) { watcher.close(); watcher = null }
    if (!repo) return false
    try {
        watcher = fsSync.watch(repo, { recursive: true }, (_type, file) => {
            if (ignoredChange(file ? String(file) : '')) return
            clearTimeout(watchTimer)
            watchTimer = setTimeout(() => { if (win) win.webContents.send('repo-changed', repo) }, 400)
        })
        watcher.on('error', () => { if (watcher) watcher.close(); watcher = null })
        return true
    } catch {
        watcher = null
        return false
    }
}

// ---------- Avatares ----------

// Gravatar usa el MD5 del email; las direcciones noreply de GitHub llevan el id del usuario.
function avatarUrl(email) {
    const e = String(email || '').trim().toLowerCase()
    if (!e) return null
    const gh = /^(\d+)\+[^@]+@users\.noreply\.github\.com$/.exec(e)
    if (gh) return `https://avatars.githubusercontent.com/u/${gh[1]}?s=64`
    return `https://www.gravatar.com/avatar/${crypto.createHash('md5').update(e).digest('hex')}?s=64&d=404`
}

// ---------- Actualizaciones ----------

const RELEASES_API = 'https://api.github.com/repos/Vini-cio/GitWise/releases/latest'

async function checkUpdate() {
    const res = await net.fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'GitWise' } })
    if (res.status === 404) return { current: app.getVersion(), latest: null, newer: false }
    if (!res.ok) throw new Error(`GitHub respondió ${res.status}`)
    const rel = await res.json()
    const latest = String(rel.tag_name || '').replace(/^v/, '')
    return { current: app.getVersion(), latest, newer: isNewer(latest, app.getVersion()), url: rel.html_url, notes: rel.body || '' }
}

// ---------- Ventana ----------

function createWindow() {
    win = new BrowserWindow({
        width: 1400,
        height: 880,
        minWidth: 980,
        minHeight: 600,
        title: 'GitWise',
        backgroundColor: '#15171c',
        // En macOS la barra de pestañas hace de barra de título (con los semáforos integrados).
        ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } } : {}),
        icon: path.join(__dirname, 'assets', 'git.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    })
    win.loadFile(path.join(__dirname, 'views', 'index.html'))
    win.on('focus', () => win.webContents.send('window-focus'))
    win.on('closed', () => { win = null; watchRepo(null) })

    // Los enlaces externos se abren en el navegador, nunca dentro de la app.
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/.test(url)) shell.openExternal(url)
        return { action: 'deny' }
    })
}

const send = (action, payload) => {
    if (win) win.webContents.send('menu', action, payload)
}

async function buildMenu() {
    const recent = await loadRecent()
    const isMac = process.platform === 'darwin'
    const template = [
        ...(isMac ? [{ role: 'appMenu' }] : []),
        {
            label: 'Archivo',
            submenu: [
                { label: 'Nuevo repositorio…', accelerator: 'CmdOrCtrl+N', click: () => send('init') },
                { label: 'Clonar repositorio…', accelerator: 'CmdOrCtrl+Shift+C', click: () => send('clone') },
                { label: 'Abrir repositorio…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
                { label: 'Nuevo espacio de trabajo…', click: () => send('workspace-new') },
                {
                    label: 'Recientes',
                    submenu: recent.length
                        ? recent.map((r) => ({ label: r, click: () => send('open-path', r) }))
                        : [{ label: 'Sin repositorios recientes', enabled: false }],
                },
                { type: 'separator' },
                { label: 'Cerrar repositorio', accelerator: 'CmdOrCtrl+W', click: () => send('close') },
                { type: 'separator' },
                isMac ? { role: 'close', label: 'Cerrar ventana' } : { role: 'quit', label: 'Salir' },
            ],
        },
        { role: 'editMenu', label: 'Editar' },
        {
            label: 'Repositorio',
            submenu: [
                { label: 'Actualizar', accelerator: 'CmdOrCtrl+R', click: () => send('refresh') },
                { label: 'Deshacer última acción git', click: () => send('undo') },
                { label: 'Rehacer acción git', click: () => send('redo') },
                { type: 'separator' },
                { label: 'Fetch', accelerator: 'CmdOrCtrl+Shift+F', click: () => send('fetch') },
                { label: 'Pull', accelerator: 'CmdOrCtrl+Shift+L', click: () => send('pull') },
                { label: 'Push', accelerator: 'CmdOrCtrl+Shift+P', click: () => send('push') },
                { type: 'separator' },
                { label: 'Nueva rama…', accelerator: 'CmdOrCtrl+B', click: () => send('branch') },
                { label: 'Stash', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('stash') },
                { label: 'Pop stash', click: () => send('pop') },
                { type: 'separator' },
                { label: 'Añadir remoto…', click: () => send('add-remote') },
                { label: 'Pull requests de GitHub', click: () => send('prs') },
                { label: 'Actualizar submódulos', click: () => send('submodules-update') },
                { label: 'Nuevo worktree…', click: () => send('worktree-new') },
                { type: 'separator' },
                { label: 'Sincronizar (pull + push)', click: () => send('sync') },
                { label: 'Reflog (estados anteriores de HEAD)…', click: () => send('reflog') },
                { label: 'Comparar ramas o commits…', click: () => send('compare') },
                { label: 'Bisect: buscar el commit que introdujo un fallo…', click: () => send('bisect') },
                { label: 'Limpiar archivos sin seguimiento…', click: () => send('clean') },
                { label: 'Aplicar parche…', click: () => send('apply-patch') },
                { label: 'Gestionar remotos…', click: () => send('remotes') },
                { label: 'Publicar todos los tags', click: () => send('push-tags') },
                { label: 'Editar .gitignore', click: () => send('edit-gitignore') },
                { type: 'separator' },
                { label: 'Git LFS…', click: () => send('lfs') },
                { label: 'Perfil de git (nombre, email y firma)…', click: () => send('profile') },
                { label: 'Abrir en Finder / Explorador', click: () => send('reveal') },
                { label: 'Abrir terminal aquí', click: () => send('terminal') },
            ],
        },
        {
            label: 'Git Flow',
            submenu: [
                { label: 'Inicializar Git Flow…', click: () => send('flow-init') },
                { type: 'separator' },
                { label: 'Iniciar feature…', click: () => send('flow-start', 'feature') },
                { label: 'Iniciar release…', click: () => send('flow-start', 'release') },
                { label: 'Iniciar hotfix…', click: () => send('flow-start', 'hotfix') },
                { type: 'separator' },
                { label: 'Finalizar rama actual…', click: () => send('flow-finish') },
            ],
        },
        {
            label: 'Ver',
            submenu: [
                { label: 'Paleta de comandos…', accelerator: 'CmdOrCtrl+K', click: () => send('palette') },
                { label: 'Buscar commits', accelerator: 'CmdOrCtrl+F', click: () => send('search') },
                { label: 'Cambiar tema claro/oscuro', click: () => send('theme') },
                { label: 'Preferencias…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
                { label: 'Buscar archivo…', accelerator: 'CmdOrCtrl+P', click: () => send('find-file') },
                { label: 'Buscar actualizaciones…', click: () => send('check-update') },
                { type: 'separator' },
                { role: 'reload', label: 'Recargar interfaz', accelerator: 'CmdOrCtrl+Shift+R' },
                { role: 'toggleDevTools', label: 'Herramientas de desarrollo' },
                { type: 'separator' },
                { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
                { type: 'separator' },
                { role: 'togglefullscreen' },
            ],
        },
        { role: 'windowMenu', label: 'Ventana' },
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---------- IPC ----------

// Normaliza errores para que lleguen legibles al renderer.
function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
        try {
            return { ok: true, data: await fn(event, ...args) }
        } catch (e) {
            return { ok: false, error: e.message || String(e), code: e.code }
        }
    })
}

const progress = (event) => (line) => event.sender.send('git-progress', line)

function registerIpc() {
    // Sistema
    handle('app:recent', () => loadRecent())
    handle('app:remove-recent', (_e, repo) => removeRecent(repo))
    handle('app:git-version', () => git.version())
    handle('app:pick-folder', async (_e, opts = {}) => {
        const r = await dialog.showOpenDialog(win, {
            title: opts.title || 'Selecciona una carpeta',
            properties: ['openDirectory', 'createDirectory'],
        })
        return r.canceled ? null : r.filePaths[0]
    })
    handle('app:confirm', async (_e, { message, detail, ok = 'Aceptar', danger }) => {
        const r = await dialog.showMessageBox(win, {
            type: danger ? 'warning' : 'question',
            buttons: [ok, 'Cancelar'],
            defaultId: danger ? 1 : 0,
            cancelId: 1,
            message,
            detail,
        })
        return r.response === 0
    })
    handle('app:context-menu', (_e, items) => new Promise((resolve) => {
        let chosen = null
        const build = (list) => list.map((it) => {
            if (it.type === 'separator') return { type: 'separator' }
            if (it.submenu) return { label: it.label, submenu: build(it.submenu) }
            return { label: it.label, enabled: it.enabled !== false, click: () => { chosen = it.id } }
        })
        const menu = Menu.buildFromTemplate(build(items))
        menu.popup({ window: win, callback: () => setTimeout(() => resolve(chosen), 0) })
    }))
    handle('app:reveal', (_e, p) => shell.openPath(path.normalize(p)))
    handle('app:save-file', async (_e, { title, defaultPath, filters }) => {
        const r = await dialog.showSaveDialog(win, { title, defaultPath, filters })
        return r.canceled ? null : r.filePath
    })
    handle('app:pick-file', async (_e, { title, filters }) => {
        const r = await dialog.showOpenDialog(win, { title, filters, properties: ['openFile'] })
        return r.canceled ? null : r.filePaths[0]
    })
    handle('app:watch', (_e, repo) => watchRepo(repo))
    handle('app:avatar-urls', (_e, emails) => Object.fromEntries((emails || []).slice(0, 5000).map((e) => [e, avatarUrl(e)])))
    handle('app:check-update', () => checkUpdate())
    handle('app:version', () => app.getVersion())
    handle('app:open-external', (_e, url) => {
        if (/^https?:\/\//.test(url)) return shell.openExternal(url)
    })
    handle('app:terminal', async (_e, dir) => {
        const { spawn } = require('node:child_process')
        // Lanza un programa y resuelve true si arrancó, false si no existe.
        const tryLaunch = (cmd, args) => new Promise((resolve) => {
            const child = spawn(cmd, args, { cwd: dir, detached: true, stdio: 'ignore' })
            child.once('error', () => resolve(false))
            child.once('spawn', () => { child.unref(); resolve(true) })
        })
        const candidates = {
            darwin: [['open', ['-a', 'Terminal', dir]]],
            win32: [['wt.exe', ['-d', dir]], ['cmd.exe', ['/c', 'start', 'cmd.exe']]],
        }[process.platform] || [
            ['x-terminal-emulator', []], ['gnome-terminal', [`--working-directory=${dir}`]],
            ['konsole', ['--workdir', dir]], ['xfce4-terminal', [`--working-directory=${dir}`]], ['xterm', []],
        ]
        for (const [cmd, args] of candidates) {
            if (await tryLaunch(cmd, args)) return
        }
        throw new Error('No se encontró ninguna terminal instalada.')
    })

    // Abrir / crear / clonar
    handle('repo:open', async (_e, dir) => {
        const root = await git.repoRoot(dir).catch(() => {
            throw new Error(`"${dir}" no es un repositorio git.`)
        })
        await addRecent(root)
        return root
    })
    handle('repo:init', async (_e, { dir, branch, gitignore }) => {
        const root = await git.init(dir, { branch })
        await git.writeGitignore(root, gitignore)
        await addRecent(root)
        return root
    })
    handle('repo:clone', async (e, { url, parent }) => {
        const dest = await git.clone(url, parent, progress(e))
        await addRecent(dest)
        return dest
    })

    // Lectura
    handle('repo:snapshot', (_e, repo, opts) => git.snapshot(repo, opts))
    handle('repo:status', (_e, repo) => git.status(repo))
    handle('repo:head', (_e, repo) => git.headInfo(repo))
    handle('repo:commit-details', (_e, repo, hash) => git.commitDetails(repo, hash))
    handle('repo:diff', (_e, repo, opts) => git.diffFile(repo, opts))

    // Index y commits
    handle('repo:stage', (_e, repo, files) => git.stage(repo, files))
    handle('repo:stage-all', (_e, repo) => git.stageAll(repo))
    handle('repo:unstage', (_e, repo, files) => git.unstage(repo, files))
    handle('repo:unstage-all', (_e, repo) => git.unstageAll(repo))
    handle('repo:discard', (_e, repo, files) => git.discard(repo, files))
    handle('repo:apply-patch', (_e, repo, patch, opts) => git.applyPatch(repo, patch, opts))
    handle('repo:last-message', (_e, repo) => git.lastCommitMessage(repo))
    handle('repo:commit', (_e, repo, opts) => git.commit(repo, opts))

    // Ramas y demás
    handle('repo:checkout', (_e, repo, ref) => git.checkout(repo, ref))
    handle('repo:checkout-remote', (_e, repo, ref) => git.checkoutRemote(repo, ref))
    handle('repo:create-branch', (_e, repo, opts) => git.createBranch(repo, opts))
    handle('repo:delete-branch', (_e, repo, opts) => git.deleteBranch(repo, opts))
    handle('repo:delete-remote-branch', (_e, repo, ref) => git.deleteRemoteBranch(repo, ref))
    handle('repo:rename-branch', (_e, repo, opts) => git.renameBranch(repo, opts))
    handle('repo:merge', (_e, repo, opts) => git.merge(repo, opts))
    handle('repo:rebase', (_e, repo, ref) => git.rebase(repo, ref))
    handle('repo:abort', (_e, repo, op) => git.abortOp(repo, op))
    handle('repo:continue', (_e, repo, op) => git.continueOp(repo, op))
    handle('repo:cherry-pick', (_e, repo, hash) => git.cherryPick(repo, hash))
    handle('repo:revert', (_e, repo, hash) => git.revert(repo, hash))
    handle('repo:reset', (_e, repo, opts) => git.reset(repo, opts))
    handle('repo:create-tag', (_e, repo, opts) => git.createTag(repo, opts))
    handle('repo:delete-tag', (_e, repo, name) => git.deleteTag(repo, name))
    handle('repo:stash-save', (_e, repo, opts) => git.stashSave(repo, opts))
    handle('repo:stash-apply', (_e, repo, ref) => git.stashApply(repo, ref))
    handle('repo:stash-pop', (_e, repo, ref) => git.stashPop(repo, ref))
    handle('repo:stash-drop', (_e, repo, ref) => git.stashDrop(repo, ref))

    // Remotos
    handle('repo:fetch', (e, repo) => git.fetchAll(repo, progress(e)))
    handle('repo:pull', (e, repo, opts) => git.pull(repo, opts, progress(e)))
    handle('repo:push', (e, repo, opts) => git.push(repo, opts, progress(e)))
    handle('repo:add-remote', (_e, repo, opts) => git.addRemote(repo, opts))

    // Conflictos
    handle('repo:conflict-info', (_e, repo, file) => git.conflictInfo(repo, file))
    handle('repo:resolve-content', (_e, repo, file, content) => git.resolveWithContent(repo, file, content))
    handle('repo:resolve-side', (_e, repo, file, side) => git.resolveWithSide(repo, file, side))

    // Historial, blame y rebase interactivo
    handle('repo:file-log', (_e, repo, file) => git.fileLog(repo, file))
    handle('repo:blame', (_e, repo, file, rev) => git.blame(repo, file, rev))
    handle('repo:rebase-commits', (_e, repo, hash) => git.rebaseCommits(repo, hash))
    handle('repo:interactive-rebase', (_e, repo, opts) => git.interactiveRebase(repo, opts))

    // Deshacer / rehacer
    handle('repo:reset-keep', (_e, repo, hash) => git.resetKeep(repo, hash))
    handle('repo:reset-soft', (_e, repo, hash) => git.resetSoft(repo, hash))
    handle('repo:branch-at', (_e, repo, name, hash) => git.branchAt(repo, name, hash))
    handle('repo:force-delete-branch', (_e, repo, name) => git.forceDeleteBranch(repo, name))

    // Submódulos, perfil y GitHub
    handle('repo:submodules', (_e, repo) => git.submodules(repo))
    handle('repo:submodule-update', (e, repo) => git.submoduleUpdate(repo, progress(e)))
    handle('repo:get-profile', (_e, repo) => git.getProfile(repo))
    handle('repo:set-profile', (_e, repo, opts) => git.setProfile(repo, opts))
    handle('repo:summary', (_e, dir) => git.repoSummary(dir))
    handle('repo:pull-ff', (e, repo) => git.pullFfOnly(repo, progress(e)))
    handle('repo:worktrees', (_e, repo) => git.worktrees(repo))
    handle('repo:worktree-add', (_e, repo, opts) => git.worktreeAdd(repo, opts))
    handle('repo:worktree-remove', (_e, repo, dir, force) => git.worktreeRemove(repo, dir, force))
    handle('repo:worktree-prune', (_e, repo) => git.worktreePrune(repo))
    handle('repo:lfs-info', (_e, repo) => git.lfsInfo(repo))
    handle('repo:lfs-install', (_e, repo) => git.lfsInstall(repo))
    handle('repo:lfs-track', (_e, repo, pattern) => git.lfsTrack(repo, pattern))
    handle('repo:lfs-untrack', (_e, repo, pattern) => git.lfsUntrack(repo, pattern))
    handle('repo:lfs-pull', (e, repo) => git.lfsPull(repo, progress(e)))
    handle('repo:gh-status', (_e, repo) => git.ghAvailable(repo))
    handle('repo:gh-prs', (_e, repo) => git.ghPrList(repo))
    handle('repo:gh-pr-checkout', (_e, repo, n) => git.ghPrCheckout(repo, n))
    handle('repo:gh-pr-create', (_e, repo) => git.ghPrCreateWeb(repo))
    handle('repo:gh-repo-web', (_e, repo) => git.ghRepoView(repo))

    // Reflog, firma, bisect, .gitignore, comparar, parches, limpieza, remotos, exportar
    handle('repo:reflog', (_e, repo) => git.reflog(repo))
    handle('repo:get-signing', (_e, repo) => git.getSigning(repo))
    handle('repo:set-signing', (_e, repo, opts) => git.setSigning(repo, opts))
    handle('repo:signature', (_e, repo, hash) => git.signatureStatus(repo, hash))
    handle('repo:bisect-start', (_e, repo, opts) => git.bisectStart(repo, opts))
    handle('repo:bisect-mark', (_e, repo, opts) => git.bisectMark(repo, opts))
    handle('repo:bisect-reset', (_e, repo) => git.bisectReset(repo))
    handle('repo:ignore', (_e, repo, pattern) => git.ignorePattern(repo, pattern))
    handle('repo:untrack-ignore', (_e, repo, file) => git.untrackAndIgnore(repo, file))
    handle('repo:file-base64', (_e, repo, rev, file) => git.fileBase64(repo, rev, file))
    handle('repo:compare', (_e, repo, opts) => git.compareRefs(repo, opts))
    handle('repo:save-patch', (_e, repo, opts) => git.savePatch(repo, opts))
    handle('repo:apply-patch-file', (_e, repo, file, opts) => git.applyPatchFile(repo, file, opts))
    handle('repo:clean-preview', (_e, repo, opts) => git.cleanPreview(repo, opts))
    handle('repo:clean', (_e, repo, opts) => git.cleanFiles(repo, opts))
    handle('repo:rename-remote', (_e, repo, opts) => git.renameRemote(repo, opts))
    handle('repo:remove-remote', (_e, repo, name) => git.removeRemote(repo, name))
    handle('repo:set-remote-url', (_e, repo, opts) => git.setRemoteUrl(repo, opts))
    handle('repo:push-tag', (e, repo, opts) => git.pushTag(repo, opts, progress(e)))
    handle('repo:push-tags', (e, repo, remote) => git.pushAllTags(repo, remote, progress(e)))
    handle('repo:delete-remote-tag', (_e, repo, opts) => git.deleteRemoteTag(repo, opts))
    handle('repo:archive', (_e, repo, opts) => git.archive(repo, opts))
    handle('repo:list-files', (_e, repo) => git.listFiles(repo))
    handle('repo:forge', (_e, repo) => git.forgeInfo(repo))
    handle('repo:forge-prs', (_e, repo) => git.forgePrList(repo))
    handle('repo:forge-pr-checkout', (_e, repo, n) => git.forgePrCheckout(repo, n))
    handle('repo:forge-pr-url', (_e, repo, branch) => git.forgePrCreateUrl(repo, branch))
    handle('repo:read-text', async (_e, repo, file) => {
        try { return await fs.readFile(path.join(repo, file), 'utf8') } catch { return '' }
    })
    handle('repo:write-gitignore', async (_e, repo, content) => {
        await fs.writeFile(path.join(repo, '.gitignore'), content, 'utf8')
    })

    // Git flow
    handle('flow:config', (_e, repo) => git.flowConfig(repo))
    handle('flow:init', (_e, repo, cfg) => git.flowInit(repo, cfg))
    handle('flow:start', (_e, repo, opts) => git.flowStart(repo, opts))
    handle('flow:finish', (_e, repo, opts) => git.flowFinish(repo, opts))
}

app.whenReady().then(async () => {
    registerIpc()
    await buildMenu()
    createWindow()

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
})

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
})
