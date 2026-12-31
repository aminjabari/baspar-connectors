// The page on which a person tries a connector as a customer would. Local only; nothing typed here is written to a disk.
import { readFileSync } from 'node:fs';
import { SHAPES } from './baspar.mjs';

const HTML = readFileSync(new URL('./page.html', import.meta.url));

/** @param {import('./baspar.mjs').Baspar} baspar */
export function page(baspar) {
    const { service } = baspar;
    let [job, session, choices, files, note] = [null, null, [], [], ''];

    const state = () => ({
        title: service.title, url: baspar.url, steps: service.steps, note, choices, hasSession: session !== null, found: baspar.found, talk: baspar.talk,
        files: files.map(({ name, kind, size }) => ({ name, kind, size })),
        job: job && { type: job.type, status: job.status, broken: job.broken, heard: job.heard, ask: job.status === 'waiting_input' ? job.now.input_request : null, error: job.now?.error_code, field: job.now?.error_field, reason: job.now?.reason, note: job.now?.note, output: job.now?.output },
    });

    const actions = {
        async begin({ type, input }) {
            [files, note] = [[], ''];
            if (type === 'login') [session, choices] = [null, []];
            job = await baspar.begin(type, type === 'login' ? input : { ...input, ...(session ? { session_ref: session } : {}) });
            if (job) finish(job);
        },
        async answer({ value }) {
            const ask = job?.now?.input_request;
            if (!ask || job.status !== 'waiting_input') return void (note = 'الان پرسشی باز نیست.');
            // Baspar itself turns these away; they never reach a connector.
            const fits = ask.kind === 'choice' ? ask.options.some((one) => one.value === value) : SHAPES[ask.kind].test(value);
            note = fits ? '' : 'بسپار این جواب را به کانکتور نمی‌فرستد: کد پیامکی 3 تا 10 رقم است و عدد تصویر 2 تا 12 حرف یا رقم لاتین.';
            if (fits) await baspar.answer(job, value);
        },
        ask: () => job && baspar.ask(job),
        forget: () => void (session = 'a-session-that-is-gone'),
    };

    async function finish(one) {
        await baspar.until(one, ['done', 'failed'], 1800).catch(() => {});
        if (one !== job || one.status !== 'done') return;
        if (one.type === 'login') [session, choices] = [one.now.output.session_ref, one.now.output.choices ?? []];
        else files = await baspar.files(one);
    }

    return async (request, response) => {
        const send = (status, type, body) => response.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }).end(body);
        // Also when a connector in a container needs our door open: the page itself is for this computer, and for no other website.
        if (!/^(::1|(::ffff:)?127\.)/.test(request.socket.remoteAddress) || !/^(127\.0\.0\.1|localhost):\d+$/.test(request.headers.host)) return send(403, 'text/plain', '');
        const path = new URL(request.url, 'http://x').pathname;
        if (path === '/') return send(200, 'text/html; charset=utf-8', HTML);
        if (path === '/state') return send(200, 'application/json', JSON.stringify(state()));
        if (path === '/picture') {
            const bytes = await baspar.open(job?.now?.input_request?.image_ref);
            return bytes ? send(200, 'image/png', bytes) : send(404, 'text/plain', '');
        }
        if (path.startsWith('/file/')) {
            const file = files[Number(path.slice(6))];
            return file ? send(200, file.kind === 'pdf' ? 'application/pdf' : file.kind ? `image/${file.kind}` : 'application/octet-stream', file.bytes) : send(404, 'text/plain', '');
        }
        const action = Object.hasOwn(actions, path.slice(1)) ? actions[path.slice(1)] : null;
        if (!action || request.method !== 'POST' || request.headers['content-type'] !== 'application/json') return send(404, 'text/plain', '');
        let body = '';
        for await (const part of request) body += part;
        await action(JSON.parse(body));
        return send(200, 'application/json', JSON.stringify(state()));
    };
}
