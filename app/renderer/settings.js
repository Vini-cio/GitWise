/* Preferencias: tema, pull, fetch automático, diffs y perfil de git. */
/* global gitwise */

const Prefs = {
    get(key, def) {
        const v = localStorage.getItem(`pref:${key}`)
        return v === null ? def : JSON.parse(v)
    },
    set(key, val) {
        localStorage.setItem(`pref:${key}`, JSON.stringify(val))
    },
}

// ---------- Tema ----------

const systemDark = window.matchMedia('(prefers-color-scheme: dark)')

function applyTheme() {
    const pref = Prefs.get('theme', 'dark')
    const theme = pref === 'system' ? (systemDark.matches ? 'dark' : 'light') : pref
    document.documentElement.dataset.theme = theme
    const btn = $('#sb-theme')
    if (btn) btn.innerHTML = iconSvg(theme === 'dark' ? 'moon' : 'sun', 14)
}
systemDark.addEventListener('change', applyTheme)

function toggleTheme() {
    const cur = document.documentElement.dataset.theme
    Prefs.set('theme', cur === 'dark' ? 'light' : 'dark')
    applyTheme()
}

// ---------- Fetch automático ----------

let autoFetchTimer = null
let lastFetch = null

function scheduleAutoFetch() {
    clearInterval(autoFetchTimer)
    const minutes = Prefs.get('autoFetch', 10)
    if (!minutes) return
    autoFetchTimer = setInterval(async () => {
        if (!S.repo || !S.snap || !S.snap.remotes.length || document.hidden) return
        const behind = () => { const c = S.snap && S.snap.refs.local.find((b) => b.current); return c ? { name: c.name, upstream: c.upstream, n: c.behind } : null }
        const before = behind()
        try {
            await gitwise.call('repo:fetch', S.repo)
            markFetched()
            await refresh({ quiet: true })
            const after = behind()
            if (before && after && after.name === before.name && after.n > before.n) {
                notify(`${S.snap.name}: ${after.n - before.n} commit(s) nuevo(s)`, `${after.upstream} tiene cambios que no tienes en ${after.name}.`)
            }
        } catch { /* silencioso: sin red o sin credenciales */ }
    }, minutes * 60 * 1000)
}

function markFetched() {
    lastFetch = Date.now()
    updateStatusBar()
}

// ---------- Perfil ----------

async function profileDialog() {
    let p
    let sig
    try {
        p = await gitwise.call('repo:get-profile', S.repo)
        sig = await gitwise.call('repo:get-signing', S.repo)
    } catch (e) { return toastError(e) }
    const fields = [
        { type: 'section', label: 'Global (todos los repositorios)' },
        { name: 'globalName', label: 'Nombre', value: p.globalName, placeholder: 'Ana García' },
        { name: 'globalEmail', label: 'Email', value: p.globalEmail, placeholder: 'ana@ejemplo.com' },
    ]
    if (S.repo) {
        fields.push(
            { type: 'section', label: `Solo en ${S.snap ? S.snap.name : 'este repositorio'} (opcional)` },
            { type: 'note', label: 'Déjalo vacío para usar el perfil global. Útil para separar trabajo y proyectos personales.' },
            { name: 'localName', label: 'Nombre', value: p.localName },
            { name: 'localEmail', label: 'Email', value: p.localEmail },
        )
    }
    fields.push(
        { type: 'section', label: 'Firma de commits (global)' },
        { name: 'sign', label: 'Firmar los commits', type: 'checkbox', value: sig.sign },
        { name: 'signTags', label: 'Firmar los tags anotados', type: 'checkbox', value: sig.signTags },
        {
            name: 'format', label: 'Tipo de clave', type: 'select', value: sig.format,
            options: [{ value: 'openpgp', label: 'GPG (OpenPGP)' }, { value: 'ssh', label: 'SSH' }, { value: 'x509', label: 'X.509 (gpgsm)' }],
        },
        { name: 'key', label: 'Clave', value: sig.key, placeholder: 'ID de la clave GPG o ruta a la clave pública SSH (~/.ssh/id_ed25519.pub)' },
        { type: 'note', label: 'GitHub y GitLab marcan como "Verified" los commits firmados si subes allí la misma clave.' },
    )
    const v = await form({ title: 'Perfil de git', message: 'El nombre y el email aparecen como autor de tus commits.', fields, ok: 'Guardar', width: 520 })
    if (!v) return
    if (v.sign && !v.key.trim() && v.format === 'ssh') return toast('Para firmar con SSH indica la ruta de tu clave pública.', 'warn')
    try {
        await gitwise.call('repo:set-profile', S.repo, { scope: 'global', name: v.globalName.trim(), email: v.globalEmail.trim() })
        if (S.repo) await gitwise.call('repo:set-profile', S.repo, { scope: 'local', name: v.localName.trim(), email: v.localEmail.trim() })
        await gitwise.call('repo:set-signing', S.repo, { scope: 'global', sign: v.sign, signTags: v.signTags, format: v.format, key: v.key.trim() })
        toast('Perfil guardado', 'success')
        loadProfile()
    } catch (e) { toastError(e) }
}

let currentProfile = null
const profileWarned = new Set()

