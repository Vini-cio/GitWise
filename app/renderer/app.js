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
    center: 'graph', // graph | diff | conflict
    diff: null, // { kind, file, ... } del diff abierto
    diffMode: localStorage.getItem('diffMode') || 'inline',
    filter: '',
    collapsed: JSON.parse(localStorage.getItem('collapsed') || '{}'),
    commitDraft: { summary: '', body: '', amend: false },
    refreshing: false,
}

const call = (ch, ...a) => gitwise.call(ch, ...a)
const short = (hash) => (hash || '').slice(0, 7)
const currentBranch = () => S.snap && S.snap.head.branch

// ======================================================================
// Bienvenida
// ======================================================================

async function showWelcome() {
    S.repo = null
    S.snap = null
    document.title = 'GitWise'
    $('#repo').classList.add('hidden')
    $('#welcome').classList.remove('hidden')
    const list = $('#recent-list')
    list.innerHTML = ''
    const recent = await call('app:recent')
    if (!recent.length) list.append(h('li.muted', { text: 'Todavía no has abierto ningún repositorio.' }))
    for (const r of recent) {
        const name = r.split(/[\\/]/).pop()
        list.append(h('li', {
            onclick: () => openRepo(r),
            oncontextmenu: async (e) => {
                e.preventDefault()
                const id = await contextMenu([{ id: 'open', label: 'Abrir' }, { id: 'reveal', label: 'Mostrar carpeta' }, { type: 'separator' }, { id: 'remove', label: 'Quitar de recientes' }])
                if (id === 'open') openRepo(r)
                if (id === 'reveal') call('app:reveal', r)
                if (id === 'remove') { await call('app:remove-recent', r); showWelcome() }
            },
        }, h('span.recent-ico', { text: '⑂' }), h('div', {}, h('b', { text: name }), h('small', { text: r }))))
    }
}

async function openRepo(dir) {
    const done = busy('Abriendo repositorio…')
    try {
        const root = await call('repo:open', dir)
        S.repo = root
        S.selected = WIP
        S.center = 'graph'
        S.diff = null
        S.commitDraft = { summary: '', body: '', amend: false }
        $('#welcome').classList.add('hidden')
        $('#repo').classList.remove('hidden')
        await refresh()
    } catch (e) {
        toastError(e)
    } finally { done() }
}

async function chooseAndOpen() {
    const dir = await call('app:pick-folder', { title: 'Abrir repositorio' })
    if (dir) openRepo(dir)
}

