-- <runner> supabase/test-fixtures/tiebreak_order_rule_cases.sql supabase/tests/tiebreak_order_146_rule_test.sql
begin;
select no_plan();

select is(private.stage_tiebreak_config_valid_v1(format, jsonb_build_object('tiebreakRule', input), null),
  expected, format || ' / shared TS case ' || input::text)
from tiebreak_order_rule_cases;

-- Test every position in a full-length list, including a repeated first code.
with rules(format, prefix, codes) as (values
  ('round_robin', 'rr-v1:', array['rpt','rpr','rpd','rpf','pr','pd','pf']),
  ('swiss', 'swiss-v3:', array['ow','oow','pd','pr','pf'])
)
select ok(not private.stage_tiebreak_config_valid_v1(format,
  jsonb_build_object('tiebreakRule', prefix ||
    array_to_string(codes[1:pos] || codes[pos] || codes[pos+1:], '.') || ';end=playoff'), null),
  format || ' / rejects duplicate at position ' || pos)
from rules cross join lateral generate_subscripts(codes, 1) as pos;

with rules(format, prefix, codes, allowed_from, wrong_code, wrong_from) as (values
  ('round_robin', 'rr-v1:', 'rpt.rpr.rpd.rpf.pr.pd.pf', 'ratio', 'ow', 'wc'),
  ('swiss', 'swiss-v3:', 'ow.oow.pd.pr.pf', 'wc', 'rpt', 'rel-ratio')
)
select ok(not private.stage_tiebreak_config_valid_v1(format, jsonb_build_object('tiebreakRule', rule), null),
  format || ' / rejects ' || label)
from rules cross join lateral (values
  ('too many criteria', prefix || codes || '.pf;end=playoff'),
  ('other format code', prefix || wrong_code || ';end=lot'),
  ('upper case prefix', upper(prefix) || codes || ';end=lot'),
  ('upper case code', prefix || upper(codes) || ';end=lot'),
  ('trailing semicolon', prefix || codes || ';end=lot;'),
  ('leading whitespace', prefix || ' ' || codes || ';end=lot'),
  ('trailing newline', prefix || codes || E';end=lot\n'),
  ('missing end', prefix || codes),
  ('duplicate end', prefix || codes || ';end=lot;end=playoff'),
  ('from before end', prefix || codes || ';from=' || allowed_from || ';end=lot'),
  ('other format from', prefix || codes || ';end=lot;from=' || wrong_from),
  ('10 KiB input', prefix || repeat('p', 10240 - char_length(prefix)))
) invalid(label, rule);

select ok(not private.stage_tiebreak_config_valid_v1(format,
  jsonb_build_object('tiebreakRule', input), null), format || ' / rejects non-string ' || input)
from (values ('round_robin'), ('swiss')) as formats(format)
cross join (values ('null'::jsonb), ('13'), ('true'), ('[]'), ('{}')) as inputs(input);

select ok(not private.stage_tiebreak_config_valid_v1(format, jsonb_build_object('tiebreakRule', rule), null),
  format || ' / rejects wrong format for ' || rule)
from (values
  ('swiss', 'rr-v1:;end=lot'),
  ('single_elim', 'rr-v1:;end=lot'),
  ('double_elim', 'rr-v1:;end=lot'),
  ('round_robin', 'swiss-v3:;end=lot')
) invalid(format, rule);

select ok(not private.stage_tiebreak_config_valid_v1('round_robin', '{"tiebreakRule":"rr-v1:rpt.rpt;end=playoff"}', null),
  'rejects repeated primary-code label rpt');

select * from finish();
rollback;
