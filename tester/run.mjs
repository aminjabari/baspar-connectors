// node tester/run.mjs check|play --url=http://127.0.0.1:8031 [--secret=...] [--service=sample] [--callback=http://host.docker.internal:8040]
// The secret may stand in CONNECTOR_SECRET instead, so that it is not in the history of the shell.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Baspar } from './baspar.mjs';
import { check } from './check.mjs';
import { page } from './page.mjs';

const { values, positionals: [mode = 'check'] } = parseArgs({ allowPositionals: true, options: { url: { type: 'string' }, secret: { type: 'string' }, service: { type: 'string' }, callback: { type: 'string' }, port: { type: 'string', default: '8040' } } });
const secret = values.secret ?? process.env.CONNECTOR_SECRET;
const stop = (why) => (console.error(why), process.exit(2));
if (!values.url || !secret) stop('این دو لازم است: --url=http://127.0.0.1:8031 و --secret=... (یا CONNECTOR_SECRET)');

const sheet = values.service && new URL(`../services/${values.service}.json`, import.meta.url);
if (sheet && !existsSync(sheet)) stop(`شناسنامه‌ی ${values.service} نیست. این‌ها هستند: ${readdirSync(new URL('../services/', import.meta.url)).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).join('، ')}`);
const service = sheet ? JSON.parse(readFileSync(sheet, 'utf8')) : undefined;

const baspar = new Baspar({ url: values.url, secret, callback: values.callback, service });
// A connector in a container reaches us from outside of this computer's own loop.
const host = values.callback ? '0.0.0.0' : '127.0.0.1';
if (mode === 'play') {
    if (!service) stop('برای امتحان با صفحه، شناسنامه‌ی خدمت لازم است: --service=sample');
    await baspar.listen(Number(values.port), host, page(baspar));
    console.log(`صفحه‌ی امتحان: http://127.0.0.1:${baspar.port}`);
} else {
    await baspar.listen(values.callback ? Number(values.port) : 0, host);
    const results = await check(baspar);
    for (const { what, wrong } of results) console.log([`${wrong.length ? '✗' : '✓'} ${what}`, ...wrong.map((one) => `    ${one}`)].join('\n'));
    const bad = results.filter(({ wrong }) => wrong.length).length;
    console.log(bad ? `\n${bad} مورد از ${results.length} رد شد.` : `\nهر ${results.length} مورد قبول شد. حالا یک بار با صفحه‌ی امتحان: play`);
    baspar.close();
    process.exitCode = bad ? 1 : 0;
}
