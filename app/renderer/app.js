/* Lógica principal de la interfaz de GitWise. */
/* global gitwise */

const WIP = '__WIP__'

const S = {
    repo: null,
    snap: null,
    rows: [], // commits mostrados (con la fila WIP si hay cambios)
    layout: null,
    selected: WIP,
    details: null, // detalles del commit seleccionado
    center: 'graph', // graph | diff | history | conflict
    diff: null,
    diffMode: localStorage.getItem('diffMode') || 'inline',
    ignoreWs: localStorage.getItem('ignoreWs') === '1',
    lineSel: new Set(), // líneas elegidas en el diff ("hunk:línea")
    forge: null, // servicio del remoto (GitHub, GitLab…) y su CLI
    bisectCulprit: null,
    filter: '',
    search: '',
    limit: Prefs.get('limit', 1500),
    collapsed: JSON.parse(localStorage.getItem('collapsed') || '{}'),
    drafts: new Map(), // repo -> { summary, body, amend }
    selection: new Map(), // repo -> commit seleccionado
    prs: null,
    submodules: [],
    lfs: null,
    worktrees: [],
    refreshing: false,
}

const call = (ch, ...a) => gitwise.call(ch, ...a)
const short = (hash) => (hash || '').slice(0, 7)
const currentBranch = () => S.snap && S.snap.head.branch
const isMac = gitwise.platform === 'darwin'
const MOD = isMac ? '⌘' : 'Ctrl+'

function draft() {
    if (!S.drafts.has(S.repo)) S.drafts.set(S.repo, { summary: '', body: '', amend: false })
    return S.drafts.get(S.repo)
}

// ======================================================================
// Pestañas
// ======================================================================

const Tabs = {
    list: JSON.parse(localStorage.getItem('tabs') || '[]'),
    save() {
        localStorage.setItem('tabs', JSON.stringify(this.list))
        localStorage.setItem('activeTab', S.repo || '')
    },
}

function renderTabs() {
    const box = $('#tabs')
    box.innerHTML = ''
    $('#home-tab').classList.toggle('active', !S.repo)
    for (const repo of Tabs.list) {
        const name = repo.split(/[\\/]/).pop()
        const tab = h(`div.tab${repo === S.repo ? '.active' : ''}`, {
            title: repo,
            onclick: () => { if (repo !== S.repo) openRepo(repo) },
            onauxclick: (e) => { if (e.button === 1) closeTab(repo) },
        },
        h('span.tab-ico', { html: iconSvg('branch', 13) }),
        h('span.tab-name', { text: name }),
        h('button.tab-close', { html: iconSvg('x', 12), title: 'Cerrar pestaña', onclick: (e) => { e.stopPropagation(); closeTab(repo) } }))
        box.append(tab)
    }
}

function closeTab(repo) {
    const idx = Tabs.list.indexOf(repo)
    if (idx === -1) return
    Tabs.list.splice(idx, 1)
    Tabs.save()
    if (repo === S.repo) {
        const next = Tabs.list[idx] || Tabs.list[idx - 1]
        if (next) openRepo(next)
        else showWelcome()
    } else {
        renderTabs()
    }
}

// ======================================================================
// Bienvenida
// ======================================================================

async function showWelcome() {
    if (S.repo) S.selection.set(S.repo, S.selected)
    S.repo = null
    S.snap = null
    call('app:watch', null).catch(() => {})
    document.title = 'GitWise'
    $('#repo').classList.add('hidden')
    hideWorkspace()
    $('#welcome').classList.remove('hidden')
    Tabs.save()
    renderTabs()
    renderRecent()
}

async function renderRecent() {
    renderWorkspaceCards()
    const list = $('#recent-list')
    const q = $('#recent-filter').value.trim().toLowerCase()
    const recent = (await call('app:recent')).filter((r) => !q || r.toLowerCase().includes(q))
    list.innerHTML = ''
    if (!recent.length) {
        list.append(h('li.recent-empty', {}, h('span', { html: iconSvg('sparkles', 18) }),
            h('span', { text: q ? 'Ningún repositorio coincide.' : 'Abre o clona tu primer repositorio para empezar.' })))
    }
    for (const r of recent) {
        const parts = r.split(/[\\/]/)
        const name = parts.pop()
        list.append(h('li', {
            onclick: () => openRepo(r),
            oncontextmenu: async (e) => {
                e.preventDefault()
                const id = await contextMenu([{ id: 'open', label: 'Abrir' }, { id: 'reveal', label: 'Mostrar carpeta' }, { type: 'separator' }, { id: 'remove', label: 'Quitar de recientes' }])
                if (id === 'open') openRepo(r)
                if (id === 'reveal') call('app:reveal', r)
                if (id === 'remove') { await call('app:remove-recent', r); renderRecent() }
            },
        },
        h('span.recent-ico', { html: iconSvg('folder', 18) }),
        h('div.recent-text', {}, h('b', { text: name }), h('small', { text: parts.join('/') })),
        h('span.recent-go', { html: iconSvg('chevron-right', 16) })))
    }
}

async function openRepo(dir) {
    const done = busy('Abriendo repositorio…')
    try {
        const root = await call('repo:open', dir)
        if (S.repo) S.selection.set(S.repo, S.selected)
        const changed = root !== S.repo
        S.repo = root
        S.selected = S.selection.get(root) || WIP
        S.center = 'graph'
        S.diff = null
        S.search = ''
        $('#commit-search').value = ''
        S.limit = Prefs.get('limit', 1500)
        if (!Tabs.list.includes(root)) Tabs.list.push(root)
        Tabs.save()
        renderTabs()
        $('#welcome').classList.add('hidden')
        hideWorkspace()
        $('#repo').classList.remove('hidden')
        showCenter('graph')
        if (changed) {
            S.forge = null
            S.bisectCulprit = null
            S.prs = null
            S.submodules = []
            S.lfs = null
            S.worktrees = []
        }
        if (Prefs.get('watch', true)) call('app:watch', root).catch(() => {})
        await refresh()
        updateUndoButtons()
        loadProfile()
        if (changed) loadExtras()
    } catch (e) {
        toastError(e)
        // Si era una pestaña guardada que ya no existe, la quitamos.
        if (Tabs.list.includes(dir)) { Tabs.list = Tabs.list.filter((t) => t !== dir); Tabs.save(); renderTabs() }
    } finally { done() }
}

// Datos secundarios que no deben retrasar la apertura: submódulos y PRs.
async function loadExtras() {
    const repo = S.repo
    try {
        const subs = await call('repo:submodules', repo)
        if (repo !== S.repo) return
        S.submodules = subs
    } catch { S.submodules = [] }
    await loadLfs(repo)
    try {
        S.forge = await call('repo:forge', repo)
        if (repo !== S.repo) return
        if (S.forge.cli && S.forge.authed) S.prs = await call('repo:forge-prs', repo)
    } catch { S.prs = null }
    if (repo === S.repo) renderSidebar()
}

async function chooseAndOpen() {
    const dir = await call('app:pick-folder', { title: 'Abrir repositorio' })
    if (dir) openRepo(dir)
}

async function cloneDialog() {
    const v = await form({
        title: 'Clonar repositorio',
        fields: [
            { name: 'url', label: 'URL del repositorio', placeholder: 'https://github.com/usuario/repo.git', required: true },
            { name: 'parent', label: 'Carpeta donde clonarlo', type: 'folder', required: true, value: localStorage.getItem('cloneParent') || '' },
            { type: 'note', label: 'Para repos privados, git usará tus credenciales guardadas o tu clave SSH.' },
        ],
        ok: 'Clonar',
        width: 560,
    })
    if (!v) return
    localStorage.setItem('cloneParent', v.parent)
    const done = busy('Clonando…')
    try {
        const dest = await call('repo:clone', { url: v.url.trim(), parent: v.parent })
        toast('Repositorio clonado', 'success')
        done()
        openRepo(dest)
    } catch (e) {
        done()
        toastError(e)
    }
}

async function initDialog() {
    const v = await form({
        title: 'Nuevo repositorio',
        fields: [
            { name: 'dir', label: 'Carpeta del proyecto', type: 'folder', required: true },
            { name: 'branch', label: 'Rama inicial', value: 'main', required: true },
            {
                name: 'gitignore', label: '.gitignore', type: 'select', value: 'basic',
                options: [{ value: '', label: 'Ninguno' }, { value: 'basic', label: 'Básico (sistema y editores)' },
                    ...Object.keys(GITIGNORE_TEMPLATES).filter(Boolean).map((k) => ({ value: k, label: k }))],
            },
        ],
        ok: 'Crear',
        width: 520,
    })
    if (!v) return
    try {
        const root = await call('repo:init', { dir: v.dir, branch: v.branch.trim(), gitignore: gitignoreTemplate(v.gitignore) })
        toast('Repositorio creado', 'success')
        openRepo(root)
    } catch (e) { toastError(e) }
}

// ======================================================================
// Carga de datos
// ======================================================================

async function refresh({ quiet = false } = {}) {
    if (!S.repo || S.refreshing) return
    S.refreshing = true
    const repo = S.repo
    try {
        const [snap] = await Promise.all([call('repo:snapshot', repo, { limit: S.limit }), loadWorktrees(repo)])
        if (repo !== S.repo) return
        S.snap = snap
        const st = snap.status
        const changes = st.staged.length + st.unstaged.length + st.conflicted.length
        const rows = snap.commits.slice()
        if (changes || !rows.length) {
            rows.unshift({ hash: WIP, parents: snap.head.hash ? [snap.head.hash] : [], wip: true, subject: '', author: '', time: 0 })
        }
        S.rows = rows
        S.layout = computeLayout(rows)
        if (S.selected !== WIP && !rows.some((c) => c.hash === S.selected) && !snap.stashes.some((s) => s.hash === S.selected)) {
            S.selected = WIP
        }
        document.title = `${snap.name} — GitWise`
        renderToolbar()
        renderBanner()
        renderSidebar()
        renderGraph()
        updateStatusBar()
        await renderPanel()
        if (S.center === 'diff' && S.diff && ['staged', 'unstaged', 'untracked'].includes(S.diff.kind)) {
            const still = findWorkingFile(S.diff.file, S.diff.kind)
            if (still) showDiff(S.diff, { silent: true })
            else closeCenter()
        }
        if (S.center === 'conflict' && !st.conflicted.some((f) => f.path === S.conflictFile)) closeCenter()
    } catch (e) {
        if (!quiet) toastError(e)
    } finally {
        S.refreshing = false
    }
}

function findWorkingFile(file, kind) {
    const st = S.snap.status
    if (kind === 'staged') return st.staged.find((f) => f.path === file)
    return st.unstaged.find((f) => f.path === file)
}

// Ejecuta una operación git mostrando progreso, errores y refrescando después.
// undo: { kind, label, ...datos } para poder deshacerla después.
async function act(label, fn, { success, refreshAfter = true, undo } = {}) {
    const done = busy(label)
    const started = Date.now()
    const slow = () => Date.now() - started > 4000
    let before = null
    if (undo) before = await call('repo:head', S.repo).catch(() => null)
    try {
        await fn()
        if (success) toast(success, 'success')
        if (slow()) notify('GitWise', success || `${label.replace(/…$/, '')}: terminado`)
    } catch (e) {
        if (slow()) notify('GitWise: error', e.message)
        done()
        if (refreshAfter) await refresh({ quiet: true })
        if (S.snap && S.snap.status.conflicted.length) {
            toast(`Hay ${S.snap.status.conflicted.length} archivo(s) en conflicto. Resuélvelos en el panel derecho.`, 'warn', 9000)
            S.selected = WIP
            await renderPanel()
        } else {
            toastError(e)
        }
        return false
    }
    if (undo && before) {
        const after = await call('repo:head', S.repo).catch(() => null)
        const changedHead = !after || after.hash !== before.hash || after.branch !== before.branch
        if (undo.kind !== 'head' || changedHead) pushUndo({ ...undo, before, after })
    }
    done()
    if (refreshAfter) await refresh()
    return true
}

// ======================================================================
// Barra superior y banner de operación
// ======================================================================

