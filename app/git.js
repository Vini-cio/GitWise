// Envoltorio sobre el binario `git`. Todo se ejecuta con execFile/spawn (sin shell),
// así que los argumentos nunca se interpretan como comandos.
const { execFile, spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')

const SEP = '\x1f' // separador de campos
const REC = '\x1e' // separador de registros

// Las apps lanzadas desde el Finder/Dock en macOS heredan un PATH mínimo
// (/usr/bin:/bin...), sin Homebrew. Añadimos las rutas habituales para encontrar git y gh.
function augmentedPath() {
    const sep = process.platform === 'win32' ? ';' : ':'
    const extra = process.platform === 'win32'
        ? []
        : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/snap/bin', `${process.env.HOME}/.local/bin`]
    const parts = (process.env.PATH || '').split(sep).filter(Boolean)
    for (const e of extra) if (!parts.includes(e)) parts.push(e)
    return parts.join(sep)
}

const baseEnv = {
    ...process.env,
    PATH: augmentedPath(),
    GIT_TERMINAL_PROMPT: '0', // si faltan credenciales, falla en vez de quedarse colgado
    GIT_OPTIONAL_LOCKS: '0',
    LC_ALL: 'C',
}

class GitError extends Error {
    constructor(message, { code, stdout, stderr, args } = {}) {
        super(message)
        this.code = code
        this.stdout = stdout
        this.stderr = stderr
        this.args = args
    }
}

function run(cwd, args, { input, okCodes = [0], maxBuffer = 256 * 1024 * 1024, env, bin = 'git' } = {}) {
    return new Promise((resolve, reject) => {
        const opts = { cwd, env: env ? { ...baseEnv, ...env } : baseEnv, maxBuffer, encoding: 'utf8' }
        const child = execFile(bin, args, opts, (err, stdout, stderr) => {
            const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0
            if (err && !okCodes.includes(code)) {
                const msg = (stderr || stdout || err.message || '').trim()
                if (err.code === 'ENOENT') return reject(new GitError(`No se encontró "${bin}" en el sistema.`, { code: 'ENOENT', args }))
                return reject(new GitError(msg || `${bin} ${args[0]} falló`, { code, stdout, stderr, args }))
            }
            resolve({ stdout, stderr, code })
        })
        if (input !== undefined) {
            child.stdin.end(input)
        }
    })
}

// Para operaciones largas (clone, fetch, pull, push) que informan progreso por stderr.
function runStreaming(cwd, args, onProgress) {
    return new Promise((resolve, reject) => {
        const child = spawn('git', args, { cwd, env: baseEnv })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (d) => { stdout += d })
        child.stderr.on('data', (d) => {
            const text = d.toString()
            stderr += text
            if (onProgress) {
                const last = text.split(/[\r\n]+/).filter(Boolean).pop()
                if (last) onProgress(last)
            }
        })
        child.on('error', (e) => reject(new GitError(e.message, { args })))
        child.on('close', (code) => {
            if (code === 0) resolve({ stdout, stderr, code })
            else reject(new GitError(stderr.trim() || `git ${args[0]} falló`, { code, stdout, stderr, args }))
        })
    })
}

async function version() {
    const { stdout } = await run(process.cwd(), ['--version'])
    return stdout.trim()
}

async function repoRoot(dir) {
    const { stdout } = await run(dir, ['rev-parse', '--show-toplevel'])
    return stdout.trim()
}

async function gitPath(repo, name) {
    const { stdout } = await run(repo, ['rev-parse', '--git-path', name])
    return path.resolve(repo, stdout.trim())
}

async function exists(p) {
    try { await fs.access(p); return true } catch { return false }
}

// ---------- Estado general ----------

async function headInfo(repo) {
    let branch = null
    let detached = false
    let hash = null
    try {
        const { stdout } = await run(repo, ['symbolic-ref', '--short', '-q', 'HEAD'], { okCodes: [0, 1] })
        branch = stdout.trim() || null
    } catch { /* sin HEAD */ }
    try {
        const { stdout } = await run(repo, ['rev-parse', '--verify', '-q', 'HEAD'], { okCodes: [0, 1] })
        hash = stdout.trim() || null
    } catch { /* repo vacío */ }
    if (!branch && hash) detached = true
    return { branch, detached, hash }
}

async function operationState(repo) {
    const checks = {
        merge: 'MERGE_HEAD',
        cherryPick: 'CHERRY_PICK_HEAD',
        revert: 'REVERT_HEAD',
        rebaseMerge: 'rebase-merge',
        rebaseApply: 'rebase-apply',
    }
    const out = {}
    for (const [k, f] of Object.entries(checks)) {
        out[k] = await exists(await gitPath(repo, f))
    }
    let op = null
    if (out.merge) op = 'merge'
    else if (out.cherryPick) op = 'cherry-pick'
    else if (out.revert) op = 'revert'
    else if (out.rebaseMerge || out.rebaseApply) op = 'rebase'
    let mergeMsg = ''
    if (op) {
        try { mergeMsg = await fs.readFile(await gitPath(repo, 'MERGE_MSG'), 'utf8') } catch { /* nada */ }
        mergeMsg = mergeMsg.split('\n').filter((l) => !l.startsWith('#')).join('\n').trim()
    }
    return { op, mergeMsg }
}

const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

async function status(repo) {
    const { stdout } = await run(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
    const parts = stdout.split('\0')
    const staged = []
    const unstaged = []
    const conflicted = []
    for (let i = 0; i < parts.length; i++) {
        const entry = parts[i]
        if (!entry) continue
        const x = entry[0]
        const y = entry[1]
        const file = entry.slice(3)
        let orig = null
        if (x === 'R' || x === 'C') {
            orig = parts[++i]
        }
        const xy = x + y
        if (CONFLICT_CODES.has(xy)) {
            conflicted.push({ path: file, code: xy })
            continue
        }
        if (xy === '??') {
            unstaged.push({ path: file, code: '?' })
            continue
        }
        if (x !== ' ') staged.push({ path: file, code: x, orig })
        if (y !== ' ') unstaged.push({ path: file, code: y })
    }
    return { staged, unstaged, conflicted }
}

async function refs(repo) {
    const fmt = ['%(refname)', '%(objectname)', '%(upstream:short)', '%(upstream:track)', '%(HEAD)', '%(*objectname)'].join(SEP)
    const { stdout } = await run(repo, ['for-each-ref', `--format=${fmt}`, 'refs/heads', 'refs/remotes', 'refs/tags'])
    const local = []
    const remote = []
    const tags = []
    for (const line of stdout.split('\n')) {
        if (!line) continue
        const [ref, hash, upstream, track, head, peeled] = line.split(SEP)
        if (ref.startsWith('refs/heads/')) {
            const ahead = /ahead (\d+)/.exec(track)
            const behind = /behind (\d+)/.exec(track)
            local.push({
                name: ref.slice('refs/heads/'.length),
                hash,
                upstream: upstream || null,
                gone: track.includes('gone'),
                ahead: ahead ? +ahead[1] : 0,
                behind: behind ? +behind[1] : 0,
                current: head === '*',
            })
        } else if (ref.startsWith('refs/remotes/')) {
            const name = ref.slice('refs/remotes/'.length)
            if (name.endsWith('/HEAD')) continue
            remote.push({ name, hash })
        } else if (ref.startsWith('refs/tags/')) {
            tags.push({ name: ref.slice('refs/tags/'.length), hash: peeled || hash })
        }
    }
    return { local, remote, tags }
}

async function remotes(repo) {
    const { stdout } = await run(repo, ['remote', '-v'])
    const map = new Map()
    for (const line of stdout.split('\n')) {
        const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)/.exec(line)
        if (m && !map.has(m[1])) map.set(m[1], m[2])
    }
    return [...map].map(([name, url]) => ({ name, url }))
}

