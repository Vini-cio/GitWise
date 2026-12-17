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

// Cabecera del parche (diff --git, ---, +++…) sin las líneas de hunks.
function patchHeader(parsed) {
    return parsed.header.filter((l) => /^(diff --git|index |--- |\+\+\+ |new file|deleted file|old mode|new mode)/.test(l))
}

// Parche solo con las líneas elegidas (claves "hunk:línea").
// Al aplicar hacia delante (preparar), una línea añadida no elegida se omite y una
// borrada no elegida pasa a ser contexto. Al aplicar al revés (quitar del stage o
// descartar) es al contrario, porque el lado de destino es el nuevo.
function linePatch(parsed, selected, { reverse = false } = {}) {
    const sel = selected instanceof Set ? selected : new Set(selected)
    const out = []
    for (const [hi, hk] of parsed.hunks.entries()) {
        if (!hk.lines.some((l, li) => sel.has(`${hi}:${li}`) && (l.type === 'add' || l.type === 'del'))) continue
        const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(hk.header)
        const body = []
        let oldCount = 0
        let newCount = 0
        let lastKept = false
        for (const [li, l] of hk.lines.entries()) {
            const picked = sel.has(`${hi}:${li}`)
            if (l.type === 'meta') { if (lastKept) body.push(l.text); continue }
            let line = null
            if (l.type === 'ctx') line = ` ${l.text}`
            else if (l.type === 'add') line = picked ? `+${l.text}` : reverse ? ` ${l.text}` : null
            else if (l.type === 'del') line = picked ? `-${l.text}` : reverse ? null : ` ${l.text}`
            lastKept = line !== null
            if (line === null) continue
            body.push(line)
            if (line[0] !== '+') oldCount++
            if (line[0] !== '-') newCount++
        }
        out.push(`@@ -${m[1]},${oldCount} +${m[2]},${newCount} @@${m[3]}`, ...body)
    }
    if (!out.length) return null
    return [...patchHeader(parsed), ...out].join('\n') + '\n'
}

// Resalta las palabras que cambian entre una línea borrada y su pareja añadida.
function wordDiff(a, b) {
    const ta = a.match(/\s+|\w+|[^\w\s]/g) || []
    const tb = b.match(/\s+|\w+|[^\w\s]/g) || []
    if (ta.length * tb.length > 40000 || !ta.length || !tb.length) return [esc(a), esc(b)]
    // LCS por programación dinámica sobre los tokens.
    const dp = Array.from({ length: ta.length + 1 }, () => new Uint16Array(tb.length + 1))
    for (let i = ta.length - 1; i >= 0; i--) {
        for (let j = tb.length - 1; j >= 0; j--) {
            dp[i][j] = ta[i] === tb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
        }
    }
    // Si casi nada coincide, resaltar toda la línea no ayuda.
    const common = dp[0][0]
    if (common < Math.min(ta.length, tb.length) * 0.3) return [esc(a), esc(b)]
    const outA = []
    const outB = []
    let i = 0
    let j = 0
    const push = (arr, tok, changed) => {
        const last = arr[arr.length - 1]
        if (last && last.changed === changed) last.text += tok
        else arr.push({ text: tok, changed })
    }
    while (i < ta.length && j < tb.length) {
        if (ta[i] === tb[j]) { push(outA, ta[i++], false); push(outB, tb[j++], false) } else if (dp[i + 1][j] >= dp[i][j + 1]) push(outA, ta[i++], true)
        else push(outB, tb[j++], true)
    }
    while (i < ta.length) push(outA, ta[i++], true)
    while (j < tb.length) push(outB, tb[j++], true)
    const html = (arr) => arr.map((p) => (p.changed && p.text.trim() ? `<mark>${esc(p.text)}</mark>` : esc(p.text))).join('')
    return [html(outA), html(outB)]
}

