/* Paleta de comandos (⌘K / Ctrl+K): acciones, ramas y repositorios con búsqueda difusa. */
/* global gitwise */

// Puntuación simple: todas las letras en orden; premia inicios de palabra y letras seguidas.
function fuzzyScore(query, text) {
    if (!query) return 1
    const q = query.toLowerCase()
    const t = text.toLowerCase()
    if (t.includes(q)) return 1000 - t.indexOf(q)
    let score = 0
    let ti = 0
    let streak = 0
    for (const ch of q) {
        const found = t.indexOf(ch, ti)
        if (found === -1) return 0
        streak = found === ti ? streak + 1 : 0
        score += 1 + streak * 2 + (found === 0 || /[\s/_\-.]/.test(t[found - 1]) ? 4 : 0)
        ti = found + 1
    }
    return score
}

async function paletteItems(mode, files) {
    const items = []
    if (mode === 'files') {
        for (const f of files || []) {
            const parts = f.split('/')
            const name = parts.pop()
            items.push({ group: 'Archivos', label: name, detail: parts.join('/'), icon: 'file', hint: 'historial', run: () => showFileHistory(f) })
        }
        return items
    }
    const inRepo = !!S.repo && !!S.snap
    if (mode !== 'branches') {
        const a = (label, iconName, run, extra = {}) => items.push({ group: 'Acciones', label, icon: iconName, run, ...extra })
        a('Abrir repositorio…', 'folder', () => ACTIONS.open(), { hint: '⌘O' })
        a('Clonar repositorio…', 'clone', () => ACTIONS.clone())
        a('Nuevo repositorio…', 'folder-plus', () => ACTIONS.init(), { hint: '⌘N' })
        a('Nuevo espacio de trabajo…', 'workspace', () => ACTIONS['workspace-new']())
        if (inRepo) {
            a('Fetch', 'fetch', () => ACTIONS.fetch())
            a('Pull', 'pull', () => ACTIONS.pull())
            a('Push', 'push', () => ACTIONS.push())
            a('Nueva rama…', 'branch', () => ACTIONS.branch(), { hint: '⌘B' })
            a('Stash de los cambios', 'stash', () => ACTIONS.stash())
            a('Pop del último stash', 'pop', () => ACTIONS.pop())
            a('Deshacer última acción', 'undo', () => ACTIONS.undo(), { hint: '⌘Z' })
            a('Rehacer', 'redo', () => ACTIONS.redo(), { hint: '⇧⌘Z' })
            a('Buscar commits', 'search', () => ACTIONS.search(), { hint: '⌘F' })
            a('Git Flow: iniciar feature…', 'flow', () => ACTIONS['flow-start']('feature'))
            a('Git Flow: iniciar release…', 'flow', () => ACTIONS['flow-start']('release'))
            a('Git Flow: iniciar hotfix…', 'flow', () => ACTIONS['flow-start']('hotfix'))
            a('Git Flow: finalizar rama…', 'flow', () => ACTIONS['flow-finish']())
            a('Pull / merge requests', 'pr', () => ACTIONS.prs())
            a('Crear pull request', 'pr', () => ACTIONS['pr-create']())
            a('Abrir el repositorio en el navegador', 'external', () => ACTIONS['open-web']())
            a('Sincronizar (pull + push)', 'fetch', () => ACTIONS.sync())
            a('Reflog: estados anteriores de HEAD', 'history', () => ACTIONS.reflog())
            a('Comparar ramas o commits…', 'split', () => ACTIONS.compare())
            a('Bisect: buscar el commit que introdujo un fallo…', 'search', () => ACTIONS.bisect())
            a('Buscar archivo…', 'file', () => ACTIONS['find-file'](), { hint: '⌘P' })
            a('Limpiar archivos sin seguimiento…', 'trash', () => ACTIONS.clean())
            a('Aplicar parche…', 'file', () => ACTIONS['apply-patch']())
            a('Gestionar remotos…', 'cloud', () => ACTIONS.remotes())
            a('Publicar todos los tags', 'tag', () => ACTIONS['push-tags']())
            a('Editar .gitignore', 'file', () => ACTIONS['edit-gitignore']())
            a('Actualizar submódulos', 'layers', () => ACTIONS['submodules-update']())
            a('Añadir este repositorio a un espacio de trabajo…', 'workspace', () => ACTIONS['workspace-add']())
            a('Nuevo worktree…', 'worktree', () => ACTIONS['worktree-new']())
            a('Git LFS: archivos grandes…', 'database', () => ACTIONS.lfs())
            a('Añadir remoto…', 'cloud', () => ACTIONS['add-remote']())
            a('Abrir terminal aquí', 'terminal', () => ACTIONS.terminal())
            a('Abrir carpeta del repositorio', 'folder', () => ACTIONS.reveal())
            a('Cerrar pestaña', 'x', () => ACTIONS.close(), { hint: '⌘W' })
            for (const f of [...S.snap.status.unstaged, ...S.snap.status.staged].slice(0, 200)) {
                items.push({ group: 'Archivos con cambios', label: f.path, icon: 'file', run: () => showDiff({ kind: f.code === '?' ? 'untracked' : 'unstaged', file: f.path }) })
            }
        }
        a('Perfil de git (nombre y email)…', 'user', () => ACTIONS.profile())
        a('Preferencias…', 'settings', () => ACTIONS.settings(), { hint: '⌘,' })
        a('Cambiar tema claro/oscuro', 'moon', () => ACTIONS.theme())
        a('Buscar actualizaciones', 'download', () => ACTIONS['check-update']())
    }
    if (inRepo) {
        for (const b of S.snap.refs.local) {
            items.push({ group: 'Ramas locales', label: b.name, icon: b.current ? 'check' : 'branch', hint: b.current ? 'actual' : 'checkout', run: () => checkoutBranch(b.name) })
        }
        for (const b of S.snap.refs.remote) {
            items.push({ group: 'Ramas remotas', label: b.name, icon: 'cloud', hint: 'checkout', run: () => checkoutRemote(b.name) })
        }
    }
    if (mode !== 'branches') {
        for (const w of Workspaces.list) {
            items.push({ group: 'Espacios de trabajo', label: w.name, detail: `${w.repos.length} repositorio(s)`, icon: 'workspace', run: () => showWorkspace(w.id) })
        }
        for (const r of await gitwise.call('app:recent')) {
            if (r === S.repo) continue
            items.push({ group: 'Repositorios recientes', label: r.split(/[\\/]/).pop(), detail: r, icon: 'folder', run: () => openRepo(r) })
        }
    }
    return items
}

