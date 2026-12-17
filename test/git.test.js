const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { tmpDir, sh, write, read, makeRepo, commitFile } = require('./helpers')
const git = require('../app/git')

test('status separa preparados, sin preparar y nuevos', async () => {
    const repo = makeRepo({ 'a.txt': '1\n', 'b.txt': '1\n' })
    write(repo, 'a.txt', '2\n')
    write(repo, 'b.txt', '2\n')
    write(repo, 'nuevo.txt', 'x\n')
    await git.stage(repo, ['b.txt'])
    const st = await git.status(repo)
    assert.deepEqual(st.staged.map((f) => f.path), ['b.txt'])
    assert.deepEqual(st.unstaged.map((f) => `${f.code}${f.path}`).sort(), ['?nuevo.txt', 'Ma.txt'])
    assert.equal(st.conflicted.length, 0)
})

test('commit, log y detalles del commit', async () => {
    const repo = makeRepo()
    write(repo, 'x.txt', 'x\n')
    await git.stageAll(repo)
    await git.commit(repo, { message: 'añade x\n\ncuerpo' })
    const log = await git.log(repo)
    assert.equal(log.length, 2)
    assert.equal(log[0].subject, 'añade x')
    const d = await git.commitDetails(repo, log[0].hash)
    assert.equal(d.message, 'añade x\n\ncuerpo')
    assert.deepEqual(d.files, [{ code: 'A', path: 'x.txt' }])
})

test('commit con --no-verify salta el hook pre-commit', async () => {
    const repo = makeRepo()
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit')
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    write(repo, 'x.txt', 'x\n')
    await git.stageAll(repo)
    await assert.rejects(git.commit(repo, { message: 'falla' }))
    await git.commit(repo, { message: 'pasa', noVerify: true })
    assert.equal((await git.log(repo))[0].subject, 'pasa')
})

test('snapshot incluye bisect y commits sin publicar', async () => {
    const remote = tmpDir('remote')
    sh(remote, 'init', '-q', '--bare', '-b', 'main')
    const repo = makeRepo()
    sh(repo, 'remote', 'add', 'origin', remote)
    sh(repo, 'push', '-q', '-u', 'origin', 'main')
    const h1 = commitFile(repo, 'a.txt', '1\n')
    const snap = await git.snapshot(repo)
    assert.deepEqual(snap.outgoing, [h1])
    assert.equal(snap.bisect.active, false)
})

test('outgoing devuelve vacío sin upstream', async () => {
    assert.deepEqual(await git.outgoing(makeRepo()), [])
})

test('diff ignorando espacios', async () => {
    const repo = makeRepo({ 'a.txt': 'uno dos\n' })
    write(repo, 'a.txt', 'uno   dos\n')
    assert.match(await git.diffFile(repo, { file: 'a.txt', kind: 'unstaged' }), /uno {3}dos/)
    assert.equal(await git.diffFile(repo, { file: 'a.txt', kind: 'unstaged', ignoreWs: true }), '')
})

test('reflog registra commits y checkouts', async () => {
    const repo = makeRepo()
    commitFile(repo, 'a.txt', '1\n', 'segundo')
    sh(repo, 'checkout', '-q', '-b', 'otra')
    const entries = await git.reflog(repo)
    assert.ok(entries.length >= 3)
    assert.match(entries[0].action, /^checkout: moving from main to otra/)
    assert.equal(entries[1].action, 'commit: segundo')
    assert.ok(entries[0].time > 0)
})

test('reflog de un repo vacío', async () => {
    const dir = tmpDir()
    sh(dir, 'init', '-q')
    assert.deepEqual(await git.reflog(dir), [])
})

test('bisect encuentra el primer commit malo', async () => {
    const repo = makeRepo({ 'app.txt': 'ok\n' })
    const hashes = []
    for (let i = 1; i <= 8; i++) hashes.push(commitFile(repo, 'app.txt', i >= 5 ? `bug ${i}\n` : `ok ${i}\n`, `paso ${i}`))
    const first = sh(repo, 'rev-list', '--max-parents=0', 'HEAD').trim()
    let r = await git.bisectStart(repo, { bad: 'HEAD', good: first })
    assert.equal(r.done, false)
    assert.ok(r.left >= 1)
    const state = await git.bisectState(repo)
    assert.equal(state.active, true)
    assert.equal(state.good.length, 1)
    const trace = [JSON.stringify(r)]
    for (let guard = 0; !r.done && guard < 10; guard++) {
        const verdict = read(repo, 'app.txt').startsWith('bug') ? 'bad' : 'good'
        r = await git.bisectMark(repo, { verdict })
        trace.push(`${verdict} -> ${JSON.stringify(r)}`)
    }
    // Si falla, la traza y el log del bisect ayudan a ver qué cambió en la salida de git.
    assert.equal(r.culprit, hashes[4], `${trace.join('\n')}\n${sh(repo, 'bisect', 'log')}`)
    await git.bisectReset(repo)
    assert.equal((await git.bisectState(repo)).active, false)
    assert.equal((await git.headInfo(repo)).branch, 'main')
})

