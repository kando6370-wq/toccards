import type { Env } from "../env";
import { createPostgresDatabase, type PostgresDatabase } from "../db/postgres-database";
import { createExtensionRateLimiter } from "./extension-rate-limiter";
import { createFilesystemR2Bucket } from "./filesystem-r2";
import { createInMemoryKv } from "./in-memory-kv";
import { createHttpVectorRecognition } from "./vector-recognition";

export type LinuxRuntime = {
  env: Env;
  database: PostgresDatabase;
  hostname: string;
  port: number;
  scheduledTaskIntervalMs: number;
  extensionTrustProxy: boolean;
  playPullSubscription?: string;
};

export function loadLinuxRuntime(source: NodeJS.ProcessEnv = process.env): LinuxRuntime {
  const appEnvironment = optional(source, "APP_ENVIRONMENT") ?? "development";
  if (appEnvironment !== "development") {
    throw new Error("Linux test runtime requires APP_ENVIRONMENT=development");
  }

  const trustProxy = optional(source, "EXTENSION_TRUST_PROXY");
  if (trustProxy && trustProxy !== "true" && trustProxy !== "false") {
    throw new Error("EXTENSION_TRUST_PROXY must be true or false");
  }
  const androidDevelopmentProof = optional(source, "ANDROID_INTEGRITY_ALLOW_DEVELOPMENT");
  if (androidDevelopmentProof && androidDevelopmentProof !== "true" && androidDevelopmentProof !== "false") {
    throw new Error("ANDROID_INTEGRITY_ALLOW_DEVELOPMENT must be true or false");
  }
  const playPullSubscription = optional(source, "GOOGLE_PLAY_PULL_SUBSCRIPTION");
  if (playPullSubscription) {
    const topic = required(source, "GOOGLE_PLAY_TOPIC");
    if (!/^projects\/[\w-]+\/subscriptions\/[\w.~-]+$/.test(playPullSubscription) ||
        !/^projects\/[\w-]+\/topics\/[\w.~-]+$/.test(topic)) {
      throw new Error("Google Play pull requires full subscription and topic resource names");
    }
    for (const name of ["GOOGLE_PLAY_PACKAGE_NAME", "GOOGLE_PLAY_PUBLISHER_EMAIL", "GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY",
      "GOOGLE_PLAY_TOKEN_HASH_KEY", "GOOGLE_PLAY_ENCRYPTION_KEYS"]) required(source, name);
  }
  const requestsPerMinute = positiveInteger(source, "EXTENSION_RECOGNITION_REQUESTS_PER_MINUTE", 60);
  const vectorRecognition = createHttpVectorRecognition(
    required(source, "VECTOR_RECOGNITION_BASE_URL"),
  );
  const database = createPostgresDatabase(required(source, "DATABASE_URL"));
  const objectStoragePath = required(source, "OBJECT_STORAGE_PATH");
  const env: Env = {
    DB: database,
    CACHE_KV: createInMemoryKv(),
    SCAN_IMAGES: createFilesystemR2Bucket(objectStoragePath),
    JWT_SECRET: required(source, "JWT_SECRET"),
    VECTOR_RECOGNITION: vectorRecognition,
    PHASH_RECOGNITION_BASE_URL: required(source, "PHASH_RECOGNITION_BASE_URL"),
    EXTENSION_RECOGNITION_KEY: optional(source, "EXTENSION_RECOGNITION_KEY"),
    EXTENSION_RECOGNITION_RATE_LIMITER: createExtensionRateLimiter(requestsPerMinute),
    ALLOWED_ORIGINS: required(source, "ALLOWED_ORIGINS"),
    APP_ENVIRONMENT: "development",
    GOOGLE_CLIENT_ID: optional(source, "GOOGLE_CLIENT_ID"),
    GOOGLE_ANDROID_SERVER_CLIENT_ID: optional(source, "GOOGLE_ANDROID_SERVER_CLIENT_ID"),
    ANDROID_PLAY_PACKAGE_NAME: optional(source, "ANDROID_PLAY_PACKAGE_NAME"),
    ANDROID_PLAY_CERTIFICATE_SHA256_DIGESTS: optional(source, "ANDROID_PLAY_CERTIFICATE_SHA256_DIGESTS"),
    ANDROID_PLAY_SERVICE_ACCOUNT_EMAIL: optional(source, "ANDROID_PLAY_SERVICE_ACCOUNT_EMAIL"),
    ANDROID_PLAY_SERVICE_ACCOUNT_PRIVATE_KEY: optional(source, "ANDROID_PLAY_SERVICE_ACCOUNT_PRIVATE_KEY"),
    ANDROID_INTEGRITY_ALLOW_DEVELOPMENT: androidDevelopmentProof,
    GOOGLE_PLAY_PACKAGE_NAME: optional(source, "GOOGLE_PLAY_PACKAGE_NAME"),
    GOOGLE_PLAY_PUBLISHER_EMAIL: optional(source, "GOOGLE_PLAY_PUBLISHER_EMAIL"),
    GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY: optional(source, "GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY"),
    GOOGLE_PLAY_TOKEN_HASH_KEY: optional(source, "GOOGLE_PLAY_TOKEN_HASH_KEY"),
    GOOGLE_PLAY_ENCRYPTION_KEYS: optional(source, "GOOGLE_PLAY_ENCRYPTION_KEYS"),
    GOOGLE_PLAY_PUSH_AUDIENCE: optional(source, "GOOGLE_PLAY_PUSH_AUDIENCE"),
    GOOGLE_PLAY_PUSH_EMAIL: optional(source, "GOOGLE_PLAY_PUSH_EMAIL"),
    GOOGLE_PLAY_PUSH_SUBSCRIPTION: optional(source, "GOOGLE_PLAY_PUSH_SUBSCRIPTION"),
    GOOGLE_PLAY_TOPIC: optional(source, "GOOGLE_PLAY_TOPIC"),
    GOOGLE_PLAY_SINGULAR_SDK_FROM: optional(source, "GOOGLE_PLAY_SINGULAR_SDK_FROM"),
    GOOGLE_PLAY_SINGULAR_TEST_FROM: optional(source, "GOOGLE_PLAY_SINGULAR_TEST_FROM"),
    APPLE_CLIENT_ID: optional(source, "APPLE_CLIENT_ID"),
    APPLE_IAP_BUNDLE_ID: optional(source, "APPLE_IAP_BUNDLE_ID"),
    APPLE_IAP_APP_ID: optional(source, "APPLE_IAP_APP_ID"),
    APPLE_APP_ATTEST_APP_ID: optional(source, "APPLE_APP_ATTEST_APP_ID"),
    APPLE_APP_ATTEST_DEVELOPMENT: optional(source, "APPLE_APP_ATTEST_DEVELOPMENT"),
    APPLE_IAP_PRODUCT_IDS: optional(source, "APPLE_IAP_PRODUCT_IDS"),
    APPLE_ROOT_CERTIFICATES_BASE64: optional(source, "APPLE_ROOT_CERTIFICATES_BASE64"),
    APPLE_IAP_ISSUER_ID: optional(source, "APPLE_IAP_ISSUER_ID"),
    APPLE_IAP_KEY_ID: optional(source, "APPLE_IAP_KEY_ID"),
    APPLE_IAP_PRIVATE_KEY: optional(source, "APPLE_IAP_PRIVATE_KEY"),
    APP_STORE_CONNECT_APP_ID: optional(source, "APP_STORE_CONNECT_APP_ID"),
    APP_STORE_CONNECT_SUBSCRIPTION_GROUP_ID: optional(source, "APP_STORE_CONNECT_SUBSCRIPTION_GROUP_ID"),
    APP_STORE_CONNECT_ISSUER_ID: optional(source, "APP_STORE_CONNECT_ISSUER_ID"),
    APP_STORE_CONNECT_KEY_ID: optional(source, "APP_STORE_CONNECT_KEY_ID"),
    APP_STORE_CONNECT_PRIVATE_KEY: optional(source, "APP_STORE_CONNECT_PRIVATE_KEY"),
    SUBSCRIPTION_LIFETIME_PRODUCT_IDS: optional(source, "SUBSCRIPTION_LIFETIME_PRODUCT_IDS"),
    SUBSCRIPTION_DISPLAY_PRODUCT_IDS: optional(source, "SUBSCRIPTION_DISPLAY_PRODUCT_IDS"),
    ZEPTOMAIL_TOKEN: optional(source, "ZEPTOMAIL_TOKEN"),
    ZEPTOMAIL_API_URL: optional(source, "ZEPTOMAIL_API_URL"),
    MAIL_FROM_ADDRESS: optional(source, "MAIL_FROM_ADDRESS"),
    MAIL_FROM_NAME: optional(source, "MAIL_FROM_NAME"),
    MIXPANEL_PROJECT_TOKEN: optional(source, "MIXPANEL_PROJECT_TOKEN"),
    MIXPANEL_API_SECRET: optional(source, "MIXPANEL_API_SECRET"),
    SINGULAR_API_KEY: optional(source, "SINGULAR_API_KEY"),
    SINGULAR_SECRET_KEY: optional(source, "SINGULAR_SECRET_KEY"),
  };

  return {
    env,
    database,
    playPullSubscription,
    extensionTrustProxy: trustProxy === "true",
    hostname: optional(source, "HOST") ?? "0.0.0.0",
    port: positiveInteger(source, "PORT", 3000),
    scheduledTaskIntervalMs:
      positiveInteger(source, "SCHEDULED_TASK_INTERVAL_SECONDS", 300) * 1000,
  };
}

function required(source: NodeJS.ProcessEnv, name: string): string {
  const value = optional(source, name);
  if (!value) throw new Error(`${name} is required for the Linux test runtime`);
  return value;
}

function optional(source: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = source[name]?.trim();
  return value || undefined;
}

function positiveInteger(
  source: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const value = optional(source, name);
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}
