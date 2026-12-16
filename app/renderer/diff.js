/* Análisis y dibujo de diffs unificados (vista en línea y lado a lado). */

function parseDiff(text) {
    const result = { binary: false, hunks: [], header: [] }
    if (!text) return result
    const lines = text.split('\n')
    let hunk = null
    let oldN = 0
    let newN = 0
    for (const line of lines) {
        if (line.startsWith('Binary files') || line.startsWith('GIT binary patch')) {
            result.binary = true
            continue
        }
        const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line)
        if (m) {
            hunk = { header: line, context: m[3].trim(), lines: [], raw: [line] }
            result.hunks.push(hunk)
            oldN = +m[1]
            newN = +m[2]
            continue
        }
        if (!hunk) {
            result.header.push(line)
            continue
        }
        if (line.length) hunk.raw.push(line)
        if (line.startsWith('+')) hunk.lines.push({ type: 'add', text: line.slice(1), newN: newN++ })
        else if (line.startsWith('-')) hunk.lines.push({ type: 'del', text: line.slice(1), oldN: oldN++ })
        else if (line.startsWith('\\')) hunk.lines.push({ type: 'meta', text: line })
        else if (line.startsWith(' ')) hunk.lines.push({ type: 'ctx', text: line.slice(1), oldN: oldN++, newN: newN++ })
    }
    return result
}

function diffStats(parsed) {
    let add = 0
    let del = 0
    for (const hk of parsed.hunks) for (const l of hk.lines) {
        if (l.type === 'add') add++
        else if (l.type === 'del') del++
    }
    return { add, del }
}

function hunkActionsHtml(idx, actions) {
    if (!actions || !actions.length) return ''
    return `<span class="hunk-actions">${actions.map((a) =>
        `<button class="hunk-btn${a.danger ? ' danger' : ''}" data-hunk="${idx}" data-hunk-action="${a.id}">${esc(a.label)}</button>`).join('')}</span>`
}

// Parche con un único hunk, listo para `git apply`.
function hunkPatch(parsed, idx) {
    const head = parsed.header.filter((l) => /^(diff --git|index |--- |\+\+\+ |new file|deleted file|old mode|new mode)/.test(l))
    return [...head, ...parsed.hunks[idx].raw].join('\n') + '\n'
}

function renderInline(parsed, actions) {
    const rows = []
    for (const [hi, hk] of parsed.hunks.entries()) {
        rows.push(`<tr class="hunk"><td colspan="3">${hunkActionsHtml(hi, actions)}${esc(hk.header)}</td></tr>`)
        for (const l of hk.lines) {
            if (l.type === 'meta') {
                rows.push(`<tr class="meta"><td></td><td></td><td>${esc(l.text)}</td></tr>`)
                continue
            }
            const sign = l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '
            rows.push(`<tr class="${l.type}"><td class="ln">${l.oldN ?? ''}</td><td class="ln">${l.newN ?? ''}</td>` +
                `<td class="code"><span class="sign">${sign}</span>${esc(l.text) || ' '}</td></tr>`)
        }
    }
    return `<table class="diff-table inline">${rows.join('')}</table>`
}

// Empareja bloques de líneas borradas y añadidas para mostrarlos lado a lado.
function renderSplit(parsed, actions) {
    const rows = []
    for (const [hi, hk] of parsed.hunks.entries()) {
        rows.push(`<tr class="hunk"><td colspan="4">${hunkActionsHtml(hi, actions)}${esc(hk.header)}</td></tr>`)
        let i = 0
        const L = hk.lines
        while (i < L.length) {
            if (L[i].type === 'ctx') {
                const t = esc(L[i].text) || ' '
                rows.push(`<tr class="ctx"><td class="ln">${L[i].oldN}</td><td class="code">${t}</td><td class="ln">${L[i].newN}</td><td class="code">${t}</td></tr>`)
                i++
                continue
            }
            if (L[i].type === 'meta') { i++; continue }
            const dels = []
            const adds = []
            while (i < L.length && L[i].type === 'del') dels.push(L[i++])
            while (i < L.length && L[i].type === 'add') adds.push(L[i++])
            const n = Math.max(dels.length, adds.length)
            for (let k = 0; k < n; k++) {
                const d = dels[k]
                const a = adds[k]
                rows.push('<tr>' +
                    (d ? `<td class="ln del">${d.oldN}</td><td class="code del">${esc(d.text) || ' '}</td>` : '<td class="ln empty"></td><td class="code empty"></td>') +
                    (a ? `<td class="ln add">${a.newN}</td><td class="code add">${esc(a.text) || ' '}</td>` : '<td class="ln empty"></td><td class="code empty"></td>') +
                    '</tr>')
            }
        }
    }
    return `<table class="diff-table split">${rows.join('')}</table>`
}

function renderDiffHtml(text, mode = 'inline', actions = null, parsed = parseDiff(text)) {
    if (parsed.binary) return '<div class="diff-empty">Archivo binario: no se puede mostrar el diff.</div>'
    if (!parsed.hunks.length) {
        const meta = parsed.header.filter((l) => /^(old mode|new mode|similarity|rename|deleted file|new file)/.test(l))
        return `<div class="diff-empty">${meta.length ? esc(meta.join('\n')) : 'Sin cambios de contenido.'}</div>`
    }
    return mode === 'split' ? renderSplit(parsed, actions) : renderInline(parsed, actions)
}
