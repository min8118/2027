// 관리자 화면
import {
  sb, $, $$, esc, toast, errMsg, must, modal, fmtDate, fmtTime, fmtDateTime, todayKST, stamp, fetchAll,
  GRADE_LABEL, STUDENT_STATUS, ATT_STATUS, ATT_LABEL_ALL, TABLE_LABEL, FIELD_LABEL, attendUrl, kioskUrl, qrSvg, qrPngBlob,
  downloadBlob, requireAdmin, logout,
} from './common.js';
import { readRows, buildImport, downloadTemplate, downloadXlsx, downloadCsvs, downloadJson, buildSheets, toCsv } from './io.js';

let me = null;
const METHOD_LABEL = { qr: 'QR(본인 휴대폰)', kiosk: '강의실 태블릿', admin: '관리자', import: '업로드' };
let courses = [];                 // course_stats
const can = (g) => me && me.grade <= g;   // can(2) = 2등급 이상

// ============================== 시작 ==============================
async function boot() {
  me = await requireAdmin();
  if (!me) return;
  $('#who').innerHTML = `${esc(me.name || me.email)} <span class="badge ${me.grade === 1 ? 'g1' : ''}">${esc(GRADE_LABEL[me.grade])}</span>`;
  $('#btn-logout').addEventListener('click', logout);
  $('#btn-pw').addEventListener('click', () => changePassword(false));
  if (me.must_change_pw) await changePassword(true);
  $$('#tabs [data-tab]').forEach((b) => {
    if (+b.dataset.grade < me.grade || (b.dataset.only && +b.dataset.only !== me.grade)) b.remove();
    else b.addEventListener('click', () => openTab(b.dataset.tab));
  });
  if (!can(1)) $$('.g1only').forEach((el) => el.remove());
  $('#tabs').style.visibility = '';   // 등급에 맞게 정리한 뒤에 메뉴 표시
  if (!can(2)) $$('.g2').forEach((el) => el.remove());

  if (me.grade === 4) { openTab('g4'); return; }   // 4등급: 담당 강좌 출석 화면만
  $('#today-date').value = todayKST();
  $('#qr-date').value = todayKST();
  await loadCourses();
  openTab(location.hash.slice(1) || 'today');
}

// 비밀번호 변경 (임시 비밀번호로 로그인한 경우 강제)
async function changePassword(forced) {
  for (;;) {
    const v = await modal(`<h2>${forced ? '새 비밀번호를 정해 주세요' : '비밀번호 변경'}</h2>
      ${forced ? '<p>임시 비밀번호로 로그인하셨습니다. 계속하려면 새 비밀번호로 바꿔 주세요.</p>' : ''}
      <label for="m-pw1">새 비밀번호 (8자 이상)</label><input id="m-pw1" name="pw1" type="password" autocomplete="new-password">
      <label for="m-pw2" style="margin-top:.6rem">새 비밀번호 확인</label><input id="m-pw2" name="pw2" type="password" autocomplete="new-password">`,
      { okText: '변경', cancelText: forced ? '' : '취소' });
    if (!v) return;
    if (v.pw1.length < 8) { toast('8자 이상 입력해 주세요.', true); continue; }
    if (v.pw1 !== v.pw2) { toast('비밀번호 확인이 일치하지 않습니다.', true); continue; }
    const { error } = await sb.auth.updateUser({ password: v.pw1 });
    if (error) { toast(errMsg(error), true); continue; }
    await sb.rpc('clear_must_change_pw');
    me.must_change_pw = false;
    return toast('비밀번호를 변경했습니다.');
  }
}

let breaks = [];
const inBreak = (courseId, date) => breaks.some((b) => (!b.course_id || b.course_id === courseId) && b.start_date <= date && date <= b.end_date);
const breakReason = (courseId, date) => breaks.find((b) => (!b.course_id || b.course_id === courseId) && b.start_date <= date && date <= b.end_date)?.reason || '';

let globalRate = 60;   // 전체 수료 기준(관리자·설정)
async function loadCourses() {
  breaks = must(await sb.from('breaks').select('*').order('start_date'));
  const st = await sb.from('app_settings').select('completion_rate').eq('id', 1).maybeSingle();
  if (st.data) globalRate = st.data.completion_rate;
  courses = must(await sb.from('course_stats').select('*').order('title'));
  const opts = courses.map((c) => `<option value="${c.id}">${esc(c.title)}</option>`).join('');
  for (const id of ['att-course', 'stu-course']) {
    const el = $('#' + id); const prev = el.value;
    el.innerHTML = opts || '<option value="">(강의 없음)</option>';
    if (prev && courses.some((c) => c.id === prev)) el.value = prev;
  }
  const qc = $('#qr-course'); const prevQ = qc.value;
  qc.innerHTML = '<option value="">전체 강의</option>' + opts; qc.value = prevQ;
}

const TAB_LOAD = {};
let pollTimer;
function openTab(name) {
  if (!$('#panel-' + name) || !$(`#tabs [data-tab="${name}"]`)) name = me.grade === 4 ? 'g4' : 'today';
  $$('#tabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  $$('.panel').forEach((p) => p.classList.toggle('hidden', p.id !== 'panel-' + name));
  history.replaceState(null, '', '#' + name);
  clearInterval(pollTimer);
  TAB_LOAD[name]?.();
}

// ============================== 4등급: 담당 강좌 출석 ==============================
let g4Rows = [], g4Seq = 0;
TAB_LOAD.g4 = async () => {
  const cs = must(await sb.rpc('g4_courses'));
  $('#g4-course').innerHTML = cs.map((c) => `<option value="${c.course_id}">${esc(c.title)}</option>`).join('') || '<option value="">(담당 강좌 없음)</option>';
  if (!cs.length) { $('#g4-list').innerHTML = '<div class="card">아직 담당 강좌가 지정되지 않았습니다. 1등급 관리자에게 문의해 주세요.</div>'; return; }
  loadG4Sessions();
};
$('#g4-course').addEventListener('change', () => loadG4Sessions());
$('#g4-session').addEventListener('change', () => loadG4List());
$('#g4-search').addEventListener('input', () => renderG4());
async function loadG4Sessions() {
  const seq = ++g4Seq;
  const ss = must(await sb.rpc('g4_sessions', { p_course: $('#g4-course').value }));
  if (seq !== g4Seq) return;
  $('#g4-session').innerHTML = ss.map((s) => `<option value="${s.session_id}" ${s.is_break ? 'disabled' : ''}>${esc(s.session_no || '')}회차 · ${esc(fmtDate(s.session_date))} ${esc(fmtTime(s.start_time))}${s.is_break ? ' (휴강)' : ''}</option>`).join('') || '<option value="">(회차 없음)</option>';
  const today = todayKST(); const open = ss.filter((s) => !s.is_break);
  const pick = (open.find((s) => s.session_date === today) || open.find((s) => s.session_date > today) || open[open.length - 1])?.session_id;
  if (pick) $('#g4-session').value = pick;
  loadG4List();
}
async function loadG4List() {
  const sid = $('#g4-session').value; if (!sid) { $('#g4-list').innerHTML = ''; return; }
  const seq = ++g4Seq;
  const rows = must(await sb.rpc('g4_roster', { p_session: sid }));
  if (seq !== g4Seq) return;
  g4Rows = rows; renderG4();
}
function renderG4() {
  const kw = $('#g4-search').value.trim();
  const done = g4Rows.filter((r) => r.attended).length;
  $('#g4-summary').innerHTML = `<div class="stat">수강생<b>${g4Rows.length}</b></div><div class="stat">출석<b class="st-present">${done}</b></div><div class="stat">미출석<b class="st-none">${g4Rows.length - done}</b></div>`;
  $('#g4-list').innerHTML = `<div class="table-wrap"><table><thead><tr><th>이름</th><th>전화번호</th><th>출석 여부</th><th>변경</th></tr></thead><tbody>
    ${g4Rows.filter((r) => !kw || r.name.includes(kw)).map((r) => `<tr data-stu="${r.student_id}"><td><b>${esc(r.name)}</b></td><td>${esc(r.phone || '')}</td>
      <td>${r.attended ? `<span class="st-present">출석</span> <small>${esc(fmtDateTime(r.checked_at))} · ${METHOD_LABEL[r.method] || '관리자'}</small>` : '<span class="st-none">미출석</span>'}</td>
      <td><div class="seg"><button class="present ${r.attended ? 'on' : ''}" data-g4="1" aria-pressed="${r.attended}">출석</button><button data-g4="0">취소</button></div></td></tr>`).join('')
      || '<tr><td colspan="4">수강생이 없습니다.</td></tr>'}</tbody></table></div>`;
}
$('#g4-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-g4]'); if (!b) return;
  const id = b.closest('tr').dataset.stu; const row = g4Rows.find((r) => r.student_id === id); const present = b.dataset.g4 === '1';
  if (row.attended === present) return;
  if (!present && !(await modal(`<h2>${esc(row.name)} 님 출석을 취소할까요?</h2><p>수정 기록에 남습니다.</p>`, { okText: '출석 취소', danger: true }))) return;
  must(await sb.rpc('g4_set_attendance', { p_session: $('#g4-session').value, p_student: id, p_present: present }));
  toast(present ? '출석으로 바꿨습니다.' : '출석을 취소했습니다.');
  loadG4List();
});

// ============================== 오늘 현황 ==============================
TAB_LOAD.today = () => {
  loadToday();
  // 실시간 연결 대신 30초 간격 조회 (무료 한도 절약, 동시 6개 강의 모니터링)
  pollTimer = setInterval(() => { if (!document.hidden) loadToday(); }, 30000);
};
$('#today-refresh').addEventListener('click', () => loadToday());
$('#today-date').addEventListener('change', () => loadToday());