async function stashes(repo) {
    const { stdout } = await run(repo, ['stash', 'list', `--format=%gd${SEP}%H${SEP}%gs`])
    return stdout.split('\n').filter(Boolean).map((l) => {
        const [ref, hash, subject] = l.split(SEP)
        return { ref, hash, subject }
    })
}

async function log(repo, { limit = 1500 } = {}) {
    const head = await headInfo(repo)
    if (!head.hash) return []
    const fmt = ['%H', '%P', '%an', '%ae', '%at', '%s'].join(SEP) + REC
    const { stdout } = await run(repo, [
        'log', '--branches', '--remotes', '--tags', 'HEAD', '--date-order',
        `--max-count=${limit}`, `--format=${fmt}`,
    ])
    return stdout.split(REC).map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
        const [hash, parents, author, email, time, subject] = r.split(SEP)
        return {
            hash,
            parents: parents ? parents.split(' ') : [],
            author,
            email,
            time: +time,
            subject,
        }
    })
}

async function snapshot(repo, opts) {
    const [head, st, rf, stash, op, rem, commits, bisect, out] = await Promise.all([
        headInfo(repo), status(repo), refs(repo), stashes(repo), operationState(repo), remotes(repo), log(repo, opts),
        bisectState(repo), outgoing(repo),
    ])
    return { repo, name: path.basename(repo), head, status: st, refs: rf, stashes: stash, operation: op, remotes: rem, commits, bisect, outgoing: out }
}

// ---------- Commits y diffs ----------

async function commitDetails(repo, hash) {
    const fmt = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%B'].join(SEP)
    const { stdout } = await run(repo, ['show', '-s', `--format=${fmt}`, hash])
    const [h, parents, author, email, atime, committer, cemail, ctime, body] = stdout.split(SEP)
    const parentList = parents ? parents.split(' ') : []
    const args = parentList.length
        ? ['diff', '--name-status', '-z', '-M', parentList[0], h]
        : ['diff-tree', '--root', '-r', '--no-commit-id', '--name-status', '-z', '-M', h]
    const { stdout: ns } = await run(repo, args)
    const files = []
    const p = ns.split('\0')
    for (let i = 0; i < p.length; i++) {
        if (!p[i]) continue
        const code = p[i][0]
        if (code === 'R' || code === 'C') {
            const orig = p[++i]
            files.push({ code, orig, path: p[++i] })
        } else {
            files.push({ code, path: p[++i] })
        }
    }
    return {
        hash: h, parents: parentList, author, email, time: +atime,
        committer, committerEmail: cemail, committerTime: +ctime,
        message: body.trim(), files,
    }
}

async function diffFile(repo, { file, kind, hash, parent, orig, ignoreWs }) {
    const ws = ignoreWs ? ['-w'] : []
    let args
    if (kind === 'staged') {
        args = ['diff', ...ws, '--cached', '-M', '--', file]
        if (orig) args.push(orig)
    } else if (kind === 'unstaged') {
        args = ['diff', ...ws, '--', file]
    } else if (kind === 'untracked') {
        const r = await run(repo, ['diff', '--no-index', '--', '/dev/null', file], { okCodes: [0, 1] })
        return r.stdout
    } else if (kind === 'commit') {
        args = parent
            ? ['diff', ...ws, '-M', parent, hash, '--', file]
            : ['show', ...ws, '--format=', hash, '--', file]
        if (parent && orig) args.push(orig)
    } else {
        throw new Error('Tipo de diff desconocido')
    }
    const { stdout } = await run(repo, args)
    return stdout
}

// ---------- Index ----------

const stage = (repo, files) => run(repo, ['add', '-A', '--', ...files])
const stageAll = (repo) => run(repo, ['add', '-A'])
async function unstage(repo, files) {
    const head = await headInfo(repo)
    if (head.hash) return run(repo, ['restore', '--staged', '--', ...files])
    return run(repo, ['rm', '--cached', '-r', '-q', '--', ...files])
}
async function unstageAll(repo) {
    const head = await headInfo(repo)
    if (head.hash) return run(repo, ['reset', '-q'])
    return run(repo, ['rm', '--cached', '-r', '-q', '.'])
}
async function discard(repo, files) {
    const st = await status(repo)
    const untracked = new Set(st.unstaged.filter((f) => f.code === '?').map((f) => f.path))
    const tracked = files.filter((f) => !untracked.has(f))
    const fresh = files.filter((f) => untracked.has(f))
    if (tracked.length) await run(repo, ['restore', '--', ...tracked])
    if (fresh.length) await run(repo, ['clean', '-f', '-q', '--', ...fresh])
}

// Aplica un parche parcial (un hunk) al index o al directorio de trabajo.
function applyPatch(repo, patch, { cached = false, reverse = false } = {}) {
    const args = ['apply', '--whitespace=nowarn', '--recount']
    if (cached) args.push('--cached')
    if (reverse) args.push('-R')
    args.push('-')
    return run(repo, args, { input: patch })
}

async function lastCommitMessage(repo) {
    const { stdout } = await run(repo, ['log', '-1', '--format=%B'])
    return stdout.trim()
}

async function commit(repo, { message, amend, noVerify }) {
    const args = ['commit', '-F', '-']
    if (amend) args.push('--amend')
    if (noVerify) args.push('--no-verify')
    return run(repo, args, { input: message })
}

// ---------- Ramas, tags, stash ----------

