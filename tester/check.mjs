// What every connector has to pass, without a person and without a real login.
import { contract, jobProblems, problems } from './schema.mjs';

/** @param {import('./baspar.mjs').Baspar} baspar @returns {Promise<{what: string, wrong: string[]}[]>} */
export async function check(baspar) {
    const results = [];
    const test = async (what, how) => {
        const wrong = [];
        const before = baspar.found.length;
        try {
            await how((fits, why) => fits || wrong.push(why));
        } catch (error) {
            wrong.push(error.message);
        }
        results.push({ what, wrong: [...new Set([...wrong, ...baspar.found.slice(before)])] });
    };

    const first = await baspar.call('GET', '/jobs/nobody');
    if (first.status === 0) return [{ what: 'کانکتور روشن است', wrong: [`${baspar.url}: ${first.why}`] }];

    await test('بدون امضا، با امضای کهنه، با راز دیگر یا با متن دست‌خورده هیچ نشانی‌ای جواب نمی‌دهد', async (must) => {
        for (const [path, methods] of Object.entries(contract.paths)) {
            for (const method of Object.keys(methods).map((m) => m.toUpperCase())) {
                const at = path.replace(/\{\w+\}/, 'x');
                const data = method === 'POST' ? baspar.order('status') : undefined;
                const ways = { 'بدون امضا': { signed: false }, 'با امضای 400 ثانیه پیش': { age: 400 }, 'با امضای 400 ثانیه بعد': { age: -400 }, 'با راز دیگر': { secret: 'another' }, 'با متن دست‌خورده': { signedBody: '{"other":1}' } };
                await Promise.all(Object.entries(ways).map(async ([name, how]) => {
                    const { status } = await baspar.call(method, at, data, how);
                    must(status === 401, `${method} ${path} ${name} باید 401 بدهد؛ ${status} داد`);
                }));
            }
        }
    });

    await test('کار بی‌خطر status شروع می‌شود، تمام می‌شود و خبرش با webhook امضاشده می‌رسد', async (must) => {
        const job = await baspar.begin('status');
        if (!job) return;
        await baspar.until(job, ['done', 'failed'], 60);
        must(job.status === 'done', `کار status باید done شود؛ ${job.now?.error_code ?? job.status} شد. یعنی بسپار فکر می‌کند سامانه خراب است`);
        must(job.heard > 0, 'webhook نیامد');
        const now = await baspar.call('GET', `/jobs/${job.id}`);
        must(now.status === 200 && JSON.stringify(now.json) === JSON.stringify(job.now), 'GET /jobs/… همان چیزی نیست که webhook گفت');
    });

    await test('کلید تکراری کار دوم نمی‌سازد', async (must) => {
        const order = baspar.order('status');
        const [one, two] = [await baspar.call('POST', '/jobs', order), await baspar.call('POST', '/jobs', order)];
        must(one.status === 202 && two.status === 202, `هر دو بار باید 202 بدهد؛ ${one.status} و ${two.status} داد`);
        must(one.json?.job_id && one.json.job_id === two.json?.job_id, 'دو شماره‌ی کار متفاوت داد');
        jobProblems(one.json).forEach((wrong) => must(false, wrong));
    });

    await test('نسخه و نوع کار ناشناخته رد می‌شود، نه حدس زده', async (must) => {
        for (const [error, change] of Object.entries({ unknown_contract: { contract: '99' }, unknown_type: { type: 'dance' } })) {
            const { status, json } = await baspar.call('POST', '/jobs', { ...baspar.order('status'), ...change });
            must(status === 422 && json?.error === error, `باید 422 و ${error} بدهد؛ ${status} داد`);
            problems({ $ref: '#/Refusal' }, json, 'refusal').forEach((wrong) => must(false, wrong));
        }
    });

    await test('کار ناشناخته 404 است؛ health و cancel طبق قرارداد جواب می‌دهند', async (must) => {
        const id = (await baspar.call('POST', '/jobs', baspar.order('status'))).json?.job_id;
        const calls = [['GET', '/jobs/nobody', [404]], ['GET', '/files/nothing', [404]], ['GET', '/health', [200, 501, 503]], ['POST', `/jobs/${id}/cancel`, [202, 501]]];
        for (const [method, path, good] of calls) {
            const { status } = await baspar.call(method, path);
            must(good.includes(status), `${method} ${path.replace(id, '…')} باید ${good.join(' یا ')} بدهد؛ ${status} داد`);
        }
    });

    if (baspar.service) {
        await test('نوع کارهای این خدمت را می‌شناسد', async (must) => {
            // Without its input nothing can begin at the site, so nobody is sent anything.
            for (const { type } of baspar.service.steps) {
                const { status } = await baspar.call('POST', '/jobs', baspar.order(type));
                must(status === 202, `نوع ${type} باید 202 بدهد؛ ${status} داد`);
            }
        });
    }
    return results;
}
