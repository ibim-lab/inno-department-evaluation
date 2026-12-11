-- 2026-12-11 — Kỳ đánh giá gộp nhiều quý (ví dụ Quý 3+4).
-- Kỳ bao từ `quarter` tới `quarter_end`; null = một quý như trước.
-- Điểm năm tính kỳ gộp theo số quý nó bao (Quý 3+4 nặng gấp 2).
-- Idempotent.

alter table evaluation_periods add column if not exists quarter_end smallint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'evaluation_periods_quarter_end_check') then
    alter table evaluation_periods add constraint evaluation_periods_quarter_end_check
      check (quarter_end is null or (quarter_end > quarter and quarter_end <= 4));
  end if;
end $$;

-- Hai kỳ cùng năm không được trùng quý (unique(quarter, year) chỉ chặn trùng quý đầu).
create or replace function evaluation_periods_no_overlap() returns trigger
language plpgsql as $$
begin
  if exists (
    select 1 from evaluation_periods p
    where p.year = new.year and p.id <> new.id
      and p.quarter <= coalesce(new.quarter_end, new.quarter)
      and new.quarter <= coalesce(p.quarter_end, p.quarter)
  ) then
    raise exception 'Kỳ đánh giá bị trùng quý với một kỳ khác trong năm %', new.year
      using errcode = '23P01';
  end if;
  return new;
end $$;

drop trigger if exists evaluation_periods_no_overlap on evaluation_periods;
create trigger evaluation_periods_no_overlap
  before insert or update of quarter, quarter_end, year on evaluation_periods
  for each row execute function evaluation_periods_no_overlap();
