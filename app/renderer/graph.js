/* Cálculo de carriles y dibujo del gráfico de commits. */

const ROW_H = 34
const LANE_W = 18
const GRAPH_PAD = 12
const LANE_COLORS = [
    '#16b5f2', '#f2a516', '#a362f5', '#3dd68c', '#f25a7a', '#f2e016',
    '#16f2d0', '#f27a16', '#7a8cf2', '#c2f216', '#f216c8', '#16f26a',
]
const laneColor = (i) => LANE_COLORS[i % LANE_COLORS.length]

// Asigna a cada commit una columna y calcula qué carriles siguen abiertos después.
// commits: ordenados de más nuevo a más viejo, cada hijo antes que sus padres.
function computeLayout(commits) {
    const index = new Map(commits.map((c, i) => [c.hash, i]))
    const rows = []
    let lanes = []
    let maxLanes = 1

    for (const c of commits) {
        const before = lanes.slice()
        let col = lanes.indexOf(c.hash)
        if (col === -1) {
            col = lanes.indexOf(null)
            if (col === -1) { col = lanes.length; lanes.push(null) }
        }
        for (let j = 0; j < lanes.length; j++) if (lanes[j] === c.hash) lanes[j] = null

        const parentCols = []
        c.parents.forEach((p, k) => {
            const known = index.has(p)
            if (!known && k > 0) return // padre fuera de lo cargado: no abrimos carril
            const existing = lanes.indexOf(p)
            if (k === 0) {
                if (existing !== -1) {
                    parentCols.push(existing)
                } else {
                    lanes[col] = p
                    parentCols.push(col)
                }
            } else if (existing !== -1) {
                parentCols.push(existing)
            } else {
                let free = lanes.indexOf(null)
                if (free === -1) { free = lanes.length; lanes.push(null) }
                lanes[free] = p
                parentCols.push(free)
            }
        })
        while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop()
        maxLanes = Math.max(maxLanes, before.length, lanes.length, col + 1)
        rows.push({ col, before, after: lanes.slice(), parentCols })
    }
    return { rows, maxLanes }
}

const laneX = (j) => GRAPH_PAD + j * LANE_W
const rowY = (i) => i * ROW_H + ROW_H / 2

function segPath(x1, y1, x2, y2) {
    if (x1 === x2) return `M${x1} ${y1}L${x2} ${y2}`
    const my = y1 + (y2 - y1) / 2
    return `M${x1} ${y1}C${x1} ${my} ${x2} ${my} ${x2} ${y2}`
}

// Devuelve un <svg> con todas las líneas y nodos.
function renderGraphSvg(commits, layout, { selected, headHash } = {}) {
    const { rows, maxLanes } = layout
    const width = GRAPH_PAD * 2 + (maxLanes - 1) * LANE_W
    const height = commits.length * ROW_H
    const paths = []
    const nodes = []

    for (let i = 0; i < rows.length; i++) {
        const r = rows[i]
        const c = commits[i]
        const next = commits[i + 1]
        const nextCol = next ? rows[i + 1].col : null
        const y1 = rowY(i)
        const y2 = rowY(i + 1)
        r.after.forEach((hash, j) => {
            if (!hash) return
            const toX = next && hash === next.hash ? laneX(nextCol) : laneX(j)
            const passing = r.before[j] === hash && hash !== c.hash
            const isWipLine = c.wip
            if (passing) {
                paths.push(`<path d="${segPath(laneX(j), y1, toX, y2)}" stroke="${laneColor(j)}"/>`)
            }
            if (r.parentCols.includes(j)) {
                const dash = isWipLine ? ' stroke-dasharray="3 3"' : ''
                paths.push(`<path d="${segPath(laneX(r.col), y1, toX, y2)}" stroke="${laneColor(j)}"${dash}/>`)
            }
        })
        const x = laneX(r.col)
        const color = laneColor(r.col)
        if (c.wip) {
            nodes.push(`<circle class="node-bg" cx="${x}" cy="${y1}" r="6" stroke="${color}" stroke-width="2" stroke-dasharray="3 2"/>`)
        } else if (c.parents.length > 1) {
            nodes.push(`<circle cx="${x}" cy="${y1}" r="4" fill="${color}"/>`)
        } else {
            const isHead = c.hash === headHash
            nodes.push(`<circle class="${isHead ? 'node-head' : 'node-ring'}" cx="${x}" cy="${y1}" r="${isHead ? 7 : 6}" fill="${color}" stroke-width="2"/>`)
        }
        if (c.hash === selected) {
            nodes.push(`<circle cx="${x}" cy="${y1}" r="10" fill="none" stroke="${color}" stroke-opacity=".5" stroke-width="2"/>`)
        }
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" class="graph-svg">
        <g fill="none" stroke-width="2">${paths.join('')}</g>${nodes.join('')}</svg>`
    return { svg, width }
}