function renderToolbar() {
    const { snap } = S
    const head = snap.head
    $('#repo-branch').textContent = head.branch ? head.branch : head.detached ? `HEAD separado · ${short(head.hash)}` : 'sin commits'
    $('#branch-picker').classList.toggle('detached', !!head.detached)
    const cur = snap.refs.local.find((b) => b.current)
    $('#ahead-count').textContent = cur && cur.ahead ? cur.ahead : ''
    $('#behind-count').textContent = cur && cur.behind ? cur.behind : ''
    $('#btn-prs').classList.toggle('hidden', !(S.forge && S.forge.cli))
    $('#btn-prs').title = S.forge && S.forge.kind === 'gitlab' ? 'Merge requests de GitLab' : 'Pull requests de GitHub'
}

function renderBanner() {
    const el = $('#op-banner')
    const { op } = S.snap.operation
    const conflicts = S.snap.status.conflicted.length
    if (!op && !conflicts && S.snap.bisect && S.snap.bisect.active) {
        el.classList.remove('hidden')
        el.innerHTML = ''
        return bisectBanner(el)
    }
    if (!op && !conflicts) { el.classList.add('hidden'); return }
    const names = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert' }
    el.classList.remove('hidden')
    el.innerHTML = ''
    const msg = conflicts
        ? `${names[op] || 'Operación'} en curso · ${conflicts} archivo(s) en conflicto`
        : `${names[op]} en curso · todos los conflictos resueltos`
    el.append(h('div.op-msg', {}, h('span', { html: iconSvg('alert', 16) }), h('span', { text: msg })))
    const actions = h('div.op-actions')
    if (conflicts) {
        actions.append(h('button.secondary.sm', { text: 'Resolver conflictos', onclick: () => openConflict(S.snap.status.conflicted[0].path) }))
    }
    if (op) {
        if (!conflicts) {
            if (op === 'merge') {
                actions.append(h('button.primary.sm', {
                    text: 'Completar merge',
                    onclick: () => { S.selected = WIP; renderPanel().then(() => { const s = $('#commit-summary'); if (s) s.focus() }) },
                }))
            } else {
                actions.append(h('button.primary.sm', {
                    text: `Continuar ${names[op].toLowerCase()}`,
                    onclick: () => act('Continuando…', () => call('repo:continue', S.repo, op)),
                }))
            }
        }
        actions.append(h('button.danger.sm', {
            text: `Abortar ${names[op].toLowerCase()}`,
            onclick: async () => {
                if (await confirmBox(`¿Abortar el ${names[op].toLowerCase()}?`, 'El repositorio volverá al estado anterior a la operación.', { ok: 'Abortar', danger: true })) {
                    act('Abortando…', () => call('repo:abort', S.repo, op), { success: 'Operación abortada' })
                }
            },
        }))
    }
    el.append(actions)
}

// ======================================================================
// Barra lateral
// ======================================================================

function sectionToggle(key) {
    S.collapsed[key] = !S.collapsed[key]
    localStorage.setItem('collapsed', JSON.stringify(S.collapsed))
    renderSidebar()
}

// Agrupa "feature/login" y "feature/pagos" bajo una carpeta "feature".
function groupByFolder(items) {
    const root = []
    const folders = new Map()
    for (const it of items) {
        const i = it.display.indexOf('/')
        if (i > 0) {
            const f = it.display.slice(0, i)
            if (!folders.has(f)) {
                const folder = { folder: f, items: [] }
                folders.set(f, folder)
                root.push(folder)
            }
            folders.get(f).items.push({ ...it, display: it.display.slice(i + 1) })
        } else {
            root.push(it)
        }
    }
    return root
}

const caret = (collapsed) => h('span.caret', { html: iconSvg(collapsed ? 'chevron-right' : 'chevron-down', 12) })

function renderSidebar() {
    const box = $('#sidebar-content')
    const keepScroll = box.scrollTop
    box.innerHTML = ''
    const { refs, stashes, remotes } = S.snap
    const q = S.filter.toLowerCase()
    const match = (n) => !q || n.toLowerCase().includes(q)

    const section = (key, iconName, title, count, children, extra) => {
        const collapsed = S.collapsed[key] && !q
        const el = h('div.sb-section', { 'data-key': key },
            h('div.sb-head', { onclick: () => sectionToggle(key) },
                caret(collapsed),
                h('span.sb-head-ico', { html: iconSvg(iconName, 14) }),
                h('span.sb-title', { text: title }),
                h('span.sb-count', { text: count }),
                extra || null))
        if (!collapsed) el.append(h('div.sb-items', {}, children))
        box.append(el)
    }

    const renderTree = (nodes, key, mk) => nodes.map((n) => {
        if (n.folder) {
            const fk = `${key}:${n.folder}`
            const collapsed = S.collapsed[fk] && !q
            return h('div.sb-folder', {},
                h('div.sb-item.folder', { onclick: () => sectionToggle(fk) },
                    caret(collapsed), h('span.ico', { html: iconSvg('folder', 14) }), h('span.name', { text: n.folder }),
                    h('span.sb-mini-count', { text: n.items.length })),
                collapsed ? null : h('div.sb-sub', {}, renderTree(n.items, fk, mk)))
        }
        return mk(n)
    })

    // Locales
    const locals = refs.local.filter((b) => match(b.name)).map((b) => ({ ...b, display: b.name }))
    section('local', 'branch', 'Ramas locales', refs.local.length, renderTree(groupByFolder(locals), 'local', (b) =>
        draggableBranch(h(`div.sb-item.branch${b.current ? '.current' : ''}`, {
            title: `${b.upstream ? `${b.name} → ${b.upstream}` : `${b.name} (sin publicar)`}${worktreeOfBranch(b.name) ? `\nAbierta en el worktree ${worktreeOfBranch(b.name).path}\nDoble clic para abrirlo` : '\nDoble clic para hacer checkout'}\nArrástrala sobre otra rama para merge o rebase`,
            onclick: () => selectCommit(b.hash, true),
            ondblclick: () => checkoutBranch(b.name),
            oncontextmenu: (e) => { e.preventDefault(); localBranchMenu(b) },
        },
        h('span.ico', { html: iconSvg(b.current ? 'check' : 'branch', 14) }),
        h('span.name', { text: b.display }),
        b.ahead ? h('span.badge.ahead', { text: `↑${b.ahead}` }) : null,
        b.behind ? h('span.badge.behind', { text: `↓${b.behind}` }) : null,
        b.gone ? h('span.badge.gone', { text: 'gone', title: 'La rama remota ya no existe' }) : null,
        worktreeOfBranch(b.name) ? h('span.badge.wt', { html: iconSvg('worktree', 11), title: 'Abierta en otro worktree' }) : null), { type: 'local', name: b.name })),
    h('button.sb-add', { title: 'Nueva rama', html: iconSvg('plus', 14), onclick: (e) => { e.stopPropagation(); newBranchDialog() } }))

    // Remotos
    const remoteChildren = []
    for (const r of remotes) {
        const list = refs.remote.filter((b) => b.name.startsWith(`${r.name}/`) && match(b.name))
            .map((b) => ({ ...b, display: b.name.slice(r.name.length + 1) }))
        const key = `remote:${r.name}`
        const collapsed = S.collapsed[key] && !q
        remoteChildren.push(h('div.sb-folder', {},
            h('div.sb-item.folder', { title: `${r.url}\nClic derecho: renombrar, cambiar URL, quitar…`, onclick: () => sectionToggle(key), oncontextmenu: (e) => { e.preventDefault(); remoteMenu(r) } },
                caret(collapsed), h('span.ico', { html: iconSvg(/github/.test(r.url) ? 'github' : /gitlab/.test(r.url) ? 'gitlab' : 'cloud', 14) }), h('span.name', { text: r.name }),
                h('span.sb-mini-count', { text: list.length })),
            collapsed ? null : h('div.sb-sub', {}, renderTree(groupByFolder(list), key, (b) =>
                draggableBranch(h('div.sb-item.branch', {
                    title: `${b.name}\nDoble clic para hacer checkout`,
                    onclick: () => selectCommit(b.hash, true),
                    ondblclick: () => checkoutRemote(b.name),
                    oncontextmenu: (e) => { e.preventDefault(); remoteBranchMenu(b) },
                }, h('span.ico', { html: iconSvg('branch', 14) }), h('span.name', { text: b.display })), { type: 'remote', name: b.name })))))
    }
    if (!remotes.length) remoteChildren.push(h('div.sb-empty', {}, 'Sin remotos. ', h('a', { text: 'Añadir uno', onclick: addRemoteDialog })))
    section('remote', 'cloud', 'Remotos', remotes.length, remoteChildren,
        h('button.sb-add', { title: 'Añadir remoto', html: iconSvg('plus', 14), onclick: (e) => { e.stopPropagation(); addRemoteDialog() } }))

    // Pull requests
    if (S.forge && S.forge.cli) {
        const isLab = S.forge.cli === 'glab'
        let children
        if (!S.forge.installed) {
            children = [h('div.sb-empty', { text: isLab ? 'Instala GitLab CLI (glab) para ver los merge requests.' : 'Instala GitHub CLI (gh) para ver los pull requests.' })]
        } else if (!S.forge.authed) {
            children = [h('div.sb-empty', { text: `Inicia sesión con "${S.forge.cli} auth login" para ver los ${isLab ? 'merge' : 'pull'} requests.` })]
        } else if (!S.prs) {
            children = [h('div.sb-empty', { text: 'Cargando…' })]
        } else if (!S.prs.length) {
            children = [h('div.sb-empty', { text: `No hay ${isLab ? 'merge' : 'pull'} requests abiertos.` })]
        } else {
            children = S.prs.filter((p) => match(`${p.number} ${p.title} ${p.headRefName}`)).map((p) => h('div.sb-item.pr', {
                title: `#${p.number} ${p.title}\n${p.headRefName} → ${p.baseRefName} · ${p.author ? p.author.login : ''}\nDoble clic para hacer checkout`,
                ondblclick: () => prCheckout(p),
                oncontextmenu: (e) => { e.preventDefault(); prMenu(p) },
                onclick: () => prMenu(p),
            }, h('span.ico', { html: iconSvg('pr', 14) }), h('span.pr-num', { text: `#${p.number}` }), h('span.name', { text: p.title }),
            p.isDraft ? h('span.badge.draft', { text: 'draft' }) : null,
            p.reviewDecision === 'APPROVED' ? h('span.badge.ahead', { text: '✓' }) : null))
        }
        section('prs', 'pr', isLab ? 'Merge requests' : 'Pull requests', S.prs ? S.prs.length : '·', children,
            h('button.sb-add', { title: isLab ? 'Crear merge request' : 'Crear pull request', html: iconSvg('plus', 14), onclick: (e) => { e.stopPropagation(); prCreate() } }))
    }

    // Tags
    const tags = refs.tags.filter((t) => match(t.name))
    section('tags', 'tag', 'Tags', refs.tags.length, tags.length ? tags.map((t) => h('div.sb-item', {
        onclick: () => selectCommit(t.hash, true),
        oncontextmenu: (e) => { e.preventDefault(); tagMenu(t) },
    }, h('span.ico', { html: iconSvg('tag', 14) }), h('span.name', { text: t.name }))) : [h('div.sb-empty', { text: 'Sin tags' })])

    // Stashes
    section('stash', 'stash', 'Stashes', stashes.length, stashes.length ? stashes.filter((s) => match(s.subject)).map((s) => h(`div.sb-item${S.selected === s.hash ? '.selected' : ''}`, {
        title: `${s.ref}\n${s.subject}`,
        onclick: () => selectCommit(s.hash, false),
        oncontextmenu: (e) => { e.preventDefault(); stashMenu(s) },
    }, h('span.ico', { html: iconSvg('stash', 14) }), h('span.name', { text: s.subject.replace(/^On [^:]+: /, '') }))) : [h('div.sb-empty', { text: 'Sin stashes' })])

    // Submódulos
    if (S.submodules.length) {
        const labels = { ok: '', modified: 'modificado', uninitialized: 'sin inicializar', conflict: 'conflicto' }
        section('subs', 'layers', 'Submódulos', S.submodules.length, S.submodules.filter((m) => match(m.path)).map((m) => h('div.sb-item', {
            title: `${m.path}\n${m.hash}\nDoble clic para abrirlo`,
            ondblclick: () => (m.state === 'uninitialized' ? updateSubmodules() : openRepo(m.fullPath)),
            oncontextmenu: async (e) => {
                e.preventDefault()
                const id = await contextMenu([
                    { id: 'open', label: 'Abrir como repositorio', enabled: m.state !== 'uninitialized' },
                    { id: 'update', label: 'Inicializar / actualizar submódulos' },
                ])
                if (id === 'open') openRepo(m.fullPath)
                if (id === 'update') updateSubmodules()
            },
        }, h('span.ico', { html: iconSvg('layers', 14) }), h('span.name', { text: m.path }),
        labels[m.state] ? h(`span.badge.${m.state === 'uninitialized' ? 'gone' : 'behind'}`, { text: labels[m.state] }) : null)),
        h('button.sb-add', { title: 'Actualizar submódulos', html: iconSvg('fetch', 14), onclick: (e) => { e.stopPropagation(); updateSubmodules() } }))
    }

    // Worktrees (solo si hay más de uno)
    worktreeSidebarSection(section, match)

    // Git LFS (solo si el repositorio lo usa)
    lfsSidebarSection(section, match)
    box.scrollTop = keepScroll
}

