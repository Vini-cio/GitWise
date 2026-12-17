/* Utilidades de interfaz: DOM, modales, notificaciones, formato. */
/* global gitwise */

const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

// Crea un elemento: h('div.clase#id', { onclick, title }, hijos...)
function h(tag, attrs = {}, ...children) {
    const [, name = 'div', rest = ''] = /^([a-z0-9]*)(.*)$/i.exec(tag)
    const el = document.createElement(name || 'div')
    for (const m of rest.matchAll(/([.#])([\w-]+)/g)) {
        if (m[1] === '.') el.classList.add(m[2])
        else el.id = m[2]
    }
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v === undefined || v === null || v === false) continue
        if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
        else if (k === 'html') el.innerHTML = v
        else if (k === 'text') el.textContent = v
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
        else if (k in el && typeof v !== 'string') el[k] = v
        else el.setAttribute(k, v === true ? '' : v)
    }
    for (const c of children.flat()) {
        if (c === null || c === undefined || c === false) continue
        el.append(c instanceof Node ? c : document.createTextNode(String(c)))
    }
    return el
}

function timeAgo(ts) {
    const s = Math.floor(Date.now() / 1000) - ts
    if (s < 60) return 'ahora'
    if (s < 3600) return `hace ${Math.floor(s / 60)} min`
    if (s < 86400) return `hace ${Math.floor(s / 3600)} h`
    if (s < 86400 * 30) return `hace ${Math.floor(s / 86400)} d`
    return new Date(ts * 1000).toLocaleDateString()
}

function fullDate(ts) {
    return new Date(ts * 1000).toLocaleString()
}

function initials(name) {
    return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('')
}

// Color estable para el avatar a partir del correo.
function avatarColor(seed) {
    let n = 0
    for (const ch of seed || '') n = (n * 31 + ch.charCodeAt(0)) >>> 0
    return `hsl(${n % 360} 55% 45%)`
}

// ---------- Notificaciones ----------

const TOAST_ICONS = { info: 'info', success: 'check-circle', error: 'x-circle', warn: 'alert' }

function toast(message, type = 'info', ms = 4500, { onclick } = {}) {
    const el = h(`div.toast.${type}${onclick ? '.clickable' : ''}`, {}, h('span.toast-ico', { html: iconSvg(TOAST_ICONS[type] || 'info', 18) }), h('div.toast-msg', { text: message }))
    el.addEventListener('click', () => { el.remove(); if (onclick) onclick() })
    $('#toasts').append(el)
    if (ms) setTimeout(() => el.remove(), ms)
}

function toastError(e) {
    toast(e && e.message ? e.message : String(e), 'error', 12000)
}

// ---------- Indicador de trabajo ----------

let busyCount = 0
function busy(text) {
    busyCount++
    $('#busy-text').textContent = text || 'Trabajando…'
    $('#busy').classList.remove('hidden')
    return () => {
        busyCount = Math.max(0, busyCount - 1)
        if (!busyCount) $('#busy').classList.add('hidden')
    }
}

gitwise.onProgress((line) => {
    if (busyCount) $('#busy-text').textContent = line
})

// ---------- Modales ----------

// fields: [{ name, label, type: text|textarea|checkbox|select|folder|radio, value, options, placeholder, hint, required }]
function form({ title, message, fields = [], ok = 'Aceptar', danger = false, width }) {
    return new Promise((resolve) => {
        const root = $('#modal-root')
        const inputs = {}
        const close = (val) => {
            overlay.remove()
            document.removeEventListener('keydown', onKey, true)
            resolve(val)
        }
        const collect = () => {
            const out = {}
            for (const f of fields) {
                if (f.type === 'section' || f.type === 'note') continue
                const el = inputs[f.name]
                if (f.type === 'checkbox') out[f.name] = el.checked
                else if (f.type === 'radio') out[f.name] = (el.querySelector('input:checked') || {}).value
                else out[f.name] = el.value
            }
            return out
        }
        const submit = () => {
            const vals = collect()
            for (const f of fields) {
                if (f.required && !String(vals[f.name] || '').trim()) {
                    inputs[f.name].classList.add('invalid')
                    inputs[f.name].focus()
                    return
                }
            }
            close(vals)
        }
        const body = h('div.modal-body')
        if (message) body.append(h('p.modal-message', { text: message }))
        for (const f of fields) {
            if (f.type === 'section') { body.append(h('div.form-section', { text: f.label })); continue }
            if (f.type === 'note') { body.append(h('p.hint', { text: f.label })); continue }
            let control
            if (f.type === 'textarea') {
                control = h('textarea', { rows: f.rows || 4, placeholder: f.placeholder || '', spellcheck: false })
                control.value = f.value || ''
            } else if (f.type === 'checkbox') {
                control = h('input', { type: 'checkbox' })
                control.checked = !!f.value
            } else if (f.type === 'select') {
                control = h('select', {}, (f.options || []).map((o) => {
                    const opt = typeof o === 'string' ? { value: o, label: o } : o
                    return h('option', { value: opt.value, text: opt.label, selected: opt.value === f.value })
                }))
            } else if (f.type === 'radio') {
                control = h('div.radio-group', {}, (f.options || []).map((o) => h('label.radio', {},
                    h('input', { type: 'radio', name: `r-${f.name}`, value: o.value, checked: o.value === f.value }),
                    h('span', {}, h('b', { text: o.label }), o.hint ? h('small', { text: o.hint }) : null))))
            } else {
                control = h('input', { type: 'text', placeholder: f.placeholder || '', spellcheck: false })
                control.value = f.value || ''
            }
            inputs[f.name] = control
            if (f.type === 'checkbox') {
                body.append(h('label.field.check', {}, control, h('span', { text: f.label })))
            } else if (f.type === 'folder') {
                const pick = h('button.secondary', {
                    type: 'button',
                    html: `${iconSvg('folder', 14)} Elegir…`,
                    onclick: async () => {
                        const dir = await gitwise.call('app:pick-folder', { title: f.label })
                        if (dir) control.value = dir
                    },
                })
                body.append(h('label.field', {}, h('span', { text: f.label }), h('div.row', {}, control, pick)))
            } else {
                body.append(h('label.field', {}, h('span', { text: f.label }), control))
            }
            if (f.hint) body.append(h('p.hint', { text: f.hint }))
        }
        const overlay = h('div.modal-overlay', {
            onmousedown: (e) => { if (e.target === overlay) close(null) },
        }, h('div.modal', { style: width ? { width: `${width}px` } : null },
            h('div.modal-title', {}, h('span', { text: title }), h('button.icon-btn', { title: 'Cerrar', html: iconSvg('x', 16), onclick: () => close(null) })),
            body,
            h('div.modal-actions', {},
                h('button.secondary', { text: 'Cancelar', onclick: () => close(null) }),
                h(`button.${danger ? 'danger' : 'primary'}`, { text: ok, onclick: submit }))))
        const onKey = (e) => {
            if (e.key === 'Escape') { e.preventDefault(); close(null) }
            if (e.key === 'Enter' && (e.target.tagName !== 'TEXTAREA' || e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                submit()
            }
        }
        document.addEventListener('keydown', onKey, true)
        root.append(overlay)
        const first = body.querySelector('input:not([type=checkbox]):not([type=radio]), textarea, select')
        if (first) { first.focus(); if (first.select) first.select() }
    })
}

const confirmBox = (message, detail, opts = {}) => gitwise.call('app:confirm', { message, detail, ...opts })
const contextMenu = (items) => gitwise.call('app:context-menu', items)

function debounce(fn, ms) {
    let t
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms) }
}

const STATUS_LABELS = {
    M: 'Modificado', A: 'Añadido', D: 'Eliminado', R: 'Renombrado', C: 'Copiado',
    T: 'Cambio de tipo', U: 'Conflicto', '?': 'Nuevo',
}