const checkout = (repo, ref) => run(repo, ['checkout', ref])
async function checkoutRemote(repo, remoteBranch) {
    const local = remoteBranch.split('/').slice(1).join('/')
    const { local: locals } = await refs(repo)
    if (locals.some((b) => b.name === local)) return run(repo, ['checkout', local])
    return run(repo, ['checkout', '-b', local, '--track', remoteBranch])
}
async function createBranch(repo, { name, from, checkout: co = true }) {
    const args = co ? ['checkout', '-b', name] : ['branch', name]
    if (from) args.push(from)
    return run(repo, args)
}
const deleteBranch = (repo, { name, force }) => run(repo, ['branch', force ? '-D' : '-d', name])
const deleteRemoteBranch = (repo, remoteBranch) => {
    const [remote, ...rest] = remoteBranch.split('/')
    return runStreaming(repo, ['push', remote, '--delete', rest.join('/')])
}
const renameBranch = (repo, { from, to }) => run(repo, ['branch', '-m', from, to])
const merge = (repo, { ref, noFF, squash }) => {
    const args = ['merge']
    if (noFF) args.push('--no-ff')
    if (squash) args.push('--squash')
    args.push('--no-edit', ref)
    return run(repo, args)
}
const rebase = (repo, ref) => run(repo, ['rebase', ref])
const abortOp = (repo, op) => run(repo, [op === 'rebase' ? 'rebase' : op, '--abort'])
const continueOp = (repo, op) => {
    const env = { GIT_EDITOR: 'true' }
    return new Promise((resolve, reject) => {
        execFile('git', [op, '--continue'], { cwd: repo, env: { ...baseEnv, ...env } }, (err, stdout, stderr) => {
            if (err) reject(new GitError((stderr || stdout || err.message).trim()))
            else resolve({ stdout })
        })
    })
}
const cherryPick = (repo, hash) => run(repo, ['cherry-pick', hash])
const revert = (repo, hash) => run(repo, ['revert', '--no-edit', hash])
const reset = (repo, { hash, mode }) => run(repo, ['reset', `--${mode}`, hash])
const createTag = (repo, { name, hash, message }) =>
    run(repo, message ? ['tag', '-a', name, '-m', message, hash] : ['tag', name, hash])
const deleteTag = (repo, name) => run(repo, ['tag', '-d', name])

const stashSave = (repo, { message, includeUntracked = true }) => {
    const args = ['stash', 'push']
    if (includeUntracked) args.push('-u')
    if (message) args.push('-m', message)
    return run(repo, args)
}
const stashApply = (repo, ref) => run(repo, ['stash', 'apply', ref])
const stashPop = (repo, ref) => run(repo, ref ? ['stash', 'pop', ref] : ['stash', 'pop'])
const stashDrop = (repo, ref) => run(repo, ['stash', 'drop', ref])

// ---------- Remotos ----------

const fetchAll = (repo, onProgress) => runStreaming(repo, ['fetch', '--all', '--prune', '--progress'], onProgress)
async function pull(repo, { rebase: useRebase } = {}, onProgress) {
    const args = ['pull', '--progress']
    args.push(useRebase ? '--rebase' : '--no-rebase')
    return runStreaming(repo, args, onProgress)
}
async function push(repo, { force } = {}, onProgress) {
    const head = await headInfo(repo)
    if (!head.branch) throw new Error('HEAD no está en una rama: no hay nada que publicar.')
    const { local } = await refs(repo)
    const current = local.find((b) => b.name === head.branch)
    const args = ['push', '--progress']
    if (force) args.push('--force-with-lease')
    if (!current || !current.upstream) {
        const rem = await remotes(repo)
        if (!rem.length) throw new Error('El repositorio no tiene remotos configurados.')
        const target = rem.find((r) => r.name === 'origin') || rem[0]
        args.push('-u', target.name, head.branch)
    }
    return runStreaming(repo, args, onProgress)
}
const addRemote = (repo, { name, url }) => run(repo, ['remote', 'add', name, url])

async function clone(url, parentDir, onProgress) {
    let name = url.replace(/[\\/]+$/, '').split(/[\\/:]/).pop().replace(/\.git$/, '')
    if (!name) name = 'repo'
    const dest = path.join(parentDir, name)
    if (await exists(dest)) throw new Error(`Ya existe la carpeta ${dest}`)
    await runStreaming(parentDir, ['clone', '--progress', url, dest], onProgress)
    return dest
}

async function init(dir, { branch = 'main' } = {}) {
    await run(dir, ['init', '-b', branch])
    return repoRoot(dir)
}

// ---------- Conflictos ----------

function safePath(repo, file) {
    const full = path.resolve(repo, file)
    const rel = path.relative(repo, full)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Ruta fuera del repositorio')
    return full
}

async function readWorkingFile(repo, file) {
    return fs.readFile(safePath(repo, file), 'utf8')
}

async function showStage(repo, file, n) {
    try {
        const { stdout } = await run(repo, ['show', `:${n}:${file}`])
        return stdout
    } catch {
        return null
    }
}

async function conflictInfo(repo, file) {
    const [working, base, ours, theirs] = await Promise.all([
        readWorkingFile(repo, file).catch(() => null),
        showStage(repo, file, 1),
        showStage(repo, file, 2),
        showStage(repo, file, 3),
    ])
    return { file, working, base, ours, theirs }
}

async function resolveWithContent(repo, file, content) {
    await fs.writeFile(safePath(repo, file), content, 'utf8')
    await run(repo, ['add', '--', file])
}

async function resolveWithSide(repo, file, side) {
    // side: 'ours' | 'theirs'. Si en ese lado el archivo se borró, se elimina.
    const stageN = side === 'ours' ? 2 : 3
    const content = await showStage(repo, file, stageN)
    if (content === null) {
        await run(repo, ['rm', '-q', '--', file])
        return
    }
    await run(repo, ['checkout', `--${side}`, '--', file])
    await run(repo, ['add', '--', file])
}

// ---------- Git flow (sin depender de la extensión git-flow) ----------

async function flowConfig(repo) {
    const get = async (key, def) => {
        const r = await run(repo, ['config', '--get', key], { okCodes: [0, 1] })
        return r.stdout.trim() || def
    }
    const { local } = await refs(repo)
    const names = new Set(local.map((b) => b.name))
    const guessMain = names.has('main') ? 'main' : names.has('master') ? 'master' : (local[0] && local[0].name) || 'main'
    return {
        main: await get('gitflow.branch.master', guessMain),
        develop: await get('gitflow.branch.develop', 'develop'),
        feature: await get('gitflow.prefix.feature', 'feature/'),
        release: await get('gitflow.prefix.release', 'release/'),
        hotfix: await get('gitflow.prefix.hotfix', 'hotfix/'),
        branches: [...names],
    }
}

