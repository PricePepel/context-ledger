#!/usr/bin/env node
// Card P5c: the one command a package install gives, for `npx` or a global install.
//   context-ledger start          the loopback server (as `npm start`)
//   context-ledger mcp            the stdio MCP adapter (as `node src/mcp.mjs`)
//   context-ledger <anything>     the ledger CLI (as `npm run ledger -- <anything>`)
// Under this command an unset CONTEXT_LEDGER_DB is the per-user database in the home
// folder, so the server, the CLI and the MCP adapter find one database and one token
// file whatever folder each starts in (a package folder under npx is a throwaway cache).
// A checkout's `npm start` and `npm run ledger` keep their own defaults.
import { join } from 'node:path';
import { homeOf } from '../src/install.mjs';
import { hideSqliteNotice } from '../src/quiet.mjs';

if (!process.env.CONTEXT_LEDGER_DB) process.env.CONTEXT_LEDGER_DB = join(homeOf(), '.context-ledger', 'ledger.sqlite');

// Card U9: Node prints its node:sqlite notice above every command. Under the installed
// command that exact notice is not shown; every other warning still is (src/quiet.mjs).
hideSqliteNotice();

const [command, ...rest] = process.argv.slice(2);
if (command === 'start' && rest.length === 0) {
  await import('../src/server.mjs');
} else if (command === 'mcp' && rest.length === 0) {
  await import('../src/mcp.mjs');
} else {
  // The CLI reads its arguments from process.argv, after the script path. The script path
  // stays this file's, so commands that name a fix (card E3, doctor) know this is the
  // installed command (installedCommand in src/welcome.mjs), as the server does.
  await import('../src/cli.mjs');
}
