import { serve } from './shell.mjs';
import * as mine from './work.mjs';

const { url, stop } = await serve(mine);
console.log(`${mine.build} on ${url}`);
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop().then(() => process.exit()));
