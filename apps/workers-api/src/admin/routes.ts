import { googlePlayReportScope, playAdmin } from "./google-play";
import { PLAY_BILLING_ORDER_SQL, PLAY_ORDER_SKU_SQL } from "./google-play-order-report";
import { googlePlayScope } from "../google-play/access";
import { allowedAppleProductIds } from "../entitlements/apple-product-policy";
import {
  ACCESS_TOKEN_EXPIRES_IN_SECONDS,
  createRefreshToken,
  hashPassword,
  hashRefreshToken,
  refreshTokenExpiresAt,
  verifyPassword,
} from "@kando/auth-core";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { Env } from "../env";
import {
  appleDatabaseEnvironments,
} from "../entitlements/apple-signed-data";
import { getBearerToken, hasSigningSecret } from "../auth/http-auth";
import {
  deletePlatformOwner,
  type DeletablePlatformOwner,
} from "../auth/account";
import { cardImageUrl } from "../card-image-url";
import { createId } from "../id";
import { createSubscriptionConfigAdminRoutes } from "../subscription-config/routes";
import { countryCodeAliases, countryDisplayName } from "./country-name";
import { createXlsx } from "./xlsx";
import {
  appVersionConfigKey,
  appVersionEnvironment,
  isValidAppVersionRule,
  isVersionConfigKey,
  VERSION_CONFIG_UNAVAILABLE,
  type AppVersionEnvironment,
} from "../app-config/app-version-config";

type AdminRole = "super_admin" | "operator";
type AdminStatus = "active" | "disabled";
type FeedbackStatus = "pending" | "processed" | "ignored";
type FeedbackStorageStatus = FeedbackStatus | "open" | "in_progress" | "closed";
type AppVersionPlatform = "iOS" | "Google";
type AppVersionStatus = "enabled" | "disabled";

type AdminPrincipal = {
  admin_id: string;
  email: string;
  role: AdminRole;
  session_id: string;
};

type AdminUserRow = {
  id: string;
  email: string;
  password_hash: string;
  role: string;
  status: AdminStatus;
  created_at: string;
};

type InstallationSummaryRow = {
  grouped_rows: number;
  total_installations: number;
  countries: number;
  platforms: number;
};

type InstallationTrendRow = {
  date: string;
  total: number;
};

type InstallationAnalyticsRow = {
  uid: string;
  date: string;
  country: string;
  platform: string;
  installs: number;
};

type FeedbackTicketRow = {
  id: string;
  uid: string;
  email: string;
  types: string;
  functions: string;
  message: string;
  status: FeedbackStorageStatus;
  created_at: string;
  updated_at: string;
};

type ScanRecordRow = {
  id: string;
  environment: "development" | "production";
  owner_type: string;
  owner_id: string;
  image_url: string | null;
  filename: string;
  platform: string;
  app_version: string;
  device_model: string | null;
  os_version: string | null;
  recognition_status: string;
  user_confirmation_status: string;
  modified_result: number;
  system_result: string;
  user_result: string;
  candidates: string;
  created_at: string;
};

type ScanListRow = Pick<ScanRecordRow,
  "id" | "environment" | "owner_id" | "image_url" | "platform" | "app_version"
  | "recognition_status" | "user_confirmation_status" | "modified_result" | "created_at">;

type AppConfigRow = {
  key: string;
  value: string;
  updated_by: string | null;
  updated_at: string;
};

type AppVersionRecord = {
  platform: AppVersionPlatform;
  min_supported_version: string;
  recommended_version: string;
  force_update: boolean;
  store_url: string;
  status: AppVersionStatus;
  updated_at: string;
};

type SessionRow = {
  id: string;
  owner_type: string;
  owner_id: string;
  expires_at: string;
  revoked_at: string | null;
};

type AdminJwtPayload = {
  token_type: "admin";
  admin_id: string;
  role: AdminRole;
  session_id: string;
  iat: number;
  exp: number;
};

export type AdminBindings = { Bindings: Env; Variables: { admin: AdminPrincipal } };
type AdminContext = Context<AdminBindings>;

const EMAIL_MAX_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_ROLES = new Set<AdminRole>(["super_admin", "operator"]);
const VALID_ADMIN_STATUSES = new Set<AdminStatus>(["active", "disabled"]);
const VALID_FEEDBACK_STATUSES = new Set<FeedbackStatus>(["pending", "processed", "ignored"]);
const LEGACY_FEEDBACK_STATUS_MAP: Record<string, FeedbackStatus> = {
  open: "pending",
  in_progress: "pending",
  closed: "processed",
};
const VALID_APP_VERSION_STATUSES = new Set<AppVersionStatus>(["enabled", "disabled"]);
const VALID_APP_ENVIRONMENTS = new Set(["development", "production"]);
const APP_VERSION_PLATFORMS: AppVersionPlatform[] = ["iOS", "Google"];
const DUMMY_PASSWORD_HASH =
  "pbkdf2-sha256$v1$100000$AAECAwQFBgcICQoLDA0ODw$n9d-PfgjYCpuBQORe6IZg6Op-rlL_-TOqIyWwG54xHI";

const UNAUTHORIZED_RESPONSE = {
  success: false,
  error: { code: "UNAUTHORIZED", message: "Unauthorized." },
} as const;

const FORBIDDEN_RESPONSE = {
  success: false,
  error: { code: "FORBIDDEN", message: "Forbidden." },
} as const;

const INTERNAL_ERROR_RESPONSE = {
  success: false,
  error: {
    code: "INTERNAL_ERROR",
    message: "Something went wrong. Please try again.",
  },
} as const;

const NOT_FOUND_RESPONSE = {
  success: false,
  error: { code: "NOT_FOUND", message: "Not found." },
} as const;

const VALIDATION_ERROR_RESPONSE = {
  success: false,
  error: { code: "VALIDATION_ERROR", message: "Invalid request." },
} as const;

const BILLING_LINKED_UIDS_SQL = `SELECT c.original_owner_id AS owner_id
    WHERE NULLIF(c.original_owner_id, '') IS NOT NULL
  UNION SELECT linked_session.owner_id
    FROM billing_session_entitlement_grant linked_grant
    JOIN session linked_session ON linked_session.id = linked_grant.session_id
    WHERE linked_grant.purchase_chain_id = c.id`;
const BILLING_UID_SQL = `(SELECT string_agg(owner_id, ',') FROM (${BILLING_LINKED_UIDS_SQL}) AS linked_owners)`;
const BILLING_INSTALL_TIME_SQL = `(SELECT MIN(installation.first_seen_at)
  FROM app_installation installation
  WHERE installation.uid IN (${BILLING_LINKED_UIDS_SQL}))`;
const BILLING_ORDER_TIME_SQL = `CASE WHEN t.business_status = 'refunded'
  THEN COALESCE(t.refund_completed_at, t.purchase_at) ELSE t.purchase_at END`;
const BILLING_TRANSACTION_FROM_SQL = `FROM billing_transaction t
  JOIN billing_purchase_chain c ON c.id = t.purchase_chain_id`;
const BILLING_TRANSACTION_SELECT_SQL = `SELECT t.id, ${BILLING_UID_SQL} AS uid,
  c.original_transaction_id, t.transaction_id AS order_id,
  t.storefront_country_code AS country, t.storefront_country_code AS country_code,
  ${BILLING_INSTALL_TIME_SQL} AS install_time, ${BILLING_ORDER_TIME_SQL} AS order_time,
  t.product_id AS sku, t.business_status AS order_status, c.status AS subscription_status,
  t.auto_renew_snapshot AS auto_renew, t.environment, t.amount_micros, t.currency, t.amount_usd_micros,
  t.charge_count, t.refund_completed_at,
  (SELECT n.notification_type FROM apple_server_notification n
    WHERE n.notification_uuid = t.source_notification_uuid LIMIT 1) AS notification_type,
  (SELECT n.subtype FROM apple_server_notification n
    WHERE n.notification_uuid = t.source_notification_uuid LIMIT 1) AS notification_subtype`;

const SELECT_ADMIN_BY_EMAIL_SQL = `
  SELECT id, email, password_hash, role, status, created_at
  FROM admin_user
  WHERE email = ?
  LIMIT 1
`;

const SELECT_ADMIN_BY_ID_SQL = `
  SELECT id, email, password_hash, role, status, created_at
  FROM admin_user
  WHERE id = ?
  LIMIT 1
`;

const ADMIN_PERMISSIONS_FILTER_SQL = `
  FROM admin_user
  WHERE (CAST(? AS text) IS NULL OR lower(email) LIKE '%' || ? || '%')
    AND (CAST(? AS text) IS NULL OR status = ?)
`;
const SELECT_ADMIN_PERMISSIONS_SQL = `
  SELECT id, email, password_hash, role, status, created_at
  ${ADMIN_PERMISSIONS_FILTER_SQL}
  ORDER BY created_at DESC, id ASC
  LIMIT ? OFFSET ?
`;
const COUNT_ADMIN_PERMISSIONS_SQL = `SELECT COUNT(*) AS total ${ADMIN_PERMISSIONS_FILTER_SQL}`;

const INSERT_ADMIN_PERMISSION_SQL = `
  INSERT INTO admin_user (id, email, password_hash, role, status, created_at)
  VALUES (?, ?, ?, ?, ?, ?)
`;

const UPDATE_ADMIN_PERMISSION_SQL = `
  UPDATE admin_user SET role = ?, status = ?
  WHERE id = ?
`;

const INSERT_ADMIN_SESSION_SQL = `
  INSERT INTO session
    (id, owner_type, owner_id, refresh_token, expires_at, created_at, revoked_at)
  VALUES (?, ?, ?, ?, ?, ?, NULL)
`;

const SELECT_SESSION_BY_REFRESH_TOKEN_SQL = `
  SELECT id, owner_type, owner_id, expires_at, revoked_at
  FROM session
  WHERE refresh_token = ?
  LIMIT 1
`;

const SELECT_SESSION_BY_ID_SQL = `
  SELECT id, owner_type, owner_id, expires_at, revoked_at
  FROM session
  WHERE id = ?
  LIMIT 1
`;

const REVOKE_SESSION_SQL = `
  UPDATE session SET revoked_at = ?
  WHERE id = ? AND revoked_at IS NULL
`;

const ADMIN_USERS_FILTERED_SQL = `
  WITH accounts AS (
    SELECT 'user' AS account_type, pa.id, pa.user_id, u.email, NULL AS device_id,
      pa.created_at, pa.status, u.status AS base_user_status,
      COALESCE((
        SELECT ai.provider FROM auth_identity ai WHERE ai.user_id = pa.user_id
        ORDER BY CASE ai.provider WHEN 'google' THEN 1 WHEN 'apple' THEN 2 ELSE 3 END, ai.id ASC LIMIT 1
      ), 'email') AS identity,
      pa.platform,
      COALESCE((
        SELECT install.country_code FROM app_installation install
        WHERE install.uid = pa.id
          AND NULLIF(TRIM(install.country_code), '') IS NOT NULL
        ORDER BY install.last_seen_at DESC, install.first_seen_at DESC, install.installation_id ASC LIMIT 1
      ), 'Unknown') AS country
    FROM platform_account pa
    INNER JOIN "user" u ON u.id = pa.user_id
    UNION ALL
    SELECT 'anonymous', a.id, NULL, NULL, a.device_id, a.created_at,
      CASE WHEN a.upgraded_user_id IS NULL THEN 'guest' ELSE 'upgraded' END,
      NULL,
      'anonymous',
      a.platform,
      COALESCE((
        SELECT install.country_code FROM app_installation install
        WHERE install.uid = a.id
          AND NULLIF(TRIM(install.country_code), '') IS NOT NULL
        ORDER BY install.last_seen_at DESC, install.first_seen_at DESC, install.installation_id ASC LIMIT 1
      ), 'Unknown')
    FROM anonymous_account a
  )
  SELECT * FROM accounts
  WHERE (CAST(? AS text) IS NULL OR account_type = ?)
    AND (CAST(? AS text) IS NULL OR lower(id) LIKE '%' || ? || '%'
      OR lower(COALESCE(user_id, '')) LIKE '%' || ? || '%'
      OR lower(COALESCE(email, device_id, '')) LIKE '%' || ? || '%')
    AND (CAST(? AS text) IS NULL OR identity = ?)
    AND (CAST(? AS text) IS NULL OR lower(platform) = ?)
    AND (CAST(? AS text) IS NULL OR created_at >= ?)
    AND (CAST(? AS text) IS NULL OR created_at <= ?)
`;

