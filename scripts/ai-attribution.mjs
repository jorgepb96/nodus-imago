// SPDX-License-Identifier: AGPL-3.0-only
// Keeps AI tools and bots out of the commit authorship recorded on main.
// Two uses, one set of rules:
//   - as a local commit-msg hook and rebase helper (see the CLI at the end);
//   - from .github/workflows/ai-attribution.yml, which loads it exclusively from
//     the default branch and only reads PR metadata.
// It has no dependencies: the hook runs from a copy inside .git/hooks.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONTEXT = 'No AI attribution';
export const COMMENT_MARKER = '<!-- nodus-imago-ai-attribution -->';
const HOOK_MARKER = 'nodus-imago-ai-attribution-hook';
const MAX_LISTED = 20;

// Identities are matched by address or account. Names alone count only when no
// person could have them: Claude is also a given name, so "Claude" is not enough.
const EMAILS = new Set([
  'noreply@anthropic.com', 'codex@openai.com', 'noreply@openai.com', 'cursoragent@cursor.com',
  'copilot@github.com', 'noreply@aider.chat', 'noreply@opencode.ai', 'amp@ampcode.com',
]);
const LOGINS = new Set(['claude', 'codex', 'copilot', 'cursoragent', 'gemini-code-assist', 'google-labs-jules', 'devin-ai-integration']);
const PRODUCTS = 'Claude Code|Claude (?:Opus|Sonnet|Haiku|Fable)(?: \\d+(?:\\.\\d+)*)?|(?:OpenAI )?Codex(?: CLI)?|ChatGPT'
  + '|(?:GitHub )?Copilot|Cursor(?: Agent)?|Gemini(?: CLI| Code Assist)?|Google Jules|Devin(?: AI)?|Windsurf|Aider|OpenCode|Amp';
const NAMES = /^(?:Claude Code|Claude (?:Opus|Sonnet|Haiku|Fable)(?: \d+(?:\.\d+)*)?|(?:OpenAI )?Codex(?: CLI)?|ChatGPT|GitHub Copilot|Copilot|Cursor Agent|Gemini CLI|Gemini Code Assist|Devin AI|aider \(.+\))$/i;

const TRAILER = /^(?:co-authored-by|co-developed-by|signed-off-by|assisted-by|generated-by):\s*(.+?)\s*$/i;
const SESSION = /^(?:claude|codex)-session(?:-id)?:\s*\S+\s*$/i;
// A whole advertising line, such as "🤖 Generated with [Claude Code](https://…)".
// A sentence that merely mentions a tool is somebody explaining their work.
const FOOTER = new RegExp(`^[^\\p{L}\\p{N}\\n]{0,6}(?:generated|created|made|written) (?:with|by|using) \\[?(?:${PRODUCTS})\\]?(?:\\([^)\\s]*\\))?[\\s.*_]*$`, 'iu');

export function isAutomated({ name, email, login } = {}) {
  const address = (email ?? '').trim().toLowerCase();
  const noreply = address.match(/^(?:\d+\+)?([^@+]+)@users\.noreply\.github\.com$/)?.[1];
  const accounts = [login, noreply].filter(Boolean).map(value => value.toLowerCase());
  return EMAILS.has(address)
    || accounts.some(account => LOGINS.has(account) || account.endsWith('[bot]'))
    || /\[bot\]$/i.test(name?.trim() ?? '')
    || NAMES.test(name?.trim() ?? '');
}

export function isAttributionLine(line) {
  if (SESSION.test(line) || FOOTER.test(line)) return true;
  const value = line.match(TRAILER)?.[1];
  if (!value) return false;
  const person = value.match(/^(.*?)\s*<([^>]*)>$/);
  return isAutomated(person ? { name: person[1], email: person[2] } : { name: value });
}

export function attributionLines(text, { markdown = false } = {}) {
  let fence = null;
  return String(text ?? '').split(/\r?\n/).filter(line => {
    if (markdown) {
      // A PR description may show an example inside a code block.
      const mark = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
      if (mark && !fence) { fence = mark; return false; }
      if (fence) {
        if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
        return false;
      }
    }
    return isAttributionLine(line);
  });
}

