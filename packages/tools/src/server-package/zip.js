// @ts-check
// The server's zip: written so the same tree always makes the same bytes (with the same Node, whose zlib compresses),
// and read back by `sssb check-server` as Lambda unpacks it. No dependency: a zip of regular files is a few headers.
//
// Every entry is a regular file, in byte order of its path, dated 1980-01-01 (the format's first instant), with the
// Unix mode 0755 or 0644 by the source's execute bit (so `run.sh` stays executable). No directory entries, as CDK's own
// zips have none (`writeZipFile` in the `aws-cdk` CLI: `onlyFiles`). Deflated, or stored where deflating would grow it.
// The classic format only: at most 65,534 entries and 4 GiB, far past Lambda's own 250 MB unzipped.
import {
    closeSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    lstatSync,
    writeFileSync,
    writeSync,
    chmodSync,
} from 'node:fs'
import path from 'node:path'
import { Buffer } from 'node:buffer'
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

/** 1980-01-01 00:00 in MS-DOS date and time. */
const DOS_DATE = (0 << 9) | (1 << 5) | 1
const DOS_TIME = 0
/** "Made by" Unix, format 2.0: the external attributes carry a Unix mode. */
const MADE_BY = (3 << 8) | 20
/** Bit 11: the name is UTF-8. */
const UTF8 = 1 << 11
/** One under the format's 0xffff, which marks a ZIP64 archive (and readZip refuses). */
const MAX_ENTRIES = 0xfffe
const MAX_32 = 0xffffffff

/**
 * The regular files under `dir`, as paths relative to it with `/` separators, in byte order.
 * @param {string} dir
 * @returns {string[]}
 */
export function filesUnder(dir) {
    /** @type {string[]} */
    const found = []
    /** @param {string} rel */
    const walk = (rel) => {
        for (const name of readdirSync(path.join(dir, rel))) {
            const child = rel ? `${rel}/${name}` : name
            const stat = lstatSync(path.join(dir, child))
            if (stat.isSymbolicLink()) throw new Error(`zip: ${child} is a link; only regular files are zipped`)
            if (stat.isDirectory()) walk(child)
            else if (stat.isFile()) found.push(child)
        }
    }
    walk('')
    return found.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
}

/**
 * Writes the regular files under `dir` to `zipFile`.
 * @param {string} dir
 * @param {string} zipFile
 * @returns {{ entries: number, bytes: number }}
 */
export function writeZip(dir, zipFile) {
    const names = filesUnder(dir)
    if (names.length > MAX_ENTRIES) throw new Error(`zip: ${names.length} files, more than the format's ${MAX_ENTRIES}`)
    const fd = openSync(zipFile, 'w')
    /** @type {Buffer[]} */
    const central = []
    let offset = 0
    /** @param {Buffer} buffer */
    const put = (buffer) => {
        writeSync(fd, buffer)
        offset += buffer.length
    }
    try {
        for (const name of names) {
            const file = path.join(dir, ...name.split('/'))
            const data = readFileSync(file)
            const mode = lstatSync(file).mode & 0o111 ? 0o100755 : 0o100644
            const deflated = deflateRawSync(data, { level: 9 })
            const stored = deflated.length >= data.length
            const body = stored ? data : deflated
            const crc = crc32(data)
            const nameBytes = Buffer.from(name, 'utf8')
            if (offset > MAX_32 || data.length > MAX_32) throw new Error(`zip: past 4 GiB at ${name}`)
            const local = Buffer.alloc(30)
            local.writeUInt32LE(0x04034b50, 0)
            local.writeUInt16LE(20, 4)
            local.writeUInt16LE(UTF8, 6)
            local.writeUInt16LE(stored ? 0 : 8, 8)
            local.writeUInt16LE(DOS_TIME, 10)
            local.writeUInt16LE(DOS_DATE, 12)
            local.writeUInt32LE(crc, 14)
            local.writeUInt32LE(body.length, 18)
            local.writeUInt32LE(data.length, 22)
            local.writeUInt16LE(nameBytes.length, 26)
            local.writeUInt16LE(0, 28)
            const header = Buffer.alloc(46)
            header.writeUInt32LE(0x02014b50, 0)
            header.writeUInt16LE(MADE_BY, 4)
            header.writeUInt16LE(20, 6)
            header.writeUInt16LE(UTF8, 8)
            header.writeUInt16LE(stored ? 0 : 8, 10)
            header.writeUInt16LE(DOS_TIME, 12)
            header.writeUInt16LE(DOS_DATE, 14)
            header.writeUInt32LE(crc, 16)
            header.writeUInt32LE(body.length, 20)
            header.writeUInt32LE(data.length, 24)
            header.writeUInt16LE(nameBytes.length, 28)
            // extra, comment, disk number start, internal attributes: 0
            header.writeUInt32LE((mode << 16) >>> 0, 38)
            header.writeUInt32LE(offset, 42)
            central.push(header, nameBytes)
            put(local)
            put(nameBytes)
            put(body)
        }
        const start = offset
        for (const part of central) put(part)
        if (offset > MAX_32) throw new Error('zip: the central directory ends past 4 GiB')
        const end = Buffer.alloc(22)
        end.writeUInt32LE(0x06054b50, 0)
        end.writeUInt16LE(names.length, 8)
        end.writeUInt16LE(names.length, 10)
        end.writeUInt32LE(offset - start, 12)
        end.writeUInt32LE(start, 16)
        put(end)
    } finally {
        closeSync(fd)
    }
    return { entries: names.length, bytes: offset }
}

