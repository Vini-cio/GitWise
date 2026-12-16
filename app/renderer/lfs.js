/* Git LFS: patrones seguidos, archivos y descarga, con git-lfs instalado o sin él. */
/* global gitwise */

const LFS_URL = 'https://git-lfs.com'

async function loadLfs(repo = S.repo) {
    try {
        const info = await gitwise.call('repo:lfs-info', repo)
        if (repo === S.repo) S.lfs = info
    } catch { if (repo === S.repo) S.lfs = null }
}

function lfsSidebarSection(section, match) {
    const lfs = S.lfs
    if (!lfs || !lfs.used) return
    const children = []
    if (!lfs.installed) {
        children.push(h('div.sb-item.warn', { title: 'Este repositorio usa Git LFS. Instálalo para descargar los archivos grandes.', onclick: lfsDialog },
            h('span.ico', { html: iconSvg('alert', 14) }), h('span.name', { text: 'git-lfs no está instalado' })))
    } else {
        const missing = lfs.files.filter((f) => !f.downloaded).length
        if (missing) {
            children.push(h('div.sb-item.warn', { title: 'Descargar los archivos LFS que faltan (git lfs pull)', onclick: lfsPull },
                h('span.ico', { html: iconSvg('download', 14) }), h('span.name', { text: `${missing} archivo(s) sin descargar` })))
        }
    }
    for (const p of lfs.patterns.filter((x) => match(x.pattern))) {
        children.push(h('div.sb-item', {
            title: `${p.pattern}\nen ${p.file}`,
            onclick: lfsDialog,
            oncontextmenu: async (e) => {
                e.preventDefault()
                const id = await contextMenu([{ id: 'untrack', label: `Dejar de seguir ${p.pattern} con LFS`, enabled: lfs.installed }, { id: 'open', label: 'Gestionar Git LFS…' }])
                if (id === 'untrack') lfsUntrack(p.pattern)
                if (id === 'open') lfsDialog()
            },
        }, h('span.ico', { html: iconSvg('file', 14) }), h('span.name.mono', { text: p.pattern })))
    }
    section('lfs', 'database', 'Git LFS', lfs.files.length || lfs.patterns.length, children,
        h('button.sb-add', { title: 'Gestionar Git LFS', html: iconSvg('settings', 14), onclick: (e) => { e.stopPropagation(); lfsDialog() } }))
}

async function lfsTrack(pattern) {
    const ok = await act('Siguiendo con LFS…', () => gitwise.call('repo:lfs-track', S.repo, pattern),
        { success: `${pattern} se guardará con Git LFS. El cambio en .gitattributes ya está preparado.` })
    if (ok) await loadLfs()
    renderSidebar()
    return ok
}

async function lfsUntrack(pattern) {
    const ok = await act('Dejando de seguir…', () => gitwise.call('repo:lfs-untrack', S.repo, pattern),
        { success: `${pattern} ya no se guarda con LFS. El cambio en .gitattributes ya está preparado.` })
    if (ok) await loadLfs()
    renderSidebar()
    return ok
}

async function lfsPull() {
    const ok = await act('Descargando archivos LFS…', () => gitwise.call('repo:lfs-pull', S.repo), { success: 'Archivos LFS descargados' })
    if (ok) await loadLfs()
    renderSidebar()
    return ok
}

// Menú contextual de un archivo con cambios: seguirlo con LFS por extensión o por ruta.
async function lfsTrackFileDialog(file) {
    if (!S.lfs || !S.lfs.installed) return lfsDialog()
    const ext = /\.([^./\\]+)$/.exec(file)
    const options = []
    if (ext) options.push({ value: `*.${ext[1]}`, label: `Todos los .${ext[1]}`, hint: `Patrón *.${ext[1]}` })
    options.push({ value: file, label: 'Solo este archivo', hint: file })
    const res = await form({
        title: 'Guardar con Git LFS',
        message: 'Los archivos seguidos con LFS se suben a un almacén aparte y el repositorio solo guarda un puntero. Útil para binarios grandes: imágenes, vídeos, diseños, modelos…',
        fields: [{ name: 'pattern', type: 'radio', options, value: options[0].value }],
        ok: 'Seguir con LFS',
    })
    if (!res || !res.pattern) return
    if (await lfsTrack(res.pattern)) {
        toast('Si el archivo ya estaba en commits anteriores, esos commits siguen guardándolo sin LFS.', 'info', 7000)
    }
}

