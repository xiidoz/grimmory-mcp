/**
 * Saves the conversation of one run as text: the question, every tool call with its answer, and Claude's answer. The
 * plugins of evals/run.mjs call it as a Stop hook, which gets the path of the transcript on stdin.
 *
 *   node evals/save-conversation.mjs <folder with the cases> <folder to write to>
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Longer answers of a tool are cut off. */
const MAX_RESULT = 3_000;

const [cases, out] = process.argv.slice(2);
const hook = JSON.parse(readFileSync(0, 'utf8'));
const messages = readFileSync(hook.transcript_path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

const text = (content) => (typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('\n'));
const parts = messages
  .filter(({ type, isMeta }) => !isMeta && (type === 'user' || type === 'assistant'))
  .flatMap(({ type, message }) => [message.content].flat().map((part) => ({ type, ...(typeof part === 'string' ? { type: 'text', text: part } : part), from: type })));

const lines = [];
for (const part of parts) {
  if (part.type === 'text' && part.text.trim()) lines.push(`## ${part.from === 'user' ? 'User' : 'Claude'}\n\n${part.text.trim()}`);
  if (part.type === 'tool_use') lines.push(`## Call: ${part.name}\n\n${JSON.stringify(part.input)}`);
  if (part.type === 'tool_result') lines.push(`## Answer of the tool\n\n${text(part.content).slice(0, MAX_RESULT)}`);
}
// The transcript may lack the last message while the hook runs.
const last = hook.last_assistant_message?.trim();
if (last && !lines.some((line) => line.endsWith(last))) lines.push(`## Claude\n\n${last}`);

// The case is the one that asks this question.
const prompts = readdirSync(cases, { recursive: true }).filter((file) => basename(file) === 'prompt.md');
const conversation = lines.join('\n\n');
const file = prompts.find((path) => conversation.includes(readFileSync(join(cases, path), 'utf8').split(/^---$/m).slice(2).join('---').trim()));
mkdirSync(out, { recursive: true });
writeFileSync(join(out, `${file ? basename(dirname(file)) : 'unknown'}-${hook.session_id.slice(0, 8)}.md`), `${conversation}\n`);
