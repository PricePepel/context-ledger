// Card H20e: the CLI usage text, moved from cli.mjs without edits. cli.mjs prints it, and
// the commands split out of it throw it for arguments they cannot read.

export const usage = 'Usage: npm run ledger -- search [--provider claude|codex] [--project <slug>] [query]\n' +
  '       npm run ledger -- import --provider claude|codex <file.jsonl>\n' +
  '       npm run ledger -- import --list [--limit <n>] | --pick <n or ID> | --latest [--provider claude|codex]\n' +
  '       npm run ledger -- handoff <session-id> [--sign <new-folder>]\n' +
  '       npm run ledger -- keygen\n' +
  '       npm run ledger -- verify <folder> [--fingerprint <fingerprint>]\n' +
  '       npm run ledger -- reviews verify [--head <hash> | --bundle <folder> [--fingerprint <fingerprint>]]\n' +
  '       npm run ledger -- redact <session-id> [--json | --text]\n' +
  '       npm run ledger -- delete <session-id>\n' +
  '       npm run ledger -- graph publish <packet.json>\n' +
  '       npm run ledger -- graph read <graph-id>\n' +
  '       npm run ledger -- graph export <graph-id> [<graph-id>...]\n' +
  '       npm run ledger -- share <graph-id> --out <new-file> | --relay <relay-url>\n' +
  '       npm run ledger -- receive <parcel-file> | --from <code>\n' +
  '       npm run ledger -- relay serve [--host <address>] [--port <port>]\n' +
  '       npm run ledger -- room push <room-id> --out <new-file> | --relay <relay-url> [--full] [--as <party>]\n' +
  '       npm run ledger -- room pull <update-file> | --from <code> [--as <party>]; room status | forget | renew-origin\n' +
  '       npm run ledger -- artifact add commit|pr|file <repo> <ref> [--project <slug>]\n' +
  '       npm run ledger -- artifact list [--project <slug>] [--limit <n>] [--after <id>]\n' +
  '       npm run ledger -- login\n' +
  '       npm run ledger -- import-t3 <copy-of-statev2.sqlite> [--thread <id>] [--list]\n' +
  '       npm run ledger -- install|uninstall [--agent claude|codex] [--dry-run]\n' +
  '       npm run ledger -- corrections [--project <slug>] [--json] [--effect [--routes <file>]]\n' +
  '       npm run ledger -- corrections [--project <slug>] --draft <kind> --out <new folder>';