test('bisectMark rechaza marcas desconocidas', async () => {
    await assert.rejects(git.bisectMark(makeRepo(), { verdict: 'rm -rf' }), /no válida/)
})

test('parseBisectOutput', () => {
    assert.deepEqual(git.parseBisectOutput('Bisecting: 3 revisions left to test after this (roughly 2 steps)\n[abc] x'), { done: false, left: 3, steps: 2 })
    const h = 'a'.repeat(40)
    assert.deepEqual(git.parseBisectOutput(`${h} is the first bad commit\ncommit ${h}`), { done: true, culprit: h })
    assert.deepEqual(git.parseBisectOutput(`${h} is the first 'bad' commit\ncommit ${h}`), { done: true, culprit: h })
    assert.deepEqual(git.parseBisectOutput('algo que no reconoce'), { done: false })
})

test('ignorePattern añade una sola vez y respeta el salto de línea final', async () => {
    const repo = makeRepo()
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/')
    assert.deepEqual(await git.ignorePattern(repo, '*.log'), { added: true })
    assert.deepEqual(await git.ignorePattern(repo, '*.log'), { added: false })
    assert.equal(read(repo, '.gitignore'), 'node_modules/\n*.log\n')
    await assert.rejects(git.ignorePattern(repo, 'a\nb'))
})

test('untrackAndIgnore deja el archivo en disco y fuera del index', async () => {
    const repo = makeRepo({ 'secreto.env': 'x=1\n' })
    await git.untrackAndIgnore(repo, 'secreto.env')
    assert.ok(fs.existsSync(path.join(repo, 'secreto.env')))
    assert.match(read(repo, '.gitignore'), /^\/secreto\.env$/m)
    const st = await git.status(repo)
    assert.deepEqual(st.staged.map((f) => `${f.code}${f.path}`), ['Dsecreto.env'])
})

test('writeGitignore no pisa uno existente', async () => {
    const repo = makeRepo()
    await git.writeGitignore(repo, 'a\n')
    await git.writeGitignore(repo, 'b\n')
    assert.equal(read(repo, '.gitignore'), 'a\n')
})

test('compareRefs cuenta commits en cada sentido', async () => {
    const repo = makeRepo()
    sh(repo, 'checkout', '-q', '-b', 'feature')
    commitFile(repo, 'f.txt', 'efe\n')
    commitFile(repo, 'g.txt', 'ge\n')
    sh(repo, 'checkout', '-q', 'main')
    commitFile(repo, 'm.txt', 'eme\n')
    const r = await git.compareRefs(repo, { from: 'main', to: 'feature' })
    assert.equal(r.ahead, 2)
    assert.equal(r.behind, 1)
    assert.deepEqual(r.files.map((f) => `${f.code}${f.path}`).sort(), ['Af.txt', 'Ag.txt', 'Dm.txt'])
})

test('guardar un parche y aplicarlo en otro repo como commit', async () => {
    const a = makeRepo({ 'a.txt': '1\n' })
    const b = tmpDir('clone')
    sh(b, 'clone', '-q', a, '.')
    const hash = commitFile(a, 'a.txt', '2\n', 'cambia a')
    const file = path.join(tmpDir('patches'), 'x.patch')
    await git.savePatch(a, { hash, file })
    assert.deepEqual(await git.applyPatchFile(b, file, { check: true }), { mail: true })
    await git.applyPatchFile(b, file)
    assert.equal(read(b, 'a.txt'), '2\n')
    assert.equal((await git.log(b))[0].subject, 'cambia a')
})

test('aplicar un diff simple deja los cambios sin commit', async () => {
    const repo = makeRepo({ 'a.txt': '1\n' })
    write(repo, 'a.txt', '2\n')
    const file = path.join(tmpDir('patches'), 'y.diff')
    fs.writeFileSync(file, sh(repo, 'diff'))
    sh(repo, 'checkout', '--', 'a.txt')
    assert.deepEqual(await git.applyPatchFile(repo, file), { mail: false })
    assert.equal(read(repo, 'a.txt'), '2\n')
})

test('cleanPreview y cleanFiles', async () => {
    const repo = makeRepo({ '.gitignore': '*.log\n' })
    write(repo, 'tmp/x.txt', 'x')
    write(repo, 'debug.log', 'x')
    assert.deepEqual(await git.cleanPreview(repo), ['tmp/'])
    assert.deepEqual((await git.cleanPreview(repo, { ignored: true })).sort(), ['debug.log', 'tmp/'])
    await git.cleanFiles(repo)
    assert.ok(!fs.existsSync(path.join(repo, 'tmp')))
    assert.ok(fs.existsSync(path.join(repo, 'debug.log')))
})

test('remotos: renombrar, cambiar URL y quitar', async () => {
    const repo = makeRepo()
    await git.addRemote(repo, { name: 'origin', url: 'https://example.com/a.git' })
    await git.renameRemote(repo, { from: 'origin', to: 'up' })
    await git.setRemoteUrl(repo, { name: 'up', url: 'https://example.com/b.git' })
    assert.deepEqual(await git.remotes(repo), [{ name: 'up', url: 'https://example.com/b.git' }])
    await git.removeRemote(repo, 'up')
    assert.deepEqual(await git.remotes(repo), [])
})

