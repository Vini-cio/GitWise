/* Editor visual de conflictos de merge: dos lados arriba, resultado editable abajo. */
/* global gitwise */

// Divide el archivo con marcadores en trozos comunes y bloques en conflicto.
// Admite el estilo normal y el diff3/zdiff3 (con sección base "|||||||").
function parseConflicts(text) {
    const lines = text.split('\n')
    const segments = []
    let common = []
    let block = null
    let section = null
    for (const line of lines) {
        if (!block && line.startsWith('<<<<<<<')) {
            if (common.length) segments.push({ type: 'common', lines: common })
            common = []
            block = { type: 'conflict', ours: [], base: [], theirs: [], oursLabel: line.slice(7).trim(), theirsLabel: '' }
            section = 'ours'
            continue
        }
        if (block) {
            if (line.startsWith('|||||||') && section === 'ours') { section = 'base'; continue }
            if (line.startsWith('=======') && (section === 'ours' || section === 'base')) { section = 'theirs'; continue }
            if (line.startsWith('>>>>>>>') && section === 'theirs') {
                block.theirsLabel = line.slice(7).trim()
                segments.push(block)
                block = null
                section = null
                continue
            }
            block[section].push(line)
            continue
        }
        common.push(line)
    }
    if (block) {
        // Marcadores incompletos: tratamos todo como texto normal.
        common.push(...block.ours, ...block.base, ...block.theirs)
    }
    if (common.length) segments.push({ type: 'common', lines: common })
    return segments
}

