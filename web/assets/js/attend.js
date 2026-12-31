// 학습자 QR 출석 화면 (로그인 불필요, RPC만 사용)
//  - 목록 방식(기본): 가운데를 *로 가린 이름 + 전화번호 뒤 4자리 목록에서 본인을 눌러 출석
//  - 입력 방식: 이름 + 전화번호 뒤 4자리 입력 (관리자·설정에서 전환, 목록에 없을 때도 사용)
//  한 번 확인된 학습자는 휴대폰에 기억되어 다음부터 바로 [출석하기] 화면이 뜹니다.
import { sb, $, esc, fmtDate, fmtDateTime } from './common.js';

const q = new URLSearchParams(location.search);
const sessionId = q.get('s');
const token = q.get('t');
const STORE_KEY = 'insaengcare.attendee';
const STEPS = ['step-list', 'step-input', 'step-confirm', 'step-done'];

const show = (id) => STEPS.forEach((s) => $('#' + s).classList.toggle('hidden', s !== id));
const msg = (id, text) => { const el = $('#' + id); el.textContent = text || ''; el.classList.toggle('hidden', !text); };

function load() { try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch { return {}; } }
function save(obj) { try { localStorage.setItem(STORE_KEY, JSON.stringify({ ...load(), ...obj })); } catch { /* 저장 불가 환경 */ } }
function forget() { try { localStorage.removeItem(STORE_KEY); } catch { /* 무시 */ } }

let ident = load();           // { key?, name?, phone4? }
let useKey = !!ident.key;     // 키(목록에서 고른 사람·개인 링크)로 확인 중인지
let mode = 'pick';
let roster = [];

async function rpc(fn, args) {
  try {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw error;
    return data;
  } catch (e) {
    return { ok: false, message: /fetch|network/i.test(e.message || '') ? '인터넷 연결을 확인해 주세요.' : '잠시 후 다시 시도해 주세요.' };
  }
}
const args = () => ({
  p_session: sessionId, p_token: token,
  p_name: useKey ? null : $('#name').value.trim(),
  p_phone4: useKey ? null : $('#phone4').value.trim(),
  p_key: useKey ? ident.key : null,
});

// 개인 출석 링크 등록 (attend.html?k=...)
async function registerKey(key) {
  const res = await rpc('register_key', { p_key: key });
  if (!res.ok) { $('#info').innerHTML = `<div class="notice error">${esc(res.message)}</div>`; return; }
  save({ key });
  $('#info').innerHTML = `
    <div class="done-mark">✔</div>
    <div class="done-text">${esc(res.student_name)} 님<br>등록되었습니다</div>
    <p style="font-size:1.3rem">이제 강의실의 QR 코드를 찍고<br><b>[출석하기]</b> 버튼만 누르시면 됩니다.</p>`;
}

async function init() {
  if (q.get('k')) return registerKey(q.get('k'));
  if (!sessionId || !token) {
    $('#info').innerHTML = '<div class="notice error">QR 코드를 다시 스캔해 주세요.</div>';
    return;
  }
  const info = await rpc('get_session_public', { p_session: sessionId, p_token: token });
  if (!info.ok) { $('#info').innerHTML = `<div class="notice error">${esc(info.message)}</div>`; return; }
  mode = info.mode === 'type' ? 'type' : 'pick';
  $('#info').innerHTML = `
    <div class="course">${esc(info.course_title)}</div>
    <div class="when">${info.session_no ? esc(info.session_no) + '회차 · ' : ''}${esc(fmtDate(info.session_date))}</div>
    <div class="when">${esc(info.start_time)} ~ ${esc(info.end_time)}${info.location ? ' · ' + esc(info.location) : ''}</div>
    ${info.is_open ? '' : `<div class="notice warn" style="margin-top:.8rem">${esc(info.message)}</div>`}`;
  if (info.is_break) return;   // 휴강일: 안내만

  if (ident.name) $('#name').value = ident.name;
  if (ident.phone4) $('#phone4').value = ident.phone4;

  // 기억된 정보가 있으면 입력 없이 바로 본인 확인 화면으로
  if (ident.key || (ident.name && ident.phone4)) {
    const ok = await verify(true);
    if (ok) return;
  }
  useKey = false;
  startFresh();
}

function startFresh() {
  if (mode === 'pick') return openList();
  $('#btn-tolist').classList.add('hidden');
  show('step-input'); $('#name').focus();
}

