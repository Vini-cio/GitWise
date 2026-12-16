/* Espacios de trabajo: grupos de repositorios con su estado de un vistazo. */
/* global gitwise */

const Workspaces = {
    list: (() => { try { return JSON.parse(localStorage.getItem('workspaces') || '[]') } catch { return [] } })(),
    save() { localStorage.setItem('workspaces', JSON.stringify(this.list)) },
    get(id) { return this.list.find((w) => w.id === id) },
}

const WS = { current: null, rows: new Map(), busy: false }
const repoName = (p) => p.split(/[\\/]/).filter(Boolean).pop()
const repoParent = (p) => p.split(/[\\/]/).slice(0, -1).join('/')

// ---------- Tarjetas en la pantalla de bienvenida ----------

function renderWorkspaceCards() {
    const box = $('#ws-list')
    if (!box) return
    box.innerHTML = ''
    for (const ws of Workspaces.list) {
        const names = ws.repos.map(repoName)
        box.append(h('button.ws-card', {
            onclick: () => showWorkspace(ws.id),
            oncontextmenu: async (e) => {
                e.preventDefault()
                const id = await contextMenu([{ id: 'open', label: 'Abrir' }, { id: 'edit', label: 'Editar…' }, { type: 'separator' }, { id: 'delete', label: 'Eliminar espacio de trabajo' }])
                if (id === 'open') showWorkspace(ws.id)
                if (id === 'edit') workspaceDialog(ws)
                if (id === 'delete') deleteWorkspace(ws)
            },
        },
        h('span.card-ico', { html: iconSvg('workspace', 18) }),
        h('span.ws-card-text', {},
            h('b', { text: ws.name }),
            h('small', { text: `${ws.repos.length} repositorio(s)${names.length ? ` · ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}` : ''}` }))))
    }
    box.append(h('button.ws-card.add', { onclick: () => workspaceDialog() },
        h('span.card-ico', { html: iconSvg('plus', 18) }),
        h('span.ws-card-text', {}, h('b', { text: 'Nuevo espacio de trabajo' }), h('small', { text: 'Agrupa repos para verlos y actualizarlos juntos' }))))
}

// ---------- Crear / editar ----------

async function workspaceDialog(ws, preselect) {
    const recent = await call('app:recent').catch(() => [])
    const candidates = [...new Set([...(ws ? ws.repos : []), ...(preselect ? [preselect] : []), ...recent])]
    const fields = [{ name: 'name', label: 'Nombre', value: ws ? ws.name : '', placeholder: 'Ej.: Tienda, Cliente ACME, Personal…', required: true }]
    if (candidates.length) {
        fields.push({ type: 'section', label: 'Repositorios' })
        candidates.forEach((p, i) => fields.push({ name: `r${i}`, type: 'checkbox', label: `${repoName(p)}  ·  ${repoParent(p)}`, value: ws ? ws.repos.includes(p) : p === preselect }))
    }
    fields.push({ type: 'note', label: 'Puedes añadir cualquier otra carpeta después, desde el propio espacio de trabajo.' })
    const res = await form({ title: ws ? 'Editar espacio de trabajo' : 'Nuevo espacio de trabajo', fields, ok: ws ? 'Guardar' : 'Crear' })
    if (!res) return null
    const repos = candidates.filter((_, i) => res[`r${i}`])
    if (ws) {
        ws.name = res.name.trim()
        ws.repos = repos
    } else {
        ws = { id: `ws-${Date.now().toString(36)}`, name: res.name.trim(), repos }
        Workspaces.list.push(ws)
    }
    Workspaces.save()
    renderWorkspaceCards()
    if (WS.current === ws.id) renderWorkspace()
    return ws
}

async function deleteWorkspace(ws) {
    if (!await confirmBox(`¿Eliminar el espacio de trabajo "${ws.name}"?`, 'Los repositorios no se tocan: solo se borra la agrupación.', { ok: 'Eliminar', danger: true })) return
    Workspaces.list = Workspaces.list.filter((w) => w.id !== ws.id)
    Workspaces.save()
    if (WS.current === ws.id) showWelcome()
    else renderWorkspaceCards()
}