async function loadToday() {
  const rows = must(await sb.rpc('day_overview', { p_date: $('#today-date').value || null }));
  $('#today-updated').textContent = `마지막 갱신 ${new Date().toLocaleTimeString('ko-KR')} (30초마다 자동)`;
  if (!rows.length) { $('#today-list').innerHTML = '<div class="card">이 날짜에는 강의가 없습니다.</div>'; return; }
  const nowT = new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16);
  const isToday = $('#today-date').value === todayKST();
  $('#today-list').innerHTML = `<div class="stats" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">${rows.map((r) => {
    if (r.is_break) return `<div class="card" style="margin:0;opacity:.75"><h3 style="margin:0">${esc(r.course_title)} <span class="badge cancelled">휴강</span></h3>
      <div class="muted">${esc(fmtTime(r.start_time))}~${esc(fmtTime(r.end_time))} · ${esc(breakReason(r.course_id, $('#today-date').value))}</div></div>`;
    const done = +r.present + +r.late + +r.excused; const pct = r.enrolled ? Math.round((done / r.enrolled) * 100) : 0;
    const live = isToday && fmtTime(r.start_time) <= nowT && nowT <= fmtTime(r.end_time);
    return `<div class="card" style="margin:0;${live ? 'border-color:var(--green-700);border-width:3px' : ''}">
      <div style="display:flex;justify-content:space-between;gap:.5rem;align-items:start">
        <h3 style="margin:0">${esc(r.course_title)}</h3>${live ? '<span class="badge">진행 중</span>' : ''}</div>
      <div class="muted">${esc(fmtTime(r.start_time))}~${esc(fmtTime(r.end_time))} · ${esc(r.session_no || '')}회차${r.location ? ' · ' + esc(r.location) : ''}</div>
      <div style="font-size:1.6rem;font-weight:900;color:var(--green-800);margin:.3rem 0">${done} / ${r.enrolled}명 <small>(${pct}%)</small></div>
      <div style="height:14px;background:var(--green-100);border-radius:8px;overflow:hidden"><div style="height:100%;width:${pct}%;background:var(--green-700)"></div></div>
      <div class="muted" style="margin-top:.3rem">출석 ${done} · 미출석 ${Math.max(0, r.enrolled - done)}</div>
      <div class="btn-row"><button class="btn small primary" data-go-att="${r.course_id}|${r.session_id}">출석 처리</button>
        <button class="btn small" data-print="${r.session_id}">QR 인쇄</button></div></div>`;
  }).join('')}</div>`;
}
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go-att]');
  if (go) { const [c, s] = go.dataset.goAtt.split('|'); $('#att-course').value = c; openTab('attendance'); loadAttSessions(s); }
  const pr = e.target.closest('[data-print]');
  if (pr) window.open('print.html?ids=' + pr.dataset.print, '_blank');
});

// ============================== 출석부 ==============================
let attStudents = [], attRecords = {};
TAB_LOAD.attendance = () => loadAttSessions();
$('#att-course').addEventListener('change', () => loadAttSessions());
$('#att-session').addEventListener('change', () => loadAttList());
$('#att-search').addEventListener('input', () => renderAttList());

let attSeq = 0, stuSeq = 0;   // 빠르게 선택을 바꿀 때 늦게 도착한 이전 응답 무시
async function loadAttSessions(selectId) {
  const seq = ++attSeq;
  const cid = $('#att-course').value;
  $('#att-matrix').innerHTML = '';
  if (!cid) { $('#att-session').innerHTML = ''; $('#att-list').innerHTML = '<div class="card">먼저 강의를 등록해 주세요.</div>'; return; }
  const ss = must(await sb.from('sessions').select('*').eq('course_id', cid).order('session_date').order('start_time'));
  if (seq !== attSeq) return;
  $('#att-session').innerHTML = ss.map((s) => `<option value="${s.id}">${esc(s.session_no || '')}회차 · ${esc(fmtDate(s.session_date))} ${esc(fmtTime(s.start_time))}${inBreak(cid, s.session_date) ? ' (휴강)' : ''}</option>`).join('')
    || '<option value="">(회차 없음)</option>';
  const today = todayKST();
  const pick = selectId || (ss.find((s) => s.session_date === today) || ss.find((s) => s.session_date > today) || ss[ss.length - 1])?.id;
  if (pick) $('#att-session').value = pick;
  loadAttList();
}

async function loadAttList() {
  const seq = ++attSeq;
  const cid = $('#att-course').value, sid = $('#att-session').value;
  if (!sid) { $('#att-list').innerHTML = ''; $('#att-summary').innerHTML = ''; return; }
  const [stu, att] = await Promise.all([
    sb.from('students').select('id,name,phone,is_resident,dong').eq('course_id', cid).eq('status', 'enrolled').order('name'),
    sb.from('attendance').select('*').eq('session_id', sid),
  ]);
  if (seq !== attSeq) return;
  attStudents = must(stu);
  attRecords = Object.fromEntries(must(att).map((a) => [a.student_id, a]));
  renderAttList();
}

function renderAttList() {
  const kw = $('#att-search').value.trim();
  const list = attStudents.filter((s) => !kw || s.name.includes(kw));
  const recs = Object.values(attRecords);
  const pres = recs.filter((a) => a.status !== 'absent').length;
  $('#att-summary').innerHTML = `
    <div class="stat">수강생<b>${attStudents.length}</b></div>
    <div class="stat">출석<b class="st-present">${pres}</b></div>
    <div class="stat">미출석<b class="st-none">${Math.max(0, attStudents.length - pres)}</b></div>`;
  $('#att-list').innerHTML = `<div class="table-wrap"><table><thead><tr><th>이름</th><th>전화 뒤4</th><th>상태 변경</th><th>체크 시각 · 방식</th></tr></thead><tbody>
    ${list.map((s) => {
      const a = attRecords[s.id];
      const on = (k) => !!a && a.status !== 'absent' && k === 'present';
      return `<tr><td><b>${esc(s.name)}</b>${s.is_resident ? ' <span class="badge">구민</span>' : ''}</td><td>${esc((s.phone || '').slice(-4))}</td>
        <td><div class="seg" data-stu="${s.id}">${Object.entries(ATT_STATUS).map(([k, v]) =>
          `<button class="${k} ${on(k) ? 'on' : ''}" data-st="${k}" aria-pressed="${on(k)}">${v}</button>`).join('')}
          <button data-st="" title="출석 취소" aria-label="출석 취소">취소</button></div></td>
        <td>${a ? `${esc(ATT_LABEL_ALL[a.status] || '')} · ${esc(fmtDateTime(a.checked_at))} · ${METHOD_LABEL[a.method] || '관리자'}` : '<span class="st-none">미출석</span>'}</td></tr>`;
    }).join('') || '<tr><td colspan="4">수강생이 없습니다.</td></tr>'}</tbody></table></div>`;
}

// 출석 상태 변경 (1~3등급 모두 가능, 감사 로그 자동 기록)
$('#att-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-st]'); if (!btn) return;
  const studentId = btn.closest('[data-stu]').dataset.stu; const status = btn.dataset.st;
  const sid = $('#att-session').value; const cur = attRecords[studentId];
  if (status === '') {
    if (!cur) return;
    if (!(await modal('<h2>출석을 취소할까요?</h2><p>미출석 상태로 돌아갑니다. (수정 기록에 남습니다)</p>', { okText: '출석 취소', danger: true }))) return;
    must(await sb.from('attendance').delete().eq('id', cur.id));
    delete attRecords[studentId];
  } else {
    if (cur && cur.status !== 'absent') return;
    const row = must(await sb.from('attendance')
      .upsert({ session_id: sid, student_id: studentId, status, method: 'admin', ...(cur ? {} : { checked_at: new Date().toISOString() }) },
        { onConflict: 'session_id,student_id' }).select().single());
    attRecords[studentId] = row;
  }
  renderAttList();
  toast('저장했습니다.');
});

async function loadMatrix() {
  const cid = $('#att-course').value; if (!cid) return null;
  const [ss, stu] = await Promise.all([
    sb.from('sessions').select('id,session_no,session_date,start_time').eq('course_id', cid).order('session_date').order('start_time'),
    sb.from('students').select('id,name,phone,is_resident').eq('course_id', cid).eq('status', 'enrolled').order('name'),
  ]);
  const sessions = must(ss), students = must(stu);
  const ids = sessions.map((s) => s.id);
  const att = ids.length ? await fetchAll(() => sb.from('attendance').select('session_id,student_id,status').in('session_id', ids)) : [];
  const map = {}; att.forEach((a) => { map[a.student_id + a.session_id] = a.status; });
  return { sessions, students, map };
}
const MARK = { present: '○', late: '○', excused: '○', absent: '' };
const attended = (v) => !!v && v !== 'absent';
$('#att-matrix-btn').addEventListener('click', async () => {
  const m = await loadMatrix(); if (!m) return;
  const { sessions, students, map } = m;
  const cid = $('#att-course').value; const valid = sessions.filter((s) => !inBreak(cid, s.session_date));
  $('#att-matrix').innerHTML = `<h2>강의 전체 출석부 <small>○출석 · 휴강 회차는 출석률에서 제외</small></h2>
    <div class="table-wrap"><table><thead><tr><th>이름</th>${sessions.map((s) => `<th>${s.session_no || ''}회<br><small>${esc(s.session_date.slice(5))}${inBreak(cid, s.session_date) ? '<br>휴강' : ''}</small></th>`).join('')}<th>출석일수</th><th>출석률</th></tr></thead><tbody>
    ${students.map((st) => {
      let ok = 0;
      const cells = sessions.map((s) => {
        if (inBreak(cid, s.session_date)) return '<td class="st-none" style="text-align:center">-</td>';
        const v = map[st.id + s.id]; if (attended(v)) ok++;
        return `<td class="st-${v || 'none'}" style="text-align:center">${MARK[v] || '·'}</td>`;
      }).join('');
      return `<tr><td><b>${esc(st.name)}</b></td>${cells}<td><b>${ok}</b></td><td><b>${valid.length ? Math.round((ok / valid.length) * 100) : 0}%</b></td></tr>`;
    }).join('')}</tbody></table></div>`;
});
$('#att-matrix-csv').addEventListener('click', async () => {
  const m = await loadMatrix(); if (!m) return;
  const { sessions, students, map } = m;
  const cid = $('#att-course').value; const valid = sessions.filter((s) => !inBreak(cid, s.session_date));
  const aoa = [['이름', '전화번호', '서대문구민', ...sessions.map((s) => `${s.session_no || ''}회차(${s.session_date})${inBreak(cid, s.session_date) ? ' 휴강' : ''}`), '출석일수', '출석률(%)']];
  students.forEach((st) => {
    let ok = 0;
    const cells = sessions.map((s) => {
      if (inBreak(cid, s.session_date)) return '휴강';
      const v = map[st.id + s.id]; if (attended(v)) ok++; return attended(v) ? '출석' : '';
    });
    aoa.push([st.name, st.phone, st.is_resident ? 'Y' : 'N', ...cells, ok, valid.length ? Math.round((ok / valid.length) * 100) : 0]);
  });
  const title = courses.find((c) => c.id === $('#att-course').value)?.title || '강의';
  downloadBlob(new Blob([toCsv(aoa)], { type: 'text/csv;charset=utf-8' }), `출석부_${title}_${stamp()}.csv`);
});

