// Card H20g: the server state that is set only after start-up, once the token file is
// written. Moved from src/server.mjs; importers read the current value through the live
// binding, and only server.mjs sets it.
export let auth;
// The token file's identity, so a latent read refuses it under any name (a hard link).
export let tokenIdentity;
export const refuseFiles = () => (tokenIdentity ? [tokenIdentity] : []);

export function setAuth(value) {
  auth = value;
}

export function setTokenIdentity(value) {
  tokenIdentity = value;
}
