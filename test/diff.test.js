const test = require('node:test')
const assert = require('node:assert/strict')
const { makeRepo, write, sh, read } = require('./helpers')
const git = require('../app/git')

// diff.js se carga en la app como script del navegador y usa esc() de util.js.
global.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const { parseDiff, diffStats, linePatch, wordDiff, isImagePath } = require('../app/renderer/diff')

// Claves "hunk:línea" de las líneas con ese texto.
function keysFor(parsed, texts) {
    const out = []
    parsed.hunks.forEach((hk, hi) => hk.lines.forEach((l, li) => {
        if ((l.type === 'add' || l.type === 'del') && texts.includes(l.text)) out.push(`${hi}:${li}`)
    }))
    return out
}

function setup() {
    const repo = makeRepo({ 'f.txt': 'a\nb\nc\nd\ne\n' })
    write(repo, 'f.txt', 'a\nB1\nB2\nc\nd\nE\nnuevo\n')
    return repo
}

test('parseDiff y diffStats', async () => {
    const repo = setup()
    const parsed = parseDiff(await git.diffFile(repo, { file: 'f.txt', kind: 'unstaged' }))
    assert.equal(parsed.hunks.length, 1)
    assert.deepEqual(diffStats(parsed), { add: 4, del: 2 })
})

test('preparar solo algunas líneas', async () => {
    const repo = setup()
    const parsed = parseDiff(await git.diffFile(repo, { file: 'f.txt', kind: 'unstaged' }))
    const patch = linePatch(parsed, keysFor(parsed, ['b', 'B1']))
    await git.applyPatch(repo, patch, { cached: true })
    assert.equal(sh(repo, 'show', ':f.txt'), 'a\nB1\nc\nd\ne\n')
    assert.equal(read(repo, 'f.txt'), 'a\nB1\nB2\nc\nd\nE\nnuevo\n') // el disco no cambia
})

test('quitar del stage solo algunas líneas', async () => {
    const repo = setup()
    await git.stage(repo, ['f.txt'])
    const parsed = parseDiff(await git.diffFile(repo, { file: 'f.txt', kind: 'staged' }))
    const patch = linePatch(parsed, keysFor(parsed, ['nuevo']), { reverse: true })
    await git.applyPatch(repo, patch, { cached: true, reverse: true })
    assert.equal(sh(repo, 'show', ':f.txt'), 'a\nB1\nB2\nc\nd\nE\n')
})

test('descartar solo algunas líneas del disco', async () => {
    const repo = setup()
    const parsed = parseDiff(await git.diffFile(repo, { file: 'f.txt', kind: 'unstaged' }))
    const patch = linePatch(parsed, keysFor(parsed, ['e', 'E']), { reverse: true })
    await git.applyPatch(repo, patch, { reverse: true })
    assert.equal(read(repo, 'f.txt'), 'a\nB1\nB2\nc\nd\ne\nnuevo\n')
})

test('linePatch sin líneas elegidas devuelve null', async () => {
    const repo = setup()
    const parsed = parseDiff(await git.diffFile(repo, { file: 'f.txt', kind: 'unstaged' }))
    assert.equal(linePatch(parsed, []), null)
})

test('wordDiff resalta solo lo que cambia', () => {
    assert.deepEqual(wordDiff('const a = foo(1)', 'const a = bar(1)'), ['const a = <mark>foo</mark>(1)', 'const a = <mark>bar</mark>(1)'])
    // Líneas sin nada en común: no resalta nada.
    assert.deepEqual(wordDiff('abc', 'xyz'), ['abc', 'xyz'])
    // Escapa HTML.
    assert.deepEqual(wordDiff('<a>', '<b>'), ['&lt;<mark>a</mark>&gt;', '&lt;<mark>b</mark>&gt;'])
})

test('isImagePath', () => {
    assert.ok(isImagePath('docs/logo.PNG'))
    assert.ok(isImagePath('a.svg'))
    assert.ok(!isImagePath('a.txt'))
})
