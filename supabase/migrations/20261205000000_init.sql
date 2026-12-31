-- =====================================================================
--  인생케어 출석부 - Supabase 스키마 (테이블 · RLS · 트리거 · RPC · 스토리지)
--  GitHub 연동 시: main 브랜치에 올리면 Supabase 가 이 파일을 자동 적용합니다.
--  수동 설치 시: Supabase 대시보드 > SQL Editor 에 전체를 붙여넣고 한 번 실행하세요.
--  데이터를 지우지 않는 방식(idempotent)이라 여러 번 실행해도 안전합니다.
--  앞으로의 변경은 이 파일을 고치지 말고 migrations 폴더에 새 파일로 추가하세요.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. 테이블
-- ---------------------------------------------------------------------

-- 관리자 (auth.users 와 1:1)
create table if not exists public.admins (
  id          uuid primary key references auth.users(id) on delete cascade,
  username    text,                      -- 로그인 아이디 (내부적으로 아이디@도메인 형식 이메일로 Supabase Auth 사용)
  email       text not null,
  must_change_pw boolean not null default false,  -- 임시 비밀번호로 초기화된 경우 다음 로그인 시 변경
  name        text not null default '',
  phone       text,
  grade       smallint,                  -- 1 최고 / 2 운영 / 3 현장 / 4 담당 강좌 출석
  status      text not null default 'pending'
              check (status in ('pending','approved','rejected','disabled')),
  approved_by uuid,
  approved_at timestamptz,
  created_at  timestamptz not null default now()
);

alter table public.admins drop constraint if exists admins_grade_check;
alter table public.admins add constraint admins_grade_check check (grade in (1,2,3,4));
alter table public.admins add column if not exists username text;
alter table public.admins add column if not exists must_change_pw boolean not null default false;
create unique index if not exists admins_username_uq on public.admins (lower(username));

-- 비밀번호 초기화 요청 (이메일 없이: 1등급 관리자가 처리)
create table if not exists public.password_reset_requests (
  id           bigint generated always as identity primary key,
  admin_id     uuid not null references public.admins(id) on delete cascade,
  requested_at timestamptz not null default now(),
  status       text not null default 'open' check (status in ('open','done','dismissed')),
  handled_by   uuid,
  handled_at   timestamptz
);
create index if not exists pw_reset_open_idx on public.password_reset_requests (status, requested_at desc);

-- 앱 설정 (단일 행)
create table if not exists public.app_settings (
  id                       int primary key default 1 check (id = 1),
  checkin_open_before_min  int not null default 60,   -- 시작 n분 전부터 출석 가능
  checkin_close_after_min  int not null default 60,   -- 종료 n분 후까지 출석 가능
  late_after_min           int not null default 10,   -- 시작 n분 후부터 '지각'
  enforce_checkin_window   boolean not null default true,
  completion_rate          int not null default 60 check (completion_rate between 0 and 100),  -- 수료 기준 출석률(%)
  checkin_mode             text not null default 'pick',  -- 학습자 출석 방식: pick(목록에서 선택) / type(이름·전화 뒤4 입력)
  updated_at               timestamptz not null default now()
);
alter table public.app_settings add column if not exists completion_rate int not null default 60;
alter table public.app_settings add column if not exists checkin_mode text not null default 'pick';
alter table public.app_settings drop constraint if exists app_settings_checkin_mode_check;
alter table public.app_settings add constraint app_settings_checkin_mode_check check (checkin_mode in ('pick','type'));
insert into public.app_settings (id) values (1) on conflict (id) do nothing;

-- 강의
create table if not exists public.courses (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  instructor  text,
  location    text,
  capacity    int  not null default 30 check (capacity >= 0),
  completion_rate int check (completion_rate between 0 and 100),   -- 강의별 수료 기준(%), 비우면 전체 기준
  memo        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint courses_title_uq unique (title)
);

alter table public.courses add column if not exists completion_rate int check (completion_rate between 0 and 100);

-- 4등급 관리자의 담당 강좌
create table if not exists public.admin_courses (
  id         uuid primary key default gen_random_uuid(),
  admin_id   uuid not null references public.admins(id) on delete cascade,
  course_id  uuid not null references public.courses(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint admin_courses_uq unique (admin_id, course_id)
);
create index if not exists admin_courses_admin_idx on public.admin_courses (admin_id);

-- 회차(시간표)
create table if not exists public.sessions (
  id            uuid primary key default gen_random_uuid(),
  course_id     uuid not null references public.courses(id) on delete cascade,
  session_no    int,
  session_date  date not null,
  start_time    time not null,
  end_time      time not null,
  qr_token      text not null default replace(gen_random_uuid()::text, '-', ''),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint sessions_course_time_uq unique (course_id, session_date, start_time)
);
create index if not exists sessions_date_idx on public.sessions (session_date);

-- 휴강 기간 (course_id 가 비어 있으면 전체 강의 휴강)
create table if not exists public.breaks (
  id          uuid primary key default gen_random_uuid(),
  course_id   uuid references public.courses(id) on delete cascade,
  start_date  date not null,
  end_date    date not null,
  reason      text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (end_date >= start_date)
);
create index if not exists breaks_range_idx on public.breaks (start_date, end_date);

-- 해당 강의·날짜가 휴강인지
create or replace function public.is_break(p_course uuid, p_date date)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.breaks b
                  where (b.course_id is null or b.course_id = p_course)
                    and p_date between b.start_date and b.end_date)
$$;

-- 수강생 / 대기자
create table if not exists public.students (
  id           uuid primary key default gen_random_uuid(),
  course_id    uuid not null references public.courses(id) on delete cascade,
  name         text not null,
  is_resident  boolean not null default false,          -- 서대문구민 여부
  dong         text,                                    -- 행정동
  birth_year   int check (birth_year between 1900 and 2100),
  gender       text check (gender in ('남','여','기타')),
  phone        text not null default '',
  phone_last4  text generated always as
               (right(regexp_replace(phone, '\D', '', 'g'), 4)) stored,
  -- 동일인 판별 키: 공백 제거 이름 + 숫자만 남긴 전화번호 (전화번호 없으면 null)
  person_key   text generated always as
               (case when regexp_replace(phone, '\D', '', 'g') = '' then null
                     else regexp_replace(name, '\s', '', 'g') || '|' || regexp_replace(phone, '\D', '', 'g') end) stored,
  status       text not null default 'enrolled'
               check (status in ('enrolled','waiting','cancelled')),
  wait_order   int,
  personal_key text not null default replace(gen_random_uuid()::text, '-', ''),  -- 개인 출석 링크 키
  memo         text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint students_course_name_phone_uq unique (course_id, name, phone)
);
create index if not exists students_course_status_idx on public.students (course_id, status, wait_order);
create index if not exists students_checkin_idx       on public.students (course_id, phone_last4);
create index if not exists students_person_idx        on public.students (person_key);
alter table public.students add column if not exists personal_key text not null default replace(gen_random_uuid()::text, '-', '');
create unique index if not exists students_personal_key_uq on public.students (personal_key);

-- 출석
create table if not exists public.attendance (
  id          uuid primary key default gen_random_uuid(),
  session_id  uuid not null references public.sessions(id) on delete cascade,
  student_id  uuid not null references public.students(id) on delete cascade,
  status      text not null default 'present'
              check (status in ('present','late','absent','excused')),
  method      text not null default 'qr',   -- qr(휴대폰) / kiosk(강의실 태블릿) / admin / import
  checked_at  timestamptz not null default now(),
  memo        text,
  updated_at  timestamptz not null default now(),
  constraint attendance_session_student_uq unique (session_id, student_id)
);
create index if not exists attendance_student_idx on public.attendance (student_id);
alter table public.attendance drop constraint if exists attendance_method_check;
alter table public.attendance add constraint attendance_method_check check (method in ('qr','kiosk','admin','import'));

