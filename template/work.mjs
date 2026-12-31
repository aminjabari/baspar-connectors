// The half you write: what your connector does at its site. This sample opens no site; it shows the shape of the work.
// Each name in "work" is a type of job. Its answer goes into "output"; a Trouble ends the job with an error of the contract.
import { Trouble } from './shell.mjs';

/** Baspar writes it beside every order, so raise it with every change you deliver. */
export const build = 'sample-1.0.0';

export const work = {
    /** The daily test at 07:23. Is the site there and does it look as you know it? No person, no text message, nothing registered. */
    async status() {
        return {};
    },

    async login({ input, ask, openSession }) {
        if (!/^09\d{9}$/.test(input.mobile ?? '')) throw new Trouble('invalid_input', 'no mobile number', 'mobile');
        // Here the site sends the code. "until" is as long as the site takes it.
        const until = Date.now() + 5 * 60_000;
        for (let tries = 0; tries < 5; tries++) {
            const code = await ask({ kind: 'otp', until, again: tries > 0 });
            if (code === '12345') {
                const cookies = 'what the site gave: it stays in this program';
                return openSession({ cookies, mobile: input.mobile }, 30);
            }
        }
        throw new Trouble('rejected', 'too many wrong codes');
        // A number in a picture:  await ask({ kind: 'image_text', picture: { bytes, type: 'image/png' } })   A person reads it.
        // One of several:         await ask({ kind: 'choice', options: [{ value: '1', label: 'پرونده‌ی اول' }] })
    },

    async fetch({ input, session }) {
        const { mobile } = session(input.session_ref);
        // Here you ask the site, with the cookies of the session. A result with a file:
        //   return { facts: {}, files: [file('document', bytes, 'application/pdf', 'result.pdf')] }
        return { facts: { mobile_end: mobile.slice(-4), found: true } };
    },
};
