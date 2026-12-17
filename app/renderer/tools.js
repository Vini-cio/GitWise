/* Herramientas: reflog, bisect, comparar, limpieza, parches, remotos, .gitignore,
 * exportar, buscar archivos, avatares, notificaciones, arrastrar ramas y actualizaciones. */
/* global gitwise */

// ======================================================================
// Avatares (Gravatar o GitHub), con las iniciales de respaldo
// ======================================================================

const Avatars = {
    urls: new Map(), // email -> url | null
    failed: new Set(),
    pending: null,
}

function avatarEl(name, email, cls = '') {
    const el = h(`span.avatar${cls}`, { text: initials(name), style: { background: avatarColor(email) }, 'data-email': email || '' })
    attachAvatar(el, email)
    return el
}

function attachAvatar(el, email) {
    if (!Prefs.get('avatars', true) || !email || Avatars.failed.has(email)) return
    const url = Avatars.urls.get(email)
    if (!url) return
    const img = h('img', { src: url, alt: '', loading: 'lazy', draggable: false })
    img.addEventListener('error', () => { Avatars.failed.add(email); img.remove() })
    el.append(img)
}

// Pide al proceso principal las URL de los emails que aún no conoce y las pinta.
async function hydrateAvatars(root = document) {
    if (!Prefs.get('avatars', true)) return
    const els = $$('.avatar[data-email]', root)
    const missing = [...new Set(els.map((e) => e.dataset.email).filter((e) => e && !Avatars.urls.has(e)))]
    if (missing.length) {
        try {
            const map = await gitwise.call('app:avatar-urls', missing)
            for (const [e, url] of Object.entries(map)) Avatars.urls.set(e, url)
        } catch { return }
    }
    for (const el of els) if (!el.querySelector('img')) attachAvatar(el, el.dataset.email)
}

// ======================================================================
// Notificaciones del sistema (solo si la ventana no está activa)
// ======================================================================

function notify(title, body) {
    if (!Prefs.get('notify', true) || document.hasFocus()) return
    try {
        const n = new Notification(title, { body, silent: false })
        n.onclick = () => window.focus()
    } catch { /* sin permisos */ }
}

// ======================================================================
// Reflog: estados anteriores de HEAD
// ======================================================================

const REFLOG_KINDS = [
    [/^commit \(amend\)/, 'amend'], [/^commit \(initial\)/, 'commit inicial'], [/^commit \(merge\)/, 'merge'], [/^commit/, 'commit'],
    [/^checkout/, 'checkout'], [/^reset/, 'reset'], [/^merge/, 'merge'], [/^rebase/, 'rebase'], [/^pull/, 'pull'],
    [/^cherry-pick/, 'cherry-pick'], [/^revert/, 'revert'], [/^branch/, 'rama'], [/^clone/, 'clone'],
]

function reflogKind(action) {
    for (const [re, label] of REFLOG_KINDS) if (re.test(action)) return label
    return action.split(':')[0]
}

async function showReflog() {
    const done = busy('Leyendo el reflog…')
    let entries
    try { entries = await gitwise.call('repo:reflog', S.repo) } catch (e) { return toastError(e) } finally { done() }
    showCenter('history')
    const view = $('#history-view')
    view.innerHTML = ''
    const q = h('input.search-input.small', { placeholder: 'Filtrar…', spellcheck: false })
    const list = h('div.reflog-list')
    const render = () => {
        const f = q.value.trim().toLowerCase()
        list.innerHTML = ''
        for (const e of entries) {
            if (f && !`${e.action} ${e.subject} ${e.hash}`.toLowerCase().includes(f)) continue
            const loaded = S.rows.some((c) => c.hash === e.hash)
            list.append(h(`div.reflog-row${S.selected === e.hash ? '.selected' : ''}`, {
                title: `${e.selector}\n${e.action}\n${e.hash}${loaded ? '' : '\n(ya no está en ninguna rama visible)'}`,
                onclick: (ev) => {
                    $$('.reflog-row.selected', list).forEach((r) => r.classList.remove('selected'))
                    ev.currentTarget.classList.add('selected')
                    S.selected = e.hash
                    renderPanel()
                },
                ondblclick: () => { if (loaded) { closeCenter(); selectCommit(e.hash, true) } },
                oncontextmenu: (ev) => { ev.preventDefault(); reflogMenu(e) },
            },
            h('span.reflog-kind', { text: reflogKind(e.action) }),
            h('div.reflog-main', {}, h('div.reflog-action', { text: e.action.replace(/^[^:]+:\s*/, '').replace(/\b([0-9a-f]{7})[0-9a-f]{33}\b/g, '$1') }), h('div.muted.small', { text: e.subject })),
            loaded ? null : h('span.badge.gone', { text: 'huérfano', title: 'Este estado ya no está en ninguna rama: créale una para recuperarlo.' }),
            h('span.sha', { text: short(e.hash) }),
            h('span.muted.small.reflog-time', { text: timeAgo(e.time), title: fullDate(e.time) })))
        }
        if (!list.children.length) list.append(h('div.empty-state', { text: 'Sin entradas.' }))
    }
    q.addEventListener('input', debounce(render, 100))
    view.append(
        h('div.view-header', {},
            h('div.view-title', {}, h('span.view-ico', { html: iconSvg('history', 16) }), h('b', { text: 'Reflog' }),
                h('span.muted', { text: '  ·  dónde ha estado HEAD. Clic derecho para recuperar un estado.' })),
            h('div.view-actions', {}, q, h('button.icon-btn', { title: 'Cerrar (Esc)', html: iconSvg('x', 16), onclick: closeCenter }))),
        h('div.diff-scroll', {}, list))
    render()
}

