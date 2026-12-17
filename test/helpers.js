// Utilidades para los tests: repos temporales con una configuración de git aislada.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitwise-test-'))
const globalConfig = path.join(root, 'gitconfig')
fs.writeFileSync(globalConfig, '[init]\n\tdefaultBranch = main\n')

// Antes de cargar git.js: así hereda este entorno y no toca la configuración del usuario.
Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
})

let n = 0
function tmpDir(name = 'repo') {
    const dir = path.join(root, `${name}-${++n}`)
    fs.mkdirSync(dir, { recursive: true })
    return fs.realpathSync(dir)
}

function sh(cwd, ...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: process.env })
}

function write(repo, file, content) {
    const full = path.join(repo, file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
}

const read = (repo, file) => fs.readFileSync(path.join(repo, file), 'utf8')

// Repo con un primer commit.
function makeRepo(files = { 'README.md': 'hola\n' }) {
    const dir = tmpDir()
    sh(dir, 'init', '-q', '-b', 'main')
    for (const [f, c] of Object.entries(files)) write(dir, f, c)
    sh(dir, 'add', '-A')
    sh(dir, 'commit', '-q', '-m', 'inicio')
    return dir
}

function commitFile(repo, file, content, message) {
    write(repo, file, content)
    sh(repo, 'add', '--', file)
    sh(repo, 'commit', '-q', '-m', message || `cambia ${file}`)
    return sh(repo, 'rev-parse', 'HEAD').trim()
}

process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* nada */ } })

module.exports = { tmpDir, sh, write, read, makeRepo, commitFile }