// Desde un repo abierto: añadirlo a un espacio existente o a uno nuevo.
async function addCurrentRepoToWorkspace() {
    if (!S.repo) return
    const repo = S.repo
    if (!Workspaces.list.length) return workspaceDialog(null, repo)
    const NEW = '\u0000new'
    const res = await form({
        title: 'Añadir a un espacio de trabajo',
        fields: [{ name: 'ws', label: `Añadir ${repoName(repo)} a`, type: 'select', value: Workspaces.list[0].id,
            options: [...Workspaces.list.map((w) => ({ value: w.id, label: `${w.name} (${w.repos.length})` })), { value: NEW, label: '+ Nuevo espacio de trabajo…' }] }],
        ok: 'Añadir',
    })
    if (!res) return
    if (res.ws === NEW) return workspaceDialog(null, repo)
    const ws = Workspaces.get(res.ws)
    if (!ws.repos.includes(repo)) ws.repos.push(repo)
    Workspaces.save()
    toast(`${repoName(repo)} añadido a ${ws.name}`, 'success')
}

// ---------- Pantalla del espacio de trabajo ----------

async function showWorkspace(id) {
    const ws = Workspaces.get(id)
    if (!ws) return
    await showWelcome()
    WS.current = id
    WS.rows = new Map()
    $('#welcome').classList.add('hidden')
    $('#workspace').classList.remove('hidden')
    document.title = `${ws.name} — GitWise`
    renderWorkspace()
    refreshWorkspace()
}

function hideWorkspace() {
    WS.current = null
    $('#workspace').classList.add('hidden')
}