async function lfsDialog() {
    if (!S.repo) return
    await loadLfs()
    return new Promise((resolve) => {
        const root = $('#modal-root')
        const body = h('div.modal-body.lfs-body')
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true); resolve() }
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close() } }
        const rerender = async () => { await loadLfs(); render() }

        const render = () => {
            const lfs = S.lfs
            body.innerHTML = ''
            if (!lfs) { body.append(h('p.modal-message', { text: 'No se pudo leer el estado de Git LFS.' })); return }

            if (!lfs.installed) {
                body.append(h('div.lfs-callout.warn', {},
                    h('span', { html: iconSvg('alert', 18) }),
                    h('div', {},
                        h('b', { text: 'Git LFS no está instalado' }),
                        h('p', { text: lfs.used
                            ? 'Este repositorio guarda archivos grandes con Git LFS. Sin él verás punteros de texto en lugar de los archivos reales.'
                            : 'Instálalo para guardar archivos grandes (imágenes, vídeos, binarios) fuera del historial de git.' }),
                        h('p.hint', { text: 'macOS: brew install git-lfs · Windows: viene con Git for Windows · Linux: apt/dnf install git-lfs' }),
                        h('button.secondary', { html: `${iconSvg('external', 14)} Descargar Git LFS`, onclick: () => gitwise.call('app:open-external', LFS_URL) }))))
            } else if (!lfs.hooks) {
                body.append(h('div.lfs-callout', {},
                    h('span', { html: iconSvg('info', 18) }),
                    h('div', {},
                        h('b', { text: 'Git LFS no está activado en este repositorio' }),
                        h('p', { text: 'Actívalo para que los archivos seguidos se suban y descarguen con LFS (git lfs install --local).' }),
                        h('button.primary', {
                            text: 'Activar Git LFS',
                            onclick: async () => { if (await act('Activando Git LFS…', () => gitwise.call('repo:lfs-install', S.repo), { success: 'Git LFS activado', refreshAfter: false })) rerender() },
                        }))))
            }
            if (lfs.version) body.append(h('p.hint.lfs-version', { text: lfs.version }))

            // Patrones
            body.append(h('div.form-section', { text: 'Tipos de archivo guardados con LFS' }))
            const list = h('div.lfs-list')
            if (!lfs.patterns.length) list.append(h('div.lfs-empty', { text: 'Ninguno todavía. Añade un patrón, por ejemplo *.psd o assets/videos/**' }))
            for (const p of lfs.patterns) {
                list.append(h('div.lfs-row', {},
                    h('span.mono', { text: p.pattern }),
                    h('small', { text: p.file }),
                    h('button.mini', {
                        text: 'Dejar de seguir', disabled: !lfs.installed,
                        onclick: async () => { if (await lfsUntrack(p.pattern)) render() },
                    })))
            }
            body.append(list)
            if (lfs.installed) {
                const input = h('input', { type: 'text', placeholder: '*.psd', spellcheck: false })
                const add = async () => {
                    const v = input.value.trim()
                    if (!v) return input.focus()
                    if (await lfsTrack(v)) render()
                }
                input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add() } })
                body.append(h('div.row.lfs-add', {}, input, h('button.primary', { html: `${iconSvg('plus', 14)} Seguir con LFS`, onclick: add })))
            }

            // Archivos
            if (lfs.installed && lfs.used) {
                const missing = lfs.files.filter((f) => !f.downloaded).length
                body.append(h('div.form-section', {}, h('span', { text: `Archivos en LFS · ${lfs.files.length}` }),
                    missing ? h('span.lfs-missing', { text: ` · ${missing} sin descargar` }) : null))
                const files = h('div.lfs-list.files')
                if (!lfs.files.length) files.append(h('div.lfs-empty', { text: 'Ningún archivo versionado usa LFS todavía.' }))
                for (const f of lfs.files.slice(0, 300)) {
                    files.append(h('div.lfs-row', { title: `oid ${f.oid}` },
                        h('span', { html: iconSvg(f.downloaded ? 'check-circle' : 'download', 14), class: f.downloaded ? 'ok' : 'missing' }),
                        h('span.mono', { text: f.path }),
                        h('small', { text: f.downloaded ? 'descargado' : 'solo puntero' })))
                }
                body.append(files)
            }
        }

        const pullBtn = h('button.secondary', {
            html: `${iconSvg('download', 14)} Descargar archivos (lfs pull)`,
            onclick: async () => { if (await lfsPull()) render() },
        })
        const overlay = h('div.modal-overlay', { onmousedown: (e) => { if (e.target === overlay) close() } },
            h('div.modal.wide', {},
                h('div.modal-title', {}, h('span', { html: `${iconSvg('database', 17)} Git LFS` }), h('button.icon-btn', { title: 'Cerrar', html: iconSvg('x', 16), onclick: close })),
                body,
                h('div.modal-actions', {}, S.lfs && S.lfs.installed && S.lfs.used ? pullBtn : null, h('button.primary', { text: 'Cerrar', onclick: close }))))
        render()
        document.addEventListener('keydown', onKey, true)
        root.append(overlay)
    })
}