async function flowInit(repo, cfg) {
    await run(repo, ['config', 'gitflow.branch.master', cfg.main])
    await run(repo, ['config', 'gitflow.branch.develop', cfg.develop])
    await run(repo, ['config', 'gitflow.prefix.feature', cfg.feature])
    await run(repo, ['config', 'gitflow.prefix.release', cfg.release])
    await run(repo, ['config', 'gitflow.prefix.hotfix', cfg.hotfix])
    const { local } = await refs(repo)
    if (!local.some((b) => b.name === cfg.develop)) {
        await run(repo, ['branch', cfg.develop, cfg.main])
    }
}

async function flowStart(repo, { type, name }) {
    const cfg = await flowConfig(repo)
    const prefix = cfg[type]
    const base = type === 'hotfix' ? cfg.main : cfg.develop
    if (!cfg.branches.includes(base)) throw new Error(`No existe la rama base "${base}". Inicializa Git Flow primero.`)
    const branch = prefix + name
    await run(repo, ['checkout', '-b', branch, base])
    return branch
}

// Devuelve { done: true } o { conflict: true, step } si un merge se detiene por conflictos.
async function flowFinish(repo, { branch, deleteBranch: del = true, tag }) {
    const cfg = await flowConfig(repo)
    let type = null
    for (const t of ['feature', 'release', 'hotfix']) {
        if (branch.startsWith(cfg[t])) type = t
    }
    if (!type) throw new Error(`"${branch}" no es una rama feature/, release/ ni hotfix/.`)
    const targets = type === 'feature' ? [cfg.develop] : [cfg.main, cfg.develop]
    for (const target of targets) {
        await run(repo, ['checkout', target])
        try {
            await run(repo, ['merge', '--no-ff', '--no-edit', branch])
        } catch (e) {
            const st = await status(repo)
            if (st.conflicted.length) return { conflict: true, target, type }
            throw e
        }
        if (target === cfg.main && tag) {
            await run(repo, ['tag', '-a', tag, '-m', `${type} ${branch}`])
        }
    }
    if (del) await run(repo, ['branch', '-d', branch])
    return { done: true, type, targets }
}

// ---------- Historial y blame de un archivo ----------

async function fileLog(repo, file, { limit = 300 } = {}) {
    const fmt = ['%H', '%P', '%an', '%ae', '%at', '%s'].join(SEP)
    const { stdout } = await run(repo, ['log', '--follow', `--max-count=${limit}`, '--name-status', `--format=${REC}${fmt}`, '--', file])
    const out = []
    for (const rec of stdout.split(REC)) {
        if (!rec.trim()) continue
        const [head, ...rest] = rec.split('\n')
        const [hash, parents, author, email, time, subject] = head.split(SEP)
        // La línea de name-status nos dice cómo se llamaba el archivo en ese commit.
        let pathAt = file
        let orig = null
        let code = 'M'
        const ns = rest.find((l) => l.trim())
        if (ns) {
            const cols = ns.split('\t')
            code = cols[0][0]
            if (code === 'R' || code === 'C') { orig = cols[1]; pathAt = cols[2] } else pathAt = cols[1]
        }
        out.push({ hash, parents: parents ? parents.split(' ') : [], author, email, time: +time, subject, path: pathAt, orig, code })
    }
    return out
}

async function blame(repo, file, rev) {
    const args = ['blame', '--porcelain']
    if (rev) args.push(rev)
    args.push('--', file)
    const { stdout } = await run(repo, args)
    const commits = {}
    const lines = []
    const rows = stdout.split('\n')
    let cur = null
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i]
        const m = /^([0-9a-f]{40}) (\d+) (\d+)/.exec(row)
        if (m) {
            cur = m[1]
            if (!commits[cur]) commits[cur] = { hash: cur }
            continue
        }
        if (row.startsWith('\t')) {
            lines.push({ hash: cur, text: row.slice(1) })
            continue
        }
        const sp = row.indexOf(' ')
        const key = sp === -1 ? row : row.slice(0, sp)
        const val = sp === -1 ? '' : row.slice(sp + 1)
        if (!cur) continue
        if (key === 'author') commits[cur].author = val
        else if (key === 'author-mail') commits[cur].email = val.replace(/[<>]/g, '')
        else if (key === 'author-time') commits[cur].time = +val
        else if (key === 'summary') commits[cur].subject = val
    }
    return { commits, lines }
}

// ---------- Rebase interactivo ----------

// Commits que entrarían en un rebase interactivo desde `fromHash` (incluido) hasta HEAD.
async function rebaseCommits(repo, fromHash) {
    const anc = await run(repo, ['merge-base', '--is-ancestor', fromHash, 'HEAD'], { okCodes: [0, 1] })
    if (anc.code !== 0) throw new Error('Ese commit no forma parte de la rama actual.')
    const { stdout: parentsOut } = await run(repo, ['rev-list', '--parents', '-n', '1', fromHash])
    const isRoot = parentsOut.trim().split(' ').length === 1
    const fmt = ['%H', '%an', '%at', '%s'].join(SEP)
    const range = isRoot ? ['HEAD'] : [`${fromHash}^..HEAD`]
    // Igual que el todo por defecto de git: sin commits de merge (se aplanan), en orden topológico.
    const { stdout } = await run(repo, ['log', '--reverse', '--no-merges', '--topo-order', `--format=${fmt}`, ...range])
    const commits = stdout.split('\n').filter(Boolean).map((l) => {
        const [hash, author, time, subject] = l.split(SEP)
        return { hash, author, time: +time, subject }
    })
    const merges = await run(repo, ['rev-list', '--merges', '--count', ...range])
    return { isRoot, commits, hasMerges: +merges.stdout.trim() > 0 }
}

// todo: [{ action: pick|reword|squash|fixup|drop, hash, message? }] del más antiguo al más nuevo.
async function interactiveRebase(repo, { fromHash, isRoot, todo }) {
    const os = require('node:os')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitwise-rebase-'))
    const lines = []
    let n = 0
    for (const t of todo) {
        if (t.action === 'drop') { lines.push(`drop ${t.hash}`); continue }
        if (t.action === 'reword') {
            // En vez de abrir un editor, el mensaje nuevo se aplica con un exec tras el pick.
            const msgFile = path.join(dir, `msg-${n++}.txt`)
            await fs.writeFile(msgFile, t.message || '', 'utf8')
            lines.push(`pick ${t.hash}`)
            lines.push(`exec git commit --amend --allow-empty --no-verify -F "${msgFile.replace(/\\/g, '/')}"`)
            continue
        }
        lines.push(`${t.action} ${t.hash}`)
    }
    const todoFile = path.join(dir, 'todo.txt')
    await fs.writeFile(todoFile, lines.join('\n') + '\n', 'utf8')
    const env = {
        // git ejecuta esto con sh (también en Windows con Git for Windows) y añade la ruta del todo.
        GIT_SEQUENCE_EDITOR: `cp "${todoFile.replace(/\\/g, '/')}"`,
        GIT_EDITOR: 'true', // en squash se acepta el mensaje combinado por defecto
    }
    const args = ['rebase', '-i', '--autostash']
    args.push(isRoot ? '--root' : `${fromHash}^`)
    // Si se detiene por conflictos, los mensajes de reword pendientes siguen haciendo falta
    // al continuar: solo limpiamos la carpeta temporal cuando el rebase termina bien.
    const result = await run(repo, args, { env })
    fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    return result
}

