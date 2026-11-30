-- Keep the original operator records. A changed draft and its published version
-- become separate configurations so editing the draft does not silently publish it.
WITH normalized AS (
  SELECT scope, placement, revision,
    CASE jsonb_typeof(draft) WHEN 'string' THEN (draft #>> '{}')::jsonb ELSE draft END AS draft,
    CASE jsonb_typeof(published) WHEN 'string' THEN (published #>> '{}')::jsonb ELSE published END AS published
  FROM google_play_display
), versions AS (
  SELECT scope, placement, revision, draft AS value, 'draft' AS source, draft = published AS active FROM normalized
  UNION ALL
  SELECT scope, placement, revision, published, 'published', true FROM normalized WHERE published IS NOT NULL AND published <> draft
), configs AS (
  SELECT upper(left(md5(scope || ':' || placement || ':' || source), 26)) AS id, scope, placement, revision, active,
    jsonb_build_object('schema_version',1,'name',value->>'title','page_type',placement,'trial_enabled',false,
      'trial_toggle_text','','cta','','close_delay_seconds',0,'skus', (
        SELECT jsonb_agg(jsonb_build_object('product_id',concat(plan->>'product_id','/',plan->>'base_plan_id','/',plan->>'offer_id'),
          'product_type','subscription','is_default',plan->'is_default','name',plan->>'label','subtitle','','badge','','price_note','',
          'price_mode','actual','cta','','billing_note_mode','auto','billing_note','','trial',null) ORDER BY position)
        FROM jsonb_array_elements(value->'plans') WITH ORDINALITY AS plans(plan,position))) AS body
  FROM versions
), imported AS (
  INSERT INTO subscription_display_config(id,scope,page_type,revision,body,updated_by,updated_at)
  SELECT id,scope,placement,revision,body,'google_play_display',CURRENT_TIMESTAMP::text FROM configs
  ON CONFLICT (id) DO NOTHING RETURNING id
)
INSERT INTO subscription_display_active(scope,page_type,config_id,revision)
SELECT scope,placement,id,revision FROM configs JOIN imported USING(id) WHERE active AND jsonb_array_length(body->'skus') <= 3
ON CONFLICT (scope,page_type) DO UPDATE SET config_id=excluded.config_id,revision=excluded.revision
WHERE subscription_display_active.revision=0;
