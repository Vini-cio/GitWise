/* Historial de un archivo y vista blame (quién cambió cada línea). */
/* global gitwise */

async function showFileHistory(file) {
    const done = busy('Cargando historial…')
    let entries
    try {
        entries = await gitwise.call('repo:file-log', S.repo, file)
    } catch (e) {
        done()
        return toastError(e)
    }
    done()
    showCenter('history')
    const view = $('#history-view')
    view.innerHTML = ''
    const list = h('div.hist-list')
    const diffBox = h('div.hist-diff')
    let current = null

    const select = async (entry, row) => {
        current = entry
        $$('.hist-row.selected', list).forEach((r) => r.classList.remove('selected'))
        row.classList.add('selected')
        const opts = { kind: 'commit', file: entry.path, orig: entry.orig, hash: entry.hash, parent: entry.parents[0] || null }
        try {
            const text = await gitwise.call('repo:diff', S.repo, opts)
            if (current !== entry) return
            const parsed = parseDiff(text)
            const st = diffStats(parsed)
            diffBox.innerHTML = ''
            diffBox.append(
                h('div.hist-diff-head', {},
                    h('span.sha', { text: short(entry.hash) }),
                    h('b', { text: entry.subject }),
                    h('span.stat-add', { text: `+${st.add}` }),
                    h('span.stat-del', { text: `−${st.del}` }),
                    h('span.spacer'),
                    h('button.secondary.sm', { html: `${iconSvg('blame', 14)} Blame aquí`, onclick: () => showBlame(entry.path, entry.hash) }),
                    h('button.secondary.sm', { html: `${iconSvg('commit', 14)} Ver commit`, onclick: () => { closeCenter(); selectCommit(entry.hash, true) } })),
                h('div.diff-scroll', { html: renderDiffHtml(text, S.diffMode, null, parsed) }))
        } catch (e) { toastError(e) }
    }

    entries.forEach((e, i) => {
        const row = h('div.hist-row', { onclick: () => select(e, row) },
            h('span.avatar', { text: initials(e.author), style: { background: avatarColor(e.email) } }),
            h('div.hist-main', {},
                h('div.hist-subject', { text: e.subject }),
                h('div.hist-meta', {},
                    h('span', { text: `${e.author} · ${timeAgo(e.time)}` }),
                    e.orig ? h('span.badge.rename', { text: `renombrado desde ${e.orig}` }) : null,
                    e.code === 'A' ? h('span.badge.added', { text: 'creado' }) : null)))
        list.append(row)
        if (i === 0) setTimeout(() => select(e, row), 0)
    })

    view.append(
        h('div.view-header', {},
            h('div.view-title', {}, h('span.view-ico', { html: iconSvg('history', 16) }), h('span', { text: 'Historial de ' }), h('b', { text: file }), h('span.muted', { text: `  ·  ${entries.length} commit(s)` })),
            h('div.view-actions', {},
                h('button.secondary.sm', { html: `${iconSvg('blame', 14)} Blame`, onclick: () => showBlame(file) }),
                h('button.icon-btn', { title: 'Cerrar (Esc)', html: iconSvg('x', 16), onclick: closeCenter }))),
        h('div.hist-body', {}, list, diffBox))
    if (!entries.length) list.append(h('div.empty-state', { text: 'Este archivo no tiene historial todavía.' }))
}

async function showBlame(file, rev) {
    const done = busy('Calculando blame…')
    let data
    try {
        data = await gitwise.call('repo:blame', S.repo, file, rev || null)
    } catch (e) {
        done()
        return toastError(e)
    }
    done()
    showCenter('history')
    const view = $('#history-view')
    view.innerHTML = ''
    const { commits, lines } = data
    // Color por antigüedad: los cambios recientes más intensos.
    const times = Object.values(commits).map((c) => c.time || 0)
    const min = Math.min(...times)
    const max = Math.max(...times)
    const age = (t) => (max === min ? 1 : (t - min) / (max - min))

    const rows = []
    let prev = null
    lines.forEach((l, i) => {
        const c = commits[l.hash] || {}
        const first = l.hash !== prev
        prev = l.hash
        const uncommitted = /^0+$/.test(l.hash)
        const info = first
            ? `<div class="bl-info" data-hash="${l.hash}" title="${esc(c.subject || '')}">
                 ${uncommitted ? `<span class="avatar xs" style="background:var(--faint)">·</span>` : `<span class="avatar xs" style="background:${avatarColor(c.email)}">${esc(initials(c.author))}</span>`}
                 <span class="bl-author">${uncommitted ? 'Sin commit' : esc(c.author || '')}</span>
                 <span class="bl-date">${uncommitted ? '' : timeAgo(c.time)}</span>
                 <span class="bl-subject">${uncommitted ? '' : esc(c.subject || '')}</span>
               </div>`
            : ''
        rows.push(`<tr class="${first ? 'bl-first' : ''}">
            <td class="bl-gutter"><span class="bl-age" style="opacity:${(0.25 + age(c.time || min) * 0.75).toFixed(2)}"></span>${info}</td>
            <td class="ln">${i + 1}</td>
            <td class="code">${esc(l.text) || ' '}</td></tr>`)
    })

    view.append(
        h('div.view-header', {},
            h('div.view-title', {}, h('span.view-ico', { html: iconSvg('blame', 16) }), h('span', { text: 'Blame de ' }), h('b', { text: file }),
                rev ? h('span.muted', { text: `  en ${short(rev)}` }) : null),
            h('div.view-actions', {},
                h('button.secondary.sm', { html: `${iconSvg('history', 14)} Historial`, onclick: () => showFileHistory(file) }),
                h('button.icon-btn', { title: 'Cerrar (Esc)', html: iconSvg('x', 16), onclick: closeCenter }))),
        h('div.diff-scroll', { html: `<table class="diff-table blame-table">${rows.join('')}</table>` }))

    $$('.bl-info', view).forEach((el) => el.addEventListener('click', () => {
        const hash = el.dataset.hash
        if (/^0+$/.test(hash)) return
        closeCenter()
        selectCommit(hash, true)
    }))
}