test('publicar y borrar tags en el remoto', async () => {
    const remote = tmpDir('remote')
    sh(remote, 'init', '-q', '--bare')
    const repo = makeRepo()
    sh(repo, 'remote', 'add', 'origin', remote)
    sh(repo, 'tag', 'v1')
    sh(repo, 'tag', 'v2')
    await git.pushTag(repo, { remote: 'origin', name: 'v1' })
    assert.equal(sh(remote, 'tag').trim(), 'v1')
    await git.pushAllTags(repo, 'origin')
    assert.equal(sh(remote, 'tag').trim(), 'v1\nv2')
    await git.deleteRemoteTag(repo, { remote: 'origin', name: 'v1' })
    assert.equal(sh(remote, 'tag').trim(), 'v2')
})

test('archive exporta un zip', async () => {
    const repo = makeRepo()
    const file = path.join(tmpDir('out'), 'x.zip')
    await git.archive(repo, { hash: 'HEAD', file })
    assert.equal(fs.readFileSync(file).subarray(0, 2).toString(), 'PK')
})

test('listFiles', async () => {
    const repo = makeRepo({ 'a.txt': '1', 'src/b.js': '2' })
    assert.deepEqual(await git.listFiles(repo), ['a.txt', 'src/b.js'])
})

test('fileBase64 lee del commit, del index y del disco', async () => {
    const repo = makeRepo({ 'img.bin': Buffer.from([0, 1, 2]) })
    fs.writeFileSync(path.join(repo, 'img.bin'), Buffer.from([9, 9]))
    assert.equal((await git.fileBase64(repo, 'HEAD', 'img.bin')).data, Buffer.from([0, 1, 2]).toString('base64'))
    assert.equal((await git.fileBase64(repo, ':', 'img.bin')).data, Buffer.from([0, 1, 2]).toString('base64'))
    assert.equal((await git.fileBase64(repo, null, 'img.bin')).data, Buffer.from([9, 9]).toString('base64'))
    assert.deepEqual(await git.fileBase64(repo, 'HEAD', 'no-existe.png'), { missing: true })
    assert.deepEqual(await git.fileBase64(repo, null, '../fuera.png'), { missing: true })
})

test('configuración de firma por repositorio', async () => {
    const repo = makeRepo()
    await git.setSigning(repo, { scope: 'local', sign: true, signTags: false, format: 'ssh', key: '~/.ssh/id.pub' })
    assert.deepEqual(await git.getSigning(repo), { sign: true, signTags: false, format: 'ssh', key: '~/.ssh/id.pub' })
    await git.setSigning(repo, { scope: 'local', sign: false, signTags: false, format: 'openpgp', key: '' })
    assert.deepEqual(await git.getSigning(repo), { sign: false, signTags: false, format: 'openpgp', key: '' })
    assert.equal((await git.signatureStatus(repo, 'HEAD')).status, 'N')
})

test('parseRemoteUrl y URL para crear pull requests', () => {
    const gh = git.parseRemoteUrl('git@github.com:Vini-cio/GitWise.git')
    assert.equal(gh.kind, 'github')
    assert.equal(gh.web, 'https://github.com/Vini-cio/GitWise')
    assert.equal(git.newPullRequestUrl(gh, 'feature/x'), 'https://github.com/Vini-cio/GitWise/compare/feature%2Fx?expand=1')
    const gl = git.parseRemoteUrl('https://gitlab.com/grupo/sub/proyecto.git')
    assert.equal(gl.kind, 'gitlab')
    assert.equal(gl.path, 'grupo/sub/proyecto')
    assert.match(git.newPullRequestUrl(gl, 'x'), /\/-\/merge_requests\/new\?merge_request%5Bsource_branch%5D=x$/)
    const bb = git.parseRemoteUrl('ssh://git@bitbucket.org:22/equipo/repo.git')
    assert.equal(bb.web, 'https://bitbucket.org/equipo/repo')
    assert.equal(git.newPullRequestUrl(bb, 'x'), 'https://bitbucket.org/equipo/repo/pull-requests/new?source=x')
    const az = git.parseRemoteUrl('git@ssh.dev.azure.com:v3/org/proj/repo')
    assert.equal(az.web, 'https://dev.azure.com/org/proj/_git/repo')
    assert.equal(git.parseRemoteUrl('/ruta/local'), null)
    assert.equal(git.newPullRequestUrl(git.parseRemoteUrl('https://example.com/a/b.git'), 'x'), null)
})

test('applyPatch prepara un hunk', async () => {
    const repo = makeRepo({ 'a.txt': '1\n2\n3\n' })
    write(repo, 'a.txt', '1\nDOS\n3\n')
    const patch = await git.diffFile(repo, { file: 'a.txt', kind: 'unstaged' })
    await git.applyPatch(repo, patch, { cached: true })
    assert.equal(sh(repo, 'show', ':a.txt'), '1\nDOS\n3\n')
})