async function reflogMenu(e) {
    const cur = currentBranch()
    const id = await contextMenu([
        { id: 'branch', label: 'Crear rama aquí…' },
        { id: 'checkout', label: 'Checkout de este estado (HEAD separado)' },
        { id: 'reset', label: `Volver ${cur || 'HEAD'} a este estado (reset --keep)`, enabled: !!cur },
        { type: 'separator' },
        { id: 'copy', label: 'Copiar SHA' },
    ])
    if (id === 'branch') newBranchDialog(e.hash)
    if (id === 'checkout') act('Checkout…', () => call('repo:checkout', S.repo, e.hash), { undo: { kind: 'checkout', label: `checkout ${short(e.hash)}` } })
    if (id === 'reset' && await confirmBox(`¿Mover ${cur} a ${short(e.hash)}?`, 'Los cambios sin commit se conservan si no chocan. Puedes deshacerlo con ⌘Z.', { ok: 'Mover rama' })) {
        const ok = await act('Moviendo la rama…', () => call('repo:reset-keep', S.repo, e.hash), { success: `${cur} está ahora en ${short(e.hash)}`, undo: { kind: 'head', label: `volver a ${e.selector}` } })
        if (ok) showReflog()
    }
    if (id === 'copy') copy(e.hash, 'SHA copiado')
}

// ======================================================================
// Bisect
// ======================================================================

function bisectInfo() {
    return (S.snap && S.snap.bisect) || { active: false }
}

function bisectReport(r) {
    if (r && r.done) {
        S.bisectCulprit = r.culprit
        toast(`Encontrado: ${short(r.culprit)} es el primer commit con el fallo.`, 'success', 12000)
        notify('Bisect terminado', `El fallo empezó en ${short(r.culprit)}`)
    } else if (r && r.left !== undefined) {
        toast(`Quedan ${r.left} commit(s) por probar (unos ${r.steps} paso(s)). Prueba el código y márcalo.`, 'info', 7000)
    }
}

async function bisectStartDialog(preset = {}) {
    if (bisectInfo().active) return toast('Ya hay un bisect en curso: usa la barra de arriba.', 'info')
    const st = S.snap.status
    if (st.staged.length || st.unstaged.filter((f) => f.code !== '?').length) return toast('Haz commit o stash de tus cambios antes de empezar un bisect.', 'warn')
    const v = await form({
        title: 'Buscar el commit que introdujo un fallo',
        message: 'Git irá saltando entre commits (búsqueda binaria). En cada uno pruebas el código y dices si funciona o falla.',
        fields: [
            { name: 'bad', label: 'Commit donde falla', value: preset.bad || 'HEAD', required: true },
            { name: 'good', label: 'Commit donde aún funcionaba (tag, rama o SHA)', value: preset.good || (S.snap.refs.tags[0] ? S.snap.refs.tags[0].name : ''), placeholder: 'v1.0.0' },
            { type: 'note', label: 'Si no sabes cuál funcionaba, déjalo vacío y márcalo después desde el gráfico (clic derecho → Bisect).' },
        ],
        ok: 'Empezar',
        width: 520,
    })
    if (!v) return
    let result
    const ok = await act('Empezando bisect…', async () => { result = await call('repo:bisect-start', S.repo, { bad: v.bad.trim(), good: v.good.trim() || null }) })
    if (ok) bisectReport(result)
}

