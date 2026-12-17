// Compara versiones semánticas sencillas (1.2.3, 1.10.0, 2.0.0-beta.1).
function parse(v) {
    const [main, pre = ''] = String(v || '').replace(/^v/, '').split('-')
    const nums = main.split('.').map((n) => parseInt(n, 10) || 0)
    while (nums.length < 3) nums.push(0)
    return { nums, pre }
}

function isNewer(candidate, current) {
    if (!candidate) return false
    const a = parse(candidate)
    const b = parse(current)
    for (let i = 0; i < 3; i++) {
        if (a.nums[i] !== b.nums[i]) return a.nums[i] > b.nums[i]
    }
    // A igual número, una versión final es más nueva que una prerelease.
    if (a.pre && !b.pre) return false
    if (!a.pre && b.pre) return true
    return a.pre > b.pre
}

module.exports = { isNewer }
