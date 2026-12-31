import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, sign, Trouble } from '../template/shell.mjs';
import * as sample from '../template/work.mjs';
import { startAll } from '../tester/all.mjs';
import { Baspar } from '../tester/baspar.mjs';
import { check } from '../tester/check.mjs';

console.log = () => {}; // The connectors under test talk.
const SECRET = 'only-for-this-run';
const open = [];
after(() => open.forEach((close) => close()));
const sheet = (name) => JSON.parse(readFileSync(new URL(`../services/${name}.json`, import.meta.url), 'utf8'));

async function facing(mine, service) {
    const { url, stop } = await serve(mine, { CONNECTOR_SECRET: SECRET, PORT: '0' });
    const baspar = await new Baspar({ url, secret: SECRET, service }).listen();
    open.push(() => baspar.close(), stop);
    return Object.assign(baspar, { stop });
}

test('the signature is the one in GUIDE.md', () => {
    const guide = readFileSync(new URL('../GUIDE.md', import.meta.url), 'utf8');
    assert.match(guide, new RegExp(sign('test-secret', 1798700000, 'POST', '/jobs', '{"contract":"1"}')));
    assert.match(guide, new RegExp(sign('test-secret', 1798700000, 'GET', '/jobs/abc', '')));
});

test('the template passes the check as it is', async () => {
    const results = await check(await facing(sample, sheet('sample')));
    assert.deepEqual(results.flatMap(({ wrong }) => wrong), []);
    assert.equal(results.length, 6);
});

test('a login with a wrong code and a right one, then the work with its session', async () => {
    const baspar = await facing(sample, sheet('sample'));
    const login = await baspar.begin('login', { mobile: '09129176722' });
    await baspar.until(login, ['waiting_input']);
    await baspar.answer(login, '99999');
    await baspar.until(login, ['waiting_input']);
    assert.equal(login.now.input_request.again, true);
    await baspar.answer(login, '12345');
    await baspar.until(login, ['done']);
    assert.ok(!JSON.stringify(baspar.talk).includes('stays in this program') && !JSON.stringify(baspar.talk).includes('12345'));
    const fetch = await baspar.begin('fetch', { session_ref: login.now.output.session_ref });
    await baspar.until(fetch, ['done']);
    assert.deepEqual(fetch.now.output.facts, { mobile_end: '6722', found: true });
    const late = await baspar.begin('fetch', { session_ref: 'gone' });
    await baspar.until(late, ['failed']);
    assert.equal(late.now.error_code, 'session_not_valid');
    assert.deepEqual(baspar.found, []);
});

test('pictures, choices and files go through, and nobody answering ends the job', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const work = {
        async fetch({ ask, file }) {
            const number = await ask({ kind: 'image_text', picture: { bytes: png, type: 'image/png' } });
            const which = await ask({ kind: 'choice', options: [{ value: 'a', label: 'اول' }, { value: 'b', label: 'دوم' }] });
            return { facts: { number, which }, files: [file('document', Buffer.from('%PDF-1.4 x'), 'application/pdf', 'a.pdf')] };
        },
        late: ({ ask }) => ask({ kind: 'otp', until: Date.now() + 200 }),
        async nothing() { throw new Trouble('no_record', 'for the log only', { reason: 'no_contract', note: 'برای این کد ملی قراردادی ثبت نیست' }); },
        async bug() { throw new Error('a page with a secret'); },
        async refused() { throw new Trouble('invalid_input', 'x', { field: 'plate' }); },
    };
    const baspar = await facing({ build: 'all-1', work }, { files: ['document'] });
    const job = await baspar.begin('fetch');
    await baspar.until(job, ['waiting_input']);
    assert.deepEqual(await baspar.open(job.now.input_request.image_ref), png);
    await baspar.answer(job, '12ab');
    await baspar.until(job, ['waiting_input']);
    await baspar.answer(job, 'b');
    await baspar.until(job, ['done']);
    assert.deepEqual(job.now.output.facts, { number: '12ab', which: 'b' });
    assert.deepEqual((await baspar.files(job)).map(({ name, kind }) => [name, kind]), [['document', 'pdf']]);
    for (const [type, error] of Object.entries({ late: 'answer_timeout', bug: 'connector_bug', nothing: 'no_record' })) {
        const one = await baspar.begin(type);
        await baspar.until(one, ['failed']);
        assert.equal(one.now.error_code, error);
        assert.ok(!JSON.stringify(one.now).includes('secret'));
    }
    const nothing = await baspar.begin('nothing');
    await baspar.until(nothing, ['failed']);
    assert.deepEqual([nothing.now.reason, nothing.now.note], ['no_contract', 'برای این کد ملی قراردادی ثبت نیست']);
    assert.ok(!JSON.stringify(nothing.now).includes('log'));
    assert.deepEqual(baspar.found, []);
    const strange = await baspar.begin('refused', { car: '1' });
    await baspar.until(strange, ['failed']);
    assert.match(baspar.found[0], /error_field/);
    for (const wrong of [['moon_is_full'], ['not_found'], ['no_record', 'x', 'mobile'], ['no_record', 'x', { reason: 'No Contract' }], ['no_record', 'x', { note: 'x'.repeat(201) }]]) assert.throws(() => new Trouble(...wrong), TypeError);
});