// ============================== 수강생·대기자 ==============================
let stuAll = [];
TAB_LOAD.students = () => loadStudents();
$('#stu-course').addEventListener('change', () => loadStudents());
$('#stu-search').addEventListener('input', () => renderStudents());

async function loadStudents() {
  const cid = $('#stu-course').value;
  if (!cid) { $('#stu-enrolled').innerHTML = '<div class="card">먼저 강의를 등록해 주세요.</div>'; return; }
  const seq = ++stuSeq;
  const rows = must(await sb.from('students').select('*').eq('course_id', cid).order('wait_order', { nullsFirst: false }).order('name'));
  if (seq !== stuSeq) return;
  stuAll = rows;
  renderStudents();
}

function renderStudents() {
  const c = courses.find((x) => x.id === $('#stu-course').value) || {};
  const kw = $('#stu-search').value.trim().replace(/-/g, '');
  const match = (s) => !kw || s.name.includes(kw) || (s.phone || '').replace(/-/g, '').includes(kw);
  const enrolled = stuAll.filter((s) => s.status === 'enrolled');
  const waiting = stuAll.filter((s) => s.status === 'waiting').sort((a, b) => (a.wait_order || 0) - (b.wait_order || 0));
  const free = (c.capacity || 0) - enrolled.length;
  $('#stu-cap').innerHTML = `<div class="stats">
    <div class="stat">정원<b>${c.capacity ?? '-'}</b></div><div class="stat">수강<b>${enrolled.length}</b></div>
    <div class="stat">대기<b>${waiting.length}</b></div><div class="stat">빈자리<b>${Math.max(0, free)}</b></div></div>
    ${can(2) && free > 0 && waiting.length ? `<div class="notice" style="margin-top:.8rem">빈자리 ${free}석이 있습니다.
      <button class="btn primary small" id="stu-promote">대기 1순위 승격 (${esc(waiting[0].name)})</button></div>` : ''}`;

  const head = `<tr><th>이름</th><th>서대문구민</th><th>출생연도</th><th>성별</th><th>전화번호</th><th>상태</th><th>관리</th></tr>`;
  const row = (s, i, wait) => `<tr data-id="${s.id}">
    ${wait ? `<td><b>${s.wait_order ?? i + 1}</b></td>` : ''}
    <td><b>${esc(s.name)}</b></td>
    <td><label class="check"><input type="checkbox" data-resident ${s.is_resident ? 'checked' : ''}> ${s.is_resident ? '구민' : '미확인'}</label></td>
    <td>${esc(s.birth_year || '')}</td><td>${esc(s.gender || '')}</td><td>${esc(s.phone || '')}</td>
    <td>${can(2) ? `<select data-status style="min-width:110px">${Object.entries(STUDENT_STATUS).map(([k, v]) => `<option value="${k}" ${k === s.status ? 'selected' : ''}>${v}</option>`).join('')}</select>`
      : `<span class="badge ${s.status}">${STUDENT_STATUS[s.status]}</span>`}</td>
    <td><div class="btn-row" style="margin:0">
      ${wait && can(2) ? `<button class="btn small" data-move="-1" aria-label="위로">▲</button><button class="btn small" data-move="1" aria-label="아래로">▼</button><button class="btn small primary" data-promote>승격</button>` : ''}
      ${can(2) ? `<button class="btn small" data-edit>수정</button><button class="btn small danger" data-del>삭제</button>` : ''}
    </div></td></tr>`;
  const table = (list, wait) => `<div class="table-wrap"><table><thead>${wait ? head.replace('<tr>', '<tr><th>순번</th>') : head}</thead><tbody>
    ${list.filter(match).map((s, i) => row(s, i, wait)).join('') || `<tr><td colspan="9">${wait ? '대기자가 없습니다.' : '명단이 없습니다.'}</td></tr>`}</tbody></table></div>`;
  $('#stu-enrolled').innerHTML = table(enrolled, false);
  $('#stu-waiting').innerHTML = table(waiting, true);
  $('#stu-cancelled').innerHTML = table(stuAll.filter((s) => s.status === 'cancelled'), false);
}

$('#panel-students').addEventListener('click', async (e) => {
  if (e.target.closest('#stu-promote')) {
    const r = must(await sb.rpc('promote_next', { p_course: $('#stu-course').value }));
    toast(r.ok ? `${r.name} 님을 수강생으로 승격했습니다.` : r.message, !r.ok);
    await loadCourses(); return loadStudents();
  }
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const id = tr.dataset.id; const s = stuAll.find((x) => x.id === id);
  if (e.target.closest('[data-move]')) {
    must(await sb.rpc('move_waiting', { p_student: id, p_dir: +e.target.closest('[data-move]').dataset.move }));
    return loadStudents();
  }
  if (e.target.closest('[data-promote]')) {
    must(await sb.rpc('set_student_status', { p_student: id, p_status: 'enrolled' }));
    toast(`${s.name} 님을 수강생으로 승격했습니다.`); await loadCourses(); return loadStudents();
  }
  if (e.target.closest('[data-edit]')) return editStudent(s);
  if (e.target.closest('[data-del]')) {
    if (!(await modal(`<h2>${esc(s.name)} 님을 삭제할까요?</h2><p>출석 기록도 함께 삭제됩니다. 1등급 관리자는 '수정 기록'에서 되돌릴 수 있습니다.</p>`, { okText: '삭제', danger: true }))) return;
    must(await sb.from('students').delete().eq('id', id));
    toast('삭제했습니다.'); await loadCourses(); return loadStudents();
  }
});

// 서대문구민 확인 (3등급 이상) → 동일인의 다른 강좌에도 자동 반영
$('#panel-students').addEventListener('change', async (e) => {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const id = tr.dataset.id; const s = stuAll.find((x) => x.id === id);
  if (e.target.matches('[data-resident]')) {
    const { error } = await sb.rpc('set_resident', { p_student: id, p_is_resident: e.target.checked, p_dong: null });
    if (error) { e.target.checked = !e.target.checked; return toast(errMsg(error), true); }
    toast(e.target.checked ? '구민 확인 완료 (다른 강좌에도 반영)' : '구민 확인을 해제했습니다 (다른 강좌에도 반영)');
    return loadStudents();
  }
  if (e.target.matches('[data-status]')) {
    must(await sb.rpc('set_student_status', { p_student: id, p_status: e.target.value }));
    toast('상태를 변경했습니다.'); await loadCourses(); return loadStudents();
  }
});

function studentForm(s = {}) {
  return `<div class="stack">
    <div><label>이름</label><input name="name" value="${esc(s.name || '')}" required></div>
    <div><label>전화번호</label><input name="phone" inputmode="tel" value="${esc(s.phone || '')}"></div>
    <div class="row"><div><label>출생연도</label><input name="birth_year" inputmode="numeric" value="${esc(s.birth_year || '')}"></div>
      <div><label>성별</label><select name="gender"><option value=""></option>${['남', '여', '기타'].map((g) => `<option ${s.gender === g ? 'selected' : ''}>${g}</option>`).join('')}</select></div></div>
    <div><label class="check"><input type="checkbox" name="is_resident" ${s.is_resident ? 'checked' : ''}> 서대문구민</label></div>
    ${s.id ? '' : `<div><label>상태</label><select name="status"><option value="enrolled">수강</option><option value="waiting">대기</option></select></div>`}
    <div><label>메모</label><input name="memo" value="${esc(s.memo || '')}"></div></div>`;
}
function cleanStudent(v) {
  return { name: v.name.trim(), phone: v.phone.trim(), birth_year: parseInt(v.birth_year, 10) || null, gender: v.gender || null,
    is_resident: !!v.is_resident, memo: v.memo.trim() || null };
}
async function editStudent(s) {
  const v = await modal(`<h2>${esc(s.name)} 님 정보 수정</h2>${studentForm(s)}`, { okText: '저장' });
  if (!v || !v.name.trim()) return;
  must(await sb.from('students').update(cleanStudent(v)).eq('id', s.id));
  toast('저장했습니다.'); loadStudents();
}
$('#stu-add')?.addEventListener('click', async () => {
  const cid = $('#stu-course').value; if (!cid) return toast('먼저 강의를 선택해 주세요.', true);
  const v = await modal(`<h2>수강생/대기자 추가</h2>${studentForm()}`, { okText: '추가' });
  if (!v || !v.name.trim()) return;
  const waitMax = Math.max(0, ...stuAll.filter((s) => s.status === 'waiting').map((s) => s.wait_order || 0));
  must(await sb.from('students').insert({ ...cleanStudent(v), course_id: cid, status: v.status, wait_order: v.status === 'waiting' ? waitMax + 1 : null }));
  toast('추가했습니다.'); await loadCourses(); loadStudents();
});

// ============================== 강의·회차 ==============================
let currentCourse = null;
TAB_LOAD.courses = () => { renderCourses(); renderBreaks(); if (can(2)) loadRooms(); };

