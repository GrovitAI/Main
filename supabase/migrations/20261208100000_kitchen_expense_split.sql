-- Task 352: an expense split with branches. The kitchen pays the bill; each branch's share is money
-- it owes the kitchen.
--
--   * A share is an amount owed (the 'carried' kind) linked to its expense by share_of, so pending
--     totals, oldest-first dues, Received and statements already count it.
--   * A share is not a sale, and the kitchen's own expense is the bill less the shares.
--   * Shares live and die with their expense: changing or deleting the expense redoes or removes
--     them; one cannot be changed or deleted by itself. A split expense is changed only through
--     kitchen_spent_split, so an older app cannot drop the shares without knowing.
--
-- Idempotent: safe to run twice.

ALTER TABLE public.kitchen_entries ADD COLUMN IF NOT EXISTS share_of uuid REFERENCES public.kitchen_entries(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS kitchen_entries_share_idx ON public.kitchen_entries (share_of) WHERE share_of IS NOT NULL;
ALTER TABLE public.kitchen_entries DROP CONSTRAINT IF EXISTS kitchen_entries_share_check;
ALTER TABLE public.kitchen_entries ADD CONSTRAINT kitchen_entries_share_check CHECK (share_of IS NULL OR type = 'carried');

CREATE OR REPLACE FUNCTION public.kitchen_share_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL THEN RETURN NEW; END IF;
  IF OLD.share_of IS NOT NULL AND EXISTS (SELECT 1 FROM public.kitchen_entries e WHERE e.id = OLD.share_of AND e.voided_at IS NULL) THEN
    RAISE EXCEPTION 'KITCHEN_SHARE_ENTRY' USING ERRCODE = '22023';
  END IF;
  -- kitchen_edit_entry voids with this reason (the 'edit' flag is already cleared by kitchen_guard_void).
  IF OLD.type = 'spent' AND NEW.void_reason = 'Edited'
     AND coalesce(current_setting('kitchen.split', true), '') <> 'on'
     AND EXISTS (SELECT 1 FROM public.kitchen_entries s WHERE s.share_of = OLD.id AND s.voided_at IS NULL) THEN
    RAISE EXCEPTION 'KITCHEN_HAS_SHARES' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.kitchen_share_follow()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_share uuid;
BEGIN
  IF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL AND NEW.type = 'spent' THEN
    FOR v_share IN SELECT s.id FROM public.kitchen_entries s WHERE s.share_of = NEW.id AND s.voided_at IS NULL LOOP
      PERFORM public.kitchen_void_entry(v_share, NEW.void_reason);
    END LOOP;
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS kitchen_share_guard ON public.kitchen_entries;
CREATE TRIGGER kitchen_share_guard BEFORE UPDATE OF voided_at ON public.kitchen_entries
  FOR EACH ROW EXECUTE FUNCTION public.kitchen_share_guard();
DROP TRIGGER IF EXISTS kitchen_share_follow ON public.kitchen_entries;
CREATE TRIGGER kitchen_share_follow AFTER UPDATE OF voided_at ON public.kitchen_entries
  FOR EACH ROW EXECUTE FUNCTION public.kitchen_share_follow();

-- p is the expense as kitchen_post_entry reads it, plus shares [{party_id, amount_paise}].
-- p_replaces corrects an expense: its old shares go and these take their place (none unsplits it).
CREATE OR REPLACE FUNCTION public.kitchen_spent_split(p jsonb, p_replaces uuid DEFAULT NULL)
RETURNS public.kitchen_entries
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tenant uuid := public.auth_tenant_id();
  v_branch uuid := nullif(p->>'branch_id', '')::uuid;
  v_shares jsonb := coalesce(p->'shares', '[]'::jsonb);
  v_total  bigint := coalesce(nullif(p->>'amount_paise', '')::bigint, 0);
  v_entry  public.kitchen_entries%ROWTYPE;
  v_made   public.kitchen_entries%ROWTYPE;
  v_share  jsonb;
  v_count  integer;
  v_sum    numeric;
BEGIN
  IF v_tenant IS NULL OR v_branch IS NULL OR NOT coalesce(public.kitchen_can_use(v_tenant, v_branch), false) THEN
    RAISE EXCEPTION 'KITCHEN_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p->>'type' IS DISTINCT FROM 'spent' OR jsonb_typeof(v_shares) <> 'array' OR jsonb_array_length(v_shares) > 50
     OR (p_replaces IS NULL AND jsonb_array_length(v_shares) = 0) THEN
    RAISE EXCEPTION 'KITCHEN_INVALID' USING ERRCODE = '22023';
  END IF;
  SELECT count(DISTINCT x->>'party_id'), coalesce(sum((x->>'amount_paise')::numeric), 0) INTO v_count, v_sum
    FROM jsonb_array_elements(v_shares) x WHERE (x->>'amount_paise')::numeric > 0;
  IF v_count <> jsonb_array_length(v_shares) OR v_sum > v_total THEN
    RAISE EXCEPTION 'KITCHEN_SHARES_INVALID' USING ERRCODE = '22023';
  END IF;

  IF p_replaces IS NULL THEN
    SELECT * INTO v_entry FROM public.kitchen_post_entry(p);
  ELSE
    PERFORM set_config('kitchen.split', 'on', true);
    SELECT * INTO v_entry FROM public.kitchen_edit_entry(p_replaces, p);
    PERFORM set_config('kitchen.split', '', true);
  END IF;

  FOR v_share IN SELECT * FROM jsonb_array_elements(v_shares) LOOP
    SELECT * INTO v_made FROM public.kitchen_post_entry(jsonb_build_object(
      'branch_id', v_branch, 'type', 'carried', 'party_id', v_share->>'party_id', 'entry_date', v_entry.entry_date,
      'amount_paise', (v_share->>'amount_paise')::bigint, 'lock_reason', p->>'lock_reason',
      'note', left('Share of ' || coalesce(nullif(v_entry.note, ''), v_entry.category, 'an expense'), 200)));
    -- Only a branch owes a share.
    IF NOT EXISTS (SELECT 1 FROM public.kitchen_parties k WHERE k.id = v_made.party_id AND k.kind = 'branch') THEN
      RAISE EXCEPTION 'KITCHEN_SHARES_INVALID' USING ERRCODE = '22023';
    END IF;
    UPDATE public.kitchen_entries SET share_of = v_entry.id WHERE id = v_made.id AND tenant_id = v_tenant AND branch_id = v_branch;
  END LOOP;
  RETURN v_entry;
END $$;

REVOKE ALL ON FUNCTION public.kitchen_share_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kitchen_share_follow() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kitchen_share_guard() TO service_role;
GRANT EXECUTE ON FUNCTION public.kitchen_share_follow() TO service_role;
REVOKE ALL ON FUNCTION public.kitchen_spent_split(jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kitchen_spent_split(jsonb, uuid) TO authenticated, service_role;

-- As in 20261116100000_kitchen_pending_dues.sql, with shares kept out of sales and off expenses.
CREATE OR REPLACE FUNCTION public.kitchen_range_report(
 p_tenant_id uuid,p_branch_id uuid,p_start_date date,p_end_date date,p_report text,
 p_party_id uuid DEFAULT NULL,p_item_id uuid DEFAULT NULL,p_category text DEFAULT NULL,
 p_include_expenses boolean DEFAULT false,p_detail boolean DEFAULT false,
 p_offset integer DEFAULT 0,p_limit integer DEFAULT 50,p_export boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=public
AS $report$
DECLARE result jsonb;
BEGIN
 IF public.kitchen_can_use(p_tenant_id,p_branch_id) IS NOT TRUE THEN
   RAISE EXCEPTION 'KITCHEN_FORBIDDEN' USING ERRCODE='42501';
 END IF;
 PERFORM public.kitchen_require(p_tenant_id,p_branch_id,'reports.view');
 IF p_export THEN PERFORM public.kitchen_require(p_tenant_id,p_branch_id,'reports.export'); END IF;
 IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date<p_start_date OR p_report NOT IN ('sales','purchases','cash','bank','profit')
   OR p_report IS NULL OR p_offset IS NULL OR p_offset<0 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
   RAISE EXCEPTION 'KITCHEN_INVALID' USING ERRCODE='22023';
 END IF;
 WITH range_entries AS MATERIALIZED (
   SELECT e.*,coalesce(p.name,'Other expense') AS party_name,p.kind AS party_kind
   FROM public.kitchen_entries e
   LEFT JOIN public.kitchen_parties p ON p.id=e.party_id AND p.tenant_id=p_tenant_id AND p.branch_id=p_branch_id
   WHERE e.tenant_id=p_tenant_id AND e.branch_id=p_branch_id AND e.voided_at IS NULL
     AND e.entry_date>=p_start_date AND e.entry_date<=p_end_date
 ), shared AS MATERIALIZED (
   -- Task 352: what branches owe towards each expense; the rest is the kitchen's own cost.
   SELECT share_of,sum(amount_paise)::bigint AS paise FROM range_entries WHERE share_of IS NOT NULL GROUP BY share_of
 ), sale_lines AS MATERIALIZED (
   SELECT e.id AS entry_id,e.entry_date,e.party_id,e.party_name,l.id AS line_id,l.item_id,
     i.name AS item_name,i.unit,l.qty,l.price_paise,l.line_paise,
     -- The cost of the day of the send; sends from before a cost was set use today's cost.
     coalesce(l.cost_paise,i.cost_price_paise) AS unit_cost_paise
   FROM range_entries e
   JOIN public.kitchen_entry_lines l ON l.entry_id=e.id AND l.tenant_id=p_tenant_id AND l.branch_id=p_branch_id
   JOIN public.kitchen_items i ON i.id=l.item_id AND i.tenant_id=p_tenant_id AND i.branch_id=p_branch_id
   WHERE e.type='sent'
 ), filtered_sales AS (
   SELECT * FROM sale_lines WHERE (p_party_id IS NULL OR party_id=p_party_id) AND (p_item_id IS NULL OR item_id=p_item_id)
 ), carried_sales AS (
   -- Task 313: what a branch owed from before, entered as one amount, counts in that period's sales.
   SELECT * FROM range_entries e
   WHERE e.type='carried' AND e.share_of IS NULL AND e.party_kind='branch' AND p_item_id IS NULL AND (p_party_id IS NULL OR e.party_id=p_party_id)
 ), spending AS MATERIALIZED (
   SELECT e.*,CASE WHEN e.type='bought' THEN coalesce(e.purchase_category_name,'Uncategorized')
       WHEN e.type='carried' THEN 'Pending from earlier' ELSE e.category END AS category_name,
     CASE WHEN e.type IN ('bought','carried') THEN 'Purchase' ELSE 'Other expense' END AS source_name,
     e.amount_paise-coalesce(s.paise,0) AS cost_to_kitchen_paise,coalesce(s.paise,0) AS shared_paise
   FROM range_entries e LEFT JOIN shared s ON s.share_of=e.id
   WHERE e.type='bought' OR (e.type='carried' AND e.party_kind='vendor') OR (p_include_expenses AND e.type='spent')
 ), filtered_spending AS (
   SELECT * FROM spending WHERE (p_party_id IS NULL OR party_id=p_party_id) AND (p_category IS NULL OR category_name=p_category)
 ), cash_entries AS (
   -- Cash is cash (or no mode); UPI and bank are Bank, as in kitchen_money_summary.
   SELECT e.* FROM range_entries e
   WHERE (e.type IN ('received','paid') OR (e.type IN ('bought','spent') AND e.paid))
     AND (p_party_id IS NULL OR e.party_id=p_party_id)
     AND CASE WHEN coalesce(e.mode,'cash') IN ('upi','bank') THEN 'bank' ELSE 'cash' END=p_report
 ), money_moves AS (
   -- A move takes money out of one account and puts it into the other; it has no branch or vendor.
   SELECT m.* FROM public.kitchen_money_moves m
   WHERE m.tenant_id=p_tenant_id AND m.branch_id=p_branch_id AND m.voided_at IS NULL
     AND m.move_date>=p_start_date AND m.move_date<=p_end_date
     AND p_party_id IS NULL AND p_report IN ('cash','bank')
 ), drawing_moves AS (
   -- Task 289: money moved into the owners' drawings, or put back, out of or into this account.
   SELECT d.* FROM public.kitchen_drawings_cash_rows(p_tenant_id,p_branch_id,p_start_date,p_end_date,NULL) d
   WHERE p_party_id IS NULL AND p_report IN ('cash','bank') AND d.account=p_report
 ), report_rows AS (
   SELECT party_id::text||':'||item_id::text AS key,'sale'::text AS kind,NULL::uuid AS entry_id,NULL::date AS date,
     party_id,party_name AS party,item_id,item_name AS item,unit,sum(qty) AS quantity,
     NULL::bigint AS price_paise,sum(line_paise)::bigint AS amount_paise,
     count(DISTINCT entry_id)::integer AS documents,NULL::text AS category,'Goods supplied'::text AS source,
     NULL::text AS payment,NULL::text AS mode,0::bigint AS money_in_paise,0::bigint AS money_out_paise,
     NULL::bigint AS cost_paise
   FROM filtered_sales WHERE p_report='sales' AND NOT (p_detail OR p_export)
   GROUP BY party_id,party_name,item_id,item_name,unit
   UNION ALL
   SELECT line_id::text,'entry',entry_id,entry_date,party_id,party_name,item_id,item_name,unit,qty,price_paise,line_paise,
     1,NULL,'Goods supplied',NULL,NULL,0,0,NULL FROM filtered_sales WHERE p_report='sales' AND (p_detail OR p_export)
   UNION ALL
   SELECT party_id::text||':carried','sale',NULL,NULL,party_id,party_name,NULL,'Brought forward',NULL,NULL,NULL,sum(amount_paise)::bigint,
     count(*)::integer,NULL,'Brought forward',NULL,NULL,0,0,NULL
   FROM carried_sales WHERE p_report='sales' AND NOT (p_detail OR p_export)
   GROUP BY party_id,party_name
   UNION ALL
   SELECT id::text,'entry',id,entry_date,party_id,party_name,NULL,'Brought forward',NULL,NULL,NULL,amount_paise,
     1,NULL,'Brought forward',NULL,NULL,0,0,NULL
   FROM carried_sales WHERE p_report='sales' AND (p_detail OR p_export)
   UNION ALL
   -- Profit: per finished good, what branches paid against what it cost to make.
   SELECT item_id::text,'profit',NULL,NULL,NULL,'',item_id,item_name,unit,sum(qty),NULL,sum(line_paise)::bigint,
     count(DISTINCT entry_id)::integer,NULL,'Goods supplied',NULL,NULL,0,0,
     CASE WHEN bool_and(unit_cost_paise IS NOT NULL) THEN round(sum(qty*unit_cost_paise))::bigint END
   FROM filtered_sales WHERE p_report='profit'
   GROUP BY item_id,item_name,unit
   UNION ALL
   SELECT category_name,'category',NULL,NULL,NULL,string_agg(DISTINCT source_name,' + ' ORDER BY source_name),NULL,NULL,NULL,NULL,NULL,
     sum(cost_to_kitchen_paise)::bigint,count(*)::integer,category_name,string_agg(DISTINCT source_name,' + ' ORDER BY source_name),NULL,NULL,0,0,NULL
   FROM filtered_spending WHERE p_report='purchases' AND NOT (p_detail OR p_export)
   GROUP BY category_name
   UNION ALL
   SELECT id::text,'entry',id,entry_date,party_id,party_name,NULL,NULL,NULL,NULL,NULL,cost_to_kitchen_paise,1,category_name,
     source_name||CASE WHEN shared_paise>0 THEN ' · shared with branches' ELSE '' END,
     CASE WHEN type='carried' THEN 'Brought forward' WHEN paid THEN 'Paid on entry' ELSE 'Pay later on entry' END,mode,0,0,NULL
   FROM filtered_spending WHERE p_report='purchases' AND (p_detail OR p_export)
   UNION ALL
   SELECT id::text,'cash',id,entry_date,party_id,party_name,NULL,NULL,NULL,NULL,NULL,amount_paise,1,
     coalesce(purchase_category_name,category),
     CASE type WHEN 'received' THEN 'Branch collection' WHEN 'paid' THEN 'Vendor payment'
       WHEN 'bought' THEN 'Purchase paid on entry' ELSE 'Other expense' END,
     NULL,mode,CASE WHEN type='received' THEN amount_paise ELSE 0 END,
     CASE WHEN type<>'received' THEN amount_paise ELSE 0 END,NULL
   FROM cash_entries WHERE p_report IN ('cash','bank')
   UNION ALL
   SELECT id::text,'cash',id,move_date,NULL,CASE WHEN to_account='bank' THEN 'Cash deposited in bank' ELSE 'Cash withdrawn from bank' END,
     NULL,NULL,NULL,NULL,NULL,amount_paise,1,NULL,'Money moved',NULL,NULL,
     CASE WHEN to_account=p_report THEN amount_paise ELSE 0 END,
     CASE WHEN from_account=p_report THEN amount_paise ELSE 0 END,NULL
   FROM money_moves
   UNION ALL
   SELECT id::text,'cash',id,draw_date,NULL,
     CASE WHEN kind='in' THEN 'To drawings' ELSE 'Back from drawings' END||coalesce(' · '||owner_name,''),
     NULL,NULL,NULL,NULL,NULL,amount_paise,1,NULL,'Drawings',NULL,NULL,
     CASE WHEN kind='back' THEN amount_paise ELSE 0 END,
     CASE WHEN kind='in' THEN amount_paise ELSE 0 END,NULL
   FROM drawing_moves
 ), ordered AS (
   SELECT r.*,row_number() OVER(ORDER BY r.date DESC NULLS LAST,r.amount_paise DESC,r.party,r.item,r.key) AS position
   FROM report_rows r
 ), paged AS (
   SELECT * FROM ordered WHERE (p_export AND position<=10000) OR (NOT p_export AND position>p_offset AND position<=p_offset+p_limit)
 )
 SELECT jsonb_build_object(
   'summary',jsonb_build_object(
     'sales_paise',coalesce((SELECT sum(amount_paise) FROM range_entries WHERE type='sent' OR (type='carried' AND share_of IS NULL AND party_kind='branch')),0),
     'purchases_paise',coalesce((SELECT sum(amount_paise) FROM range_entries WHERE type='bought' OR (type='carried' AND party_kind='vendor')),0),
     'expenses_paise',coalesce((SELECT sum(amount_paise) FROM range_entries WHERE type='spent'),0)-coalesce((SELECT sum(paise) FROM shared),0),
     'cash_in_paise',coalesce((SELECT sum(amount_paise) FROM range_entries WHERE type='received'),0),
     'cash_out_paise',coalesce((SELECT sum(amount_paise) FROM range_entries WHERE type='paid' OR (type IN ('bought','spent') AND paid)),0),
     'cost_paise',coalesce((SELECT round(sum(qty*unit_cost_paise))::bigint FROM sale_lines WHERE unit_cost_paise IS NOT NULL),0),
     'cost_missing_items',(SELECT count(DISTINCT item_id) FROM sale_lines WHERE unit_cost_paise IS NULL),
     'cost_missing_sales_paise',coalesce((SELECT sum(line_paise) FROM sale_lines WHERE unit_cost_paise IS NULL),0)
   ),
   'total_rows',(SELECT count(*) FROM report_rows),
   'filtered_paise',coalesce((SELECT sum(amount_paise) FROM report_rows),0),
   'filtered_in_paise',coalesce((SELECT sum(money_in_paise) FROM report_rows),0),
   'filtered_out_paise',coalesce((SELECT sum(money_out_paise) FROM report_rows),0),
   'rows',coalesce((SELECT jsonb_agg(to_jsonb(r)-'position' ORDER BY position) FROM paged r),'[]'::jsonb),
   'options',jsonb_build_object(
     'branches',coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY label) FROM (SELECT DISTINCT party_id AS id,party_name AS label FROM sale_lines UNION SELECT DISTINCT party_id,party_name FROM range_entries WHERE type='carried' AND share_of IS NULL AND party_kind='branch') o),'[]'::jsonb),
     'items',coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY label) FROM (SELECT DISTINCT item_id AS id,item_name AS label FROM sale_lines) o),'[]'::jsonb),
     'vendors',coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY label) FROM (SELECT DISTINCT party_id AS id,party_name AS label FROM spending WHERE type IN ('bought','carried')) o),'[]'::jsonb),
     'categories',coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY label) FROM (SELECT DISTINCT category_name AS id,category_name AS label FROM spending) o),'[]'::jsonb)
   )
 ) INTO result;
 IF p_export AND (result->>'total_rows')::bigint>10000 THEN
   RAISE EXCEPTION 'KITCHEN_EXPORT_TOO_LARGE' USING ERRCODE='22023';
 END IF;
 RETURN result;
