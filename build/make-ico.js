// Junta varios PNG en un .ico (las entradas PNG son válidas desde Windows Vista).
// Uso: node build/make-ico.js salida.ico 16.png 32.png ... 256.png
const fs = require('node:fs')

const [out, ...inputs] = process.argv.slice(2)
if (!out || !inputs.length) {
    console.error('Uso: node build/make-ico.js salida.ico imagen16.png imagen32.png …')
    process.exit(1)
}
const images = inputs.map((f) => {
    const data = fs.readFileSync(f)
    if (data.readUInt32BE(0) !== 0x89504e47) throw new Error(`${f} no es un PNG`)
    return { data, width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
})
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0) // reservado
header.writeUInt16LE(1, 2) // tipo: icono
header.writeUInt16LE(images.length, 4)
const dir = Buffer.alloc(16 * images.length)
let offset = header.length + dir.length
images.forEach((img, i) => {
    const e = i * 16
    dir.writeUInt8(img.width >= 256 ? 0 : img.width, e) // 0 significa 256
    dir.writeUInt8(img.height >= 256 ? 0 : img.height, e + 1)
    dir.writeUInt8(0, e + 2) // sin paleta
    dir.writeUInt8(0, e + 3)
    dir.writeUInt16LE(1, e + 4) // planos
    dir.writeUInt16LE(32, e + 6) // bits por píxel
    dir.writeUInt32LE(img.data.length, e + 8)
    dir.writeUInt32LE(offset, e + 12)
    offset += img.data.length
})
fs.writeFileSync(out, Buffer.concat([header, dir, ...images.map((i) => i.data)]))
console.log(`${out}: ${images.length} tamaños`)
