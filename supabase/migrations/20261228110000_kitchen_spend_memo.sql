-- Task 378: a note on a Spent entry.
--
-- Until now a Spent entry's note column held the particular's name (kitchen_post_entry overwrites it),
-- so there was nowhere for the person's own words. memo is that place: up to 300 characters, kept only
-- on a Spent entry. kitchen_edit_entry and kitchen_spent_split both post through kitchen_post_entry,
-- so an edit or a split carries it too (the app sends it again on every save; an empty one clears it).
--
-- kitchen_post_entry is changed in place: the file reads the live definition and adds the three
-- pieces memo needs, so nothing else in it can drift. Running it twice changes nothing the second time.

ALTER TABLE public.kitchen_entries ADD COLUMN IF NOT EXISTS memo text;

DO $$
DECLARE
  d text;
  before_len int;
BEGIN
  d := replace(pg_get_functiondef('public.kitchen_post_entry(jsonb)'::regprocedure), E'\r', '');
  IF d LIKE '%v_memo%' THEN
    RETURN; -- already changed
  END IF;
  before_len := length(d);

  -- 1. the variable
  d := replace(d,
    E'  v_note      text := nullif(btrim(coalesce(p->>''note'', '''')), '''');',
    E'  v_note      text := nullif(btrim(coalesce(p->>''note'', '''')), '''');\n  v_memo      text := nullif(left(btrim(coalesce(p->>''memo'', '''')), 300), '''');');
  -- 2. the column
  d := replace(d,
    'particular_id, category_id, subcategory, qty_unit, route_party_id, route_dir, roster_id)',
    'particular_id, category_id, subcategory, qty_unit, route_party_id, route_dir, roster_id, memo)');
  -- 3. the value, only for a Spent entry
  d := replace(d,
    'v_subcategory, v_unit, v_route_party, v_route_dir, v_roster)',
    'v_subcategory, v_unit, v_route_party, v_route_dir, v_roster, CASE WHEN v_type = ''spent'' THEN v_memo END)');

  IF d NOT LIKE '%v_memo      text%' OR d NOT LIKE '%roster_id, memo)%' OR d NOT LIKE '%THEN v_memo END)%' THEN
    RAISE EXCEPTION 'kitchen_post_entry is not in the shape this change expects; nothing was changed';
  END IF;
  EXECUTE d;
END $$;