export function cleanMessage(text) {
  const lines = text.split('\n');
  const kept = lines.filter(line => !isAttributionLine(line.replace(/\r$/, '')));
  if (kept.length === lines.length) return text;
  return `${kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

// --- Pull requests -------------------------------------------------------

export async function readPr(github, repo, number) {
  const commits = [];
  let cursor = null;
  let snapshot;
  do {
    const data = await github.graphql(`query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
      repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
        state headRefOid body
        commits(first: 100, after: $cursor) {
          totalCount pageInfo { hasNextPage endCursor }
          nodes { commit { oid message authors(first: 100) { nodes { name email user { login } } } } }
        }
      } }
    }`, { ...repo, number, cursor });
    const pr = data.repository?.pullRequest;
    if (!pr || (snapshot && snapshot.headRefOid !== pr.headRefOid)) throw new Error('The PR changed while it was being read.');
    snapshot = pr;
    commits.push(...pr.commits.nodes.map(node => node.commit));
    const next = pr.commits.pageInfo.hasNextPage ? pr.commits.pageInfo.endCursor : null;
    if (pr.commits.pageInfo.hasNextPage && (!next || next === cursor)) throw new Error('Incomplete commit pagination.');
    cursor = next;
    if (!cursor && commits.length !== pr.commits.totalCount) throw new Error('Incomplete commit list.');
  } while (cursor);
  return { state: snapshot.state, head: snapshot.headRefOid, body: snapshot.body ?? '', commits };
}

export function findings({ body, commits }) {
  const result = { body: attributionLines(body, { markdown: true }), commits: [] };
  for (const commit of commits) {
    const lines = attributionLines(commit.message);
    // GitHub lists coauthors here too; those with a line above are already
    // reported, so this adds a commit whose own author is a tool.
    const authors = (commit.authors?.nodes ?? [])
      .filter(actor => isAutomated({ name: actor.name, email: actor.email, login: actor.user?.login }))
      .filter(actor => !lines.some(line => actor.email && line.toLowerCase().includes(actor.email.toLowerCase())))
      .map(actor => `Author: ${actor.name} <${actor.email}>`);
    if (lines.length || authors.length) result.commits.push({ oid: commit.oid, lines: [...lines, ...authors] });
  }
  return result;
}

// Commit and PR text is untrusted: keep it inside inline code, on one line.
const code = value => `\`${String(value).replace(/[`\r\n\u2028\u2029]/g, ' ').replace(/@/g, '@\u200b').trim().slice(0, 160)}\``;

export function commentBody({ repo, author, base, found }) {
  const parts = [COMMENT_MARKER, `Hi @${author}, thanks for the contribution. AI-assisted work is welcome here, but `
    + 'commits on Nodus Imago are credited only to the people responsible for them. This PR credits an AI tool or a bot, '
    + 'so it cannot be merged yet. Nothing has been changed for you.'];
  if (found.commits.length) {
    const listed = found.commits.slice(0, MAX_LISTED).map(commit =>
      `- ${commit.oid.slice(0, 7)}: ${commit.lines.slice(0, 5).map(code).join(', ')}`);
    if (found.commits.length > MAX_LISTED) listed.push(`- and ${found.commits.length - MAX_LISTED} more commits`);
    parts.push(`**Commits to correct**\n\n${listed.join('\n')}`,
      'From your branch, with no uncommitted changes, this removes those lines and changes nothing else in your files:\n\n'
      + `\`\`\`bash\ngit fetch https://github.com/${repo.owner}/${repo.repo}.git ${base}\n`
      + 'git rebase FETCH_HEAD --exec "node scripts/ai-attribution.mjs --amend"\n'
      + 'git push --force-with-lease\n```',
      'If a commit was authored by the tool itself, the same command records you as its author. '
      + 'Real people must stay credited: do not remove a human coauthor.');
  }
  if (found.body.length) {
    parts.push(`**Lines to delete from the PR description**\n\n${found.body.slice(0, 10).map(line => `- ${code(line)}`).join('\n')}`,
      'You can still say in your own words that you used an AI tool.');
  }
  parts.push('This check runs again on its own after you push or edit the description. '
    + 'To avoid it next time, run `npm run hooks:install` once in your clone.');
  return parts.join('\n\n');
}

export const resolvedBody = () => `${COMMENT_MARKER}\n✅ This PR no longer credits an AI tool or a bot. Thank you!`;

export async function syncComment({ github, repo, pr, found }) {
  const comments = await github.paginate(github.rest.issues.listComments, { ...repo, issue_number: pr.number, per_page: 100 });
  const existing = comments.find(comment => comment.user?.type === 'Bot'
    && comment.user.login === 'github-actions[bot]' && comment.body?.startsWith(COMMENT_MARKER));
  const clean = !found.commits.length && !found.body.length;
  if (clean && !existing) return 'none';
  const body = clean ? resolvedBody() : commentBody({ repo, author: pr.user.login, base: pr.base.ref, found });
  if (!existing) {
    await github.rest.issues.createComment({ ...repo, issue_number: pr.number, body });
    return 'created';
  }
  if (existing.body === body) return 'unchanged';
  await github.rest.issues.updateComment({ ...repo, comment_id: existing.id, body });
  return 'updated';
}