/**
 * Unpacks `zipFile` into `dir`, keeping each file's mode, and refuses what this tool never writes: a link, a path that climbs
 * out of `dir`, a damaged entry, the 64-bit format.
 * @param {string} zipFile
 * @param {string} dir
 * @returns {number} the number of files written
 */
export function readZip(zipFile, dir) {
    const zip = readFileSync(zipFile)
    let end = -1
    for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) {
        if (zip.readUInt32LE(at) === 0x06054b50) {
            end = at
            break
        }
    }
    if (end < 0) throw new Error(`${zipFile} is not a zip (no end of central directory)`)
    const count = zip.readUInt16LE(end + 10)
    let at = zip.readUInt32LE(end + 16)
    if (count === 0xffff || at === MAX_32)
        throw new Error(`${zipFile} is a ZIP64 archive, which this reader does not read`)
    const base = path.resolve(dir)
    let written = 0
    for (let i = 0; i < count; i++) {
        const header = at
        if (zip.readUInt32LE(header) !== 0x02014b50) throw new Error(`${zipFile}: damaged central directory`)
        const madeBy = zip.readUInt8(header + 5)
        const method = zip.readUInt16LE(header + 10)
        const crc = zip.readUInt32LE(header + 16)
        const compressed = zip.readUInt32LE(header + 20)
        const size = zip.readUInt32LE(header + 24)
        const nameLength = zip.readUInt16LE(header + 28)
        const external = zip.readUInt32LE(header + 38)
        const local = zip.readUInt32LE(header + 42)
        const name = zip.toString('utf8', header + 46, header + 46 + nameLength)
        at = header + 46 + nameLength + zip.readUInt16LE(header + 30) + zip.readUInt16LE(header + 32)
        if (name.endsWith('/')) continue
        const unixMode = madeBy === 3 ? external >>> 16 : 0
        if ((unixMode & 0o170000) === 0o120000) throw new Error(`${zipFile}: ${name} is a link`)
        const target = path.resolve(base, name)
        if (path.isAbsolute(name) || !target.startsWith(base + path.sep)) {
            throw new Error(`${zipFile}: ${name} would be written outside the directory it is unpacked into`)
        }
        if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`${zipFile}: damaged entry ${name}`)
        const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
        const body = zip.subarray(dataStart, dataStart + compressed)
        const data = method === 8 ? inflateRawSync(body) : method === 0 ? body : null
        if (!data) throw new Error(`${zipFile}: ${name} uses compression method ${method}`)
        if (data.length !== size || crc32(data) !== crc) throw new Error(`${zipFile}: ${name} is damaged (size or CRC)`)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, data)
        if (unixMode) chmodSync(target, unixMode & 0o777)
        written++
    }
    return written
}