async function bisectMark(verdict, hash) {
    let result
    const label = { good: 'bueno', bad: 'malo', skip: 'saltado' }[verdict]
    const ok = await act(`Marcando como ${label}…`, async () => { result = await call('repo:bisect-mark', S.repo, { verdict, hash: hash || null }) })
    if (ok) bisectReport(result)
}

async function bisectEnd() {
    const culprit = S.bisectCulprit
    const ok = await act('Terminando bisect…', () => call('repo:bisect-reset', S.repo), { success: 'Bisect terminado: has vuelto a tu rama.' })
    S.bisectCulprit = null
    if (ok && culprit) selectCommit(culprit, true)
}

// Contenido del banner superior cuando hay un bisect en curso.
function bisectBanner(el) {
    const b = bisectInfo()
    const head = S.snap.head.hash
    let msg
    if (S.bisectCulprit) msg = `Bisect: el fallo empezó en ${short(S.bisectCulprit)}`
    else if (!b.bad) msg = 'Bisect en curso · marca un commit donde falle'
    else if (!b.good.length) msg = 'Bisect en curso · marca un commit donde aún funcionara'
    else msg = `Bisect en curso · prueba ${short(head)}: ¿funciona?`
    el.append(h('div.op-msg', {}, h('span', { html: iconSvg('search', 16) }), h('span', { text: msg })))
    const actions = h('div.op-actions')
    if (S.bisectCulprit) {
        actions.append(h('button.secondary.sm', { text: 'Ver commit', onclick: () => selectCommit(S.bisectCulprit, true) }))
    } else if (b.bad && b.good.length) {
        actions.append(
            h('button.primary.sm', { text: 'Funciona (bueno)', onclick: () => bisectMark('good') }),
            h('button.danger.sm', { text: 'Falla (malo)', onclick: () => bisectMark('bad') }),
            h('button.secondary.sm', { text: 'No se puede probar', title: 'git bisect skip', onclick: () => bisectMark('skip') }))
    }
    actions.append(h('button.secondary.sm', { text: 'Terminar bisect', onclick: bisectEnd }))
    el.append(actions)
}

function bisectMenuItems() {
    const b = bisectInfo()
    if (!b.active) {
        return {
            label: 'Bisect',
            submenu: [
                { id: 'bisect-good-start', label: 'Empezar: aquí funcionaba (HEAD falla)' },
                { id: 'bisect-bad-start', label: 'Empezar: aquí falla' },
            ],
        }
    }
    return {
        label: 'Bisect',
        submenu: [
            { id: 'bisect-good', label: 'Marcar como bueno (funciona)' },
            { id: 'bisect-bad', label: 'Marcar como malo (falla)' },
            { id: 'bisect-skip', label: 'Saltar este commit' },
        ],
    }
}

function bisectMenuAction(id, c) {
    if (id === 'bisect-good-start') bisectStartDialog({ bad: 'HEAD', good: c.hash })
    if (id === 'bisect-bad-start') bisectStartDialog({ bad: c.hash, good: '' })
    if (id === 'bisect-good') bisectMark('good', c.hash)
    if (id === 'bisect-bad') bisectMark('bad', c.hash)
    if (id === 'bisect-skip') bisectMark('skip', c.hash)
}

// ======================================================================
// Comparar dos commits, ramas o tags
// ======================================================================

async function compareDialog(preset = {}) {
    const refs = [...S.snap.refs.local.map((b) => b.name), ...S.snap.refs.remote.map((b) => b.name), ...S.snap.refs.tags.map((t) => t.name)]
    const v = await form({
        title: 'Comparar',
        message: 'Muestra qué cambia del primero al segundo. Puedes escribir una rama, un tag o un SHA.',
        fields: [
            { name: 'from', label: 'Desde', value: preset.from || currentBranch() || 'HEAD', required: true },
            { name: 'to', label: 'Hasta', value: preset.to || refs.find((r) => r !== currentBranch()) || '', required: true },
            { type: 'note', label: `Atajo: ${MOD}clic en un segundo commit del gráfico para compararlo con el seleccionado.` },
        ],
        ok: 'Comparar',
        width: 480,
    })
    if (v) showCompare(v.from.trim(), v.to.trim())
}