// ======================================================================
// Gráfico de commits
// ======================================================================

function refsByHash() {
    const map = new Map()
    const add = (hash, ref) => {
        if (!map.has(hash)) map.set(hash, [])
        map.get(hash).push(ref)
    }
    const { refs, head } = S.snap
    const localNames = new Map(refs.local.map((b) => [b.name, b.hash]))
    for (const b of refs.local) add(b.hash, { type: 'local', name: b.name, current: b.current, branch: b })
    for (const r of refs.remote) {
        const localName = r.name.split('/').slice(1).join('/')
        if (localNames.get(localName) === r.hash) {
            const pill = map.get(r.hash).find((p) => p.type === 'local' && p.name === localName)
            if (pill) { pill.synced = (pill.synced || []).concat(r.name.split('/')[0]); continue }
        }
        add(r.hash, { type: 'remote', name: r.name })
    }
    for (const t of refs.tags) add(t.hash, { type: 'tag', name: t.name })
    if (head.detached) add(head.hash, { type: 'head', name: 'HEAD' })
    const bis = S.snap.bisect
    if (bis && bis.active) {
        if (bis.bad) add(bis.bad, { type: 'bisect-bad', name: 'falla' })
        for (const g of bis.good) add(g, { type: 'bisect-good', name: 'funciona' })
    }
    if (S.bisectCulprit) add(S.bisectCulprit, { type: 'bisect-bad', name: 'culpable' })
    return map
}

function commitMatches(c, q) {
    if (!q || c.wip) return false
    const ql = q.toLowerCase()
    return c.subject.toLowerCase().includes(ql) || c.author.toLowerCase().includes(ql) ||
        (c.email || '').toLowerCase().includes(ql) || c.hash.startsWith(ql)
}

function renderGraph() {
    const body = $('#graph-body')
    const { rows, layout } = S
    const { svg, width } = renderGraphSvg(rows, layout, { selected: S.selected, headHash: S.snap.head.hash })
    $('#graph-view').style.setProperty('--graph-w', `${Math.max(width, 64)}px`)
    const refMap = refsByHash()
    const st = S.snap.status
    const q = S.search.trim()
    const outgoing = new Set(S.snap.outgoing || [])
    let matches = 0
    const frag = document.createDocumentFragment()
    frag.append(h('div.graph-svg-wrap', { html: svg }))

    rows.forEach((c) => {
        const refsCell = h('div.col-refs')
        if (c.wip) {
            refsCell.append(h('span.pill.wip', { html: `${iconSvg('pencil', 11)} WIP` }))
        } else {
            const list = refMap.get(c.hash) || []
            list.sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0))
            list.slice(0, 2).forEach((r) => refsCell.append(refPill(r)))
            if (list.length > 2) refsCell.append(h('span.pill.more', { text: `+${list.length - 2}`, title: list.slice(2).map((r) => r.name).join('\n') }))
        }
        let msgCell
        if (c.wip) {
            const parts = []
            if (st.conflicted.length) parts.push(`${st.conflicted.length} en conflicto`)
            if (st.unstaged.length) parts.push(`${st.unstaged.length} sin preparar`)
            if (st.staged.length) parts.push(`${st.staged.length} preparados`)
            msgCell = h('div.col-msg', {}, h('span.wip-text', { text: draft().summary || 'Cambios sin commit' }), h('span.wip-meta', { text: parts.join(' · ') || 'sin cambios' }))
        } else {
            msgCell = h('div.col-msg', { title: c.subject },
                outgoing.has(c.hash) ? h('span.outgoing-mark', { html: iconSvg('push', 11), title: 'Sin publicar: aún no está en el remoto' }) : null,
                c.subject)
        }
        const isMatch = commitMatches(c, q)
        if (isMatch) matches++
        const cls = [
            'div.commit-row',
            c.hash === S.selected ? '.selected' : '',
            c.wip ? '.wip' : '',
            q && !c.wip ? (isMatch ? '.match' : '.dim') : '',
        ].join('')
        frag.append(h(cls, {
            'data-hash': c.hash,
            onclick: (e) => {
                // ⌘/Ctrl+clic en otro commit: comparar con el seleccionado.
                if ((isMac ? e.metaKey : e.ctrlKey) && !c.wip && S.selected && S.selected !== WIP && S.selected !== c.hash) {
                    const a = S.rows.findIndex((r) => r.hash === S.selected)
                    const b = S.rows.findIndex((r) => r.hash === c.hash)
                    return b > a ? showCompare(c.hash, S.selected) : showCompare(S.selected, c.hash)
                }
                selectCommit(c.hash, false)
            },
            oncontextmenu: (e) => { e.preventDefault(); if (!c.wip) commitMenu(c) },
        },
        refsCell,
        h('div.col-graph'),
        msgCell,
        h('div.col-author', {}, c.wip ? '' : avatarEl(c.author, c.email), c.wip ? '' : h('span.author-name', { text: c.author })),
        h('div.col-date', { title: c.wip ? '' : fullDate(c.time) }, c.wip ? '' : timeAgo(c.time))))
    })
    // Más commits disponibles
    if (S.snap.commits.length >= S.limit) {
        frag.append(h('div.load-more', {}, h('button.secondary.sm', {
            text: `Cargar ${S.limit} commits más`,
            onclick: () => { S.limit *= 2; refresh() },
        })))
    }
    body.innerHTML = ''
    body.append(frag)
    if (!rows.length) body.append(h('div.empty-state', { text: 'El repositorio no tiene commits todavía.' }))
    const count = $('#search-count')
    count.textContent = q ? `${matches} resultado(s)` : ''
    $('#search-clear').classList.toggle('hidden', !q)
    hydrateAvatars(body)
}

// Marca un elemento como rama que se puede arrastrar y sobre la que se puede soltar otra.
function draggableBranch(el, ref) {
    makeBranchDraggable(el, ref)
    makeBranchDropTarget(el, ref)
    return el
}

function refPill(r) {
    if (r.type === 'local') {
        return draggableBranch(h(`span.pill.local${r.current ? '.current' : ''}`, {
            title: `${r.name}${r.synced ? ` · sincronizada con ${r.synced.join(', ')}` : ''}\nDoble clic para hacer checkout`,
            ondblclick: (e) => { e.stopPropagation(); checkoutBranch(r.name) },
            oncontextmenu: (e) => { e.preventDefault(); e.stopPropagation(); localBranchMenu(r.branch) },
        }, h('span.pill-ico', { html: iconSvg(r.current ? 'check' : 'branch', 11) }), h('span.pill-text', { text: r.name }),
        r.synced ? h('span.pill-cloud', { html: iconSvg('cloud', 11) }) : null), { type: 'local', name: r.name })
    }
    if (r.type === 'remote') {
        return draggableBranch(h('span.pill.remote', {
            title: `${r.name}\nDoble clic para hacer checkout`,
            ondblclick: (e) => { e.stopPropagation(); checkoutRemote(r.name) },
            oncontextmenu: (e) => { e.preventDefault(); e.stopPropagation(); remoteBranchMenu(r) },
        }, h('span.pill-ico', { html: iconSvg('cloud', 11) }), h('span.pill-text', { text: r.name })), { type: 'remote', name: r.name })
    }
    if (r.type === 'bisect-bad' || r.type === 'bisect-good') {
        return h(`span.pill.${r.type}`, { title: `Bisect: ${r.name}` }, h('span.pill-ico', { html: iconSvg(r.type === 'bisect-bad' ? 'x-circle' : 'check-circle', 11) }), h('span.pill-text', { text: r.name }))
    }
    if (r.type === 'tag') return h('span.pill.tag', { title: r.name }, h('span.pill-ico', { html: iconSvg('tag', 11) }), h('span.pill-text', { text: r.name }))
    return h('span.pill.head', { text: 'HEAD' })
}

function selectCommit(hash, scroll) {
    S.selected = hash
    $$('.commit-row.selected').forEach((r) => r.classList.remove('selected'))
    const row = $(`.commit-row[data-hash="${hash}"]`)
    if (row) {
        row.classList.add('selected')
        if (scroll) row.scrollIntoView({ block: 'center' })
    } else if (scroll && hash !== WIP && !S.snap.stashes.some((s) => s.hash === hash)) {
        toast('Ese commit está fuera de los cargados. Usa "Cargar más commits" al final del gráfico.', 'info')
    }
    const { svg } = renderGraphSvg(S.rows, S.layout, { selected: hash, headHash: S.snap.head.hash })
    const wrap = $('.graph-svg-wrap')
    if (wrap) wrap.innerHTML = svg
    if (S.center !== 'graph') closeCenter()
    renderSidebar()
    renderPanel()
}

// Salta al siguiente resultado de la búsqueda.
function nextSearchMatch(back) {
    const q = S.search.trim()
    if (!q) return
    const list = S.rows.filter((c) => commitMatches(c, q))
    if (!list.length) return
    const i = list.findIndex((c) => c.hash === S.selected)
    const n = back ? (i <= 0 ? list.length - 1 : i - 1) : (i + 1) % list.length
    selectCommit(list[n].hash, true)
}

// ======================================================================
// Panel derecho: cambios (WIP) o detalles de un commit
// ======================================================================

async function renderPanel() {
    const panel = $('#panel')
    if (S.selected === WIP) return renderWipPanel(panel)
    const hash = S.selected
    let details
    try {
        details = await call('repo:commit-details', S.repo, hash)
    } catch (e) {
        panel.innerHTML = ''
        panel.append(h('div.empty-state', { text: e.message }))
        return
    }
    if (S.selected !== hash) return
    S.details = details
    renderCommitPanel(panel, details)
}

function fileRow(f, { onclick, actions = [], selected, menu }) {
    const code = f.code === '?' ? '?' : f.code
    const parts = f.path.split('/')
    const name = parts.pop()
    const dir = parts.join('/')
    return h(`div.file-row${selected ? '.selected' : ''}`, {
        onclick,
        oncontextmenu: menu ? (e) => { e.preventDefault(); menu() } : null,
        title: f.orig ? `${f.orig} → ${f.path}` : f.path,
    },
    h(`span.fstatus.s-${code === '?' ? 'n' : code}`, { text: code === '?' ? 'N' : code, title: STATUS_LABELS[code] || code }),
    h('span.fname', {}, h('span', { text: name }), dir ? h('span.fdir', { text: dir }) : null),
    h('span.factions', {}, actions.map((a) => h(`button.mini${a.danger ? '.danger' : ''}${a.primary ? '.primary' : ''}`, {
        html: a.icon ? iconSvg(a.icon, 13) + (a.label ? ` ${esc(a.label)}` : '') : esc(a.label),
        title: a.title,
        onclick: (e) => { e.stopPropagation(); a.run() },
    }))))
}

