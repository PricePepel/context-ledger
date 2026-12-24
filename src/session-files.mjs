// Card E2: where Claude Code and Codex keep their session files on this machine. It reads
// folder entries only (names, sizes and dates) and never opens a session file; the person
// picks one, and only that file is imported (ADR-26). Nothing here runs by itself: only
// `import --list`, `--pick` and `--latest` call it.
import { lstat, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const claudeName = new RegExp(`^(${uuid})\\.jsonl$`, 'iu');
const codexName = new RegExp(`^rollout-.+-(${uuid})\\.jsonl(\\.zst)?$`, 'iu');

/** The session ID's last eight characters: Codex IDs start with the time, so near ones share their first. */
export const shortId = id => id.slice(-8);

/** The folders each agent writes to. An empty variable counts as unset, as in a shell. */
export function sessionFolders(env = process.env, home = homedir()) {
  const claude = env.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(home, '.claude');
  const codex = env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(home, '.codex');
  return { claude: join(claude, 'projects'), codex: [join(codex, 'sessions'), join(codex, 'archived_sessions')] };
}

/**
 * Every session file in those folders, last changed first: { provider, id, project, path,
 * size, modified, compressed }. project is null for Codex, whose names do not hold it.
 * unreadable counts the folders and files that exist but could not be read; a missing
 * folder is an agent that is not used here. Symbolic links are not followed. A compressed
 * file beside its own decompressed one is left out: they are one session.
 */
export async function findSessionFiles({ provider, env, home } = {}) {
  const folders = sessionFolders(env, home);
  const sessions = [];
  let unreadable = 0;
  const entries = async folder => {
    try {
      return await readdir(folder, { withFileTypes: true });
    } catch (error) {
      if (error.code !== 'ENOENT') unreadable += 1;
      return [];
    }
  };
  const subfolders = async (folder, pattern = /./u) => (await entries(folder))
    .filter(entry => entry.isDirectory() && pattern.test(entry.name)).map(entry => entry.name);
  const collect = async (agent, folder, namePattern, project) => {
    await Promise.all((await entries(folder)).map(async entry => {
      const match = entry.isFile() ? namePattern.exec(entry.name) : null;
      if (!match) return;
      const path = join(folder, entry.name);
      try {
        const { size, mtimeMs } = await lstat(path);
        sessions.push({ provider: agent, id: match[1].toLowerCase(), project, path, size, modified: mtimeMs, compressed: match[2] !== undefined });
      } catch (error) {
        // An agent may move or remove a file while the folder is read.
        if (error.code !== 'ENOENT') unreadable += 1;
      }
    }));
  };

  if (provider !== 'codex') {
    const projects = await subfolders(folders.claude);
    await Promise.all(projects.map(project => collect('claude', join(folders.claude, project), claudeName, project)));
  }
  if (provider !== 'claude') {
    const [live, archived] = folders.codex;
    const within = async (parents, pattern) => (await Promise.all(parents
      .map(async parent => (await subfolders(parent, pattern)).map(name => join(parent, name))))).flat();
    const days = await within(await within(await within([live], /^\d{4}$/u), /^\d{2}$/u), /^\d{2}$/u);
    await Promise.all([...days, archived].map(folder => collect('codex', folder, codexName, null)));
  }
  const paths = new Set(sessions.map(session => session.path));
  const kept = sessions.filter(session => !(session.compressed && paths.has(session.path.replace(/\.zst$/iu, ''))));
  // The path settles a tie, so the same files always get the same numbers.
  kept.sort((a, b) => b.modified - a.modified || (a.path < b.path ? -1 : 1));
  return { sessions: kept, unreadable };
}