async function mapLimit(items, limit, fn) {
    let i = 0
    const worker = async () => { while (i < items.length) { const item = items[i++]; await fn(item) } }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

async function refreshWorkspace() {
    const ws = Workspaces.get(WS.current)
    if (!ws) return
    await mapLimit(ws.repos, 6, async (p) => {
        try { WS.rows.set(p, { ...(WS.rows.get(p) || {}), summary: await call('repo:summary', p), error: null }) } catch (e) { WS.rows.set(p, { error: e.message }) }
        if (WS.current === ws.id) renderWorkspaceRow(p)
    })
    if (WS.current === ws.id) renderWorkspaceTotals()
}

// Ejecuta una operación en todos los repos, de pocos en pocos, mostrando el estado en cada fila.
async function workspaceRunAll(label, channel, doneLabel) {
    const ws = Workspaces.get(WS.current)
    if (!ws || WS.busy) return
    WS.busy = true
    renderWorkspaceHeader()
    let ok = 0
    let failed = 0
    const repos = ws.repos.filter((p) => !(WS.rows.get(p) || {}).summary || !WS.rows.get(p).summary.missing)
    let skipped = 0
    await mapLimit(repos, 3, async (p) => {
        const sum = (WS.rows.get(p) || {}).summary
        const skip = channel === 'repo:pull-ff' && sum && (sum.conflicts ? 'tiene conflictos' : !sum.upstream ? 'sin rama remota' : sum.detached ? 'HEAD separado' : '')
        if (skip) {
            skipped++
            WS.rows.set(p, { summary: sum, skipped: `Omitido: ${skip}` })
            if (WS.current === ws.id) renderWorkspaceRow(p)
            return
        }
        WS.rows.set(p, { ...(WS.rows.get(p) || {}), running: label, error: null })
        renderWorkspaceRow(p)
        try {
            await call(channel, p)
            ok++
            WS.rows.set(p, { summary: await call('repo:summary', p).catch(() => null), done: doneLabel })
        } catch (e) {
            failed++
            WS.rows.set(p, { ...(WS.rows.get(p) || {}), running: null, error: e.message.split('\n').find((l) => l.trim()) || e.message })
        }
        if (WS.current === ws.id) renderWorkspaceRow(p)
    })
    WS.busy = false
    if (WS.current !== ws.id) return
    renderWorkspaceHeader()
    renderWorkspaceTotals()
    const extra = skipped ? `, ${skipped} omitido(s)` : ''
    if (failed) toast(`${doneLabel}: ${ok} correcto(s), ${failed} con error${extra} (mira la columna Estado).`, 'warn', 7000)
    else toast(`${doneLabel} en ${ok} repositorio(s)${extra}`, 'success')
}

async function addRepoToWorkspace() {
    const ws = Workspaces.get(WS.current)
    const dir = await call('app:pick-folder', { title: `Añadir repositorio a ${ws.name}` })
    if (!dir) return
    let root
    try { root = await call('repo:open', dir) } catch (e) { return toastError(e) }
    if (ws.repos.includes(root)) return toast('Ese repositorio ya está en el espacio de trabajo.', 'info')
    ws.repos.push(root)
    Workspaces.save()
    renderWorkspace()
    WS.rows.set(root, { summary: await call('repo:summary', root).catch(() => null) })
    renderWorkspaceRow(root)
    renderWorkspaceTotals()
}

function removeRepoFromWorkspace(p) {
    const ws = Workspaces.get(WS.current)
    ws.repos = ws.repos.filter((r) => r !== p)
    Workspaces.save()
    WS.rows.delete(p)
    renderWorkspace()
}

function openAllRepos() {
    const ws = Workspaces.get(WS.current)
    const valid = ws.repos.filter((p) => !(WS.rows.get(p) || {}).summary || !WS.rows.get(p).summary.missing)
    if (!valid.length) return
    for (const p of valid) if (!Tabs.list.includes(p)) Tabs.list.push(p)
    Tabs.save()
    openRepo(valid[0])
}

function renderWorkspaceHeader() {
    const ws = Workspaces.get(WS.current)
    const head = $('#ws-head')
    if (!ws || !head) return
    head.innerHTML = ''
    head.append(
        h('div.ws-title', {},
            h('button.icon-btn.ws-back', { title: 'Volver al inicio', html: iconSvg('chevron-right', 18), onclick: showWelcome }),
            h('span.card-ico', { html: iconSvg('workspace', 20) }),
            h('div', {}, h('h2', { text: ws.name }), h('small#ws-totals.muted', { text: `${ws.repos.length} repositorio(s)` }))),
        h('div.ws-actions', {},
            h('button.secondary', { html: `${iconSvg('fetch', 14)} Fetch de todos`, disabled: WS.busy || !ws.repos.length, title: 'git fetch --all --prune en cada repositorio', onclick: () => workspaceRunAll('Fetch…', 'repo:fetch', 'Fetch') }),
            h('button.secondary', { html: `${iconSvg('pull', 14)} Pull de todos`, disabled: WS.busy || !ws.repos.length, title: 'git pull --ff-only: solo avanza las ramas que pueden hacerlo sin merge', onclick: () => workspaceRunAll('Pull…', 'repo:pull-ff', 'Pull') }),
            h('button.secondary', { html: `${iconSvg('folder', 14)} Abrir todos`, disabled: !ws.repos.length, title: 'Abrir cada repositorio en una pestaña', onclick: openAllRepos }),
            h('button.primary', { html: `${iconSvg('plus', 14)} Añadir repositorio`, onclick: addRepoToWorkspace }),
            h('button.icon-btn', {
                title: 'Más opciones', html: iconSvg('settings', 16),
                onclick: async () => {
                    const id = await contextMenu([{ id: 'refresh', label: 'Actualizar estado' }, { id: 'edit', label: 'Editar…' }, { type: 'separator' }, { id: 'delete', label: 'Eliminar espacio de trabajo' }])
                    if (id === 'refresh') refreshWorkspace()
                    if (id === 'edit') workspaceDialog(ws)
                    if (id === 'delete') deleteWorkspace(ws)
                },
            })))
}

function renderWorkspace() {
    const ws = Workspaces.get(WS.current)
    if (!ws) return
    renderWorkspaceHeader()
    const body = $('#ws-table')
    body.innerHTML = ''
    if (!ws.repos.length) {
        body.append(h('div.ws-empty', {},
            h('span', { html: iconSvg('workspace', 30) }),
            h('p', { text: 'Este espacio de trabajo aún no tiene repositorios.' }),
            h('button.primary', { html: `${iconSvg('plus', 14)} Añadir repositorio`, onclick: addRepoToWorkspace })))
        return
    }
    body.append(h('div.ws-row.ws-headrow', {},
        h('span', { text: 'Repositorio' }), h('span', { text: 'Rama' }), h('span', { text: 'Cambios' }),
        h('span', { text: 'Sincronización' }), h('span', { text: 'Último commit' }), h('span', { text: 'Estado' })))
    for (const p of ws.repos) {
        body.append(h('div.ws-row', { 'data-path': p }))
        renderWorkspaceRow(p)
    }
}

function renderWorkspaceRow(p) {
    const row = [...document.querySelectorAll('#ws-table .ws-row[data-path]')].find((r) => r.dataset.path === p)
    if (!row) return
    const st = WS.rows.get(p) || {}
    const s = st.summary
    row.innerHTML = ''
    row.className = `ws-row${s && s.missing ? ' missing' : ''}`
    row.onclick = () => { if (!s || !s.missing) openRepo(p) }
    row.oncontextmenu = async (e) => {
        e.preventDefault()
        const id = await contextMenu([
            { id: 'open', label: 'Abrir', enabled: !(s && s.missing) },
            { id: 'reveal', label: 'Mostrar carpeta', enabled: !(s && s.missing) },
            { id: 'terminal', label: 'Abrir terminal aquí', enabled: !(s && s.missing) },
            { type: 'separator' },
            { id: 'remove', label: 'Quitar del espacio de trabajo' },
        ])
        if (id === 'open') openRepo(p)
        if (id === 'reveal') call('app:reveal', p)
        if (id === 'terminal') call('app:terminal', p).catch(toastError)
        if (id === 'remove') removeRepoFromWorkspace(p)
    }
    const nameCell = h('span.ws-name', {}, h('span.recent-ico', { html: iconSvg('folder', 16) }),
        h('span', {}, h('b', { text: repoName(p) }), h('small', { text: repoParent(p) })))
    if (!s) {
        row.append(nameCell, h('span.muted', { text: st.error ? '—' : '…' }), h('span'), h('span'), h('span'),
            h('span.ws-state', {}, st.error ? h('span.err', { text: st.error, title: st.error }) : h('span.muted', { text: 'Leyendo…' })))
        return
    }
    if (s.missing) {
        row.append(nameCell, h('span.err', { text: 'La carpeta ya no existe' }), h('span'), h('span'), h('span'),
            h('span.ws-state', {}, h('button.mini', { text: 'Quitar', onclick: (e) => { e.stopPropagation(); removeRepoFromWorkspace(p) } })))
        return
    }
    const branch = s.branch ? h('span.ws-branch', { html: `${iconSvg('branch', 12)} ` }, s.branch) : h('span.ws-branch.detached', { text: 'HEAD separado' })
    const changes = s.conflicts
        ? h('span.badge.gone', { text: `${s.conflicts} en conflicto` })
        : s.changes ? h('span.badge.behind', { text: `${s.changes} cambio(s)` }) : h('span.ws-clean', { html: `${iconSvg('check', 12)} limpio` })
    const sync = s.upstream
        ? h('span.ws-sync', {},
            s.ahead ? h('span.badge.ahead', { text: `↑${s.ahead}`, title: 'Commits por subir' }) : null,
            s.behind ? h('span.badge.behind', { text: `↓${s.behind}`, title: 'Commits por bajar' }) : null,
            !s.ahead && !s.behind ? h('span.muted', { text: 'al día' }) : null)
        : h('span.muted', { text: 'sin publicar' })
    const last = s.last ? h('span.ws-last', { title: `${s.last.subject}\n${s.last.author}` }, h('span', { text: s.last.subject }), h('small', { text: timeAgo(s.last.time) })) : h('span.muted', { text: 'sin commits' })
    let state
    if (st.running) state = h('span.muted', { text: st.running })
    else if (st.error) state = h('span.err', { text: st.error, title: st.error })
    else if (st.done) state = h('span.ok', { html: `${iconSvg('check', 12)} ${st.done}` })
    else if (st.skipped) state = h('span.muted', { text: st.skipped })
    else state = h('span')
    row.append(nameCell, branch, changes, sync, last, h('span.ws-state', {}, state))
}

function renderWorkspaceTotals() {
    const ws = Workspaces.get(WS.current)
    const el = $('#ws-totals')
    if (!ws || !el) return
    const sums = ws.repos.map((p) => (WS.rows.get(p) || {}).summary).filter((s) => s && !s.missing)
    const dirty = sums.filter((s) => s.changes).length
    const behind = sums.filter((s) => s.behind).length
    const ahead = sums.filter((s) => s.ahead).length
    const parts = [`${ws.repos.length} repositorio(s)`]
    if (dirty) parts.push(`${dirty} con cambios`)
    if (ahead) parts.push(`${ahead} por subir`)
    if (behind) parts.push(`${behind} por bajar`)
    if (sums.length === ws.repos.length && !dirty && !ahead && !behind) parts.push('todo al día')
    el.textContent = parts.join(' · ')
}