// ---- 강의실 태블릿 ----
let rooms = [];
async function loadRooms() {
  rooms = must(await sb.from('rooms').select('*').order('name'));
  const places = new Set(courses.map((c) => (c.location || '').trim()).filter(Boolean));
  const today = todayKST();
  $('#room-list').innerHTML = `<div class="table-wrap"><table><thead><tr><th>강의실</th><th>연결된 강의</th><th>태블릿</th><th>관리</th></tr></thead><tbody>
    ${rooms.map((r) => { const cs = courses.filter((c) => (c.location || '').trim() === r.name);
      return `<tr data-rid="${r.id}"><td><b>${esc(r.name)}</b></td>
        <td class="wrap">${cs.length ? esc(cs.map((c) => c.title).join(', ')) : '<span class="st-absent">연결된 강의 없음 — 강의의 강의실 이름을 확인하세요</span>'}</td>
        <td><button class="btn small primary" data-kqr>태블릿 주소</button></td>
        <td><div class="btn-row" style="margin:0"><button class="btn small" data-krename>이름 변경</button><button class="btn small" data-kregen>주소 재발급</button><button class="btn small danger" data-kdel>삭제</button></div></td></tr>`; }).join('')
      || '<tr><td colspan="4">강의실이 없습니다. [강의에 적힌 강의실로 목록 맞추기]를 눌러 주세요.</td></tr>'}</tbody></table></div>
    ${[...places].filter((p) => !rooms.some((r) => r.name === p)).length ? `<p class="notice warn" style="margin-top:.6rem">아직 태블릿이 없는 강의실: ${esc([...places].filter((p) => !rooms.some((r) => r.name === p)).join(', '))}</p>` : ''}`;
  void today;
}
$('#room-sync')?.addEventListener('click', async () => {
  const n = must(await sb.rpc('sync_rooms'));
  toast(n ? `강의실 ${n}개를 추가했습니다.` : '새로 추가할 강의실이 없습니다.'); loadRooms();
});
$('#room-add')?.addEventListener('click', async () => {
  const v = await modal('<h2>강의실 추가</h2><label for="m-room">강의실 이름</label><input id="m-room" name="name" placeholder="예: 3층 교육실"><p class="muted">강의에 적은 강의실 이름과 똑같이 적어 주세요.</p>', { okText: '추가' });
  if (!v || !v.name.trim()) return;
  must(await sb.from('rooms').insert({ name: v.name.trim() }));
  toast('강의실을 추가했습니다.'); loadRooms();
});
$('#room-list')?.addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-rid]'); if (!tr) return;
  const r = rooms.find((x) => x.id === tr.dataset.rid);
  if (e.target.closest('[data-kqr]')) {
    const url = kioskUrl(r);
    return modal(`<h2>${esc(r.name)} 태블릿 주소</h2>
      <p>이 강의실 태블릿의 <b>카메라로 QR을 찍어</b> 열고, 브라우저 메뉴의 <b>홈 화면에 추가</b>를 누르세요. 다음부터는 홈 화면 아이콘으로 바로 열립니다.</p>
      <div style="max-width:320px;margin:0 auto">${qrSvg(url)}</div>
      <p class="muted" style="word-break:break-all">${esc(url)}</p>
      <p class="notice warn">이 주소를 아는 사람은 이 강의실 강의에 출석 처리를 할 수 있습니다. 밖으로 새면 [주소 재발급]을 누르세요.</p>`, { okText: '닫기', cancelText: '' });
  }
  if (e.target.closest('[data-krename]')) {
    const v = await modal(`<h2>강의실 이름 변경</h2><label for="m-rn">새 이름</label><input id="m-rn" name="name" value="${esc(r.name)}"><p class="muted">강의에 적은 강의실 이름도 같게 바꿔야 연결됩니다.</p>`, { okText: '저장' });
    if (!v || !v.name.trim()) return;
    must(await sb.from('rooms').update({ name: v.name.trim() }).eq('id', r.id)); toast('저장했습니다.'); return loadRooms();
  }
  if (e.target.closest('[data-kregen]')) {
    if (!(await modal(`<h2>${esc(r.name)} 태블릿 주소를 재발급할까요?</h2><p>지금 쓰는 태블릿에서는 출석 화면이 열리지 않게 됩니다. 새 주소를 태블릿에서 다시 열어 주세요.</p>`, { okText: '재발급' }))) return;
    must(await sb.rpc('regenerate_room_token', { p_room: r.id })); toast('새 주소를 발급했습니다.'); return loadRooms();
  }
  if (e.target.closest('[data-kdel]')) {
    if (!(await modal(`<h2>${esc(r.name)} 강의실을 삭제할까요?</h2><p>이 강의실 태블릿 화면이 더 이상 열리지 않습니다. 강의·출석 기록은 그대로입니다.</p>`, { okText: '삭제', danger: true }))) return;
    must(await sb.from('rooms').delete().eq('id', r.id)); toast('삭제했습니다.'); return loadRooms();
  }
});

// 날짜 생성: 시작일부터 선택 요일마다, 휴강 날짜는 건너뛰고 count 회 채우기
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function genDates(startDate, weekdays, count, courseId) {
  const out = []; const d = new Date(startDate + 'T00:00:00');
  const days = weekdays.length ? weekdays : [d.getDay()];
  for (let guard = 0; out.length < count && guard < 800; guard++, d.setDate(d.getDate() + 1)) {
    const s = ymd(d);
    if (days.includes(d.getDay()) && !inBreak(courseId, s)) out.push(s);
  }
  return out;
}
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const weekdayPicker = (sel = []) => `<div><label>요일 (여러 개 선택 가능)</label><div class="seg">${WEEK.map((w, i) =>
  `<label class="check" style="min-height:48px;padding:0 .4rem;border:2px solid #9CA3AF;border-radius:10px"><input type="checkbox" name="wd${i}" ${sel.includes(i) ? 'checked' : ''}>${w}</label>`).join('')}</div></div>`;
const pickedDays = (v) => WEEK.map((_, i) => (v['wd' + i] ? i : -1)).filter((i) => i >= 0);
async function createSessions(courseId, v) {
  const dates = genDates(v.date, pickedDays(v), Math.min(100, Math.max(1, +v.repeat || 1)), courseId);
  if (!dates.length) return 0;
  must(await sb.from('sessions').upsert(dates.map((d) => ({ course_id: courseId, session_date: d, start_time: v.start, end_time: v.end || v.start })),
    { onConflict: 'course_id,session_date,start_time', ignoreDuplicates: true }));
  await renumber(courseId);
  return dates.length;
}
const scheduleForm = (title = '일정') => `<h3>${title}</h3><div class="stack">
  <div><label>첫 수업일</label><input type="date" name="date" value="${todayKST()}"></div>
  ${weekdayPicker()}
  <div class="row"><div><label>시작</label><input type="time" name="start" value="10:00"></div><div><label>종료</label><input type="time" name="end" value="12:00"></div></div>
  <div><label>총 회차 수</label><input type="number" name="repeat" min="1" max="100" value="1"><small>휴강 기간은 건너뛰고 회차 수를 채웁니다. (요일 미선택 시 첫 수업일 요일로 매주)</small></div></div>`;

$('#course-search').addEventListener('input', () => renderCourses());
function renderCourses() {
  const kw = $('#course-search').value.trim();
  const shown = courses.filter((c) => !kw || [c.title, c.instructor, c.location].some((x) => (x || '').includes(kw)));
  $('#course-list').innerHTML = `<div class="table-wrap"><table><thead><tr><th>강의명</th><th>강사</th><th>강의실</th><th>수료 기준</th><th>정원</th><th>수강</th><th>대기</th><th>회차</th><th>관리</th></tr></thead><tbody>
    ${shown.map((c) => `<tr data-cid="${c.id}"><td><b>${esc(c.title)}</b></td><td>${esc(c.instructor || '')}</td><td>${esc(c.location || '')}</td>
      <td>${c.completion_rate != null ? `<b>${c.completion_rate}%</b>` : `<span class="muted">전체 ${globalRate}%</span>`}</td>
      <td>${c.capacity}</td><td>${c.enrolled}</td><td>${c.waiting}</td><td>${c.session_count}${c.break_count ? ` <small>(휴강 ${c.break_count})</small>` : ''}</td>
      <td><div class="btn-row" style="margin:0"><button class="btn small primary" data-sessions>회차·QR</button>
      ${can(2) ? '<button class="btn small" data-cedit>수정</button><button class="btn small danger" data-cdel>삭제</button>' : ''}</div></td></tr>`).join('')
      || '<tr><td colspan="9">등록된 강의가 없습니다. 강의·명단 업로드 또는 [+ 강의 추가]로 등록하세요.</td></tr>'}</tbody></table></div>`;
  if (currentCourse) loadSessions(currentCourse);
}

const courseForm = (c = {}) => `<div class="stack">
  <div><label>강의명</label><input name="title" value="${esc(c.title || '')}" required></div>
  <div class="row"><div><label>강사</label><input name="instructor" value="${esc(c.instructor || '')}"></div>
    <div><label>강의실</label><input name="location" placeholder="예: 1강의실" value="${esc(c.location || '')}"></div></div>
  <div class="row"><div><label>정원</label><input name="capacity" type="number" min="0" value="${esc(c.capacity ?? 30)}"></div>
    <div><label>수료 기준 출석률(%)</label><input name="rate" type="number" min="0" max="100" value="${esc(c.completion_rate ?? '')}" placeholder="비우면 전체 기준 ${globalRate}%"></div></div></div>`;
const rateVal = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null; };

$('#course-add')?.addEventListener('click', async () => {
  const v = await modal(`<h2>강의 추가</h2>${courseForm()}
    <label class="check" style="margin-top:.6rem"><input type="checkbox" name="withSchedule" checked> 일정(회차)도 함께 만들기</label>${scheduleForm()}`, { okText: '추가' });
  if (!v || !v.title.trim()) return;
  const c = must(await sb.from('courses').insert({ title: v.title.trim(), instructor: v.instructor || null, location: v.location || null, capacity: +v.capacity || 0, completion_rate: rateVal(v.rate) }).select().single());
  if (c.location) await sb.rpc('sync_rooms');   // 새 강의실은 태블릿 목록에 자동 등록
  const n = v.withSchedule && v.date && v.start ? await createSessions(c.id, v) : 0;
  toast(`강의를 추가했습니다${n ? ` (회차 ${n}개)` : ''}. 수강생은 '수강생·대기자' 탭에서 추가하세요.`);
  currentCourse = c.id; await loadCourses(); renderCourses();
});

