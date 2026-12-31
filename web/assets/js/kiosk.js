// 강의실 태블릿 출석 화면 (여러 사람이 한 기기로 출석)
//  - kiosk.html?r=강의실토큰 : 관리자 화면 '강의실 태블릿'에서 받은 주소
//  - 지금 이 강의실에서 출석 가능한 강의를 자동으로 보여 주고, 시간이 지나면 다음 강의로 바뀜
//  - 여러 사람이 쓰므로 누구도 기억하지 않음. 출석 후 3초 뒤 목록으로 돌아감
import { sb, $, esc, fmtDateTime } from './common.js';

const roomToken = new URLSearchParams(location.search).get('r');
let sessions = [];        // 오늘 이 강의실 회차
let current = null;       // 선택된 회차 id
let roster = [];
let pad = '';
let busy = false;         // 확인·완료 창이 떠 있는 동안 자동 갱신 멈춤
let overTimer;

async function rpc(fn, args) {
  try {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw error;
    return data;
  } catch (e) {
    return { ok: false, message: /fetch|network/i.test(e.message || '') ? '인터넷 연결을 확인해 주세요.' : '잠시 후 다시 시도해 주세요.' };
  }
}

// 시계
const tick = () => { $('#clock').textContent = new Date().toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' }); };
tick(); setInterval(tick, 10000);

// 화면 꺼짐 방지 (지원하는 기기에서만)
let wake;
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch { /* 미지원 */ } }
document.addEventListener('visibilitychange', () => { if (!document.hidden) { keepAwake(); refreshState(); } });

async function refreshState() {
  if (!roomToken) return idle('태블릿 주소가 올바르지 않습니다', '관리자 화면의 [강의실 태블릿]에서 주소를 다시 열어 주세요.');
  const st = await rpc('kiosk_state', { p_room_token: roomToken });
  if (!st.ok) return idle('출석 화면을 열 수 없습니다', st.message);
  $('#room').textContent = st.room;
  document.title = `${st.room} 출석 · 인생케어 출석부`;
  sessions = (st.sessions || []).filter((s) => !s.is_break);
  const open = sessions.filter((s) => s.is_open);
  if (!open.length) {
    current = null;
    const next = sessions.find((s) => s.start_time > nowHM());
    const list = sessions.map((s) => `<div><b>${esc(s.start_time)}~${esc(s.end_time)}</b> ${esc(s.course_title)}</div>`).join('');
    return idle('지금 출석할 수 있는 강의가 없습니다',
      next ? `다음 강의: ${next.start_time} 「${next.course_title}」` : '오늘 이 강의실의 강의는 끝났습니다.', list);
  }
  if (!open.some((s) => s.session_id === current)) current = open[0].session_id;
  $('#state').classList.add('hidden'); $('#live').classList.remove('hidden');
  $('#tabs').innerHTML = open.length > 1 ? open.map((s) => `<button data-sid="${esc(s.session_id)}" aria-pressed="${s.session_id === current}">${esc(s.start_time)} ${esc(s.course_title)}</button>`).join('') : '';
  const s = open.find((x) => x.session_id === current);
  $('#ctitle').textContent = s.course_title;
  $('#cwhen').textContent = `${s.session_no ? s.session_no + '회차 · ' : ''}${s.start_time} ~ ${s.end_time}`;
  await refreshRoster();
}
function nowHM() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16); }

function idle(title, sub, sched = '') {
  $('#live').classList.add('hidden');
  $('#state').classList.remove('hidden');
  $('#state').innerHTML = `<h1>${esc(title)}</h1><p style="font-size:1.4rem">${esc(sub || '')}</p>${sched ? `<div class="sched">${sched}</div>` : ''}`;
}

async function refreshRoster() {
  if (!current) return;
  const r = await rpc('kiosk_roster', { p_room_token: roomToken, p_session: current });
  if (!r.ok) { $('#grid').innerHTML = `<div class="notice error">${esc(r.message)}</div>`; return; }
  $('#closed').classList.toggle('hidden', !!r.is_open);
  $('#closed').textContent = r.is_open ? '' : (r.message || '지금은 출석할 수 없습니다.');
  roster = r.students || [];
  renderGrid();
}

