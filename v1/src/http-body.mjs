// Read a request body into memory, but never more than a fixed limit.
// A body over the limit is counted and thrown away as it arrives (not kept), then the caller gets an error
// with status 413, which every route in this server already turns into a JSON error response.
// The loop keeps reading instead of breaking out: breaking out of `for await (const c of req)` destroys the
// socket, and the 413 answer could not be sent.

export const MAX_JSON_BODY = 32 * 1024 * 1024; // far above any chat, MCP tool call or settings post; it only stops runaway bodies

export function bodyTooLarge(limit = MAX_JSON_BODY) {
  return Object.assign(new Error(`That request is too large: the most Neon takes here is ${Math.round(limit / 1048576)} MB.`), { status: 413 });
}

export async function readBodyBuffer(req, limit = MAX_JSON_BODY) {
  const declared = Number(req.headers?.['content-length'] ?? 0);
  if (declared > limit) {
    req.resume();
    throw bodyTooLarge(limit);
  }
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total <= limit) chunks.push(c);
  }
  if (total > limit) throw bodyTooLarge(limit);
  return Buffer.concat(chunks);
}
