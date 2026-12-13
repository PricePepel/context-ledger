// The tools in the order tools/list shows them, and tools/call with its result-size backstop.
// Card A5: the latent tools are listed only when offer.mjs says they can work.
import { maxResultCharacters, resultSize } from '../paging.mjs';
import { RpcError, ToolError, isObject, text } from './common.mjs';
import { reviewBrief, reviewRecord, reviewResolve } from './code-reviews.mjs';
import { graphDiff } from './diff.mjs';
import { contextFor, graphList, graphPublish, graphRead, graphSchema } from './graphs.mjs';
import { latentRead, latentTeam, latentTransfer } from './latent.mjs';
import { createOffer } from './offer.mjs';
import { roomList, roomOpen, roomRead } from './rooms.mjs';
import { sessionRead, sessionSearch } from './sessions.mjs';

// Rooms are opened and read here; their proposals are settled only by people in the browser.
export const tools = new Map([
  sessionSearch,
  sessionRead,
  graphSchema,
  graphPublish,
  graphRead,
  contextFor,
  roomOpen,
  roomRead,
  latentRead,
  latentTransfer,
  latentTeam,
  graphList,
  roomList,
  graphDiff,
  reviewBrief,
  reviewRecord,
  reviewResolve,
]);

/** Every tool object, the latent ones included: the list when everything is offered. */
export const toolList = [...tools].map(([name, { description, inputSchema }]) => ({ name, description, inputSchema }));

/** The process's offer: the ledger's runtime status and the team flag of this environment. */
export const offer = createOffer();

/** The tool objects tools/list shows now, in toolList's order. */
export async function listTools(current = offer) {
  const names = new Set(await current.offered(toolList.map(tool => tool.name)));
  return toolList.filter(tool => names.has(tool.name));
}

// Options are an object so later cards (A1a: an abort signal) can add to them.
export async function callTool(params, { offer: current = offer } = {}) {
  if (typeof params.name !== 'string') throw new RpcError(-32602, 'tools/call requires a tool name.');
  const tool = tools.get(params.name);
  if (!tool) {
    throw new RpcError(-32602, /^[\w-]{1,64}$/.test(params.name) ? `Unknown tool: ${params.name}.` : 'Unknown tool.');
  }
  // latent_team without its flag says how to turn it on, as a tool result, and calls nothing.
  // Other hidden latent tools still run: the ledger's answer says the runtime is down.
  const refused = current.refusal(params.name);
  if (refused !== undefined) return { content: [text(refused)], isError: true };
  const args = params.arguments ?? {};
  try {
    if (!isObject(args)) throw new ToolError('Tool arguments must be a JSON object.');
    const result = await tool.run(args);
    // Backstop: paging keeps every result under the bound, so this never fires unless
    // there is a bug. An oversized result is withheld rather than cut by the client.
    const size = result.content.reduce((sum, item) => sum + resultSize(item.text), 0);
    if (size > maxResultCharacters) {
      console.error(`context-ledger mcp: ${params.name} result of ${size} characters withheld.`);
      return { content: [text('The result was larger than this server\'s 40,000-character bound and was withheld. ' +
        'This is a Context Ledger bug.')], isError: true };
    }
    return result;
  } catch (error) {
    if (!(error instanceof ToolError)) console.error(`context-ledger mcp: ${params.name} failed:`, error);
    const message = error instanceof ToolError ? error.message : 'Tool call failed.';
    return { content: [text(message)], isError: true };
  }
}