async function showCompare(from, to) {
    const done = busy('Comparando…')
    let data
    try { data = await call('repo:compare', S.repo, { from, to }) } catch (e) { return toastError(e) } finally { done() }
    const label = (r) => (/^[0-9a-f]{40}$/.test(r) ? short(r) : r)
    showCenter('history')
    const view = $('#history-view')
    view.innerHTML = ''
    const list = h('div.hist-list')
    const diffBox = h('div.hist-diff')
    let current = null
    const select = async (f, row) => {
        current = f
        $$('.file-row.selected', list).forEach((r) => r.classList.remove('selected'))
        row.classList.add('selected')
        try {
            const text = await call('repo:diff', S.repo, { kind: 'commit', file: f.path, orig: f.orig, hash: to, parent: from, ignoreWs: S.ignoreWs })
            if (current !== f) return
            const parsed = parseDiff(text)
            diffBox.innerHTML = ''
            diffBox.append(h('div.diff-scroll', { html: renderDiffHtml(text, S.diffMode, null, parsed) }))
        } catch (e) { toastError(e) }
    }
    data.files.forEach((f, i) => {
        const row = fileRow(f, { onclick: () => select(f, row), actions: [] })
        list.append(row)
        if (i === 0) setTimeout(() => select(f, row), 0)
    })
    if (!data.files.length) list.append(h('div.empty-state', { text: 'No hay diferencias de contenido.' }))
    view.append(
        h('div.view-header', {},
            h('div.view-title', {}, h('span.view-ico', { html: iconSvg('split', 16) }), h('span', { text: 'Comparar ' }),
                h('b', { text: label(from) }), h('span', { text: ' → ' }), h('b', { text: label(to) }),
                h('span.muted', { text: `  ·  ${data.files.length} archivo(s) · ${data.ahead} commit(s) en ${label(to)} que no están en ${label(from)}${data.behind ? `, ${data.behind} al revés` : ''}` })),
            h('div.view-actions', {},
                h('button.secondary.sm', { text: 'Invertir', onclick: () => showCompare(to, from) }),
                h('button.icon-btn', { title: 'Cerrar (Esc)', html: iconSvg('x', 16), onclick: closeCenter }))),
        h('div.hist-body', {}, list, diffBox))
}

// ======================================================================
// Limpiar archivos sin seguimiento
// ======================================================================

async function cleanDialog() {
    const v = await form({
        title: 'Limpiar archivos sin seguimiento',
        message: 'Borra del disco los archivos que git no sigue. Antes verás la lista.',
        fields: [
            { name: 'dirs', label: 'Incluir carpetas sin seguimiento', type: 'checkbox', value: true },
            { name: 'ignored', label: 'Incluir también los archivos ignorados (compilados, dependencias…)', type: 'checkbox', value: false },
        ],
        ok: 'Ver qué se borra',
    })
    if (!v) return
    let files
    try { files = await call('repo:clean-preview', S.repo, v) } catch (e) { return toastError(e) }
    if (!files.length) return toast('No hay nada que limpiar.', 'info')
    const shown = files.slice(0, 25).join('\n') + (files.length > 25 ? `\n… y ${files.length - 25} más` : '')
    if (!await confirmBox(`¿Borrar ${files.length} elemento(s)?`, `${shown}\n\nNo se puede deshacer.`, { ok: 'Borrar', danger: true })) return
    act('Limpiando…', () => call('repo:clean', S.repo, v), { success: `${files.length} elemento(s) borrados` })
}

// ======================================================================
// Parches y exportar
// ======================================================================

async function savePatchDialog(c) {
    const name = `${short(c.hash)}-${(c.subject || 'cambio').toLowerCase().replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 50)}.patch`
    const file = await call('app:save-file', { title: 'Guardar parche', defaultPath: name, filters: [{ name: 'Parche', extensions: ['patch', 'diff'] }] })
    if (!file) return
    try {
        await call('repo:save-patch', S.repo, { hash: c.hash, file })
        toast('Parche guardado', 'success')
    } catch (e) { toastError(e) }
}