function renderWipPanel(panel) {
    const st = S.snap.status
    const op = S.snap.operation
    const keepScroll = panel.scrollTop
    panel.innerHTML = ''
    const total = st.staged.length + st.unstaged.length + st.conflicted.length
    panel.append(h('div.panel-head', {},
        h('div.panel-title', { text: total ? `${total} archivo(s) con cambios` : 'Todo al día' }),
        h('div.panel-sub', {}, h('span', { html: iconSvg('branch', 12) }), ` ${currentBranch() || (S.snap.head.hash ? short(S.snap.head.hash) : 'repositorio vacío')}`)))

    if (!total && !op.op) {
        panel.append(h('div.clean-state', {},
            h('div.clean-ico', { html: iconSvg('check-circle', 34) }),
            h('b', { text: 'No hay cambios pendientes' }),
            h('span.muted', { text: 'Cuando modifiques archivos aparecerán aquí para que los prepares y hagas commit.' })))
    }

    const isOpen = (kind, file) => S.center === 'diff' && S.diff && S.diff.kind === kind && S.diff.file === file

    if (st.conflicted.length) {
        panel.append(h('div.files-head.conflict', {}, h('span', { html: `${iconSvg('alert', 13)} En conflicto (${st.conflicted.length})` })))
        const list = h('div.file-list')
        for (const f of st.conflicted) {
            list.append(fileRow({ ...f, code: 'U' }, {
                selected: S.center === 'conflict' && S.conflictFile === f.path,
                onclick: () => openConflict(f.path),
                actions: [{ label: 'Resolver', primary: true, title: 'Abrir el editor de conflictos', run: () => openConflict(f.path) }],
            }))
        }
        panel.append(list)
    }

    if (total) {
        const unstagedHead = h('div.files-head', {}, h('span', { text: `Sin preparar · ${st.unstaged.length}` }))
        if (st.unstaged.length) {
            unstagedHead.append(h('div.files-head-actions', {},
                h('button.mini.danger', { html: `${iconSvg('trash', 12)} Descartar`, title: 'Descartar todos los cambios sin preparar', onclick: () => discardFiles(st.unstaged.map((f) => f.path)) }),
                h('button.mini.primary', { html: `${iconSvg('plus', 12)} Preparar todo`, onclick: () => act('Preparando…', () => call('repo:stage-all', S.repo)) })))
        }
        panel.append(unstagedHead)
        const ul = h('div.file-list')
        for (const f of st.unstaged) {
            const kind = f.code === '?' ? 'untracked' : 'unstaged'
            ul.append(fileRow(f, {
                selected: isOpen(kind, f.path),
                onclick: () => showDiff({ kind, file: f.path }),
                menu: () => workingFileMenu(f, false),
                actions: [
                    { icon: 'trash', title: 'Descartar cambios', danger: true, run: () => discardFiles([f.path]) },
                    { icon: 'plus', label: 'Preparar', title: 'Añadir al stage', run: () => act('Preparando…', () => call('repo:stage', S.repo, [f.path])) },
                ],
            }))
        }
        if (!st.unstaged.length) ul.append(h('div.file-empty', { text: 'Nada por aquí' }))
        panel.append(ul)

        const stagedHead = h('div.files-head', {}, h('span', { text: `Preparados · ${st.staged.length}` }))
        if (st.staged.length) {
            stagedHead.append(h('div.files-head-actions', {},
                h('button.mini', { html: `${iconSvg('minus', 12)} Quitar todo`, onclick: () => act('Quitando…', () => call('repo:unstage-all', S.repo)) })))
        }
        panel.append(stagedHead)
        const sl = h('div.file-list')
        for (const f of st.staged) {
            sl.append(fileRow(f, {
                selected: isOpen('staged', f.path),
                onclick: () => showDiff({ kind: 'staged', file: f.path, orig: f.orig }),
                menu: () => workingFileMenu(f, true),
                actions: [{ icon: 'minus', label: 'Quitar', title: 'Quitar del stage', run: () => act('Quitando…', () => call('repo:unstage', S.repo, [f.path])) }],
            }))
        }
        if (!st.staged.length) sl.append(h('div.file-empty', { text: 'Prepara archivos para incluirlos en el commit' }))
        panel.append(sl)
    }

    // Caja de commit
    const d = draft()
    if (op.op && op.mergeMsg && !d.summary) {
        const [first, ...rest] = op.mergeMsg.split('\n')
        d.summary = first
        d.body = rest.join('\n').trim()
    }
    const summary = h('input#commit-summary', { type: 'text', placeholder: 'Resumen del commit', maxlength: 200 })
    summary.value = d.summary
    const counter = h('span.char-count')
    const bodyEl = h('textarea#commit-body', { placeholder: 'Descripción (opcional)', rows: 3 })
    bodyEl.value = d.body
    const amend = h('input', { type: 'checkbox' })
    amend.checked = d.amend
    const noVerify = h('input', { type: 'checkbox' })
    noVerify.checked = !!d.noVerify
    noVerify.addEventListener('change', () => { d.noVerify = noVerify.checked })
    const btn = h('button.primary.commit-btn')
    const updateBtn = () => {
        const n = summary.value.length
        counter.textContent = n ? String(72 - n) : ''
        counter.classList.toggle('over', n > 72)
        const can = summary.value.trim() && (st.staged.length || amend.checked || (op.op && !st.conflicted.length))
        btn.disabled = !can || st.conflicted.length > 0
        let label
        if (st.conflicted.length) label = 'Resuelve los conflictos primero'
        else if (amend.checked) label = 'Modificar el último commit'
        else if (!st.staged.length && !op.op) label = 'Prepara archivos para hacer commit'
        else label = `Commit${st.staged.length ? ` de ${st.staged.length} archivo(s)` : ''} en ${currentBranch() || 'HEAD'}`
        btn.innerHTML = `${iconSvg('commit', 16)} ${esc(label)}`
        const wipText = $('.commit-row.wip .wip-text')
        if (wipText) wipText.textContent = summary.value || 'Cambios sin commit'
    }
    summary.addEventListener('input', () => { d.summary = summary.value; updateBtn() })
    bodyEl.addEventListener('input', () => { d.body = bodyEl.value })
    amend.addEventListener('change', async () => {
        d.amend = amend.checked
        if (amend.checked && !summary.value.trim() && S.snap.head.hash) {
            const msg = await call('repo:last-message', S.repo)
            const [first, ...rest] = msg.split('\n')
            summary.value = d.summary = first
            bodyEl.value = d.body = rest.join('\n').trim()
        }
        updateBtn()
    })
    const doCommit = async () => {
        if (btn.disabled) return
        const message = summary.value.trim() + (bodyEl.value.trim() ? `\n\n${bodyEl.value.trim()}` : '')
        const isAmend = amend.checked
        const ok = await act(isAmend ? 'Modificando commit…' : 'Haciendo commit…',
            () => call('repo:commit', S.repo, { message, amend: isAmend, noVerify: noVerify.checked }),
            { success: isAmend ? 'Commit modificado' : 'Commit creado', undo: { kind: 'head', soft: true, label: isAmend ? 'amend' : `commit "${summary.value.trim().slice(0, 40)}"` } })
        if (ok) {
            S.drafts.set(S.repo, { summary: '', body: '', amend: false })
            renderPanel()
        }
    }
    btn.addEventListener('click', doCommit)
    const onKey = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doCommit() } }
    summary.addEventListener('keydown', onKey)
    bodyEl.addEventListener('keydown', onKey)
    summary.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); bodyEl.focus() } })

    panel.append(h('div.commit-box', {},
        h('div.commit-box-title', {}, h('span', { text: 'Mensaje del commit' }), counter),
        summary, bodyEl,
        h('label.check', { title: 'Reescribe el último commit con los cambios preparados' }, amend, h('span', { text: 'Modificar el último commit (amend)' })),
        h('label.check', { title: 'git commit --no-verify: no ejecuta los hooks pre-commit y commit-msg' }, noVerify, h('span', { text: 'Saltar hooks (--no-verify)' })),
        btn,
        h('div.hint', { text: `${MOD}Enter para hacer commit` })))
    updateBtn()
    panel.scrollTop = keepScroll
}

// Indicador de firma GPG/SSH del commit (se calcula aparte: verificar puede tardar).
async function showSignature(el, hash) {
    let sig
    try { sig = await call('repo:signature', S.repo, hash) } catch { return }
    if (sig.status === 'N' || S.selected !== hash) return
    const labels = {
        G: ['Firmado · verificado', 'ok'], U: ['Firmado · clave sin confianza', 'warn'], X: ['Firma caducada', 'warn'],
        Y: ['Firmado con clave caducada', 'warn'], R: ['Firmado con clave revocada', 'bad'], E: ['Firmado · no se puede comprobar', 'warn'], B: ['Firma no válida', 'bad'],
    }
    const [text, cls] = labels[sig.status] || ['Firmado', 'warn']
    const top = $('.cd-top', el)
    if (top) top.append(h(`span.sig-badge.${cls}`, { html: `${iconSvg(cls === 'ok' ? 'check-circle' : 'alert', 12)} ${esc(text)}`, title: [sig.signer, sig.key && `Clave ${sig.key}`].filter(Boolean).join('\n') }))
}

function renderCommitPanel(panel, d) {
    panel.innerHTML = ''
    const stash = S.snap.stashes.find((s) => s.hash === d.hash)
    const [subject, ...rest] = d.message.split('\n')
    const head = h('div.commit-detail', {},
        h('div.cd-top', {},
            h('button.sha', { title: 'Copiar SHA completo', onclick: () => copy(d.hash, 'SHA copiado') }, h('span', { html: iconSvg('copy', 11) }), ` ${stash ? stash.ref : short(d.hash)}`),
            d.parents.length
                ? h('span.cd-parents', {}, d.parents.length > 1 ? 'padres ' : 'padre ', ...d.parents.map((p) => h('a.sha-link', { text: short(p), onclick: () => selectCommit(p, true) })))
                : h('span.muted', { text: 'commit raíz' })),
        h('div.cd-subject', { text: subject }),
        rest.join('\n').trim() ? h('pre.cd-body', { text: rest.join('\n').trim() }) : null,
        h('div.cd-author', {},
            avatarEl(d.author, d.email, '.big'),
            h('div', {},
                h('div', {}, h('b', { text: d.author }), h('span.muted', { text: `  ${d.email}` })),
                h('div.muted.small', { text: `${fullDate(d.time)} · ${timeAgo(d.time)}` }),
                d.committer !== d.author ? h('div.muted.small', { text: `commit por ${d.committer}` }) : null)))
    panel.append(head)
    hydrateAvatars(head)
    if (!stash) showSignature(head, d.hash)
    if (stash) {
        panel.append(h('div.row-actions', {},
            h('button.secondary.sm', { html: `${iconSvg('pop', 14)} Aplicar`, onclick: () => act('Aplicando stash…', () => call('repo:stash-apply', S.repo, stash.ref)) }),
            h('button.secondary.sm', { html: `${iconSvg('pop', 14)} Pop`, onclick: () => act('Aplicando stash…', () => call('repo:stash-pop', S.repo, stash.ref)) }),
            h('button.danger.sm', { html: `${iconSvg('trash', 14)} Borrar`, onclick: () => dropStash(stash) })))
    }
    const parent = d.parents[0] || null
    panel.append(h('div.files-head', {}, h('span', { text: `${d.files.length} archivo(s) cambiados${d.parents.length > 1 ? ' · respecto al primer padre' : ''}` })))
    const list = h('div.file-list')
    for (const f of d.files) {
        list.append(fileRow(f, {
            selected: S.center === 'diff' && S.diff && S.diff.kind === 'commit' && S.diff.hash === d.hash && S.diff.file === f.path,
            onclick: () => showDiff({ kind: 'commit', file: f.path, orig: f.orig, hash: d.hash, parent, code: f.code }),
            menu: async () => {
                const id = await contextMenu([
                    { id: 'history', label: 'Historial del archivo' },
                    { id: 'blame', label: 'Blame en este commit', enabled: f.code !== 'D' },
                    { type: 'separator' },
                    { id: 'copy', label: 'Copiar ruta' },
                ])
                if (id === 'history') showFileHistory(f.path)
                if (id === 'blame') showBlame(f.path, d.hash)
                if (id === 'copy') copy(f.path, 'Ruta copiada')
            },
            actions: [{ icon: 'history', title: 'Historial del archivo', run: () => showFileHistory(f.path) }],
        }))
    }
    panel.append(list)
}