// ---------- Deshacer / rehacer ----------

async function resetKeep(repo, hash) {
    return run(repo, ['reset', '--keep', hash])
}
async function resetSoft(repo, hash) {
    if (!hash) return run(repo, ['update-ref', '-d', 'HEAD']) // deshacer el primer commit
    return run(repo, ['reset', '--soft', hash])
}
const branchAt = (repo, name, hash) => run(repo, ['branch', name, hash])
const forceDeleteBranch = (repo, name) => run(repo, ['branch', '-D', name])

// ---------- Submódulos ----------

async function submodules(repo) {
    const { stdout } = await run(repo, ['submodule', 'status'], { okCodes: [0, 1] }).catch(() => ({ stdout: '' }))
    return stdout.split('\n').filter(Boolean).map((l) => {
        const m = /^([ +\-U])([0-9a-f]+) (\S+)(?: \((.*)\))?/.exec(l)
        if (!m) return null
        const state = { ' ': 'ok', '+': 'modified', '-': 'uninitialized', U: 'conflict' }[m[1]]
        return { path: m[3], hash: m[2], state, describe: m[4] || '', fullPath: path.join(repo, m[3]) }
    }).filter(Boolean)
}
const submoduleUpdate = (repo, onProgress) => runStreaming(repo, ['submodule', 'update', '--init', '--recursive', '--progress'], onProgress)

// ---------- Espacios de trabajo: resumen rápido de un repositorio ----------

async function repoSummary(dir) {
    if (!await exists(dir)) return { path: dir, missing: true }
    const { stdout } = await run(dir, ['status', '--porcelain=v2', '--branch', '-z'])
    const out = { path: dir, branch: null, detached: false, upstream: null, ahead: 0, behind: 0, changes: 0, conflicts: 0, last: null }
    const entries = stdout.split('\0')
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        if (entry.startsWith('# branch.head ')) {
            const b = entry.slice(14)
            if (b === '(detached)') out.detached = true
            else out.branch = b
        } else if (entry.startsWith('# branch.upstream ')) out.upstream = entry.slice(18)
        else if (entry.startsWith('# branch.ab ')) {
            const m = /\+(\d+) -(\d+)/.exec(entry)
            if (m) { out.ahead = +m[1]; out.behind = +m[2] }
        } else if (/^[12?u] /.test(entry)) {
            out.changes++
            if (entry.startsWith('u ')) out.conflicts++
            if (entry.startsWith('2 ')) i++ // la ruta original del renombrado va en el campo siguiente
        }
    }
    const log = await run(dir, ['log', '-1', `--format=%s${SEP}%ct${SEP}%an`], { okCodes: [0, 128] })
    if (log.code === 0 && log.stdout.trim()) {
        const [subject, time, author] = log.stdout.trim().split(SEP)
        out.last = { subject, time: +time, author }
    }
    return out
}
const pullFfOnly = (repo, onProgress) => runStreaming(repo, ['pull', '--ff-only', '--progress'], onProgress)

// ---------- Worktrees ----------

async function realpathSafe(p) {
    try { return await fs.realpath(p) } catch { return path.resolve(p) }
}

async function worktrees(repo) {
    const { stdout } = await run(repo, ['worktree', 'list', '--porcelain'], { okCodes: [0, 128] }).catch(() => ({ stdout: '' }))
    const here = await realpathSafe(repo)
    const list = []
    let cur = null
    for (const line of stdout.split('\n')) {
        if (line.startsWith('worktree ')) { cur = { path: line.slice(9), head: null, branch: null, detached: false, bare: false, locked: false, prunable: false }; list.push(cur); continue }
        if (!cur) continue
        if (line.startsWith('HEAD ')) cur.head = line.slice(5)
        else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '')
        else if (line === 'detached') cur.detached = true
        else if (line === 'bare') cur.bare = true
        else if (line.startsWith('locked')) cur.locked = true
        else if (line.startsWith('prunable')) cur.prunable = true
    }
    for (const [i, w] of list.entries()) {
        w.main = i === 0
        w.current = (await realpathSafe(w.path)) === here
        w.name = path.basename(w.path)
    }
    return list
}

// Carpeta por defecto: junto al repo principal, "<repo>-<rama>".
async function defaultWorktreePath(repo, branch) {
    const list = await worktrees(repo)
    const main = list[0] ? list[0].path : repo
    const slug = String(branch || 'worktree').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '')
    let target = path.join(path.dirname(main), `${path.basename(main)}-${slug}`)
    for (let n = 2; await exists(target); n++) target = path.join(path.dirname(main), `${path.basename(main)}-${slug}-${n}`)
    return target
}

async function worktreeAdd(repo, { dir, branch, newBranch, base }) {
    const target = dir || await defaultWorktreePath(repo, newBranch || branch)
    const args = newBranch
        ? ['worktree', 'add', '-b', newBranch, target, base || 'HEAD']
        : ['worktree', 'add', target, branch]
    await run(repo, args)
    return target
}
const worktreeRemove = (repo, dir, force) => run(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), dir])
const worktreePrune = (repo) => run(repo, ['worktree', 'prune'])

// ---------- Git LFS ----------

// Lee los patrones con filter=lfs de los .gitattributes versionados, sin necesitar git-lfs.
async function lfsPatternsFromAttributes(repo) {
    const { stdout } = await run(repo, ['ls-files', '-z', '--', '.gitattributes', '*/.gitattributes'], { okCodes: [0, 1] }).catch(() => ({ stdout: '' }))
    const files = stdout.split('\0').filter(Boolean)
    if (!files.includes('.gitattributes') && await exists(path.join(repo, '.gitattributes'))) files.unshift('.gitattributes')
    const out = []
    for (const f of files) {
        let text = ''
        try { text = await fs.readFile(path.join(repo, f), 'utf8') } catch { continue }
        for (const line of text.split(/\r?\n/)) {
            const t = line.trim()
            if (!t || t.startsWith('#') || !/\bfilter=lfs\b/.test(t)) continue
            out.push({ pattern: t.split(/\s+/)[0], file: f })
        }
    }
    return out
}