async function applyPatchDialog() {
    const file = await call('app:pick-file', { title: 'Aplicar parche', filters: [{ name: 'Parches', extensions: ['patch', 'diff'] }, { name: 'Todos', extensions: ['*'] }] })
    if (!file) return
    let info
    try { info = await call('repo:apply-patch-file', S.repo, file, { check: true }) } catch (e) {
        if (!await confirmBox('El parche no se aplica limpiamente.', `${e.message}\n\n¿Intentarlo con merge a tres bandas? Puede dejar conflictos.`, { ok: 'Intentar' })) return
        info = null
    }
    const mail = info && info.mail
    act('Aplicando parche…', () => call('repo:apply-patch-file', S.repo, file), {
        success: mail ? 'Parche aplicado como commit' : 'Parche aplicado: revisa los cambios y haz commit',
        undo: mail ? { kind: 'head', label: 'aplicar parche' } : undefined,
    })
}

async function archiveDialog(c) {
    const base = `${(S.snap && S.snap.name) || 'repo'}-${short(c.hash)}.zip`
    const file = await call('app:save-file', { title: 'Exportar como .zip', defaultPath: base, filters: [{ name: 'ZIP', extensions: ['zip'] }] })
    if (!file) return
    const done = busy('Exportando…')
    try {
        await call('repo:archive', S.repo, { hash: c.hash, file })
        toast('Exportado', 'success')
    } catch (e) { toastError(e) } finally { done() }
}

// ======================================================================
// Remotos y tags
// ======================================================================

async function remoteMenu(r) {
    const id = await contextMenu([
        { id: 'web', label: 'Abrir en el navegador' },
        { id: 'copy', label: 'Copiar URL' },
        { type: 'separator' },
        { id: 'rename', label: 'Renombrar…' },
        { id: 'url', label: 'Cambiar URL…' },
        { id: 'tags', label: 'Publicar todos los tags aquí' },
        { type: 'separator' },
        { id: 'remove', label: `Quitar ${r.name}` },
    ])
    if (id === 'web') openRemoteWeb(r.url)
    if (id === 'copy') copy(r.url, 'URL copiada')
    if (id === 'rename') {
        const v = await form({ title: `Renombrar ${r.name}`, fields: [{ name: 'to', label: 'Nuevo nombre', value: r.name, required: true }], ok: 'Renombrar' })
        if (v && v.to.trim() !== r.name) act('Renombrando remoto…', () => call('repo:rename-remote', S.repo, { from: r.name, to: v.to.trim() }), { success: 'Remoto renombrado' })
    }
    if (id === 'url') {
        const v = await form({ title: `URL de ${r.name}`, fields: [{ name: 'url', label: 'URL', value: r.url, required: true }], ok: 'Guardar', width: 560 })
        if (v && v.url.trim() !== r.url) {
            const ok = await act('Cambiando URL…', () => call('repo:set-remote-url', S.repo, { name: r.name, url: v.url.trim() }), { success: 'URL cambiada' })
            if (ok) loadExtras()
        }
    }
    if (id === 'tags') act('Publicando tags…', () => call('repo:push-tags', S.repo, r.name), { success: 'Tags publicados' })
    if (id === 'remove' && await confirmBox(`¿Quitar el remoto ${r.name}?`, 'Se olvidan sus ramas remotas en este repositorio. El servidor no se toca.', { ok: 'Quitar', danger: true })) {
        const ok = await act('Quitando remoto…', () => call('repo:remove-remote', S.repo, r.name), { success: 'Remoto quitado' })
        if (ok) loadExtras()
    }
}

async function remotesAction() {
    const list = S.snap.remotes
    if (!list.length) return addRemoteDialog()
    const id = await contextMenu([...list.map((r) => ({ id: r.name, label: `${r.name}  ·  ${r.url}` })), { type: 'separator' }, { id: '__add', label: 'Añadir remoto…' }])
    if (id === '__add') addRemoteDialog()
    else if (id) remoteMenu(list.find((r) => r.name === id))
}

async function pushTagsAction() {
    const list = S.snap.remotes
    if (!list.length) return toast('El repositorio no tiene remotos.', 'info')
    let remote = list[0].name
    if (list.length > 1) {
        remote = await contextMenu(list.map((r) => ({ id: r.name, label: `Publicar tags en ${r.name}` })))
        if (!remote) return
    }
    act('Publicando tags…', () => call('repo:push-tags', S.repo, remote), { success: `Tags publicados en ${remote}` })
}

// ======================================================================
// .gitignore
// ======================================================================

