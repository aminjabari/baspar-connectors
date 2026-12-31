// Plays Baspar for a connector that runs: same calls, same signature, same limits, and it reads the answers as strictly.
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { jobProblems, problems } from './schema.mjs';

const MOST_BYTES = 10 * 1024 * 1024;
const HOOK = '/hooks/connectors/tried';
const KINDS = [['%PDF', 'pdf'], ['\x89PNG', 'png'], ['\xff\xd8\xff', 'jpeg'], ['RIFF', 'webp']];
export const SHAPES = { otp: /^\d{3,10}$/, image_text: /^[\da-zA-Z]{2,12}$/ };

export class Baspar {
    jobs = new Map();
    /** Everything said, both ways, for the page. What the person typed is not in it. */
    talk = [];
    /** @type {string[]} What the connector did against the contract. */
    found = [];
    #server;

    /** @param {{url: string, secret: string, callback?: string, service?: object}} how callback: our address as the connector reaches it. */
    constructor({ url, secret, callback, service }) {
        Object.assign(this, { url: url.replace(/\/$/, ''), secret, callback, service });
        if (new URL(this.url).pathname !== '/') throw new Error('نشانی کانکتور باید بدون مسیر باشد؛ مثل http://127.0.0.1:8031');
    }

    /** @param {(request, response) => void} [others] Answers whatever is not a webhook. */
    async listen(port = 0, host = '127.0.0.1', others) {
        this.#server = createServer((request, response) => (request.url === HOOK ? this.#hear(request, response) : others ? others(request, response) : response.writeHead(404).end()));
        await new Promise((ready, wrong) => this.#server.once('error', wrong).listen(port, host, ready));
        this.port = this.#server.address().port;
        this.callback ??= `http://127.0.0.1:${this.port}`;
        return this;
    }

    close() {
        this.#server.closeAllConnections();
        this.#server.close();
    }

    sign = (time, method, path, body, secret = this.secret) => createHmac('sha256', secret).update(`${time}\n${method}\n${path}\n${body}`).digest('hex');

    /** One signed call. status 0: no answer. */
    async call(method, path, data, { age = 0, secret, signed = true, signedBody } = {}) {
        const body = data === undefined ? '' : JSON.stringify(data);
        const time = Math.floor(Date.now() / 1000) - age;
        const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(signed ? { 'X-Baspar-Time': String(time), 'X-Baspar-Signature': this.sign(time, method, path, signedBody ?? body, secret) } : {}) };
        try {
            const answer = await fetch(this.url + path, { method, headers, body: body || undefined, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
            const bytes = Buffer.from(await answer.arrayBuffer());
            let json = null;
            try { json = JSON.parse(bytes.toString()); } catch { /* no JSON */ }
            return { status: answer.status, json, bytes };
        } catch (error) {
            return { status: 0, json: null, bytes: Buffer.alloc(0), why: error.name === 'TimeoutError' ? 'در 10 ثانیه جواب نداد' : 'وصل نشد' };
        }
    }

    order = (type, input = {}, key = randomBytes(8).toString('hex')) => ({ contract: '1', type, input, idempotency_key: key, callback_url: this.callback + HOOK, request_id: randomBytes(4).toString('hex') });

    /** Begins a job as Baspar does. @returns {Promise<?object>} The job as we know it; null when it did not begin. */
    async begin(type, input = {}) {
        const order = this.order(type, input);
        this.#say('out', 'POST /jobs', { ...order, input: Object.keys(input) });
        const { status, json, why } = await this.call('POST', '/jobs', order);
        this.#say('in', String(status), json);
        if (status !== 202) return this.#wrong(`POST /jobs باید 202 بدهد؛ ${why ?? status} داد`), null;
        const job = { type, names: Object.keys(input), id: json?.job_id, asked: 0, seen: new Set(), heard: 0, status: 'running' };
        this.jobs.set(job.id, job);
        this.#read(job, json);
        return job;
    }

    /** What the person typed. @returns {Promise<boolean>} */
    async answer(job, value) {
        const attempt = job.now.input_request.attempt;
        job.status = 'running';
        const { status, why } = await this.call('POST', `/jobs/${job.id}/input`, { attempt, value });
        this.#say('out', `POST /jobs/…/input ← ${status}`, { attempt, value: '…' });
        if (status !== 202) return this.#wrong(`جواب پرسش ${attempt} باید 202 بگیرد؛ ${why ?? status} گرفت`), false;
        // The same answer once more, as from a page that was left open.
        const again = await this.call('POST', `/jobs/${job.id}/input`, { attempt, value });
        if (again.status !== 409) this.#wrong(`جواب تکراری پرسش ${attempt} باید 409 بگیرد؛ ${again.status} گرفت`);
        return true;
    }

    /** No webhook came: we ask. */
    async ask(job) {
        const { status, json, why } = await this.call('GET', `/jobs/${job.id}`);
        if (status !== 200) return this.#wrong(`GET /jobs/… باید 200 بدهد؛ ${why ?? status} داد`);
        this.#read(job, json);
    }

    /** Waits until the job says something new. */
    async until(job, statuses, seconds = 30) {
        for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
            if (statuses.includes(job.status)) return job;
            await new Promise((done) => setTimeout(done, 30));
        }
        throw new Error(`کار ${job.type} در ${seconds} ثانیه به ${statuses.join(' یا ')} نرسید؛ الان ${job.status} است`);
    }

    /** The bytes behind an address of the connector, as Baspar fetches them: only from the connector itself, only the path. */
    async open(url) {
        let at;
        try { at = new URL(url); } catch { return null; }
        if (at.origin !== new URL(this.url).origin || at.username || at.password) return null;
        const { status, bytes } = await this.call('GET', at.pathname);
        return status === 200 ? bytes : null;
    }

    async #hear(request, response) {
        const parts = [];
        for await (const part of request) parts.push(part);
        const body = Buffer.concat(parts).toString();
        const time = request.headers['x-baspar-time'];
        const end = (status) => response.writeHead(status).end();
        if (!(Math.abs(Date.now() / 1000 - Number(time)) <= 300) || request.headers['x-baspar-signature'] !== this.sign(time, 'POST', HOOK, body)) {
            this.#wrong('امضای webhook درست نیست یا ساعتش بیش از 5 دقیقه فرق دارد');
            return end(401);
        }
        let said = null;
        try { said = JSON.parse(body); } catch { /* below */ }
        const job = this.jobs.get(said?.job_id);
        // As in Baspar: the webhook may be here before the answer to POST /jobs. The connector tries again.
        if (!job) return end(409);
        job.heard++;
        this.#say('in', 'webhook', said);
        end(202);
        this.#read(job, said);
    }