async function lfsInfo(repo) {
    let version = null
    try { version = (await run(repo, ['lfs', 'version'])).stdout.trim() } catch { /* sin git-lfs */ }
    const patterns = await lfsPatternsFromAttributes(repo)
    const info = { installed: !!version, version, patterns, used: patterns.length > 0, files: [], hooks: false }
    if (!version) return info
    const hook = await run(repo, ['config', '--get', 'filter.lfs.process'], { okCodes: [0, 1] })
    info.hooks = !!hook.stdout.trim()
    if (info.used) {
        const { stdout } = await run(repo, ['lfs', 'ls-files', '-l'], { okCodes: [0, 2] }).catch(() => ({ stdout: '' }))
        info.files = stdout.split('\n').filter(Boolean).map((l) => {
            const m = /^([0-9a-f]+) ([*-]) (.+)$/.exec(l)
            return m && { oid: m[1], downloaded: m[2] === '*', path: m[3] }
        }).filter(Boolean)
    }
    return info
}

const lfsInstall = (repo) => run(repo, ['lfs', 'install', '--local'])
async function lfsTrack(repo, pattern) {
    await run(repo, ['lfs', 'track', '--', pattern])
    await run(repo, ['add', '--', '.gitattributes'])
}
async function lfsUntrack(repo, pattern) {
    await run(repo, ['lfs', 'untrack', '--', pattern])
    await run(repo, ['add', '--', '.gitattributes'])
}
const lfsPull = (repo, onProgress) => runStreaming(repo, ['lfs', 'pull'], onProgress)

// ---------- Configuración / perfil ----------

async function getProfile(repo) {
    const get = async (scope, key) => {
        const args = ['config']
        if (scope) args.push(`--${scope}`)
        args.push('--get', key)
        const r = await run(repo || process.cwd(), args, { okCodes: [0, 1] }).catch(() => ({ stdout: '' }))
        return r.stdout.trim()
    }
    return {
        globalName: await get('global', 'user.name'),
        globalEmail: await get('global', 'user.email'),
        localName: repo ? await get('local', 'user.name') : '',
        localEmail: repo ? await get('local', 'user.email') : '',
    }
}
async function setProfile(repo, { scope, name, email }) {
    const cwd = scope === 'local' ? repo : (repo || process.cwd())
    const set = (key, val) => val
        ? run(cwd, ['config', `--${scope}`, key, val])
        : run(cwd, ['config', `--${scope}`, '--unset', key], { okCodes: [0, 5] })
    await set('user.name', name)
    await set('user.email', email)
}

// ---------- GitHub (a través de la CLI gh, si está instalada) ----------

async function ghAvailable(repo) {
    try {
        await run(repo, ['--version'], { bin: 'gh' })
    } catch {
        return { installed: false }
    }
    const rem = await remotes(repo)
    const gh = rem.find((r) => /github\.com[:/]/.test(r.url))
    if (!gh) return { installed: true, github: false }
    const auth = await run(repo, ['auth', 'status'], { bin: 'gh', okCodes: [0, 1] })
    return { installed: true, github: true, authed: auth.code === 0 }
}
async function ghPrList(repo) {
    const { stdout } = await run(repo, ['pr', 'list', '--limit', '50', '--json',
        'number,title,headRefName,baseRefName,author,isDraft,url,updatedAt,reviewDecision'], { bin: 'gh' })
    return JSON.parse(stdout || '[]')
}
const ghPrCheckout = (repo, number) => run(repo, ['pr', 'checkout', String(number)], { bin: 'gh' })
const ghPrCreateWeb = (repo) => run(repo, ['pr', 'create', '--web'], { bin: 'gh' })
const ghRepoView = (repo) => run(repo, ['repo', 'view', '--web'], { bin: 'gh' })

// ---------- Reflog ----------

async function reflog(repo, { limit = 300 } = {}) {
    const fmt = ['%H', '%gd', '%gs', '%s'].join(SEP)
    const r = await run(repo, ['reflog', 'show', '--date=unix', `-n${limit}`, `--format=${fmt}`, 'HEAD'], { okCodes: [0, 128] })
    if (r.code !== 0) return []
    return r.stdout.split('\n').filter(Boolean).map((l) => {
        const [hash, selector, action, subject] = l.split(SEP)
        const m = /@\{(\d+)\}/.exec(selector)
        return { hash, selector, time: m ? +m[1] : 0, action, subject }
    })
}

// ---------- Firma de commits (GPG / SSH) ----------

async function getSigning(repo) {
    const get = async (key) => {
        const r = await run(repo || process.cwd(), ['config', '--get', key], { okCodes: [0, 1] }).catch(() => ({ stdout: '' }))
        return r.stdout.trim()
    }
    return {
        sign: (await get('commit.gpgsign')) === 'true',
        signTags: (await get('tag.gpgsign')) === 'true',
        format: (await get('gpg.format')) || 'openpgp',
        key: await get('user.signingkey'),
    }
}

async function setSigning(repo, { scope = 'global', sign, signTags, format, key }) {
    const cwd = scope === 'local' ? repo : (repo || process.cwd())
    const set = (k, val) => (val === '' || val === null || val === undefined)
        ? run(cwd, ['config', `--${scope}`, '--unset', k], { okCodes: [0, 5] })
        : run(cwd, ['config', `--${scope}`, k, String(val)])
    await set('commit.gpgsign', sign ? 'true' : 'false')
    await set('tag.gpgsign', signTags ? 'true' : 'false')
    await set('gpg.format', format === 'openpgp' ? '' : format)
    await set('user.signingkey', key)
}

// Estado de la firma de un commit: G buena, U buena sin confianza, B mala, N sin firma…
async function signatureStatus(repo, hash) {
    const r = await run(repo, ['log', '-1', `--format=%G?${SEP}%GS${SEP}%GK`, hash], { okCodes: [0, 128] }).catch(() => null)
    if (!r || r.code !== 0) return { status: 'N' }
    const [status, signer, key] = r.stdout.trim().split(SEP)
    return { status: status || 'N', signer: signer || '', key: key || '' }
}

// ---------- Bisect ----------

async function bisectState(repo) {
    if (!await exists(await gitPath(repo, 'BISECT_START'))) return { active: false }
    const { stdout } = await run(repo, ['for-each-ref', '--format=%(refname)%09%(objectname)', 'refs/bisect'])
    let bad = null
    const good = []
    const skip = []
    for (const line of stdout.split('\n')) {
        const [ref, hash] = line.split('\t')
        if (!ref) continue
        if (ref === 'refs/bisect/bad') bad = hash
        else if (ref.startsWith('refs/bisect/good-')) good.push(hash)
        else if (ref.startsWith('refs/bisect/skip-')) skip.push(hash)
    }
    return { active: true, bad, good, skip }
}