const GITIGNORE_TEMPLATES = {
    '': '',
    Node: 'node_modules/\nnpm-debug.log*\nyarn-error.log*\n.env\n.env.*\n!.env.example\ndist/\nbuild/\ncoverage/\n.cache/\n',
    Python: '__pycache__/\n*.py[cod]\n*.egg-info/\n.venv/\nvenv/\n.env\n.pytest_cache/\n.mypy_cache/\ndist/\nbuild/\n',
    Java: '*.class\n*.jar\n*.war\ntarget/\nbuild/\n.gradle/\nout/\n',
    Go: 'bin/\n*.exe\n*.test\n*.out\nvendor/\n',
    Rust: 'target/\n**/*.rs.bk\n',
    '.NET': 'bin/\nobj/\n*.user\n*.suo\n.vs/\n',
    PHP: 'vendor/\n.env\ncomposer.phar\n',
}
const GITIGNORE_COMMON = '\n# Sistema y editores\n.DS_Store\nThumbs.db\n.idea/\n.vscode/\n*.swp\n'

function gitignoreTemplate(name) {
    if (!name) return ''
    if (name === 'basic') return GITIGNORE_COMMON.trimStart()
    return (GITIGNORE_TEMPLATES[name] || '') + GITIGNORE_COMMON
}

async function ignoreFileMenuItems(f) {
    const items = []
    if (f.code === '?') {
        const parts = f.path.split('/')
        const name = parts[parts.length - 1]
        const ext = name.includes('.') && !name.startsWith('.') ? name.split('.').pop() : null
        items.push({ id: 'ign-file', label: 'Ignorar este archivo' })
        if (ext) items.push({ id: 'ign-ext', label: `Ignorar todos los *.${ext}` })
        if (parts.length > 1) items.push({ id: 'ign-dir', label: `Ignorar la carpeta ${parts.slice(0, -1).join('/')}/` })
    } else if (f.code !== 'D' && f.code !== 'A') {
        items.push({ id: 'ign-untrack', label: 'Dejar de seguir e ignorar (se conserva en disco)' })
    }
    return items
}

async function ignoreFileAction(id, f) {
    const parts = f.path.split('/')
    let pattern = null
    if (id === 'ign-file') pattern = `/${f.path}`
    if (id === 'ign-ext') pattern = `*.${parts[parts.length - 1].split('.').pop()}`
    if (id === 'ign-dir') pattern = `/${parts.slice(0, -1).join('/')}/`
    if (pattern) return act('Añadiendo a .gitignore…', () => call('repo:ignore', S.repo, pattern), { success: `Añadido a .gitignore: ${pattern}` })
    if (id === 'ign-untrack' && await confirmBox(`¿Dejar de seguir ${f.path}?`, 'Se quita del repositorio (el archivo sigue en tu disco) y se añade a .gitignore. Haz commit para que el cambio llegue al resto.', { ok: 'Dejar de seguir' })) {
        act('Dejando de seguir…', () => call('repo:untrack-ignore', S.repo, f.path), { success: 'Archivo ignorado' })
    }
}

async function editGitignore() {
    const text = await call('repo:read-text', S.repo, '.gitignore')
    const v = await form({
        title: '.gitignore',
        message: 'Un patrón por línea. Empieza por / para referirte a la raíz del repositorio y termina en / para carpetas.',
        fields: [{ name: 'content', label: 'Contenido', type: 'textarea', rows: 16, value: text }],
        ok: 'Guardar',
        width: 600,
    })
    if (v) act('Guardando .gitignore…', () => call('repo:write-gitignore', S.repo, v.content.endsWith('\n') || !v.content ? v.content : `${v.content}\n`), { success: '.gitignore guardado' })
}

// ======================================================================
// Buscar cualquier archivo del repositorio
// ======================================================================

async function findFile() {
    if (!S.repo) return
    let files
    try { files = await call('repo:list-files', S.repo) } catch (e) { return toastError(e) }
    openPalette('files', files)
}

// ======================================================================
// Arrastrar una rama sobre otra (merge / rebase)
// ======================================================================

function makeBranchDraggable(el, ref) {
    el.draggable = true
    el.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('application/x-gitwise-branch', JSON.stringify(ref))
        e.dataTransfer.effectAllowed = 'move'
        document.body.classList.add('dragging-branch')
    })
    el.addEventListener('dragend', () => document.body.classList.remove('dragging-branch'))
}