// ---- 휴강 기간 ----
function renderBreaks() {
  const title = (id) => (id ? courses.find((c) => c.id === id)?.title || '(삭제된 강의)' : '전체 강의');
  $('#break-list').innerHTML = `<div class="table-wrap"><table><thead><tr><th>기간</th><th>대상</th><th>사유</th>${can(2) ? '<th>관리</th>' : ''}</tr></thead><tbody>
    ${breaks.map((b) => `<tr data-bid="${b.id}"><td><b>${esc(fmtDate(b.start_date))}</b>${b.end_date !== b.start_date ? ` ~ <b>${esc(fmtDate(b.end_date))}</b>` : ''}</td>
      <td>${esc(title(b.course_id))}</td><td>${esc(b.reason || '')}</td>${can(2) ? '<td><button class="btn small danger" data-bdel>삭제</button></td>' : ''}</tr>`).join('')
      || `<tr><td colspan="4">등록된 휴강 기간이 없습니다.</td></tr>`}</tbody></table></div>`;
}
$('#break-add')?.addEventListener('click', async () => {
  const v = await modal(`<h2>휴강 기간 추가</h2><div class="stack">
    <div><label>대상</label><select name="course"><option value="">전체 강의</option>${courses.map((c) => `<option value="${c.id}">${esc(c.title)}</option>`).join('')}</select></div>
    <div class="row"><div><label>시작일</label><input type="date" name="start" value="${todayKST()}"></div><div><label>종료일</label><input type="date" name="end" value="${todayKST()}"></div></div>
    <div><label>사유</label><input name="reason" placeholder="예: 추석 연휴, 강사 사정"></div></div>`, { okText: '추가' });
  if (!v || !v.start) return;
  const end = v.end && v.end >= v.start ? v.end : v.start;
  must(await sb.from('breaks').insert({ course_id: v.course || null, start_date: v.start, end_date: end, reason: v.reason.trim() || null }));
  toast('휴강 기간을 추가했습니다.'); await loadCourses(); renderCourses(); renderBreaks();
});
$('#break-list').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-bid]'); if (!tr || !e.target.closest('[data-bdel]')) return;
  if (!(await modal('<h2>이 휴강 기간을 삭제할까요?</h2><p>해당 회차가 다시 정상 수업으로 계산됩니다.</p>', { okText: '삭제', danger: true }))) return;
  must(await sb.from('breaks').delete().eq('id', tr.dataset.bid));
  toast('삭제했습니다.'); await loadCourses(); renderCourses(); renderBreaks();
});

$('#course-list').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-cid]'); if (!tr) return;
  const c = courses.find((x) => x.id === tr.dataset.cid);
  if (e.target.closest('[data-sessions]')) { currentCourse = c.id; return loadSessions(c.id); }
  if (e.target.closest('[data-cedit]')) {
    const v = await modal(`<h2>강의 수정</h2>${courseForm(c)}`, { okText: '저장' });
    if (!v || !v.title.trim()) return;
    must(await sb.from('courses').update({ title: v.title.trim(), instructor: v.instructor || null, location: v.location || null, capacity: +v.capacity || 0, completion_rate: rateVal(v.rate) }).eq('id', c.id));
    if (v.location) await sb.rpc('sync_rooms');
    toast('저장했습니다.'); await loadCourses(); return renderCourses();
  }
  if (e.target.closest('[data-cdel]')) {
    const v = await modal(`<h2>「${esc(c.title)}」 강의를 삭제할까요?</h2><p>회차·명단·출석 기록이 모두 함께 삭제됩니다.<br>확인을 위해 강의명을 입력해 주세요.</p><input name="confirm">`, { okText: '삭제', danger: true });
    if (!v || v.confirm.trim() !== c.title) return v && toast('강의명이 일치하지 않습니다.', true);
    must(await sb.from('courses').delete().eq('id', c.id));
    currentCourse = null; $('#session-area').classList.add('hidden');
    toast('삭제했습니다.'); await loadCourses(); renderCourses();
  }
});

let sessionsCache = [];
async function loadSessions(cid) {
  const c = courses.find((x) => x.id === cid); if (!c) return;
  sessionsCache = must(await sb.from('sessions').select('*').eq('course_id', cid).order('session_date').order('start_time'));
  $('#session-area').classList.remove('hidden');
  $('#session-title').textContent = `「${c.title}」 회차 · QR`;
  $('#session-list').innerHTML = `<div class="table-wrap"><table><thead><tr><th>회차</th><th>날짜</th><th>시간</th><th>QR</th><th>관리</th></tr></thead><tbody>
    ${sessionsCache.map((s) => `<tr data-sid="${s.id}"><td><b>${s.session_no || ''}</b></td><td>${esc(fmtDate(s.session_date))}${inBreak(s.course_id, s.session_date) ? ` <span class="badge cancelled">휴강</span>` : ''}</td><td>${esc(fmtTime(s.start_time))}~${esc(fmtTime(s.end_time))}</td>
      <td><div class="btn-row" style="margin:0"><button class="btn small" data-qrshow>보기</button><button class="btn small" data-qrpng>이미지 저장</button><button class="btn small primary" data-print="${s.id}">인쇄</button></div></td>
      <td><div class="btn-row" style="margin:0">${can(2) ? '<button class="btn small" data-sedit>수정</button><button class="btn small" data-regen>QR 재발급</button><button class="btn small danger" data-sdel>삭제</button>' : ''}</div></td></tr>`).join('')
      || '<tr><td colspan="5">회차가 없습니다.</td></tr>'}</tbody></table></div>`;
  $('#session-area').scrollIntoView({ behavior: 'smooth' });
}

const sessionForm = (s = {}) => `<div class="stack">
  <div><label>날짜</label><input type="date" name="date" value="${esc(s.session_date || todayKST())}"></div>
  <div class="row"><div><label>시작</label><input type="time" name="start" value="${esc(fmtTime(s.start_time) || '10:00')}"></div>
    <div><label>종료</label><input type="time" name="end" value="${esc(fmtTime(s.end_time) || '12:00')}"></div></div>
  ${s.id ? '' : `${weekdayPicker()}<div><label>회차 수</label><input type="number" name="repeat" min="1" max="100" value="1"><small>선택한 요일마다 만들고, 휴강 날짜는 건너뛰어 회차 수를 채웁니다.</small></div>`}</div>`;

async function renumber(cid) {
  const ss = must(await sb.from('sessions').select('id,session_no').eq('course_id', cid).order('session_date').order('start_time'));
  for (let i = 0; i < ss.length; i++) if (ss[i].session_no !== i + 1) must(await sb.from('sessions').update({ session_no: i + 1 }).eq('id', ss[i].id));
}

$('#session-add')?.addEventListener('click', async () => {
  const v = await modal(`<h2>회차 추가</h2>${sessionForm()}`, { okText: '추가' });
  if (!v || !v.date || !v.start) return;
  const n = await createSessions(currentCourse, v);
  toast(n ? `${n}개 회차를 추가했습니다.` : '추가할 날짜가 없습니다 (휴강 기간 확인).', !n); await loadCourses(); loadSessions(currentCourse);
});

$('#session-list').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-sid]'); if (!tr) return;
  const s = sessionsCache.find((x) => x.id === tr.dataset.sid); const c = courses.find((x) => x.id === s.course_id);
  if (e.target.closest('[data-qrshow]')) {
    return modal(`<h2>${esc(c.title)}</h2><p>${esc(s.session_no || '')}회차 · ${esc(fmtDate(s.session_date))} ${esc(fmtTime(s.start_time))}~${esc(fmtTime(s.end_time))}</p>
      <div style="max-width:360px;margin:0 auto">${qrSvg(attendUrl(s))}</div><p class="muted" style="word-break:break-all">${esc(attendUrl(s))}</p>`, { okText: '닫기', cancelText: '' });
  }
  if (e.target.closest('[data-qrpng]')) {
    return downloadBlob(await qrPngBlob(s, c), `QR_${c.title}_${s.session_date}_${fmtTime(s.start_time).replace(':', '')}.png`);
  }
  if (e.target.closest('[data-sedit]')) {
    const v = await modal(`<h2>회차 수정</h2>${sessionForm(s)}`, { okText: '저장' });
    if (!v) return;
    must(await sb.from('sessions').update({ session_date: v.date, start_time: v.start, end_time: v.end }).eq('id', s.id));
    await renumber(s.course_id); toast('저장했습니다.'); return loadSessions(s.course_id);
  }
  if (e.target.closest('[data-regen]')) {
    if (!(await modal('<h2>QR을 재발급할까요?</h2><p>이전에 인쇄한 QR은 더 이상 사용할 수 없습니다. 새 QR을 다시 인쇄해 주세요.</p>', { okText: '재발급' }))) return;
    must(await sb.rpc('regenerate_qr', { p_session: s.id }));
    toast('새 QR을 발급했습니다.'); return loadSessions(s.course_id);
  }
  if (e.target.closest('[data-sdel]')) {
    if (!(await modal('<h2>이 회차를 삭제할까요?</h2><p>이 회차의 출석 기록도 함께 삭제됩니다.</p>', { okText: '삭제', danger: true }))) return;
    must(await sb.from('sessions').delete().eq('id', s.id));
    await renumber(s.course_id); toast('삭제했습니다.'); await loadCourses(); loadSessions(s.course_id);
  }
});