async function openPalette(mode, files) {
    if ($('.palette')) return
    const all = await paletteItems(mode, files)
    const input = h('input.palette-input', {
        placeholder: mode === 'branches' ? 'Cambiar a la rama…' : mode === 'files' ? 'Buscar archivo del repositorio…' : 'Escribe una acción, rama o repositorio…',
        spellcheck: false,
    })
    const listEl = h('div.palette-list')
    let shown = []
    let active = 0

    const close = () => { overlay.remove() }
    const runItem = (it) => { close(); if (it) setTimeout(() => it.run(), 0) }

    const render = () => {
        const q = input.value.trim()
        shown = all.map((it) => ({ it, s: fuzzyScore(q, `${it.label} ${it.detail || ''}`) }))
            .filter((x) => x.s > 0)
            .sort((a, b) => (q ? b.s - a.s : 0))
            .slice(0, 60)
            .map((x) => x.it)
        if (active >= shown.length) active = Math.max(0, shown.length - 1)
        listEl.innerHTML = ''
        let lastGroup = null
        shown.forEach((it, i) => {
            if (!q && it.group !== lastGroup) {
                listEl.append(h('div.palette-group', { text: it.group }))
                lastGroup = it.group
            }
            listEl.append(h(`div.palette-item${i === active ? '.active' : ''}`, {
                onmousemove: () => { if (active !== i) { active = i; highlight() } },
                onclick: () => runItem(it),
            },
            h('span.palette-ico', { html: iconSvg(it.icon, 16) }),
            h('span.palette-label', {}, it.label, it.detail ? h('small', { text: ` ${it.detail}` }) : null),
            q ? h('span.palette-group-tag', { text: it.group }) : null,
            it.hint ? h('kbd', { text: it.hint }) : null))
        })
        if (!shown.length) listEl.append(h('div.palette-empty', { text: 'Sin resultados' }))
    }
    const highlight = () => {
        $$('.palette-item', listEl).forEach((el, i) => el.classList.toggle('active', i === active))
        const el = $$('.palette-item', listEl)[active]
        if (el) el.scrollIntoView({ block: 'nearest' })
    }

    input.addEventListener('input', () => { active = 0; render() })
    input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(shown.length - 1, active + 1); highlight() }
        if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); highlight() }
        if (e.key === 'Enter') { e.preventDefault(); runItem(shown[active]) }
        if (e.key === 'Escape') { e.preventDefault(); close() }
    })
    const overlay = h('div.modal-overlay.palette-overlay', { onmousedown: (e) => { if (e.target === overlay) close() } },
        h('div.palette', {},
            h('div.palette-search', { html: iconSvg('search', 16) }, input),
            listEl,
            h('div.palette-foot', {}, h('span', { html: '<kbd>↑</kbd><kbd>↓</kbd> moverse' }), h('span', { html: '<kbd>↵</kbd> ejecutar' }), h('span', { html: '<kbd>esc</kbd> cerrar' }))))
    $('#modal-root').append(overlay)
    render()
    input.focus()
}
