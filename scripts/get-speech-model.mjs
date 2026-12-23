#!/usr/bin/env node
/**
 * Prepares what Rex listens with, once per server (after npm install):
 *
 *   node scripts/get-speech-model.mjs [a zip already downloaded]
 *
 * vosk-model-small-en-us-0.15 (Apache-2.0, about 40 MB) from alphacephei.com. It is
 * checked, repacked for the browser, and served at /speech/en.tar.gz. The recogniser is
 * taken out of the vosk-browser package (Apache-2.0) into /speech/worker.js.
 * Without them, everything works except listening.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const URL_ZIP = 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip';
const SHA256 = '30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498';
const target = path.join(process.env.SPEECH_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'speech'), 'en.tar.gz');

let zip;
if (process.argv[2]) zip = fs.readFileSync(process.argv[2]);
else {
    console.log(`Downloading ${URL_ZIP}`);
    const res = await fetch(URL_ZIP);
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    zip = Buffer.from(await res.arrayBuffer());
}
if (crypto.createHash('sha256').update(zip).digest('hex') !== SHA256) {
    console.error('Refused: this is not the expected file.');
    process.exit(1);
}

/** The files of the zip, from its central directory. */
function* files(buffer) {
    const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    let at = buffer.readUInt32LE(end + 16);
    for (let n = buffer.readUInt16LE(end + 10); n > 0; n -= 1) {
        const [method, packed, nameLength, extra, comment, local] = [
            buffer.readUInt16LE(at + 10), buffer.readUInt32LE(at + 20), buffer.readUInt16LE(at + 28), buffer.readUInt16LE(at + 30), buffer.readUInt16LE(at + 32), buffer.readUInt32LE(at + 42),
        ];
        const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
        const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
        const data = buffer.subarray(start, start + packed);
        if (!name.endsWith('/')) yield { name, data: method === 8 ? zlib.inflateRawSync(data) : data };
        at += 46 + nameLength + extra + comment;
    }
}
function header(name, size, type) {
    const block = Buffer.alloc(512);
    block.write(name, 0, 100);
    block.write(type === '5' ? '0000755\0' : '0000644\0', 100);
    block.write('0000000\0'.repeat(2), 108);
    block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
    block.write('00000000000\0', 136);
    block.write('        ', 148);
    block.write(type, 156);
    block.write('ustar\0' + '00', 257);
    block.write(`${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
    return block;
}

const parts = [];
const folders = new Set();
for (const { name, data } of files(zip)) {
    const own = path.posix.join('model', ...name.split('/').slice(1));
    const steps = own.split('/').slice(0, -1);
    steps.forEach((_, i) => {
        const folder = `${steps.slice(0, i + 1).join('/')}/`;
        if (!folders.has(folder)) { folders.add(folder); parts.push(header(folder, 0, '5')); }
    });
    parts.push(header(own, data.length, '0'), data, Buffer.alloc((512 - (data.length % 512)) % 512));
}
parts.push(Buffer.alloc(1024));
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, zlib.gzipSync(Buffer.concat(parts), { level: 6 }));

// The package carries its worker as base64 text inside its own file.
const library = fs.readFileSync(createRequire(import.meta.url).resolve('vosk-browser'), 'utf8');
const mark = "= createBase64WorkerFactory('";
const from = library.indexOf(mark) + mark.length;
const worker = Buffer.from(library.slice(from, library.indexOf("'", from)), 'base64').toString('utf8');
if (from < mark.length || !worker.includes('retrieveFinalResult')) throw new Error('vosk-browser has changed: its worker was not found.');
fs.writeFileSync(path.join(path.dirname(target), 'worker.js'), worker.slice(worker.indexOf('\n', 10) + 1)
    // It writes every piece of sound out as text for a log that is off: slow on a tablet, and not wanted.
    .replace('this.logger.debug(JSON.stringify(message));', ''));

console.log(`Ready: ${target} (${Math.round(fs.statSync(target).size / 1e6)} MB)`);
