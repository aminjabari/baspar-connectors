// npm run all: switches on every connector that stands in connectors/, each with its own test page, and one page that leads to them.
// npm run all -- smart-card other: only these. A connector that is made later is found by itself: a folder with a package.json that can "start".
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { Baspar } from './baspar.mjs';
import { page } from './page.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PAGE_AFTER = 100; // The page of the connector on 8031 is on 8131.

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const free = (port) => new Promise((done) => {
    const socket = createSocket().once('error', () => done(false)).listen(port, '127.0.0.1', () => socket.close(() => done(true)));
});

/** The folders that hold a connector, in the order of their names. */
export function connectorsIn(folder) {
    const starts = (name) => existsSync(join(folder, name, 'package.json')) && read(join(folder, name, 'package.json')).scripts?.start;
    return readdirSync(folder, { withFileTypes: true }).filter((one) => !one.isFile() && starts(one.name)).map((one) => one.name).sort();
}

/**
 * @param {{folder?: string, names?: string[], home?: number, say?: (line: string) => void}} [how] names: only these; empty = all. home: the port of the page that leads to them.
 * @returns {Promise<{url: string, connectors: {name: string, state: string, url?: string, page?: string, why?: string}[], stop: () => void}>}
 */
export async function startAll({ folder = join(ROOT, 'connectors'), names = [], home = 8030, say = console.log } = {}) {
    const found = connectorsIn(folder);
    const unknown = names.filter((name) => !found.includes(name));
    if (unknown.length) throw new Error(`این‌ها در connectors/ نیستند: ${unknown.join('، ')}. این‌ها هستند: ${found.join('، ')}`);

    const [taken, children, pages] = [new Set([home]), [], []];
    const portFrom = async (port) => {
        while (taken.has(port) || !(await free(port))) port++;
        taken.add(port);
        return port;
    };

    async function start(name) {
        const one = { name, state: 'off' };
        const at = join(folder, name);
        if (!existsSync(join(at, '.env')) && existsSync(join(at, '.env.example'))) copyFileSync(join(at, '.env.example'), join(at, '.env'));
        const settings = existsSync(join(at, '.env')) ? parseEnv(readFileSync(join(at, '.env'), 'utf8')) : {};
        const secret = settings.CONNECTOR_SECRET;
        if (!secret) return { ...one, why: 'در .env راز (CONNECTOR_SECRET) ندارد' };

        const sheet = [join(at, 'service.json'), join(ROOT, 'services', `${name}.json`)].find((file) => existsSync(file));
        const service = sheet && read(sheet);
        const reach = (port) => new Baspar({ url: `http://127.0.0.1:${port}`, secret, service });
        const answers = async (baspar) => (await baspar.call('GET', '/health')).status === 200;

        const wanted = Number(settings.PORT ?? 8031);
        let baspar = reach(wanted);
        if (!taken.has(wanted) && !(await free(wanted)) && (await answers(baspar))) {
            taken.add(wanted);
            one.state = 'before';
        } else {
            // Two connectors may have asked for the same port, or something else sits there: then the next free one.
            const port = await portFrom(wanted);
            baspar = reach(port);
            const child = run(read(join(at, 'package.json')).scripts.start, at, { ...process.env, CONNECTOR_SECRET: secret, PORT: String(port) });
            children.push(child);
            for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', (line) => say(`[${name}] ${line}`));
            child.once('error', () => (one.state = 'off'));
            child.once('exit', () => {
                if (one.state === 'on') say(`[${name}] خاموش شد.`);
                one.state = 'off';
                one.why = 'برنامه‌اش بسته شد؛ پیامش در ترمینال است';
            });
            for (let tries = 0; tries < 60 && child.exitCode === null && !(await answers(baspar)); tries++) await new Promise((done) => setTimeout(done, 250));
            if (child.exitCode !== null) return Object.assign(one, { why: 'روشن نشد؛ پیامش در ترمینال است' });
            if (!(await answers(baspar))) return Object.assign(one, { why: 'روشن شد ولی جواب نمی‌دهد' });
            one.state = 'on';
        }
        one.url = baspar.url;
        if (!service) return Object.assign(one, { why: 'صفحه‌ی امتحان ندارد: service.json در پوشه‌اش نیست' });
        one.title = service.title;
        await baspar.listen(await portFrom(Number(new URL(baspar.url).port) + PAGE_AFTER), '127.0.0.1', page(baspar));
        pages.push(baspar);
        one.page = `http://127.0.0.1:${baspar.port}`;
        return one;
    }

    const connectors = [];
    // One after the other, so that the ports are the same every time.
    for (const name of names.length ? found.filter((one) => names.includes(one)) : found) {
        connectors.push(await start(name).catch((error) => ({ name, state: 'off', why: error.message })));
    }

    // 0 is for tests: any free port.
    let homePort = home;
    while (homePort && !(await free(homePort))) homePort++;
    const door = createServer((request, response) => {
        if (!/^(127\.0\.0\.1|localhost):\d+$/.test(request.headers.host)) return response.writeHead(403).end();
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(list(connectors));
    });
    await new Promise((ready, wrong) => door.once('error', wrong).listen(homePort, '127.0.0.1', ready));

    return {
        url: `http://127.0.0.1:${door.address().port}`,
        connectors,
        stop() {
            children.forEach(end);
            pages.forEach((one) => one.close());
            door.closeAllConnections();
            door.close();
        },
    };
}

/** A start line with node is run without a shell in between, so that it can be switched off by itself. */
function run(line, cwd, env) {
    const [first, ...rest] = line.split(' ');
    const how = { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
    return first === 'node' && !/["'&|<>$%]/.test(line) ? spawn(process.execPath, rest, how) : spawn(line, { ...how, shell: true });
}
function end(child) {
    if (child.exitCode !== null) return;
    if (process.platform !== 'win32' || child.spawnfile === process.execPath) return void child.kill();
    try {
        execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch { /* It is gone already. */ }
}

const STATE = { on: 'روشن', before: 'از قبل روشن بود', off: 'خاموش' };
const safe = (text) => String(text ?? '').replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt()};`);
const list = (connectors) => `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="5"><title>کانکتورها</title>
<style>body{font:16px/1.9 Tahoma,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;color:#222}li{margin:.8rem 0}.off{color:#b00020}.on,.before{color:#0a7a3b}small{color:#555}</style>
<h1>کانکتورها</h1><ul>${connectors.map(({ name, title, state, page: to, why }) => `<li>${to ? `<a href="${to}" target="_blank">${safe(title)}</a>` : safe(title ?? name)} <small><bdi>${safe(name)}</bdi></small> <b class="${state}">${STATE[state]}</b>${why ? `<br><small>${safe(why)}</small>` : ''}</li>`).join('')}</ul></html>`;

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const all = await startAll({ names: process.argv.slice(2) }).catch((error) => (console.error(error.message), process.exit(2)));
    for (const { name, state, url, page: to, why } of all.connectors) console.log(`${state === 'off' ? '✗' : '✓'} ${name}: ${STATE[state]}${url ? ` ${url}` : ''}${to ? `، صفحه‌ی امتحان ${to}` : ''}${why ? ` (${why})` : ''}`);
    if (!all.connectors.length) console.log('هنوز کانکتوری در connectors/ نیست. با این ساخته می‌شود: npm run new -- smart-card');
    console.log(`\nهمه یک‌جا: ${all.url}\nاین پنجره را باز بگذارید. خاموش کردن همه: Ctrl+C`);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => (all.stop(), process.exit()));
}