// Interpreta la salida de git bisect: pasos que quedan o el commit culpable.
// git 2.56 escribe "first 'bad' commit"; las versiones anteriores, "first bad commit".
function parseBisectOutput(out) {
    const culprit = /^([0-9a-f]{40}) is the first '?bad'? commit/m.exec(out)
    if (culprit) return { done: true, culprit: culprit[1] }
    const left = /Bisecting: (\d+) revisions? left to test after this \(roughly (\d+) steps?\)/.exec(out)
    if (left) return { done: false, left: +left[1], steps: +left[2] }
    return { done: false }
}

// El texto de git bisect cambia entre versiones (y entre stdout y stderr): si no dice
// cuántos pasos quedan ni el culpable, lo confirmamos en el log del bisect.
async function bisectResult(repo, r) {
    const parsed = parseBisectOutput(`${r.stdout}\n${r.stderr}`)
    if (parsed.done || parsed.left !== undefined) return parsed
    const log = await run(repo, ['bisect', 'log'], { okCodes: [0, 1] }).catch(() => ({ stdout: '' }))
    const m = /^# first '?bad'? commit: \[([0-9a-f]{40})\]/m.exec(log.stdout)
    return m ? { done: true, culprit: m[1] } : parsed
}

async function bisectStart(repo, { bad, good }) {
    await run(repo, ['bisect', 'start'])
    let r = { stdout: '', stderr: '' }
    if (bad) r = await run(repo, ['bisect', 'bad', bad])
    if (good) r = await run(repo, ['bisect', 'good', good])
    return bisectResult(repo, r)
}

async function bisectMark(repo, { verdict, hash }) {
    if (!['good', 'bad', 'skip'].includes(verdict)) throw new Error('Marca de bisect no válida')
    return bisectResult(repo, await run(repo, ['bisect', verdict, ...(hash ? [hash] : [])]))
}

const bisectReset = (repo) => run(repo, ['bisect', 'reset'])

// ---------- .gitignore ----------

async function ignorePattern(repo, pattern) {
    const p = String(pattern || '').trim()
    if (!p || /[\r\n]/.test(p)) throw new Error('Patrón no válido')
    const file = path.join(repo, '.gitignore')
    let text = ''
    try { text = await fs.readFile(file, 'utf8') } catch { /* no existe */ }
    const lines = text.split(/\r?\n/).map((l) => l.trim())
    if (lines.includes(p)) return { added: false }
    const prefix = text && !text.endsWith('\n') ? '\n' : ''
    await fs.writeFile(file, `${text}${prefix}${p}\n`, 'utf8')
    return { added: true }
}

async function writeGitignore(repo, content) {
    if (!content) return
    const file = path.join(repo, '.gitignore')
    if (await exists(file)) return
    await fs.writeFile(file, content.endsWith('\n') ? content : `${content}\n`, 'utf8')
}

// Deja de seguir un archivo versionado (lo conserva en disco) y lo ignora.
async function untrackAndIgnore(repo, file) {
    await run(repo, ['rm', '--cached', '-r', '-q', '--', file])
    return ignorePattern(repo, `/${file}`)
}

// ---------- Contenido de archivos (vista previa de imágenes) ----------

const MAX_BLOB = 25 * 1024 * 1024