async function loadProfile() {
    try {
        const p = await gitwise.call('repo:get-profile', S.repo)
        currentProfile = { name: p.localName || p.globalName, email: p.localEmail || p.globalEmail, local: !!(p.localName || p.localEmail) }
    } catch { currentProfile = null }
    updateStatusBar()
    if (S.repo && currentProfile && !currentProfile.name && !profileWarned.has(S.repo)) {
        profileWarned.add(S.repo)
        toast('Configura tu nombre y email de git para poder hacer commits (barra inferior → perfil).', 'warn', 9000)
    }
}

// ---------- Ventana de preferencias ----------

async function settingsDialog() {
    const v = await form({
        title: 'Preferencias',
        width: 500,
        fields: [
            { type: 'section', label: 'Apariencia' },
            {
                name: 'theme', label: 'Tema', type: 'select', value: Prefs.get('theme', 'dark'),
                options: [{ value: 'dark', label: 'Oscuro' }, { value: 'light', label: 'Claro' }, { value: 'system', label: 'Según el sistema' }],
            },
            {
                name: 'diffMode', label: 'Vista de diffs', type: 'select', value: S.diffMode,
                options: [{ value: 'inline', label: 'En línea' }, { value: 'split', label: 'Lado a lado' }],
            },
            { type: 'section', label: 'Remotos' },
            {
                name: 'pullMode', label: 'Pull', type: 'select', value: localStorage.getItem('pullMode') || 'merge',
                options: [{ value: 'merge', label: 'Merge (por defecto en git)' }, { value: 'rebase', label: 'Rebase (historial lineal)' }],
            },
            {
                name: 'autoFetch', label: 'Fetch automático', type: 'select', value: String(Prefs.get('autoFetch', 10)),
                options: [{ value: '0', label: 'Desactivado' }, { value: '5', label: 'Cada 5 minutos' }, { value: '10', label: 'Cada 10 minutos' }, { value: '30', label: 'Cada 30 minutos' }],
            },
            { type: 'section', label: 'Gráfico' },
            {
                name: 'limit', label: 'Commits a cargar al abrir', type: 'select', value: String(Prefs.get('limit', 1500)),
                options: ['500', '1500', '5000', '20000'].map((n) => ({ value: n, label: n })),
            },
            { name: 'avatars', label: 'Mostrar fotos de los autores (Gravatar y GitHub)', type: 'checkbox', value: Prefs.get('avatars', true) },
            { type: 'section', label: 'Comportamiento' },
            { name: 'watch', label: 'Actualizar al momento cuando cambian los archivos', type: 'checkbox', value: Prefs.get('watch', true) },
            { name: 'notify', label: 'Avisos del sistema (operaciones largas y commits nuevos en el remoto)', type: 'checkbox', value: Prefs.get('notify', true) },
            { name: 'checkUpdates', label: 'Avisar cuando haya una versión nueva de GitWise', type: 'checkbox', value: Prefs.get('checkUpdates', true) },
        ],
        ok: 'Guardar',
    })
    if (!v) return
    Prefs.set('theme', v.theme)
    applyTheme()
    S.diffMode = v.diffMode
    localStorage.setItem('diffMode', v.diffMode)
    localStorage.setItem('pullMode', v.pullMode)
    Prefs.set('autoFetch', +v.autoFetch)
    scheduleAutoFetch()
    const avatarsChanged = v.avatars !== Prefs.get('avatars', true)
    Prefs.set('avatars', v.avatars)
    Prefs.set('watch', v.watch)
    Prefs.set('notify', v.notify)
    Prefs.set('checkUpdates', v.checkUpdates)
    if (S.repo) gitwise.call('app:watch', v.watch ? S.repo : null).catch(() => {})
    if (avatarsChanged && S.snap) renderGraph()
    const newLimit = +v.limit
    if (newLimit !== Prefs.get('limit', 1500)) {
        Prefs.set('limit', newLimit)
        S.limit = newLimit
        refresh()
    }
    toast('Preferencias guardadas', 'success', 2000)
}

// ---------- Barra de estado ----------

function updateStatusBar() {
    const user = $('#sb-user')
    if (user) {
        user.innerHTML = ''
        user.append(icon('user', 13), document.createTextNode(currentProfile && currentProfile.name
            ? ` ${currentProfile.name}${currentProfile.local ? ' (este repo)' : ''}`
            : ' Configurar perfil'))
        user.classList.toggle('warn', !(currentProfile && currentProfile.name))
    }
    const f = $('#sb-fetch')
    if (f) f.textContent = lastFetch ? `Último fetch ${timeAgo(Math.floor(lastFetch / 1000))}` : ''
    const b = $('#sb-branch')
    if (b && S.snap) {
        const cur = S.snap.refs.local.find((x) => x.current)
        b.innerHTML = ''
        b.append(icon('branch', 13), document.createTextNode(` ${S.snap.head.branch || 'HEAD separado'}`))
        if (cur && cur.upstream) {
            b.append(h('span.muted', { text: `  →  ${cur.upstream}` }))
            if (cur.ahead || cur.behind) b.append(h('span.sb-sync', { text: `  ↑${cur.ahead} ↓${cur.behind}` }))
        } else if (cur) {
            b.append(h('span.muted', { text: '  ·  sin publicar' }))
        }
    }
}
setInterval(updateStatusBar, 60 * 1000)
