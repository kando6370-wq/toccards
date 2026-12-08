const APPLE_PATH = "/api/v1/apple/notifications/v2/sandbox";
const PLAY_PATH = "/api/v1/google-play/notifications";
const MAX_BODY_BYTES = 200_000;

export async function handleCallback(request, env, fetcher = fetch, timeoutMs = 10_000) {
  const url = new URL(request.url);
  const isPlay = url.pathname === PLAY_PATH;
  if ((!isPlay && url.pathname !== APPLE_PATH) || url.search) return reply("NOT_FOUND", 404);
  if (request.method !== "POST") return reply("METHOD_NOT_ALLOWED", 405, { Allow: "POST" });

  let origin;
  try {
    origin = new URL(isPlay ? env.GOOGLE_PLAY_CALLBACK_ORIGIN : env.LINUX_CALLBACK_ORIGIN);
    const protocols = isPlay ? ["https:"] : ["http:", "https:"];
    if (!protocols.includes(origin.protocol) || origin.username || origin.password ||
        origin.pathname !== "/" || origin.search || origin.hash) throw new Error("Invalid origin");
  } catch {
    return reply("CALLBACK_ORIGIN_NOT_CONFIGURED", 503);
  }

  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) return reply("PAYLOAD_TOO_LARGE", 413);
  const chunks = [];
  let size = 0;
  const reader = request.body?.getReader();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) {
          await reader.cancel();
          return reply("PAYLOAD_TOO_LARGE", 413);
        }
        chunks.push(value);
      }
    } catch {
      return reply("INVALID_REQUEST", 400);
    } finally {
      reader.releaseLock();
    }
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    const authorization = request.headers.get("Authorization");
    if (isPlay && /^Bearer [^\s,]+$/.test(authorization ?? "")) headers.Authorization = authorization;
    const response = await fetcher(new URL(url.pathname, origin).toString(), {
      method: "POST",
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]),
    });
    // Only the Play inbox returns 204 after persistence. A login page or generic 200 would lose the message.
    if ((response.status >= 300 && response.status < 400) || (isPlay && response.ok && response.status !== 204)) {
      await response.body?.cancel();
      return reply("CALLBACK_UPSTREAM_UNAVAILABLE", 502);
    }
    const responseBody = await response.arrayBuffer();
    return new Response(responseBody.byteLength ? responseBody : null, {
      status: response.status,
      headers: { "Content-Type": response.headers.get("Content-Type") || "application/json", "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Callback upstream request failed", { path: url.pathname, name: error?.name });
    return reply("CALLBACK_UPSTREAM_UNAVAILABLE", 502);
  }
}

function reply(error, status, headers = {}) {
  return Response.json({ error }, { status, headers: { ...headers, "Cache-Control": "no-store" } });
}

export default { fetch: (request, env) => handleCallback(request, env) };