-- 강의실 (강의의 '강의실'(location) 이름으로 연결) · 강의실 태블릿 주소용 토큰
create table if not exists public.rooms (
  id           uuid primary key default gen_random_uuid(),
  name         text not null unique,
  kiosk_token  text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- 감사 로그
create table if not exists public.audit_logs (
  id           bigint generated always as identity primary key,
  txid         bigint not null default txid_current(),
  table_name   text not null,
  record_id    text,
  action       text not null,      -- INSERT/UPDATE/DELETE/UNDO/IMPORT/BACKUP_RESTORE/PURGE/ADMIN
  actor_id     uuid,
  actor_email  text,
  actor_name   text,
  changed_at   timestamptz not null default now(),
  old_data     jsonb,
  new_data     jsonb,
  changes      jsonb,              -- {"필드": {"old": .., "new": ..}}
  summary      text
);
create index if not exists audit_changed_at_idx on public.audit_logs (changed_at desc);
create index if not exists audit_record_idx     on public.audit_logs (table_name, record_id);
create index if not exists audit_txid_idx       on public.audit_logs (txid);

-- ---------------------------------------------------------------------
-- 1. 권한 도우미 함수
-- ---------------------------------------------------------------------
create or replace function public.my_grade()
returns smallint language sql stable security definer set search_path = public as $$
  select grade from public.admins where id = auth.uid() and status = 'approved'
$$;

-- 내 등급이 max_grade 이하(1이 가장 높음)인 승인된 관리자인가?
create or replace function public.has_grade(max_grade int)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(
    (select grade <= max_grade from public.admins
      where id = auth.uid() and status = 'approved'), false)
$$;

create or replace function public._require_grade(max_grade int)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_grade(max_grade) then
    raise exception '권한이 없습니다 (%등급 이상 필요)', max_grade using errcode = '42501';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2. 트리거: updated_at / 감사 로그 / 가입 시 관리자 행 생성
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

do $$
declare t text;
begin
  foreach t in array array['courses','sessions','students','attendance','breaks','rooms'] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format('create trigger %I_touch before update on public.%I
                    for each row execute function public.touch_updated_at()', t, t);
  end loop;
end $$;

create or replace function public.audit_trigger()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_old jsonb; v_new jsonb; v_changes jsonb := '{}'::jsonb; k text;
  v_uid uuid := auth.uid(); v_email text; v_name text;
begin
  if coalesce(current_setting('app.skip_audit', true), '') = 'on' then
    return null;
  end if;
  if tg_op in ('UPDATE','DELETE') then v_old := to_jsonb(old); end if;
  if tg_op in ('INSERT','UPDATE') then v_new := to_jsonb(new); end if;

  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(v_new) loop
      continue when k in ('updated_at','phone_last4','person_key','personal_key');
      if (v_old -> k) is distinct from (v_new -> k) then
        v_changes := v_changes || jsonb_build_object(k,
                       jsonb_build_object('old', v_old -> k, 'new', v_new -> k));
      end if;
    end loop;
    if v_changes = '{}'::jsonb then return null; end if;
  end if;

  select email, name into v_email, v_name from public.admins where id = v_uid;

  insert into public.audit_logs
    (table_name, record_id, action, actor_id, actor_email, actor_name,
     old_data, new_data, changes)
  values
    (tg_table_name, coalesce(v_new ->> 'id', v_old ->> 'id'), tg_op, v_uid,
     v_email, coalesce(v_name, case when v_uid is null then '시스템' end),
     v_old, v_new, case when tg_op = 'UPDATE' then v_changes end);
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['courses','sessions','students','attendance','app_settings','breaks','admin_courses'] loop
    execute format('drop trigger if exists %I_audit on public.%I', t, t);
    execute format('create trigger %I_audit after insert or update or delete on public.%I
                    for each row execute function public.audit_trigger()', t, t);
  end loop;
end $$;

-- 가입(auth.users 생성) 시 admins 에 '승인 대기' 행 생성
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.admins (id, username, email, name, phone)
  values (new.id,
          lower(coalesce(nullif(new.raw_user_meta_data ->> 'username', ''), split_part(new.email, '@', 1))),
          new.email,
          coalesce(new.raw_user_meta_data ->> 'name', ''),
          new.raw_user_meta_data ->> 'phone')
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- 서대문구민 확인 동기화: 한 번 확인하면 동일인(이름+전화번호)의 다른 강좌에도 같이 표기
--  (1) 새 명단 입력 시: 다른 강좌에서 이미 구민 확인된 동일인이면 자동으로 구민 표시
create or replace function public.students_inherit_resident()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record; v_key text;
begin
  -- BEFORE 트리거에서는 생성 컬럼(person_key)이 아직 비어 있으므로 직접 계산
  v_key := case when regexp_replace(new.phone, '\D', '', 'g') = '' then null
    else regexp_replace(new.name, '\s', '', 'g') || '|' || regexp_replace(new.phone, '\D', '', 'g') end;
  if v_key is not null and not new.is_resident then
    select is_resident, dong into r from public.students
     where person_key = v_key and is_resident
     order by updated_at desc limit 1;
    if found then
      new.is_resident := true;
      new.dong := coalesce(new.dong, r.dong);
    end if;
  end if;
  return new;
end $$;

drop trigger if exists students_inherit_resident on public.students;
create trigger students_inherit_resident before insert on public.students
  for each row execute function public.students_inherit_resident();

--  (2) 구민 여부/행정동 변경 시: 동일인의 다른 강좌 행에도 같은 값 반영
create or replace function public.students_sync_resident()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if pg_trigger_depth() > 1 or new.person_key is null then return null; end if;
  update public.students
     set is_resident = new.is_resident, dong = new.dong
   where person_key = new.person_key and id <> new.id
     and (is_resident is distinct from new.is_resident or dong is distinct from new.dong);
  return null;
end $$;

drop trigger if exists students_sync_resident on public.students;
create trigger students_sync_resident
  after update of is_resident, dong on public.students
  for each row when (old.is_resident is distinct from new.is_resident or old.dong is distinct from new.dong)
  execute function public.students_sync_resident();

-- ---------------------------------------------------------------------
-- 3. Row Level Security
-- ---------------------------------------------------------------------
alter table public.admins       enable row level security;
alter table public.app_settings enable row level security;
alter table public.courses      enable row level security;
alter table public.sessions     enable row level security;
alter table public.students     enable row level security;
alter table public.attendance   enable row level security;
alter table public.audit_logs   enable row level security;
alter table public.password_reset_requests enable row level security;
alter table public.breaks       enable row level security;
alter table public.admin_courses enable row level security;
alter table public.rooms enable row level security;

-- 기존 정책 정리 후 재생성
do $$
declare r record;
begin
  for r in select policyname, tablename from pg_policies
           where schemaname = 'public'
             and tablename in ('admins','app_settings','courses','sessions',
                               'students','attendance','audit_logs','password_reset_requests','breaks','admin_courses','rooms')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- admins: 본인 행 조회, 1등급은 전체 조회. 변경은 RPC(admin_set)로만.
create policy admins_select on public.admins for select to authenticated
  using (id = (select auth.uid()) or (select public.has_grade(1)));

-- 설정: 관리자 조회, 1등급만 변경
create policy settings_select on public.app_settings for select to authenticated
  using ((select public.has_grade(3)));
create policy settings_update on public.app_settings for update to authenticated
  using ((select public.has_grade(1))) with check ((select public.has_grade(1)));

-- 강의/회차/명단: 조회 1~3등급, 변경 1~2등급
do $$
declare t text;
begin
  foreach t in array array['courses','sessions','students','breaks'] loop
    execute format('create policy %I_select on public.%I for select to authenticated
                    using ((select public.has_grade(3)))', t, t);
    execute format('create policy %I_insert on public.%I for insert to authenticated
                    with check ((select public.has_grade(2)))', t, t);
    execute format('create policy %I_update on public.%I for update to authenticated
                    using ((select public.has_grade(2))) with check ((select public.has_grade(2)))', t, t);
    execute format('create policy %I_delete on public.%I for delete to authenticated
                    using ((select public.has_grade(2)))', t, t);
  end loop;
end $$;

-- 출석: 1~3등급 모두 조회·입력·수정·취소 가능. 수강생(anon)은 직접 접근 불가.
create policy attendance_select on public.attendance for select to authenticated
  using ((select public.has_grade(3)));
create policy attendance_insert on public.attendance for insert to authenticated
  with check ((select public.has_grade(3)));
create policy attendance_update on public.attendance for update to authenticated
  using ((select public.has_grade(3))) with check ((select public.has_grade(3)));
create policy attendance_delete on public.attendance for delete to authenticated
  using ((select public.has_grade(3)));

-- 감사 로그(수정 기록): 1등급만 조회 (쓰기는 트리거/함수만)
create policy audit_select on public.audit_logs for select to authenticated
  using ((select public.has_grade(1)));

-- 강의실 태블릿: 1~2등급만 조회·관리 (주소 토큰이 들어 있으므로)
create policy rooms_select on public.rooms for select to authenticated using ((select public.has_grade(2)));
create policy rooms_write  on public.rooms for all    to authenticated using ((select public.has_grade(2))) with check ((select public.has_grade(2)));

-- 담당 강좌: 1등급은 전체, 본인은 자기 것만 조회 (변경은 RPC)
create policy admin_courses_select on public.admin_courses for select to authenticated
  using ((select public.has_grade(1)) or admin_id = (select auth.uid()));

-- 비밀번호 초기화 요청: 1등급만 조회 (입력·처리는 RPC)
create policy pwreset_select on public.password_reset_requests for select to authenticated
  using ((select public.has_grade(1)));

-- anon(로그인 안 한 사용자)은 테이블에 직접 접근 불가
revoke all on public.password_reset_requests, public.breaks, public.admin_courses, public.rooms from anon;
revoke all on public.admins, public.app_settings, public.courses, public.sessions,
              public.students, public.attendance, public.audit_logs from anon;

-- ---------------------------------------------------------------------
-- 4. 수강생용 공개 RPC (QR 출석)
-- ---------------------------------------------------------------------
create or replace function public.ping()
returns timestamptz language sql stable security definer set search_path = public as $$
  select now() from public.app_settings limit 1
$$;

-- 이름 가리기: 김* / 김*수 / 남궁**수 (공백 제거 후 가운데를 *로)
create or replace function public.mask_name(p text)
returns text language sql immutable as $$
  select case when char_length(t) <= 1 then t
              when char_length(t) = 2 then left(t, 1) || '*'
              else left(t, 1) || repeat('*', char_length(t) - 2) || right(t, 1) end
    from (select regexp_replace(coalesce(p, ''), '\s', '', 'g') as t) x
$$;

-- 회차 정보 + 출석 가능 여부
create or replace function public.get_session_public(p_session uuid, p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  s record; cfg record;
  v_now timestamp := (now() at time zone 'Asia/Seoul');
  v_open timestamp; v_close timestamp; v_ok boolean; v_msg text;
begin
  select se.*, c.title, c.location, c.instructor into s
    from public.sessions se join public.courses c on c.id = se.course_id
   where se.id = p_session and se.qr_token = p_token;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'QR 코드가 올바르지 않거나 변경되었습니다. 관리자에게 문의해 주세요.');
  end if;
  select * into cfg from public.app_settings where id = 1;
  if public.is_break(s.course_id, s.session_date) then
    return jsonb_build_object('ok', true, 'course_title', s.title, 'location', s.location,
      'session_no', s.session_no, 'session_date', s.session_date,
      'start_time', to_char(s.start_time, 'HH24:MI'), 'end_time', to_char(s.end_time, 'HH24:MI'),
      'is_open', false, 'is_break', true, 'mode', cfg.checkin_mode,
      'message', '오늘은 휴강입니다' || coalesce(' (' || (select b.reason from public.breaks b
          where (b.course_id is null or b.course_id = s.course_id)
            and s.session_date between b.start_date and b.end_date and b.reason is not null limit 1) || ')', '') || '.');
  end if;
  v_open  := s.session_date + s.start_time - make_interval(mins => cfg.checkin_open_before_min);
  v_close := s.session_date + s.end_time   + make_interval(mins => cfg.checkin_close_after_min);
  v_ok := (not cfg.enforce_checkin_window) or (v_now between v_open and v_close);
  v_msg := case when v_ok then null
                when v_now < v_open then '아직 출석 시간이 아닙니다. ' || to_char(v_open, 'MM"월" DD"일" HH24:MI') || '부터 출석할 수 있습니다.'
                else '출석 시간이 지났습니다. 관리자에게 문의해 주세요.' end;
  return jsonb_build_object(
    'ok', true, 'course_title', s.title, 'location', s.location, 'instructor', s.instructor,
    'session_no', s.session_no, 'session_date', s.session_date,
    'start_time', to_char(s.start_time, 'HH24:MI'), 'end_time', to_char(s.end_time, 'HH24:MI'),
    'is_open', v_ok, 'message', v_msg, 'mode', cfg.checkin_mode);
end $$;

-- 이전 버전 함수 정리(재실행 대비)
drop function if exists public._find_attendee(uuid, text, text, text);
drop function if exists public.verify_attendee(uuid, text, text, text);
drop function if exists public.check_in(uuid, text, text, text);

-- 내부: (1) 개인 키 또는 (2) 이름 + 전화 뒤 4자리로 이 회차 강의의 수강생 찾기
--   개인 키는 한 사람의 어느 강좌 행 키든, 동일인(이름+전화)의 이 강의 행을 찾아 줌
create or replace function public._find_attendee(p_session uuid, p_token text, p_name text, p_phone4 text, p_key text default null)
returns table (student_id uuid, student_name text, student_status text, course_id uuid)
language sql stable security definer set search_path = public as $$
  select st.id, st.name, st.status, st.course_id
    from public.sessions se
    join public.students st on st.course_id = se.course_id
   where se.id = p_session and se.qr_token = p_token
     and (
       (nullif(p_key, '') is not null and (
          st.personal_key = p_key
          or st.person_key = (select k.person_key from public.students k where k.personal_key = p_key)))
       or
       (nullif(p_key, '') is null
        and st.phone_last4 = regexp_replace(coalesce(p_phone4,''), '\D', '', 'g')
        and regexp_replace(st.name, '\s', '', 'g') = regexp_replace(coalesce(p_name,''), '\s', '', 'g'))
     )
   order by case st.status when 'enrolled' then 0 when 'waiting' then 1 else 2 end
   limit 1
$$;

-- 개인 출석 링크 등록 확인 (attend.html?k=...)
create or replace function public.register_key(p_key text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(
    (select jsonb_build_object('ok', true, 'student_name', public.mask_name(name))
       from public.students where personal_key = p_key limit 1),
    jsonb_build_object('ok', false, 'message', '링크가 올바르지 않습니다. 관리자에게 문의해 주세요.'))
$$;

-- 1단계: 본인 확인
create or replace function public.verify_attendee(p_session uuid, p_token text, p_name text, p_phone4 text, p_key text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f record; a record; info jsonb; v_other text;
begin
  info := public.get_session_public(p_session, p_token);
  if not (info ->> 'ok')::boolean then return info; end if;
  select * into f from public._find_attendee(p_session, p_token, p_name, p_phone4, p_key);
  if not found then
    -- 동시 진행 강의(최대 6개)에서 다른 강의실 QR을 찍은 경우 안내
    select c.title into v_other
      from public.students st
      join public.courses c   on c.id = st.course_id
      join public.sessions se on se.course_id = st.course_id
     where st.status = 'enrolled'
       and ((nullif(p_key,'') is not null and (st.personal_key = p_key
              or st.person_key = (select k.person_key from public.students k where k.personal_key = p_key)))
         or (nullif(p_key,'') is null
             and st.phone_last4 = regexp_replace(coalesce(p_phone4,''), '\D', '', 'g')
             and regexp_replace(st.name, '\s', '', 'g') = regexp_replace(coalesce(p_name,''), '\s', '', 'g')))
       and se.session_date = (now() at time zone 'Asia/Seoul')::date
       and se.id <> p_session
     order by abs(extract(epoch from (se.start_time - (now() at time zone 'Asia/Seoul')::time)))
     limit 1;
    if v_other is not null then
      return jsonb_build_object('ok', false, 'wrong_course', v_other, 'message',
        '이 강의 명단에는 없습니다. 오늘 「' || v_other || '」 수강생이십니다. 해당 강의실의 QR을 스캔해 주세요.');
    end if;
    return jsonb_build_object('ok', false, 'message', case when nullif(p_key,'') is not null
        then '이 강의 명단에서 찾을 수 없습니다. 이름과 전화번호 뒤 4자리로 다시 시도해 주세요.'
        else '명단에서 찾을 수 없습니다. 이름과 전화번호 뒤 4자리를 다시 확인해 주세요.' end);
  end if;
  if f.student_status <> 'enrolled' then
    return jsonb_build_object('ok', false, 'message',
      case f.student_status when 'waiting' then '대기자로 등록되어 있습니다. 관리자에게 문의해 주세요.'
                            else '수강이 취소된 상태입니다. 관리자에게 문의해 주세요.' end);
  end if;
  select status, checked_at into a from public.attendance
   where session_id = p_session and student_id = f.student_id;
  return jsonb_build_object('ok', true, 'student_name', public.mask_name(f.student_name),
    'already', a.status is not null, 'status', a.status,
    'checked_at', a.checked_at, 'is_open', (info ->> 'is_open')::boolean,
    'message', info ->> 'message');
end $$;

-- 2단계: 출석 기록 (한 번만, 이후 변경은 관리자만)
create or replace function public.check_in(p_session uuid, p_token text, p_name text, p_phone4 text, p_key text default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  f record; info jsonb; cfg record; s record; v_status text; v_row record;
  v_now timestamp := (now() at time zone 'Asia/Seoul');
begin
  info := public.get_session_public(p_session, p_token);
  if not (info ->> 'ok')::boolean then return info; end if;
  if not (info ->> 'is_open')::boolean then
    return jsonb_build_object('ok', false, 'message', info ->> 'message');
  end if;
  select * into f from public._find_attendee(p_session, p_token, p_name, p_phone4, p_key);
  if not found or f.student_status <> 'enrolled' then
    return jsonb_build_object('ok', false, 'message', '출석할 수 없습니다. 관리자에게 문의해 주세요.');
  end if;

  v_status := 'present';   -- 지각 구분 없이 출석으로 기록

  -- QR 최초 출석은 감사 로그 생략(출석 테이블에 시각·방식이 남음). 이후 수정은 모두 기록됨.
  perform set_config('app.skip_audit', 'on', true);
  insert into public.attendance (session_id, student_id, status, method)
  values (p_session, f.student_id, v_status, 'qr')
  on conflict (session_id, student_id) do nothing
  returning status, checked_at into v_row;

  if v_row.status is null then
    select status, checked_at into v_row from public.attendance
     where session_id = p_session and student_id = f.student_id;
    return jsonb_build_object('ok', true, 'already', true, 'student_name', public.mask_name(f.student_name),
                              'status', v_row.status, 'checked_at', v_row.checked_at);
  end if;
  return jsonb_build_object('ok', true, 'already', false, 'student_name', public.mask_name(f.student_name),
                            'status', v_row.status, 'checked_at', v_row.checked_at);
end $$;

-- 목록에서 선택 방식: 회차의 수강생 목록 (가린 이름 · 전화 뒤 4자리 · 출석 여부만)
create or replace function public.get_roster_public(p_session uuid, p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare info jsonb; v_course uuid;
begin
  info := public.get_session_public(p_session, p_token);
  if not (info ->> 'ok')::boolean then return info; end if;
  if info ->> 'mode' <> 'pick' then
    return jsonb_build_object('ok', false, 'message', '이름과 전화번호 뒤 4자리를 입력해 주세요.');
  end if;
  select course_id into v_course from public.sessions where id = p_session;
  return jsonb_build_object('ok', true, 'students', coalesce((
    select jsonb_agg(jsonb_build_object('id', st.id, 'label', public.mask_name(st.name),
                                        'phone4', st.phone_last4, 'attended', a.id is not null)
                     order by st.name, st.phone_last4)
      from public.students st
      left join public.attendance a on a.session_id = p_session and a.student_id = st.id and a.status <> 'absent'
     where st.course_id = v_course and st.status = 'enrolled'), '[]'::jsonb));
end $$;

-- 목록에서 고른 사람 확인 → 이 휴대폰에 기억할 키를 돌려줌 (이후 출석은 키로 진행)
create or replace function public.pick_attendee(p_session uuid, p_token text, p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare info jsonb; st record; a record;
begin
  info := public.get_session_public(p_session, p_token);
  if not (info ->> 'ok')::boolean then return info; end if;
  select s.* into st from public.students s join public.sessions se on se.course_id = s.course_id
   where se.id = p_session and s.id = p_student and s.status = 'enrolled';
  if not found then
    return jsonb_build_object('ok', false, 'message', '목록을 다시 불러와 주세요.');
  end if;
  select status, checked_at into a from public.attendance where session_id = p_session and student_id = st.id;
  return jsonb_build_object('ok', true, 'key', st.personal_key, 'student_name', public.mask_name(st.name),
    'phone4', st.phone_last4, 'already', a.status is not null and a.status <> 'absent', 'status', a.status,
    'checked_at', a.checked_at, 'is_open', (info ->> 'is_open')::boolean, 'message', info ->> 'message');
end $$;

-- ---- 강의실 태블릿 (여러 사람이 한 기기로 출석) ----
-- 강의에 적힌 강의실 이름으로 강의실 목록을 맞춤 (2등급 이상)
create or replace function public.sync_rooms()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public._require_grade(2);
  insert into public.rooms (name)
  select distinct trim(location) from public.courses where coalesce(trim(location), '') <> ''
  on conflict (name) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.regenerate_room_token(p_room uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._require_grade(2);
  update public.rooms set kiosk_token = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
         updated_at = now() where id = p_room;
end $$;

-- 태블릿 화면 상태: 이 강의실의 오늘 회차와 지금 출석 가능한 회차
create or replace function public.kiosk_state(p_room_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r record; v_today date := (now() at time zone 'Asia/Seoul')::date; v_list jsonb;
begin
  select * into r from public.rooms where kiosk_token = p_room_token;
  if not found then
    return jsonb_build_object('ok', false, 'message', '태블릿 주소가 올바르지 않거나 바뀌었습니다. 관리자에게 문의해 주세요.');
  end if;
  select coalesce(jsonb_agg(x order by x->>'start_time'), '[]'::jsonb) into v_list from (
    select jsonb_build_object('session_id', se.id, 'course_title', c.title, 'session_no', se.session_no,
             'start_time', to_char(se.start_time, 'HH24:MI'), 'end_time', to_char(se.end_time, 'HH24:MI'),
             'is_open', (public.get_session_public(se.id, se.qr_token) ->> 'is_open')::boolean,
             'is_break', public.is_break(c.id, se.session_date)) as x
      from public.sessions se join public.courses c on c.id = se.course_id
     where trim(c.location) = r.name and se.session_date = v_today) q;
  return jsonb_build_object('ok', true, 'room', r.name, 'today', v_today, 'sessions', v_list);
end $$;

-- 내부: 태블릿 주소 + 회차가 맞고 지금 출석 가능한지
create or replace function public._kiosk_session(p_room_token text, p_session uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare se record; info jsonb;
begin
  select s.id, s.qr_token, s.course_id into se
    from public.sessions s join public.courses c on c.id = s.course_id
    join public.rooms r on r.name = trim(c.location)
   where r.kiosk_token = p_room_token and s.id = p_session;
  if not found then
    return jsonb_build_object('ok', false, 'message', '이 강의실의 강의가 아닙니다. 화면을 새로 고쳐 주세요.');
  end if;
  info := public.get_session_public(se.id, se.qr_token);
  return info || jsonb_build_object('course_id', se.course_id);
end $$;

-- 태블릿 수강생 목록 (가린 이름 · 전화 뒤 4자리 · 출석 여부)
create or replace function public.kiosk_roster(p_room_token text, p_session uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare info jsonb;
begin
  info := public._kiosk_session(p_room_token, p_session);
  if not (info ->> 'ok')::boolean then return info; end if;
  return jsonb_build_object('ok', true, 'is_open', (info ->> 'is_open')::boolean, 'message', info ->> 'message',
    'students', coalesce((
      select jsonb_agg(jsonb_build_object('id', st.id, 'label', public.mask_name(st.name),
                                          'phone4', st.phone_last4, 'attended', a.id is not null)
                       order by st.name, st.phone_last4)
        from public.students st
        left join public.attendance a on a.session_id = p_session and a.student_id = st.id and a.status <> 'absent'
       where st.course_id = (info ->> 'course_id')::uuid and st.status = 'enrolled'), '[]'::jsonb));
end $$;

-- 태블릿 출석 (한 번만, 이후 변경은 관리자만)
create or replace function public.kiosk_check_in(p_room_token text, p_session uuid, p_student uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare info jsonb; st record; v_row record;
begin
  info := public._kiosk_session(p_room_token, p_session);
  if not (info ->> 'ok')::boolean then return info; end if;
  if not (info ->> 'is_open')::boolean then
    return jsonb_build_object('ok', false, 'message', coalesce(info ->> 'message', '지금은 출석할 수 없습니다.'));
  end if;
  select * into st from public.students
   where id = p_student and course_id = (info ->> 'course_id')::uuid and status = 'enrolled';
  if not found then return jsonb_build_object('ok', false, 'message', '목록을 새로 고쳐 주세요.'); end if;
  perform set_config('app.skip_audit', 'on', true);
  insert into public.attendance (session_id, student_id, status, method)
  values (p_session, st.id, 'present', 'kiosk')
  on conflict (session_id, student_id) do nothing
  returning status, checked_at into v_row;
  if v_row.status is null then
    select status, checked_at into v_row from public.attendance where session_id = p_session and student_id = st.id;
    return jsonb_build_object('ok', true, 'already', true, 'student_name', public.mask_name(st.name),
                              'phone4', st.phone_last4, 'status', v_row.status, 'checked_at', v_row.checked_at);
  end if;
  return jsonb_build_object('ok', true, 'already', false, 'student_name', public.mask_name(st.name),
                            'phone4', st.phone_last4, 'status', v_row.status, 'checked_at', v_row.checked_at);
end $$;

-- ---------------------------------------------------------------------
-- 5. 관리자 RPC
-- ---------------------------------------------------------------------

-- 가입 승인/거절/등급 변경 (1등급 전용, 본인 변경 불가)
create or replace function public.admin_set(p_target uuid, p_status text, p_grade int)
returns void language plpgsql security definer set search_path = public as $$
declare v_old public.admins; v_new public.admins;
begin
  perform public._require_grade(1);
  if p_target = auth.uid() then
    raise exception '본인의 상태/등급은 변경할 수 없습니다';
  end if;
  if p_status not in ('pending','approved','rejected','disabled') then
    raise exception '잘못된 상태값: %', p_status;
  end if;
  if p_status = 'approved' and (p_grade is null or p_grade not in (1,2,3,4)) then
    raise exception '승인 시 등급(1,2,3,4)을 지정해야 합니다';
  end if;
  select * into v_old from public.admins where id = p_target;
  if not found then raise exception '대상을 찾을 수 없습니다'; end if;

  update public.admins
     set status = p_status,
         grade  = case when p_status = 'approved' then p_grade::smallint else grade end,
         approved_by = case when p_status = 'approved' then auth.uid() else approved_by end,
         approved_at = case when p_status = 'approved' then now() else approved_at end
   where id = p_target
   returning * into v_new;

  insert into public.audit_logs (table_name, record_id, action, actor_id, actor_email, actor_name,
                                 old_data, new_data, summary)
  select 'admins', p_target::text, 'ADMIN', a.id, a.email, a.name,
         jsonb_build_object('status', v_old.status, 'grade', v_old.grade),
         jsonb_build_object('status', v_new.status, 'grade', v_new.grade),
         coalesce(v_new.username, v_new.email) || ' → ' || p_status || coalesce(' / ' || v_new.grade || '등급', '')
    from public.admins a where a.id = auth.uid();
end $$;

-- ---- 아이디/비밀번호 찾기 (이메일 없이) ----
-- 아이디 찾기: 이름 + 전화번호 뒤 4자리 → 가려진 아이디
create or replace function public.find_admin_id(p_name text, p_phone4 text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ok', true, 'ids', coalesce(jsonb_agg(
           left(username, 2) || repeat('*', greatest(length(username) - 2, 2))), '[]'::jsonb))
    from public.admins
   where regexp_replace(name, '\s', '', 'g') = regexp_replace(coalesce(p_name, ''), '\s', '', 'g')
     and right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 4) = regexp_replace(coalesce(p_phone4, ''), '\D', '', 'g')
     and length(regexp_replace(coalesce(p_phone4, ''), '\D', '', 'g')) = 4
$$;

-- 비밀번호 초기화 요청: 아이디 + 이름 + 전화 뒤 4자리 확인 후 1등급에게 요청 (결과는 항상 같은 안내)
create or replace function public.request_password_reset(p_username text, p_name text, p_phone4 text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from public.admins
   where lower(username) = lower(trim(coalesce(p_username, '')))
     and regexp_replace(name, '\s', '', 'g') = regexp_replace(coalesce(p_name, ''), '\s', '', 'g')
     and right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 4) = regexp_replace(coalesce(p_phone4, ''), '\D', '', 'g');
  if v_id is not null and not exists (
       select 1 from public.password_reset_requests where admin_id = v_id and status = 'open') then
    insert into public.password_reset_requests (admin_id) values (v_id);
  end if;
  return jsonb_build_object('ok', true, 'message',
    '입력하신 정보가 맞으면 1등급 관리자에게 초기화 요청이 전달됩니다. 1등급 관리자에게 임시 비밀번호를 받아 로그인해 주세요.');
end $$;

-- 비밀번호 초기화 (1등급 전용): 임시 비밀번호 설정 + 다음 로그인 시 변경 강제
create or replace function public.admin_reset_password(p_target uuid, p_temp_password text)
returns void language plpgsql volatile security definer set search_path = public, extensions as $$
begin
  perform public._require_grade(1);
  if p_target = auth.uid() then raise exception '본인 비밀번호는 [비밀번호 변경]에서 바꿔 주세요'; end if;
  if length(coalesce(p_temp_password, '')) < 8 then raise exception '임시 비밀번호는 8자 이상이어야 합니다'; end if;
  update auth.users
     set encrypted_password = extensions.crypt(p_temp_password, extensions.gen_salt('bf')),
         updated_at = now()
   where id = p_target;
  if not found then raise exception '대상을 찾을 수 없습니다'; end if;
  update public.admins set must_change_pw = true where id = p_target;
  update public.password_reset_requests
     set status = 'done', handled_by = auth.uid(), handled_at = now()
   where admin_id = p_target and status = 'open';
  insert into public.audit_logs (table_name, record_id, action, actor_id, actor_email, actor_name, summary)
  select 'admins', p_target::text, 'ADMIN', a.id, a.email, a.name,
         (select coalesce(username, email) from public.admins where id = p_target) || ' 비밀번호 초기화(임시 비밀번호 발급)'
    from public.admins a where a.id = auth.uid();
end $$;

-- 초기화 요청 닫기 (1등급)
create or replace function public.dismiss_password_reset(p_request bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._require_grade(1);
  update public.password_reset_requests set status = 'dismissed', handled_by = auth.uid(), handled_at = now()
   where id = p_request;
end $$;

-- 본인이 새 비밀번호로 바꾼 뒤 '변경 필요' 표시 해제
create or replace function public.clear_must_change_pw()
returns void language sql security definer set search_path = public as $$
  update public.admins set must_change_pw = false where id = auth.uid()
$$;

-- ---- 4등급: 담당 강좌의 출석만 ----
-- 담당 강좌 지정 (1등급)
create or replace function public.set_admin_courses(p_admin uuid, p_courses uuid[])
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._require_grade(1);
  delete from public.admin_courses where admin_id = p_admin and not (course_id = any(coalesce(p_courses, '{}')));
  insert into public.admin_courses (admin_id, course_id)
  select p_admin, c from unnest(coalesce(p_courses, '{}')) c
  on conflict (admin_id, course_id) do nothing;
end $$;

-- 이 강좌를 다룰 수 있는가: 1~3등급 전체, 4등급은 담당 강좌만
create or replace function public.can_course(p_course uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.has_grade(3) or exists (
    select 1 from public.admins a join public.admin_courses ac on ac.admin_id = a.id
     where a.id = auth.uid() and a.status = 'approved' and a.grade = 4 and ac.course_id = p_course)
$$;

create or replace function public._require_course(p_course uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if p_course is null or not public.can_course(p_course) then
    raise exception '담당 강좌가 아닙니다' using errcode = '42501';
  end if;
end $$;

-- 내 담당 강좌 목록
create or replace function public.g4_courses()
returns table (course_id uuid, title text, location text)
language sql stable security definer set search_path = public as $$
  select c.id, c.title, c.location from public.courses c
   where public.can_course(c.id) and public.my_grade() is not null
   order by c.title
$$;

-- 담당 강좌의 회차
create or replace function public.g4_sessions(p_course uuid)
returns table (session_id uuid, session_no int, session_date date, start_time time, end_time time, is_break boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_course(p_course);
  return query select se.id, se.session_no, se.session_date, se.start_time, se.end_time, public.is_break(se.course_id, se.session_date)
                 from public.sessions se where se.course_id = p_course order by se.session_date, se.start_time;
end $$;

-- 회차 출석부: 이름 · 전화번호 · 출석 여부만
create or replace function public.g4_roster(p_session uuid)
returns table (student_id uuid, name text, phone text, attended boolean, checked_at timestamptz, method text)
language plpgsql stable security definer set search_path = public as $$
declare v_course uuid;
begin
  select course_id into v_course from public.sessions where id = p_session;
  perform public._require_course(v_course);
  return query select st.id, st.name, st.phone, (a.id is not null and a.status <> 'absent'), a.checked_at, a.method
                 from public.students st
                 left join public.attendance a on a.session_id = p_session and a.student_id = st.id
                where st.course_id = v_course and st.status = 'enrolled'
                order by st.name;
end $$;

-- 출석 변경 (출석 / 취소)
create or replace function public.g4_set_attendance(p_session uuid, p_student uuid, p_present boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_course uuid;
begin
  select course_id into v_course from public.sessions where id = p_session;
  perform public._require_course(v_course);
  if not exists (select 1 from public.students where id = p_student and course_id = v_course and status = 'enrolled') then
    raise exception '이 강좌의 수강생이 아닙니다';
  end if;
  if p_present then
    insert into public.attendance (session_id, student_id, status, method)
    values (p_session, p_student, 'present', 'admin')
    on conflict (session_id, student_id) do update set status = 'present', method = 'admin'
      where public.attendance.status <> 'present';
  else
    delete from public.attendance where session_id = p_session and student_id = p_student;
  end if;
end $$;

-- 대기순번 재정렬
create or replace function public._renumber_waiting(p_course uuid)
returns void language sql security definer set search_path = public as $$
  update public.students s set wait_order = r.rn
    from (select id, row_number() over (order by wait_order nulls last, created_at) rn
            from public.students where course_id = p_course and status = 'waiting') r
   where s.id = r.id and s.wait_order is distinct from r.rn;
  update public.students set wait_order = null
   where course_id = p_course and status <> 'waiting' and wait_order is not null;
$$;

-- 상태 변경 (수강/대기/취소) - 대기로 보내면 맨 뒤 순번
create or replace function public.set_student_status(p_student uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare v_course uuid;
begin
  perform public._require_grade(2);
  select course_id into v_course from public.students where id = p_student;
  if v_course is null then raise exception '수강생을 찾을 수 없습니다'; end if;
  update public.students
     set status = p_status,
         wait_order = case when p_status = 'waiting'
           then (select coalesce(max(wait_order),0) + 1 from public.students
                  where course_id = v_course and status = 'waiting')
           else null end
   where id = p_student and status is distinct from p_status;
  perform public._renumber_waiting(v_course);
end $$;

-- 다음 대기자 승격 (결원 발생 시)
create or replace function public.promote_next(p_course uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_name text;
begin
  perform public._require_grade(2);
  select id, name into v_id, v_name from public.students
   where course_id = p_course and status = 'waiting'
   order by wait_order nulls last, created_at limit 1;
  if v_id is null then return jsonb_build_object('ok', false, 'message', '대기자가 없습니다'); end if;
  perform public.set_student_status(v_id, 'enrolled');
  return jsonb_build_object('ok', true, 'student_id', v_id, 'name', v_name);
end $$;

-- 대기 순서 위/아래 이동 (p_dir: -1 위, +1 아래)
create or replace function public.move_waiting(p_student uuid, p_dir int)
returns void language plpgsql security definer set search_path = public as $$
declare me record; other record;
begin
  perform public._require_grade(2);
  select * into me from public.students where id = p_student and status = 'waiting';
  if not found then raise exception '대기자가 아닙니다'; end if;
  select * into other from public.students
   where course_id = me.course_id and status = 'waiting'
     and wait_order = me.wait_order + sign(p_dir)::int;
  if not found then return; end if;
  update public.students set wait_order = other.wait_order where id = me.id;
  update public.students set wait_order = me.wait_order    where id = other.id;
end $$;

-- 명단 일괄 업로드: 강의 / 회차 / 수강생·대기자 자동 생성 (한 트랜잭션)
-- p_data = {"courses":[{"title","instructor","location","capacity",
--            "sessions":[{"date":"2026-03-02","start":"10:00","end":"12:00"}],
--            "students":[{"name","is_resident","dong","birth_year","gender","phone","status","wait_order"}]}]}
create or replace function public.import_roster(p_data jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c jsonb; s jsonb; st jsonb; v_course uuid; v_status text; v_enrolled int; v_cap int;
  n_courses int := 0; n_sessions int := 0; n_students int := 0; n_waiting int := 0;
begin
  perform public._require_grade(2);
  perform set_config('app.skip_audit', 'on', true);   -- 대량 입력은 요약 1건만 기록

  for c in select * from jsonb_array_elements(coalesce(p_data -> 'courses', '[]'::jsonb)) loop
    continue when coalesce(trim(c ->> 'title'), '') = '';
    insert into public.courses (title, instructor, location, capacity, completion_rate)
    values (trim(c ->> 'title'), nullif(c ->> 'instructor',''), nullif(c ->> 'location',''),
            coalesce(nullif(c ->> 'capacity','')::int, 30), nullif(c ->> 'completion_rate','')::int)
    on conflict (title) do update
       set instructor = coalesce(excluded.instructor, courses.instructor),
           location   = coalesce(excluded.location,   courses.location),
           completion_rate = coalesce(excluded.completion_rate, courses.completion_rate),
           capacity   = case when nullif(c ->> 'capacity','') is null then courses.capacity
                             else excluded.capacity end
    returning id, capacity into v_course, v_cap;
    n_courses := n_courses + 1;

    for s in select * from jsonb_array_elements(coalesce(c -> 'sessions', '[]'::jsonb)) loop
      continue when public.is_break(v_course, (s ->> 'date')::date);   -- 휴강 날짜는 건너뜀
      insert into public.sessions (course_id, session_date, start_time, end_time)
      values (v_course, (s ->> 'date')::date, (s ->> 'start')::time,
              coalesce(nullif(s ->> 'end','')::time, (s ->> 'start')::time + interval '2 hour'))
      on conflict (course_id, session_date, start_time) do update set end_time = excluded.end_time;
      n_sessions := n_sessions + 1;
    end loop;

    -- 회차 번호 재부여(날짜·시간순)
    update public.sessions se set session_no = r.rn
      from (select id, row_number() over (order by session_date, start_time) rn
              from public.sessions where course_id = v_course) r
     where se.id = r.id;

    for st in select * from jsonb_array_elements(coalesce(c -> 'students', '[]'::jsonb)) loop
      continue when coalesce(trim(st ->> 'name'), '') = '';
      v_status := nullif(st ->> 'status', '');
      if v_status is null then        -- 상태가 비어 있으면 정원 기준 자동 배정
        select count(*) into v_enrolled from public.students
         where course_id = v_course and status = 'enrolled';
        v_status := case when v_enrolled < v_cap then 'enrolled' else 'waiting' end;
      end if;
      insert into public.students (course_id, name, is_resident, dong, birth_year, gender, phone, status, wait_order)
      values (v_course, trim(st ->> 'name'),
              coalesce((st ->> 'is_resident')::boolean, false),
              nullif(st ->> 'dong',''),
              nullif(st ->> 'birth_year','')::int,
              nullif(st ->> 'gender',''),
              coalesce(st ->> 'phone',''),
              v_status,
              case when v_status = 'waiting'
                   then coalesce(nullif(st ->> 'wait_order','')::int,
                                 (select coalesce(max(wait_order),0) + 1 from public.students
                                   where course_id = v_course and status = 'waiting'))
              end)
      on conflict (course_id, name, phone) do update
         set is_resident = students.is_resident or excluded.is_resident,
             dong = coalesce(excluded.dong, students.dong),
             birth_year = excluded.birth_year, gender = excluded.gender,
             status = excluded.status, wait_order = excluded.wait_order;
      n_students := n_students + 1;
      if v_status = 'waiting' then n_waiting := n_waiting + 1; end if;
    end loop;
    perform public._renumber_waiting(v_course);
  end loop;

  -- 업로드한 강의실은 강의실 태블릿 목록에도 자동 등록
  insert into public.rooms (name)
  select distinct trim(e.value ->> 'location') from jsonb_array_elements(coalesce(p_data -> 'courses', '[]'::jsonb)) as e(value)
   where coalesce(trim(e.value ->> 'location'), '') <> ''
  on conflict (name) do nothing;

  insert into public.audit_logs (table_name, action, actor_id, actor_email, actor_name, summary, new_data)
  select 'students', 'IMPORT', a.id, a.email, a.name,
         format('명단 업로드: 강의 %s개, 회차 %s개, 명단 %s명(대기 %s명)', n_courses, n_sessions, n_students, n_waiting),
         jsonb_build_object('courses', n_courses, 'sessions', n_sessions, 'students', n_students, 'waiting', n_waiting)
    from public.admins a where a.id = auth.uid();

  return jsonb_build_object('courses', n_courses, 'sessions', n_sessions,
                            'students', n_students, 'waiting', n_waiting);
end $$;

-- 서대문구민 확인 (3등급 이상): 구민 여부·행정동만 변경 가능
--   → 트리거가 동일인(이름+전화번호)의 다른 강좌 명단에도 자동 반영
create or replace function public.set_resident(p_student uuid, p_is_resident boolean, p_dong text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._require_grade(3);
  update public.students
     set is_resident = coalesce(p_is_resident, false),
         dong = coalesce(nullif(trim(p_dong), ''), dong)
   where id = p_student;
  if not found then raise exception '수강생을 찾을 수 없습니다'; end if;
end $$;

-- QR 토큰 재발급 (분실·유출 시)
create or replace function public.regenerate_qr(p_session uuid)
returns text language plpgsql security definer set search_path = public as $$
declare v text := replace(gen_random_uuid()::text, '-', '');
begin
  perform public._require_grade(2);
  update public.sessions set qr_token = v where id = p_session;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- 6. 전체 내려받기 / 복구 / 전체 삭제 / 삭제 되돌리기
-- ---------------------------------------------------------------------

-- 전체 데이터 JSON (복원용 형식). 1~2등급 또는 service_role(GitHub Actions)
create or replace function public.export_all()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  -- service_role: 예전 service_role 키, 새 secret 키(sb_secret_…) 모두 이 역할로 들어옴
  if not (public.has_grade(2) or coalesce(auth.role(), '') = 'service_role'
          or coalesce(current_setting('role', true), '') = 'service_role') then
    raise exception '권한이 없습니다' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'app', '인생케어 출석부', 'version', 1, 'created_at', now(),
    'tables', jsonb_build_object(
      'courses',    coalesce((select jsonb_agg(to_jsonb(x) order by x.title) from public.courses x), '[]'::jsonb),
      'sessions',   coalesce((select jsonb_agg(to_jsonb(x) order by x.session_date, x.start_time) from public.sessions x), '[]'::jsonb),
      'students',   coalesce((select jsonb_agg(to_jsonb(x) - 'phone_last4' - 'person_key' order by x.course_id, x.status, x.wait_order, x.name) from public.students x), '[]'::jsonb),
      'attendance', coalesce((select jsonb_agg(to_jsonb(x)) from public.attendance x), '[]'::jsonb),
      'breaks',     coalesce((select jsonb_agg(to_jsonb(x) order by x.start_date) from public.breaks x), '[]'::jsonb),
      'admin_courses', coalesce((select jsonb_agg(to_jsonb(x)) from public.admin_courses x), '[]'::jsonb),
      'app_settings', coalesce((select to_jsonb(x) from public.app_settings x where id = 1), '{}'::jsonb)
    ));
end $$;

-- 테이블별 UPSERT 도우미 (복구 · 되돌리기 공용)
drop function if exists public._upsert_rows(text, jsonb);
-- p_skip = true: 다른 유일 조건(같은 이름+전화, 같은 회차+수강생 등)과 겹치는 행은 건너뜀 (삭제 되돌리기용)
create or replace function public._upsert_rows(p_table text, p_rows jsonb, p_skip boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0;
begin
  if p_skip then
    p_rows := coalesce(p_rows, '[]'::jsonb);
    if p_table = 'students' then
      p_rows := (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p_rows) e
                  where not exists (select 1 from public.students x where x.id <> (e->>'id')::uuid
                     and x.course_id = (e->>'course_id')::uuid and x.name = e->>'name' and x.phone = coalesce(e->>'phone','')));
    elsif p_table = 'sessions' then
      p_rows := (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p_rows) e
                  where not exists (select 1 from public.sessions x where x.id <> (e->>'id')::uuid
                     and x.course_id = (e->>'course_id')::uuid and x.session_date = (e->>'session_date')::date and x.start_time = (e->>'start_time')::time));
    elsif p_table = 'courses' then
      p_rows := (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p_rows) e
                  where not exists (select 1 from public.courses x where x.id <> (e->>'id')::uuid and x.title = e->>'title'));
    elsif p_table = 'attendance' then
      p_rows := (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p_rows) e
                  where not exists (select 1 from public.attendance x where x.id <> (e->>'id')::uuid
                     and x.session_id = (e->>'session_id')::uuid and x.student_id = (e->>'student_id')::uuid)
                    and exists (select 1 from public.students y where y.id = (e->>'student_id')::uuid)
                    and exists (select 1 from public.sessions z where z.id = (e->>'session_id')::uuid));
    end if;
  end if;
  p_rows := coalesce(p_rows, '[]'::jsonb);
  if p_table = 'courses' then
    insert into public.courses (id, title, instructor, location, capacity, completion_rate, memo, created_at, updated_at)
    select id, title, instructor, location, coalesce(capacity,30), completion_rate, memo, coalesce(created_at,now()), coalesce(updated_at,now())
      from jsonb_populate_recordset(null::public.courses, p_rows)
    on conflict (id) do update set title = excluded.title, instructor = excluded.instructor,
       location = excluded.location, capacity = excluded.capacity, completion_rate = excluded.completion_rate, memo = excluded.memo;
  elsif p_table = 'sessions' then
    insert into public.sessions (id, course_id, session_no, session_date, start_time, end_time, qr_token, created_at, updated_at)
    select id, course_id, session_no, session_date, start_time, end_time,
           coalesce(qr_token, replace(gen_random_uuid()::text,'-','')), coalesce(created_at,now()), coalesce(updated_at,now())
      from jsonb_populate_recordset(null::public.sessions, p_rows)
    on conflict (id) do update set course_id = excluded.course_id, session_no = excluded.session_no,
       session_date = excluded.session_date, start_time = excluded.start_time,
       end_time = excluded.end_time, qr_token = excluded.qr_token;
  elsif p_table = 'students' then
    insert into public.students (id, course_id, name, is_resident, dong, birth_year, gender, phone,
                                 status, wait_order, personal_key, memo, created_at, updated_at)
    select id, course_id, name, coalesce(is_resident,false), dong, birth_year, gender, coalesce(phone,''),
           coalesce(status,'enrolled'), wait_order, coalesce(personal_key, replace(gen_random_uuid()::text,'-','')),
           memo, coalesce(created_at,now()), coalesce(updated_at,now())
      from jsonb_populate_recordset(null::public.students, (select coalesce(jsonb_agg(e - 'phone_last4' - 'person_key'), '[]'::jsonb) from jsonb_array_elements(p_rows) e))
    on conflict (id) do update set course_id = excluded.course_id, name = excluded.name,
       is_resident = excluded.is_resident, dong = excluded.dong, birth_year = excluded.birth_year,
       gender = excluded.gender, phone = excluded.phone, status = excluded.status,
       wait_order = excluded.wait_order, personal_key = excluded.personal_key, memo = excluded.memo;
  elsif p_table = 'attendance' then
    insert into public.attendance (id, session_id, student_id, status, method, checked_at, memo, updated_at)
    select id, session_id, student_id, coalesce(status,'present'), coalesce(method,'admin'),
           coalesce(checked_at,now()), memo, coalesce(updated_at,now())
      from jsonb_populate_recordset(null::public.attendance, p_rows)
    on conflict (id) do update set session_id = excluded.session_id, student_id = excluded.student_id,
       status = excluded.status, method = excluded.method, checked_at = excluded.checked_at, memo = excluded.memo;
  elsif p_table = 'admin_courses' then   -- 존재하는 관리자·강좌만
    insert into public.admin_courses (id, admin_id, course_id, created_at)
    select r.id, r.admin_id, r.course_id, coalesce(r.created_at, now())
      from jsonb_populate_recordset(null::public.admin_courses, p_rows) r
     where exists (select 1 from public.admins a where a.id = r.admin_id)
       and exists (select 1 from public.courses c where c.id = r.course_id)
    on conflict do nothing;
  elsif p_table = 'breaks' then
    insert into public.breaks (id, course_id, start_date, end_date, reason, created_at, updated_at)
    select id, course_id, start_date, end_date, reason, coalesce(created_at,now()), coalesce(updated_at,now())
      from jsonb_populate_recordset(null::public.breaks, p_rows)
    on conflict (id) do update set course_id = excluded.course_id, start_date = excluded.start_date,
       end_date = excluded.end_date, reason = excluded.reason;
  else
    raise exception '알 수 없는 테이블: %', p_table;
  end if;
  get diagnostics n = row_count;
  return n;
end $$;

-- '복구' 버튼: 백업 JSON 을 DB에 다시 입력 (1등급 전용, 한 트랜잭션)
--   p_mode = 'replace' : 현재 데이터를 지우고 백업 시점으로 완전 복원(권장)
--   p_mode = 'merge'   : 현재 데이터 유지 + 백업 데이터 UPSERT
create or replace function public.restore_backup(p_backup jsonb, p_mode text default 'replace', p_label text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t jsonb := p_backup -> 'tables'; nc int; ns int; nst int; na int;
        v_keep_ac jsonb := (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.admin_courses x);  -- 현재 담당 강좌 지정 보존
begin
  perform public._require_grade(1);
  if t is null or jsonb_typeof(t -> 'courses') <> 'array' then
    raise exception '올바른 인생케어 출석부 백업 파일이 아닙니다';
  end if;
  if p_mode not in ('replace','merge') then raise exception '잘못된 복구 방식: %', p_mode; end if;

  perform set_config('app.skip_audit', 'on', true);
  if p_mode = 'replace' then
    delete from public.attendance where true;
    delete from public.students   where true;
    delete from public.sessions   where true;
    delete from public.breaks     where true;
    delete from public.courses    where true;
  end if;
  -- 병합: 백업 이후 새로 생긴 같은 항목(같은 강의명·이름+전화·회차+수강생)은 현재 것을 유지
  nc  := public._upsert_rows('courses',    t -> 'courses',    p_mode = 'merge');
  ns  := public._upsert_rows('sessions',   t -> 'sessions',   p_mode = 'merge');
  nst := public._upsert_rows('students',   t -> 'students',   p_mode = 'merge');
  na  := public._upsert_rows('attendance', t -> 'attendance', p_mode = 'merge');
  perform public._upsert_rows('breaks', t -> 'breaks');
  perform public._upsert_rows('admin_courses', t -> 'admin_courses');
  perform public._upsert_rows('admin_courses', v_keep_ac);   -- 관리자 설정(담당 강좌)은 복구 후에도 유지

  if jsonb_typeof(t -> 'app_settings') = 'object' and (t -> 'app_settings') ? 'id' then
    update public.app_settings x set
      checkin_open_before_min = coalesce((t->'app_settings'->>'checkin_open_before_min')::int, x.checkin_open_before_min),
      checkin_close_after_min = coalesce((t->'app_settings'->>'checkin_close_after_min')::int, x.checkin_close_after_min),
      late_after_min          = coalesce((t->'app_settings'->>'late_after_min')::int, x.late_after_min),
      enforce_checkin_window  = coalesce((t->'app_settings'->>'enforce_checkin_window')::boolean, x.enforce_checkin_window),
      checkin_mode            = coalesce(t->'app_settings'->>'checkin_mode', x.checkin_mode),
      completion_rate         = coalesce((t->'app_settings'->>'completion_rate')::int, x.completion_rate)
     where id = 1;
  end if;

  insert into public.audit_logs (table_name, action, actor_id, actor_email, actor_name, summary, new_data)
  select '*', 'BACKUP_RESTORE', a.id, a.email, a.name,
         format('백업 복구(%s): %s — 강의 %s, 회차 %s, 명단 %s, 출석 %s',
                case p_mode when 'replace' then '완전 복원' else '병합' end,
                coalesce(p_label, p_backup ->> 'created_at'), nc, ns, nst, na),
         jsonb_build_object('mode', p_mode, 'label', p_label, 'backup_created_at', p_backup ->> 'created_at')
    from public.admins a where a.id = auth.uid();

  return jsonb_build_object('courses', nc, 'sessions', ns, 'students', nst, 'attendance', na);
end $$;

-- 큰 백업 복구용: 백업을 여러 조각으로 나눠 올린 뒤 한 번에(한 트랜잭션) 복구
--  (1년치처럼 백업이 커도 요청 1건이 작아서 안정적)
create table if not exists public.restore_chunks (
  restore_id uuid not null,
  seq        int  not null,
  part       jsonb not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  primary key (restore_id, seq)
);
alter table public.restore_chunks enable row level security;   -- 정책 없음 = 함수로만 접근
revoke all on public.restore_chunks from anon, authenticated;

create or replace function public.restore_stage(p_restore uuid, p_seq int, p_part jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._require_grade(1);
  delete from public.restore_chunks where created_at < now() - interval '1 day';   -- 오래된 조각 정리
  insert into public.restore_chunks (restore_id, seq, part, created_by)
  values (p_restore, p_seq, p_part, auth.uid())
  on conflict (restore_id, seq) do update set part = excluded.part;
end $$;

create or replace function public.restore_commit(p_restore uuid, p_mode text default 'replace', p_label text default null, p_created_at text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_tables jsonb := '{}'::jsonb; k text; v jsonb; r jsonb;
begin
  perform public._require_grade(1);
  if not exists (select 1 from public.restore_chunks where restore_id = p_restore and created_by = auth.uid()) then
    raise exception '올린 백업 조각이 없습니다. 다시 시도해 주세요.';
  end if;
  for k in select distinct key from public.restore_chunks c, jsonb_each(c.part) e where c.restore_id = p_restore loop
    if k = 'app_settings' then
      select part -> 'app_settings' into v from public.restore_chunks where restore_id = p_restore and part ? 'app_settings' order by seq limit 1;
    else
      select coalesce(jsonb_agg(el order by c.seq), '[]'::jsonb) into v
        from public.restore_chunks c, jsonb_array_elements(c.part -> k) el
       where c.restore_id = p_restore and jsonb_typeof(c.part -> k) = 'array';
    end if;
    v_tables := v_tables || jsonb_build_object(k, v);
  end loop;
  if not (v_tables ? 'courses') then v_tables := v_tables || '{"courses":[]}'::jsonb; end if;
  r := public.restore_backup(jsonb_build_object('tables', v_tables, 'created_at', p_created_at), p_mode, p_label);
  delete from public.restore_chunks where restore_id = p_restore;
  return r;
end $$;

-- 전체 삭제 (1등급 전용, 확인 문구 '전체삭제'). 관리자 계정/등급·감사로그는 유지.
-- ※ 화면에서 실행 직전 자동 백업을 Storage 에 저장한 뒤 호출합니다.
create or replace function public.purge_all(p_confirm text, p_backup_path text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare nc int; nst int;
begin
  perform public._require_grade(1);
  if p_confirm is distinct from '전체삭제' then
    raise exception '확인 문구가 일치하지 않습니다';
  end if;
  select count(*) into nc from public.courses;
  select count(*) into nst from public.students;
  perform set_config('app.skip_audit', 'on', true);
  delete from public.attendance where true;
  delete from public.students   where true;
  delete from public.sessions   where true;
  delete from public.breaks     where true;
  delete from public.courses    where true;

  insert into public.audit_logs (table_name, action, actor_id, actor_email, actor_name, summary)
  select '*', 'PURGE', a.id, a.email, a.name,
         format('전체 삭제: 강의 %s개, 명단 %s명 (사전 백업: %s)', nc, nst, coalesce(p_backup_path, '없음'))
    from public.admins a where a.id = auth.uid();
  return jsonb_build_object('courses', nc, 'students', nst);
end $$;

-- 완전 파기 (1등급 전용, 확인 문구 '완전파기'): 개인정보 보유 기간 종료 등
--  - 강의·회차·휴강·명단·출석·담당 강좌 지정 삭제
--  - 수정 기록(감사 로그) 중 명단·출석 등 개인정보가 담긴 기록 삭제
--  - 복구용 임시 조각 삭제
--  - 남기는 것: 관리자 계정·등급, 설정, 관리자 관련 기록, '언제 누가 파기했는지' 기록
--  - Supabase Storage 의 백업 파일은 화면에서 Storage API 로 삭제한 뒤 destroy_finish 로 기록
create or replace function public.destroy_all(p_confirm text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare nc int; nst int; na int; nl int; v_log bigint;
begin
  perform public._require_grade(1);
  if p_confirm is distinct from '완전파기' then
    raise exception '확인 문구가 일치하지 않습니다';
  end if;
  select count(*) into nc from public.courses;
  select count(*) into nst from public.students;
  select count(*) into na from public.attendance;
  perform set_config('app.skip_audit', 'on', true);
  delete from public.attendance    where true;
  delete from public.students      where true;
  delete from public.sessions      where true;
  delete from public.breaks        where true;
  delete from public.admin_courses where true;
  delete from public.courses       where true;
  delete from public.restore_chunks where true;
  delete from public.audit_logs where table_name not in ('admins', 'app_settings');
  get diagnostics nl = row_count;

  insert into public.audit_logs (table_name, action, actor_id, actor_email, actor_name, summary, new_data)
  select '*', 'DESTROY', a.id, a.email, a.name,
         format('완전 파기: 강의 %s개, 명단 %s명, 출석 %s건, 수정 기록 %s건 삭제 (저장소 백업 삭제 진행 중)', nc, nst, na, nl),
         jsonb_build_object('courses', nc, 'students', nst, 'attendance', na, 'audit_logs', nl)
    from public.admins a where a.id = auth.uid()
  returning id into v_log;
  return jsonb_build_object('log_id', v_log, 'courses', nc, 'students', nst, 'attendance', na, 'audit_logs', nl);
end $$;

-- 완전 파기 후 저장소 백업 삭제 결과 기록
create or replace function public.destroy_finish(p_log_id bigint, p_files_deleted int, p_files_failed int)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._require_grade(1);
  update public.audit_logs
     set summary = replace(summary, '(저장소 백업 삭제 진행 중)',
                   format('저장소 백업 %s개 삭제%s', p_files_deleted,
                          case when p_files_failed > 0 then format(', 실패 %s개(다시 시도 필요)', p_files_failed) else '' end)),
         new_data = coalesce(new_data, '{}'::jsonb) || jsonb_build_object('files_deleted', p_files_deleted, 'files_failed', p_files_failed)
   where id = p_log_id and action = 'DESTROY';
end $$;

-- 감사 로그의 삭제(DELETE) 기록 되돌리기: 같은 작업(트랜잭션)에서 함께 삭제된 하위 항목까지 복원
create or replace function public.undo_delete(p_log_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_txid bigint; tbl text; n int; total int := 0;
begin
  perform public._require_grade(1);
  select txid into v_txid from public.audit_logs where id = p_log_id and action = 'DELETE';
  if v_txid is null then raise exception '되돌릴 수 있는 삭제 기록이 아닙니다'; end if;

  foreach tbl in array array['courses','breaks','sessions','students','attendance','admin_courses'] loop
    n := public._upsert_rows(tbl,
          (select coalesce(jsonb_agg(old_data), '[]'::jsonb) from public.audit_logs
            where txid = v_txid and action = 'DELETE' and table_name = tbl), true);
    total := total + n;
  end loop;

  insert into public.audit_logs (table_name, record_id, action, actor_id, actor_email, actor_name, summary)
  select '*', p_log_id::text, 'UNDO', a.id, a.email, a.name,
         format('삭제 되돌리기(로그 #%s): %s건 복원', p_log_id, total)
    from public.admins a where a.id = auth.uid();
  return jsonb_build_object('restored', total);
end $$;

-- 오늘 현황: 날짜별 회차와 출석 인원 (동시 진행 강의 한눈에 보기, 1~3등급)
create or replace function public.day_overview(p_date date default null)
returns table (session_id uuid, course_id uuid, course_title text, location text, session_no int,
               start_time time, end_time time, enrolled bigint, present bigint, late bigint,
               absent bigint, excused bigint, is_break boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_grade(3);
  return query
  select se.id, c.id, c.title, c.location, se.session_no, se.start_time, se.end_time,
         (select count(*) from public.students st where st.course_id = c.id and st.status = 'enrolled'),
         count(a.id) filter (where a.status = 'present'),
         count(a.id) filter (where a.status = 'late'),
         count(a.id) filter (where a.status = 'absent'),
         count(a.id) filter (where a.status = 'excused'),
         public.is_break(c.id, se.session_date)
    from public.sessions se
    join public.courses c on c.id = se.course_id
    left join public.attendance a on a.session_id = se.id
   where se.session_date = coalesce(p_date, (now() at time zone 'Asia/Seoul')::date)
   group by se.id, c.id
   order by se.start_time, c.title;
end $$;

-- ---------------------------------------------------------------------
-- 7. 조회용 뷰 (강의별 인원 현황)
-- ---------------------------------------------------------------------
create or replace view public.course_stats with (security_invoker = true) as
select c.id, c.title, c.instructor, c.location, c.capacity,
       count(s.id) filter (where s.status = 'enrolled') as enrolled,
       count(s.id) filter (where s.status = 'waiting')  as waiting,
       (select count(*) from public.sessions se where se.course_id = c.id) as session_count,
       (select count(*) from public.sessions se where se.course_id = c.id
           and public.is_break(c.id, se.session_date)) as break_count,
       c.completion_rate
  from public.courses c left join public.students s on s.course_id = c.id
 group by c.id;

-- ---------------------------------------------------------------------
-- 7-2. 테이블 접근 권한 (명시) — 새 Supabase 프로젝트가 자동 공개를 끈 경우에도 동작하도록
--      실제로 무엇을 볼 수 있는지는 위의 RLS 정책이 결정합니다.
-- ---------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.courses, public.sessions, public.students,
      public.attendance, public.breaks to authenticated;
grant select, update on public.app_settings to authenticated;
grant select, insert, update, delete on public.rooms to authenticated;
grant select on public.admins, public.audit_logs, public.password_reset_requests,
      public.admin_courses, public.course_stats to authenticated;
grant all on all tables in schema public to service_role;

-- ---------------------------------------------------------------------
-- 8. 함수 실행 권한
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant  execute on function public.ping()                                   to anon, authenticated;
grant  execute on function public.get_session_public(uuid, text)           to anon, authenticated;
grant  execute on function public.verify_attendee(uuid, text, text, text, text) to anon, authenticated;
grant  execute on function public.check_in(uuid, text, text, text, text)        to anon, authenticated;
grant  execute on function public.register_key(text)                            to anon, authenticated;
grant  execute on function public.mask_name(text)                               to anon, authenticated;
grant  execute on function public.get_roster_public(uuid, text)                 to anon, authenticated;
grant  execute on function public.pick_attendee(uuid, text, uuid)               to anon, authenticated;
grant  execute on function public.kiosk_state(text)                             to anon, authenticated;
grant  execute on function public.kiosk_roster(text, uuid)                      to anon, authenticated;
grant  execute on function public.kiosk_check_in(text, uuid, uuid)              to anon, authenticated;
grant  execute on function public.sync_rooms()                                  to authenticated;
grant  execute on function public.regenerate_room_token(uuid)                   to authenticated;
grant  execute on function public.my_grade()                               to authenticated;
grant  execute on function public.has_grade(int)                           to authenticated;
grant  execute on function public.admin_set(uuid, text, int)              to authenticated;
grant  execute on function public.set_student_status(uuid, text)           to authenticated;
grant  execute on function public.promote_next(uuid)                       to authenticated;
grant  execute on function public.move_waiting(uuid, int)                  to authenticated;
grant  execute on function public.import_roster(jsonb)                     to authenticated;
grant  execute on function public.regenerate_qr(uuid)                      to authenticated;
grant  execute on function public.set_resident(uuid, boolean, text)        to authenticated;
grant  execute on function public.day_overview(date)                       to authenticated;
grant  execute on function public.is_break(uuid, date)                     to authenticated;
grant  execute on function public.set_admin_courses(uuid, uuid[])          to authenticated;
grant  execute on function public.can_course(uuid)                         to authenticated;
grant  execute on function public.g4_courses()                             to authenticated;
grant  execute on function public.g4_sessions(uuid)                        to authenticated;
grant  execute on function public.g4_roster(uuid)                          to authenticated;
grant  execute on function public.g4_set_attendance(uuid, uuid, boolean)   to authenticated;
grant  execute on function public.find_admin_id(text, text)                to anon, authenticated;
grant  execute on function public.request_password_reset(text, text, text) to anon, authenticated;
grant  execute on function public.admin_reset_password(uuid, text)         to authenticated;
grant  execute on function public.dismiss_password_reset(bigint)           to authenticated;
grant  execute on function public.clear_must_change_pw()                   to authenticated;
grant  execute on function public.export_all()                             to authenticated, service_role;
grant  execute on function public.restore_backup(jsonb, text, text)        to authenticated;
grant  execute on function public.restore_stage(uuid, int, jsonb)          to authenticated;
grant  execute on function public.restore_commit(uuid, text, text, text)   to authenticated;
grant  execute on function public.purge_all(text, text)                    to authenticated;
grant  execute on function public.undo_delete(bigint)                      to authenticated;
grant  execute on function public.destroy_all(text)                        to authenticated;
grant  execute on function public.destroy_finish(bigint, int, int)         to authenticated;
-- 내부 함수(_로 시작)는 RLS 정책/다른 함수 안에서만 사용
grant  execute on function public._require_grade(int)                     to authenticated;
grant  select on public.course_stats to authenticated;

-- ---------------------------------------------------------------------
-- 8-2. 쿼리 시간 제한: Supabase 기본값(로그인 사용자 8초)을 60초로
--      1년치 데이터 복구·내보내기처럼 큰 작업이 중간에 끊기지 않게 함
-- ---------------------------------------------------------------------
alter role authenticated set statement_timeout = '60s';
notify pgrst, 'reload config';

-- ---------------------------------------------------------------------
-- 9. 스토리지: 비공개 'backups' 버킷 (1등급만 조회/업로드/삭제)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('backups', 'backups', false)
on conflict (id) do nothing;

drop policy if exists "backups_select_grade1" on storage.objects;
drop policy if exists "backups_insert_grade1" on storage.objects;
drop policy if exists "backups_delete_grade1" on storage.objects;
create policy "backups_select_grade1" on storage.objects for select to authenticated
  using (bucket_id = 'backups' and public.has_grade(1));
create policy "backups_insert_grade1" on storage.objects for insert to authenticated
  with check (bucket_id = 'backups' and public.has_grade(1));
create policy "backups_delete_grade1" on storage.objects for delete to authenticated
  using (bucket_id = 'backups' and public.has_grade(1));

-- 끝
