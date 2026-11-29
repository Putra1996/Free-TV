import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
await mkdir(path.join(root, 'audit'), { recursive: true });
const tasks = [
  { id: 'unit', command: 'npm', args: ['test'] },
  { id: 'media-integration', command: 'npm', args: ['run', 'test:media'] },
  { id: 'browser', command: 'npm', args: ['run', 'test:e2e'] },
  { id: 'production', command: 'npm', args: ['run', 'test:production'] },
];
const report = { version: '2.0.0', startedAt: new Date().toISOString(), tasks: [] };
for (const task of tasks) {
  const started = Date.now();
  let output = '';
  const code = await new Promise(resolve => {
    const child = spawn(task.command, task.args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    child.on('error', error => { output += error.message; resolve(1); });
    child.on('exit', resolve);
  });
  await writeFile(path.join(root, 'audit', `${task.id}-test-log.txt`), output);
  const testCount = task.id === 'unit' ? Number(/# tests (\d+)/.exec(output)?.[1] || 0) : task.id === 'browser' ? Number(/(\d+) passed/.exec(output)?.[1] || 0) : undefined;
  const entry = { id: task.id, passed: code === 0, exitCode: code, elapsedMs: Date.now() - started, ...(testCount ? { testCount } : {}), ...(task.id === 'production' ? { bundleWarning: output.includes('larger than 500 kB') } : {}) };
  report.tasks.push(entry);
  console.log(JSON.stringify(entry));
  if (code !== 0) { console.log(output); break; }
}
report.finishedAt = new Date().toISOString();
report.allPassed = report.tasks.length === tasks.length && report.tasks.every(task => task.passed);
await writeFile(path.join(root, 'audit', 'validation-summary.json'), JSON.stringify(report, null, 2));
if (!report.allPassed) process.exitCode = 1;
