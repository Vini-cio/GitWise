/* Deshacer / rehacer acciones git, al estilo GitKraken.
 *
 * Cada acción guarda el estado antes y después (HEAD y rama). Tipos:
 *  - head:      commits, amend, merge, cherry-pick, revert, reset, pull, rebase…
 *               se deshace moviendo la rama al commit anterior (reset --keep,
 *               o --soft para un commit: los cambios vuelven a quedar preparados).
 *  - checkout:  se deshace volviendo a la rama o commit anterior.
 *  - branch-create / branch-delete / branch-rename, tag-create / tag-delete.
 */
/* global gitwise */

const UndoStore = new Map() // repo -> { undo: [], redo: [] }

function undoStacks() {
    if (!UndoStore.has(S.repo)) UndoStore.set(S.repo, { undo: [], redo: [] })
    return UndoStore.get(S.repo)
}

const headNow = () => gitwise.call('repo:head', S.repo)

function pushUndo(entry) {
    const st = undoStacks()
    st.undo.push(entry)
    if (st.undo.length > 50) st.undo.shift()
    st.redo = []
    updateUndoButtons()
}

function updateUndoButtons() {
    const u = $('#btn-undo')
    const r = $('#btn-redo')
    if (!u || !S.repo) return
    const st = undoStacks()
    const last = st.undo[st.undo.length - 1]
    const next = st.redo[st.redo.length - 1]
    u.disabled = !last
    r.disabled = !next
    u.title = last ? `Deshacer: ${last.label} (⌘Z)` : 'Nada que deshacer'
    r.title = next ? `Rehacer: ${next.label} (⇧⌘Z)` : 'Nada que rehacer'
}

// Comprueba que el repo sigue como lo dejó la acción; si no, deshacer sería peligroso.
async function sameState(expected) {
    const now = await headNow()
    return now.hash === expected.hash && (now.branch || null) === (expected.branch || null)
}

async function applyEntry(entry, direction) {
    const from = direction === 'undo' ? entry.after : entry.before
    const to = direction === 'undo' ? entry.before : entry.after
    const call = (ch, ...a) => gitwise.call(ch, S.repo, ...a)
    switch (entry.kind) {
        case 'head': {
            if (!await sameState(from)) throw new Error('El repositorio ha cambiado desde esa acción; no se puede deshacer de forma segura.')
            if (entry.soft) return call('repo:reset-soft', to.hash)
            return call('repo:reset-keep', to.hash)
        }
        case 'checkout':
            return call('repo:checkout', to.branch || to.hash)
        case 'branch-create':
            if (direction === 'undo') {
                const now = await headNow()
                if (now.branch === entry.name) await call('repo:checkout', entry.before.branch || entry.before.hash)
                return call('repo:force-delete-branch', entry.name)
            }
            await call('repo:branch-at', entry.name, entry.hash)
            if (entry.checkedOut) await call('repo:checkout', entry.name)
            return
        case 'branch-delete':
            return direction === 'undo' ? call('repo:branch-at', entry.name, entry.hash) : call('repo:force-delete-branch', entry.name)
        case 'branch-rename':
            return direction === 'undo'
                ? call('repo:rename-branch', { from: entry.to, to: entry.from })
                : call('repo:rename-branch', { from: entry.from, to: entry.to })
        case 'tag-create':
            return direction === 'undo' ? call('repo:delete-tag', entry.name) : call('repo:create-tag', { name: entry.name, hash: entry.hash, message: entry.message })
        case 'tag-delete':
            return direction === 'undo' ? call('repo:create-tag', { name: entry.name, hash: entry.hash, message: entry.message }) : call('repo:delete-tag', entry.name)
        default:
            throw new Error('Acción desconocida')
    }
}

async function undoLast() {
    if (!S.repo) return
    const st = undoStacks()
    const entry = st.undo[st.undo.length - 1]
    if (!entry) return toast('No hay nada que deshacer.', 'info')
    const ok = await act(`Deshaciendo ${entry.label}…`, () => applyEntry(entry, 'undo'), { success: `Deshecho: ${entry.label}` })
    if (ok) {
        st.undo.pop()
        st.redo.push(entry)
        updateUndoButtons()
    }
}

async function redoLast() {
    if (!S.repo) return
    const st = undoStacks()
    const entry = st.redo[st.redo.length - 1]
    if (!entry) return toast('No hay nada que rehacer.', 'info')
    const ok = await act(`Rehaciendo ${entry.label}…`, () => applyEntry(entry, 'redo'), { success: `Rehecho: ${entry.label}` })
    if (ok) {
        st.redo.pop()
        st.undo.push(entry)
        updateUndoButtons()
    }
}