// ---------- 목록 방식 ----------
async function openList() {
  show('step-list');
  $('#roster').innerHTML = '<div class="when">목록을 불러오는 중입니다…</div>';
  const res = await rpc('get_roster_public', { p_session: sessionId, p_token: token });
  if (!res.ok) { $('#roster').innerHTML = ''; return msg('list-msg', res.message); }
  roster = res.students || [];
  renderList();
}
function renderList() {
  const f = $('#find4').value.replace(/\D/g, '');
  const list = roster.filter((r) => !f || (r.phone4 || '').startsWith(f));
  $('#roster').innerHTML = list.map((r) => `
    <button type="button" role="listitem" class="${r.attended ? 'attended' : ''}" data-id="${esc(r.id)}"
      aria-label="${esc(r.label)}, 전화번호 뒤 ${esc(r.phone4)}${r.attended ? ', 출석함' : ''}">
      <span>${esc(r.label)}</span>
      <span style="display:flex;gap:.6rem;align-items:center">${r.attended ? '<span class="done">✔ 출석</span>' : ''}<span class="p4">${esc(r.phone4 || '----')}</span></span>
    </button>`).join('') || `<div class="notice warn">${f ? '찾는 번호가 없습니다. 번호를 다시 확인해 주세요.' : '이 강의의 수강생 명단이 없습니다.'}</div>`;
}
$('#find4').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); renderList(); });
$('#roster').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-id]'); if (!b) return;
  b.disabled = true;
  const res = await rpc('pick_attendee', { p_session: sessionId, p_token: token, p_student: b.dataset.id });
  b.disabled = false;
  if (!res.ok) return msg('list-msg', res.message);
  ident = { key: res.key }; useKey = true; save({ key: res.key, name: null, phone4: null });
  if (res.already) return done(res.student_name, res.status, res.checked_at, true);
  confirmScreen(res.student_name, res.phone4, res.is_open, res.message);
});
$('#btn-notfound').addEventListener('click', () => {
  useKey = false; msg('input-msg', '');
  $('#btn-tolist').classList.remove('hidden');
  show('step-input'); $('#name').focus();
});
$('#btn-tolist').addEventListener('click', () => openList());

// ---------- 공통: 본인 확인 → 출석 ----------
function confirmScreen(name, phone4, isOpen, message) {
  $('#who').textContent = `${name} 님`;
  $('#who4').textContent = phone4 ? `전화번호 뒤 4자리 ${phone4}` : '';
  msg('confirm-msg', isOpen ? '' : message);
  $('#btn-attend').disabled = !isOpen;
  show('step-confirm');
  $('#btn-attend').focus();
}

async function verify(silent = false) {
  if (!useKey) {
    const name = $('#name').value.trim(), phone4 = $('#phone4').value.trim();
    if (!name) { msg('input-msg', '이름을 입력해 주세요.'); return false; }
    if (!/^\d{4}$/.test(phone4)) { msg('input-msg', '전화번호 뒤 4자리 숫자를 입력해 주세요.'); return false; }
  }
  msg('input-msg', '');
  $('#btn-verify').disabled = true;
  const res = await rpc('verify_attendee', args());
  $('#btn-verify').disabled = false;
  if (!res.ok) {
    // 다른 강의실 QR 안내는 기억된 정보로 확인했어도 그대로 보여 줌
    if (res.wrong_course || !silent) { show('step-input'); msg('input-msg', res.message); }
    return !!res.wrong_course;
  }
  if (!useKey) save({ name: $('#name').value.trim(), phone4: $('#phone4').value.trim() });
  if (res.already) { done(res.student_name, res.status, res.checked_at, true); return true; }
  confirmScreen(res.student_name, useKey ? '' : $('#phone4').value.trim(), res.is_open, res.message);
  return true;
}

$('#phone4').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });
$('#phone4').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-verify').click(); });
$('#btn-verify').addEventListener('click', () => { useKey = false; verify(false); });

// '제가 아니에요' = 이 휴대폰에 기억된 정보 지우고 처음부터 (다른 사람 휴대폰으로 출석할 때)
$('#btn-back').addEventListener('click', () => {
  forget(); ident = {}; useKey = false;
  $('#name').value = ''; $('#phone4').value = ''; $('#find4').value = '';
  startFresh();
});

$('#btn-attend').addEventListener('click', async () => {
  const btn = $('#btn-attend');
  btn.disabled = true; btn.textContent = '처리 중…';
  const res = await rpc('check_in', args());
  btn.disabled = false; btn.textContent = '출석하기';
  if (!res.ok) return msg('confirm-msg', res.message);
  done(res.student_name, res.status, res.checked_at, res.already);
});

function done(name, status, checkedAt, already) {
  const label = status === 'absent' ? '미출석' : '출석';
  $('#done-text').textContent = already ? '이미 출석했습니다' : '출석 완료!';
  $('#done-detail').innerHTML = `<b>${esc(name)}</b> 님<br>${esc(label)} · ${esc(fmtDateTime(checkedAt))}`;
  show('step-done');
  if (!already && navigator.vibrate) navigator.vibrate(120);   // 버튼을 눌러 출석했을 때만 진동
}

init();