test('whoever waits is told when the connector is switched off', async () => {
    const baspar = await facing(sample, sheet('sample'));
    const login = await baspar.begin('login', { mobile: '09129176722' });
    await baspar.until(login, ['waiting_input']);
    await baspar.stop();
    assert.equal(login.now.error_code, 'connector_stopped');
});

test('a connector that keeps no rule fails every check', async () => {
    const careless = createServer((request, response) => response.writeHead(202, { 'Content-Type': 'application/json' }).end('{"job_id":7}'));
    await new Promise((ready) => careless.listen(0, '127.0.0.1', ready));
    const baspar = await new Baspar({ url: `http://127.0.0.1:${careless.address().port}`, secret: SECRET, service: sheet('sample') }).listen();
    open.push(() => (careless.closeAllConnections(), careless.close()), () => baspar.close());
    const until = baspar.until.bind(baspar);
    baspar.until = (job, statuses) => until(job, statuses, 1);
    const results = await check(baspar);
    assert.deepEqual(results.filter(({ wrong }) => !wrong.length).map(({ what }) => what), ['نوع کارهای این خدمت را می‌شناسد']);
});

test('facts, files and questions that Baspar would not take are found', async () => {
    const work = {
        login: async () => ({ facts: { clear: true }, session_ref: 'x', session_expires_at: '2020-01-01T00:00:00Z' }),
        fetch: async () => ({ facts: { clear: 'yes' }, files: [{ name: 'other', url: 'https://example.com/a.pdf?x=1' }] }),
        many: ({ ask }) => ask({ kind: 'choice', options: [] }),
    };
    const baspar = await facing({ build: 'bad-1', work }, sheet('driver-clearance'));
    for (const type of ['login', 'fetch', 'many']) await baspar.until(await baspar.begin(type), ['failed']);
    const all = baspar.found.join('\n');
    for (const word of [/session_expires_at/, /دور می‌ریزد/, /facts\.clear باید boolean/, /facts\.debts نیست/, /روی خود کانکتور/, /نباید \?/, /در شناسنامه‌ی خدمت نیست/, /1 تا 100 گزینه/]) assert.match(all, word);
    assert.equal(await baspar.open('https://example.com/a.pdf'), null);
});

test('every connector of the folder is switched on together, also two with the same port and beside a broken one', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'all-'));
    const root = new URL('..', import.meta.url);
    let all;
    try {
        for (const name of ['one', 'two', 'broken']) {
            cpSync(new URL('template', root), join(folder, name), { recursive: true });
            writeFileSync(join(folder, name, '.env'), 'CONNECTOR_SECRET=s-' + name + '\nPORT=18931\n');
        }
        cpSync(new URL('services/sample.json', root), join(folder, 'one', 'service.json'));
        writeFileSync(join(folder, 'broken', 'work.mjs'), 'throw new Error("no");');
        mkdirSync(join(folder, 'notes')); // No connector.
        const lines = [];
        all = await startAll({ folder, home: 0, say: (line) => lines.push(line) });
        const [broken, one, two] = all.connectors;
        assert.deepEqual([broken.name, broken.state, one.state, two.state], ['broken', 'off', 'on', 'on']);
        assert.ok(lines.some((line) => line.startsWith('[broken]')));
        assert.notEqual(one.url, two.url);
        assert.match(await (await fetch(one.page)).text(), /<html/);
        assert.equal(two.page, undefined); // It has no service sheet.
        assert.ok((await (await fetch(all.url)).text()).includes(one.page));

        const again = await startAll({ folder, names: ['one'], home: 0, say() {} });
        // The port of its .env may be another one than the port it got, so either it is found or it is started once more.
        assert.ok(['on', 'before'].includes(again.connectors[0].state));
        again.stop();
        await assert.rejects(startAll({ folder, names: ['nobody'], home: 0 }), /nobody/);

        all.stop();
        for (let tries = 0; tries < 40 && (await fetch(two.url).catch(() => null)); tries++) await new Promise((done) => setTimeout(done, 50));
        await assert.rejects(fetch(two.url));
    } finally {
        all?.stop();
        rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
});
