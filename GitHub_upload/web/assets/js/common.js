// 공통 모듈: Supabase 클라이언트, 화면 도우미, QR 생성
const cfg = window.APP_CONFIG || {};
export const APP_NAME = cfg.APP_NAME || '인생케어 출석부';

export const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

// 아이디 → 내부 로그인 이메일
export const ID_RE = /^[a-z0-9][a-z0-9._-]{3,19}$/;
export function idToEmail(id) {
  return `${String(id).trim().toLowerCase()}@${cfg.ID_EMAIL_DOMAIN || 'insaengcare.app'}`;
}

export const GRADE_LABEL = { 1: '1등급 최고관리자', 2: '2등급 운영관리자', 3: '3등급 현장관리자', 4: '4등급 담당강좌 출석' };
export const STUDENT_STATUS = { enrolled: '수강', waiting: '대기', cancelled: '취소' };
// 출석 상태는 '출석' 하나 (기록이 없으면 미출석). 지각·결석·공결은 이전 데이터 표시용
export const ATT_STATUS = { present: '출석' };
export const ATT_LABEL_ALL = { present: '출석', late: '출석', excused: '출석(공결)', absent: '미출석' };
export const TABLE_LABEL = { courses: '강의', sessions: '회차', students: '명단', attendance: '출석', app_settings: '설정', admins: '관리자', '*': '전체' };
export const FIELD_LABEL = {
  title: '강의명', instructor: '강사', location: '강의실', capacity: '정원', memo: '메모',
  session_no: '회차', session_date: '날짜', start_time: '시작', end_time: '종료', qr_token: 'QR 토큰',
  name: '이름', is_resident: '서대문구민', dong: '행정동', birth_year: '출생연도', gender: '성별', phone: '전화번호',
  status: '상태', wait_order: '대기순번', method: '방식', checked_at: '체크시각', course_id: '강의', session_id: '회차', student_id: '수강생',
  completion_rate: '수료 기준(%)', checkin_mode: '학습자 출석 방식', username: '아이디', checkin_open_before_min: '출석 시작(분 전)', checkin_close_after_min: '출석 마감(분 후)', late_after_min: '지각 기준(분)', enforce_checkin_window: '출석 시간 제한',
};

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer;
export function toast(msg, isError = false) {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = msg; el.className = isError ? 'error' : ''; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 3000);
}

export function errMsg(e) {
  const m = e?.message || String(e);
  if (/row-level security|permission denied|42501/i.test(m)) return '권한이 없습니다. 등급을 확인해 주세요.';
  if (/duplicate key/i.test(m)) return '이미 같은 항목이 있습니다.';
  if (/Failed to fetch|NetworkError/i.test(m)) return '인터넷 연결을 확인해 주세요.';
  return m;
}

// 오류가 있으면 토스트로 알리고 예외를 던짐
export function must({ data, error }) {
  if (error) { toast(errMsg(error), true); throw error; }
  return data;
}

export function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(String(d).length === 10 ? d + 'T00:00:00' : d);
  const w = '일월화수목금토'[dt.getDay()];
  return `${dt.getFullYear()}.${String(dt.getMonth() + 1).padStart(2, '0')}.${String(dt.getDate()).padStart(2, '0')}(${w})`;
}
export function fmtTime(t) { return t ? String(t).slice(0, 5) : ''; }
export function fmtDateTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
export function todayKST() {
  return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
}

