// 인생케어 출석부 설정 파일
// Supabase 대시보드 > Project Settings > API Keys 에서 값을 복사해 넣으세요.
// SUPABASE_ANON_KEY 칸에는 Publishable key(sb_publishable_ 로 시작, 예전 이름 anon)를 넣습니다.
//   브라우저에 보여도 되는 공개 키입니다. (데이터 보호는 RLS가 담당)
// ⚠ Secret key(sb_secret_…, 예전 이름 service_role)는 절대 여기에 넣지 마세요. (GitHub Secrets 에만 저장)
window.APP_CONFIG = {
  SUPABASE_URL: 'https://iqrkizcbmrrvkdvrbsfn.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_mLpD6lKquaCa6m_h_iDudQ_tG6sfmKQ',
  // QR 에 넣을 사이트 주소(비워 두면 현재 접속 주소 기준). 예: 'https://insaengcare.pages.dev'
  SITE_URL: '',
  APP_NAME: '인생케어 출석부',
  // 관리자 아이디 로그인용 내부 도메인 (아이디@도메인 형태로 Supabase Auth 에 저장, 메일은 보내지 않음)
  // 한 번 정하면 바꾸지 마세요. (바꾸면 기존 관리자가 로그인할 수 없습니다)
  ID_EMAIL_DOMAIN: 'insaengcare.app',
};
