// Card H20b: helpers the CLI commands share, moved from cli.mjs without changes apart from
// the relative paths of the lazy imports. Command modules import them from here, never
// from cli.mjs, which runs the CLI when it is loaded.
import { constants, lstat, open } from 'node:fs/promises';

const maxGraphPacketBytes = 8 * 1024 * 1024;

/** The bytes of a regular file of at most 8 MiB; `name` starts the error sentences. */
export async function readSmallFile(path, name) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error(`${name} must be a regular file.`);
    if (stat.size > maxGraphPacketBytes) throw new Error(`${name} exceeds 8 MiB.`);

    // Keep the limit if the file grows between stat and read.
    const buffer = Buffer.allocUnsafe(maxGraphPacketBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size > maxGraphPacketBytes) throw new Error(`${name} exceeds 8 MiB.`);
    return buffer.subarray(0, size);
  } catch (error) {
    if (error.code) throw new Error(`Cannot read ${name.toLowerCase()} file.`);
    throw error;
  } finally {
    await file?.close();
  }
}

// Read one session straight from the ledger database, in this process (design ADR-2: one
// core behind CLI, HTTP and MCP). Signing never asks whatever answers on PORT for the
// content it signs.
/**
 * Opens the ledger database read-only, only if it is already at this build's schema. It
 * never creates, migrates or writes the file, and the schema check and every read share
 * the one connection, so a file swapped in afterwards is never read instead (card P3c).
 */
export async function openCurrentStore(databasePath, upgradeHint) {
  try {
    await lstat(databasePath);
  } catch (error) {
    // Never create an empty database just to find no session in it.
    if (error.code === 'ENOENT') throw new Error('No ledger database. Import a session first, or set CONTEXT_LEDGER_DB.');
    throw new Error('Cannot open the ledger database.');
  }
  // Loaded only here: node:sqlite prints an experimental warning when it loads.
  const { openStore } = await import('../store.mjs');
  const { schemaVersion } = await import('../migrate.mjs');
  try {
    return openStore(databasePath, { readOnly: true });
  } catch (error) {
    if (error.code === 'LEDGER_SCHEMA' && error.version > schemaVersion) {
      throw new Error(`This ledger database was written by a newer Context Ledger (schema ${error.version}). ` +
        'Use that version or another CONTEXT_LEDGER_DB.');
    }
    if (error.code === 'LEDGER_SCHEMA') {
      throw new Error('This ledger database has an older schema. Start Context Ledger once with npm start ' +
        `to upgrade it, then ${upgradeHint} again.`);
    }
    throw new Error('Cannot open the ledger database.');
  }
}

export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
