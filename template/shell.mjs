// The half that is the same in every connector: signature, jobs, questions to the person, sessions, files, webhooks. GUIDE.md says why.
// Do not change it for one site; what is about your site goes into work.mjs. Everything about a person is in memory only.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const JOB_MINUTES = 60;
const OPEN_JOBS = 200;
const ERRORS = ['invalid_input', 'not_found', 'input_expired', 'rejected', 'site_down', 'changed_layout'];

/** The one way to end a job without a result. "why" is for your own log: never a name, a number, a code or a page. */
export class Trouble extends Error {
    constructor(code, why, field) {
        if (!ERRORS.includes(code)) throw new TypeError(`The contract has no error "${code}".`);
        super(why);
        Object.assign(this, { code, field });
    }
}

const token = () => randomBytes(18).toString('base64url');
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
export const sign = (secret, time, method, path, body) => createHmac('sha256', secret).update(`${time}\n${method}\n${path}\n${body}`).digest('hex');

/**
 * @param {{build: string, work: Record<string, (job: object) => Promise<object>>}} mine What work.mjs exports.
 * @returns {Promise<{url: string, stop: () => Promise<void>}>}
 */
export async function serve({ build, work }, { CONNECTOR_SECRET: secret, PORT = '8031', HOST = '127.0.0.1', PUBLIC_URL } = process.env) {
    if (!secret) throw new Error('CONNECTOR_SECRET is missing.');
    const [jobs, keys, sessions, files] = [new Map(), new Map(), new Map(), new Map()];

    const clean = setInterval(() => {
        const now = Date.now();
        for (const [id, job] of jobs) if (job.born < now - JOB_MINUTES * 60_000) jobs.delete(id) && keys.delete(job.key);
        for (const kept of [sessions, files]) for (const [ref, one] of kept) if (one.until < now) kept.delete(ref);
    }, 60_000);

    const server = createServer((request, response) => {
        answer(request, response).catch(() => (response.headersSent ? response.end() : response.writeHead(400).end()));
    });

    async function answer(request, response) {
        const path = new URL(request.url, 'http://x').pathname;
        const parts = [];
        let size = 0;
        for await (const part of request) {
            size += part.length;
            if (size > 1_000_000) return response.writeHead(413).end();
            parts.push(part);
        }
        const body = Buffer.concat(parts).toString();
        const say = (status, data) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(data ? JSON.stringify(data) : '');

        const time = Number(request.headers['x-baspar-time']);
        const given = Buffer.from(String(request.headers['x-baspar-signature'] ?? ''));
        const right = Buffer.from(sign(secret, time, request.method, path, body));
        if (!(Math.abs(Date.now() / 1000 - time) <= 300) || given.length !== right.length || !timingSafeEqual(given, right)) return say(401);

        if (path === '/health') return say(200, { build });
        if (path.startsWith('/files/')) {
            const file = files.get(path.slice(7));
            return file && file.until > Date.now() ? response.writeHead(200, { 'Content-Type': file.type }).end(file.bytes) : say(404);
        }
        if (path === '/jobs' && request.method === 'POST') return begin(JSON.parse(body), say, PUBLIC_URL?.replace(/\/$/, '') ?? `http://${request.headers.host}`);

        const [, id, more] = path.match(/^\/jobs\/([\w-]+)(?:\/(\w+))?$/) ?? [];
        const job = jobs.get(id);
        if (!job) return say(404);
        if (request.method === 'GET' && !more) return say(200, view(job));
        if (more === 'cancel') return say(501);
        if (more === 'input') {
            const { attempt, value } = JSON.parse(body);
            if (job.status !== 'waiting_input' || attempt !== job.input_request.attempt) return say(409);
            job.status = 'running';
            say(202);
            return job.typed(String(value));
        }
        return say(404);
    }

    function begin(asked, say, here) {
        if (asked.contract !== '1') return say(422, { error: 'unknown_contract' });
        if (!Object.hasOwn(work, asked.type)) return say(422, { error: 'unknown_type' });
        const before = jobs.get(keys.get(asked.idempotency_key));
        if (before) return say(202, view(before));
        if ([...jobs.values()].filter((job) => !job.over).length >= OPEN_JOBS) return say(503);
        const job = { job_id: token(), status: 'running', born: Date.now(), key: asked.idempotency_key, to: asked.callback_url, here, attempt: 0 };
        jobs.set(job.job_id, job);
        keys.set(job.key, job.job_id);
        say(202, view(job));
        run(job, asked.type, asked.input ?? {});
    }

    async function run(job, type, input) {
        let end;
        try {
            end = { status: 'done', output: { schema_version: 1, ...(await work[type]({ input, ...tools(job) })) } };
            log(job, type, 'done');
        } catch (error) {
            const known = error instanceof Trouble;
            end = { status: 'failed', error_code: known ? error.code : 'changed_layout', ...(error.field ? { error_field: error.field } : {}) };
            // The message of an error nobody expected may hold a piece of a page, so only its kind and place are written.
            log(job, type, known ? `${error.code}: ${error.message}` : `BUG ${error?.name} ${String(error?.stack).match(/\n\s+at .*/)?.[0].trim() ?? ''}`);
        }
        if (!job.over) tell(job, { ...end, over: true });
    }

    /** What work.mjs can use beside "input". */
    const tools = (job) => ({
        /**
         * Asks the person and waits. again: the answer before this one was wrong. Nobody answers in time: the job ends with input_expired.
         * @param {{kind: 'otp'|'image_text'|'choice', until?: number, again?: boolean, picture?: {bytes: Buffer, type: string}, options?: {value: string, label: string}[]}} what
         * @returns {Promise<string>}
         */
        async ask({ kind, until = Date.now() + 5 * 60_000, again = false, picture, options }) {
            const left = until - Date.now();
            let clock;
            const typed = Promise.race([new Promise((done) => (job.typed = done)), new Promise((done) => (clock = setTimeout(done, Math.max(left, 0), null)))]);
            tell(job, { status: 'waiting_input', input_request: {
                kind, attempt: ++job.attempt, expires_at: new Date(until).toISOString(), ...(again ? { again } : {}), ...(options ? { options } : {}),
                ...(picture ? { image_ref: keep(job, picture.bytes, picture.type, until) } : {}),
            } });
            const value = await typed;
            clearTimeout(clock);
            job.status = 'running';
            if (value === null) throw new Trouble('input_expired', 'nobody answered in time');
            return value;
        },
        /** Keeps cookies and tokens here, and gives what a login has to answer: only a name for them leaves the connector. */
        openSession(data, minutes = 30) {
            const [ref, until] = [token(), Date.now() + minutes * 60_000];
            sessions.set(ref, { data, until });
            return { session_ref: ref, session_expires_at: new Date(until).toISOString() };
        },
        /** What openSession kept, for the job after the login. */
        session(ref) {
            const kept = sessions.get(ref);
            if (!kept || kept.until < Date.now()) throw new Trouble('input_expired', 'no such session');
            return kept.data;
        },
        /** One row of "files" in the output. PDF, JPEG, PNG or WebP. */
        file: (name, bytes, type, filename) => ({ name, url: keep(job, bytes, type, Date.now() + JOB_MINUTES * 60_000), filename }),
    });

    function keep(job, bytes, type, until) {
        const ref = token();
        files.set(ref, { bytes, type, until });
        return `${job.here}/files/${ref}`;
    }

    const view = ({ job_id, status, input_request, output, error_code, error_field }) => ({
        contract: '1', build, job_id, status, ...(status === 'waiting_input' ? { input_request } : {}), ...(output ? { output } : {}), ...(error_code ? { error_code } : {}), ...(error_field ? { error_field } : {}),
    });

    /** Changes the job and sends the webhook, a few times if nobody listens; after that Baspar asks by itself. */
    async function tell(job, change) {
        Object.assign(job, change);
        const body = JSON.stringify(view(job));
        const path = new URL(job.to).pathname;
        for (const pause of [0, 2, 10]) {
            await wait(pause * 1000);
            if (pause && JSON.stringify(view(job)) !== body) return; // It is no news any more.
            const time = Math.floor(Date.now() / 1000);
            const answer = await fetch(job.to, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Baspar-Time': String(time), 'X-Baspar-Signature': sign(secret, time, 'POST', path, body) }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
            // 409: Baspar does not know the job yet, because its own request has only just come back.
            if (answer && answer.status < 500 && answer.status !== 409) return;
        }
    }

    const log = (job, type, what) => console.log(`${new Date().toISOString()} ${job.job_id.slice(0, 6)} ${type} ${what}`);

    /** Whoever waits is told now; otherwise they would wait half an hour for a job that nobody does. */
    async function stop() {
        clearInterval(clean);
        const open = [...jobs.values()].filter((job) => !job.over);
        await Promise.race([Promise.all(open.map((job) => tell(job, { status: 'failed', error_code: 'site_down', over: true }))), wait(5000)]);
        open.forEach((job) => job.typed?.(null));
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
    }

    await new Promise((ready, wrong) => server.once('error', wrong).listen(Number(PORT), HOST, ready));
    return { url: `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${server.address().port}`, stop };
}