async function copy(text, msg) {
    try {
        await navigator.clipboard.writeText(text)
        toast(msg || 'Copiado', 'success', 1800)
    } catch (e) { toastError(e) }
}

// ======================================================================
// Vista central: diff, historial y conflictos
// ======================================================================

function showCenter(which) {
    S.center = which
    for (const v of ['graph', 'diff', 'history', 'conflict']) $(`#${v}-view`).classList.toggle('hidden', which !== v)
}

function closeCenter() {
    S.diff = null
    S.conflictFile = null
    showCenter('graph')
    if (!S.snap) return
    if (S.selected === WIP) renderWipPanel($('#panel'))
    else if (S.details) renderCommitPanel($('#panel'), S.details)
}

async function showDiff(opts, { silent = false } = {}) {
    let text
    const sameFile = S.diff && S.diff.file === opts.file && S.diff.kind === opts.kind && S.diff.hash === opts.hash
    try {
        text = await call('repo:diff', S.repo, { ...opts, ignoreWs: S.ignoreWs && opts.kind !== 'untracked' })
    } catch (e) {
        if (!silent) toastError(e)
        return
    }
    if (!sameFile || !silent) S.lineSel = new Set()
    S.diff = opts
    showCenter('diff')
    const view = $('#diff-view')
    const parsed = parseDiff(text)
    const stats = diffStats(parsed)
    let actions = null
    // Con "ignorar espacios" el diff no coincide con el archivo real: no se puede preparar por partes.
    if (!S.ignoreWs) {
        if (opts.kind === 'unstaged') actions = [{ id: 'discard', label: 'Descartar', danger: true }, { id: 'stage', label: 'Preparar hunk' }]
        if (opts.kind === 'staged') actions = [{ id: 'unstage', label: 'Quitar hunk' }]
    }

    const fileActions = []
    if (opts.kind !== 'untracked') {
        fileActions.push(h('button.icon-btn', { title: 'Historial del archivo', html: iconSvg('history', 16), onclick: () => showFileHistory(opts.file) }))
        if (opts.code !== 'D') fileActions.push(h('button.icon-btn', { title: 'Blame', html: iconSvg('blame', 16), onclick: () => showBlame(opts.file, opts.kind === 'commit' ? opts.hash : null) }))
    }
    if (opts.kind === 'unstaged' || opts.kind === 'untracked') {
        fileActions.push(h('button.danger.sm', { html: `${iconSvg('trash', 14)} Descartar`, onclick: () => discardFiles([opts.file]) }))
        fileActions.push(h('button.primary.sm', { html: `${iconSvg('plus', 14)} Preparar archivo`, onclick: () => act('Preparando…', () => call('repo:stage', S.repo, [opts.file])) }))
    } else if (opts.kind === 'staged') {
        fileActions.push(h('button.secondary.sm', { html: `${iconSvg('minus', 14)} Quitar del stage`, onclick: () => act('Quitando…', () => call('repo:unstage', S.repo, [opts.file])) }))
    }
    const label = { unstaged: 'Sin preparar', untracked: 'Archivo nuevo', staged: 'Preparado', commit: `Commit ${short(opts.hash)}` }[opts.kind]
    const modeBtn = (mode, iconName, title) => h(`button.seg${S.diffMode === mode ? '.on' : ''}`, {
        html: iconSvg(iconName, 14),
        title,
        onclick: () => { S.diffMode = mode; localStorage.setItem('diffMode', mode); showDiff(opts) },
    })
    const scroll = $('.diff-scroll', view)
    const keep = silent && scroll ? scroll.scrollTop : 0
    const parts = opts.file.split('/')
    const name = parts.pop()
    const wsBtn = h(`button.seg${S.ignoreWs ? '.on' : ''}`, {
        text: '␣',
        title: S.ignoreWs ? 'Mostrando sin cambios de espacios. Clic para verlos todos.' : 'Ignorar cambios de espacios en blanco',
        onclick: () => { S.ignoreWs = !S.ignoreWs; localStorage.setItem('ignoreWs', S.ignoreWs ? '1' : ''); showDiff(opts) },
    })
    const image = isImagePath(opts.file)
    view.innerHTML = ''
    view.append(
        h('div.view-header', {},
            h('div.view-title', {},
                h('span.view-ico', { html: iconSvg('file', 16) }),
                h('b', { text: name }),
                parts.length ? h('span.muted', { text: parts.join('/') }) : null,
                opts.orig ? h('span.muted', { text: `← ${opts.orig}` }) : null,
                h('span.diff-kind', { text: label }),
                h('span.stat-add', { text: `+${stats.add}` }),
                h('span.stat-del', { text: `−${stats.del}` })),
            h('div.view-actions', {},
                h('div.segmented', {}, modeBtn('inline', 'rows', 'En línea'), modeBtn('split', 'split', 'Lado a lado'), wsBtn),
                ...fileActions,
                h('button.icon-btn', { html: iconSvg('x', 16), title: 'Cerrar (Esc)', onclick: closeCenter }))),
        h('div.line-bar.hidden'),
        image ? h('div.diff-scroll.image-diff') : h('div.diff-scroll', { html: renderDiffHtml(text, S.diffMode, actions, parsed) }))
    $('.diff-scroll', view).scrollTop = keep
    $$('.hunk-btn', view).forEach((b) => b.addEventListener('click', () => hunkAction(parsed, +b.dataset.hunk, b.dataset.hunkAction)))
    if (image) renderImageDiff($('.image-diff', view), opts)
    else if (actions) initLineSelection(view, parsed, opts)
    if (S.selected === WIP) renderWipPanel($('#panel'))
    else if (S.details) renderCommitPanel($('#panel'), S.details)
}

// Elegir líneas sueltas del diff (clic en el número de línea, Mayús+clic para un rango).
function initLineSelection(view, parsed, opts) {
    const cells = $$('[data-sel]', view)
    const order = [...new Set(cells.map((c) => c.dataset.sel))]
    let anchor = null
    const paint = () => {
        for (const c of cells) c.closest('tr').classList.toggle('line-picked', S.lineSel.has(c.dataset.sel))
        const bar = $('.line-bar', view)
        const n = S.lineSel.size
        bar.classList.toggle('hidden', !n)
        bar.innerHTML = ''
        if (!n) return
        bar.append(h('span', { text: `${n} línea(s) elegida(s)` }))
        if (opts.kind === 'unstaged') {
            bar.append(
                h('button.mini.danger', { html: `${iconSvg('trash', 12)} Descartar líneas`, onclick: () => lineAction(parsed, 'discard') }),
                h('button.mini.primary', { html: `${iconSvg('plus', 12)} Preparar líneas`, onclick: () => lineAction(parsed, 'stage') }))
        } else {
            bar.append(h('button.mini', { html: `${iconSvg('minus', 12)} Quitar líneas del stage`, onclick: () => lineAction(parsed, 'unstage') }))
        }
        bar.append(h('button.mini', { text: 'Limpiar selección', onclick: () => { S.lineSel.clear(); paint() } }))
    }
    for (const c of cells) {
        c.addEventListener('mousedown', (e) => e.preventDefault()) // que Mayús+clic no seleccione texto
        c.addEventListener('click', (e) => {
            const key = c.dataset.sel
            if (e.shiftKey && anchor) {
                const [a, b] = [order.indexOf(anchor), order.indexOf(key)].sort((x, y) => x - y)
                for (const k of order.slice(a, b + 1)) S.lineSel.add(k)
            } else if (S.lineSel.has(key)) S.lineSel.delete(key)
            else S.lineSel.add(key)
            anchor = key
            paint()
        })
    }
    paint()
}

async function lineAction(parsed, action) {
    const reverse = action !== 'stage'
    const patch = linePatch(parsed, S.lineSel, { reverse })
    if (!patch) return
    if (action === 'discard' && !await confirmBox(`¿Descartar ${S.lineSel.size} línea(s)?`, 'Esos cambios se perderán.', { ok: 'Descartar', danger: true })) return
    const opts = { stage: { cached: true }, unstage: { cached: true, reverse: true }, discard: { reverse: true } }[action]
    const label = { stage: 'Preparando líneas…', unstage: 'Quitando líneas…', discard: 'Descartando líneas…' }[action]
    S.lineSel = new Set()
    act(label, () => call('repo:apply-patch', S.repo, patch, opts))
}

// Vista previa de imágenes: antes y después.
async function renderImageDiff(box, opts) {
    const sides = {
        unstaged: [':', null], untracked: [undefined, null], staged: ['HEAD', ':'],
        commit: [opts.parent, opts.hash],
    }[opts.kind]
    const [oldRev, newRev] = sides
    const oldFile = opts.orig || opts.file
    const load = (rev, file) => (rev === undefined ? Promise.resolve({ missing: true }) : call('repo:file-base64', S.repo, rev, file))
    const [a, b] = await Promise.all([
        opts.code === 'A' ? { missing: true } : load(oldRev || undefined, oldFile),
        opts.code === 'D' ? { missing: true } : load(newRev, opts.file),
    ])
    const mime = imageMime(opts.file)
    const pane = (title, r) => h('div.image-pane', {},
        h('div.image-title', { text: title }),
        r.data ? h('img', { src: `data:${mime};base64,${r.data}`, alt: title, onload: (e) => { const i = e.target; i.nextSibling.textContent = `${i.naturalWidth} × ${i.naturalHeight} px · ${Math.round(r.data.length * 0.75 / 1024)} KB` } }) : h('div.image-missing', { text: r.tooBig ? 'Demasiado grande para mostrarla' : 'No existe' }),
        h('div.muted.small'))
    box.innerHTML = ''
    box.append(h('div.image-compare', {}, pane('Antes', a), pane('Después', b)))
}

async function hunkAction(parsed, idx, action) {
    const patch = hunkPatch(parsed, idx)
    if (action === 'discard') {
        if (!await confirmBox('¿Descartar este bloque de cambios?', 'Los cambios de este hunk se perderán.', { ok: 'Descartar', danger: true })) return
        return act('Descartando…', () => call('repo:apply-patch', S.repo, patch, { reverse: true }))
    }
    if (action === 'stage') return act('Preparando hunk…', () => call('repo:apply-patch', S.repo, patch, { cached: true }))
    if (action === 'unstage') return act('Quitando hunk…', () => call('repo:apply-patch', S.repo, patch, { cached: true, reverse: true }))
}

async function openConflict(file) {
    const done = busy('Cargando conflicto…')
    try {
        const info = await call('repo:conflict-info', S.repo, file)
        S.conflictFile = file
        showCenter('conflict')
        openConflictResolver($('#conflict-view'), {
            repo: S.repo,
            file,
            info,
            onDone: async () => {
                await refresh()
                const next = S.snap.status.conflicted[0]
                if (next) openConflict(next.path)
                else {
                    closeCenter()
                    toast('Todos los conflictos están resueltos. Ya puedes completar la operación.', 'success', 7000)
                }
            },
            onClose: closeCenter,
        })
        renderWipPanel($('#panel'))
    } catch (e) { toastError(e) } finally { done() }
}

// ======================================================================
// Acciones de archivos, ramas, commits y stash
// ======================================================================

async function discardFiles(files) {
    const what = files.length === 1 ? `"${files[0]}"` : `${files.length} archivos`
    if (!await confirmBox(`¿Descartar los cambios de ${what}?`, 'Esta acción no se puede deshacer. Los archivos nuevos se borrarán.', { ok: 'Descartar', danger: true })) return
    act('Descartando…', () => call('repo:discard', S.repo, files))
}