const SELECT_ADMIN_USERS_SQL = `${ADMIN_USERS_FILTERED_SQL}
  ORDER BY created_at DESC, account_type ASC, id ASC
  LIMIT ? OFFSET ?
`;

const COUNT_ADMIN_USERS_SQL = `SELECT COUNT(*) AS total FROM (${ADMIN_USERS_FILTERED_SQL})`;

const INSTALLATION_FILTER_SQL = `
  FROM app_installation
  WHERE (CAST(? AS text) IS NULL OR substr(first_seen_at, 1, 10) >= ?)
    AND (CAST(? AS text) IS NULL OR substr(first_seen_at, 1, 10) <= ?)
    AND (CAST(? AS text) IS NULL OR lower(COALESCE(NULLIF(platform, ''), 'Unknown')) = ?)
    AND (CAST(? AS text) IS NULL OR lower(COALESCE(NULLIF(country_code, ''), 'Unknown')) = ?)
`;

const SELECT_INSTALLATION_SUMMARY_SQL = `
  SELECT COUNT(*) AS total_installations,
    COUNT(DISTINCT (uid, substr(first_seen_at, 1, 10),
      COALESCE(NULLIF(country_code, ''), 'Unknown'), COALESCE(NULLIF(platform, ''), 'Unknown'))) AS grouped_rows,
    COUNT(DISTINCT COALESCE(NULLIF(country_code, ''), 'Unknown')) AS countries,
    COUNT(DISTINCT COALESCE(NULLIF(platform, ''), 'Unknown')) AS platforms
  ${INSTALLATION_FILTER_SQL}
`;

const SELECT_INSTALLATION_TREND_SQL = `
  SELECT substr(first_seen_at, 1, 10) AS date, COUNT(*) AS total
  ${INSTALLATION_FILTER_SQL}
  GROUP BY substr(first_seen_at, 1, 10)
  ORDER BY date ASC
`;

const SELECT_INSTALLATION_ROWS_SQL = `
  SELECT uid, substr(first_seen_at, 1, 10) AS date,
    COALESCE(NULLIF(country_code, ''), 'Unknown') AS country,
    COALESCE(NULLIF(platform, ''), 'Unknown') AS platform,
    COUNT(*) AS installs
  ${INSTALLATION_FILTER_SQL}
  GROUP BY uid, substr(first_seen_at, 1, 10),
    COALESCE(NULLIF(country_code, ''), 'Unknown'),
    COALESCE(NULLIF(platform, ''), 'Unknown')
  ORDER BY date DESC, uid ASC, country ASC, platform ASC
  LIMIT ? OFFSET ?
`;

const SELECT_USER_DETAIL_SQL = `
  SELECT pa.id, pa.user_id, pa.platform, pa.status, pa.created_at, pa.updated_at,
    pa.deleted_at, u.email, u.display_name, u.status AS base_user_status,
    u.deleted_at AS base_user_deleted_at
  FROM platform_account pa
  INNER JOIN "user" u ON u.id = pa.user_id
  WHERE pa.id = ?
  LIMIT 1
`;

const SELECT_ANONYMOUS_DETAIL_SQL = `
  SELECT id, device_id, platform, status, created_at, deleted_at, upgraded_user_id
  FROM anonymous_account
  WHERE id = ?
  LIMIT 1
`;

const DISABLE_USER_SQL = `
  UPDATE platform_account SET status = 'disabled', updated_at = ?
  WHERE id = ? AND status = 'active'
`;

const REVOKE_PLATFORM_SESSIONS_SQL = `
  UPDATE session SET revoked_at = ?
  WHERE owner_type = 'user' AND owner_id = ? AND revoked_at IS NULL
`;

const FEEDBACK_FILTER_SQL = `
  FROM feedback_ticket
  WHERE (CAST(? AS text) IS NULL OR uid = ?)
    AND (CAST(? AS text) IS NULL OR
      CASE WHEN types IS JSON ARRAY THEN types::jsonb @> CAST(? AS jsonb)
           ELSE FALSE END)
    AND (CAST(? AS text) IS NULL OR
      CASE WHEN status IN ('processed', 'closed') THEN 'processed'
           WHEN status = 'ignored' THEN 'ignored'
           ELSE 'pending' END = ?)
    AND (CAST(? AS text) IS NULL OR created_at >= ?)
    AND (CAST(? AS text) IS NULL OR created_at <= ?)
`;

const SELECT_FEEDBACKS_SQL = `
  SELECT id, uid, email, types, functions, message, status, created_at, updated_at
  ${FEEDBACK_FILTER_SQL}
  ORDER BY created_at DESC, id ASC
  LIMIT ? OFFSET ?
`;

const COUNT_FEEDBACKS_SQL = `SELECT COUNT(*) AS total ${FEEDBACK_FILTER_SQL}`;

const SELECT_FEEDBACK_BY_ID_SQL = `
  SELECT id, uid, email, types, functions, message, status, created_at, updated_at
  FROM feedback_ticket
  WHERE id = ?
  LIMIT 1
`;

const UPDATE_FEEDBACK_STATUS_SQL = `
  UPDATE feedback_ticket SET status = ?, updated_at = ?
  WHERE id = ?
`;

const SELECT_APP_CONFIG_SQL = `
  SELECT key, value, updated_by, updated_at
  FROM app_config
  ORDER BY key ASC
`;

// Hyperdrive does not cache queries containing PostgreSQL STABLE time functions.
const SELECT_APP_VERSION_CONFIG_SQL = `
  SELECT key, value, updated_by, updated_at, CURRENT_TIMESTAMP AS fetched_at
  FROM app_config
  ORDER BY key ASC
`;

const SCAN_CARD_TYPE_FILTER_SQL = "AND system_result::jsonb -> 'card_type' = to_jsonb(CAST(? AS integer))";

const SELECT_SCAN_RECORDS_SQL = (cardType: string | null) => `
  SELECT id, environment, owner_id, image_url, platform, app_version,
    recognition_status, user_confirmation_status, modified_result, created_at
  FROM scan_record
  WHERE (CAST(? AS text) IS NULL OR lower(owner_id) LIKE '%' || ? || '%')
    AND (CAST(? AS text) IS NULL OR lower(platform) = ?)
    AND (CAST(? AS text) IS NULL OR lower(app_version) = ?)
    AND (CAST(? AS text) IS NULL OR environment = ?)
    AND (CAST(? AS text) IS NULL OR recognition_status = ?)
    AND (CAST(? AS text) IS NULL OR user_confirmation_status = ?)
    AND (CAST(? AS integer) IS NULL OR modified_result = ?)
    AND (CAST(? AS text) IS NULL OR created_at >= ?)
    AND (CAST(? AS text) IS NULL OR created_at <= ?)
    ${cardType === null ? "" : SCAN_CARD_TYPE_FILTER_SQL}
  ORDER BY created_at DESC, id ASC
  LIMIT ? OFFSET ?
`;

const COUNT_SCAN_RECORDS_SQL = (cardType: string | null) => `
  SELECT COUNT(*) AS total
  FROM scan_record
  WHERE (CAST(? AS text) IS NULL OR lower(owner_id) LIKE '%' || ? || '%')
    AND (CAST(? AS text) IS NULL OR lower(platform) = ?)
    AND (CAST(? AS text) IS NULL OR lower(app_version) = ?)
    AND (CAST(? AS text) IS NULL OR environment = ?)
    AND (CAST(? AS text) IS NULL OR recognition_status = ?)
    AND (CAST(? AS text) IS NULL OR user_confirmation_status = ?)
    AND (CAST(? AS integer) IS NULL OR modified_result = ?)
    AND (CAST(? AS text) IS NULL OR created_at >= ?)
    AND (CAST(? AS text) IS NULL OR created_at <= ?)
    ${cardType === null ? "" : SCAN_CARD_TYPE_FILTER_SQL}
`;

const SELECT_SCAN_RECORD_BY_ID_SQL = `
  SELECT id, environment, owner_type, owner_id, image_url, filename, platform, app_version,
    device_model, os_version, recognition_status, user_confirmation_status,
    modified_result, system_result, user_result, candidates, created_at
  FROM scan_record
  WHERE id = ?
  LIMIT 1
`;

const SELECT_SCAN_IMAGE_BY_ID_SQL = `
  SELECT image_url
  FROM scan_record
  WHERE id = ?
  LIMIT 1
`;

const UPSERT_APP_CONFIG_SQL = `
  INSERT INTO app_config (key, value, updated_by, updated_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET
    value = excluded.value,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at
`;

const SELECT_CARD_OVERRIDES_SQL = `
  SELECT id, card_ref, override_fields, image_url, is_missing_card, updated_by, updated_at
  FROM card_override
  WHERE (CAST(? AS integer) IS NULL OR is_missing_card = ?)
    AND (CAST(? AS text) IS NULL OR lower(card_ref) LIKE '%' || ? || '%')
  ORDER BY updated_at DESC, id ASC
  LIMIT ? OFFSET ?
`;

const SELECT_CARD_OVERRIDE_BY_ID_SQL = `
  SELECT id, card_ref, override_fields, image_url, is_missing_card, updated_by, updated_at
  FROM card_override
  WHERE id = ?
  LIMIT 1
`;

const SELECT_CARD_OVERRIDE_BY_REF_SQL = `
  SELECT id, card_ref, override_fields, image_url, is_missing_card, updated_by, updated_at
  FROM card_override
  WHERE card_ref = ?
  LIMIT 1
`;

const INSERT_CARD_OVERRIDE_SQL = `
  INSERT INTO card_override
    (id, card_ref, override_fields, image_url, is_missing_card, updated_by, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`;

const UPSERT_CARD_OVERRIDE_IMAGE_SQL = `
  INSERT INTO card_override
    (id, card_ref, override_fields, image_url, is_missing_card, updated_by, updated_at)
  VALUES (?, ?, NULL, ?, 0, ?, ?)
  ON CONFLICT(card_ref) DO UPDATE SET
    image_url = excluded.image_url,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at
`;

const UPDATE_CARD_OVERRIDE_SQL = `
  UPDATE card_override SET
    override_fields = ?,
    image_url = ?,
    is_missing_card = ?,
    updated_by = ?,
    updated_at = ?
  WHERE id = ?
`;

const DELETE_CARD_OVERRIDE_SQL = `
  DELETE FROM card_override
  WHERE id = ?
`;

export const adminRoutes = new Hono<AdminBindings>();

