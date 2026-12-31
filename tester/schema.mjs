import { readFileSync } from 'node:fs';

export const contract = JSON.parse(readFileSync(new URL('../contract/connector-v1.json', import.meta.url), 'utf8'));
const schemas = contract.components.schemas;

/** @returns {string[]} What in the data is not as the rule says. A name the rule does not know is allowed: that is how a version grows. */
export function problems(rule, data, at) {
    if (rule.$ref) return problems(schemas[rule.$ref.split('/').pop()], data, at);
    if (rule.nullable && data === null) return [];
    const isMap = data !== null && typeof data === 'object' && !Array.isArray(data);
    const fits = { string: typeof data === 'string', integer: Number.isInteger(data), boolean: typeof data === 'boolean', array: Array.isArray(data), object: isMap }[rule.type];
    if (!fits) return [`${at} باید ${rule.type} باشد`];
    const found = (rule.required ?? []).filter((name) => !Object.hasOwn(data, name)).map((name) => `${at}.${name} نیست`);
    for (const [name, of] of Object.entries(rule.properties ?? {})) if (Object.hasOwn(data, name)) found.push(...problems(of, data[name], `${at}.${name}`));
    if (rule.items) data.forEach((one, i) => found.push(...problems(rule.items, one, `${at}[${i}]`)));
    const length = rule.type === 'string' ? [...data].length : 0;
    const wrong = (rule.enum && !rule.enum.includes(data)) || length < (rule.minLength ?? 0) || length > (rule.maxLength ?? Infinity)
        || (rule.type === 'integer' && data < (rule.minimum ?? -Infinity)) || (rule.pattern && !new RegExp(rule.pattern).test(data));
    return wrong ? [...found, `مقدار ${at} مجاز نیست`] : found;
}

export const jobProblems = (job) => problems(schemas.Job, job, 'job');
