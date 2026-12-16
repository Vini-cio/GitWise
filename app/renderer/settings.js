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
        try {
            await gitwise.call('repo:fetch', S.repo)
            markFetched()
            refresh({ quiet: true })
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
    try { p = await gitwise.call('repo:get-profile', S.repo) } catch (e) { return toastError(e) }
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
    const v = await form({ title: 'Perfil de git', message: 'El nombre y el email aparecen como autor de tus commits.', fields, ok: 'Guardar', width: 480 })
    if (!v) return
    try {
        await gitwise.call('repo:set-profile', S.repo, { scope: 'global', name: v.globalName.trim(), email: v.globalEmail.trim() })
        if (S.repo) await gitwise.call('repo:set-profile', S.repo, { scope: 'local', name: v.localName.trim(), email: v.localEmail.trim() })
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
