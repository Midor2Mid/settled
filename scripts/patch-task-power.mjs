/**
 * schtasks /Create applies Windows' default power policy: "don't start on
 * battery, and stop if the machine goes onto battery." For an archive job
 * racing a retention timer that is a silent failure mode — you would lose
 * exactly the sessions you did while unplugged.
 *
 * schtasks exposes no flags for these, so the only route is export XML, patch,
 * reimport.
 *
 * Encoding warning, learned by getting it wrong: `schtasks /Query /XML` emits
 * UTF-16 to a console but **UTF-8 without a BOM** when redirected to a file.
 * The first version of this script hardcoded UTF-16LE, decoded 1,374 bytes into
 * 687 characters of garbage, matched nothing, and reported "already correct" —
 * a silent no-op that looked like success. Hence both the BOM sniffing and the
 * loud verification below: **"nothing to change" must never be indistinguishable
 * from "I could not read the file."**
 *
 * Usage: node patch-task-power.mjs <exported-task.xml>
 */
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
    console.error("usage: node patch-task-power.mjs <task.xml>");
    process.exit(2);
}

/** @returns {{ encoding: BufferEncoding, text: string }} */
function decodeWithBom(buffer) {
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
        return { encoding: "utf16le", text: buffer.toString("utf16le") };
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
        // UTF-16BE: node has no decoder, so byte-swap into LE first.
        const swapped = Buffer.from(buffer);
        swapped.swap16();
        return { encoding: "utf16le", text: swapped.toString("utf16le") };
    }
    return { encoding: "utf8", text: buffer.toString("utf8") };
}

const buffer = readFileSync(file);
const { encoding, text: original } = decodeWithBom(buffer);

// Verify we are actually looking at Task Scheduler XML before touching anything.
if (!original.includes("<Task") || !original.includes("<Settings>")) {
    console.error(
        `ERROR: ${file} does not look like Task Scheduler XML after decoding as ${encoding}.\n` +
            `  bytes=${buffer.length} decoded_chars=${original.length}\n` +
            `  Refusing to patch. This is the failure the encoding comment above describes.`,
    );
    process.exit(1);
}

const settings = [
    { name: "DisallowStartIfOnBatteries", want: "false" },
    { name: "StopIfGoingOnBatteries", want: "false" },
    // A missed run (asleep, powered off) should fire as soon as possible rather
    // than waiting a full hour. Missed runs are the entire risk this job exists for.
    { name: "StartWhenAvailable", want: "true" },
];

let patched = original;
const changed = [];
const alreadyCorrect = [];

for (const { name, want } of settings) {
    const tag = new RegExp(`<${name}>(true|false)</${name}>`);
    const match = patched.match(tag);

    if (match) {
        if (match[1] === want) {
            alreadyCorrect.push(name);
        } else {
            patched = patched.replace(tag, `<${name}>${want}</${name}>`);
            changed.push(`${name}: ${match[1]} -> ${want}`);
        }
        continue;
    }

    // Absent means "at the schema default", which schtasks omits rather than
    // writes out. Insert it — this is normal, not an error.
    const closing = patched.indexOf("</Settings>");
    if (closing === -1) {
        console.error(`ERROR: no </Settings> element to insert <${name}> into. Not writing anything.`);
        process.exit(1);
    }
    const indent = "    ";
    patched = `${patched.slice(0, closing)}${indent}<${name}>${want}</${name}>\n${indent.slice(2)}${patched.slice(closing)}`;
    changed.push(`${name}: (absent, default) -> ${want}`);
}

if (changed.length === 0) {
    console.log(`power settings already correct (verified ${alreadyCorrect.length}/${settings.length} tags, ${encoding})`);
    process.exit(0);
}

writeFileSync(file, patched, encoding);
for (const line of changed) console.log(`  ${line}`);
console.log(`patched ${changed.length} setting(s) in ${encoding}`);