    #read(job, said) {
        const wrong = jobProblems(said);
        const over = ['done', 'failed'].includes(job.status);
        if (over) return;
        const ask = said?.input_request;
        if (said?.status === 'waiting_input') {
            if (!ask) wrong.push('status برابر waiting_input است ولی input_request نیست');
            else if (job.seen.has(JSON.stringify(ask))) return; // Late news.
            else if (ask.attempt <= job.asked) wrong.push(`شماره‌ی attempt باید بالا برود؛ بعد از ${job.asked}، ${ask.attempt} آمد و بسپار آن را نادیده می‌گیرد`);
            if (ask?.kind === 'choice' && !(ask.options?.length >= 1 && ask.options.length <= 100)) wrong.push('پرسش choice باید 1 تا 100 گزینه داشته باشد');
            if (ask?.kind === 'image_text') this.#mine(ask.image_ref, 'image_ref', wrong);
            if (ask?.expires_at !== undefined && !(Date.parse(ask.expires_at) > Date.now())) wrong.push('expires_at گذشته یا خوانده نمی‌شود');
        }
        if (said?.status === 'done') wrong.push(...this.#output(job, said.output));
        if (said?.status === 'failed') {
            if (!said.error_code) wrong.push('status برابر failed است ولی error_code نیست');
            if (said.error_field && !job.names.includes(said.error_field)) wrong.push(`error_field باید نام یکی از ورودی‌های همین کار باشد: ${job.names.join('، ')}`);
        }
        wrong.forEach((one) => this.#wrong(one));
        if (ask) job.seen.add(JSON.stringify(ask));
        if (ask?.attempt > job.asked) job.asked = ask.attempt;
        job.now = said;
        job.status = wrong.length && said?.status !== 'running' ? 'failed' : said?.status;
        job.broken = wrong.length > 0;
    }

    #output(job, out) {
        if (!out) return ['status برابر done است ولی output نیست'];
        const wrong = [];
        if (job.type === 'login') {
            if (!out.session_ref || [...out.session_ref].length > 200) wrong.push('ورود باید session_ref بدهد، حداکثر 200 نویسه');
            if (!(Date.parse(out.session_expires_at) > Date.now())) wrong.push('ورود باید session_expires_at در آینده بدهد');
            if (out.facts || out.files) wrong.push('ورود نباید نتیجه بدهد؛ بسپار facts و files ورود را دور می‌ریزد');
        } else if (job.type !== 'status') {
            if (this.service?.facts) wrong.push(...problems(this.service.facts, out.facts, 'facts'));
            for (const file of out.files ?? []) {
                this.#mine(file.url, `فایل ${file.name}`, wrong);
                if (this.service && !this.service.files?.includes(file.name)) wrong.push(`فایل ${file.name} در شناسنامه‌ی خدمت نیست`);
            }
        }
        return wrong;
    }

    #mine(url, what, wrong) {
        let at;
        try { at = new URL(url); } catch { return void wrong.push(`${what} نشانی درستی ندارد`); }
        if (at.origin !== new URL(this.url).origin) wrong.push(`${what} باید روی خود کانکتور باشد (${new URL(this.url).origin})`);
        if (at.search) wrong.push(`${what} نباید ? داشته باشد؛ بسپار فقط مسیر را می‌خواند`);
        if (url.length > 500) wrong.push(`${what} بلندتر از 500 نویسه است`);
    }

    /** Fetches what a finished job gave. @returns {Promise<{name: string, kind: ?string, size: number, bytes: Buffer}[]>} */
    async files(job) {
        const files = [];
        for (const file of job.now?.output?.files ?? []) {
            const bytes = (await this.open(file.url)) ?? Buffer.alloc(0);
            const kind = KINDS.find(([start]) => bytes.subarray(0, start.length).toString('latin1') === start)?.[1] ?? null;
            if (!bytes.length) this.#wrong(`فایل ${file.name} نیامد`);
            else if (!kind) this.#wrong(`فایل ${file.name} نه PDF است و نه JPEG، PNG یا WebP`);
            if (bytes.length > MOST_BYTES) this.#wrong(`فایل ${file.name} از 10 مگابایت بزرگ‌تر است`);
            files.push({ name: file.name, kind, size: bytes.length, bytes });
        }
        return files;
    }

    #say(way, what, data) {
        this.talk.push({ at: new Date().toLocaleTimeString('en-GB'), way, what, data });
        if (this.talk.length > 200) this.talk.shift();
    }

    #wrong(what) {
        if (!this.found.includes(what)) this.found.push(what);
    }
}
