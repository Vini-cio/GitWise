/* Worktrees: varias ramas abiertas a la vez, cada una en su carpeta. */
/* global gitwise */

async function loadWorktrees(repo = S.repo) {
    try {
        const list = await gitwise.call('repo:worktrees', repo)
        if (repo === S.repo) S.worktrees = list
    } catch { if (repo === S.repo) S.worktrees = [] }
}

// Worktree (distinto del actual) donde está abierta una rama, si lo hay.
function worktreeOfBranch(name) {
    return (S.worktrees || []).find((w) => w.branch === name && !w.current) || null
}

function worktreeSidebarSection(section, match) {
    const list = S.worktrees || []
    if (list.length < 2) return
    const items = list.filter((w) => match(`${w.name} ${w.branch || ''}`)).map((w) => h(`div.sb-item.worktree${w.current ? '.current' : ''}`, {
        title: `${w.path}\n${w.branch ? `Rama ${w.branch}` : 'HEAD separado'}${w.main ? ' · worktree principal' : ''}${w.current ? '\nEs el que tienes abierto' : '\nDoble clic para abrirlo en una pestaña'}`,
        ondblclick: () => !w.current && openWorktree(w),
        onclick: () => { if (w.head) selectCommit(w.head, true) },
        oncontextmenu: (e) => { e.preventDefault(); worktreeMenu(w) },
    },
    h('span.ico', { html: iconSvg(w.current ? 'check' : 'worktree', 14) }),
    h('span.name', { text: w.branch || `HEAD ${w.head ? w.head.slice(0, 7) : ''}` }),
    h('span.wt-folder', { text: w.name }),
    w.main && !w.current ? h('span.badge.main', { text: 'principal' }) : null,
    w.prunable ? h('span.badge.gone', { text: 'no existe', title: 'La carpeta ya no existe. Clic derecho → Limpiar.' }) : null,
    w.locked ? h('span.badge.behind', { text: 'bloqueado' }) : null))
    section('worktrees', 'worktree', 'Worktrees', list.length, items,
        h('button.sb-add', { title: 'Nuevo worktree', html: iconSvg('plus', 14), onclick: (e) => { e.stopPropagation(); newWorktreeDialog() } }))
}

function openWorktree(w) {
    if (w.prunable) return toast('La carpeta de este worktree ya no existe. Usa "Limpiar worktrees".', 'warn')
    openRepo(w.path)
}

async function worktreeMenu(w) {
    const id = await contextMenu([
        { id: 'open', label: 'Abrir en una pestaña', enabled: !w.current && !w.prunable },
        { id: 'reveal', label: 'Mostrar carpeta', enabled: !w.prunable },
        { id: 'terminal', label: 'Abrir terminal aquí', enabled: !w.prunable },
        { id: 'copy', label: 'Copiar ruta' },
        { type: 'separator' },
        { id: 'remove', label: 'Eliminar worktree…', enabled: !w.main && !w.current },
        { id: 'prune', label: 'Limpiar worktrees que ya no existen' },
    ])
    if (id === 'open') openWorktree(w)
    if (id === 'reveal') call('app:reveal', w.path)
    if (id === 'terminal') call('app:terminal', w.path).catch(toastError)
    if (id === 'copy') copy(w.path, 'Ruta copiada')
    if (id === 'remove') removeWorktree(w)
    if (id === 'prune') {
        if (await act('Limpiando…', () => call('repo:worktree-prune', S.repo), { success: 'Worktrees limpiados' })) await loadWorktrees()
        renderSidebar()
    }
}

async function removeWorktree(w) {
    const ok = await confirmBox(`¿Eliminar el worktree ${w.name}?`,
        `Se borra la carpeta ${w.path}. La rama${w.branch ? ` ${w.branch}` : ''} y sus commits se conservan.`, { ok: 'Eliminar', danger: true })
    if (!ok) return
    const done = busy('Eliminando worktree…')
    try {
        await call('repo:worktree-remove', S.repo, w.path, false)
    } catch (e) {
        done()
        if (!/modified or untracked|contains modified|is dirty/i.test(e.message)) return toastError(e)
        const force = await confirmBox('El worktree tiene cambios sin commit.', 'Si lo eliminas igualmente, esos cambios se pierden.', { ok: 'Eliminar con cambios', danger: true })
        if (!force) return
        try { await call('repo:worktree-remove', S.repo, w.path, true) } catch (e2) { return toastError(e2) }
    }
    done()
    if (Tabs.list.includes(w.path)) { Tabs.list = Tabs.list.filter((t) => t !== w.path); Tabs.save(); renderTabs() }
    toast(`Worktree ${w.name} eliminado`, 'success')
    await loadWorktrees()
    await refresh()
}

async function newWorktreeDialog(branch) {
    if (!S.repo) return
    await loadWorktrees()
    const busyBranches = new Set((S.worktrees || []).map((w) => w.branch).filter(Boolean))
    const free = S.snap.refs.local.filter((b) => !busyBranches.has(b.name)).map((b) => b.name)
    if (branch && busyBranches.has(branch)) {
        const wt = worktreeOfBranch(branch)
        if (wt) return openWorktree(wt)
        return toast(`${branch} ya está abierta en este worktree.`, 'info')
    }
    const NEW = '\u0000new'
    const base = currentBranch() || 'HEAD'
    const res = await form({
        title: 'Nuevo worktree',
        message: 'Un worktree es otra carpeta con otra rama del mismo repositorio. Puedes trabajar en las dos a la vez sin hacer stash ni checkout.',
        fields: [
            { name: 'branch', label: 'Rama', type: 'select', value: branch || NEW, options: [{ value: NEW, label: `+ Rama nueva desde ${base}` }, ...free.map((b) => ({ value: b, label: b }))] },
            { name: 'newName', label: 'Nombre de la rama nueva', placeholder: 'feature/mi-cambio', hint: 'Solo si eliges "Rama nueva".' },
            { name: 'dir', label: 'Carpeta', type: 'folder', placeholder: 'Por defecto, junto al repositorio: <repo>-<rama>', hint: 'Debe ser una carpeta nueva o vacía. Déjalo vacío para usar la carpeta por defecto.' },
            { name: 'open', label: 'Abrirlo en una pestaña al crearlo', type: 'checkbox', value: true },
        ],
        ok: 'Crear worktree',
    })
    if (!res) return
    const isNew = res.branch === NEW
    const newName = res.newName.trim()
    if (isNew && !newName) return toast('Escribe el nombre de la rama nueva.', 'warn')
    let created = null
    const ok = await act('Creando worktree…', async () => {
        created = await call('repo:worktree-add', S.repo, isNew
            ? { newBranch: newName, base, dir: res.dir.trim() || null }
            : { branch: res.branch, dir: res.dir.trim() || null })
    }, { success: 'Worktree creado' })
    if (!ok) return
    await loadWorktrees()
    renderSidebar()
    if (res.open && created) openRepo(created)
}
