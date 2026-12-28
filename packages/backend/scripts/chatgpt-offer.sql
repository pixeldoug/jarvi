-- Bind :as_of_ms to the UTC observation cutoff in Unix milliseconds.
-- 1209600000 ms = 14 days. Use exactly the same window for every visitor.
WITH settings(as_of_ms, window_ms) AS (
  VALUES (CAST(:as_of_ms AS BIGINT), CAST(1209600000 AS BIGINT))
), per_visitor AS (
  SELECT v.campaign, v.variant, v.id,
    -- The official offer has one row per account, so its visitors are unknown (NULL).
    CASE WHEN v.campaign <> 'official' THEN 1 END AS visitor,
    MAX(CASE WHEN e.kind = 'signup' THEN 1 ELSE 0 END) AS signup,
    MAX(CASE WHEN e.kind = 'checkout_completed' THEN 1 ELSE 0 END) AS checkout,
    MAX(CASE WHEN e.kind = 'trial_started' THEN 1 ELSE 0 END) AS trial,
    MAX(CASE WHEN e.kind = 'payment' AND e.amount_minor > 0 THEN 1 ELSE 0 END) AS paid,
    MAX(CASE WHEN e.kind = 'payment_failed' THEN 1 ELSE 0 END) AS failed,
    MAX(CASE WHEN e.kind = 'cancel_scheduled' THEN 1 ELSE 0 END) AS scheduled,
    MAX(CASE WHEN e.kind = 'canceled' THEN 1 ELSE 0 END) AS canceled,
    SUM(CASE WHEN e.kind = 'payment' AND e.currency = 'BRL' THEN e.amount_minor ELSE 0 END) AS brl_minor,
    SUM(CASE WHEN e.kind = 'payment' AND e.currency = 'USD' THEN e.amount_minor ELSE 0 END) AS usd_minor,
    SUM(CASE WHEN e.kind = 'payment' AND e.currency NOT IN ('BRL','USD') THEN 1 ELSE 0 END) AS other_currency
  FROM chatgpt_offer_v2_visits v CROSS JOIN settings s
  LEFT JOIN chatgpt_offer_v2_events e ON e.visit_id = v.id
    AND e.occurred_ms >= v.exposed_ms AND e.occurred_ms < v.exposed_ms + s.window_ms
  WHERE v.exposed_ms + s.window_ms <= s.as_of_ms
  GROUP BY v.campaign, v.variant, v.id
)
SELECT campaign, variant, SUM(visitor) AS visitors, SUM(paid) AS payers,
  1.0 * SUM(paid) / SUM(visitor) AS payers_per_visitor,
  SUM(signup) AS accounts_created, SUM(checkout) AS checkouts_completed,
  SUM(trial) AS trials_started, SUM(failed) AS payment_failures,
  SUM(scheduled) AS scheduled_cancellations, SUM(canceled) AS cancellations,
  SUM(brl_minor) AS gross_brl_minor, SUM(usd_minor) AS gross_usd_minor,
  1.0 * SUM(brl_minor) / SUM(visitor) AS brl_minor_per_visitor,
  1.0 * SUM(usd_minor) / SUM(visitor) AS usd_minor_per_visitor,
  SUM(other_currency) AS payments_in_other_currencies
FROM per_visitor
GROUP BY campaign, variant ORDER BY campaign, variant;