// ============================== QR 인쇄 ==============================
TAB_LOAD.qr = () => loadQrList();
$('#qr-date').addEventListener('change', () => loadQrList());
$('#qr-course').addEventListener('change', () => loadQrList());
async function loadQrList() {
  let q = sb.from('sessions').select('id,session_no,session_date,start_time,end_time,course_id,courses(title,location)').order('session_date').order('start_time');
  if ($('#qr-course').value) q = q.eq('course_id', $('#qr-course').value);
  else if ($('#qr-date').value) q = q.eq('session_date', $('#qr-date').value);
  const rows = must(await q.limit(500));
  $('#qr-list').innerHTML = `<div class="table-wrap"><table><thead><tr><th>선택</th><th>강의</th><th>회차</th><th>날짜</th><th>시간</th><th>강의실</th></tr></thead><tbody>
    ${rows.map((s) => `<tr><td><input type="checkbox" class="qr-pick" value="${s.id}" checked aria-label="선택"></td><td><b>${esc(s.courses?.title)}</b></td><td>${s.session_no || ''}</td>
      <td>${esc(fmtDate(s.session_date))}</td><td>${esc(fmtTime(s.start_time))}~${esc(fmtTime(s.end_time))}</td><td>${esc(s.courses?.location || '')}</td></tr>`).join('')
      || '<tr><td colspan="6">해당하는 회차가 없습니다.</td></tr>'}</tbody></table></div>`;
}
$('#qr-all').addEventListener('click', () => { const all = $$('.qr-pick'); const on = all.some((c) => !c.checked); all.forEach((c) => { c.checked = on; }); });
$('#qr-print').addEventListener('click', () => {
  const ids = $$('.qr-pick').filter((c) => c.checked).map((c) => c.value);
  if (!ids.length) return toast('인쇄할 회차를 선택해 주세요.', true);
  sessionStorage.setItem('print-ids', JSON.stringify(ids));
  window.open('print.html?from=session', '_blank');
});

// ============================== 명단 업로드 ==============================
let pendingImport = null;
$('#upload-template')?.addEventListener('click', downloadTemplate);
$('#upload-file')?.addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const rows = await readRows(file);
    pendingImport = buildImport(rows, { isBreak: (title, d) => inBreak(courses.find((x) => x.title === title)?.id, d) });
  } catch (err) { return toast('파일을 읽을 수 없습니다: ' + errMsg(err), true); }
  const { courses: list, warnings } = pendingImport;
  const label = { enrolled: '수강', waiting: '대기', cancelled: '취소', null: '자동' };
  $('#upload-preview').innerHTML = `<div class="card"><h2 style="margin-top:0">미리보기</h2>
    <p>강의 <b>${list.length}</b>개 · 회차 <b>${list.reduce((n, c) => n + c.sessions.length, 0)}</b>개 · 명단 <b>${list.reduce((n, c) => n + c.students.length, 0)}</b>명</p>
    ${warnings.length ? `<div class="notice warn">${warnings.slice(0, 10).map(esc).join('<br>')}${warnings.length > 10 ? `<br>외 ${warnings.length - 10}건` : ''}</div>` : ''}
    <div class="table-wrap" style="margin-top:.8rem"><table><thead><tr><th>강의명</th><th>정원</th><th>회차</th><th>첫 회차</th><th>마지막 회차</th><th>명단</th><th>상태별</th><th>구민</th></tr></thead><tbody>
    ${list.map((c) => {
      const by = {}; c.students.forEach((s) => { by[s.status] = (by[s.status] || 0) + 1; });
      const last = c.sessions[c.sessions.length - 1];
      return `<tr><td><b>${esc(c.title)}</b></td><td>${esc(c.capacity || '(기존/30)')}</td><td>${c.sessions.length}${c.auto ? `<br><small>${esc(c.auto)}</small>` : ''}</td>
        <td>${c.sessions[0] ? esc(fmtDate(c.sessions[0].date) + ' ' + c.sessions[0].start) : '-'}</td><td>${last ? esc(fmtDate(last.date)) : '-'}</td><td>${c.students.length}</td>
        <td>${Object.entries(by).map(([k, n]) => `${label[k]} ${n}`).join(' · ')}</td><td>${c.students.filter((s) => s.is_resident).length}</td></tr>`;
    }).join('')}</tbody></table></div>
    <div class="btn-row"><button class="btn primary" id="upload-go">이대로 등록하기</button></div></div>`;
});
document.addEventListener('click', async (e) => {
  if (!e.target.closest('#upload-go') || !pendingImport) return;
  const btn = e.target.closest('#upload-go'); btn.disabled = true; btn.textContent = '등록 중…';
  try {
    const total = { courses: 0, sessions: 0, students: 0, waiting: 0 };
    const list = pendingImport.courses;
    for (let i = 0; i < list.length; i += 10) {            // 10개 강의씩 나눠 전송
      const r = must(await sb.rpc('import_roster', { p_data: { courses: list.slice(i, i + 10) } }));
      Object.keys(total).forEach((k) => { total[k] += r[k]; });
    }
    $('#upload-preview').innerHTML = `<div class="notice">등록 완료: 강의 ${total.courses}개, 회차 ${total.sessions}개, 명단 ${total.students}명 (대기 ${total.waiting}명).<br>
      QR 인쇄 탭에서 강의별 QR을 출력하세요.</div>`;
    pendingImport = null; $('#upload-file').value = '';
    await loadCourses();
  } catch { btn.disabled = false; btn.textContent = '이대로 등록하기'; }
});

// ============================== 수정 기록 ==============================
const ACTION_LABEL = { INSERT: '추가', UPDATE: '수정', DELETE: '삭제', UNDO: '되돌리기', IMPORT: '명단 업로드', BACKUP_RESTORE: '백업 복구', PURGE: '전체 삭제', DESTROY: '완전 파기', ADMIN: '관리자 승인/등급' };
let nameCache = null;
TAB_LOAD.audit = () => { if (!$('#audit-from').value) { $('#audit-from').value = new Date(Date.now() - 6 * 86400e3 + 9 * 3600e3).toISOString().slice(0, 10); $('#audit-to').value = todayKST(); } loadAudit(); };
$('#audit-load').addEventListener('click', () => loadAudit());