END
$report$;

-- As in 20261116100000_kitchen_pending_dues.sql, with the same two changes.
CREATE OR REPLACE FUNCTION public.kitchen_month_close(p_tenant_id uuid, p_branch_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_open public.kitchen_money_openings%ROWTYPE;
  v_has boolean;
  v_flow record;
  v_before record;
  v_upto record;
  v_start_cash bigint; v_start_bank bigint; v_end_cash bigint; v_end_bank bigint;
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.kitchen_can_use(p_tenant_id, p_branch_id) THEN
    RAISE EXCEPTION 'KITCHEN_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  PERFORM public.kitchen_require(p_tenant_id, p_branch_id, 'reports.view');
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'KITCHEN_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_open FROM public.kitchen_money_openings WHERE tenant_id = p_tenant_id AND branch_id = p_branch_id;
  v_has := FOUND;
  SELECT * INTO v_flow FROM public.kitchen_money_net(p_tenant_id, p_branch_id, p_from, p_to);
  IF v_has AND p_from >= v_open.as_of THEN
    SELECT * INTO v_before FROM public.kitchen_money_net(p_tenant_id, p_branch_id, v_open.as_of, p_from - 1);
    v_start_cash := v_open.cash_paise + v_before.cash_net;
    v_start_bank := v_open.bank_paise + v_before.bank_net;
  END IF;
  IF v_has AND p_to >= v_open.as_of THEN
    SELECT * INTO v_upto FROM public.kitchen_money_net(p_tenant_id, p_branch_id, v_open.as_of, p_to);
    v_end_cash := v_open.cash_paise + v_upto.cash_net;
    v_end_bank := v_open.bank_paise + v_upto.bank_net;
  END IF;

  WITH r AS (
    SELECT e.id, e.type, e.paid, e.entry_date, e.party_id, e.amount_paise, e.note, e.created_by, e.share_of, p.kind AS party_kind, p.name AS party_name
      FROM public.kitchen_entries e
      LEFT JOIN public.kitchen_parties p ON p.id = e.party_id AND p.tenant_id = p_tenant_id AND p.branch_id = p_branch_id
     WHERE e.tenant_id = p_tenant_id AND e.branch_id = p_branch_id AND e.voided_at IS NULL
       AND e.entry_date BETWEEN p_from AND p_to
  ), parties AS (
    SELECT p.id, p.kind, p.name, p.is_active, p.opening_paise FROM public.kitchen_parties p
     WHERE p.tenant_id = p_tenant_id AND p.branch_id = p_branch_id
  ), eff AS (
    SELECT e.party_id, e.entry_date,
           CASE WHEN e.type IN ('sent', 'carried') OR (e.type IN ('bought', 'spent') AND NOT e.paid) THEN e.amount_paise
                WHEN e.type IN ('received', 'paid') THEN -e.amount_paise ELSE 0 END AS effect
      FROM public.kitchen_entries e
     WHERE e.tenant_id = p_tenant_id AND e.branch_id = p_branch_id AND e.voided_at IS NULL
       AND e.party_id IS NOT NULL AND e.entry_date <= p_to
  ), per AS (
    SELECT p.id, p.kind, p.name, p.is_active,
           (p.opening_paise + coalesce(sum(f.effect) FILTER (WHERE f.entry_date < p_from), 0))::bigint AS at_start,
           coalesce(sum(f.effect) FILTER (WHERE f.entry_date >= p_from AND f.effect > 0), 0)::bigint AS bills,
           coalesce(-sum(f.effect) FILTER (WHERE f.entry_date >= p_from AND f.effect < 0), 0)::bigint AS paid,
           (p.opening_paise + coalesce(sum(f.effect), 0))::bigint AS at_end
      FROM parties p LEFT JOIN eff f ON f.party_id = p.id
     GROUP BY p.id, p.kind, p.name, p.is_active, p.opening_paise
  ), dues AS (
    SELECT d.party_id, sum(d.open_paise)::bigint AS open_paise,
           min(d.entry_date) FILTER (WHERE d.open_paise > 0) AS oldest,
           coalesce(bool_or(d.entry_date IS NULL AND d.open_paise > 0), false) AS opening_open
      FROM public.kitchen_party_dues(p_tenant_id, p_branch_id, NULL, p_to) d
     GROUP BY d.party_id
  )
  SELECT jsonb_build_object(
    'from', p_from, 'to', p_to,
    'totals', jsonb_build_object(
      'sales_paise', coalesce((SELECT sum(amount_paise) FROM r WHERE type = 'sent' OR (type = 'carried' AND share_of IS NULL AND party_kind = 'branch')), 0),
      'carried_sales_paise', coalesce((SELECT sum(amount_paise) FROM r WHERE type = 'carried' AND share_of IS NULL AND party_kind = 'branch'), 0),
      'purchases_paise', coalesce((SELECT sum(amount_paise) FROM r WHERE type = 'bought' OR (type = 'carried' AND party_kind = 'vendor')), 0),
      'carried_purchases_paise', coalesce((SELECT sum(amount_paise) FROM r WHERE type = 'carried' AND party_kind = 'vendor'), 0),
      'expenses_paise', coalesce((SELECT sum(amount_paise) FROM r WHERE type = 'spent'), 0) - coalesce((SELECT sum(amount_paise) FROM r WHERE share_of IS NOT NULL), 0),
      'shared_paise', coalesce((SELECT sum(amount_paise) FROM r WHERE share_of IS NOT NULL), 0),
      'expenses_later_paise', coalesce((SELECT sum(amount_paise) FROM r WHERE type = 'spent' AND NOT paid), 0),
      'received_paise', coalesce((SELECT sum(amount_paise) FROM r WHERE type = 'received'), 0),
      'paid_vendors_paise', coalesce((SELECT sum(amount_paise) FROM r WHERE type = 'paid'), 0),
      'cash_in_paise', v_flow.cash_in, 'cash_out_paise', v_flow.cash_out,
      'bank_in_paise', v_flow.bank_in, 'bank_out_paise', v_flow.bank_out,
      'moved_to_bank_paise', v_flow.to_bank, 'moved_to_cash_paise', v_flow.to_cash,
      'drawings_cash_paise', v_flow.drawings_cash, 'drawings_bank_paise', v_flow.drawings_bank,
      'has_opening', v_has, 'opening_as_of', CASE WHEN v_has THEN v_open.as_of END,
      'start_cash_paise', v_start_cash, 'start_bank_paise', v_start_bank,
      'end_cash_paise', v_end_cash, 'end_bank_paise', v_end_bank
    ),
    'parties', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'party_id', per.id, 'kind', per.kind, 'name', per.name, 'is_active', per.is_active,
        'at_start_paise', per.at_start, 'bills_paise', per.bills, 'paid_paise', per.paid, 'at_end_paise', per.at_end,
        'open_paise', coalesce(dues.open_paise, 0), 'oldest_due', dues.oldest, 'opening_due', coalesce(dues.opening_open, false))
        ORDER BY per.kind, per.at_end DESC, per.name)
      FROM per LEFT JOIN dues ON dues.party_id = per.id), '[]'::jsonb),
    'carried', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', r.id, 'entry_date', r.entry_date, 'party_id', r.party_id, 'party', r.party_name, 'kind', r.party_kind,
        'amount_paise', r.amount_paise, 'note', r.note, 'created_by', r.created_by)
        ORDER BY r.entry_date, r.party_name)
      FROM r WHERE r.type = 'carried' AND r.share_of IS NULL), '[]'::jsonb),
    'check', jsonb_build_object(
      'pending_paise', coalesce((SELECT sum(greatest(at_end, 0)) FROM per), 0),
      'open_paise', coalesce((SELECT sum(open_paise) FROM dues), 0),
      'difference_paise', coalesce((SELECT sum(greatest(at_end, 0)) FROM per), 0) - coalesce((SELECT sum(open_paise) FROM dues), 0)
    )
  ) INTO v_result;
  RETURN v_result;
END $$;