async function workingFileMenu(f, staged) {
    const items = staged
        ? [{ id: 'unstage', label: 'Quitar del stage' }]
        : [{ id: 'stage', label: 'Preparar' }, { id: 'discard', label: 'Descartar cambios' }]
    items.push({ type: 'separator' },
        { id: 'history', label: 'Historial del archivo', enabled: f.code !== '?' },
        { id: 'blame', label: 'Blame', enabled: f.code !== '?' && f.code !== 'D' },
        { type: 'separator' },
        { id: 'lfs', label: 'Guardar con Git LFS…', enabled: f.code !== 'D' })
    const ignore = await ignoreFileMenuItems(f)
    if (ignore.length) items.push({ type: 'separator' }, ...ignore)
    items.push({ type: 'separator' },
        { id: 'copy', label: 'Copiar ruta' },
        { id: 'reveal', label: 'Abrir archivo' })
    const id = await contextMenu(items)
    if (id && id.startsWith('ign-')) return ignoreFileAction(id, f)
    if (id === 'lfs') lfsTrackFileDialog(f.path)
    if (id === 'stage') act('Preparando…', () => call('repo:stage', S.repo, [f.path]))
    if (id === 'unstage') act('Quitando…', () => call('repo:unstage', S.repo, [f.path]))
    if (id === 'discard') discardFiles([f.path])
    if (id === 'history') showFileHistory(f.path)
    if (id === 'blame') showBlame(f.path)
    if (id === 'copy') copy(f.path, 'Ruta copiada')
    if (id === 'reveal') call('app:reveal', `${S.repo}/${f.path}`)
}

async function checkoutBranch(name) {
    if (name === currentBranch()) return
    const wt = worktreeOfBranch(name)
    if (wt) {
        if (await confirmBox(`${name} está abierta en otro worktree`, `${wt.path}\n\nGit no permite tener la misma rama en dos carpetas a la vez. ¿Abrir ese worktree en una pestaña?`, { ok: 'Abrir worktree' })) openWorktree(wt)
        return
    }
    act(`Checkout ${name}…`, () => call('repo:checkout', S.repo, name), { success: `Ahora estás en ${name}`, undo: { kind: 'checkout', label: `checkout ${name}` } })
}

async function checkoutRemote(name) {
    const local = name.split('/').slice(1).join('/')
    const existed = S.snap.refs.local.some((b) => b.name === local)
    const ok = await act(`Checkout ${name}…`, () => call('repo:checkout-remote', S.repo, name),
        { success: existed ? `Ahora estás en ${local}` : `Rama local ${local} creada desde ${name}`, undo: { kind: 'checkout', label: `checkout ${local}` } })
    if (ok && !existed) {
        // Deshacer debería también borrar la rama local creada: lo convertimos en branch-create.
        const st = undoStacks()
        const last = st.undo[st.undo.length - 1]
        if (last && last.kind === 'checkout') Object.assign(last, { kind: 'branch-create', name: local, hash: last.after.hash, checkedOut: true })
    }
}

async function newBranchDialog(from) {
    const base = from ? (from.length === 40 ? short(from) : from) : (currentBranch() || 'HEAD')
    const v = await form({
        title: 'Nueva rama',
        message: `Se creará a partir de ${base}.`,
        fields: [
            { name: 'name', label: 'Nombre de la rama', placeholder: 'feature/mi-cambio', required: true },
            { name: 'checkout', label: 'Cambiar a la nueva rama', type: 'checkbox', value: true },
        ],
        ok: 'Crear rama',
    })
    if (!v) return
    const name = v.name.trim().replace(/\s+/g, '-')
    const before = await call('repo:head', S.repo)
    const ok = await act('Creando rama…', () => call('repo:create-branch', S.repo, { name, from, checkout: v.checkout }),
        { success: `Rama ${name} creada` })
    if (ok) {
        const b = S.snap.refs.local.find((x) => x.name === name)
        const after = await call('repo:head', S.repo)
        pushUndo({ kind: 'branch-create', label: `crear rama ${name}`, name, hash: b ? b.hash : after.hash, checkedOut: v.checkout, before, after })
    }
}

async function localBranchMenu(b) {
    const cur = currentBranch()
    const isCur = b.name === cur
    const flowable = /^(feature|release|hotfix)\//.test(b.name)
    const items = [
        { id: 'checkout', label: `Checkout ${b.name}`, enabled: !isCur },
        { type: 'separator' },
        { id: 'merge', label: `Merge ${b.name} en ${cur}`, enabled: !isCur && !!cur },
        { id: 'rebase', label: `Rebase ${cur} sobre ${b.name}`, enabled: !isCur && !!cur },
        { type: 'separator' },
        { id: 'push', label: 'Push', enabled: isCur },
        { id: 'pull', label: 'Pull', enabled: isCur && !!b.upstream },
        { id: 'pr', label: 'Crear pull request', enabled: isCur && !!S.forge && S.forge.kind !== 'none' && S.forge.kind !== 'other' },
        { id: 'compare', label: `Comparar con ${cur}`, enabled: !isCur && !!cur },
        { type: 'separator' },
        { id: 'branch', label: `Crear rama desde ${b.name}…` },
        worktreeOfBranch(b.name)
            ? { id: 'wt-open', label: 'Abrir su worktree' }
            : { id: 'wt-new', label: 'Abrir en un worktree nuevo…', enabled: !isCur },
        { id: 'rename', label: 'Renombrar…' },
        { id: 'copy', label: 'Copiar nombre' },
    ]
    if (flowable) items.push({ type: 'separator' }, { id: 'finish', label: `Git Flow: finalizar ${b.name}` })
    items.push({ type: 'separator' }, { id: 'delete', label: `Borrar ${b.name}`, enabled: !isCur })
    const id = await contextMenu(items)
    if (id === 'checkout') checkoutBranch(b.name)
    if (id === 'merge') mergeDialog(b.name)
    if (id === 'rebase' && await confirmBox(`¿Rebase de ${cur} sobre ${b.name}?`, 'Reescribe los commits de tu rama actual sobre la otra. No lo hagas con commits ya publicados que otros usen.', { ok: 'Rebase' })) {
        act('Rebase…', () => call('repo:rebase', S.repo, b.name), { success: 'Rebase completado', undo: { kind: 'head', label: `rebase sobre ${b.name}` } })
    }
    if (id === 'push') doPush()
    if (id === 'pull') doPull()
    if (id === 'pr') prCreate()
    if (id === 'compare') showCompare(cur, b.name)
    if (id === 'branch') newBranchDialog(b.name)
    if (id === 'wt-new') newWorktreeDialog(b.name)
    if (id === 'wt-open') openWorktree(worktreeOfBranch(b.name))
    if (id === 'rename') {
        const v = await form({ title: 'Renombrar rama', fields: [{ name: 'to', label: 'Nuevo nombre', value: b.name, required: true }], ok: 'Renombrar' })
        const to = v && v.to.trim()
        if (to && to !== b.name) {
            const ok = await act('Renombrando…', () => call('repo:rename-branch', S.repo, { from: b.name, to }))
            if (ok) pushUndo({ kind: 'branch-rename', label: `renombrar ${b.name}`, from: b.name, to })
        }
    }
    if (id === 'copy') copy(b.name)
    if (id === 'finish') flowFinish(b.name)
    if (id === 'delete') deleteBranch(b)
}

async function deleteBranch(b) {
    const v = await form({
        title: `Borrar rama ${b.name}`,
        message: 'Se borrará la rama local. Puedes deshacerlo con ⌘Z.',
        fields: [{ name: 'force', label: 'Forzar aunque tenga commits sin fusionar (-D)', type: 'checkbox' }],
        ok: 'Borrar',
        danger: true,
    })
    if (!v) return
    const ok = await act('Borrando rama…', () => call('repo:delete-branch', S.repo, { name: b.name, force: v.force }), { success: `Rama ${b.name} borrada` })
    if (ok) pushUndo({ kind: 'branch-delete', label: `borrar rama ${b.name}`, name: b.name, hash: b.hash })
}

async function remoteBranchMenu(b) {
    const cur = currentBranch()
    const id = await contextMenu([
        { id: 'checkout', label: `Checkout ${b.name}` },
        { id: 'merge', label: `Merge ${b.name} en ${cur}`, enabled: !!cur },
        { id: 'branch', label: `Crear rama desde ${b.name}…` },
        { id: 'compare', label: `Comparar con ${cur || 'HEAD'}` },
        { type: 'separator' },
        { id: 'delete', label: `Borrar ${b.name} del remoto` },
    ])
    if (id === 'compare') showCompare(cur || 'HEAD', b.name)
    if (id === 'checkout') checkoutRemote(b.name)
    if (id === 'merge') mergeDialog(b.name)
    if (id === 'branch') newBranchDialog(b.name)
    if (id === 'delete' && await confirmBox(`¿Borrar ${b.name} del servidor remoto?`, 'Se ejecutará git push --delete. Afecta a todo el equipo y no se puede deshacer desde aquí.', { ok: 'Borrar del remoto', danger: true })) {
        act('Borrando rama remota…', () => call('repo:delete-remote-branch', S.repo, b.name), { success: 'Rama remota borrada' })
    }
}

async function tagMenu(t) {
    const id = await contextMenu([
        { id: 'checkout', label: `Checkout ${t.name}` },
        { id: 'branch', label: `Crear rama desde ${t.name}…` },
        { id: 'copy', label: 'Copiar nombre' },
        { id: 'compare', label: `Comparar con ${currentBranch() || 'HEAD'}` },
        { type: 'separator' },
        ...S.snap.remotes.map((r) => ({ id: `push:${r.name}`, label: `Publicar en ${r.name}` })),
        ...S.snap.remotes.map((r) => ({ id: `rdel:${r.name}`, label: `Borrar de ${r.name}` })),
        { type: 'separator' },
        { id: 'delete', label: `Borrar tag ${t.name}` },
    ])
    if (id === 'compare') showCompare(t.name, currentBranch() || 'HEAD')
    if (id && id.startsWith('push:')) {
        const remote = id.slice(5)
        act('Publicando tag…', () => call('repo:push-tag', S.repo, { remote, name: t.name }), { success: `Tag ${t.name} publicado en ${remote}` })
    }
    if (id && id.startsWith('rdel:')) {
        const remote = id.slice(5)
        if (await confirmBox(`¿Borrar el tag ${t.name} de ${remote}?`, 'Afecta a todo el que use el remoto. El tag local se conserva.', { ok: 'Borrar del remoto', danger: true })) {
            act('Borrando tag remoto…', () => call('repo:delete-remote-tag', S.repo, { remote, name: t.name }), { success: `Tag borrado de ${remote}` })
        }
    }
    if (id === 'checkout') act('Checkout…', () => call('repo:checkout', S.repo, t.name), { undo: { kind: 'checkout', label: `checkout ${t.name}` } })
    if (id === 'branch') newBranchDialog(t.name)
    if (id === 'copy') copy(t.name)
    if (id === 'delete' && await confirmBox(`¿Borrar el tag ${t.name}?`, 'Solo se borra en local.', { ok: 'Borrar', danger: true })) {
        const ok = await act('Borrando tag…', () => call('repo:delete-tag', S.repo, t.name))
        if (ok) pushUndo({ kind: 'tag-delete', label: `borrar tag ${t.name}`, name: t.name, hash: t.hash })
    }
}

async function mergeDialog(ref) {
    const cur = currentBranch()
    const v = await form({
        title: `Merge ${ref} en ${cur}`,
        fields: [{
            name: 'mode',
            label: 'Tipo de merge',
            type: 'radio',
            value: 'default',
            options: [
                { value: 'default', label: 'Normal', hint: 'Fast-forward si se puede; si no, commit de merge' },
                { value: 'noff', label: 'Siempre commit de merge (--no-ff)', hint: 'Deja constancia de la rama en el historial' },
                { value: 'squash', label: 'Squash', hint: 'Junta todos los cambios en un único commit que haces tú después' },
            ],
        }],
        ok: 'Merge',
        width: 480,
    })
    if (!v) return
    const ok = await act(`Merge ${ref}…`, () => call('repo:merge', S.repo, { ref, noFF: v.mode === 'noff', squash: v.mode === 'squash' }),
        { success: v.mode === 'squash' ? 'Cambios preparados: revisa y haz commit' : `${ref} fusionada en ${cur}`, undo: { kind: 'head', label: `merge ${ref}` } })
    if (ok && v.mode === 'squash') { S.selected = WIP; draft().summary = `Squash de ${ref}`; renderPanel() }
}

