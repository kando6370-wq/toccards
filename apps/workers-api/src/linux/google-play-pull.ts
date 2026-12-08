import { googleAccessToken } from "../auth/google-service-account";
import type { Env } from "../env";
import { googlePlayScope } from "../google-play/access";
import { PlayError } from "../google-play/publisher";
import { storePlayNotification } from "../google-play/notifications";
import { isRecord } from "../subscription-config/model";

export async function pullPlayNotifications(env: Env, subscription: string): Promise<void> {
  const scope = googlePlayScope(env), topic = env.GOOGLE_PLAY_TOPIC;
  const email = env.GOOGLE_PLAY_PUBLISHER_EMAIL, key = env.GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY;
  if (env.APP_ENVIRONMENT !== "development" || !scope || !topic || !email || !key) {
    throw new Error("Google Play dev pull is not configured");
  }
  const access = await googleAccessToken(email, key, "https://www.googleapis.com/auth/pubsub", new Date());
  const base = `https://pubsub.googleapis.com/v1/${subscription}`;
  async function post(method: "pull" | "acknowledge", body: object) {
    const response = await fetch(`${base}:${method}`, {
      method: "POST", headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new PlayError(`GOOGLE_PLAY_${method.toUpperCase()}_HTTP_${response.status}`);
    }
    return response;
  }
  const batch: unknown = await (await post("pull", { maxMessages: 20 })).json();
  if (!isRecord(batch) || (batch.receivedMessages !== undefined && !Array.isArray(batch.receivedMessages))) {
    throw new Error("Invalid Google Play pull response");
  }
  const ackIds: string[] = [];
  let failure: string | undefined;
  for (const item of batch.receivedMessages ?? []) {
    try {
      if (isRecord(item) && typeof item.ackId === "string" && item.ackId &&
          await storePlayNotification(env, scope, topic, item.message)) {
        ackIds.push(item.ackId);
      } else {
        failure ??= "GOOGLE_PLAY_PULL_INVALID_MESSAGE";
      }
    } catch {
      failure = "GOOGLE_PLAY_INBOX_WRITE_FAILED";
    }
  }
  // Pub/Sub can redeliver a committed message if the acknowledgment is lost.
  if (ackIds.length) await (await post("acknowledge", { ackIds })).body?.cancel();
  if (failure) throw new PlayError(failure);
}
