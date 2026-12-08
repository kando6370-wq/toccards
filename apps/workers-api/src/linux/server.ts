import { serve } from "@hono/node-server";

import { app, runScheduledTasks } from "../app";
import { PlayError } from "../google-play/publisher";
import { loadLinuxRuntime } from "./config";
import { pullPlayNotifications } from "./google-play-pull";
import { extensionClientIp } from "./extension-client-ip";
import { BackgroundTaskRegistry } from "./execution-context";

const runtime = loadLinuxRuntime();
const backgroundTasks = new BackgroundTaskRegistry();
let scheduledTask: Promise<void> | null = null;
let shuttingDown = false;

const server = serve(
  {
    fetch: (request, bindings) =>
      app.fetch(request, {
        ...runtime.env,
        EXTENSION_CLIENT_IP: extensionClientIp(
          request, bindings.incoming.socket.remoteAddress, runtime.extensionTrustProxy,
        ),
      }, backgroundTasks.createExecutionContext()),
    hostname: runtime.hostname,
    port: runtime.port,
  },
  ({ address, port }) => {
    console.log(`Linux test API listening on http://${address}:${port}`);
  },
);

const scheduledTimer = setInterval(() => {
  if (scheduledTask) return;
  scheduledTask = runScheduledTasks(runtime.env)
    .catch((error) => {
      console.error("Linux scheduled task failed.", error);
    })
    .finally(() => {
      scheduledTask = null;
    });
}, runtime.scheduledTaskIntervalMs);
scheduledTimer.unref();

let playTimer: ReturnType<typeof setTimeout> | undefined;
let playPull: Promise<void> | undefined;
async function receivePlayNotifications(subscription: string) {
  let delay = 15_000;
  try {
    await pullPlayNotifications(runtime.env, subscription);
  } catch (error) {
    console.error("Google Play pull", error instanceof PlayError ? error.code : "GOOGLE_PLAY_PULL_UNAVAILABLE");
    delay = 60_000;
  }
  if (!shuttingDown) playTimer = setTimeout(() => { playPull = receivePlayNotifications(subscription); }, delay).unref();
}
if (runtime.playPullSubscription) playPull = receivePlayNotifications(runtime.playPullSubscription);

process.once("SIGINT", () => handleSignal("SIGINT"));
process.once("SIGTERM", () => handleSignal("SIGTERM"));

function handleSignal(signal: string): void {
  void shutdown(signal).catch((error) => {
    console.error("Linux test API shutdown failed.", error);
    process.exitCode = 1;
  });
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; shutting down Linux test API.`);
  clearInterval(scheduledTimer);
  clearTimeout(playTimer);
  await closeServer();
  await Promise.all([scheduledTask, playPull]);
  await backgroundTasks.drain();
  await runtime.database.close();
}

async function closeServer(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}