adminRoutes.post("/auth/login", async (c) => {
  const input = await readJsonObject(c.req);
  const email = normalizeEmail(input.email);
  const password = typeof input.password === "string" ? input.password : null;

  if (!email || !isValidEmail(email) || !password) {
    return c.json({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Incorrect email or password.",
      },
    }, 422);
  }

  if (!hasSigningSecret(c.env.JWT_SECRET)) {
    return c.json(INTERNAL_ERROR_RESPONSE, 500);
  }

  const admin = await c.env.DB.prepare(SELECT_ADMIN_BY_EMAIL_SQL)
    .bind(email)
    .first<AdminUserRow>();
  const passwordMatches = await verifyPassword(
    password,
    admin?.password_hash ?? DUMMY_PASSWORD_HASH,
  );

  if (!admin || !passwordMatches || !isAdminRole(admin.role)) {
    return c.json({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Incorrect email or password.",
      },
    }, 422);
  }

  if (admin.status === "disabled") {
    return c.json({
      success: false,
      error: {
        code: "FORBIDDEN",
        message: "Your account has been disabled.",
      },
    }, 403);
  }

  const now = new Date();
  const createdAt = now.toISOString();
  const sessionId = createId();
  const refreshToken = createRefreshToken();
  const hashedRefreshToken = await hashRefreshToken(refreshToken);

  await c.env.DB.prepare(INSERT_ADMIN_SESSION_SQL)
    .bind(
      sessionId,
      "admin",
      admin.id,
      hashedRefreshToken,
      refreshTokenExpiresAt(now),
      createdAt,
    )
    .run();

  const accessToken = await signAdminAccessToken(
    {
      admin_id: admin.id,
      role: admin.role,
      session_id: sessionId,
    },
    c.env.JWT_SECRET,
    now,
  );

  return c.json({
    success: true,
    data: {
      admin_id: admin.id,
      email: admin.email,
      role: admin.role,
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: ACCESS_TOKEN_EXPIRES_IN_SECONDS,
    },
  });
});

adminRoutes.post("/auth/refresh", async (c) => {
  const refreshToken = await readRefreshToken(c.req);
  if (!refreshToken) return c.json(UNAUTHORIZED_RESPONSE, 401);
  if (!hasSigningSecret(c.env.JWT_SECRET)) {
    return c.json(INTERNAL_ERROR_RESPONSE, 500);
  }

  const session = await findLiveAdminSessionByRefreshToken(
    c.env.DB,
    refreshToken,
    new Date(),
  );
  if (!session) return c.json(UNAUTHORIZED_RESPONSE, 401);

  const admin = await findActiveAdmin(c.env.DB, session.owner_id);
  if (!admin) return c.json(FORBIDDEN_RESPONSE, 403);

  const accessToken = await signAdminAccessToken(
    {
      admin_id: admin.id,
      role: admin.role,
      session_id: session.id,
    },
    c.env.JWT_SECRET,
  );

  return c.json({
    success: true,
    data: {
      access_token: accessToken,
      expires_in: ACCESS_TOKEN_EXPIRES_IN_SECONDS,
    },
  });
});

adminRoutes.use("*", requireAdmin);
adminRoutes.route("/google-play/display", createSubscriptionConfigAdminRoutes({ googlePlay: true }));
adminRoutes.route("/google-play", playAdmin);
adminRoutes.route("/", createSubscriptionConfigAdminRoutes());

adminRoutes.post("/auth/logout", async (c) => {
  const refreshToken = await readRefreshToken(c.req);
  if (!refreshToken) return c.json(VALIDATION_ERROR_RESPONSE, 422);

  const admin = c.get("admin");
  const session = await findLiveAdminSessionByRefreshToken(
    c.env.DB,
    refreshToken,
    new Date(),
  );

  if (
    !session ||
    session.id !== admin.session_id ||
    session.owner_id !== admin.admin_id
  ) {
    return c.json(UNAUTHORIZED_RESPONSE, 401);
  }

  await c.env.DB.prepare(REVOKE_SESSION_SQL)
    .bind(new Date().toISOString(), session.id)
    .run();

  return c.json({ success: true, data: {} });
});

adminRoutes.get("/analytics/installations/options", async (c) => {
  const environment = normalizeQuery(c.req.query("environment"));
  if (environment && environment !== (c.env.APP_ENVIRONMENT ?? "production")) {
    return c.json({ success: true, data: { countries: [] } });
  }
  const dateFrom = readDateOnly(c.req.query("date_from"));
  const dateTo = readDateOnly(c.req.query("date_to"));
  const platform = normalizeQuery(c.req.query("platform"));
  const { results } = await c.env.DB.prepare(
    `SELECT DISTINCT COALESCE(NULLIF(country_code, ''), 'Unknown') AS country
     ${INSTALLATION_FILTER_SQL} ORDER BY country`,
  ).bind(dateFrom, dateFrom, dateTo, dateTo, platform, platform, null, null).all<{ country: string }>();
  return c.json({ success: true, data: { countries: results.map((row) => row.country) } });
});

adminRoutes.get("/analytics/installations", async (c) => {
  const page = readPositiveInt(c.req.query("page"), 1);
  const pageSize = Math.min(readPositiveInt(c.req.query("page_size"), 20), 100);
  const dateFrom = readDateOnly(c.req.query("date_from"));
  const dateTo = readDateOnly(c.req.query("date_to"));
  const platform = normalizeQuery(c.req.query("platform"));
  const country = normalizeQuery(c.req.query("country"));
  const environment = normalizeQuery(c.req.query("environment"));
  const offset = (page - 1) * pageSize;
  const currentEnvironment = c.env.APP_ENVIRONMENT ?? "production";

  if (environment && environment !== currentEnvironment) {
    return c.json({
      success: true,
      data: {
        total: 0,
        summary: { total_installations: 0, countries: 0, platforms: 0 },
        trend: buildInstallationTrend([], dateFrom, dateTo),
        rows: [],
        page,
        page_size: pageSize,
      },
    });
  }

  const filterBindings = [
    dateFrom, dateFrom,
    dateTo, dateTo,
    platform, platform,
    country, country,
  ];
  const [summaryResult, trendResult, rowsResult] = await c.env.DB.batch([
    c.env.DB.prepare(SELECT_INSTALLATION_SUMMARY_SQL).bind(...filterBindings),
    c.env.DB.prepare(SELECT_INSTALLATION_TREND_SQL).bind(...filterBindings),
    c.env.DB.prepare(SELECT_INSTALLATION_ROWS_SQL).bind(
      ...filterBindings,
      pageSize,
      offset,
    ),
  ]);
  const summary = summaryResult?.results?.[0] as InstallationSummaryRow | undefined;
  const trendRows = (trendResult?.results ?? []) as InstallationTrendRow[];
  const rows = (rowsResult?.results ?? []) as InstallationAnalyticsRow[];

  return c.json({
    success: true,
    data: {
      total: Number(summary?.grouped_rows ?? 0),
      summary: {
        total_installations: Number(summary?.total_installations ?? 0),
        countries: Number(summary?.countries ?? 0),
        platforms: Number(summary?.platforms ?? 0),
      },
      trend: buildInstallationTrend(trendRows, dateFrom, dateTo),
      rows: rows.map((row) => ({ ...row, environment: currentEnvironment })),
      page,
      page_size: pageSize,
    },
  });
});

adminRoutes.get("/billing/transactions/options", async (c) => {
  const scope = await appleBillingAdminScope(c.env);
  if (!scope) return c.json(INTERNAL_ERROR_RESPONSE, 500);
  const [countries, skus] = await Promise.all([
    bindAdminQuery(c.env.DB, `SELECT DISTINCT storefront_country_code AS value FROM billing_transaction
      WHERE source_notification_uuid IS NOT NULL
        AND ${scope.sql}
        AND NULLIF(TRIM(storefront_country_code), '') IS NOT NULL ORDER BY value`, scope.bindings).all<{ value: string }>(),
    bindAdminQuery(c.env.DB, `SELECT DISTINCT product_id AS value FROM billing_transaction
      WHERE source_notification_uuid IS NOT NULL
        AND ${scope.sql}
        AND NULLIF(TRIM(product_id), '') IS NOT NULL ORDER BY value`, scope.bindings).all<{ value: string }>(),
  ]);
  return c.json({ success: true, data: {
    countries: (countries.results ?? []).map((row) => row.value),
    skus: (skus.results ?? []).map((row) => row.value),
  } });
});

