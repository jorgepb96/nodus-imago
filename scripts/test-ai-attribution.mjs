import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  COMMENT_MARKER, CONTEXT, attributionLines, cleanMessage, commentBody, findings, isAttributionLine, isAutomated, run,
} from './ai-attribution.mjs';

const script = fileURLToPath(new URL('./ai-attribution.mjs', import.meta.url));
const repo = { owner: 'jorgepb96', repo: 'nodus-imago' };
const claude = 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>';
const human = { name: 'Ada', email: 'ada@example.org', user: { login: 'ada' } };

test('AI tools and bots are recognized', () => {
  for (const line of [
    claude,
    'Co-authored-by: Claude <noreply@anthropic.com>',
    'Co-authored-by: Codex <codex@openai.com>',
    'Co-authored-by: Copilot <198982749+Copilot@users.noreply.github.com>',
    'Co-authored-by: Cursor <cursoragent@cursor.com>',
    'Co-authored-by: gemini-code-assist[bot] <176961590+gemini-code-assist[bot]@users.noreply.github.com>',
    'Co-authored-by: github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>',
    'Co-authored-by: aider (gpt-5) <aider@example.org>',
    'Signed-off-by: dependabot[bot] <support@github.com>',
    'Assisted-by: Claude Code',
    '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    'Generated with Codex',
    '_Created by GitHub Copilot._',
    'Claude-Session: https://claude.ai/code/session_1',
  ]) assert.equal(isAttributionLine(line), true, line);
});

test('people and ordinary sentences are left alone', () => {
  for (const line of [
    'Co-authored-by: Claude Dupont <claude.dupont@example.org>',
    'Co-authored-by: Claude <claude@example.org>',
    'Co-authored-by: Devin Smith <1+devinsmith@users.noreply.github.com>',
    'Co-authored-by: Ada <ada@example.org>',
    'I used Claude Code to write the tests and reviewed them.',
    'Generated with Claude Code, then rewritten by hand.',
    'fix: stop sending images to Codex',
    'Made with care',
    '  Co-authored-by: Claude <noreply@anthropic.com>',
  ]) assert.equal(isAttributionLine(line), false, line);
  assert.equal(isAutomated({ name: 'Claude', email: 'claude@example.org', login: 'claude-dupont' }), false);
  assert.equal(isAutomated({}), false);
});

test('cleaning removes only the attribution', () => {
  assert.equal(cleanMessage(`feat: x\n\nWhy.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n\n${claude}\n`),
    'feat: x\n\nWhy.\n');
  assert.equal(cleanMessage(`feat: x\n\nCo-authored-by: Ada <ada@example.org>\n${claude}\n`),
    'feat: x\n\nCo-authored-by: Ada <ada@example.org>\n');
  const untouched = 'feat: x\n\n\n\nkept as written  \n\n';
  assert.equal(cleanMessage(untouched), untouched);
});

test('code blocks in a description are examples, not attributions', () => {
  assert.deepEqual(attributionLines(`~~~\n${claude}\n\`\`\`\n${claude}\n~~~\nText\n${claude}`, { markdown: true }), [claude]);
});

test('an author without a message line is reported once, and coauthors are not repeated', () => {
  const tool = { name: 'Claude Opus 5.5', email: 'noreply@anthropic.com', user: { login: 'claude' } };
  assert.deepEqual(findings({ body: '', commits: [
    { oid: 'a', message: `x\n\n${claude}`, authors: { nodes: [human, tool] } },
    { oid: 'b', message: 'x', authors: { nodes: [tool] } },
    { oid: 'c', message: 'x', authors: { nodes: [human] } },
  ] }).commits, [
    { oid: 'a', lines: [claude] },
    { oid: 'b', lines: ['Author: Claude Opus 5.5 <noreply@anthropic.com>'] },
  ]);
});

test('untrusted text cannot mention people or leave its code span', () => {
  const body = commentBody({ repo, author: 'ada', base: 'main', found: {
    body: [], commits: [{ oid: 'a'.repeat(40), lines: ['Co-authored-by: `@everyone` [x](https://evil.example) <noreply@anthropic.com>'] }],
  } });
  assert.doesNotMatch(body, /@everyone/);
  assert.match(body, /- aaaaaaa: `[^`\n]*evil[^`\n]*`\n/);
});

