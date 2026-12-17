// Puente seguro entre la interfaz y el proceso principal.
// La interfaz no tiene acceso a Node: solo puede llamar a los canales permitidos.
const { contextBridge, ipcRenderer } = require('electron')

const ALLOWED = /^(app|repo|flow):[a-z0-9-]+$/

contextBridge.exposeInMainWorld('gitwise', {
    async call(channel, ...args) {
        if (!ALLOWED.test(channel)) throw new Error(`Canal no permitido: ${channel}`)
        const res = await ipcRenderer.invoke(channel, ...args)
        if (!res.ok) {
            const err = new Error(res.error)
            err.code = res.code
            throw err
        }
        return res.data
    },
    onMenu(cb) {
        ipcRenderer.on('menu', (_e, action, payload) => cb(action, payload))
    },
    onProgress(cb) {
        ipcRenderer.on('git-progress', (_e, line) => cb(line))
    },
    onFocus(cb) {
        ipcRenderer.on('window-focus', () => cb())
    },
    onRepoChanged(cb) {
        ipcRenderer.on('repo-changed', (_e, repo) => cb(repo))
    },
    platform: process.platform,
})
