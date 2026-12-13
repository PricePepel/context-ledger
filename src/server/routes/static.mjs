// Card H20g: the fixed static files, open without the token (moved from src/server.mjs).
import { readFile } from 'node:fs/promises';
import { staticFiles, staticFileUrl } from '../../static-files.mjs';
import { sent } from '../http.mjs';

export function staticRoutes() {
  return [
    ...[...staticFiles].map(([path, [file, contentType]]) => ({
      method: 'GET', path, handler: async ({ response }) => {
        const bytes = await readFile(staticFileUrl(file));
        response.writeHead(200, { 'Content-Type': contentType.startsWith('font/') ? contentType : `${contentType}; charset=utf-8` });
        response.end(bytes);
        return sent;
      },
    })),
  ];
}