// HTML de cada línea de un hunk, con las palabras cambiadas resaltadas.
function hunkLineHtml(hk) {
    const out = hk.lines.map((l) => esc(l.text))
    let i = 0
    const L = hk.lines
    while (i < L.length) {
        if (L[i].type !== 'del') { i++; continue }
        const dels = []
        const adds = []
        while (i < L.length && L[i].type === 'del') dels.push(i++)
        while (i < L.length && L[i].type === 'add') adds.push(i++)
        const n = Math.min(dels.length, adds.length)
        for (let k = 0; k < n; k++) {
            const [a, b] = wordDiff(L[dels[k]].text, L[adds[k]].text)
            out[dels[k]] = a
            out[adds[k]] = b
        }
    }
    return out
}

// Parche con un único hunk, listo para `git apply`.
function hunkPatch(parsed, idx) {
    return [...patchHeader(parsed), ...parsed.hunks[idx].raw].join('\n') + '\n'
}

// Atributo para poder elegir la línea (solo en diffs que se pueden preparar).
const selAttr = (actions, hi, li, l) => (actions && (l.type === 'add' || l.type === 'del') ? ` data-sel="${hi}:${li}" title="Clic para elegir esta línea · Mayús+clic para elegir un rango"` : '')

function renderInline(parsed, actions) {
    const rows = []
    for (const [hi, hk] of parsed.hunks.entries()) {
        rows.push(`<tr class="hunk"><td colspan="3">${hunkActionsHtml(hi, actions)}${esc(hk.header)}</td></tr>`)
        const html = hunkLineHtml(hk)
        for (const [li, l] of hk.lines.entries()) {
            if (l.type === 'meta') {
                rows.push(`<tr class="meta"><td></td><td></td><td>${esc(l.text)}</td></tr>`)
                continue
            }
            const sign = l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '
            const sa = selAttr(actions, hi, li, l)
            rows.push(`<tr class="${l.type}"><td class="ln"${sa}>${l.oldN ?? ''}</td><td class="ln"${sa}>${l.newN ?? ''}</td>` +
                `<td class="code"><span class="sign">${sign}</span>${html[li] || ' '}</td></tr>`)
        }
    }
    return `<table class="diff-table inline">${rows.join('')}</table>`
}

// Empareja bloques de líneas borradas y añadidas para mostrarlos lado a lado.
function renderSplit(parsed, actions) {
    const rows = []
    for (const [hi, hk] of parsed.hunks.entries()) {
        rows.push(`<tr class="hunk"><td colspan="4">${hunkActionsHtml(hi, actions)}${esc(hk.header)}</td></tr>`)
        const html = hunkLineHtml(hk)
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
            while (i < L.length && L[i].type === 'del') dels.push(i++)
            while (i < L.length && L[i].type === 'add') adds.push(i++)
            const n = Math.max(dels.length, adds.length)
            for (let k = 0; k < n; k++) {
                const d = dels[k]
                const a = adds[k]
                rows.push('<tr>' +
                    (d !== undefined ? `<td class="ln del"${selAttr(actions, hi, d, L[d])}>${L[d].oldN}</td><td class="code del">${html[d] || ' '}</td>` : '<td class="ln empty"></td><td class="code empty"></td>') +
                    (a !== undefined ? `<td class="ln add"${selAttr(actions, hi, a, L[a])}>${L[a].newN}</td><td class="code add">${html[a] || ' '}</td>` : '<td class="ln empty"></td><td class="code empty"></td>') +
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

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif)$/i
const isImagePath = (p) => IMAGE_EXT.test(p || '')

function imageMime(p) {
    const ext = (p.split('.').pop() || '').toLowerCase()
    return { jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', ico: 'image/x-icon' }[ext] || `image/${ext}`
}

// Para los tests en Node (en la app estos archivos se cargan como scripts normales).
if (typeof module !== 'undefined') module.exports = { parseDiff, diffStats, hunkPatch, linePatch, wordDiff, isImagePath }
