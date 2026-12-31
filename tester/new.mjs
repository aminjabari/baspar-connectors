// npm run new -- my-system: a connector of your own in connectors/, from the template and with a secret of its own.
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const name = process.argv[2] ?? '';
const root = fileURLToPath(new URL('..', import.meta.url));
const to = `${root}connectors/${name}`;
if (!/^[a-z][a-z0-9-]*$/.test(name) || existsSync(to)) {
    console.error(existsSync(to) && name ? `connectors/${name} از قبل هست.` : 'یک نام لاتین کوچک بدهید؛ مثل: npm run new -- smart-card');
    process.exit(1);
}
// Each connector gets a port of its own, so that all of them can be on together.
const ports = readdirSync(`${root}connectors`).map((one) => `${root}connectors/${one}/.env`).filter((file) => existsSync(file)).map((file) => Number(readFileSync(file, 'utf8').match(/^PORT=(\d+)/m)?.[1]) || 0);
const port = Math.max(8030, ...ports) + 1;
cpSync(`${root}template`, to, { recursive: true });
writeFileSync(`${to}/.env`, `CONNECTOR_SECRET=${randomBytes(32).toString('hex')}\nPORT=${port}\n`);
console.log(`connectors/${name} ساخته شد. در همان پوشه git init کنید، work.mjs را بنویسید و با npm start روشنش کنید.`);