async function commitMenu(c) {
    const cur = currentBranch()
    const id = await contextMenu([
        { id: 'branch', label: 'Crear rama aquí…' },
        { id: 'tag', label: 'Crear tag aquí…' },
        { id: 'checkout', label: 'Checkout de este commit (HEAD separado)' },
        { type: 'separator' },
        { id: 'cherry', label: `Cherry-pick en ${cur || 'HEAD'}` },
        { id: 'revert', label: 'Revertir este commit' },
        { id: 'rebase-i', label: `Rebase interactivo de ${cur || 'HEAD'} desde aquí…`, enabled: !!cur },
        bisectMenuItems(),
        {
            label: `Reset ${cur || 'HEAD'} a este commit`,
            submenu: [
                { id: 'reset-soft', label: 'Soft — conserva los cambios preparados' },
                { id: 'reset-mixed', label: 'Mixed — conserva los cambios sin preparar' },
                { id: 'reset-hard', label: 'Hard — descarta todos los cambios' },
            ],
        },
        { type: 'separator' },
        { id: 'compare-head', label: `Comparar con ${cur || 'HEAD'}` },
        { id: 'patch', label: 'Guardar como parche…' },
        { id: 'zip', label: 'Exportar como .zip…' },
        { type: 'separator' },
        { id: 'copy', label: 'Copiar SHA' },
        { id: 'copy-msg', label: 'Copiar mensaje' },
    ])
    if (id && id.startsWith('bisect-')) bisectMenuAction(id, c)
    if (id === 'compare-head') showCompare(c.hash, cur || 'HEAD')
    if (id === 'patch') savePatchDialog(c)
    if (id === 'zip') archiveDialog(c)
    if (id === 'branch') newBranchDialog(c.hash)
    if (id === 'tag') {
        const v = await form({
            title: `Crear tag en ${short(c.hash)}`,
            fields: [
                { name: 'name', label: 'Nombre del tag', placeholder: 'v1.0.0', required: true },
                { name: 'message', label: 'Mensaje (si lo rellenas, será un tag anotado)', type: 'textarea', rows: 2 },
            ],
            ok: 'Crear tag',
        })
        if (v) {
            const name = v.name.trim()
            const message = v.message.trim()
            const ok = await act('Creando tag…', () => call('repo:create-tag', S.repo, { name, hash: c.hash, message }), { success: 'Tag creado' })
            if (ok) pushUndo({ kind: 'tag-create', label: `crear tag ${name}`, name, hash: c.hash, message })
        }
    }
    if (id === 'checkout' && await confirmBox(`¿Checkout de ${short(c.hash)}?`, 'Quedarás en modo HEAD separado. Crea una rama si vas a hacer commits.', { ok: 'Checkout' })) {
        act('Checkout…', () => call('repo:checkout', S.repo, c.hash), { undo: { kind: 'checkout', label: `checkout ${short(c.hash)}` } })
    }
    if (id === 'cherry') act('Cherry-pick…', () => call('repo:cherry-pick', S.repo, c.hash), { success: 'Cherry-pick aplicado', undo: { kind: 'head', label: `cherry-pick ${short(c.hash)}` } })
    if (id === 'revert' && await confirmBox(`¿Revertir ${short(c.hash)}?`, `Se creará un commit nuevo que deshace "${c.subject}".`, { ok: 'Revertir' })) {
        act('Revirtiendo…', () => call('repo:revert', S.repo, c.hash), { success: 'Commit revertido', undo: { kind: 'head', label: `revert ${short(c.hash)}` } })
    }
    if (id === 'rebase-i') openInteractiveRebase(c.hash)
    if (id && id.startsWith('reset-')) {
        const mode = id.slice(6)
        const danger = mode === 'hard'
        if (await confirmBox(`¿Reset ${mode} de ${cur || 'HEAD'} a ${short(c.hash)}?`,
            danger ? 'Se perderán todos los cambios sin commit (eso no se puede deshacer). Los commits posteriores se pueden recuperar con ⌘Z.' : 'Los commits posteriores dejarán de estar en la rama, pero sus cambios se conservan.',
            { ok: `Reset ${mode}`, danger })) {
            act('Reset…', () => call('repo:reset', S.repo, { hash: c.hash, mode }), { undo: { kind: 'head', soft: mode === 'soft', label: `reset ${mode}` } })
        }
    }
    if (id === 'copy') copy(c.hash, 'SHA copiado')
    if (id === 'copy-msg') copy(c.subject, 'Mensaje copiado')
}

async function stashMenu(s) {
    const id = await contextMenu([
        { id: 'apply', label: 'Aplicar' },
        { id: 'pop', label: 'Pop (aplicar y borrar)' },
        { type: 'separator' },
        { id: 'drop', label: 'Borrar' },
    ])
    if (id === 'apply') act('Aplicando stash…', () => call('repo:stash-apply', S.repo, s.ref))
    if (id === 'pop') act('Aplicando stash…', () => call('repo:stash-pop', S.repo, s.ref))
    if (id === 'drop') dropStash(s)
}

async function dropStash(s) {
    if (await confirmBox(`¿Borrar ${s.ref}?`, s.subject, { ok: 'Borrar', danger: true })) {
        if (S.selected === s.hash) S.selected = WIP
        act('Borrando stash…', () => call('repo:stash-drop', S.repo, s.ref))
    }
}

async function stashDialog() {
    const st = S.snap.status
    if (!st.staged.length && !st.unstaged.length) return toast('No hay cambios que guardar en el stash.', 'info')
    const v = await form({
        title: 'Guardar cambios en stash',
        message: 'Aparta tus cambios para dejar el directorio limpio. Los recuperas luego con Pop.',
        fields: [
            { name: 'message', label: 'Descripción (opcional)', placeholder: 'A medias con el login' },
            { name: 'untracked', label: 'Incluir archivos nuevos', type: 'checkbox', value: true },
        ],
        ok: 'Guardar en stash',
    })
    if (!v) return
    act('Guardando stash…', () => call('repo:stash-save', S.repo, { message: v.message.trim(), includeUntracked: v.untracked }), { success: 'Cambios guardados en el stash' })
}

async function popStash() {
    if (!S.snap.stashes.length) return toast('No hay stashes.', 'info')
    act('Aplicando stash…', () => call('repo:stash-pop', S.repo), { success: 'Stash aplicado' })
}

async function addRemoteDialog() {
    const v = await form({
        title: 'Añadir remoto',
        fields: [
            { name: 'name', label: 'Nombre', value: S.snap.remotes.length ? '' : 'origin', required: true },
            { name: 'url', label: 'URL', placeholder: 'git@github.com:usuario/repo.git', required: true },
        ],
        ok: 'Añadir',
        width: 520,
    })
    if (v) {
        const ok = await act('Añadiendo remoto…', () => call('repo:add-remote', S.repo, { name: v.name.trim(), url: v.url.trim() }), { success: 'Remoto añadido' })
        if (ok) loadExtras()
    }
}

async function updateSubmodules() {
    const ok = await act('Actualizando submódulos…', () => call('repo:submodule-update', S.repo), { success: 'Submódulos actualizados' })
    if (ok) loadExtras()
}

// ---------- GitHub ----------

async function prMenu(p) {
    const id = await contextMenu([
        { id: 'checkout', label: `Checkout de #${p.number} (${p.headRefName})` },
        { id: 'open', label: 'Abrir en el navegador' },
        { id: 'copy', label: 'Copiar enlace' },
    ])
    if (id === 'checkout') prCheckout(p)
    if (id === 'open') call('app:open-external', p.url)
    if (id === 'copy') copy(p.url, 'Enlace copiado')
}

function prCheckout(p) {
    act(`Checkout de #${p.number}…`, () => call('repo:forge-pr-checkout', S.repo, p.number), { success: `Estás en la rama de #${p.number}`, undo: { kind: 'checkout', label: `checkout PR #${p.number}` } })
}

async function prCreate() {
    const cur = S.snap.refs.local.find((b) => b.current)
    if (!cur) return toast('Haz checkout de una rama para crear el pull request.', 'info')
    if (!S.forge) await loadExtras()
    if (cur && !cur.upstream) {
        if (!await confirmBox(`La rama ${cur.name} no está publicada.`, 'Hay que hacer push antes de crear el pull request. ¿Hacer push ahora?', { ok: 'Push y continuar' })) return
        const ok = await act('Push…', () => call('repo:push', S.repo, {}), { success: 'Rama publicada' })
        if (!ok) return
    }
    try {
        const url = await call('repo:forge-pr-url', S.repo, currentBranch())
        await call('app:open-external', url)
        toast('Se ha abierto el navegador para crear el pull request.', 'success')
    } catch (e) { toastError(e) }
}

async function openRepoWeb() {
    if (!S.forge) await loadExtras()
    if (!S.forge || !S.forge.web) return toast('El repositorio no tiene un remoto que se pueda abrir en el navegador.', 'info')
    call('app:open-external', S.forge.web)
}