function openConflictResolver(container, { repo, file, info, onDone, onClose }) {
    container.innerHTML = ''
    const segments = info.working !== null ? parseConflicts(info.working) : []
    const conflicts = segments.filter((s) => s.type === 'conflict')
    // picks[i] = lista ordenada de lados elegidos para el conflicto i ('ours' | 'theirs')
    const picks = conflicts.map(() => [])
    let manual = false

    const header = h('div.cv-header', {},
        h('div.cv-title', {}, h('span.cv-badge', { text: 'CONFLICTO' }), h('b', { text: file })),
        h('div.cv-actions', {},
            h('button.secondary', { text: 'Usar todo de la rama actual (ours)', onclick: () => takeSide('ours') }),
            h('button.secondary', { text: 'Usar todo de la rama entrante (theirs)', onclick: () => takeSide('theirs') }),
            h('button.primary', { html: `${iconSvg('check', 14)} Guardar y marcar resuelto`, onclick: save, disabled: !conflicts.length && info.working === null }),
            h('button.icon-btn', { html: iconSvg('x', 16), title: 'Cerrar (Esc)', onclick: onClose })))
    container.append(header)

    async function takeSide(side) {
        const label = side === 'ours' ? 'la rama actual (ours)' : 'la rama entrante (theirs)'
        if (!await confirmBox(`¿Resolver "${file}" usando ${label}?`, 'Se descartarán los cambios del otro lado en este archivo.')) return
        const done = busy('Resolviendo…')
        try {
            await gitwise.call('repo:resolve-side', repo, file, side)
            toast(`"${file}" resuelto con ${label}`, 'success')
            onDone()
        } catch (e) { toastError(e) } finally { done() }
    }

    if (!conflicts.length) {
        const why = info.working === null
            ? 'El archivo se eliminó en uno de los lados. Elige qué versión conservar con los botones de arriba.'
            : 'No se encontraron marcadores de conflicto en el archivo (puede ser binario o ya editado). Puedes elegir un lado o marcarlo como resuelto tal cual.'
        container.append(h('div.cv-empty', {}, h('p', { text: why }),
            info.working !== null ? h('button.primary', {
                text: 'Marcar como resuelto tal cual',
                onclick: async () => {
                    try { await gitwise.call('repo:stage', repo, [file]); onDone() } catch (e) { toastError(e) }
                },
            }) : null))
        return
    }

    const counter = h('span.cv-counter')
    const leftPane = h('div.cv-pane.ours')
    const rightPane = h('div.cv-pane.theirs')
    const output = h('textarea.cv-output', { spellcheck: false })
    output.addEventListener('input', () => { manual = true; updateCounter() })

    const sideLabel = (seg, side) => (side === 'ours' ? seg.oursLabel : seg.theirsLabel) || side

    function buildPane(pane, side) {
        pane.innerHTML = ''
        const title = side === 'ours'
            ? `A · Rama actual (ours) — ${conflicts[0].oursLabel || 'HEAD'}`
            : `B · Rama entrante (theirs) — ${conflicts[0].theirsLabel || ''}`
        pane.append(h('div.cv-pane-title', { text: title }))
        const body = h('div.cv-pane-body')
        let lineNo = 1
        let ci = 0
        for (const seg of segments) {
            if (seg.type === 'common') {
                for (const l of seg.lines) body.append(h('div.cv-line', {}, h('span.ln', { text: lineNo++ }), h('span.code', { text: l || ' ' })))
                continue
            }
            const idx = ci++
            const chosen = picks[idx].includes(side)
            const order = picks[idx].indexOf(side)
            const block = h(`div.cv-block${chosen ? '.chosen' : ''}`, {
                onclick: () => toggle(idx, side),
                title: 'Clic para incluir/quitar este bloque en el resultado',
            })
            block.append(h('div.cv-block-head', {},
                h('span.cv-check', { html: iconSvg(chosen ? 'check-circle' : 'plus', 14) }),
                h('span', { text: `Conflicto ${idx + 1} · ${sideLabel(seg, side)}` }),
                chosen && picks[idx].length > 1 ? h('span.cv-order', { text: `#${order + 1}` }) : null))
            const lines = seg[side]
            if (!lines.length) block.append(h('div.cv-line.muted', {}, h('span.ln'), h('span.code', { text: '(vacío en este lado)' })))
            for (const l of lines) block.append(h('div.cv-line', {}, h('span.ln', { text: lineNo++ }), h('span.code', { text: l || ' ' })))
            body.append(block)
        }
        pane.append(body)
    }

    function buildOutput() {
        const out = []
        let ci = 0
        for (const seg of segments) {
            if (seg.type === 'common') { out.push(...seg.lines); continue }
            const idx = ci++
            if (!picks[idx].length) {
                // Sin elegir: dejamos los marcadores para que se note en el resultado.
                out.push(`<<<<<<< ${seg.oursLabel}`, ...seg.ours, '=======', ...seg.theirs, `>>>>>>> ${seg.theirsLabel}`)
                continue
            }
            for (const side of picks[idx]) out.push(...seg[side])
        }
        return out.join('\n')
    }

    function updateCounter() {
        const pending = (output.value.match(/^<<<<<<< /gm) || []).length
        counter.textContent = pending
            ? `${pending} conflicto(s) sin resolver`
            : 'Todos los conflictos resueltos'
        counter.className = `cv-counter ${pending ? 'pending' : 'ok'}`
    }

    async function toggle(idx, side) {
        if (manual && !await confirmBox('Has editado el resultado a mano.', 'Si cambias la selección se regenerará el resultado y perderás esas ediciones.', { ok: 'Regenerar' })) return
        manual = false
        const p = picks[idx]
        const at = p.indexOf(side)
        if (at === -1) p.push(side)
        else p.splice(at, 1)
        refresh()
    }

    function refresh() {
        const sl = leftPane.querySelector('.cv-pane-body')
        const sr = rightPane.querySelector('.cv-pane-body')
        const keepL = sl ? sl.scrollTop : 0
        const keepR = sr ? sr.scrollTop : 0
        buildPane(leftPane, 'ours')
        buildPane(rightPane, 'theirs')
        leftPane.querySelector('.cv-pane-body').scrollTop = keepL
        rightPane.querySelector('.cv-pane-body').scrollTop = keepR
        output.value = buildOutput()
        updateCounter()
    }

    async function save() {
        const content = output.value
        if (/^(<<<<<<<|>>>>>>>) /m.test(content)) {
            if (!await confirmBox('El resultado todavía tiene marcadores de conflicto.', '¿Guardarlo igualmente y marcarlo como resuelto?', { ok: 'Guardar igualmente', danger: true })) return
        }
        const done = busy('Guardando…')
        try {
            await gitwise.call('repo:resolve-content', repo, file, content)
            toast(`"${file}" marcado como resuelto`, 'success')
            onDone()
        } catch (e) { toastError(e) } finally { done() }
    }

    container.append(
        h('div.cv-help', {},
            h('span', { text: 'Haz clic en los bloques de A y/o B para incluirlos en el resultado (en el orden en que los elijas). También puedes editar el resultado directamente.' }),
            counter),
        h('div.cv-sides', {}, leftPane, rightPane),
        h('div.cv-output-wrap', {}, h('div.cv-pane-title', { text: 'Resultado' }), output))
    refresh()
}
