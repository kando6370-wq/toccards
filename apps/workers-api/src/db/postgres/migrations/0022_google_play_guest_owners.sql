-- Registered billing IDs keep their existing value. A guest ID is namespaced and
-- remains the permanent Play account binding even after account upgrade.
DO $$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['google_play_account','google_play_purchase','google_play_test_space'] LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I,
      ADD COLUMN registered_id text GENERATED ALWAYS AS
        (CASE WHEN left(owner_id,6) <> ''guest:'' THEN owner_id END) STORED REFERENCES platform_account(id),
      ADD COLUMN guest_id text GENERATED ALWAYS AS
        (CASE WHEN left(owner_id,6) = ''guest:'' THEN substr(owner_id,7) END) STORED REFERENCES anonymous_account(id)',
      target, target || '_owner_id_fkey');
  END LOOP;
END $$;

CREATE VIEW google_play_owner AS
SELECT id AS billing_id, id AS effective_id, status = 'active' AS active
FROM platform_account WHERE platform = 'android'
UNION ALL
SELECT 'guest:' || a.id, COALESCE(a.upgraded_user_id, 'guest:' || a.id),
       CASE WHEN a.upgraded_user_id IS NULL THEN a.status = 'active' ELSE u.status = 'active' END
FROM anonymous_account a LEFT JOIN platform_account u ON u.id = a.upgraded_user_id AND u.platform = 'android'
WHERE a.platform = 'android';