// 모달 (확인/입력)
export function modal(html, { okText = '확인', cancelText = '취소', danger = false } = {}) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}
      <div class="btn-row" style="justify-content:flex-end;margin-top:1.2rem">
        ${cancelText ? `<button class="btn" data-act="cancel">${esc(cancelText)}</button>` : ''}
        <button class="btn primary ${danger ? 'danger solid' : ''}" data-act="ok">${esc(okText)}</button>
      </div></div>`;
    document.body.appendChild(back);
    const close = (ok) => {
      const values = {};
      $$('input,select,textarea', back).forEach((el) => { if (el.name) values[el.name] = el.type === 'checkbox' ? el.checked : el.value; });
      back.remove(); resolve(ok ? values : null);
    };
    back.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act) close(act === 'ok');
    });
    setTimeout(() => { if (!back.contains(document.activeElement)) ($('input,select', back) || $('[data-act=ok]', back))?.focus(); }, 30);
  });
}

// 파일 저장
export function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
export function stamp() {
  return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');   // 20261205-161530
}

// ---------------- QR ----------------
// 강의실 태블릿 주소
export function kioskUrl(room) {
  const base = (cfg.SITE_URL || '').replace(/\/$/, '');
  const url = base ? new URL(base + '/kiosk.html') : new URL('kiosk.html', location.href);
  url.searchParams.set('r', room.kiosk_token);
  return url.toString();
}

export function attendUrl(session) {
  const base = (cfg.SITE_URL || '').replace(/\/$/, '');
  const url = base ? new URL(base + '/attend.html') : new URL('attend.html', location.href);
  url.searchParams.set('s', session.id);
  url.searchParams.set('t', session.qr_token);
  return url.toString();
}

// 1000행 넘는 조회를 나눠서 모두 가져오기
export async function fetchAll(makeQuery, page = 1000) {
  let out = [];
  for (let from = 0; ; from += page) {
    const { data, error } = await makeQuery().range(from, from + page - 1);
    if (error) { toast(errMsg(error), true); throw error; }
    out = out.concat(data);
    if (data.length < page) return out;
  }
}

export function qrSvg(text) {
  const qr = window.qrcode(0, 'M');
  qr.addData(text); qr.make();
  return qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
}

// 다운로드용 PNG: 제목 + QR + 안내문 포함 (세로 A4 비율)
export async function qrPngBlob(session, course) {
  const W = 1240, H = 1754;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.textAlign = 'center'; g.fillStyle = '#166534';
  g.font = '900 72px "Noto Sans KR", "Malgun Gothic", sans-serif';
  g.fillText(APP_NAME, W / 2, 150);
  g.fillStyle = '#000';
  g.font = '900 88px "Noto Sans KR", "Malgun Gothic", sans-serif';
  wrapText(g, course.title, W / 2, 290, W - 160, 100);
  g.font = '700 54px "Noto Sans KR", "Malgun Gothic", sans-serif';
  g.fillText(`${session.session_no ? session.session_no + '회차 · ' : ''}${fmtDate(session.session_date)} ${fmtTime(session.start_time)}~${fmtTime(session.end_time)}`, W / 2, 470);

  const qr = window.qrcode(0, 'M'); qr.addData(attendUrl(session)); qr.make();
  const n = qr.getModuleCount(), size = 820, cell = size / (n + 4), x0 = (W - size) / 2, y0 = 540;
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) {
    if (qr.isDark(r, col)) g.fillRect(Math.floor(x0 + (col + 2) * cell), Math.floor(y0 + (r + 2) * cell), Math.ceil(cell), Math.ceil(cell));
  }
  g.strokeStyle = '#166534'; g.lineWidth = 8;
  roundRect(g, 120, 1440, W - 240, 150, 30); g.stroke();
  g.fillStyle = '#000'; g.font = '900 60px "Noto Sans KR", "Malgun Gothic", sans-serif';
  g.fillText('스마트폰 카메라로 스캔해 출석하세요', W / 2, 1537);
  return new Promise((res) => c.toBlob(res, 'image/png'));
}
function wrapText(g, text, x, y, maxW, lh) {
  let line = '', yy = y;
  for (const ch of String(text)) {
    if (g.measureText(line + ch).width > maxW && line) { g.fillText(line, x, yy); line = ch; yy += lh; }
    else line += ch;
  }
  g.fillText(line, x, yy);
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

// ---------------- 로그인 확인 ----------------
// 승인된 관리자만 통과. 아니면 로그인 화면으로 이동.
export async function requireAdmin() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { location.replace('index.html'); return null; }
  const { data: me, error } = await sb.from('admins').select('*').eq('id', session.user.id).maybeSingle();
  if (error || !me || me.status !== 'approved' || !me.grade) {
    location.replace('index.html?state=' + (me?.status || 'none'));
    return null;
  }
  return me;
}

export async function logout() {
  await sb.auth.signOut();
  location.replace('index.html');
}