export async function run({ github, context, core }) {
  const repo = context.repo;
  const runUrl = `https://github.com/${repo.owner}/${repo.repo}/actions/runs/${context.runId}`;
  const open = await github.paginate(github.rest.pulls.list, { ...repo, state: 'open', per_page: 100 });
  const number = context.payload?.pull_request?.number;
  const target = open.find(pr => pr.number === number);
  if (number && !target) return;
  // A commit status belongs to the SHA, so PRs sharing a head are judged together.
  const heads = new Map();
  for (const pr of target ? open.filter(item => item.head.sha === target.head.sha) : open) {
    if (!heads.has(pr.head.sha)) heads.set(pr.head.sha, []);
    heads.get(pr.head.sha).push(pr);
  }
  const summary = [];
  for (const [sha, prs] of heads) {
    const setStatus = (state, description) => github.rest.repos.createCommitStatus({
      ...repo, sha, context: CONTEXT, state, description, target_url: runUrl,
    });
    try {
      // Withdraw an earlier green result before calling anything that can fail.
      await setStatus('pending', 'Checking who the commits and the description credit.');
      const results = [];
      for (const pr of prs) {
        const details = await readPr(github, repo, pr.number);
        if (details.head !== sha) throw new Error(`PR #${pr.number} changed; its new commit gets its own run.`);
        results.push({ pr, found: findings(details) });
      }
      const failed = results.filter(({ found }) => found.commits.length || found.body.length);
      await setStatus(failed.length ? 'failure' : 'success', failed.length
        ? 'Remove the AI or bot attribution. The comment on the PR explains how.'
        : 'Only people are credited.');
      for (const { pr, found } of results) {
        const comment = pr.draft ? 'skipped (draft)' : await syncComment({ github, repo, pr, found });
        summary.push(`PR #${pr.number}: ${found.commits.length} commits and ${found.body.length} description lines to correct; comment ${comment}.`);
      }
    } catch (error) {
      core.setFailed(`Commit ${sha.slice(0, 7)}: ${error.message}`);
      await setStatus('error', 'The check could not complete. See Details and run it again.').catch(() => {});
    }
  }
  await core.summary.addRaw(summary.join('\n\n') || 'No open pull requests.').write();
}

// --- Local use -----------------------------------------------------------

const git = (args, options) => execFileSync('git', args, { encoding: 'utf8', ...options });

function amendHead() {
  const [name, email] = git(['log', '-1', '--format=%an%n%ae']).split('\n');
  const message = git(['log', '-1', '--format=%B']).trimEnd() + '\n';
  const cleaned = cleanMessage(message);
  const tool = isAutomated({ name, email });
  if (cleaned === message && !tool) return;
  git(['commit', '--amend', '--quiet', '--no-verify', '--allow-empty', '--cleanup=verbatim', '--file=-',
    ...(tool ? ['--reset-author'] : [])], { input: cleaned, stdio: ['pipe', 'inherit', 'inherit'] });
}

function installHook() {
  const source = dirname(fileURLToPath(import.meta.url));
  const hooks = resolve(git(['rev-parse', '--git-path', 'hooks']).trim());
  const hook = join(hooks, 'commit-msg');
  if (existsSync(hook) && !readFileSync(hook, 'utf8').includes(HOOK_MARKER)) {
    throw new Error(`${hook} already exists and was not installed by Nodus Imago. It has been left as it is.`);
  }
  mkdirSync(hooks, { recursive: true });
  // A copy, so the hook also works on branches older than this script.
  copyFileSync(fileURLToPath(import.meta.url), join(hooks, 'ai-attribution.mjs'));
  copyFileSync(join(source, 'git-hooks', 'commit-msg'), hook);
  chmodSync(hook, 0o755);
  console.log(`Installed ${hook}`);
}

function main([command, file]) {
  if (command === '--clean' && file) {
    const message = readFileSync(file, 'utf8');
    const cleaned = cleanMessage(message);
    if (cleaned === message) return;
    writeFileSync(file, cleaned);
    console.error('Removed the AI or bot attribution from the commit message.');
  } else if (command === '--amend') amendHead();
  else if (command === '--install') installHook();
  else throw new Error('Usage: ai-attribution.mjs --clean <message file> | --amend | --install');
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