async function prsAction() {
    if (!S.forge) await loadExtras()
    const f = S.forge || { kind: 'none' }
    if (!f.cli) {
        if (f.web) return toast('Para este servicio GitWise no puede listar los pull requests: se abre la web.', 'info', 6000) || call('app:open-external', f.web)
        return toast('Este repositorio no tiene un remoto de GitHub ni de GitLab.', 'info')
    }
    const lab = f.cli === 'glab'
    if (!f.installed) {
        return toast(lab ? 'Para ver los merge requests instala GitLab CLI (gitlab.com/gitlab-org/cli) y ejecuta "glab auth login".' : 'Para ver los pull requests instala GitHub CLI (cli.github.com) y ejecuta "gh auth login".', 'info', 9000)
    }
    if (!f.authed) return toast(`Inicia sesión con "${f.cli} auth login" en una terminal.`, 'warn', 9000)
    S.collapsed.prs = false
    S.prs = await call('repo:forge-prs', S.repo).catch((e) => { toastError(e); return S.prs })
    renderSidebar()
    const el = $('.sb-section[data-key="prs"]')
    if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

// ---------- Remotos ----------

async function doFetch() {
    const ok = await act('Fetch…', () => call('repo:fetch', S.repo), { success: 'Fetch completado' })
    if (ok) {
        markFetched()
        if (S.forge && S.forge.authed) loadExtras()
    }
}

async function doPull() {
    const mode = localStorage.getItem('pullMode') || 'merge'
    const ok = await act('Pull…', () => call('repo:pull', S.repo, { rebase: mode === 'rebase' }), { success: 'Pull completado', undo: { kind: 'head', label: 'pull' } })
    if (ok) markFetched()
}

async function doPush() {
    const cur = S.snap.refs.local.find((b) => b.current)
    if (cur && cur.behind && !cur.ahead) return toast('Tu rama está por detrás del remoto: haz pull primero.', 'warn')
    if (cur && cur.behind && cur.ahead) {
        const id = await contextMenu([
            { id: 'pull', label: 'Hacer pull primero (recomendado)' },
            { id: 'force', label: 'Forzar push (--force-with-lease)' },
        ])
        if (id === 'pull') return doPull()
        if (id !== 'force') return
        if (!await confirmBox('¿Forzar el push?', 'Sobrescribirás los commits del remoto que no tengas en local.', { ok: 'Forzar', danger: true })) return
        return act('Push forzado…', () => call('repo:push', S.repo, { force: true }), { success: 'Push forzado completado' })
    }
    act('Push…', () => call('repo:push', S.repo, {}), { success: 'Push completado' })
}

// Sincronizar al estilo SmartGit: pull y, si va bien, push.
async function doSync() {
    const cur = S.snap.refs.local.find((b) => b.current)
    if (!cur) return toast('HEAD no está en una rama.', 'warn')
    const mode = localStorage.getItem('pullMode') || 'merge'
    if (cur.upstream) {
        const ok = await act('Sincronizando: pull…', () => call('repo:pull', S.repo, { rebase: mode === 'rebase' }), { undo: { kind: 'head', label: 'pull' } })
        if (!ok) return
    }
    const ok = await act('Sincronizando: push…', () => call('repo:push', S.repo, {}), { success: 'Rama sincronizada con el remoto' })
    if (ok) markFetched()
}

async function pullMenu() {
    const mode = localStorage.getItem('pullMode') || 'merge'
    const id = await contextMenu([
        { id: 'pull', label: 'Pull ahora' },
        { type: 'separator' },
        { id: 'merge', label: `${mode === 'merge' ? '✓ ' : ''}Pull con merge (por defecto)` },
        { id: 'rebase', label: `${mode === 'rebase' ? '✓ ' : ''}Pull con rebase` },
    ])
    if (id === 'merge' || id === 'rebase') localStorage.setItem('pullMode', id)
    if (id === 'pull') doPull()
}

// ======================================================================
// Git Flow
// ======================================================================

async function flowInit() {
    const cfg = await call('flow:config', S.repo)
    const v = await form({
        title: 'Configurar Git Flow',
        message: 'Define las ramas y prefijos. Si la rama de desarrollo no existe, se crea desde la principal.',
        fields: [
            { name: 'main', label: 'Rama de producción', value: cfg.main, required: true },
            { name: 'develop', label: 'Rama de desarrollo', value: cfg.develop, required: true },
            { name: 'feature', label: 'Prefijo de features', value: cfg.feature, required: true },
            { name: 'release', label: 'Prefijo de releases', value: cfg.release, required: true },
            { name: 'hotfix', label: 'Prefijo de hotfixes', value: cfg.hotfix, required: true },
        ],
        ok: 'Guardar',
    })
    if (v) act('Configurando Git Flow…', () => call('flow:init', S.repo, v), { success: 'Git Flow listo' })
}

async function flowStart(type) {
    const cfg = await call('flow:config', S.repo)
    const base = type === 'hotfix' ? cfg.main : cfg.develop
    if (!cfg.branches.includes(base)) {
        if (await confirmBox(`No existe la rama "${base}".`, '¿Quieres configurar Git Flow ahora?', { ok: 'Configurar' })) flowInit()
        return
    }
    const v = await form({
        title: `Iniciar ${type}`,
        message: `Se creará ${cfg[type]}<nombre> a partir de ${base}.`,
        fields: [{ name: 'name', label: 'Nombre', placeholder: type === 'feature' ? 'login-con-google' : '1.2.0', required: true }],
        ok: 'Iniciar',
    })
    if (!v) return
    const name = v.name.trim().replace(/\s+/g, '-')
    const before = await call('repo:head', S.repo)
    const ok = await act(`Iniciando ${type}…`, () => call('flow:start', S.repo, { type, name }), { success: `${cfg[type]}${name} creada` })
    if (ok) {
        const after = await call('repo:head', S.repo)
        pushUndo({ kind: 'branch-create', label: `iniciar ${cfg[type]}${name}`, name: `${cfg[type]}${name}`, hash: after.hash, checkedOut: true, before, after })
    }
}

async function flowFinish(branch) {
    branch = branch || currentBranch()
    const cfg = await call('flow:config', S.repo)
    let type = null
    for (const t of ['feature', 'release', 'hotfix']) if (branch && branch.startsWith(cfg[t])) type = t
    if (!type) {
        const candidates = S.snap.refs.local.filter((b) => [cfg.feature, cfg.release, cfg.hotfix].some((p) => b.name.startsWith(p)))
        if (!candidates.length) return toast('No hay ramas feature/, release/ ni hotfix/ que finalizar.', 'info')
        const id = await contextMenu(candidates.map((b) => ({ id: b.name, label: `Finalizar ${b.name}` })))
        if (!id) return
        return flowFinish(id)
    }
    const targets = type === 'feature' ? cfg.develop : `${cfg.main} y ${cfg.develop}`
    const fields = [{ name: 'del', label: `Borrar ${branch} al terminar`, type: 'checkbox', value: true }]
    if (type !== 'feature') fields.unshift({ name: 'tag', label: `Tag en ${cfg.main} (opcional)`, value: branch.slice(cfg[type].length), placeholder: 'v1.2.0' })
    const st = S.snap.status
    if (st.staged.length || st.unstaged.length) return toast('Tienes cambios sin commit. Haz commit o stash antes de finalizar.', 'warn')
    const v = await form({ title: `Finalizar ${branch}`, message: `Se fusionará (--no-ff) en ${targets}.`, fields, ok: 'Finalizar' })
    if (!v) return
    const done = busy(`Finalizando ${branch}…`)
    try {
        const r = await call('flow:finish', S.repo, { branch, deleteBranch: v.del, tag: (v.tag || '').trim() || null })
        done()
        if (r.conflict) toast(`Conflictos al fusionar en ${r.target}. Resuélvelos, completa el merge y vuelve a finalizar.`, 'warn', 10000)
        else toast(`${branch} finalizada en ${r.targets.join(' y ')}`, 'success')
    } catch (e) {
        done()
        toastError(e)
    }
    S.selected = WIP
    refresh()
}

async function flowMenu() {
    const cur = currentBranch() || ''
    const id = await contextMenu([
        { id: 'feature', label: 'Iniciar feature…' },
        { id: 'release', label: 'Iniciar release…' },
        { id: 'hotfix', label: 'Iniciar hotfix…' },
        { type: 'separator' },
        { id: 'finish', label: /^(feature|release|hotfix)\//.test(cur) ? `Finalizar ${cur}…` : 'Finalizar una rama…' },
        { type: 'separator' },
        { id: 'init', label: 'Configurar Git Flow…' },
    ])
    if (['feature', 'release', 'hotfix'].includes(id)) flowStart(id)
    if (id === 'finish') flowFinish()
    if (id === 'init') flowInit()
}

// ======================================================================
// Paneles redimensionables
// ======================================================================

function initResizers() {
    const sizes = JSON.parse(localStorage.getItem('panelSizes') || '{}')
    const sidebar = $('#sidebar')
    const panel = $('#panel')
    if (sizes.sidebar) sidebar.style.width = `${sizes.sidebar}px`
    if (sizes.panel) panel.style.width = `${sizes.panel}px`
    for (const r of $$('.resizer')) {
        r.addEventListener('mousedown', (e) => {
            e.preventDefault()
            const which = r.dataset.resize
            const target = which === 'sidebar' ? sidebar : panel
            const startX = e.clientX
            const startW = target.getBoundingClientRect().width
            r.classList.add('active')
            document.body.classList.add('resizing')
            const move = (ev) => {
                const dx = ev.clientX - startX
                const w = Math.max(180, Math.min(620, which === 'sidebar' ? startW + dx : startW - dx))
                target.style.width = `${w}px`
            }
            const up = () => {
                r.classList.remove('active')
                document.body.classList.remove('resizing')
                document.removeEventListener('mousemove', move)
                document.removeEventListener('mouseup', up)
                sizes[which] = Math.round(target.getBoundingClientRect().width)
                localStorage.setItem('panelSizes', JSON.stringify(sizes))
            }
            document.addEventListener('mousemove', move)
            document.addEventListener('mouseup', up)
        })
    }
}

// ======================================================================
// Enlaces de acciones y arranque
// ======================================================================

const ACTIONS = {
    open: chooseAndOpen,
    'open-path': (p) => openRepo(p),
    clone: cloneDialog,
    init: initDialog,
    close: () => { if (S.repo) closeTab(S.repo) },
    refresh: () => refresh(),
    fetch: () => S.repo && doFetch(),
    pull: () => S.repo && doPull(),
    push: () => S.repo && doPush(),
    branch: () => S.repo && newBranchDialog(),
    stash: () => S.repo && stashDialog(),
    pop: () => S.repo && popStash(),
    undo: () => S.repo && undoLast(),
    redo: () => S.repo && redoLast(),
    'add-remote': () => S.repo && addRemoteDialog(),
    reveal: () => S.repo && call('app:reveal', S.repo),
    terminal: () => S.repo && call('app:terminal', S.repo).catch(toastError),
    'flow-menu': () => S.repo && flowMenu(),
    'flow-init': () => S.repo && flowInit(),
    'flow-start': (type) => S.repo && flowStart(type),
    'flow-finish': () => S.repo && flowFinish(),
    prs: () => S.repo && prsAction(),
    'pr-create': () => S.repo && prCreate(),
    'submodules-update': () => S.repo && updateSubmodules(),
    lfs: () => S.repo && lfsDialog(),
    'worktree-new': () => S.repo && newWorktreeDialog(),
    'workspace-new': () => workspaceDialog(),
    'workspace-add': () => S.repo && addCurrentRepoToWorkspace(),
    palette: () => openPalette(),
    search: () => { if (S.repo) { closeCenter(); $('#commit-search').focus(); $('#commit-search').select() } },
    theme: () => toggleTheme(),
    settings: () => settingsDialog(),
    profile: () => profileDialog(),
    sync: () => S.repo && doSync(),
    reflog: () => S.repo && showReflog(),
    compare: () => S.repo && compareDialog(),
    bisect: () => S.repo && bisectStartDialog(),
    clean: () => S.repo && cleanDialog(),
    'apply-patch': () => S.repo && applyPatchDialog(),
    remotes: () => S.repo && remotesAction(),
    'push-tags': () => S.repo && pushTagsAction(),
    'edit-gitignore': () => S.repo && editGitignore(),
    'find-file': () => S.repo && findFile(),
    'open-web': () => S.repo && openRepoWeb(),
    'check-update': () => checkForUpdates({ manual: true }),
}

document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]')
    if (btn && !btn.disabled && ACTIONS[btn.dataset.action]) ACTIONS[btn.dataset.action]()
})

$('[data-action="pull"]').addEventListener('contextmenu', (e) => { e.preventDefault(); if (S.repo) pullMenu() })
$('#home-tab').addEventListener('click', showWelcome)
$('#branch-picker').addEventListener('click', () => openPalette('branches'))
$('#recent-filter').addEventListener('input', debounce(renderRecent, 100))

gitwise.onMenu((action, payload) => { if (ACTIONS[action]) ACTIONS[action](payload) })
gitwise.onFocus(debounce(() => { if (S.repo) refresh({ quiet: true }) }, 300))
// Cambios en disco (editor, terminal…): refresca sin esperar a que la ventana recupere el foco.
gitwise.onRepoChanged((repo) => { if (repo === S.repo && !$('#modal-root').children.length) refresh({ quiet: true }) })

$('#sidebar-filter').addEventListener('input', debounce((e) => { S.filter = e.target.value; renderSidebar() }, 120))

const searchInput = $('#commit-search')
searchInput.addEventListener('input', debounce(() => { S.search = searchInput.value; if (S.snap) renderGraph() }, 120))
searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); nextSearchMatch(e.shiftKey) }
    if (e.key === 'Escape') { searchInput.value = ''; S.search = ''; renderGraph(); searchInput.blur() }
})
$('#search-clear').addEventListener('click', () => { searchInput.value = ''; S.search = ''; renderGraph() })

const typing = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)

document.addEventListener('keydown', (e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey
    if (e.key === 'Escape' && S.center !== 'graph' && !$('#modal-root').children.length) closeCenter()
    // ⌘Z / ⇧⌘Z deshacen acciones git cuando no se está escribiendo en un campo de texto.
    if (mod && e.key.toLowerCase() === 'z' && !typing() && S.repo && !$('#modal-root').children.length) {
        e.preventDefault()
        if (e.shiftKey) redoLast()
        else undoLast()
    }
    if (!isMac && e.ctrlKey && e.key.toLowerCase() === 'y' && !typing() && S.repo) { e.preventDefault(); redoLast() }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && S.repo && S.center === 'graph' && !typing() && !$('#modal-root').children.length) {
        e.preventDefault()
        const i = S.rows.findIndex((c) => c.hash === S.selected)
        const n = S.rows[Math.max(0, Math.min(S.rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
        if (n) selectCommit(n.hash, false)
        const row = $(`.commit-row[data-hash="${n && n.hash}"]`)
        if (row) row.scrollIntoView({ block: 'nearest' })
    }
})

// ---------- Arranque ----------

document.body.classList.add(`platform-${gitwise.platform}`)
$('#palette-kbd').textContent = isMac ? '⌘K' : 'Ctrl+K'
hydrateIcons()
applyTheme()
initResizers()
scheduleAutoFetch()
if (Prefs.get('checkUpdates', true)) setTimeout(() => checkForUpdates(), 8000)
call('app:git-version').then((v) => { $('#git-version').textContent = v }).catch(() => {
    $('#git-version').textContent = '⚠ No se encontró git en el sistema. Instálalo para usar GitWise.'
})

// Restaurar las pestañas de la sesión anterior.
const lastActive = localStorage.getItem('activeTab')
if (lastActive && Tabs.list.includes(lastActive)) openRepo(lastActive)
else showWelcome()
renderTabs()