async function cloneDialog() {
    const v = await form({
        title: 'Clonar repositorio',
        fields: [
            { name: 'url', label: 'URL del repositorio', placeholder: 'https://github.com/usuario/repo.git  o  git@github.com:usuario/repo.git', required: true },
            { name: 'parent', label: 'Carpeta donde clonarlo', type: 'folder', required: true, value: localStorage.getItem('cloneParent') || '' },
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
        ],
        ok: 'Crear',
        width: 520,
    })
    if (!v) return
    try {
        const root = await call('repo:init', { dir: v.dir, branch: v.branch.trim() })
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
    try {
        const snap = await call('repo:snapshot', S.repo, {})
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
        await renderPanel()
        // Si el diff abierto ya no aplica (p. ej. el archivo ya no tiene cambios), lo cerramos.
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
async function act(label, fn, { success, refreshAfter = true } = {}) {
    const done = busy(label)
    let ok = false
    try {
        await fn()
        ok = true
        if (success) toast(success, 'success')
    } catch (e) {
        if (refreshAfter) await refresh({ quiet: true })
        if (S.snap && S.snap.status.conflicted.length) {
            toast(`Hay ${S.snap.status.conflicted.length} archivo(s) en conflicto. Resuélvelos en el panel derecho.`, 'warn', 9000)
            S.selected = WIP
            await renderPanel()
        } else {
            toastError(e)
        }
        return false
    } finally { done() }
    if (ok && refreshAfter) await refresh()
    return ok
}

// ======================================================================
// Barra superior y banner de operación
// ======================================================================

function renderToolbar() {
    const { snap } = S
    $('#repo-name').textContent = snap.name
    const head = snap.head
    $('#repo-branch').textContent = head.branch ? head.branch : head.detached ? `HEAD separado (${short(head.hash)})` : 'sin commits'
    $('#repo-branch').classList.toggle('detached', !!head.detached)
    const cur = snap.refs.local.find((b) => b.current)
    $('#ahead-count').textContent = cur && cur.ahead ? cur.ahead : ''
    $('#behind-count').textContent = cur && cur.behind ? cur.behind : ''
}

function renderBanner() {
    const el = $('#op-banner')
    const { op } = S.snap.operation
    const conflicts = S.snap.status.conflicted.length
    if (!op && !conflicts) { el.classList.add('hidden'); return }
    const names = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert' }
    el.classList.remove('hidden')
    el.innerHTML = ''
    const msg = conflicts
        ? `${names[op] || 'Operación'} en curso · ${conflicts} archivo(s) en conflicto`
        : `${names[op]} en curso · todos los conflictos resueltos`
    el.append(h('span', { text: `⚠ ${msg}` }))
    const actions = h('div.op-actions')
    if (op) {
        if (!conflicts) {
            if (op === 'merge') {
                actions.append(h('button.primary', {
                    text: 'Completar merge',
                    onclick: () => { S.selected = WIP; renderPanel().then(() => { const s = $('#commit-summary'); if (s) s.focus() }) },
                }))
            } else {
                actions.append(h('button.primary', {
                    text: `Continuar ${names[op].toLowerCase()}`,
                    onclick: () => act('Continuando…', () => call('repo:continue', S.repo, op)),
                }))
            }
        }
        actions.append(h('button.danger', {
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

function renderSidebar() {
    const box = $('#sidebar-content')
    box.innerHTML = ''
    const { refs, stashes, remotes } = S.snap
    const q = S.filter.toLowerCase()
    const match = (n) => !q || n.toLowerCase().includes(q)

    const section = (key, title, count, children, extra) => {
        const collapsed = S.collapsed[key] && !q
        const el = h('div.sb-section', {},
            h('div.sb-head', { onclick: () => sectionToggle(key) },
                h('span.caret', { text: collapsed ? '▸' : '▾' }),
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
                    h('span.caret', { text: collapsed ? '▸' : '▾' }), h('span.ico', { text: '📁' }), h('span.name', { text: n.folder })),
                collapsed ? null : h('div.sb-sub', {}, renderTree(n.items, fk, mk)))
        }
        return mk(n)
    })

    // Locales
    const locals = refs.local.filter((b) => match(b.name)).map((b) => ({ ...b, display: b.name }))
    section('local', 'LOCAL', refs.local.length, renderTree(groupByFolder(locals), 'local', (b) =>
        h(`div.sb-item.branch${b.current ? '.current' : ''}`, {
            title: b.upstream ? `${b.name} → ${b.upstream}` : `${b.name} (sin upstream)`,
            onclick: () => selectCommit(b.hash, true),
            ondblclick: () => checkoutBranch(b.name),
            oncontextmenu: (e) => { e.preventDefault(); localBranchMenu(b) },
        },
        h('span.ico', { text: b.current ? '✓' : '⑂' }),
        h('span.name', { text: b.display }),
        b.ahead ? h('span.badge.ahead', { text: `↑${b.ahead}` }) : null,
        b.behind ? h('span.badge.behind', { text: `↓${b.behind}` }) : null,
        b.gone ? h('span.badge.gone', { text: 'gone', title: 'La rama remota ya no existe' }) : null)))

    // Remotos
    const remoteChildren = []
    for (const r of remotes) {
        const list = refs.remote.filter((b) => b.name.startsWith(`${r.name}/`) && match(b.name))
            .map((b) => ({ ...b, display: b.name.slice(r.name.length + 1) }))
        const key = `remote:${r.name}`
        const collapsed = S.collapsed[key] && !q
        remoteChildren.push(h('div.sb-folder', {},
            h('div.sb-item.folder', {
                title: r.url,
                onclick: () => sectionToggle(key),
            }, h('span.caret', { text: collapsed ? '▸' : '▾' }), h('span.ico', { text: '☁' }), h('span.name', { text: r.name })),
            collapsed ? null : h('div.sb-sub', {}, renderTree(groupByFolder(list), key, (b) =>
                h('div.sb-item.branch', {
                    onclick: () => selectCommit(b.hash, true),
                    ondblclick: () => checkoutRemote(b.name),
                    oncontextmenu: (e) => { e.preventDefault(); remoteBranchMenu(b) },
                }, h('span.ico', { text: '⑂' }), h('span.name', { text: b.display }))))))
    }
    section('remote', 'REMOTOS', remotes.length, remoteChildren,
        h('button.sb-add', { title: 'Añadir remoto', text: '+', onclick: (e) => { e.stopPropagation(); addRemoteDialog() } }))

    // Tags
    const tags = refs.tags.filter((t) => match(t.name))
    section('tags', 'TAGS', refs.tags.length, tags.map((t) => h('div.sb-item', {
        onclick: () => selectCommit(t.hash, true),
        oncontextmenu: async (e) => {
            e.preventDefault()
            const id = await contextMenu([
                { id: 'checkout', label: `Checkout ${t.name}` },
                { id: 'branch', label: `Crear rama desde ${t.name}…` },
                { type: 'separator' },
                { id: 'delete', label: `Borrar tag ${t.name}` },
            ])
            if (id === 'checkout') act('Checkout…', () => call('repo:checkout', S.repo, t.name))
            if (id === 'branch') newBranchDialog(t.name)
            if (id === 'delete' && await confirmBox(`¿Borrar el tag ${t.name}?`, 'Solo se borra en local.', { ok: 'Borrar', danger: true })) {
                act('Borrando tag…', () => call('repo:delete-tag', S.repo, t.name))
            }
        },
    }, h('span.ico', { text: '🏷' }), h('span.name', { text: t.name }))))

    // Stashes
    section('stash', 'STASHES', stashes.length, stashes.filter((s) => match(s.subject)).map((s) => h(`div.sb-item${S.selected === s.hash ? '.selected' : ''}`, {
        title: s.ref,
        onclick: () => selectCommit(s.hash, false),
        oncontextmenu: (e) => { e.preventDefault(); stashMenu(s) },
    }, h('span.ico', { text: '⊟' }), h('span.name', { text: s.subject }))))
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
        // Si la rama local apunta al mismo commit, lo marcamos en su píldora en vez de duplicarla.
        const localName = r.name.split('/').slice(1).join('/')
        if (localNames.get(localName) === r.hash) {
            const pill = map.get(r.hash).find((p) => p.type === 'local' && p.name === localName)
            if (pill) { pill.synced = (pill.synced || []).concat(r.name.split('/')[0]); continue }
        }
        add(r.hash, { type: 'remote', name: r.name })
    }
    for (const t of refs.tags) add(t.hash, { type: 'tag', name: t.name })
    if (head.detached) add(head.hash, { type: 'head', name: 'HEAD' })
    return map
}

function renderGraph() {
    const body = $('#graph-body')
    const { rows, layout } = S
    const { svg, width } = renderGraphSvg(rows, layout, { selected: S.selected, headHash: S.snap.head.hash })
    const graphW = Math.max(width, 60)
    $('#graph-view').style.setProperty('--graph-w', `${graphW}px`)
    const refMap = refsByHash()
    const st = S.snap.status
    const frag = document.createDocumentFragment()
    const svgWrap = h('div.graph-svg-wrap', { html: svg })
    frag.append(svgWrap)

    rows.forEach((c) => {
        const refsCell = h('div.col-refs')
        if (c.wip) {
            refsCell.append(h('span.pill.wip', { text: 'WIP' }))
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
            msgCell = h('div.col-msg', {}, h('span.wip-text', { text: S.commitDraft.summary || '// WIP' }), h('span.muted', { text: `  ${parts.join(' · ') || 'sin cambios'}` }))
        } else {
            msgCell = h('div.col-msg', { title: c.subject }, c.subject)
        }
        const row = h(`div.commit-row${c.hash === S.selected ? '.selected' : ''}${c.wip ? '.wip' : ''}`, {
            'data-hash': c.hash,
            onclick: () => selectCommit(c.hash, false),
            oncontextmenu: (e) => { e.preventDefault(); if (!c.wip) commitMenu(c) },
        },
        refsCell,
        h('div.col-graph'),
        msgCell,
        h('div.col-author', {}, c.wip ? '' : h('span.avatar', { text: initials(c.author), style: { background: avatarColor(c.email) }, title: `${c.author} <${c.email}>` }), c.wip ? '' : c.author),
        h('div.col-date', { title: c.wip ? '' : fullDate(c.time) }, c.wip ? '' : timeAgo(c.time)))
        frag.append(row)
    })
    body.innerHTML = ''
    body.append(frag)
    if (!rows.length) body.append(h('div.empty-graph', { text: 'El repositorio no tiene commits todavía.' }))
}

function refPill(r) {
    if (r.type === 'local') {
        return h(`span.pill.local${r.current ? '.current' : ''}`, {
            title: `${r.name}${r.synced ? ` (sincronizada con ${r.synced.join(', ')})` : ''}\nDoble clic para hacer checkout`,
            ondblclick: (e) => { e.stopPropagation(); checkoutBranch(r.name) },
            oncontextmenu: (e) => { e.preventDefault(); e.stopPropagation(); localBranchMenu(r.branch) },
        }, r.current ? '✓ ' : '', r.name, r.synced ? h('span.pill-cloud', { text: ' ☁' }) : null)
    }
    if (r.type === 'remote') {
        return h('span.pill.remote', {
            title: `${r.name}\nDoble clic para hacer checkout`,
            ondblclick: (e) => { e.stopPropagation(); checkoutRemote(r.name) },
            oncontextmenu: (e) => { e.preventDefault(); e.stopPropagation(); remoteBranchMenu(r) },
        }, '☁ ', r.name)
    }
    if (r.type === 'tag') return h('span.pill.tag', { title: r.name }, '🏷 ', r.name)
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
        toast('Ese commit está fuera de los últimos cargados en el gráfico.', 'info')
    }
    // Repintamos solo el SVG para mover el anillo de selección.
    const { svg } = renderGraphSvg(S.rows, S.layout, { selected: hash, headHash: S.snap.head.hash })
    const wrap = $('.graph-svg-wrap')
    if (wrap) wrap.innerHTML = svg
    if (S.center !== 'graph') closeCenter()
    renderSidebar()
    renderPanel()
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
        panel.append(h('div.panel-empty', { text: e.message }))
        return
    }
    if (S.selected !== hash) return // cambió la selección mientras cargaba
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
    h(`span.fstatus.s-${code === '?' ? 'n' : code}`, { text: code === '?' ? '+' : code, title: STATUS_LABELS[code] || code }),
    h('span.fname', {}, h('span', { text: name }), dir ? h('span.fdir', { text: ` ${dir}` }) : null),
    h('span.factions', {}, actions.map((a) => h(`button.mini${a.danger ? '.danger' : ''}`, {
        text: a.label,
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
        h('div.panel-title', { text: total ? `${total} archivo(s) con cambios` : 'Directorio de trabajo limpio' }),
        h('div.panel-sub', { text: `en ${currentBranch() || (S.snap.head.hash ? short(S.snap.head.hash) : 'repositorio vacío')}` })))

    const isOpen = (kind, file) => S.center === 'diff' && S.diff && S.diff.kind === kind && S.diff.file === file

    if (st.conflicted.length) {
        panel.append(h('div.files-head.conflict', {}, h('span', { text: `En conflicto (${st.conflicted.length})` })))
        const list = h('div.file-list')
        for (const f of st.conflicted) {
            list.append(fileRow({ ...f, code: 'U' }, {
                selected: S.center === 'conflict' && S.conflictFile === f.path,
                onclick: () => openConflict(f.path),
                actions: [{ label: 'Resolver', title: 'Abrir el editor de conflictos', run: () => openConflict(f.path) }],
            }))
        }
        panel.append(list)
    }

    // Sin preparar
    const unstagedHead = h('div.files-head', {}, h('span', { text: `Sin preparar (${st.unstaged.length})` }))
    if (st.unstaged.length) {
        unstagedHead.append(h('div.files-head-actions', {},
            h('button.mini.danger', { text: 'Descartar todo', onclick: () => discardFiles(st.unstaged.map((f) => f.path)) }),
            h('button.mini', { text: 'Preparar todo', onclick: () => act('Preparando…', () => call('repo:stage-all', S.repo)) })))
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
                { label: '↺', title: 'Descartar cambios', danger: true, run: () => discardFiles([f.path]) },
                { label: 'Preparar', title: 'Añadir al stage', run: () => act('Preparando…', () => call('repo:stage', S.repo, [f.path])) },
            ],
        }))
    }
    if (!st.unstaged.length) ul.append(h('div.file-empty', { text: 'Nada por aquí' }))
    panel.append(ul)

    // Preparados
    const stagedHead = h('div.files-head', {}, h('span', { text: `Preparados (${st.staged.length})` }))
    if (st.staged.length) {
        stagedHead.append(h('div.files-head-actions', {},
            h('button.mini', { text: 'Quitar todo', onclick: () => act('Quitando…', () => call('repo:unstage-all', S.repo)) })))
    }
    panel.append(stagedHead)
    const sl = h('div.file-list')
    for (const f of st.staged) {
        sl.append(fileRow(f, {
            selected: isOpen('staged', f.path),
            onclick: () => showDiff({ kind: 'staged', file: f.path, orig: f.orig }),
            menu: () => workingFileMenu(f, true),
            actions: [{ label: 'Quitar', title: 'Quitar del stage', run: () => act('Quitando…', () => call('repo:unstage', S.repo, [f.path])) }],
        }))
    }
    if (!st.staged.length) sl.append(h('div.file-empty', { text: 'Prepara archivos para hacer commit' }))
    panel.append(sl)

    // Caja de commit
    const draft = S.commitDraft
    if (op.op && op.mergeMsg && !draft.summary) {
        const [first, ...rest] = op.mergeMsg.split('\n')
        draft.summary = first
        draft.body = rest.join('\n').trim()
    }
    const summary = h('input#commit-summary', { type: 'text', placeholder: 'Resumen del commit (obligatorio)', maxlength: 200, spellcheck: true })
    summary.value = draft.summary
    const counter = h('span.char-count')
    const bodyEl = h('textarea#commit-body', { placeholder: 'Descripción (opcional)', rows: 4 })
    bodyEl.value = draft.body
    const amend = h('input', { type: 'checkbox' })
    amend.checked = draft.amend
    const btn = h('button.primary.commit-btn')
    const updateBtn = () => {
        const n = summary.value.length
        counter.textContent = n ? String(72 - n) : ''
        counter.classList.toggle('over', n > 72)
        const can = summary.value.trim() && (st.staged.length || amend.checked || (op.op && !st.conflicted.length))
        btn.disabled = !can || st.conflicted.length > 0
        btn.textContent = st.conflicted.length
            ? 'Resuelve los conflictos primero'
            : amend.checked
                ? 'Modificar el último commit'
                : `Commit${st.staged.length ? ` de ${st.staged.length} archivo(s)` : ''} en ${currentBranch() || 'HEAD'}`
        const wipText = $('.commit-row.wip .wip-text')
        if (wipText) wipText.textContent = summary.value || '// WIP'
    }
    summary.addEventListener('input', () => { draft.summary = summary.value; updateBtn() })
    bodyEl.addEventListener('input', () => { draft.body = bodyEl.value })
    amend.addEventListener('change', async () => {
        draft.amend = amend.checked
        if (amend.checked && !summary.value.trim() && S.snap.head.hash) {
            const msg = await call('repo:last-message', S.repo)
            const [first, ...rest] = msg.split('\n')
            summary.value = draft.summary = first
            bodyEl.value = draft.body = rest.join('\n').trim()
        }
        updateBtn()
    })
    const doCommit = async () => {
        if (btn.disabled) return
        const message = summary.value.trim() + (bodyEl.value.trim() ? `\n\n${bodyEl.value.trim()}` : '')
        const ok = await act('Haciendo commit…', () => call('repo:commit', S.repo, { message, amend: amend.checked }), { success: 'Commit creado' })
        if (ok) {
            S.commitDraft = { summary: '', body: '', amend: false }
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
        h('label.check', { title: 'Reescribe el último commit con los cambios preparados' }, amend, h('span', { text: 'Amend (modificar el último commit)' })),
        btn,
        h('div.hint', { text: '⌘/Ctrl + Enter para hacer commit' })))
    updateBtn()
    panel.scrollTop = keepScroll
}

function renderCommitPanel(panel, d) {
    panel.innerHTML = ''
    const stash = S.snap.stashes.find((s) => s.hash === d.hash)
    const [subject, ...rest] = d.message.split('\n')
    const head = h('div.commit-detail', {},
        h('div.cd-top', {},
            h('span.sha', { text: stash ? stash.ref : short(d.hash), title: 'Copiar SHA', onclick: () => copy(d.hash, 'SHA copiado') }),
            d.parents.length ? h('span.muted', {}, 'padre: ', ...d.parents.map((p) => h('a.sha-link', { text: short(p), onclick: () => selectCommit(p, true) }))) : h('span.muted', { text: 'commit raíz' })),
        h('div.cd-subject', { text: subject }),
        rest.join('\n').trim() ? h('pre.cd-body', { text: rest.join('\n').trim() }) : null,
        h('div.cd-author', {},
            h('span.avatar.big', { text: initials(d.author), style: { background: avatarColor(d.email) } }),
            h('div', {},
                h('b', { text: d.author }), h('span.muted', { text: ` <${d.email}>` }),
                h('div.muted.small', { text: `escrito ${fullDate(d.time)}` }),
                d.committer !== d.author ? h('div.muted.small', { text: `commit por ${d.committer} ${timeAgo(d.committerTime)}` }) : null)))
    panel.append(head)
    if (stash) {
        panel.append(h('div.row-actions', {},
            h('button.secondary', { text: 'Aplicar', onclick: () => act('Aplicando stash…', () => call('repo:stash-apply', S.repo, stash.ref)) }),
            h('button.secondary', { text: 'Pop', onclick: () => act('Aplicando stash…', () => call('repo:stash-pop', S.repo, stash.ref)) }),
            h('button.danger', { text: 'Borrar', onclick: () => dropStash(stash) })))
    }
    const parent = d.parents[0] || null
    panel.append(h('div.files-head', {}, h('span', { text: `${d.files.length} archivo(s) cambiados${d.parents.length > 1 ? ' (respecto al primer padre)' : ''}` })))
    const list = h('div.file-list')
    for (const f of d.files) {
        list.append(fileRow(f, {
            selected: S.center === 'diff' && S.diff && S.diff.kind === 'commit' && S.diff.hash === d.hash && S.diff.file === f.path,
            onclick: () => showDiff({ kind: 'commit', file: f.path, orig: f.orig, hash: d.hash, parent, code: f.code }),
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
// Vista central: diff y conflictos
// ======================================================================

function showCenter(which) {
    S.center = which
    $('#graph-view').classList.toggle('hidden', which !== 'graph')
    $('#diff-view').classList.toggle('hidden', which !== 'diff')
    $('#conflict-view').classList.toggle('hidden', which !== 'conflict')
}

function closeCenter() {
    S.diff = null
    S.conflictFile = null
    showCenter('graph')
    if (S.selected === WIP) renderWipPanel($('#panel'))
    else if (S.details) renderCommitPanel($('#panel'), S.details)
}

async function showDiff(opts, { silent = false } = {}) {
    let text
    try {
        text = await call('repo:diff', S.repo, opts)
    } catch (e) {
        if (!silent) toastError(e)
        return
    }
    S.diff = opts
    showCenter('diff')
    const view = $('#diff-view')
    const parsed = parseDiff(text)
    const stats = diffStats(parsed)
    let actions = null
    if (opts.kind === 'unstaged') actions = [{ id: 'discard', label: 'Descartar hunk', danger: true }, { id: 'stage', label: 'Preparar hunk' }]
    if (opts.kind === 'staged') actions = [{ id: 'unstage', label: 'Quitar hunk' }]

    const fileActions = []
    if (opts.kind === 'unstaged' || opts.kind === 'untracked') {
        fileActions.push(h('button.danger', { text: 'Descartar archivo', onclick: () => discardFiles([opts.file]) }))
        fileActions.push(h('button.primary', { text: 'Preparar archivo', onclick: () => act('Preparando…', () => call('repo:stage', S.repo, [opts.file])) }))
    } else if (opts.kind === 'staged') {
        fileActions.push(h('button.secondary', { text: 'Quitar del stage', onclick: () => act('Quitando…', () => call('repo:unstage', S.repo, [opts.file])) }))
    }
    const label = { unstaged: 'Sin preparar', untracked: 'Archivo nuevo', staged: 'Preparado', commit: `Commit ${short(opts.hash)}` }[opts.kind]
    const modeBtn = (mode, text) => h(`button.seg${S.diffMode === mode ? '.on' : ''}`, {
        text,
        onclick: () => { S.diffMode = mode; localStorage.setItem('diffMode', mode); showDiff(opts) },
    })
    const scroll = $('.diff-scroll', view)
    const keep = silent && scroll ? scroll.scrollTop : 0
    view.innerHTML = ''
    view.append(
        h('div.diff-header', {},
            h('div.diff-file', {},
                h('b', { text: opts.file }),
                opts.orig ? h('span.muted', { text: `  ← ${opts.orig}` }) : null,
                h('span.diff-kind', { text: label }),
                h('span.stat-add', { text: `+${stats.add}` }),
                h('span.stat-del', { text: `−${stats.del}` })),
            h('div.diff-actions', {},
                h('div.segmented', {}, modeBtn('inline', 'En línea'), modeBtn('split', 'Lado a lado')),
                ...fileActions,
                h('button.icon', { text: '✕', title: 'Cerrar (Esc)', onclick: closeCenter }))),
        h('div.diff-scroll', { html: renderDiffHtml(text, S.diffMode, actions, parsed) }))
    $('.diff-scroll', view).scrollTop = keep
    $$('.hunk-btn', view).forEach((b) => b.addEventListener('click', () => hunkAction(parsed, +b.dataset.hunk, b.dataset.hunkAction)))
    if (S.selected === WIP) renderWipPanel($('#panel'))
    else if (S.details) renderCommitPanel($('#panel'), S.details)
}

async function hunkAction(parsed, idx, action) {
    const patch = hunkPatch(parsed, idx)
    if (action === 'discard') {
        if (!await confirmBox('¿Descartar este hunk?', 'Los cambios de este bloque se perderán.', { ok: 'Descartar', danger: true })) return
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
    items.push({ type: 'separator' }, { id: 'copy', label: 'Copiar ruta' }, { id: 'reveal', label: 'Abrir archivo' })
    const id = await contextMenu(items)
    if (id === 'stage') act('Preparando…', () => call('repo:stage', S.repo, [f.path]))
    if (id === 'unstage') act('Quitando…', () => call('repo:unstage', S.repo, [f.path]))
    if (id === 'discard') discardFiles([f.path])
    if (id === 'copy') copy(f.path, 'Ruta copiada')
    if (id === 'reveal') call('app:reveal', `${S.repo}/${f.path}`)
}

async function checkoutBranch(name) {
    if (name === currentBranch()) return
    act(`Checkout ${name}…`, () => call('repo:checkout', S.repo, name), { success: `Ahora estás en ${name}` })
}

async function checkoutRemote(name) {
    act(`Checkout ${name}…`, () => call('repo:checkout-remote', S.repo, name), { success: `Rama local creada desde ${name}` })
}

async function newBranchDialog(from) {
    const v = await form({
        title: 'Nueva rama',
        message: from ? `Se creará desde ${from.length === 40 ? short(from) : from}.` : `Se creará desde ${currentBranch() || 'HEAD'}.`,
        fields: [
            { name: 'name', label: 'Nombre de la rama', placeholder: 'feature/mi-cambio', required: true },
            { name: 'checkout', label: 'Cambiar a la nueva rama', type: 'checkbox', value: true },
        ],
        ok: 'Crear rama',
    })
    if (!v) return
    const name = v.name.trim().replace(/\s+/g, '-')
    act('Creando rama…', () => call('repo:create-branch', S.repo, { name, from, checkout: v.checkout }), { success: `Rama ${name} creada` })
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
        { type: 'separator' },
        { id: 'branch', label: `Crear rama desde ${b.name}…` },
        { id: 'rename', label: 'Renombrar…' },
        { id: 'copy', label: 'Copiar nombre' },
    ]
    if (flowable) items.push({ type: 'separator' }, { id: 'finish', label: `Git Flow: finalizar ${b.name}` })
    items.push({ type: 'separator' }, { id: 'delete', label: `Borrar ${b.name}`, enabled: !isCur })
    const id = await contextMenu(items)
    if (id === 'checkout') checkoutBranch(b.name)
    if (id === 'merge') mergeDialog(b.name)
    if (id === 'rebase' && await confirmBox(`¿Rebase de ${cur} sobre ${b.name}?`, 'Reescribe los commits de tu rama actual sobre la otra. No lo hagas con commits ya publicados que otros usen.', { ok: 'Rebase' })) {
        act('Rebase…', () => call('repo:rebase', S.repo, b.name), { success: 'Rebase completado' })
    }
    if (id === 'push') doPush()
    if (id === 'pull') doPull()
    if (id === 'branch') newBranchDialog(b.name)
    if (id === 'rename') {
        const v = await form({ title: 'Renombrar rama', fields: [{ name: 'to', label: 'Nuevo nombre', value: b.name, required: true }], ok: 'Renombrar' })
        if (v && v.to.trim() !== b.name) act('Renombrando…', () => call('repo:rename-branch', S.repo, { from: b.name, to: v.to.trim() }))
    }
    if (id === 'copy') copy(b.name)
    if (id === 'finish') flowFinish(b.name)
    if (id === 'delete') deleteBranch(b)
}

async function deleteBranch(b) {
    const v = await form({
        title: `Borrar rama ${b.name}`,
        message: 'Se borrará la rama local.',
        fields: [{ name: 'force', label: 'Forzar aunque tenga commits sin fusionar (-D)', type: 'checkbox' }],
        ok: 'Borrar',
        danger: true,
    })
    if (!v) return
    act('Borrando rama…', () => call('repo:delete-branch', S.repo, { name: b.name, force: v.force }), { success: `Rama ${b.name} borrada` })
}

async function remoteBranchMenu(b) {
    const cur = currentBranch()
    const id = await contextMenu([
        { id: 'checkout', label: `Checkout ${b.name}` },
        { id: 'merge', label: `Merge ${b.name} en ${cur}`, enabled: !!cur },
        { id: 'branch', label: `Crear rama desde ${b.name}…` },
        { type: 'separator' },
        { id: 'delete', label: `Borrar ${b.name} del remoto` },
    ])
    if (id === 'checkout') checkoutRemote(b.name)
    if (id === 'merge') mergeDialog(b.name)
    if (id === 'branch') newBranchDialog(b.name)
    if (id === 'delete' && await confirmBox(`¿Borrar ${b.name} del servidor remoto?`, 'Se ejecutará git push --delete. Afecta a todo el equipo.', { ok: 'Borrar del remoto', danger: true })) {
        act('Borrando rama remota…', () => call('repo:delete-remote-branch', S.repo, b.name), { success: 'Rama remota borrada' })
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
        { success: v.mode === 'squash' ? 'Cambios preparados: revisa y haz commit' : `${ref} fusionada en ${cur}` })
    if (ok && v.mode === 'squash') { S.selected = WIP; S.commitDraft.summary = `Squash de ${ref}`; renderPanel() }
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
        {
            label: `Reset ${cur || 'HEAD'} a este commit`,
            submenu: [
                { id: 'reset-soft', label: 'Soft — conserva los cambios preparados' },
                { id: 'reset-mixed', label: 'Mixed — conserva los cambios sin preparar' },
                { id: 'reset-hard', label: 'Hard — descarta todos los cambios' },
            ],
        },
        { type: 'separator' },
        { id: 'copy', label: 'Copiar SHA' },
        { id: 'copy-msg', label: 'Copiar mensaje' },
    ])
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
        if (v) act('Creando tag…', () => call('repo:create-tag', S.repo, { name: v.name.trim(), hash: c.hash, message: v.message.trim() }), { success: 'Tag creado' })
    }
    if (id === 'checkout' && await confirmBox(`¿Checkout de ${short(c.hash)}?`, 'Quedarás en modo HEAD separado. Crea una rama si vas a hacer commits.', { ok: 'Checkout' })) {
        act('Checkout…', () => call('repo:checkout', S.repo, c.hash))
    }
    if (id === 'cherry') act('Cherry-pick…', () => call('repo:cherry-pick', S.repo, c.hash), { success: 'Cherry-pick aplicado' })
    if (id === 'revert' && await confirmBox(`¿Revertir ${short(c.hash)}?`, `Se creará un commit nuevo que deshace "${c.subject}".`, { ok: 'Revertir' })) {
        act('Revirtiendo…', () => call('repo:revert', S.repo, c.hash), { success: 'Commit revertido' })
    }
    if (id && id.startsWith('reset-')) {
        const mode = id.slice(6)
        const danger = mode === 'hard'
        if (await confirmBox(`¿Reset ${mode} de ${cur || 'HEAD'} a ${short(c.hash)}?`,
            danger ? 'Se perderán todos los cambios sin commit y los commits posteriores de esta rama.' : 'Los commits posteriores dejarán de estar en la rama, pero sus cambios se conservan.',
            { ok: `Reset ${mode}`, danger })) {
            act('Reset…', () => call('repo:reset', S.repo, { hash: c.hash, mode }))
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
        fields: [
            { name: 'message', label: 'Descripción (opcional)', placeholder: 'WIP en el login' },
            { name: 'untracked', label: 'Incluir archivos nuevos', type: 'checkbox', value: true },
        ],
        ok: 'Stash',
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
    if (v) act('Añadiendo remoto…', () => call('repo:add-remote', S.repo, { name: v.name.trim(), url: v.url.trim() }), { success: 'Remoto añadido' })
}

// ---------- Remotos ----------

const doFetch = () => act('Fetch…', () => call('repo:fetch', S.repo), { success: 'Fetch completado' })

async function doPull() {
    const mode = localStorage.getItem('pullMode') || 'merge'
    act('Pull…', () => call('repo:pull', S.repo, { rebase: mode === 'rebase' }), { success: 'Pull completado' })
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
        title: 'Inicializar Git Flow',
        message: 'Define las ramas y prefijos. Si la rama de desarrollo no existe, se crea desde la principal.',
        fields: [
            { name: 'main', label: 'Rama de producción', value: cfg.main, required: true },
            { name: 'develop', label: 'Rama de desarrollo', value: cfg.develop, required: true },
            { name: 'feature', label: 'Prefijo de features', value: cfg.feature, required: true },
            { name: 'release', label: 'Prefijo de releases', value: cfg.release, required: true },
            { name: 'hotfix', label: 'Prefijo de hotfixes', value: cfg.hotfix, required: true },
        ],
        ok: 'Inicializar',
    })
    if (v) act('Inicializando Git Flow…', () => call('flow:init', S.repo, v), { success: 'Git Flow listo' })
}

async function flowStart(type) {
    const cfg = await call('flow:config', S.repo)
    const base = type === 'hotfix' ? cfg.main : cfg.develop
    if (!cfg.branches.includes(base)) {
        if (await confirmBox(`No existe la rama "${base}".`, '¿Quieres inicializar Git Flow ahora?', { ok: 'Inicializar' })) flowInit()
        return
    }
    const names = { feature: 'feature', release: 'release', hotfix: 'hotfix' }
    const v = await form({
        title: `Iniciar ${names[type]}`,
        message: `Se creará ${cfg[type]}<nombre> desde ${base}.`,
        fields: [{ name: 'name', label: 'Nombre', placeholder: type === 'feature' ? 'login-con-google' : '1.2.0', required: true }],
        ok: 'Iniciar',
    })
    if (!v) return
    const name = v.name.trim().replace(/\s+/g, '-')
    act(`Iniciando ${type}…`, () => call('flow:start', S.repo, { type, name }), { success: `${cfg[type]}${name} creada` })
}

async function flowFinish(branch) {
    branch = branch || currentBranch()
    const cfg = await call('flow:config', S.repo)
    let type = null
    for (const t of ['feature', 'release', 'hotfix']) if (branch && branch.startsWith(cfg[t])) type = t
    if (!type) {
        // Ofrecemos elegir entre las ramas de flow existentes.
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
    const v = await form({
        title: `Finalizar ${branch}`,
        message: `Se fusionará (--no-ff) en ${targets}.`,
        fields,
        ok: 'Finalizar',
    })
    if (!v) return
    const done = busy(`Finalizando ${branch}…`)
    try {
        const r = await call('flow:finish', S.repo, { branch, deleteBranch: v.del, tag: (v.tag || '').trim() || null })
        done()
        if (r.conflict) {
            toast(`Conflictos al fusionar en ${r.target}. Resuélvelos, completa el merge y vuelve a finalizar.`, 'warn', 10000)
        } else {
            toast(`${branch} finalizada en ${r.targets.join(' y ')}`, 'success')
        }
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
// Enlaces de acciones y arranque
// ======================================================================

const ACTIONS = {
    open: chooseAndOpen,
    'open-path': (p) => openRepo(p),
    clone: cloneDialog,
    init: initDialog,
    close: () => { if (S.repo) showWelcome() },
    refresh: () => refresh(),
    fetch: () => S.repo && doFetch(),
    pull: () => S.repo && doPull(),
    push: () => S.repo && doPush(),
    branch: () => S.repo && newBranchDialog(),
    stash: () => S.repo && stashDialog(),
    pop: () => S.repo && popStash(),
    'add-remote': () => S.repo && addRemoteDialog(),
    reveal: () => S.repo && call('app:reveal', S.repo),
    terminal: () => S.repo && call('app:terminal', S.repo),
    'flow-menu': () => S.repo && flowMenu(),
    'flow-init': () => S.repo && flowInit(),
    'flow-start': (type) => S.repo && flowStart(type),
    'flow-finish': () => S.repo && flowFinish(),
}

document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]')
    if (btn && ACTIONS[btn.dataset.action]) ACTIONS[btn.dataset.action]()
})

// Clic derecho en Pull para elegir merge o rebase.
document.querySelector('[data-action="pull"]').addEventListener('contextmenu', (e) => { e.preventDefault(); if (S.repo) pullMenu() })

gitwise.onMenu((action, payload) => { if (ACTIONS[action]) ACTIONS[action](payload) })
gitwise.onFocus(debounce(() => { if (S.repo) refresh({ quiet: true }) }, 300))

$('#sidebar-filter').addEventListener('input', debounce((e) => { S.filter = e.target.value; renderSidebar() }, 120))

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.center !== 'graph' && !$('#modal-root').children.length) closeCenter()
    // Flechas arriba/abajo para moverse por el gráfico.
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && S.repo && S.center === 'graph' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
        e.preventDefault()
        const i = S.rows.findIndex((c) => c.hash === S.selected)
        const n = S.rows[Math.max(0, Math.min(S.rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
        if (n) selectCommit(n.hash, false)
        const row = $(`.commit-row[data-hash="${n && n.hash}"]`)
        if (row) row.scrollIntoView({ block: 'nearest' })
    }
})

call('app:git-version').then((v) => { $('#git-version').textContent = v }).catch(() => {
    $('#git-version').textContent = '⚠ No se encontró git en el sistema. Instálalo para usar GitWise.'
})
showWelcome()
