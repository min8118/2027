-- =====================================================================
-- 1) 첫 1등급(최고) 관리자 지정
--
--  [먼저] Supabase 왼쪽 메뉴 Authentication → Users → Add user → Create new user
--         Email    : 내아이디@insaengcare.app   (예: boss01@insaengcare.app)
--         Password : 로그인할 비밀번호 (6자 이상)
--         Auto Confirm User 체크 → Create user
--
--  [그다음] 아래 세 값만 바꾸고 이 파일 전체를 SQL Editor 에서 Run
--         아이디: 영어 소문자·숫자로 시작, 4~20자 (. _ - 사용 가능)
--
--  웹사이트에서 '가입 신청'을 이미 한 아이디여도 이 파일로 1등급이 됩니다.
--  이후 다른 관리자의 허가·등급 부여는 웹 화면 '관리자·설정' 탭에서 1등급이 처리합니다.
-- =====================================================================
do $$
declare
  v_id     text := 'my-admin-id';      -- ← 아이디
  v_name   text := '홍길동';            -- ← 이름
  v_phone  text := '010-0000-0000';    -- ← 전화번호
  v_domain text := 'insaengcare.app';  -- config.js 의 ID_EMAIL_DOMAIN 과 같아야 함 (보통 그대로)
  v_uid    uuid;
begin
  v_id := lower(trim(v_id));
  if v_id = 'my-admin-id' then
    raise exception '맨 위의 my-admin-id 를 본인 아이디로 바꾼 뒤 다시 실행하세요.';
  end if;

  select id into v_uid from auth.users where lower(email) = v_id || '@' || v_domain;
  if v_uid is null then
    raise exception '%@% 사용자가 없습니다. Authentication → Users → Add user 로 먼저 만드세요.', v_id, v_domain;
  end if;

  -- 메일 확인 처리 (Auto Confirm User 를 깜빡한 경우 대비)
  update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = v_uid;

  -- 관리자 행이 없으면 만들고, 1등급으로 허가
  insert into public.admins (id, username, email)
  values (v_uid, v_id, v_id || '@' || v_domain)
  on conflict (id) do nothing;

  update public.admins
     set username = v_id, name = v_name, phone = v_phone,
         status = 'approved', grade = 1, approved_at = now()
   where id = v_uid;
end $$;

select username as "아이디", name as "이름", phone as "전화", status as "상태", grade as "등급"
  from public.admins order by created_at;


-- =====================================================================
-- 2) (비상용) 1등급 관리자가 비밀번호를 잊었고 다른 1등급이 없을 때
--    아래 두 값을 바꾼 뒤 이 블록만 선택해서 실행하세요.
--    로그인하면 새 비밀번호를 정하는 화면이 나옵니다.
-- =====================================================================
-- update auth.users
--    set encrypted_password = extensions.crypt('임시비밀번호123', extensions.gen_salt('bf')),
--        updated_at = now()
--  where id = (select id from public.admins where username = 'my-admin-id');
-- update public.admins set must_change_pw = true where username = 'my-admin-id';