async function loadAudit() {
  if (!nameCache) {
    const [st, se] = await Promise.all([
      fetchAll(() => sb.from('students').select('id,name')),
      fetchAll(() => sb.from('sessions').select('id,session_no,session_date,courses(title)')),
    ]);
    nameCache = { student: Object.fromEntries(st.map((s) => [s.id, s.name])), session: Object.fromEntries(se.map((s) => [s.id, `${s.courses?.title || ''} ${s.session_no || ''}회차(${s.session_date})`])),
      course: Object.fromEntries(courses.map((c) => [c.id, c.title])) };
  }
  let q = sb.from('audit_logs').select('*').order('changed_at', { ascending: false }).limit(300);
  if ($('#audit-table').value) q = q.eq('table_name', $('#audit-table').value);
  if ($('#audit-from').value) q = q.gte('changed_at', $('#audit-from').value + 'T00:00:00+09:00');
  if ($('#audit-to').value) q = q.lte('changed_at', $('#audit-to').value + 'T23:59:59+09:00');
  let rows = must(await q);
  const kw = $('#audit-q').value.trim();
  if (kw) rows = rows.filter((r) => JSON.stringify(r).includes(kw));

  const target = (r) => {
    const d = r.new_data || r.old_data || {};
    if (r.table_name === 'attendance') return `${nameCache.student[d.student_id] || '(삭제된 수강생)'} · ${nameCache.session[d.session_id] || ''}`;
    if (r.table_name === 'students') return `${d.name || ''}${d.course_id ? ' · ' + (nameCache.course[d.course_id] || '') : ''}`;
    if (r.table_name === 'sessions') return `${nameCache.course[d.course_id] || ''} ${d.session_no || ''}회차 ${d.session_date || ''}`;
    if (r.table_name === 'courses') return d.title || '';
    return '';
  };
  const fmtVal = (k, v) => {
    if (v == null || v === '') return '(없음)';
    if (k === 'status') return ATT_LABEL_ALL[v] || STUDENT_STATUS[v] || v;
    if (k === 'is_resident' || k === 'enforce_checkin_window') return v ? '예' : '아니오';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  };
  const detail = (r) => {
    if (r.summary) return esc(r.summary);
    if (r.changes) return Object.entries(r.changes).map(([k, v]) => `<b>${esc(FIELD_LABEL[k] || k)}</b>: ${esc(fmtVal(k, v.old))} → <b>${esc(fmtVal(k, v.new))}</b>`).join('<br>');
    if (r.table_name === 'breaks' && (r.action === 'INSERT' || r.action === 'DELETE')) { const b = r.new_data || r.old_data; return `휴강 ${esc(b.start_date)}~${esc(b.end_date)} ${esc(b.reason || '')}`; }
    if (r.action === 'INSERT') return r.table_name === 'attendance' ? `상태 ${esc(fmtVal('status', r.new_data?.status))}` : '새로 추가';
    if (r.action === 'DELETE') return r.table_name === 'attendance' ? `기존 상태 ${esc(fmtVal('status', r.old_data?.status))}` : '삭제됨';
    return '';
  };
  $('#audit-list').innerHTML = `<p class="muted">${rows.length}건 (최근 300건까지)</p><div class="table-wrap"><table><thead><tr><th>일시</th><th>관리자</th><th>구분</th><th>작업</th><th>대상</th><th>변경 내용 (이전 → 새 값)</th>${can(1) ? '<th></th>' : ''}</tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${esc(fmtDateTime(r.changed_at))}</td><td>${esc(r.actor_name || '')}<br><small>${esc(r.actor_email || '')}</small></td>
      <td>${esc(TABLE_LABEL[r.table_name] || r.table_name)}</td><td><b>${esc(ACTION_LABEL[r.action] || r.action)}</b></td><td class="wrap">${esc(target(r))}</td>
      <td class="wrap">${detail(r)}</td>${can(1) ? `<td>${r.action === 'DELETE' ? `<button class="btn small" data-undo="${r.id}">되돌리기</button>` : ''}</td>` : ''}</tr>`).join('')
      || '<tr><td colspan="7">기록이 없습니다.</td></tr>'}</tbody></table></div>`;
}
$('#audit-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-undo]'); if (!b) return;
  if (!(await modal('<h2>삭제를 되돌릴까요?</h2><p>같은 작업에서 함께 삭제된 회차·명단·출석 기록도 함께 복원됩니다.</p>', { okText: '되돌리기' }))) return;
  const r = must(await sb.rpc('undo_delete', { p_log_id: +b.dataset.undo }));
  toast(`${r.restored}건을 복원했습니다.`); nameCache = null; await loadCourses(); loadAudit();
});

// ============================== 내려받기 · 백업 · 복구 ==============================
const exportAll = async () => must(await sb.rpc('export_all'));
$('#dl-xlsx').addEventListener('click', async () => downloadXlsx(await exportAll()));
$('#dl-csv').addEventListener('click', async () => downloadCsvs(await exportAll()));
$('#dl-json').addEventListener('click', async () => downloadJson(await exportAll()));

const BK_FOLDERS = [['daily', '매일 자동'], ['weekly', '주간 보관'], ['manual', '수동'], ['pre-restore', '복구 직전'], ['pre-purge', '전체삭제 직전'], ['pre-deploy', 'DB 변경 직전']];
// 백업은 gzip 으로 압축해 저장 (1년치도 수 MB → 무료 저장공간 1GB 안에서 넉넉)
const canGzip = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
async function gzipBlob(text) {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
}
async function readBackupBlob(blob, name = '') {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  const isGz = head[0] === 0x1f && head[1] === 0x8b;
  if (isGz && !canGzip) throw new Error('이 브라우저는 압축 백업을 열 수 없습니다. 최신 크롬·엣지·사파리를 사용해 주세요.');
  const text = isGz ? await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text() : await blob.text();
  return JSON.parse(text);
}
async function saveBackup(folder, bk) {
  const json = JSON.stringify(bk);
  const path = `${folder}/backup-${stamp()}.json${canGzip ? '.gz' : ''}`;
  const body = canGzip ? await gzipBlob(json) : new Blob([json], { type: 'application/json' });
  const { error } = await sb.storage.from('backups').upload(path, body, { upsert: true, contentType: canGzip ? 'application/gzip' : 'application/json' });
  if (error) throw error;
  return path;
}
TAB_LOAD.backup = () => { if (can(1)) loadBackups(); };
$('#bk-refresh')?.addEventListener('click', () => loadBackups());
async function loadBackups() {
  const all = [];
  for (const [folder, label] of BK_FOLDERS) {
    const { data, error } = await sb.storage.from('backups').list(folder, { limit: 100, sortBy: { column: 'name', order: 'desc' } });
    if (error) { toast(errMsg(error), true); continue; }
    data.filter((f) => /\.json(\.gz)?$/.test(f.name)).forEach((f) => all.push({ path: `${folder}/${f.name}`, label, name: f.name, at: f.created_at, size: f.metadata?.size }));
  }
  all.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  $('#bk-list').innerHTML = `<div class="table-wrap" style="margin-top:.8rem"><table><thead><tr><th>저장 일시</th><th>종류</th><th>파일</th><th>크기</th><th>복구</th></tr></thead><tbody>
    ${all.map((f) => `<tr data-path="${esc(f.path)}"><td>${esc(fmtDateTime(f.at))}</td><td>${esc(f.label)}</td><td>${esc(f.name)}</td><td>${f.size ? Math.ceil(f.size / 1024) + 'KB' : ''}</td>
      <td><div class="btn-row" style="margin:0"><button class="btn small primary" data-restore>복구</button><button class="btn small" data-bkdl>받기</button></div></td></tr>`).join('')
      || '<tr><td colspan="5">저장된 백업이 없습니다. [지금 백업하기]를 눌러 보세요.</td></tr>'}</tbody></table></div>`;
}
$('#bk-now')?.addEventListener('click', async () => {
  try { const p = await saveBackup('manual', await exportAll()); toast('백업 저장: ' + p); loadBackups(); }
  catch (e) { toast(errMsg(e), true); }
});
$('#bk-list')?.addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-path]'); if (!tr) return;
  const { data, error } = await sb.storage.from('backups').download(tr.dataset.path);
  if (error) return toast(errMsg(error), true);
  if (e.target.closest('[data-bkdl]')) return downloadBlob(data, tr.dataset.path.split('/').pop());
  if (e.target.closest('[data-restore]')) {
    try { restoreFlow(await readBackupBlob(data), tr.dataset.path); } catch (err) { toast('백업 파일을 읽을 수 없습니다: ' + errMsg(err), true); }
  }
});
$('#bk-file')?.addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { restoreFlow(await readBackupBlob(f), f.name); } catch { toast('백업 파일(JSON)을 읽을 수 없습니다.', true); }
  e.target.value = '';
});

// '복구' 버튼 처리: 확인창 → 현재 상태 자동 백업 → restore_backup RPC(1등급 검증, 한 트랜잭션)
async function restoreFlow(bk, label) {
  const t = bk?.tables;
  if (!t || !Array.isArray(t.courses)) return toast('인생케어 출석부 백업 파일이 아닙니다.', true);
  const v = await modal(`<h2>백업으로 복구</h2>
    <p><b>${esc(label)}</b><br>백업 시각: ${esc(fmtDateTime(bk.created_at))}<br>
      강의 ${t.courses.length} · 회차 ${t.sessions?.length || 0} · 명단 ${t.students?.length || 0} · 출석 ${t.attendance?.length || 0}</p>
    <label for="m-mode">복구 방식</label><select id="m-mode" name="mode">
      <option value="replace">완전 복원 (현재 데이터를 지우고 백업 시점으로) - 권장</option>
      <option value="merge">병합 (현재 데이터 유지 + 백업 내용 덮어쓰기)</option></select>
    <p class="muted">복구 직전 현재 상태가 자동으로 백업됩니다.</p>
    <label for="m-confirm">확인을 위해 <b>복구</b> 라고 입력하세요</label><input id="m-confirm" name="confirm">`, { okText: '복구 실행', danger: true });
  if (!v) return;
  if (v.confirm.trim() !== '복구') return toast('확인 문구가 일치하지 않습니다.', true);
  const mode = v.mode === 'merge' ? 'merge' : 'replace';
  try {
    toast('현재 상태를 백업하는 중…');
    await saveBackup('pre-restore', await exportAll());
    // 큰 백업도 안정적으로: 표마다 2,000행씩 나눠 올린 뒤 한 번에(한 트랜잭션) 복구
    const rid = crypto.randomUUID(); let seq = 0;
    must(await sb.rpc('restore_stage', { p_restore: rid, p_seq: seq++, p_part: { app_settings: t.app_settings || {} } }));
    for (const [tbl, rows] of Object.entries(t)) {
      if (!Array.isArray(rows)) continue;
      for (let i = 0; i < rows.length || i === 0; i += 2000) {
        must(await sb.rpc('restore_stage', { p_restore: rid, p_seq: seq++, p_part: { [tbl]: rows.slice(i, i + 2000) } }));
        if (!rows.length) break;
      }
      toast(`백업 올리는 중… (${tbl})`);
    }
    const r = must(await sb.rpc('restore_commit', { p_restore: rid, p_mode: mode, p_label: label, p_created_at: bk.created_at || null }));
    toast(`복구 완료: 강의 ${r.courses}, 회차 ${r.sessions}, 명단 ${r.students}, 출석 ${r.attendance}`);
    nameCache = null; await loadCourses(); loadBackups();
  } catch (e) { toast('복구 실패: ' + errMsg(e), true); }
}

// 전체 삭제 (1등급): 자동 백업(Storage + 내 PC) → '전체삭제' 입력 → purge_all
$('#purge-btn')?.addEventListener('click', async () => {
  const v = await modal(`<h2 style="color:var(--danger)">전체 삭제</h2>
    <p>강의·회차·명단·대기자·출석 데이터가 모두 삭제됩니다. 관리자 계정·등급·수정 기록은 유지됩니다.</p>
    <p>실행 직전 백업이 자동 저장되고 내 PC로도 내려받아집니다.</p>
    <label for="m-purge">확인 문구 <b>전체삭제</b> 를 입력하세요</label><input id="m-purge" name="confirm" autocomplete="off">`, { okText: '전체 삭제 실행', danger: true });
  if (!v) return;
  if (v.confirm.trim() !== '전체삭제') return toast('확인 문구가 일치하지 않습니다.', true);
  try {
    const bk = await exportAll();
    const path = await saveBackup('pre-purge', bk);   // 백업 실패 시 삭제하지 않음
    downloadJson(bk, '전체삭제직전백업');
    const r = must(await sb.rpc('purge_all', { p_confirm: '전체삭제', p_backup_path: path }));
    toast(`전체 삭제 완료 (강의 ${r.courses}개, 명단 ${r.students}명). 백업: ${path}`);
    currentCourse = null; nameCache = null; await loadCourses(); loadBackups();
  } catch (e) { toast('전체 삭제 중단: ' + errMsg(e), true); }
});

// 완전 파기 (1등급): DB 개인정보 + 저장소 백업 전부 삭제, 되살릴 수 없음
async function listAllBackups() {
  const paths = [];
  const folders = ['', ...BK_FOLDERS.map(([f]) => f)];
  for (const folder of folders) {
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await sb.storage.from('backups').list(folder, { limit: 100, offset, sortBy: { column: 'name', order: 'asc' } });
      if (error) throw error;
      data.filter((f) => f.id || /\.(json|gz)$/.test(f.name)).forEach((f) => paths.push(folder ? `${folder}/${f.name}` : f.name));
      if (data.length < 100) break;
    }
  }
  return [...new Set(paths)];
}
$('#destroy-btn')?.addEventListener('click', async () => {
  let files = [];
  try { files = await listAllBackups(); } catch (e) { return toast('백업 목록을 읽을 수 없습니다: ' + errMsg(e), true); }
  const v = await modal(`<h2 style="color:var(--danger)">완전 파기</h2>
    <p><b>되살릴 수 없습니다.</b> 강의 ${courses.length}개와 그 명단·출석, 수정 기록 속 개인정보, 저장소 백업 파일 ${files.length}개가 모두 삭제됩니다.</p>
    <p>관리자 계정·등급·설정과 파기 기록만 남습니다.</p>
    <label class="check"><input type="checkbox" name="agree"> 파기 대상이 맞고, 되살릴 수 없음을 확인했습니다</label>
    <label for="m-destroy" style="margin-top:.6rem">확인 문구 <b>완전파기</b> 를 입력하세요</label><input id="m-destroy" name="confirm" autocomplete="off">`, { okText: '완전 파기 실행', danger: true });
  if (!v) return;
  if (!v.agree) return toast('확인란에 체크해 주세요.', true);
  if (v.confirm.trim() !== '완전파기') return toast('확인 문구가 일치하지 않습니다.', true);
  try {
    const r = must(await sb.rpc('destroy_all', { p_confirm: '완전파기' }));
    for (let i = 0; i < files.length; i += 100) await sb.storage.from('backups').remove(files.slice(i, i + 100));
    const left = (await listAllBackups().catch(() => files)).length;   // 실제로 남은 파일 수로 확인
    await sb.rpc('destroy_finish', { p_log_id: r.log_id, p_files_deleted: Math.max(0, files.length - left), p_files_failed: left });
    await modal(`<h2>완전 파기 완료</h2>
      <p>강의 ${r.courses}개, 명단 ${r.students}명, 출석 ${r.attendance}건, 수정 기록 ${r.audit_logs}건, 저장소 백업 ${files.length - left}개를 삭제했습니다.</p>
      ${left ? `<p class="notice error">남은 백업 파일 ${left}개 — [완전 파기]를 한 번 더 눌러 주세요.</p>` : ''}
      <p>GitHub 의 암호화 백업은 30일 뒤 자동 삭제됩니다. 바로 지우려면 GitHub 저장소 → Actions → 실행 기록 → Artifacts 에서 삭제하세요.</p>`, { okText: '확인', cancelText: '' });
    currentCourse = null; nameCache = null; await loadCourses(); loadBackups();
  } catch (e) { toast('완전 파기 중 오류: ' + errMsg(e), true); }
});

// ============================== 관리자·설정 (1등급) ==============================
TAB_LOAD.admins = () => loadAdmins();
const tempPassword = () => { const c = 'abcdefghjkmnpqrstuvwxyz23456789'; let p = ''; const r = crypto.getRandomValues(new Uint32Array(8)); r.forEach((x) => { p += c[x % c.length]; }); return p; };
async function resetPassword(a) {
  const temp = tempPassword();
  const v = await modal(`<h2>${esc(a.name)} (${esc(a.username || '')}) 비밀번호 초기화</h2>
    <label for="m-temp">임시 비밀번호 (8자 이상)</label><input id="m-temp" name="temp" value="${temp}" style="font-size:1.4rem;letter-spacing:2px">
    <p>초기화 후 이 임시 비밀번호를 본인에게 <b>전화·문자</b>로 알려 주세요. 로그인하면 새 비밀번호를 정하게 됩니다.</p>`, { okText: '초기화' });
  if (!v) return;
  must(await sb.rpc('admin_reset_password', { p_target: a.id, p_temp_password: v.temp.trim() }));
  await modal(`<h2>초기화 완료</h2><p>아이디: <b>${esc(a.username || '')}</b></p><p style="font-size:1.6rem">임시 비밀번호: <b>${esc(v.temp.trim())}</b></p>`, { okText: '확인', cancelText: '' });
  loadAdmins();
}
let adminList = [];
// 4등급 담당 강좌 지정 (1등급)
async function assignCourses(a) {
  const cur = new Set(must(await sb.from('admin_courses').select('course_id').eq('admin_id', a.id)).map((x) => x.course_id));
  const v = await modal(`<h2>${esc(a.name)} (${esc(a.username || '')}) 담당 강좌</h2>
    <p>선택한 강좌의 <b>이름·전화번호·출석 여부</b>만 보고, <b>출석 변경</b>만 할 수 있습니다.</p>
    <div class="stack">${courses.map((c, i) => `<label class="check"><input type="checkbox" name="c${i}" ${cur.has(c.id) ? 'checked' : ''}> ${esc(c.title)}</label>`).join('') || '등록된 강좌가 없습니다.'}</div>`, { okText: '저장' });
  if (!v) return;
  const ids = courses.filter((c, i) => v['c' + i]).map((c) => c.id);
  must(await sb.rpc('set_admin_courses', { p_admin: a.id, p_courses: ids }));
  toast(`담당 강좌 ${ids.length}개를 저장했습니다.`); loadAdmins();
}
async function loadAdmins() {
  const list = must(await sb.from('admins').select('*').order('created_at')); adminList = list;
  const assigns = must(await sb.from('admin_courses').select('admin_id,course_id'));
  const titleOf = Object.fromEntries(courses.map((c) => [c.id, c.title]));
  const assignedTitles = (id) => assigns.filter((x) => x.admin_id === id).map((x) => titleOf[x.course_id]).filter(Boolean);
  const reqs = must(await sb.from('password_reset_requests').select('*').eq('status', 'open').order('requested_at'));
  const byId = Object.fromEntries(list.map((a) => [a.id, a]));
  $('#adm-resets').innerHTML = `<div class="table-wrap"><table><thead><tr><th>요청 일시</th><th>아이디</th><th>이름</th><th>전화</th><th>처리</th></tr></thead><tbody>
    ${reqs.map((r) => { const a = byId[r.admin_id] || {}; return `<tr data-aid="${r.admin_id}" data-req="${r.id}"><td>${esc(fmtDateTime(r.requested_at))}</td><td><b>${esc(a.username || '')}</b></td><td>${esc(a.name || '')}</td><td>${esc(a.phone || '')}</td>
      <td><div class="btn-row" style="margin:0"><button class="btn small primary" data-reset>임시 비밀번호 발급</button><button class="btn small" data-dismiss>요청 닫기</button></div></td></tr>`; }).join('')
      || '<tr><td colspan="5">요청이 없습니다.</td></tr>'}</tbody></table></div>`;
  const pending = list.filter((a) => a.status === 'pending');
  const gradeSel = (a) => `<select data-grade style="min-width:150px">${[1, 2, 3, 4].map((g) => `<option value="${g}" ${(a.grade || 3) === g ? 'selected' : ''}>${GRADE_LABEL[g]}</option>`).join('')}</select>`;
  $('#adm-pending').innerHTML = `<div class="table-wrap"><table><thead><tr><th>신청일</th><th>이름</th><th>아이디</th><th>전화</th><th>등급 부여</th><th>처리</th></tr></thead><tbody>
    ${pending.map((a) => `<tr data-aid="${a.id}"><td>${esc(fmtDateTime(a.created_at))}</td><td><b>${esc(a.name)}</b></td><td>${esc(a.username || '')}</td><td>${esc(a.phone || '')}</td>
      <td>${gradeSel(a)}</td><td><div class="btn-row" style="margin:0"><button class="btn small primary" data-approve>허가(승인)</button><button class="btn small danger" data-reject>거절</button></div></td></tr>`).join('')
      || '<tr><td colspan="6">승인 대기 중인 신청이 없습니다.</td></tr>'}</tbody></table></div>`;
  const ST = { approved: '사용 중', pending: '승인 대기', rejected: '거절', disabled: '사용 중지' };
  $('#adm-all').innerHTML = `<div class="table-wrap"><table><thead><tr><th>이름</th><th>아이디</th><th>전화</th><th>상태</th><th>등급</th><th>담당 강좌(4등급)</th><th>관리</th></tr></thead><tbody>
    ${list.filter((a) => a.status !== 'pending').map((a) => `<tr data-aid="${a.id}"><td><b>${esc(a.name)}</b></td><td>${esc(a.username || '')}</td><td>${esc(a.phone || '')}</td><td>${ST[a.status]}</td>
      <td>${a.id === me.id ? esc(GRADE_LABEL[a.grade]) + ' (본인)' : gradeSel(a)}</td>
      <td class="wrap">${a.grade === 4 ? `${esc(assignedTitles(a.id).join(', ') || '(미지정)')} <button class="btn small" data-assign>담당 강좌 지정</button>` : '<span class="muted">-</span>'}</td>
      <td>${a.id === me.id ? '' : `<div class="btn-row" style="margin:0"><button class="btn small primary" data-approve>${a.status === 'approved' ? '등급 저장' : '다시 허가'}</button>
        <button class="btn small" data-reset>비밀번호 초기화</button>
        ${a.status === 'approved' ? '<button class="btn small danger" data-disable>사용 중지</button>' : ''}</div>`}</td></tr>`).join('')}</tbody></table></div>`;

  const s = must(await sb.from('app_settings').select('*').eq('id', 1).single());
  $('#set-open').value = s.checkin_open_before_min; $('#set-close').value = s.checkin_close_after_min;
  $('#set-rate').value = s.completion_rate; $('#set-enforce').checked = s.enforce_checkin_window;
  $('#set-mode').value = s.checkin_mode || 'pick';
}
$('#panel-admins').addEventListener('click', async (e) => {
  const tr = e.target.closest('tr[data-aid]'); if (!tr) return;
  const id = tr.dataset.aid; const grade = +($('[data-grade]', tr)?.value || 3);
  if (e.target.closest('[data-reset]')) return resetPassword(adminList.find((a) => a.id === id));
  if (e.target.closest('[data-assign]')) return assignCourses(adminList.find((a) => a.id === id));
  if (e.target.closest('[data-dismiss]')) { must(await sb.rpc('dismiss_password_reset', { p_request: +tr.dataset.req })); return loadAdmins(); }
  let status = null;
  if (e.target.closest('[data-approve]')) status = 'approved';
  if (e.target.closest('[data-reject]')) status = 'rejected';
  if (e.target.closest('[data-disable]')) status = 'disabled';
  if (!status) return;
  if (status !== 'approved' && !(await modal(`<h2>${status === 'rejected' ? '가입을 거절' : '사용을 중지'}할까요?</h2>`, { okText: '확인', danger: true }))) return;
  must(await sb.rpc('admin_set', { p_target: id, p_status: status, p_grade: grade }));
  toast(status === 'approved' ? `${GRADE_LABEL[grade]}(으)로 허가했습니다.` : '처리했습니다.');
  if (status === 'approved' && grade === 4) { await loadAdmins(); return assignCourses(adminList.find((a) => a.id === id)); }
  loadAdmins();
});
$('#settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  must(await sb.from('app_settings').update({
    checkin_open_before_min: +$('#set-open').value || 0, checkin_close_after_min: +$('#set-close').value || 0,
    completion_rate: Math.min(100, Math.max(0, +$('#set-rate').value || 0)), enforce_checkin_window: $('#set-enforce').checked,
    checkin_mode: $('#set-mode').value === 'type' ? 'type' : 'pick',
  }).eq('id', 1));
  toast('설정을 저장했습니다.'); await loadCourses();
});

boot().catch((e) => toast(errMsg(e), true));