function makeBranchDropTarget(el, target) {
    el.addEventListener('dragover', (e) => {
        if (!e.dataTransfer.types.includes('application/x-gitwise-branch')) return
        e.preventDefault()
        el.classList.add('drop-over')
    })
    el.addEventListener('dragleave', () => el.classList.remove('drop-over'))
    el.addEventListener('drop', (e) => {
        el.classList.remove('drop-over')
        const raw = e.dataTransfer.getData('application/x-gitwise-branch')
        if (!raw) return
        e.preventDefault()
        e.stopPropagation()
        const source = JSON.parse(raw)
        if (source.name !== target.name) branchDropMenu(source, target)
    })
}

async function branchDropMenu(source, target) {
    const cur = currentBranch()
    const items = []
    if (target.name === cur) {
        items.push({ id: 'merge', label: `Merge ${source.name} en ${cur}` }, { id: 'rebase-onto-source', label: `Rebase ${cur} sobre ${source.name}` })
    } else if (source.name === cur) {
        items.push({ id: 'rebase-onto-target', label: `Rebase ${cur} sobre ${target.name}` }, { id: 'merge-target', label: `Merge ${target.name} en ${cur}` })
    } else if (target.type === 'local') {
        items.push({ id: 'checkout-merge', label: `Checkout ${target.name} y merge ${source.name}` })
    }
    if (source.type === 'local' && target.type !== 'tag') items.push({ type: 'separator' }, { id: 'compare', label: `Comparar ${target.name} → ${source.name}` })
    if (source.type === 'local' && S.forge && ['github', 'gitlab', 'bitbucket', 'azure'].includes(S.forge.kind)) {
        items.push({ id: 'pr', label: `Crear pull request de ${source.name} en ${target.name.replace(/^[^/]+\//, '')}` })
    }
    if (!items.length) return
    const id = await contextMenu(items)
    if (id === 'merge') mergeDialog(source.name)
    if (id === 'merge-target') mergeDialog(target.name)
    if (id === 'rebase-onto-source' || id === 'rebase-onto-target') {
        const onto = id === 'rebase-onto-source' ? source.name : target.name
        if (await confirmBox(`¿Rebase de ${cur} sobre ${onto}?`, 'Reescribe los commits de tu rama actual sobre la otra. No lo hagas con commits ya publicados que otros usen.', { ok: 'Rebase' })) {
            act('Rebase…', () => call('repo:rebase', S.repo, onto), { success: 'Rebase completado', undo: { kind: 'head', label: `rebase sobre ${onto}` } })
        }
    }
    if (id === 'checkout-merge') {
        const ok = await act(`Checkout ${target.name}…`, () => call('repo:checkout', S.repo, target.name), { undo: { kind: 'checkout', label: `checkout ${target.name}` } })
        if (ok) mergeDialog(source.name)
    }
    if (id === 'compare') showCompare(target.name, source.name)
    if (id === 'pr') {
        try {
            const url = await call('repo:forge-pr-url', S.repo, source.name)
            const base = target.name.replace(/^[^/]+\//, '')
            const withBase = S.forge.kind === 'github'
                ? url.replace('/compare/', `/compare/${encodeURIComponent(base)}...`)
                : S.forge.kind === 'gitlab' ? `${url}&merge_request%5Btarget_branch%5D=${encodeURIComponent(base)}`
                    : S.forge.kind === 'bitbucket' ? `${url}&dest=${encodeURIComponent(base)}` : `${url}&targetRef=${encodeURIComponent(base)}`
            call('app:open-external', withBase)
        } catch (e) { toastError(e) }
    }
}

// ======================================================================
// Servicios de alojamiento: abrir en la web
// ======================================================================

async function openRemoteWeb(url) {
    const m = /^[\w.-]+@([^:/]+):(.+)$/.exec(url) || /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(url)
    if (!m) return toast('No sé abrir esta URL en el navegador.', 'warn')
    call('app:open-external', `https://${m[1]}/${m[2].replace(/\.git\/?$/, '')}`)
}

// ======================================================================
// Actualizaciones
// ======================================================================

async function checkForUpdates({ manual = false } = {}) {
    try {
        const r = await call('app:check-update')
        if (r.newer) {
            toast(`Hay una versión nueva de GitWise: ${r.latest} (tienes ${r.current}). Clic aquí para descargarla.`, 'info', 0, { onclick: () => call('app:open-external', r.url) })
        } else if (manual) {
            toast(r.latest ? `Tienes la última versión (${r.current}).` : 'Aún no hay versiones publicadas.', 'success')
        }
    } catch (e) {
        if (manual) toastError(e)
    }
}
