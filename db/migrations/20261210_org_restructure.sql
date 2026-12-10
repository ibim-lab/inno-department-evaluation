-- 2026-12-10 — Cơ cấu trung tâm mới (áp dụng từ Q3/2026).
--
-- * departments.is_active / users.is_active: đơn vị và tài khoản cũ được
--   "ngừng hoạt động" thay vì xóa. Mọi bảng điểm tham chiếu departments với
--   ON DELETE CASCADE, nên xóa một phòng sẽ xóa luôn lịch sử điểm của phòng đó.
-- * converted_scores: điểm của các quý trước được quy đổi sang đơn vị mới.
--   Chỉ dùng khi xem kết quả theo năm; kết quả từng quý vẫn hiển thị điểm thật
--   của các phòng ban tại thời điểm đó.
--
-- Chạy được nhiều lần (idempotent).

alter table public.departments
  add column if not exists is_active boolean not null default true;

alter table public.users
  add column if not exists is_active boolean not null default true;

create table if not exists public.converted_scores (
  id          uuid primary key default gen_random_uuid(),
  period_id   uuid not null references public.evaluation_periods(id) on delete cascade,
  dept_id     uuid not null references public.departments(id) on delete cascade,
  score       numeric(6,2) not null,
  note        text,
  created_at  timestamp with time zone not null default now(),
  unique (period_id, dept_id)
);