// rev: hash/ref, ':' para el index, null para el directorio de trabajo.
async function fileBase64(repo, rev, file) {
    try {
        if (rev === null || rev === undefined) {
            const full = safePath(repo, file)
            const st = await fs.stat(full)
            if (st.size > MAX_BLOB) return { tooBig: true }
            return { data: (await fs.readFile(full)).toString('base64') }
        }
        const spec = rev === ':' ? `:${file}` : `${rev}:${file}`
        const size = await run(repo, ['cat-file', '-s', spec])
        if (+size.stdout.trim() > MAX_BLOB) return { tooBig: true }
        const buf = await new Promise((resolve, reject) => {
            execFile('git', ['cat-file', 'blob', spec], { cwd: repo, env: baseEnv, encoding: 'buffer', maxBuffer: MAX_BLOB + 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
        })
        return { data: buf.toString('base64') }
    } catch {
        return { missing: true }
    }
}

// ---------- Comparar commits / ramas ----------

async function compareRefs(repo, { from, to }) {
    const { stdout } = await run(repo, ['diff', '--name-status', '-z', '-M', from, to])
    const files = []
    const p = stdout.split('\0')
    for (let i = 0; i < p.length; i++) {
        if (!p[i]) continue
        const code = p[i][0]
        if (code === 'R' || code === 'C') {
            const orig = p[++i]
            files.push({ code, orig, path: p[++i] })
        } else files.push({ code, path: p[++i] })
    }
    const count = async (range) => +(await run(repo, ['rev-list', '--count', range])).stdout.trim()
    const [ahead, behind] = await Promise.all([count(`${from}..${to}`), count(`${to}..${from}`)])
    return { from, to, files, ahead, behind }
}

// Commits de la rama actual que aún no están en su upstream.
async function outgoing(repo) {
    const r = await run(repo, ['rev-list', '@{upstream}..HEAD'], { okCodes: [0, 128] }).catch(() => null)
    if (!r || r.code !== 0) return []
    return r.stdout.split('\n').filter(Boolean)
}

// ---------- Parches ----------

async function savePatch(repo, { hash, file }) {
    const { stdout } = await run(repo, ['format-patch', '-1', '--stdout', hash])
    await fs.writeFile(file, stdout, 'utf8')
    return file
}

// Aplica un archivo .patch: con "am" si es un parche de commit (format-patch), si no con "apply".
async function applyPatchFile(repo, file, { check = false } = {}) {
    const text = await fs.readFile(file, 'utf8')
    const isMail = /^From [0-9a-f]{40} /m.test(text)
    if (check) {
        await run(repo, ['apply', '--check', '-'], { input: text })
        return { mail: isMail }
    }
    if (isMail) await run(repo, ['am', '--3way', '-'], { input: text })
    else await run(repo, ['apply', '--3way', '-'], { input: text })
    return { mail: isMail }
}

// ---------- Limpieza de archivos sin seguimiento ----------

async function cleanPreview(repo, { ignored = false, dirs = true } = {}) {
    const args = ['clean', '-n']
    if (dirs) args.push('-d')
    if (ignored) args.push('-x')
    const { stdout } = await run(repo, args)
    return stdout.split('\n').filter(Boolean).map((l) => l.replace(/^Would remove /, ''))
}

async function cleanFiles(repo, { ignored = false, dirs = true, files } = {}) {
    const args = ['clean', '-f', '-q']
    if (dirs) args.push('-d')
    if (ignored) args.push('-x')
    if (files && files.length) args.push('--', ...files)
    return run(repo, args)
}

// ---------- Remotos y tags ----------

const renameRemote = (repo, { from, to }) => run(repo, ['remote', 'rename', from, to])
const removeRemote = (repo, name) => run(repo, ['remote', 'remove', name])
const setRemoteUrl = (repo, { name, url }) => run(repo, ['remote', 'set-url', name, url])
const pushTag = (repo, { remote, name }, onProgress) => runStreaming(repo, ['push', '--progress', remote, `refs/tags/${name}`], onProgress)
const pushAllTags = (repo, remote, onProgress) => runStreaming(repo, ['push', '--progress', remote, '--tags'], onProgress)
const deleteRemoteTag = (repo, { remote, name }) => runStreaming(repo, ['push', remote, '--delete', `refs/tags/${name}`])

// ---------- Exportar ----------

const archive = (repo, { hash, file }) => run(repo, ['archive', '--format=zip', '-o', file, hash])

// ---------- Archivos del repositorio ----------

async function listFiles(repo) {
    const { stdout } = await run(repo, ['ls-files', '-z'])
    return stdout.split('\0').filter(Boolean)
}

// ---------- Servicios de alojamiento (GitHub, GitLab, Bitbucket…) ----------

// Convierte la URL de un remoto en { host, path, web } para abrirlo en el navegador.
function parseRemoteUrl(url) {
    if (!url) return null
    let host
    let p
    let m = /^[\w.-]+@([^:/]+):(.+)$/.exec(url) // git@github.com:usuario/repo.git
    if (m) { host = m[1]; p = m[2] } else {
        m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(url)
        if (!m) return null
        host = m[1]
        p = m[2]
    }
    p = p.replace(/\.git\/?$/, '').replace(/\/+$/, '')
    if (host === 'ssh.dev.azure.com') {
        const [, org, project, repoName] = /^v3\/([^/]+)\/([^/]+)\/(.+)$/.exec(p) || []
        if (org) return { host: 'dev.azure.com', kind: 'azure', path: `${org}/${project}/_git/${repoName}`, web: `https://dev.azure.com/${org}/${project}/_git/${repoName}` }
    }
    const kind = /github/.test(host) ? 'github' : /gitlab/.test(host) ? 'gitlab' : /bitbucket/.test(host) ? 'bitbucket' : /azure|visualstudio/.test(host) ? 'azure' : 'other'
    return { host, kind, path: p, web: `https://${host}/${p}` }
}

// URL para crear un pull/merge request de `branch` en el servicio del remoto.
function newPullRequestUrl(info, branch) {
    const b = encodeURIComponent(branch)
    switch (info.kind) {
    case 'github': return `${info.web}/compare/${b}?expand=1`
    case 'gitlab': return `${info.web}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${b}`
    case 'bitbucket': return `${info.web}/pull-requests/new?source=${b}`
    case 'azure': return `${info.web}/pullrequestcreate?sourceRef=${b}`
    default: return null
    }
}

async function forgeInfo(repo) {
    const rem = await remotes(repo)
    const origin = rem.find((r) => r.name === 'origin') || rem[0]
    const info = origin ? parseRemoteUrl(origin.url) : null
    if (!info) return { kind: 'none' }
    const out = { ...info, remote: origin.name, cli: null, installed: false, authed: false }
    const bin = { github: 'gh', gitlab: 'glab' }[info.kind]
    if (!bin) return out
    out.cli = bin
    try { await run(repo, ['--version'], { bin }) } catch { return out }
    out.installed = true
    const auth = await run(repo, ['auth', 'status', ...(bin === 'glab' ? ['--hostname', info.host] : [])], { bin, okCodes: [0, 1] }).catch(() => ({ code: 1 }))
    out.authed = auth.code === 0
    return out
}

// PRs de GitHub o MRs de GitLab con la misma forma.
async function forgePrList(repo) {
    const f = await forgeInfo(repo)
    if (f.cli === 'gh') return ghPrList(repo)
    if (f.cli === 'glab') {
        const { stdout } = await run(repo, ['mr', 'list', '--per-page', '50', '--output', 'json'], { bin: 'glab' })
        return JSON.parse(stdout || '[]').map((m) => ({
            number: m.iid, title: m.title, headRefName: m.source_branch, baseRefName: m.target_branch,
            author: { login: m.author ? m.author.username : '' }, isDraft: !!(m.draft || m.work_in_progress),
            url: m.web_url, updatedAt: m.updated_at, reviewDecision: null,
        }))
    }
    return []
}

async function forgePrCheckout(repo, number) {
    const f = await forgeInfo(repo)
    if (f.cli === 'glab') return run(repo, ['mr', 'checkout', String(number)], { bin: 'glab' })
    return ghPrCheckout(repo, number)
}

// Abre el formulario del PR/MR en el navegador. Sin CLI, construye la URL directamente.
async function forgePrCreateUrl(repo, branch) {
    const f = await forgeInfo(repo)
    if (f.kind === 'none') throw new Error('El repositorio no tiene remotos.')
    const url = newPullRequestUrl(f, branch)
    if (!url) throw new Error(`No sé crear pull requests en ${f.host}.`)
    return url
}

module.exports = {
    GitError, run, version, repoRoot, snapshot, status, refs, log, stashes, remotes, headInfo,
    commitDetails, diffFile, stage, stageAll, unstage, unstageAll, discard, applyPatch, lastCommitMessage, commit,
    checkout, checkoutRemote, createBranch, deleteBranch, deleteRemoteBranch, renameBranch,
    merge, rebase, abortOp, continueOp, cherryPick, revert, reset, createTag, deleteTag,
    stashSave, stashApply, stashPop, stashDrop, fetchAll, pull, push, addRemote, clone, init,
    conflictInfo, resolveWithContent, resolveWithSide, flowConfig, flowInit, flowStart, flowFinish,
    fileLog, blame, rebaseCommits, interactiveRebase, resetKeep, resetSoft, branchAt, forceDeleteBranch,
    submodules, submoduleUpdate, repoSummary, pullFfOnly, worktrees, worktreeAdd, worktreeRemove, worktreePrune, lfsInfo, lfsInstall, lfsTrack, lfsUntrack, lfsPull, getProfile, setProfile, ghAvailable, ghPrList, ghPrCheckout, ghPrCreateWeb, ghRepoView,
    reflog, getSigning, setSigning, signatureStatus, bisectState, bisectStart, bisectMark, bisectReset, parseBisectOutput,
    ignorePattern, writeGitignore, untrackAndIgnore, fileBase64, compareRefs, outgoing, savePatch, applyPatchFile,
    cleanPreview, cleanFiles, renameRemote, removeRemote, setRemoteUrl, pushTag, pushAllTags, deleteRemoteTag, archive, listFiles,
    parseRemoteUrl, newPullRequestUrl, forgeInfo, forgePrList, forgePrCheckout, forgePrCreateUrl,
}