adminRoutes.get("/billing/transactions/export", async (c) => {
  const scope = await appleBillingAdminScope(c.env, "t");
  if (!scope) return c.json(INTERNAL_ERROR_RESPONSE, 500);
  const query = billingTransactionQuery((name) => c.req.query(name), scope);
  if (query.error) return c.json(VALIDATION_ERROR_RESPONSE, 422);
  const total = await bindAdminQuery(c.env.DB,
    `SELECT COUNT(*) AS total ${BILLING_TRANSACTION_FROM_SQL} ${query.where}`, query.bindings)
    .first<{ total: number }>();
  if ((total?.total ?? 0) === 0) return c.json(NOT_FOUND_RESPONSE, 404);
  if ((total?.total ?? 0) > 10_000) {
    return c.json({ success: false, error: { code: "EXPORT_LIMIT_EXCEEDED", message: "Export is limited to 10,000 rows." } }, 422);
  }
  const rows = await bindAdminQuery(c.env.DB,
    `${BILLING_TRANSACTION_SELECT_SQL} ${BILLING_TRANSACTION_FROM_SQL} ${query.where}
      ORDER BY order_time DESC, t.created_at DESC, t.id ASC`, query.bindings).all<Record<string, unknown>>();
  const headers = ["UID", "原始交易 ID", "订单 ID", "国家/地区", "国家/地区代码", "安装时间（UTC+0）",
    "订单时间（UTC+0）", "SKU", "订单状态", "当前订阅状态", "自动续订", "环境", "原始金额数值",
    "原始币种", "金额（USD）", "扣款次数", "退款完成时间", "Apple 主通知类型", "Apple 子通知类型"];
  const workbook = createXlsx(headers, (rows.results ?? []).map((row) => [
    row.uid, row.original_transaction_id, row.order_id, countryDisplayName(row.country_code), row.country_code,
    row.install_time, row.order_time, row.sku, row.order_status, row.subscription_status,
    row.auto_renew, row.environment, microsToDecimal(row.amount_micros), row.currency,
    microsToDecimal(row.amount_usd_micros), row.charge_count, row.refund_completed_at,
    row.notification_type, row.notification_subtype,
  ]));
  return new Response(workbook, { headers: {
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="billing-orders-${new Date().toISOString().slice(0, 10)}.xlsx"`,
  } });
});

adminRoutes.get("/billing/transactions", async (c) => {
  const page = readPositiveInt(c.req.query("page"), 1);
  const pageSize = Math.min(readPositiveInt(c.req.query("page_size"), 20), 100);
  const scope = await appleBillingAdminScope(c.env, "t");
  if (!scope) return c.json(INTERNAL_ERROR_RESPONSE, 500);
  const query = billingTransactionQuery((name) => c.req.query(name), scope);
  if (query.error) return c.json(VALIDATION_ERROR_RESPONSE, 422);
  const rows = await bindAdminQuery(c.env.DB,
    `${BILLING_TRANSACTION_SELECT_SQL} ${BILLING_TRANSACTION_FROM_SQL} ${query.where}
      ORDER BY order_time DESC, t.created_at DESC, t.id ASC LIMIT ? OFFSET ?`,
    [...query.bindings, pageSize, (page - 1) * pageSize]).all();
  const totals = await bindAdminQuery(c.env.DB,
    `SELECT COUNT(*) AS total,
      CAST(SUM(t.amount_usd_micros) FILTER (WHERE t.business_status IS DISTINCT FROM 'refunded') AS bigint) AS amount_usd_micros,
      CAST(SUM(t.amount_usd_micros) FILTER (WHERE t.business_status = 'refunded') AS bigint) AS refunded_amount_usd_micros,
      COUNT(*) FILTER (WHERE t.business_status IS DISTINCT FROM 'refunded' AND t.amount_usd_micros IS NULL) AS missing_amount_count,
      COUNT(*) FILTER (WHERE t.business_status = 'refunded' AND t.amount_usd_micros IS NULL) AS missing_refunded_amount_count
      ${BILLING_TRANSACTION_FROM_SQL} ${query.where}`, query.bindings)
    .first<{ total: number; amount_usd_micros: number | null; refunded_amount_usd_micros: number | null;
      missing_amount_count: number; missing_refunded_amount_count: number }>();
  if (!totals) return c.json(INTERNAL_ERROR_RESPONSE, 500);
  return c.json({ success: true, data: {
    items: rows.results ?? [], total: totals.total, page, page_size: pageSize,
    summary: {
      amount_usd_micros: totals.amount_usd_micros ?? (totals.missing_amount_count ? null : 0),
      refunded_amount_usd_micros: totals.refunded_amount_usd_micros ?? (totals.missing_refunded_amount_count ? null : 0),
      missing_amount_count: totals.missing_amount_count,
      missing_refunded_amount_count: totals.missing_refunded_amount_count,
    },
  } });
});

adminRoutes.get("/billing/orders/options", (c) => billingOrders(c, "options"));
adminRoutes.get("/billing/orders/export", (c) => billingOrders(c, "export"));
adminRoutes.get("/billing/orders", (c) => billingOrders(c, "list"));

const BILLING_REPORT_SORT = "order_time DESC NULLS LAST, platform, environment, id";
async function billingOrders(c: Context<AdminBindings>, mode: "options" | "export" | "list") {
  const platform = c.req.query("platform");
  if (platform && platform !== "iOS" && platform !== "Android") return c.json(VALIDATION_ERROR_RESPONSE, 422);
  const playScope = googlePlayReportScope(c.env);
  if (!playScope && platform === "Android") {
    return c.json({ success: false, error: { code: "GOOGLE_PLAY_NOT_CONFIGURED", message: "Google Play is not configured." } }, 503);
  }
  const sources: string[] = [], bindings: unknown[] = [];
  if (platform !== "Android") {
    const scope = await appleBillingAdminScope(c.env, "t");
    if (!scope) return c.json(INTERNAL_ERROR_RESPONSE, 500);
    const where = `WHERE t.store = 'app_store' AND t.source_notification_uuid IS NOT NULL AND ${scope.sql}`;
    sources.push(mode === "options"
      ? `SELECT t.storefront_country_code AS country, t.product_id AS sku ${BILLING_TRANSACTION_FROM_SQL} ${where}`
      : `SELECT id, 'iOS' AS platform, uid, original_transaction_id, order_id, country,
      install_time, order_time, sku, order_status,
      CASE WHEN subscription_status = 'LIFETIME' THEN 'ACTIVE' ELSE subscription_status END AS subscription_status,
      auto_renew, environment, amount_micros, currency, amount_usd_micros,
      CASE WHEN order_status = 'refunded' THEN 0 ELSE amount_usd_micros END AS net_amount_usd_micros,
      CASE WHEN order_status = 'refunded' THEN amount_usd_micros ELSE 0 END AS refunded_amount_usd_micros,
      (order_status = 'refunded' AND amount_usd_micros IS NULL) AS refund_amount_missing,
      charge_count, refund_completed_at, notification_type, notification_subtype
      FROM (${BILLING_TRANSACTION_SELECT_SQL} ${BILLING_TRANSACTION_FROM_SQL} ${where}) apple`);
    bindings.push(...scope.bindings);
  }
  if (platform !== "iOS" && playScope) {
    sources.push(mode === "options"
      ? `SELECT o.country, ${PLAY_ORDER_SKU_SQL} AS sku FROM google_play_order o
        JOIN google_play_purchase p ON p.scope = o.scope AND p.token_hash = o.token_hash AND p.store_kind = o.store_kind WHERE o.scope = ?`
      : `(${PLAY_BILLING_ORDER_SQL})`);
    bindings.push(playScope);
  }
  const source = `FROM (${sources.join(" UNION ALL ")}) orders`;
  if (mode === "options") {
    const options = await bindAdminQuery(c.env.DB, `SELECT
      JSONB_AGG(DISTINCT country ORDER BY country) FILTER (WHERE NULLIF(TRIM(country), '') IS NOT NULL) AS countries,
      JSONB_AGG(DISTINCT sku ORDER BY sku) FILTER (WHERE NULLIF(TRIM(sku), '') IS NOT NULL) AS skus ${source}`, bindings)
      .first<{ countries: string[] | null; skus: string[] | null }>();
    const countries = [...new Set((options?.countries ?? []).map((code) => countryCodeAliases(code)[0]))].sort();
    // The existing options flag controls the manual Play reconciliation action.
    return c.json({ success: true, data: { countries, skus: options?.skus ?? [], google_play_configured: !!googlePlayScope(c.env) } });
  }

  const filters = c.req.query();
  const conditions: string[] = [];
  const uid = normalizeQuery(filters.uid);
  if (uid) {
    conditions.push("? = ANY(string_to_array(LOWER(uid), ','))");
    bindings.push(uid);
  }
  addExactCondition(conditions, bindings, "order_id", filters.order_id);
  addExactCondition(conditions, bindings, "environment", filters.environment);
  const countries = [...new Set(filters.country?.split(",").map((code) => code.trim()).filter(Boolean).flatMap(countryCodeAliases))];
  addListCondition(conditions, bindings, "UPPER(TRIM(country))", countries.join(","));
  for (const [key, column] of [["sku", "sku"], ["status", "order_status"], ["subscription_status", "subscription_status"]]) {
    addListCondition(conditions, bindings, column, filters[key]);
  }
  const autoRenew = filters.auto_renew;
  if (autoRenew) {
    if (autoRenew !== "true" && autoRenew !== "false") return c.json(VALIDATION_ERROR_RESPONSE, 422);
    conditions.push("auto_renew = ?");
    bindings.push(autoRenew === "true" ? 1 : 0);
  }
  const chargeCount = filters.charge_count;
  if (chargeCount) {
    if (chargeCount === "5_plus") conditions.push("charge_count >= 5");
    else if (/^[0-4]$/.test(chargeCount)) { conditions.push("charge_count = ?"); bindings.push(Number(chargeCount)); }
    else return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }
  for (const [key, column] of [["install", "install_time"], ["purchase", "order_time"]]) {
    const from = readDateBoundary(filters[`${key}_from`], false);
    const to = readDateBoundary(filters[`${key}_to`], true);
    if (from === "invalid" || to === "invalid" || invalidDateRange(from, to)) return c.json(VALIDATION_ERROR_RESPONSE, 422);
    if (from) { conditions.push(`${column} >= ?`); bindings.push(from); }
    if (to) { conditions.push(`${column} <= ?`); bindings.push(to); }
  }
  const filtered = `${source}${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""}`;
  if (mode === "export") {
    const rows = await bindAdminQuery(c.env.DB, `SELECT * ${filtered} ORDER BY ${BILLING_REPORT_SORT} LIMIT 10001`, bindings)
      .all<Record<string, unknown>>();
    if (!rows.results.length) return c.json(NOT_FOUND_RESPONSE, 404);
    if (rows.results.length > 10_000) {
      return c.json({ success: false, error: { code: "EXPORT_LIMIT_EXCEEDED", message: "Export is limited to 10,000 rows." } }, 422);
    }
    const headers = ["UID", "平台", "原始交易 ID", "订单 ID", "国家/地区", "国家/地区代码", "安装时间（UTC+0）", "订单时间（UTC+0）",
      "SKU", "订单状态", "当前订阅状态", "自动续期", "环境", "原始金额数值", "原始币种", "金额（USD）", "退款金额（USD）",
      "扣款次数", "退款完成时间", "Apple 主通知类型", "Apple 子通知类型"];
    const workbook = createXlsx(headers, rows.results.map((row) => [
      row.uid, row.platform, row.original_transaction_id, row.order_id, countryDisplayName(row.country), row.country,
      row.install_time, row.order_time, row.sku, row.order_status, row.subscription_status, row.auto_renew,
      row.environment, microsToDecimal(row.amount_micros), row.currency, microsToDecimal(row.amount_usd_micros),
      microsToDecimal(row.refunded_amount_usd_micros), row.charge_count, row.refund_completed_at, row.notification_type, row.notification_subtype,
    ]));
    return new Response(workbook, { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="billing-orders-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    } });
  }

  const page = readPositiveInt(filters.page, 1);
  const pageSize = Math.min(readPositiveInt(filters.page_size, 20), 100);
  const result = await bindAdminQuery(c.env.DB, `WITH matched AS NOT MATERIALIZED (SELECT * ${filtered}),
    paged AS (SELECT * FROM matched ORDER BY ${BILLING_REPORT_SORT} LIMIT ? OFFSET ?)
    SELECT COUNT(*) AS total, SUM(net_amount_usd_micros)::bigint AS amount_usd_micros,
      SUM(refunded_amount_usd_micros)::bigint AS refunded_amount_usd_micros,
      COUNT(*) FILTER (WHERE net_amount_usd_micros IS NULL) AS missing_amount_count,
      COUNT(*) FILTER (WHERE refund_amount_missing) AS missing_refunded_amount_count,
      COALESCE((SELECT JSONB_AGG(paged ORDER BY ${BILLING_REPORT_SORT}) FROM paged), '[]'::jsonb) AS items
    FROM matched`, [...bindings, pageSize, (page - 1) * pageSize]).first<{
      total: number; items: unknown[]; amount_usd_micros: number | null; refunded_amount_usd_micros: number | null;
      missing_amount_count: number; missing_refunded_amount_count: number;
    }>();
  if (!result) return c.json(INTERNAL_ERROR_RESPONSE, 500);
  const { items, total, missing_amount_count, missing_refunded_amount_count } = result;
  return c.json({ success: true, data: {
    items, total, page, page_size: pageSize, google_play_configured: !!playScope,
    summary: {
      amount_usd_micros: result.amount_usd_micros ?? (missing_amount_count ? null : 0),
      refunded_amount_usd_micros: result.refunded_amount_usd_micros ?? (missing_refunded_amount_count ? null : 0),
      missing_amount_count, missing_refunded_amount_count,
    },
  } });
}

adminRoutes.get("/apple-notifications", async (c) => {
  const page = readPositiveInt(c.req.query("page"), 1);
  const pageSize = Math.min(readPositiveInt(c.req.query("page_size"), 20), 100);
  const scope = appleNotificationAdminScope(c.env);
  if (!scope) return c.json(INTERNAL_ERROR_RESPONSE, 500);
  const conditions: string[] = [scope.sql];
  const bindings: unknown[] = [...scope.bindings];
  addExactCondition(conditions, bindings, "n.original_transaction_id", c.req.query("original_transaction_id"));
  addExactCondition(conditions, bindings, "n.transaction_id", c.req.query("order_id"));
  const sku = c.req.query("sku")?.trim();
  if (sku) {
    conditions.push("n.product_id = ?");
    bindings.push(sku);
  }
  const uid = normalizeQuery(c.req.query("uid"));
  if (uid) {
    conditions.push(`EXISTS (SELECT 1 FROM billing_purchase_chain matched_chain
      WHERE matched_chain.original_transaction_id = n.original_transaction_id
        AND matched_chain.environment = n.environment
        AND (LOWER(matched_chain.original_owner_id) = ? OR EXISTS (
          SELECT 1 FROM billing_session_entitlement_grant matched_grant
          JOIN session matched_session ON matched_session.id = matched_grant.session_id
          WHERE matched_grant.purchase_chain_id = matched_chain.id
            AND LOWER(matched_session.owner_id) = ?)))`);
    bindings.push(uid);
    bindings.push(uid);
  }
  addListCondition(conditions, bindings, "n.notification_type", c.req.query("notification_type"));
  addListCondition(conditions, bindings, "n.subtype", c.req.query("subtype"));
  addExactCondition(conditions, bindings, "inbox.environment", c.req.query("environment"));
  const createdFrom = readDateBoundary(c.req.query("created_from"), false);
  const createdTo = readDateBoundary(c.req.query("created_to"), true);
  if (createdFrom === "invalid" || createdTo === "invalid" || invalidDateRange(createdFrom, createdTo)) {
    return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }
  if (createdFrom) { conditions.push("inbox.received_at >= ?"); bindings.push(createdFrom); }
  if (createdTo) { conditions.push("inbox.received_at <= ?"); bindings.push(createdTo); }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = await bindAdminQuery(c.env.DB, `SELECT inbox.id, COALESCE(n.notification_uuid, inbox.id) AS detail_id,
      n.notification_type, n.subtype, inbox.environment, n.original_transaction_id,
      n.transaction_id, n.product_id AS sku, inbox.processing_status, inbox.received_at,
      (SELECT string_agg(owner_id, ',') FROM (
        SELECT linked_chain.original_owner_id AS owner_id
        FROM billing_purchase_chain linked_chain
        WHERE linked_chain.original_transaction_id = n.original_transaction_id
          AND linked_chain.environment = n.environment
          AND NULLIF(linked_chain.original_owner_id, '') IS NOT NULL
        UNION SELECT linked_session.owner_id
        FROM billing_purchase_chain linked_chain
        JOIN billing_session_entitlement_grant linked_grant ON linked_grant.purchase_chain_id = linked_chain.id
        JOIN session linked_session ON linked_session.id = linked_grant.session_id
        WHERE linked_chain.original_transaction_id = n.original_transaction_id
          AND linked_chain.environment = n.environment
      ) AS linked_owners) AS uids
    FROM apple_notification_inbox inbox
    LEFT JOIN apple_server_notification n ON n.inbox_id = inbox.id ${where}
    ORDER BY inbox.received_at DESC, inbox.id ASC LIMIT ? OFFSET ?`,
    [...bindings, pageSize, (page - 1) * pageSize]).all();
  const count = await bindAdminQuery(c.env.DB,
    `SELECT COUNT(*) AS total FROM apple_notification_inbox inbox
      LEFT JOIN apple_server_notification n ON n.inbox_id = inbox.id ${where}`, bindings).first<{ total: number }>();
  return c.json({ success: true, data: { items: rows.results ?? [], total: count?.total ?? 0, page, page_size: pageSize } });
});

adminRoutes.get("/apple-notifications/options", async (c) => {
  const scope = appleNotificationAdminScope(c.env);
  if (!scope) return c.json(INTERNAL_ERROR_RESPONSE, 500);
  const [rows, skus] = await Promise.all([
    c.env.DB.prepare(`SELECT DISTINCT n.notification_type, n.subtype
      FROM apple_server_notification n
      JOIN apple_notification_inbox inbox ON inbox.id = n.inbox_id
      WHERE ${scope.sql}
      ORDER BY n.notification_type, n.subtype`).bind(...scope.bindings).all<{
        notification_type: string; subtype: string | null;
      }>(),
    c.env.DB.prepare(`SELECT DISTINCT n.product_id AS sku
      FROM apple_server_notification n
      JOIN apple_notification_inbox inbox ON inbox.id = n.inbox_id
      WHERE ${scope.sql} AND NULLIF(TRIM(n.product_id), '') IS NOT NULL
      ORDER BY sku`).bind(...scope.bindings).all<{ sku: string }>(),
  ]);
  return c.json({ success: true, data: {
    items: rows.results ?? [], skus: (skus.results ?? []).map((row) => row.sku),
  } });
});

adminRoutes.get("/apple-notifications/:detailId", async (c) => {
  const scope = appleNotificationAdminScope(c.env);
  if (!scope) return c.json(INTERNAL_ERROR_RESPONSE, 500);
  const row = await c.env.DB.prepare(`SELECT inbox.id, inbox.processing_status, inbox.last_error,
      inbox.received_at, n.notification_type, n.subtype, inbox.environment,
      n.original_transaction_id, n.transaction_id, n.product_id AS sku, n.decoded_payload,
      (SELECT string_agg(owner_id, ',') FROM (
        SELECT linked_chain.original_owner_id AS owner_id
        FROM billing_purchase_chain linked_chain
        WHERE linked_chain.original_transaction_id = n.original_transaction_id
          AND linked_chain.environment = n.environment
          AND NULLIF(linked_chain.original_owner_id, '') IS NOT NULL
        UNION SELECT linked_session.owner_id
        FROM billing_purchase_chain linked_chain
        JOIN billing_session_entitlement_grant linked_grant ON linked_grant.purchase_chain_id = linked_chain.id
        JOIN session linked_session ON linked_session.id = linked_grant.session_id
        WHERE linked_chain.original_transaction_id = n.original_transaction_id
          AND linked_chain.environment = n.environment
      ) AS linked_owners) AS uids
    FROM apple_notification_inbox inbox
    LEFT JOIN apple_server_notification n ON n.inbox_id = inbox.id
    WHERE ${scope.sql} AND (inbox.id = ? OR n.notification_uuid = ?) LIMIT 1`)
    .bind(
      ...scope.bindings,
      c.req.param("detailId"),
      c.req.param("detailId"),
    ).first();
  return row ? c.json({ success: true, data: row }) : c.json(NOT_FOUND_RESPONSE, 404);
});

adminRoutes.get("/users", async (c) => {
  const page = readPositiveInt(c.req.query("page"), 1);
  const pageSize = Math.min(readPositiveInt(c.req.query("page_size"), 20), 100);
  const type = readUserType(c.req.query("type"));
  const q = normalizeQuery(c.req.query("q"));
  const identity = normalizeQuery(c.req.query("identity"));
  const platform = normalizeQuery(c.req.query("platform"));
  const dateFrom = readDateBoundary(c.req.query("date_from"), false);
  const dateTo = readDateBoundary(c.req.query("date_to"), true);
  if (dateFrom === "invalid" || dateTo === "invalid") {
    return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }
  const offset = (page - 1) * pageSize;
  const filterBindings = [
    type, type, q, q, q, q, identity, identity, platform, platform,
    dateFrom, dateFrom, dateTo, dateTo,
  ] as const;
  const [{ results = [] }, count] = await Promise.all([
    c.env.DB.prepare(SELECT_ADMIN_USERS_SQL)
      .bind(...filterBindings, pageSize, offset)
      .all(),
    c.env.DB.prepare(COUNT_ADMIN_USERS_SQL)
      .bind(...filterBindings)
      .first<{ total: number }>(),
  ]);

  return c.json({
    success: true,
    data: { items: results, total: count?.total ?? 0, page, page_size: pageSize },
  });
});

adminRoutes.get("/users/:accountType/:id", async (c) => {
  const accountTypeValue = c.req.param("accountType");
  const accountType = accountTypeValue === "user" || accountTypeValue === "anonymous"
    ? accountTypeValue
    : null;
  const id = c.req.param("id");
  const row =
    accountType === "user"
      ? await c.env.DB.prepare(SELECT_USER_DETAIL_SQL).bind(id).first()
      : accountType === "anonymous"
        ? await c.env.DB.prepare(SELECT_ANONYMOUS_DETAIL_SQL).bind(id).first()
        : null;

  if (!row) return c.json(NOT_FOUND_RESPONSE, 404);

  return c.json({
    success: true,
    data: {
      account_type: accountType,
      ...row,
      asset_summary: {
        folder_count: 0,
        item_count: 0,
        wishlist_count: 0,
      },
    },
  });
});

adminRoutes.patch("/users/user/:id/disable", async (c) => {
  if (c.get("admin").role !== "super_admin") {
    return c.json(FORBIDDEN_RESPONSE, 403);
  }

  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(SELECT_USER_DETAIL_SQL).bind(id).first();
  if (!existing) return c.json(NOT_FOUND_RESPONSE, 404);

  const now = new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare(DISABLE_USER_SQL).bind(now, id),
    c.env.DB.prepare(REVOKE_PLATFORM_SESSIONS_SQL).bind(now, id),
  ]);
  const row = await c.env.DB.prepare(SELECT_USER_DETAIL_SQL).bind(id).first();
  return c.json({ success: true, data: row });
});

adminRoutes.delete("/users/:accountType/:id/account", async (c) => {
  const admin = c.get("admin");
  if (admin.role !== "super_admin") {
    return c.json(FORBIDDEN_RESPONSE, 403);
  }
  const body = await readJsonObject(c.req);
  const platform = body.platform === "ios" || body.platform === "android"
    ? body.platform
    : null;
  if (platform === null || body.confirmation !== "DELETE_PLATFORM_ACCOUNT") {
    return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }
  const accountTypeValue = c.req.param("accountType");
  const accountType = accountTypeValue === "user" || accountTypeValue === "anonymous"
    ? accountTypeValue
    : null;
  const id = c.req.param("id");
  const target = accountType === "user"
    ? await c.env.DB.prepare(SELECT_USER_DETAIL_SQL).bind(id).first<{
        id: string; user_id: string; platform: "ios" | "android"; status: string;
      }>()
    : accountType === "anonymous"
      ? await c.env.DB.prepare(SELECT_ANONYMOUS_DETAIL_SQL).bind(id).first<{
          id: string; platform: "ios" | "android"; status: string;
        }>()
      : null;
  if (accountType === null || !target) return c.json(NOT_FOUND_RESPONSE, 404);
  if (target.platform !== platform) {
    return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }
  const requestId = c.req.header("X-Request-ID") ?? createId();
  const audit = (outcome: string) => ({
    actor_admin_id: admin.admin_id,
    target_account_type: accountType,
    target_owner_id: target.id,
    platform,
    request_id: requestId,
    outcome,
  });
  if (target.status === "deleted") {
    console.info("admin_platform_account_delete", JSON.stringify(audit("already_deleted")));
    return c.json({
      success: true,
      data: { account_type: accountType, id: target.id, platform, status: "deleted" },
    });
  }
  const owner: DeletablePlatformOwner = {
    owner_type: accountType,
    owner_id: target.id,
    user_id: accountType === "user" && "user_id" in target &&
        typeof target.user_id === "string"
      ? target.user_id
      : null,
    platform,
  };
  console.info("admin_platform_account_delete", JSON.stringify(audit("started")));
  try {
    await deletePlatformOwner(c.env, owner, new Date());
  } catch {
    console.error("admin_platform_account_delete", JSON.stringify(audit("failed")));
    return c.json(INTERNAL_ERROR_RESPONSE, 500);
  }
  console.info("admin_platform_account_delete", JSON.stringify(audit("succeeded")));
  return c.json({
    success: true,
    data: { account_type: accountType, id: target.id, platform, status: "deleted" },
  });
});

adminRoutes.get("/feedbacks", async (c) => {
  const page = readPositiveInt(c.req.query("page"), 1);
  const pageSize = Math.min(readPositiveInt(c.req.query("page_size"), 20), 100);
  const status = readFeedbackStatus(c.req.query("status"));
  const uid = readRequiredString(c.req.query("uid"));
  const issueType = readRequiredString(c.req.query("issue_type"));
  const dateFrom = readDateBoundary(c.req.query("date_from"), false);
  const dateTo = readDateBoundary(c.req.query("date_to"), true);
  if (dateFrom === "invalid" || dateTo === "invalid") {
    return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }
  const offset = (page - 1) * pageSize;
  const filterBindings = [
    uid, uid,
    issueType, issueType ? JSON.stringify([issueType]) : null,
    status, status,
    dateFrom, dateFrom,
    dateTo, dateTo,
  ] as const;
  const [{ results = [] }, count] = await Promise.all([
    c.env.DB.prepare(SELECT_FEEDBACKS_SQL)
      .bind(...filterBindings, pageSize, offset)
      .all<FeedbackTicketRow>(),
    c.env.DB.prepare(COUNT_FEEDBACKS_SQL)
      .bind(...filterBindings)
      .first<{ total: number }>(),
  ]);
  const items = results.map(toAdminFeedbackTicket);

  return c.json({ success: true, data: { items, total: count?.total ?? 0, page, page_size: pageSize } });
});

adminRoutes.get("/feedbacks/:ticketId", async (c) => {
  const row = await c.env.DB.prepare(SELECT_FEEDBACK_BY_ID_SQL)
    .bind(c.req.param("ticketId"))
    .first<FeedbackTicketRow>();
  return row ? c.json({ success: true, data: toAdminFeedbackTicket(row) }) : c.json(NOT_FOUND_RESPONSE, 404);
});

adminRoutes.patch("/feedbacks/:ticketId/status", async (c) => {
  const input = await readJsonObject(c.req);
  const status = readFeedbackStatus(input.status);
  if (!status) return c.json(VALIDATION_ERROR_RESPONSE, 422);

  const id = c.req.param("ticketId");
  await c.env.DB.prepare(UPDATE_FEEDBACK_STATUS_SQL)
    .bind(status, new Date().toISOString(), id)
    .run();
  const row = await c.env.DB.prepare(SELECT_FEEDBACK_BY_ID_SQL).bind(id).first<FeedbackTicketRow>();

  return row ? c.json({ success: true, data: toAdminFeedbackTicket(row) }) : c.json(NOT_FOUND_RESPONSE, 404);
});

adminRoutes.get("/scans", async (c) => {
  const page = readPositiveInt(c.req.query("page"), 1);
  const pageSize = Math.min(readPositiveInt(c.req.query("page_size"), 20), 100);
  const uid = normalizeQuery(c.req.query("uid"));
  const platform = normalizeQuery(c.req.query("platform"));
  const appVersion = normalizeQuery(c.req.query("app_version"));
  const cardType = normalizeQuery(c.req.query("card_type"));
  const environment = normalizeQuery(c.req.query("environment"));
  const recognitionStatus = normalizeQuery(c.req.query("recognition_status"));
  const confirmationStatus = normalizeQuery(c.req.query("user_confirmation_status"));
  const modifiedResult = readBooleanQuery(c.req.query("modified_result"));
  const dateFrom = readDateBoundary(c.req.query("date_from"), false);
  const dateTo = readDateBoundary(c.req.query("date_to"), true);
  if (
    dateFrom === "invalid"
    || dateTo === "invalid"
    || (cardType !== null && cardType !== "0" && cardType !== "1")
    || (environment !== null && !VALID_APP_ENVIRONMENTS.has(environment))
  ) {
    return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }
  const modifiedResultValue = modifiedResult === null ? null : modifiedResult ? 1 : 0;
  const offset = (page - 1) * pageSize;
  const filterBindings = [
      uid,
      uid,
      platform,
      platform,
      appVersion,
      appVersion,
      environment,
      environment,
      recognitionStatus,
      recognitionStatus,
      confirmationStatus,
      confirmationStatus,
      modifiedResultValue,
      modifiedResultValue,
      dateFrom,
      dateFrom,
      dateTo,
      dateTo,
  ] as const;
  const cardTypeBindings = cardType === null ? [] : [Number(cardType)];
  const [{ results = [] }, count] = await Promise.all([
    c.env.DB.prepare(SELECT_SCAN_RECORDS_SQL(cardType))
      .bind(
        ...filterBindings,
        ...cardTypeBindings,
      pageSize,
      offset,
      )
      .all<ScanListRow>(),
    c.env.DB.prepare(COUNT_SCAN_RECORDS_SQL(cardType))
      .bind(...filterBindings, ...cardTypeBindings)
      .first<{ total: number }>(),
  ]);
  const items = results.map(toScanListItem);

  return c.json({
    success: true,
    data: { items, page, page_size: pageSize, total: count?.total ?? 0 },
  });
});

adminRoutes.get("/scans/:scanId/image", async (c) => {
  const bucket = c.env.SCAN_IMAGES;
  if (!bucket) return c.json(INTERNAL_ERROR_RESPONSE, 503);
  const row = await c.env.DB.prepare(SELECT_SCAN_IMAGE_BY_ID_SQL)
    .bind(c.req.param("scanId"))
    .first<Pick<ScanRecordRow, "image_url">>();
  if (!row?.image_url) return c.json(NOT_FOUND_RESPONSE, 404);
  const object = await bucket.get(row.image_url);
  if (!object) return c.json(NOT_FOUND_RESPONSE, 404);
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
  });
  return new Response(object.body, { headers });
});

adminRoutes.get("/scans/:scanId", async (c) => {
  const row = await c.env.DB.prepare(SELECT_SCAN_RECORD_BY_ID_SQL)
    .bind(c.req.param("scanId"))
    .first<ScanRecordRow>();
  return row ? c.json({ success: true, data: toScanDetail(row) }) : c.json(NOT_FOUND_RESPONSE, 404);
});

adminRoutes.get("/permissions", async (c) => {
  const page = readPositiveInt(c.req.query("page"), 1);
  const pageSize = Math.min(readPositiveInt(c.req.query("page_size"), 20), 100);
  const q = normalizeQuery(c.req.query("q") ?? c.req.query("email"));
  const status = readAdminStatus(c.req.query("status"));
  const offset = (page - 1) * pageSize;
  const { results = [] } = await c.env.DB.prepare(SELECT_ADMIN_PERMISSIONS_SQL)
    .bind(q, q, status, status, pageSize, offset)
    .all<AdminUserRow>();
  const count = await c.env.DB.prepare(COUNT_ADMIN_PERMISSIONS_SQL)
    .bind(q, q, status, status)
    .first<{ total: number }>();

  return c.json({
    success: true,
    data: { items: results.map(toPermissionRecord), total: count?.total ?? 0, page, page_size: pageSize },
  });
});

adminRoutes.post("/permissions", async (c) => {
  if (c.get("admin").role !== "super_admin") {
    return c.json(FORBIDDEN_RESPONSE, 403);
  }

  const input = await readJsonObject(c.req);
  const email = normalizeEmail(input.email);
  const role = readAdminRole(input.role) ?? "operator";
  const status = readAdminStatus(input.status) ?? "active";
  const password = readRequiredString(input.password);
  if (!email || !isValidEmail(email) || !password) {
    return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }

  const id = createId();
  const createdAt = new Date().toISOString();
  await c.env.DB.prepare(INSERT_ADMIN_PERMISSION_SQL)
    .bind(id, email, await hashPassword(password), role, status, createdAt)
    .run();
  const row = await c.env.DB.prepare(SELECT_ADMIN_BY_ID_SQL).bind(id).first<AdminUserRow>();

  return c.json({ success: true, data: row ? toPermissionRecord(row) : null });
});

adminRoutes.patch("/permissions/:adminId", async (c) => {
  if (c.get("admin").role !== "super_admin") {
    return c.json(FORBIDDEN_RESPONSE, 403);
  }

  const id = c.req.param("adminId");
  const existing = await c.env.DB.prepare(SELECT_ADMIN_BY_ID_SQL).bind(id).first<AdminUserRow>();
  if (!existing) return c.json(NOT_FOUND_RESPONSE, 404);

  const input = await readJsonObject(c.req);
  const role = readAdminRole(input.role) ?? (existing.role as AdminRole);
  const status = readAdminStatus(input.status) ?? existing.status;
  await c.env.DB.prepare(UPDATE_ADMIN_PERMISSION_SQL).bind(role, status, id).run();
  const row = await c.env.DB.prepare(SELECT_ADMIN_BY_ID_SQL).bind(id).first<AdminUserRow>();

  return row ? c.json({ success: true, data: toPermissionRecord(row) }) : c.json(NOT_FOUND_RESPONSE, 404);
});

adminRoutes.get("/app-versions", async (c) => {
  c.header("Cache-Control", "no-store");
  const environment = appVersionEnvironment(c.env.APP_ENVIRONMENT);
  if (!environment) return c.json(VERSION_CONFIG_UNAVAILABLE, 503);
  const { results = [] } = await c.env.DB.prepare(SELECT_APP_VERSION_CONFIG_SQL).all<AppConfigRow>();
  const items = buildAppVersionRecords(results, environment);
  return items ? c.json({ success: true, data: { environment, items } }) : c.json(VERSION_CONFIG_UNAVAILABLE, 503);
});

adminRoutes.patch("/app-versions/:platform", async (c) => {
  const environment = appVersionEnvironment(c.env.APP_ENVIRONMENT);
  if (!environment) return c.json(VERSION_CONFIG_UNAVAILABLE, 503);
  const platform = readAppVersionPlatform(c.req.param("platform"));
  if (!platform) return c.json(NOT_FOUND_RESPONSE, 404);

  const input = await readJsonObject(c.req);
  const minSupportedVersion = readRequiredString(input.min_supported_version);
  const recommendedVersion = readRequiredString(input.recommended_version);
  const forceUpdate = input.force_update === true;
  const storeUrl = typeof input.store_url === "string" ? input.store_url.trim() : "";
  const status = readAppVersionStatus(input.status);
  if (
    !minSupportedVersion ||
    !recommendedVersion ||
    !status ||
    !isValidAppVersionRule({ ...input, min_supported_version: minSupportedVersion, recommended_version: recommendedVersion, store_url: storeUrl })
  ) {
    return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }

  const now = new Date().toISOString();
  const record: AppVersionRecord = {
    platform,
    min_supported_version: minSupportedVersion,
    recommended_version: recommendedVersion,
    force_update: forceUpdate,
    store_url: storeUrl,
    status,
    updated_at: now,
  };
  await c.env.DB.prepare(UPSERT_APP_CONFIG_SQL)
    .bind(appVersionConfigKey(environment, platform), JSON.stringify(record), c.get("admin").admin_id, now)
    .run();

  return c.json({ success: true, data: record });
});

adminRoutes.get("/app-config", async (c) => {
  const { results = [] } = await c.env.DB.prepare(SELECT_APP_CONFIG_SQL).all<AppConfigRow>();
  return c.json({ success: true, data: { configs: results.filter((row) => !isVersionConfigKey(row.key)) } });
});

adminRoutes.patch("/app-config/:key", async (c) => {
  const input = await readJsonObject(c.req);
  if (typeof input.value !== "string") {
    return c.json(VALIDATION_ERROR_RESPONSE, 422);
  }

  const key = c.req.param("key");
  if (isVersionConfigKey(key)) return c.json(VALIDATION_ERROR_RESPONSE, 422);
  await c.env.DB.prepare(UPSERT_APP_CONFIG_SQL)
    .bind(key, input.value, c.get("admin").admin_id, new Date().toISOString())
    .run();
  const { results = [] } = await c.env.DB.prepare(SELECT_APP_CONFIG_SQL).all();
  const row = results.find((config) => isRecord(config) && config.key === key);

  return c.json({ success: true, data: row ?? { key, value: input.value } });
});

adminRoutes.get("/card-overrides", async (c) => {
  const page = readPositiveInt(c.req.query("page"), 1);
  const pageSize = Math.min(readPositiveInt(c.req.query("page_size"), 20), 100);
  const missingFilter = readBooleanFilter(c.req.query("is_missing_card"));
  const q = normalizeQuery(c.req.query("q"));
  const offset = (page - 1) * pageSize;
  const { results = [] } = await c.env.DB.prepare(SELECT_CARD_OVERRIDES_SQL)
    .bind(missingFilter, missingFilter, q, q, pageSize, offset)
    .all();
  return c.json({ success: true, data: { items: results, page, page_size: pageSize } });
});

adminRoutes.post("/card-overrides", async (c) => {
  const input = await readJsonObject(c.req);
  const cardRef = readRequiredString(input.card_ref);
  if (!cardRef) return c.json(VALIDATION_ERROR_RESPONSE, 422);

  const id = createId();
  await insertCardOverride(c, id, cardRef, input);
  const row = await c.env.DB.prepare(SELECT_CARD_OVERRIDE_BY_ID_SQL).bind(id).first();
  return c.json({ success: true, data: row });
});

adminRoutes.patch("/card-overrides/:overrideId", async (c) => {
  const input = await readJsonObject(c.req);
  const id = c.req.param("overrideId");
  const existing = await c.env.DB.prepare(SELECT_CARD_OVERRIDE_BY_ID_SQL).bind(id).first();
  if (!isRecord(existing)) return c.json(NOT_FOUND_RESPONSE, 404);

  await updateCardOverride(c, id, {
    override_fields: input.override_fields ?? existing.override_fields ?? null,
    image_url: input.image_url ?? existing.image_url ?? null,
    is_missing_card: input.is_missing_card ?? existing.is_missing_card ?? 0,
  });
  const row = await c.env.DB.prepare(SELECT_CARD_OVERRIDE_BY_ID_SQL).bind(id).first();
  return c.json({ success: true, data: row });
});

adminRoutes.delete("/card-overrides/:overrideId", async (c) => {
  if (c.get("admin").role !== "super_admin") {
    return c.json(FORBIDDEN_RESPONSE, 403);
  }
  await c.env.DB.prepare(DELETE_CARD_OVERRIDE_SQL)
    .bind(c.req.param("overrideId"))
    .run();
  return c.json({ success: true, data: {} });
});

adminRoutes.post("/card-overrides/image-upload", async (c) => {
  const input = await readJsonObject(c.req);
  const cardRef = readRequiredString(input.card_ref);
  const imageUrl = readRequiredString(input.image_url);
  if (!cardRef || !imageUrl) return c.json(VALIDATION_ERROR_RESPONSE, 422);

  const id = createId();
  await c.env.DB.prepare(UPSERT_CARD_OVERRIDE_IMAGE_SQL)
    .bind(id, cardRef, imageUrl, c.get("admin").admin_id, new Date().toISOString())
    .run();
  const row = await c.env.DB.prepare(SELECT_CARD_OVERRIDE_BY_REF_SQL).bind(cardRef).first();
  return c.json({ success: true, data: row });
});

async function requireAdmin(c: AdminContext, next: Next): Promise<Response | void> {
  const token = getBearerToken(c.req.header("Authorization"));
  if (!token) return c.json(UNAUTHORIZED_RESPONSE, 401);
  if (!hasSigningSecret(c.env.JWT_SECRET)) {
    return c.json(INTERNAL_ERROR_RESPONSE, 500);
  }

  const verification = await verifyAdminAccessToken(token, c.env.JWT_SECRET);
  if (!verification.valid) return c.json(UNAUTHORIZED_RESPONSE, 401);

  const [admin, session] = await Promise.all([
    findActiveAdmin(c.env.DB, verification.payload.admin_id),
    findLiveAdminSessionById(c.env.DB, verification.payload.session_id, new Date()),
  ]);

  if (
    !admin ||
    !session ||
    session.owner_id !== verification.payload.admin_id ||
    admin.role !== verification.payload.role
  ) {
    return c.json(UNAUTHORIZED_RESPONSE, 401);
  }

  c.set("admin", {
    admin_id: admin.id,
    email: admin.email,
    role: admin.role,
    session_id: session.id,
  });
  await next();
}

async function findActiveAdmin(
  db: D1Database,
  adminId: string,
): Promise<(AdminUserRow & { role: AdminRole }) | null> {
  const admin = await db.prepare(SELECT_ADMIN_BY_ID_SQL).bind(adminId).first<AdminUserRow>();
  if (!admin || admin.status !== "active" || !isAdminRole(admin.role)) {
    return null;
  }
  return admin as AdminUserRow & { role: AdminRole };
}

async function findLiveAdminSessionByRefreshToken(
  db: D1Database,
  refreshToken: string,
  now: Date,
): Promise<SessionRow | null> {
  const hashedRefreshToken = await hashRefreshToken(refreshToken);
  const session = await db
    .prepare(SELECT_SESSION_BY_REFRESH_TOKEN_SQL)
    .bind(hashedRefreshToken)
    .first<SessionRow>();
  return isLiveAdminSession(session, now) ? session : null;
}

async function findLiveAdminSessionById(
  db: D1Database,
  sessionId: string,
  now: Date,
): Promise<SessionRow | null> {
  const session = await db
    .prepare(SELECT_SESSION_BY_ID_SQL)
    .bind(sessionId)
    .first<SessionRow>();
  return isLiveAdminSession(session, now) ? session : null;
}

function isLiveAdminSession(
  session: SessionRow | null,
  now: Date,
): session is SessionRow {
  const expiresAt = session ? Date.parse(session.expires_at) : NaN;
  return (
    !!session &&
    session.owner_type === "admin" &&
    session.revoked_at === null &&
    Number.isFinite(expiresAt) &&
    expiresAt > now.getTime()
  );
}

async function readJsonObject(request: { json(): Promise<unknown> }): Promise<Record<string, unknown>> {
  try {
    const value = await request.json();
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

async function readRefreshToken(request: { json(): Promise<unknown> }): Promise<string | null> {
  const input = await readJsonObject(request);
  return readRequiredString(input.refresh_token);
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length > 0 ? email : null;
}

function isValidEmail(email: string): boolean {
  return email.length <= EMAIL_MAX_LENGTH && EMAIL_PATTERN.test(email);
}

function isAdminRole(value: string): value is AdminRole {
  return VALID_ROLES.has(value as AdminRole);
}

function readAdminRole(value: unknown): AdminRole | null {
  return typeof value === "string" && isAdminRole(value) ? value : null;
}

function readAdminStatus(value: unknown): AdminStatus | null {
  return typeof value === "string" && VALID_ADMIN_STATUSES.has(value as AdminStatus)
    ? (value as AdminStatus)
    : null;
}

function readUserType(value: string | undefined): "user" | "anonymous" | null {
  return value === "user" || value === "anonymous" ? value : null;
}

function readFeedbackStatus(value: unknown): FeedbackStatus | null {
  if (typeof value !== "string") return null;
  if (VALID_FEEDBACK_STATUSES.has(value as FeedbackStatus)) return value as FeedbackStatus;
  return LEGACY_FEEDBACK_STATUS_MAP[value] ?? null;
}

function readBooleanFilter(value: string | undefined): number | null {
  if (value === "true") return 1;
  if (value === "false") return 0;
  return null;
}

function readBooleanQuery(value: string | undefined): boolean | null {
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

function readDateOnly(value: string | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) ? null : value;
}

function bindAdminQuery(db: D1Database, sql: string, bindings: unknown[]): D1PreparedStatement {
  const statement = db.prepare(sql);
  return bindings.length ? statement.bind(...bindings) : statement;
}

function appleNotificationAdminScope(
  env: Pick<Env, "APP_ENVIRONMENT" | "APPLE_IAP_BUNDLE_ID">,
): { sql: string; bindings: string[] } | null {
  const appBundleId = env.APPLE_IAP_BUNDLE_ID?.trim();
  if (!appBundleId) return null;
  const environments = appleDatabaseEnvironments(env);
  return {
    sql: `inbox.app_bundle_id = ? AND inbox.environment IN (${environments.map(() => "?").join(", ")})`,
    bindings: [appBundleId, ...environments],
  };
}

async function appleBillingAdminScope(
  env: Env,
  alias?: string,
): Promise<{ sql: string; bindings: string[] } | null> {
  const products = await allowedAppleProductIds(env);
  if (!products) return null;
  const environments = appleDatabaseEnvironments(env);
  const column = (name: string) => alias ? `${alias}.${name}` : name;
  return {
    sql: `${column("product_id")} IN (${[...products].map(() => "?").join(", ")}) AND ${column("environment")} IN (${environments.map(() => "?").join(", ")})`,
    bindings: [...products, ...environments],
  };
}

type BillingTransactionQuery = { where: string; bindings: unknown[]; error: boolean };

function billingTransactionQuery(
  read: (name: string) => string | undefined,
  scope: { sql: string; bindings: string[] },
): BillingTransactionQuery {
  const conditions = ["t.source_notification_uuid IS NOT NULL", scope.sql];
  const bindings: unknown[] = [...scope.bindings];
  const uid = normalizeQuery(read("uid"));
  if (uid) {
    conditions.push(`EXISTS (SELECT 1 FROM (${BILLING_LINKED_UIDS_SQL}) linked_uid
      WHERE LOWER(linked_uid.owner_id) = ?)`);
    bindings.push(uid);
  }
  addExactCondition(conditions, bindings, "t.transaction_id", read("order_id"));
  addListCondition(conditions, bindings, "t.storefront_country_code", read("country"));
  addListCondition(conditions, bindings, "t.product_id", read("sku"));
  addListCondition(conditions, bindings, "t.business_status", read("status"));
  addListCondition(conditions, bindings, "c.status", read("subscription_status"));
  addExactCondition(conditions, bindings, "t.environment", read("environment"));
  const autoRenew = read("auto_renew");
  if (autoRenew && autoRenew !== "true" && autoRenew !== "false") {
    return { where: "", bindings: [], error: true };
  }
  if (autoRenew === "true" || autoRenew === "false") {
    conditions.push("t.auto_renew_snapshot = ?");
    bindings.push(autoRenew === "true" ? 1 : 0);
  }
  const installFrom = readDateBoundary(read("install_from"), false);
  const installTo = readDateBoundary(read("install_to"), true);
  const orderFrom = readDateBoundary(read("purchase_from"), false);
  const orderTo = readDateBoundary(read("purchase_to"), true);
  if ([installFrom, installTo, orderFrom, orderTo].includes("invalid") ||
      invalidDateRange(installFrom, installTo) || invalidDateRange(orderFrom, orderTo)) {
    return { where: "", bindings: [], error: true };
  }
  if (installFrom) { conditions.push(`${BILLING_INSTALL_TIME_SQL} >= ?`); bindings.push(installFrom); }
  if (installTo) { conditions.push(`${BILLING_INSTALL_TIME_SQL} <= ?`); bindings.push(installTo); }
  if (orderFrom) { conditions.push(`${BILLING_ORDER_TIME_SQL} >= ?`); bindings.push(orderFrom); }
  if (orderTo) { conditions.push(`${BILLING_ORDER_TIME_SQL} <= ?`); bindings.push(orderTo); }
  const chargeCount = read("charge_count");
  if (chargeCount) {
    if (chargeCount === "5_plus") conditions.push("t.charge_count >= 5");
    else if (/^[0-4]$/.test(chargeCount)) { conditions.push("t.charge_count = ?"); bindings.push(Number(chargeCount)); }
    else return { where: "", bindings: [], error: true };
  }
  return { where: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "", bindings, error: false };
}

function invalidDateRange(from: string | null | "invalid", to: string | null | "invalid"): boolean {
  return !!from && from !== "invalid" && !!to && to !== "invalid" && from > to;
}

function microsToDecimal(value: unknown): number | "" {
  return typeof value === "number" && Number.isFinite(value) ? value / 1_000_000 : "";
}

function addExactCondition(conditions: string[], bindings: unknown[], column: string, value: string | undefined): void {
  const normalized = normalizeQuery(value);
  if (!normalized) return;
  conditions.push(`LOWER(${column}) = ?`);
  bindings.push(normalized);
}

function addListCondition(conditions: string[], bindings: unknown[], column: string, value: string | undefined): void {
  const values = value?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
  if (!values.length) return;
  conditions.push(`${column} IN (${values.map(() => "?").join(", ")})`);
  bindings.push(...values);
}

function normalizeQuery(value: string | undefined): string | null {
  const query = typeof value === "string" ? value.trim().toLowerCase() : "";
  return query.length > 0 ? query : null;
}

function readPositiveInt(value: unknown, fallback: number): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function readRequiredString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildInstallationTrend(
  trendRows: InstallationTrendRow[],
  dateFrom: string | null,
  dateTo: string | null,
) {
  const dates = dateFrom && dateTo
    ? enumerateDates(dateFrom, dateTo)
    : trendRows.map((row) => row.date);
  const totals = new Map(trendRows.map((row) => [row.date, Number(row.total)]));
  return dates.map((date) => ({ date, total: totals.get(date) ?? 0 }));
}

function enumerateDates(dateFrom: string, dateTo: string): string[] {
  const start = new Date(`${dateFrom}T00:00:00.000Z`);
  const end = new Date(`${dateTo}T00:00:00.000Z`);
  if (start.getTime() > end.getTime()) return [];
  const dates: string[] = [];
  for (const current = start; current.getTime() <= end.getTime(); current.setUTCDate(current.getUTCDate() + 1)) {
    dates.push(current.toISOString().slice(0, 10));
  }
  return dates;
}

function normalizeFeedbackStorageStatus(value: FeedbackStorageStatus): FeedbackStatus {
  return VALID_FEEDBACK_STATUSES.has(value as FeedbackStatus)
    ? (value as FeedbackStatus)
    : LEGACY_FEEDBACK_STATUS_MAP[value] ?? "pending";
}

function toAdminFeedbackTicket(row: FeedbackTicketRow) {
  const types = parseJsonArray(row.types);
  const functions = parseJsonArray(row.functions);
  return {
    ...row,
    status: normalizeFeedbackStorageStatus(row.status),
    issue_type: types[0] ?? "其他",
    module: functions[0] ?? "App",
    uid: row.uid,
    platform: "未知",
    app_version: "1.9.0",
    device_model: "Unknown",
    os_version: "Unknown",
    environment: "production",
  };
}

function toScanListItem(row: ScanListRow) {
  return {
    scan_id: row.id,
    environment: row.environment,
    image_url: row.image_url
      ? `/scans/${encodeURIComponent(row.id)}/image`
      : "",
    uid: row.owner_id,
    platform: row.platform,
    app_version: row.app_version,
    scan_time: row.created_at,
    recognition_status: row.recognition_status,
    user_confirmation_status: row.user_confirmation_status,
    modified_result: row.modified_result === 1,
  };
}

function readDateBoundary(
  value: string | undefined,
  endOfDay: boolean,
): string | null | "invalid" {
  const normalized = value?.trim();
  if (!normalized) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(normalized);
  const date = new Date(dateOnly
    ? `${normalized}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`
    : normalized);
  return Number.isNaN(date.getTime()) ? "invalid" : date.toISOString();
}

function toScanDetail(row: ScanRecordRow) {
  return {
    ...toScanListItem(row),
    device_model: row.device_model ?? "Unknown",
    os_version: row.os_version ?? "Unknown",
    system_result: parseJsonObject(row.system_result),
    user_result: parseJsonObject(row.user_result),
    candidates: parseJsonObjectArray(row.candidates).map((candidate) => {
      const cardRef = typeof candidate.card_ref === "string"
        ? candidate.card_ref.trim()
        : "";
      return cardRef
        ? { ...candidate, image_url: cardImageUrl(cardRef, "thumbnail") }
        : candidate;
    }),
  };
}

function toPermissionRecord(row: AdminUserRow) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.status,
    permission_status: row.status,
    created_at: row.created_at,
    updated_at: row.created_at,
  };
}

function readAppVersionPlatform(value: string): AppVersionPlatform | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === "ios") return "iOS";
  if (normalized === "google" || normalized === "android") return "Google";
  return null;
}

function readAppVersionStatus(value: unknown): AppVersionStatus | null {
  return typeof value === "string" && VALID_APP_VERSION_STATUSES.has(value as AppVersionStatus)
    ? (value as AppVersionStatus)
    : null;
}

function buildAppVersionRecords(configs: AppConfigRow[], environment: AppVersionEnvironment): AppVersionRecord[] | null {
  const records = new Map<AppVersionPlatform, AppVersionRecord>(
    APP_VERSION_PLATFORMS.map((platform) => [platform, defaultAppVersionRecord(platform)]),
  );

  for (const config of configs) {
    const platform = APP_VERSION_PLATFORMS.find((item) => config.key === appVersionConfigKey(environment, item));
    if (!platform) continue;
    const parsed = parseAppVersionRecord(config.value, config.updated_at);
    if (!parsed || parsed.platform !== platform) return null;
    records.set(platform, parsed);
  }

  return APP_VERSION_PLATFORMS.map((platform) => records.get(platform) ?? defaultAppVersionRecord(platform));
}

function defaultAppVersionRecord(platform: AppVersionPlatform): AppVersionRecord {
  return {
    platform,
    min_supported_version: "1.0.0",
    recommended_version: "1.0.0",
    force_update: false,
    store_url: "",
    status: "disabled",
    updated_at: "",
  };
}

function parseAppVersionRecord(value: string, updatedAt: string): AppVersionRecord | null {
  try {
    const parsed = JSON.parse(value);
    if (!isRecord(parsed) || !isValidAppVersionRule(parsed)) return null;
    const platform = typeof parsed.platform === "string" ? readAppVersionPlatform(parsed.platform) : null;
    const minSupportedVersion = readRequiredString(parsed.min_supported_version);
    const recommendedVersion = readRequiredString(parsed.recommended_version);
    const status = readAppVersionStatus(parsed.status) ?? "enabled";
    if (!platform || !minSupportedVersion || !recommendedVersion) return null;
    return {
      platform,
      min_supported_version: minSupportedVersion,
      recommended_version: recommendedVersion,
      force_update: parsed.force_update === true,
      store_url: typeof parsed.store_url === "string" ? parsed.store_url.trim() : "",
      status,
      updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : updatedAt,
    };
  } catch {
    return null;
  }
}

async function insertCardOverride(
  c: AdminContext,
  id: string,
  cardRef: string,
  input: Record<string, unknown>,
): Promise<void> {
  await c.env.DB.prepare(INSERT_CARD_OVERRIDE_SQL)
    .bind(
      id,
      cardRef,
      stringifyJsonObject(input.override_fields),
      typeof input.image_url === "string" ? input.image_url : null,
      input.is_missing_card === true ? 1 : 0,
      c.get("admin").admin_id,
      new Date().toISOString(),
    )
    .run();
}

async function updateCardOverride(
  c: AdminContext,
  id: string,
  input: {
    override_fields: unknown;
    image_url: unknown;
    is_missing_card: unknown;
  },
): Promise<void> {
  await c.env.DB.prepare(UPDATE_CARD_OVERRIDE_SQL)
    .bind(
      stringifyJsonObject(input.override_fields),
      typeof input.image_url === "string" ? input.image_url : null,
      input.is_missing_card === true || input.is_missing_card === 1 ? 1 : 0,
      c.get("admin").admin_id,
      new Date().toISOString(),
      id,
    )
    .run();
}

function stringifyJsonObject(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (isRecord(value)) return JSON.stringify(value);
  return null;
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseJsonObjectArray(value: string): Array<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function signAdminAccessToken(
  payload: Omit<AdminJwtPayload, "token_type" | "iat" | "exp">,
  secret: string,
  now = new Date(),
): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  return signJwt(
    {
      token_type: "admin",
      ...payload,
      iat,
      exp: iat + ACCESS_TOKEN_EXPIRES_IN_SECONDS,
    },
    secret,
  );
}

async function verifyAdminAccessToken(
  token: string,
  secret: string,
  now = new Date(),
): Promise<
  | { valid: true; payload: AdminJwtPayload }
  | { valid: false }
> {
  const parts = token.split(".");
  if (parts.length !== 3) return { valid: false };
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [
    string,
    string,
    string,
  ];

  try {
    const header = JSON.parse(decodeText(decodeBase64Url(encodedHeader)));
    if (!isRecord(header) || header.alg !== "HS256" || header.typ !== "JWT") {
      return { valid: false };
    }

    const expectedSignature = await signHs256(`${encodedHeader}.${encodedPayload}`, secret);
    const signature = decodeBase64Url(encodedSignature);
    if (!signatureMatches(signature, expectedSignature)) return { valid: false };

    const payload = JSON.parse(decodeText(decodeBase64Url(encodedPayload)));
    if (!isAdminJwtPayload(payload)) return { valid: false };
    if (payload.exp <= Math.floor(now.getTime() / 1000)) return { valid: false };

    return { valid: true, payload };
  } catch {
    return { valid: false };
  }
}

async function signJwt(payload: AdminJwtPayload, secret: string): Promise<string> {
  const encodedHeader = encodeBase64Url(encodeText(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const encodedPayload = encodeBase64Url(encodeText(JSON.stringify(payload)));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = await signHs256(signingInput, secret);
  return `${signingInput}.${encodeBase64Url(signature)}`;
}

async function signHs256(signingInput: string, secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encodeText(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encodeText(signingInput));
  return new Uint8Array(signature);
}

function isAdminJwtPayload(value: unknown): value is AdminJwtPayload {
  return (
    isRecord(value) &&
    value.token_type === "admin" &&
    typeof value.admin_id === "string" &&
    isAdminRole(String(value.role)) &&
    typeof value.session_id === "string" &&
    typeof value.iat === "number" &&
    typeof value.exp === "number"
  );
}

function signatureMatches(actual: Uint8Array, expected: Uint8Array): boolean {
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual[index] ^ expected[index];
  }
  return difference === 0;
}

function encodeText(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function decodeText(value: Uint8Array): string {
  return new TextDecoder().decode(value);
}

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function encodeBase64Url(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const hasSecond = index + 1 < bytes.length;
    const hasThird = index + 2 < bytes.length;
    const second = hasSecond ? bytes[index + 1] : 0;
    const third = hasThird ? bytes[index + 2] : 0;
    const triplet = (first << 16) | (second << 8) | third;
    output += BASE64URL_ALPHABET[(triplet >> 18) & 0x3f];
    output += BASE64URL_ALPHABET[(triplet >> 12) & 0x3f];
    if (hasSecond) output += BASE64URL_ALPHABET[(triplet >> 6) & 0x3f];
    if (hasThird) output += BASE64URL_ALPHABET[triplet & 0x3f];
  }
  return output;
}

function decodeBase64Url(value: string): Uint8Array {
  if (value.length % 4 === 1) throw new Error("Invalid base64url.");
  let bits = 0;
  let bitLength = 0;
  const bytes: number[] = [];
  for (const char of value) {
    const index = BASE64URL_ALPHABET.indexOf(char);
    if (index === -1) throw new Error("Invalid base64url.");
    bits = (bits << 6) | index;
    bitLength += 6;
    if (bitLength >= 8) {
      bitLength -= 8;
      bytes.push((bits >> bitLength) & 0xff);
      bits &= (1 << bitLength) - 1;
    }
  }
  return new Uint8Array(bytes);
}