function renderGrid() {
  $('#padval').textContent = pad.padEnd(4, '·');
  const list = roster.filter((x) => !pad || (x.phone4 || '').startsWith(pad));
  const done = roster.filter((x) => x.attended).length;
  $('#grid').innerHTML = list.map((x) => `
    <button type="button" role="listitem" data-id="${esc(x.id)}" class="${x.attended ? 'attended' : ''}"
      aria-label="${esc(x.label)}, 전화번호 뒤 ${esc(x.phone4)}${x.attended ? ', 출석함' : ''}">
      <span class="nm">${esc(x.label)}</span><span class="p4">${esc(x.phone4 || '----')}</span>
    </button>`).join('') || `<div class="notice warn" style="font-size:1.2rem">${pad ? '찾는 번호가 없습니다. 지우고 다시 눌러 주세요.' : '수강생 명단이 없습니다.'}</div>`;
  $('#grid').setAttribute('aria-description', `출석 ${done}명 / ${roster.length}명`);
}

// 숫자 패드
$('#keys').innerHTML = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '지우기', '0', '전체'].map((k) =>
  `<button type="button" data-k="${k}" class="${k.length > 1 ? 'wide' : ''}">${k}</button>`).join('');
$('#keys').addEventListener('click', (e) => {
  const k = e.target.closest('[data-k]')?.dataset.k; if (!k) return;
  keepAwake();
  if (k === '지우기') pad = pad.slice(0, -1);
  else if (k === '전체') pad = '';
  else if (pad.length < 4) pad += k;
  renderGrid();
});

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sid]'); if (!b) return;
  current = b.dataset.sid; pad = ''; refreshState();
});

// 이름 누르기 → 확인 → 출석
$('#grid').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-id]'); if (!b) return;
  keepAwake();
  const x = roster.find((r) => r.id === b.dataset.id); if (!x) return;
  if (x.attended) return message('✔', `${x.label} 님`, '이미 출석했습니다', 2500);
  openOver(`<div class="who">${esc(x.label)} 님</div><div class="p4">전화번호 뒤 4자리 ${esc(x.phone4 || '')}</div>
    <div class="q">출석하시겠어요?</div>
    <div class="row2"><button class="btn-attend" data-yes="${esc(x.id)}">출석하기</button><button class="no" data-no>아니요</button></div>`, 20000);
});
$('#over').addEventListener('click', async (e) => {
  if (e.target.closest('[data-no]') || e.target === $('#over')) return closeOver();
  const y = e.target.closest('[data-yes]'); if (!y) return;
  y.disabled = true; y.textContent = '처리 중…';
  const r = await rpc('kiosk_check_in', { p_room_token: roomToken, p_session: current, p_student: y.dataset.yes });
  if (!r.ok) return message('!', '출석하지 못했습니다', r.message, 4000);
  const x = roster.find((s) => s.id === y.dataset.yes); if (x) x.attended = true;
  message('✔', `${r.student_name} 님`, r.already ? '이미 출석했습니다' : `출석 완료! · ${fmtDateTime(r.checked_at).slice(-8)}`, 3000);
  if (navigator.vibrate) navigator.vibrate(120);
});

function openOver(html, autoCloseMs) {
  busy = true; $('#box').innerHTML = html; $('#over').classList.remove('hidden');
  clearTimeout(overTimer); overTimer = setTimeout(closeOver, autoCloseMs);
}
function message(mark, who, text, ms) {
  openOver(`<div class="done-mark" style="${mark === '!' ? 'color:var(--danger)' : ''}">${esc(mark)}</div><div class="who">${esc(who)}</div><div class="q" style="margin-top:.6rem">${esc(text || '')}</div>`, ms);
}
function closeOver() {
  clearTimeout(overTimer); $('#over').classList.add('hidden'); busy = false;
  pad = ''; renderGrid(); refreshRoster();   // 다음 사람을 위해 처음 상태로
}

// 자동 갱신: 강의 전환 60초, 출석 표시 20초 (확인 창이 떠 있을 때는 멈춤)
setInterval(() => { if (!busy && !document.hidden) refreshState(); }, 60000);
setInterval(() => { if (!busy && !document.hidden) refreshRoster(); }, 20000);

refreshState();
