/* Rebase interactivo visual: reordenar arrastrando, pick/reword/squash/fixup/drop. */
/* global gitwise */

const REBASE_ACTIONS = [
    { value: 'pick', label: 'Pick', hint: 'Mantener el commit' },
    { value: 'reword', label: 'Reword', hint: 'Mantener y cambiar el mensaje' },
    { value: 'squash', label: 'Squash', hint: 'Unir con el anterior (combina mensajes)' },
    { value: 'fixup', label: 'Fixup', hint: 'Unir con el anterior (descarta este mensaje)' },
    { value: 'drop', label: 'Drop', hint: 'Eliminar el commit' },
]

async function openInteractiveRebase(fromHash) {
    if (!currentBranch()) return toast('Haz checkout de una rama antes de hacer un rebase interactivo.', 'warn')
    if (S.snap.operation.op) return toast('Termina o aborta la operación en curso primero.', 'warn')
    let info
    try {
        info = await gitwise.call('repo:rebase-commits', S.repo, fromHash)
    } catch (e) { return toastError(e) }
    if (!info.commits.length) return toast('No hay commits que reordenar.', 'info')

    // Mensajes completos para poder editarlos en "reword".
    const items = await Promise.all(info.commits.map(async (c) => {
        const d = await gitwise.call('repo:commit-details', S.repo, c.hash)
        return { ...c, action: 'pick', message: d.message, original: d.message }
    }))
    const hasMerges = info.hasMerges

    return new Promise((resolve) => {
        const root = $('#modal-root')
        const list = h('div.rb-list')
        const error = h('div.rb-error')
        let dragIndex = null

        const close = (val) => { overlay.remove(); document.removeEventListener('keydown', onKey, true); resolve(val) }
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(null) } }

        const validate = () => {
            const kept = items.filter((i) => i.action !== 'drop')
            if (!kept.length) return 'No puedes eliminar todos los commits.'
            if (['squash', 'fixup'].includes(kept[0].action)) return 'El primer commit que se conserva no puede ser squash ni fixup: no hay un commit anterior con el que unirlo.'
            if (items.some((i) => i.action === 'reword' && !i.message.trim())) return 'Un commit con reword no puede quedarse sin mensaje.'
            return ''
        }

        const render = () => {
            list.innerHTML = ''
            items.forEach((it, idx) => {
                const select = h('select.rb-action', {}, REBASE_ACTIONS.map((a) => h('option', { value: a.value, text: a.label, title: a.hint, selected: a.value === it.action })))
                select.addEventListener('change', () => { it.action = select.value; render() })
                const row = h(`div.rb-row.act-${it.action}`, { draggable: true },
                    h('span.rb-grip', { html: iconSvg('grip', 16), title: 'Arrastra para reordenar' }),
                    select,
                    h('span.sha', { text: short(it.hash) }),
                    it.action === 'reword'
                        ? (() => {
                            const ta = h('textarea.rb-msg', { rows: Math.min(6, it.message.split('\n').length + 1) })
                            ta.value = it.message
                            ta.addEventListener('input', () => { it.message = ta.value; error.textContent = validate() })
                            ta.addEventListener('mousedown', (e) => e.stopPropagation())
                            return ta
                        })()
                        : h('span.rb-subject', { text: it.subject }),
                    h('span.rb-author', { text: it.author }))
                row.addEventListener('dragstart', (e) => { dragIndex = idx; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move' })
                row.addEventListener('dragend', () => { dragIndex = null; row.classList.remove('dragging') })
                row.addEventListener('dragover', (e) => {
                    e.preventDefault()
                    const r = row.getBoundingClientRect()
                    row.classList.toggle('drop-before', e.clientY < r.top + r.height / 2)
                    row.classList.toggle('drop-after', e.clientY >= r.top + r.height / 2)
                })
                row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'))
                row.addEventListener('drop', (e) => {
                    e.preventDefault()
                    const after = row.classList.contains('drop-after')
                    row.classList.remove('drop-before', 'drop-after')
                    if (dragIndex === null || dragIndex === idx) return
                    const [moved] = items.splice(dragIndex, 1)
                    let target = items.indexOf(it)
                    if (after) target++
                    items.splice(target, 0, moved)
                    render()
                })
                list.append(row)
            })
            error.textContent = validate()
        }

        const start = async () => {
            const err = validate()
            if (err) { error.textContent = err; return }
            const changed = items.some((it, i) => it.action !== 'pick' || it.hash !== info.commits[i].hash)
            if (!changed) { close(null); return toast('No has cambiado nada.', 'info') }
            close(true)
            const todo = items.map((it) => ({ action: it.action, hash: it.hash, message: it.message }))
            await act('Rebase interactivo…',
                () => gitwise.call('repo:interactive-rebase', S.repo, { fromHash, isRoot: info.isRoot, todo }),
                { success: 'Rebase interactivo completado', undo: { kind: 'head', label: 'rebase interactivo' } })
        }

        const overlay = h('div.modal-overlay', { onmousedown: (e) => { if (e.target === overlay) close(null) } },
            h('div.modal.wide', {},
                h('div.modal-title', {}, h('span', {}, h('span.view-ico', { html: iconSvg('rebase', 16) }), ` Rebase interactivo de ${currentBranch()}`),
                    h('button.icon-btn', { html: iconSvg('x', 16), onclick: () => close(null) })),
                h('div.modal-body', {},
                    h('p.modal-message', { text: 'Del commit más antiguo (arriba) al más reciente (abajo). Arrastra para reordenar y elige qué hacer con cada uno.' }),
                    hasMerges ? h('p.warn-box', { html: `${iconSvg('alert', 14)} Hay commits de merge en el rango: no aparecen en la lista y el rebase dejará el historial lineal (sin esos merges).` }) : null,
                    h('div.rb-legend', {}, REBASE_ACTIONS.map((a) => h(`span.rb-chip.act-${a.value}`, { title: a.hint, text: a.label }))),
                    list,
                    error),
                h('div.modal-actions', {},
                    h('span.muted.small', { text: 'Se puede deshacer con ⌘Z' }),
                    h('span.spacer'),
                    h('button.secondary', { text: 'Cancelar', onclick: () => close(null) }),
                    h('button.primary', { text: 'Iniciar rebase', onclick: start }))))
        document.addEventListener('keydown', onKey, true)
        root.append(overlay)
        render()
    })
}