function harness(prs) {
  const statuses = [], comments = [], errors = [];
  let id = 0;
  const github = {
    paginate: async (method, args) => (await method(args)).data,
    graphql: async (_query, { number }) => {
      const pr = prs.find(item => item.number === number);
      if (pr.fails) throw new Error('GitHub unavailable');
      const nodes = pr.messages.map((message, index) => ({ commit: { oid: `${index}`.repeat(40), message, authors: { nodes: [human] } } }));
      return { repository: { pullRequest: { state: 'OPEN', headRefOid: pr.movedTo ?? pr.head.sha, body: pr.body,
        commits: { totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes } } } };
    },
    rest: {
      pulls: { list: async () => ({ data: prs }) },
      repos: { createCommitStatus: async args => { statuses.push(args); } },
      issues: {
        listComments: async ({ issue_number }) => ({ data: comments.filter(item => item.number === issue_number) }),
        createComment: async ({ issue_number, body }) => {
          comments.push({ id: ++id, number: issue_number, body, user: { type: 'Bot', login: 'github-actions[bot]' } });
        },
        updateComment: async ({ comment_id, body }) => { comments.find(item => item.id === comment_id).body = body; },
      },
    },
  };
  const core = { setFailed: message => errors.push(message), summary: { addRaw: () => ({ write: async () => {} }) } };
  const check = number => run({ github, core, context: { repo, runId: 1, payload: number ? { pull_request: { number } } : {} } });
  return { statuses, comments, errors, check };
}
const pull = (number, values = {}) => ({ number, draft: false, body: '', messages: ['fix: x'], user: { login: 'ada' },
  head: { sha: `${number}`.repeat(40) }, base: { ref: 'main' }, ...values });

test('a PR is told what to remove, then confirmed in the same comment', async () => {
  const pr = pull(1, { messages: ['fix: x', `fix: y\n\n${claude}`], body: 'Generated with Codex' });
  const h = harness([pr]);
  await h.check(1);
  assert.deepEqual(h.statuses.map(item => [item.context, item.state]), [[CONTEXT, 'pending'], [CONTEXT, 'failure']]);
  assert.ok(h.comments[0].body.startsWith(COMMENT_MARKER));
  assert.match(h.comments[0].body, /@ada/);
  assert.match(h.comments[0].body, /- 1111111: `Co-Authored-By: Claude/);
  assert.doesNotMatch(h.comments[0].body, /0000000/);
  assert.match(h.comments[0].body, /--amend/);
  assert.match(h.comments[0].body, /Generated with Codex/);
  pr.messages = ['fix: x', 'fix: y'];
  pr.body = '';
  await h.check(1);
  assert.equal(h.comments.length, 1);
  assert.match(h.comments[0].body, /no longer credits/);
  assert.equal(h.statuses.at(-1).state, 'success');
});

test('clean PRs pass without a comment, and drafts are checked without one', async () => {
  const h = harness([pull(1), pull(2, { draft: true, messages: [`x\n\n${claude}`] })]);
  await h.check();
  assert.equal(h.comments.length, 0);
  assert.deepEqual(h.statuses.map(item => item.state), ['pending', 'success', 'pending', 'failure']);
});

test('PRs sharing a commit are judged together', async () => {
  const sha = 'f'.repeat(40);
  const h = harness([pull(1, { head: { sha } }), pull(2, { head: { sha }, body: claude }), pull(3)]);
  await h.check(1);
  assert.deepEqual(h.statuses.map(item => [item.sha, item.state]), [[sha, 'pending'], [sha, 'failure']]);
  assert.deepEqual(h.comments.map(item => item.number), [2]);
});

test('a failed or outdated read never passes', async () => {
  for (const values of [{ fails: true }, { movedTo: 'e'.repeat(40) }]) {
    const h = harness([pull(1, values)]);
    await h.check(1);
    assert.equal(h.statuses.at(-1).state, 'error');
    assert.equal(h.errors.length, 1);
  }
});

test('the hook and the suggested rebase work in a real repository', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'imago-attribution-')));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'none'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const key of Object.keys(env)) if (/^GIT_(?!CONFIG_)/.test(key)) delete env[key];
  const work = join(dir, 'work');
  const git = (...args) => execFileSync('git', args, { cwd: work, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (name, message, ...args) => {
    writeFileSync(join(work, name), name);
    git('add', '.');
    git('commit', '-qm', message, ...args);
  };
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', work], { env });
    git('config', 'user.name', 'Ada');
    git('config', 'user.email', 'ada@example.org');
    git('config', 'commit.gpgsign', 'false');
    commit('a', 'first');
    git('switch', '-qc', 'feature');
    commit('b', `second\n\n${claude}`);
    commit('c', 'third', '--author=Claude <noreply@anthropic.com>');
    commit('d', 'fourth\n\nCo-authored-by: Bob <bob@example.org>');
    const tree = git('rev-parse', 'HEAD^{tree}');
    git('rebase', '-q', 'main', '--exec', `"${process.execPath}" "${script}" --amend`);
    assert.equal(git('rev-parse', 'HEAD^{tree}'), tree);
    assert.equal(git('log', '--format=%an|%B', 'main..').replace(/\n+/g, '\n').trim(),
      'Ada|fourth\nCo-authored-by: Bob <bob@example.org>\nAda|third\nAda|second');

    execFileSync(process.execPath, [script, '--install'], { cwd: work, env, stdio: 'ignore' });
    commit('e', `fifth\n\n${claude}`);
    assert.equal(git('log', '-1', '--format=%B').trim(), 'fifth');

    const hook = join(work, '.git', 'hooks', 'commit-msg');
    writeFileSync(hook, '#!/bin/sh\n');
    assert.throws(() => execFileSync(process.execPath, [script, '--install'], { cwd: work, env, stdio: 'pipe' }));
    assert.equal(readFileSync(hook, 'utf8'), '#!/bin/sh\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
