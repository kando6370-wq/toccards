export const PLAY_ORDER_SKU_SQL = "NULLIF(CONCAT_WS(' / ', NULLIF(o.product_id, ''), NULLIF(o.base_plan_id, '')), '')";

// Fold verified charge and refund events into one row per Play order.
export const PLAY_BILLING_ORDER_SQL = `WITH report_scope AS (SELECT ?::text AS scope), ledger AS (
  SELECT store_kind, order_id,
    MAX(event_at) FILTER (WHERE kind = 'charge') AS paid_at,
    MAX(amount_micros) FILTER (WHERE kind = 'charge') AS paid_micros,
    MAX(usd_micros) FILTER (WHERE kind = 'charge') AS paid_usd_micros,
    MAX(event_at) FILTER (WHERE kind = 'refund') AS refunded_at,
    SUM(amount_micros) FILTER (WHERE kind = 'refund') AS refund_micros,
    SUM(usd_micros) FILTER (WHERE kind = 'refund') AS refund_usd_micros,
    COUNT(*) FILTER (WHERE kind = 'refund' AND amount_micros IS NULL) AS unknown_refunds,
    COUNT(*) FILTER (WHERE kind = 'refund' AND usd_micros IS NULL) AS unknown_refund_usd,
    BOOL_OR(event_key = 'full-refund' AND kind = 'refund') AS full_refund
  FROM google_play_order_event WHERE scope = (SELECT scope FROM report_scope)
  GROUP BY store_kind, order_id
), scoped_purchases AS (
  SELECT * FROM google_play_purchase WHERE scope = (SELECT scope FROM report_scope)
), current_purchase AS (
  SELECT DISTINCT ON (store_kind, chain_id) store_kind, chain_id, state, expires_at, auto_renew, latest_order_id
  FROM scoped_purchases WHERE NOT superseded
  ORDER BY store_kind, chain_id, checked_at DESC NULLS LAST, token_hash
), known_orders AS (
  SELECT o.*, p.chain_id, p.started_at, p.previous_hash,
    e.paid_at, e.paid_micros, e.paid_usd_micros, e.refunded_at, e.refund_micros, e.refund_usd_micros,
    e.unknown_refunds, e.unknown_refund_usd, e.full_refund,
    COUNT(*) FILTER (WHERE e.paid_micros > 0) OVER history AS paid_count,
    COUNT(*) FILTER (WHERE o.free_trial AND e.paid_micros = 0) OVER history AS trial_count,
    FIRST_VALUE(CASE WHEN e.paid_at IS NOT NULL THEN o.order_id END) OVER history AS original_transaction_id
  FROM google_play_order o
  JOIN scoped_purchases p ON p.token_hash = o.token_hash AND p.store_kind = o.store_kind
  LEFT JOIN ledger e ON e.store_kind = o.store_kind AND e.order_id = o.order_id
  WHERE o.scope = (SELECT scope FROM report_scope)
  WINDOW history AS (PARTITION BY o.store_kind, p.chain_id ORDER BY e.paid_at NULLS LAST, o.order_id ROWS UNBOUNDED PRECEDING)
)
SELECT o.order_id AS id, 'Android' AS platform, o.owner_id AS uid, o.original_transaction_id, o.order_id, o.country,
  CASE WHEN o.owner_id LIKE 'guest:%' THEN (
    SELECT install.first_seen_at FROM anonymous_account guest
    JOIN app_installation install ON install.installation_id = guest.device_id AND install.platform = 'Android'
    WHERE guest.id = substr(o.owner_id, 7) AND guest.platform = 'android'
  ) ELSE installation.install_time END AS install_time,
  COALESCE(o.refunded_at, o.paid_at, o.period_start) AS order_time,
  ${PLAY_ORDER_SKU_SQL} AS sku,
  CASE WHEN o.full_refund OR (o.refunded_at IS NOT NULL AND o.unknown_refunds = 0 AND o.refund_micros >= o.paid_micros) THEN 'refunded'
    WHEN o.refunded_at IS NOT NULL THEN 'partial_refund'
    WHEN o.free_trial AND o.paid_micros = 0 THEN 'trial'
    WHEN o.paid_micros > 0 AND o.paid_count > 1 THEN 'renewal'
    WHEN o.paid_micros > 0 AND o.trial_count > 0 THEN 'trial_conversion'
    WHEN o.paid_micros > 0 AND o.previous_hash IS NULL AND (
      (o.period_start <= o.started_at AND o.started_at < o.period_end)
      OR (o.period_end IS NULL AND o.period_start = o.started_at)) THEN 'initial_purchase'
    WHEN o.paid_at IS NOT NULL THEN 'charged'
    ELSE 'unreconciled' END AS order_status,
  CASE WHEN p.state IN ('ACTIVE', 'CANCELED', 'IN_GRACE_PERIOD') AND p.expires_at::timestamptz <= NOW() THEN 'EXPIRED'
    WHEN p.state = 'IN_GRACE_PERIOD' THEN 'GRACE_PERIOD'
    WHEN p.state = 'ON_HOLD' THEN 'BILLING_RETRY'
    WHEN p.state IN ('ACTIVE', 'CANCELED') AND p.expires_at IS NOT NULL
      THEN CASE WHEN latest.free_trial AND latest.paid_micros = 0 THEN 'TRIAL' ELSE 'ACTIVE' END
    ELSE p.state END AS subscription_status,
  CAST(p.auto_renew AS integer) AS auto_renew,
  CASE o.store_kind WHEN 'live' THEN 'Production' ELSE 'Sandbox' END AS environment,
  o.paid_micros AS amount_micros, o.currency, o.paid_usd_micros AS amount_usd_micros,
  CASE WHEN COALESCE(o.unknown_refund_usd, 0) = 0
    THEN CAST(o.paid_usd_micros - COALESCE(o.refund_usd_micros, 0) AS bigint) END AS net_amount_usd_micros,
  CASE WHEN o.refunded_at IS NULL THEN 0 ELSE CAST(o.refund_usd_micros AS bigint) END AS refunded_amount_usd_micros,
  COALESCE(o.unknown_refund_usd, 0) > 0 AS refund_amount_missing,
  CASE WHEN o.paid_micros IS NOT NULL THEN o.paid_count END AS charge_count,
  o.refunded_at AS refund_completed_at, NULL::text AS notification_type, NULL::text AS notification_subtype
FROM known_orders o
LEFT JOIN current_purchase p ON p.store_kind = o.store_kind AND p.chain_id = o.chain_id
LEFT JOIN known_orders latest ON latest.store_kind = p.store_kind AND latest.order_id = p.latest_order_id
LEFT JOIN (SELECT uid, MIN(first_seen_at) AS install_time FROM app_installation WHERE platform = 'Android' GROUP BY uid) installation
  ON installation.uid = o.owner_id`;
