// 명단 업로드(CSV/XLSX) 해석 · 전체 내려받기(XLSX/CSV/JSON)
import { STUDENT_STATUS, ATT_LABEL_ALL, attendUrl, downloadBlob, stamp, fmtDate } from './common.js';

// ------------------------- 업로드 -------------------------
const ALIASES = {
  course:     ['강의명', '강의', '강좌명', '강좌', '과목', '프로그램', '프로그램명'],
  date:       ['날짜', '강의일', '강의날짜', '수업일', '일자', '교육일', '회차일정', '일정'],
  start:      ['시작시간', '시작', '시작시각'],
  end:        ['종료시간', '종료', '종료시각', '끝'],
  time:       ['시간', '강의시간', '수업시간', '교육시간'],
  name:       ['이름', '성명', '수강생', '수강생명', '성함'],
  resident:   ['서대문구민', '구민여부', '구민', '서대문구민여부', '구민확인'],
  dong:       ['행정동', '동', '거주동'],
  birth:      ['출생연도', '출생년도', '생년', '생년월일', '출생'],
  gender:     ['성별'],
  phone:      ['전화번호', '연락처', '휴대폰', '핸드폰', '전화', '휴대전화'],
  status:     ['상태', '구분', '수강/대기', '수강상태', '선정여부'],
  waitOrder:  ['대기순번', '대기번호', '대기순위', '순번'],
  capacity:   ['정원', '모집인원', '모집정원'],
  instructor: ['강사', '강사명'],
  location:   ['강의실', '장소', '교육장소', '강의장', '교실'],
  completion: ['수료기준', '수료기준%', '수료기준출석률'],
  sessionNo:  ['회차', '회차번호', '차시'],        // 줄마다 날짜가 있으면 참고용 번호, 강의에 날짜가 1개뿐이면 총 회차 수로 봄
  repeat:     ['총회차수', '총회차', '회차수', '총횟수', '횟수'],   // 첫 날짜부터 매주 자동 생성
  weekday:    ['요일', '수업요일', '강의요일'],
};
const norm = (h) => String(h ?? '').replace(/[\s()（）\[\]_\-·.]/g, '').toLowerCase();
const ALIAS_INDEX = Object.fromEntries(
  Object.entries(ALIASES).flatMap(([k, list]) => list.map((a) => [norm(a), k])));

const pad = (n) => String(n).padStart(2, '0');

export function parseDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !isNaN(v)) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  if (typeof v === 'number' && v > 20000 && v < 80000) {                // 엑셀 날짜 일련번호
    const d = new Date(Math.round((v - 25569) * 86400e3));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const m = String(v).match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  const m8 = String(v).match(/^(\d{4})(\d{2})(\d{2})$/);
  return m8 ? `${m8[1]}-${m8[2]}-${m8[3]}` : null;
}
export function parseDates(v) {
  if (v instanceof Date || typeof v === 'number') return [parseDate(v)].filter(Boolean);
  return String(v ?? '').split(/[,;\n]+/).map((x) => parseDate(x.trim())).filter(Boolean);
}
export function parseTime(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !isNaN(v)) return `${pad(v.getHours())}:${pad(v.getMinutes())}`;
  if (typeof v === 'number' && v >= 0 && v < 1) { const m = Math.round(v * 1440); return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; }
  const s = String(v).trim();
  const pm = /오후|pm/i.test(s), am = /오전|am/i.test(s);
  let m = s.match(/(\d{1,2})\s*[:시]\s*(\d{1,2})?/) || s.match(/^(\d{1,2})(\d{2})$/);
  if (!m) return null;
  let h = +m[1]; const mi = +(m[2] || 0);
  if (pm && h < 12) h += 12; if (am && h === 12) h = 0;
  return h < 24 && mi < 60 ? `${pad(h)}:${pad(mi)}` : null;
}
function parseTimeRange(v) {
  const parts = String(v ?? '').split(/~|–|-|부터/);
  return [parseTime(parts[0]), parseTime(parts[1])];
}
export function normPhone(v) {
  let d = String(v ?? '').replace(/\D/g, '');
  if (/^1\d{8,9}$/.test(d)) d = '0' + d;          // 엑셀이 앞자리 0을 지운 경우
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return d.startsWith('02') ? `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return d;
}
function parseResident(v, dongCol) {
  const s = String(v ?? '').trim();
  if (/^(y|yes|o|v|예|네|true|1|구민|서대문구민|✔|✓|●|○|해당)$/i.test(s)) return { is: true, dong: dongCol || null };
  if (/동$/.test(s)) return { is: true, dong: s };
  if (/서대문/.test(s)) return { is: true, dong: (s.match(/(\S+동)/) || [])[1] || dongCol || null };
  return { is: false, dong: dongCol || null };
}
function parseBirth(v) {
  if (v instanceof Date) return v.getFullYear();
  const s = String(v ?? '').trim();
  const y = s.match(/(19|20)\d{2}/);
  if (y) return +y[0];
  const six = s.match(/^(\d{2})\d{4}/);
  if (six) { const yy = +six[1]; return yy > (new Date().getFullYear() % 100) ? 1900 + yy : 2000 + yy; }
  return null;
}
function parseGender(v) {
  const s = String(v ?? '').trim();
  if (/^(남|남자|남성|m|male)$/i.test(s)) return '남';
  if (/^(여|여자|여성|f|female)$/i.test(s)) return '여';
  return s ? '기타' : null;
}
function parseStatus(v) {
  const s = String(v ?? '');
  if (/대기/.test(s)) return 'waiting';
  if (/취소|포기|환불/.test(s)) return 'cancelled';
  if (/수강|확정|선정|등록|승인|합격/.test(s)) return 'enrolled';
  return null;   // 비어 있으면 정원 기준 자동 배정
}

// 파일 → 행 배열 (모든 시트)
export async function readRows(file) {
  const buf = await file.arrayBuffer();
  let wb;
  if (/\.csv$/i.test(file.name)) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { text = new TextDecoder('euc-kr').decode(buf); }      // 엑셀에서 저장한 CSV(CP949)
    wb = window.XLSX.read(text.replace(/^﻿/, ''), { type: 'string', raw: true });
  } else {
    wb = window.XLSX.read(buf, { type: 'array', cellDates: true });
  }
  const rows = [];
  // 읽지 않는 시트: 양식의 작성방법, 내려받은 파일의 통계·휴강·출석부 (계산 결과라 다시 올리면 안 됨)
  const SKIP_SHEETS = ['작성방법', '강의별통계', '휴강기간', '출석부상세'];
  const sheetNames = wb.SheetNames.filter((n) => !SKIP_SHEETS.includes(n.trim()));
  for (const name of sheetNames) {
    const json = window.XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '', raw: true });
    for (const r of json) {
      const o = {};
      for (const [h, v] of Object.entries(r)) { const k = ALIAS_INDEX[norm(h)]; if (k && (o[k] == null || o[k] === '')) o[k] = v; }
      if (Object.keys(o).length) rows.push({ ...o, _sheet: name, _row: (r.__rowNum__ ?? 0) + 1 });   // _row: 엑셀 행 번호
    }
  }
  return rows;
}

// 요일 글자 → 숫자(일 0 ~ 토 6). '월,수' '월수' '화요일' 모두 인식
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
function parseWeekdays(v) {
  const t = String(v ?? '').replace(/요일/g, '');
  return WEEK.map((w, i) => (t.includes(w) ? i : -1)).filter((i) => i >= 0);
}
const ymdLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dowOf = (ymd) => new Date(ymd + 'T00:00:00').getDay();
// 첫 날짜부터 요일마다(없으면 첫 날짜 요일로 매주), 휴강 날짜는 건너뛰고 count 회 채우기 — 화면의 [강의 추가]와 같은 규칙
export function genWeekly(startDate, weekdays, count, isBreak = () => false) {
  const out = []; const skipped = []; const d = new Date(startDate + 'T00:00:00');
  const days = weekdays.length ? weekdays : [d.getDay()];
  for (let guard = 0; out.length < count && guard < 800; guard++, d.setDate(d.getDate() + 1)) {
    if (!days.includes(d.getDay())) continue;
    const s = ymdLocal(d);
    if (isBreak(s)) skipped.push(s); else out.push(s);
  }
  return { dates: out, skipped };
}

// 행 배열 → import_roster 입력 구조
// opts.isBreak(강의명, 'YYYY-MM-DD') → 휴강이면 true (총 회차 수로 자동 생성할 때 건너뜀)
export function buildImport(rows, opts = {}) {
  const courses = new Map(); const warnings = [];
  let lastCourse = ''; let lastSheet = null;
  rows.forEach((r, idx) => {
    if (r._sheet !== lastSheet) { lastSheet = r._sheet; lastCourse = ''; }   // 시트가 바뀌면 위 강의명을 이어 쓰지 않음
    const i = (r._row || idx + 2) - 2;                                    // 경고에 쓰는 행 번호 = i + 2
    const title = String(r.course ?? '').trim() || lastCourse;     // 병합 셀(빈칸)은 위 강의명 사용
    if (!title) { if (r.name) warnings.push(`${r._sheet} ${i + 2}행: 강의명이 없어 건너뜀`); return; }
    lastCourse = title;
    if (!courses.has(title)) courses.set(title, { title, instructor: '', location: '', capacity: '', completion_rate: '', sessions: new Map(), students: new Map(),
      lastStart: '', lastEnd: '', repeat: 0, nos: new Set(), weekdays: [], firstRow: `${r._sheet} ${i + 2}행` });
    const c = courses.get(title);
    if (!c.instructor && r.instructor) c.instructor = String(r.instructor).trim();
    if (!c.location && r.location) c.location = String(r.location).trim();
    if (!c.capacity && r.capacity) c.capacity = parseInt(r.capacity, 10) || '';
    if (c.completion_rate === '' && r.completion !== undefined && String(r.completion).trim() !== '') {
      const v = parseInt(String(r.completion).replace(/[^\d]/g, ''), 10); if (v >= 0 && v <= 100) c.completion_rate = v;
    }

    const num = (v) => parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10) || 0;
    if (!c.repeat && num(r.repeat) > 0) c.repeat = num(r.repeat);
    if (num(r.sessionNo) > 0) c.nos.add(num(r.sessionNo));
    if (!c.weekdays.length && r.weekday) c.weekdays = parseWeekdays(r.weekday);

    let [st, en] = [parseTime(r.start), parseTime(r.end)];
    if ((!st || !en) && r.time) { const [a, b] = parseTimeRange(r.time); st = st || a; en = en || b; }
    const dates = parseDates(r.date);
    if (dates.length && !st) { st = c.lastStart; en = en || c.lastEnd; }          // 시간을 비우면 같은 강의의 위 회차 시간 사용
    if (st) { c.lastStart = st; c.lastEnd = en || ''; }
    for (const d of dates) {
      if (!st) { warnings.push(`${r._sheet} ${i + 2}행: 시작시간이 없어 회차를 만들지 않음`); break; }
      c.sessions.set(`${d} ${st}`, { date: d, start: st, end: en || '' });
    }
    if (!dates.length && String(r.sessionNo ?? '').trim() !== '' && !String(r.name ?? '').trim() && c.sessions.size) {
      warnings.push(`${r._sheet} ${i + 2}행: 날짜가 없어 ${String(r.sessionNo).trim()}회차를 만들지 않음`);
    }

    const name = String(r.name ?? '').trim();
    if (!name) return;
    const phone = normPhone(r.phone);
    const key = name.replace(/\s/g, '') + '|' + phone.replace(/\D/g, '');
    if (c.students.has(key)) return;
    const res = parseResident(r.resident, r.dong ? String(r.dong).trim() : null);
    c.students.set(key, {
      name, phone, is_resident: res.is, dong: res.dong,
      birth_year: parseBirth(r.birth), gender: parseGender(r.gender),
      status: parseStatus(r.status), wait_order: parseInt(r.waitOrder, 10) || null,
    });
  });
  // 총 회차 수: [총회차수] 칸, 또는 날짜가 1개뿐인 강의의 [회차] 칸(예: 8) → 첫 날짜부터 매주 자동 생성
  for (const c of courses.values()) {
    const given = [...c.sessions.values()].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    let count = c.repeat;
    if (!count && given.length <= 1 && c.nos.size === 1 && [...c.nos][0] >= 2) count = [...c.nos][0];
    if (!count || count < 2) continue;
    if (!given.length) { warnings.push(`${c.firstRow} ${c.title}: 첫 수업 날짜가 없어 총 ${count}회를 만들지 않음`); continue; }
    if (given.length > 1) {
      if (c.repeat) warnings.push(`${c.firstRow} ${c.title}: 날짜를 ${given.length}개 적어서 총 회차 수(${count})는 쓰지 않고 적은 날짜대로 만듦`);
      continue;
    }
    if (count > 100) { warnings.push(`${c.firstRow} ${c.title}: 총 회차는 100회까지만 만듭니다`); count = 100; }
    const first = given[0];
    const { dates, skipped } = genWeekly(first.date, c.weekdays, count, (d) => !!opts.isBreak?.(c.title, d));
    c.sessions = new Map(dates.map((d) => [`${d} ${first.start}`, { date: d, start: first.start, end: first.end }]));
    const days = (c.weekdays.length ? c.weekdays : [dowOf(first.date)]).map((x) => WEEK[x]).join('·');
    c.auto = `매주 ${days} ${dates.length}회 자동` + (skipped.length ? ` (휴강 ${skipped.length}일 건너뜀)` : '');
  }
  const list = [...courses.values()].map(({ lastStart, lastEnd, repeat, nos, weekdays, firstRow, ...c }) => ({
    ...c, sessions: [...c.sessions.values()].sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)),
    students: [...c.students.values()],
  }));
  return { courses: list, warnings };
}

export function downloadTemplate() {
  const XLSX = window.XLSX;
  // ① 강의·회차 — 방법 1: 첫 수업일 + 총회차수(+요일) 한 줄 / 방법 2: 날짜마다 한 줄
  const sessRows = [
    ['강의명', '강사', '강의실', '정원', '수료기준', '총회차수', '요일', '날짜', '시작시간', '종료시간'],
    ['스마트폰 기초', '김강사', '1강의실', 20, 60, 12, '', '2027-03-02', '10:00', '12:00'],
    ['건강 체조', '이강사', '2강의실', 30, '', 8, '월,목', '2027-03-04', '14:00', '15:00'],
    ['서예', '박강사', '3강의실', 15, '', '', '', '2027-03-05', '10:00', '12:00'],
    ['서예', '', '', '', '', '', '', '2027-03-19', '', ''],
    ['서예', '', '', '', '', '', '', '2027-04-02', '13:00', '15:00'],
  ];
  // ② 명단: 한 줄에 수강생 1명
  const stuRows = [
    ['강의명', '이름', '서대문구민', '출생연도', '성별', '전화번호', '상태', '대기순번'],
    ['스마트폰 기초', '홍길동', 'Y', 1955, '남', '010-1234-5678', '수강', ''],
    ['스마트폰 기초', '김영희', 'N', 1958, '여', '010-2222-3333', '대기', 1],
    ['건강 체조', '홍길동', 'Y', 1955, '남', '010-1234-5678', '', ''],
    ['서예', '박순자', 'Y', 1951, '여', '010-3333-4444', '', ''],
  ];
  const ws1 = XLSX.utils.aoa_to_sheet(sessRows);
  ws1['!cols'] = sessRows[0].map((h) => ({ wch: Math.max(10, h.length * 2 + 4) }));
  const ws2 = XLSX.utils.aoa_to_sheet(stuRows);
  ws2['!cols'] = stuRows[0].map((h) => ({ wch: Math.max(10, h.length * 2 + 4) }));
  const help = XLSX.utils.aoa_to_sheet([
    ['작성 방법'],
    ['[강의·회차] 시트 — 두 가지 방법 중 편한 것으로 적습니다'],
    ['· 방법 1 (매주 같은 시간): 한 줄에 첫 수업 날짜 + 총회차수. 예) 2027-03-02, 총회차수 12 → 3/2부터 매주 화요일 12회'],
    ['   요일 칸에 "월,목"처럼 적으면 그 요일마다 만듭니다. 비우면 첫 날짜의 요일로 매주.'],
    ['   휴강 기간으로 등록된 날짜는 건너뛰고 총회차수를 채웁니다. (설 연휴 등은 휴강을 먼저 등록한 뒤 올리세요)'],
    ['· 방법 2 (날짜가 들쭉날쭉할 때): 날짜마다 한 줄. 시작·종료시간을 비우면 바로 위 회차와 같은 시간.'],
    ['· 강사·강의실·정원·수료기준은 그 강의의 첫 줄에만 적으면 됩니다.'],
    ['· 회차 번호는 날짜·시간 순서로 자동으로 매겨집니다.'],
    ['· 강의실: 강의실 태블릿과 연결되는 이름입니다. 띄어쓰기까지 늘 같은 이름으로 적어 주세요 (예: 1강의실). 처음 보는 강의실은 자동으로 등록됩니다.'],
    ['· 이미 있는 강의에 같은 날짜·시작시간의 회차가 있으면 새로 만들지 않습니다. 같은 파일을 다시 올려도 중복되지 않습니다.'],
    [''],
    ['[명단] 시트: 한 줄에 수강생 1명'],
    ['· 강의명은 [강의·회차] 시트와 똑같이 적습니다.'],
    ['· 상태: 수강 / 대기 / 취소. 비워 두면 정원까지 수강, 나머지는 대기로 자동 배정.'],
    ['· 서대문구민: Y/N. 한 번 구민 확인된 분은 다른 강좌에도 자동 표시됩니다.'],
    ['· 같은 이름+전화번호는 중복 없이 갱신됩니다.'],
    [''],
    ['그 밖에'],
    ['· 회차만 먼저 올리고 명단은 나중에 올려도 됩니다. (반대도 가능)'],
    ['· 수료기준(%): 비워 두면 관리자·설정의 전체 기준을 따릅니다. 강의별로 다르게 하려면 숫자(예: 70)를 적습니다.'],
    ['· "회차" 칸에 8처럼 숫자 하나만 적고 날짜도 하나면 총회차수로 봅니다.'],
    ['· 예전 양식(명단 시트 한 장에 날짜를 쉼표로 적는 방식)도 그대로 올릴 수 있습니다.'],
    ['· [내려받기]한 엑셀의 명단·시간표 시트를 고쳐서 그대로 다시 올려도 됩니다. (출석일수·나이 등 계산 칸은 무시)'],
  ]);
  help['!cols'] = [{ wch: 100 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws1, '강의·회차');
  XLSX.utils.book_append_sheet(wb, ws2, '명단');
  XLSX.utils.book_append_sheet(wb, help, '작성방법');
  XLSX.writeFile(wb, '인생케어출석부_업로드양식.xlsx');
}

// ------------------------- 내려받기 -------------------------
const ageOf = (by) => (by ? new Date().getFullYear() - by : '');            // 연 나이(출생연도 기준)
const bandOf = (age) => (age === '' ? '미상' : age >= 90 ? '90대 이상' : age < 20 ? '20세 미만' : `${Math.floor(age / 10) * 10}대`);
const BANDS = ['20세 미만', '20대', '30대', '40대', '50대', '60대', '70대', '80대', '90대 이상', '미상'];

// 수강생별 출석 집계 + 수료 여부
export function computeStats(bk) {
  const t = bk.tables; const rate = bk.tables.app_settings?.completion_rate ?? 60;
  const rateOf = Object.fromEntries(t.courses.map((c) => [c.id, c.completion_rate ?? rate]));   // 강의별 기준 우선
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const brk = t.breaks || [];
  const isBreak = (cid, d) => brk.some((b) => (!b.course_id || b.course_id === cid) && b.start_date <= d && d <= b.end_date);
  const byCourse = {};
  t.sessions.forEach((s) => { if (!isBreak(s.course_id, s.session_date)) (byCourse[s.course_id] ||= []).push(s); });   // 휴강 회차 제외
  const validSession = new Set(Object.values(byCourse).flat().map((s) => s.id));
  const attBy = {};
  t.attendance.forEach((a) => { (attBy[a.student_id] ||= []).push(a); });
  const out = {};
  for (const st of t.students) {
    const ss = byCourse[st.course_id] || [];
    const total = ss.length;
    const lastDate = ss.reduce((m, s) => (s.session_date > m ? s.session_date : m), '');
    const mine = (attBy[st.id] || []).filter((a) => validSession.has(a.session_id));
    const c = (k) => mine.filter((a) => a.status === k).length;
    const days = mine.filter((a) => a.status !== 'absent').length;          // 출석일수
    const pct = total ? Math.round((days / total) * 1000) / 10 : 0;
    let done = '';
    if (st.status === 'enrolled') done = !total ? '' : lastDate >= today ? '진행중' : pct >= rateOf[st.course_id] ? '수료' : '미수료';
    out[st.id] = { total, days, pct, done, absent: Math.max(0, total - days) };
  }
  return { stats: out, rate, rateOf };
}

// export_all() 결과(JSON) → 시트별 2차원 배열
export function buildSheets(bk) {
  const t = bk.tables;
  const course = Object.fromEntries(t.courses.map((c) => [c.id, c]));
  const session = Object.fromEntries(t.sessions.map((s) => [s.id, s]));
  const student = Object.fromEntries(t.students.map((s) => [s.id, s]));
  const { stats, rate, rateOf } = computeStats(bk);
  const isBreak = (cid, d) => (t.breaks || []).some((b) => (!b.course_id || b.course_id === cid) && b.start_date <= d && d <= b.end_date);
  const yn = (b) => (b ? 'Y' : 'N');
  const ORDER = { enrolled: 0, waiting: 1, cancelled: 2 };

  // 강의별 회차 정보 (명단 시트 첫 줄에 넣어 이 시트만으로도 다시 올릴 수 있게)
  const sessInfo = {};
  for (const c of t.courses) {
    const ss = t.sessions.filter((s) => s.course_id === c.id && !isBreak(c.id, s.session_date)).sort((a, b) => (a.session_date + a.start_time).localeCompare(b.session_date + b.start_time));
    const uniform = ss.length && ss.every((s) => s.start_time === ss[0].start_time && s.end_time === ss[0].end_time);
    sessInfo[c.id] = uniform ? { dates: ss.map((s) => s.session_date).join(', '), start: String(ss[0].start_time).slice(0, 5), end: String(ss[0].end_time).slice(0, 5) } : null;
  }

  // ① 명단 (다시 업로드 가능한 형식 + 계산 칸)
  const roster = [['강의명', '강사', '강의실', '정원', '수료기준(%)', '날짜', '시작시간', '종료시간', '이름', '성별', '출생연도', '나이', '연령대', '서대문구민', '전화번호', '상태', '대기순번',
    '출석일수', '미출석', '전체회차(휴강 제외)', '출석률(%)', '수료여부', '메모']];
  const sorted = [...t.students].sort((a, b) => (course[a.course_id]?.title || '').localeCompare(course[b.course_id]?.title || '')
    || ORDER[a.status] - ORDER[b.status] || (a.wait_order || 0) - (b.wait_order || 0) || a.name.localeCompare(b.name));
  const firstOf = new Set();
  for (const s of sorted) {
    const c = course[s.course_id] || {}; const first = !firstOf.has(s.course_id); firstOf.add(s.course_id);
    const si = first ? sessInfo[s.course_id] : null; const age = ageOf(s.birth_year); const st = stats[s.id];
    roster.push([c.title || '', first ? c.instructor || '' : '', first ? c.location || '' : '', first ? c.capacity : '', first ? c.completion_rate ?? '' : '',
      si?.dates || '', si?.start || '', si?.end || '',
      s.name, s.gender || '', s.birth_year || '', age, bandOf(age), yn(s.is_resident), s.phone || '',
      STUDENT_STATUS[s.status] || s.status, s.wait_order || '',
      st.days, st.absent, st.total, s.status === 'enrolled' ? st.pct : '', st.done, s.memo || '']);
  }
  // 학생 없는 강의도 다시 올릴 수 있게 한 줄
  for (const c of t.courses) if (!firstOf.has(c.id)) {
    const si = sessInfo[c.id];
    roster.push([c.title, c.instructor || '', c.location || '', c.capacity, c.completion_rate ?? '', si?.dates || '', si?.start || '', si?.end || '']);
  }

  // ② 강의별 통계
  const summary = [['강의명', '수료기준(%)', '정원', '수강', '대기', '남', '여', '구민', '비구민', ...BANDS.filter((b) => b !== '미상'), '연령 미상', '수료', '미수료', '진행중', '평균 출석률(%)']];
  for (const c of t.courses) {
    const en = t.students.filter((s) => s.course_id === c.id && s.status === 'enrolled');
    const k = (f) => en.filter(f).length;
    const pcts = en.map((s) => stats[s.id].pct);
    summary.push([c.title, rateOf[c.id], c.capacity, en.length, t.students.filter((s) => s.course_id === c.id && s.status === 'waiting').length,
      k((s) => s.gender === '남'), k((s) => s.gender === '여'), k((s) => s.is_resident), k((s) => !s.is_resident),
      ...BANDS.map((b) => k((s) => bandOf(ageOf(s.birth_year)) === b)),
      k((s) => stats[s.id].done === '수료'), k((s) => stats[s.id].done === '미수료'), k((s) => stats[s.id].done === '진행중'),
      pcts.length ? Math.round((pcts.reduce((x, y) => x + y, 0) / pcts.length) * 10) / 10 : 0]);
  }
  if (t.courses.length > 1) {
    const tot = ['합계', '']; for (let i = 2; i < summary[0].length - 1; i++) tot.push(summary.slice(1).reduce((n, r) => n + (+r[i] || 0), 0));
    tot.push(''); summary.push(tot);
  }

  // ③ 시간표 (다시 업로드 가능)
  const timetable = [['강의명', '강의실', '회차', '날짜', '요일', '시작시간', '종료시간', '휴강', '출석 QR 주소']].concat(
    [...t.sessions].sort((a, b) => (course[a.course_id]?.title || '').localeCompare(course[b.course_id]?.title || '') || (a.session_date + a.start_time).localeCompare(b.session_date + b.start_time))
      .map((s) => [course[s.course_id]?.title || '', course[s.course_id]?.location || '', s.session_no || '', s.session_date, fmtDate(s.session_date).slice(-2, -1),
        String(s.start_time).slice(0, 5), String(s.end_time).slice(0, 5), isBreak(s.course_id, s.session_date) ? '휴강' : '', attendUrl(s)]));

  // 휴강 기간
  const breaksSheet = [['시작일', '종료일', '대상', '사유']].concat((t.breaks || []).map((b) => [b.start_date, b.end_date, b.course_id ? course[b.course_id]?.title || '' : '전체 강의', b.reason || '']));

  // ④ 출석부 상세
  const attendance = [['강의명', '회차', '날짜', '이름', '전화번호', '출석상태', '체크시각', '방식']].concat(
    t.attendance.map((a) => {
      const s = session[a.session_id] || {}; const st = student[a.student_id] || {};
      return [course[s.course_id]?.title || '', s.session_no || '', s.session_date || '', st.name || '', st.phone || '',
        ATT_LABEL_ALL[a.status] || a.status, new Date(a.checked_at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }),
        { qr: 'QR(본인 휴대폰)', kiosk: '강의실 태블릿', admin: '관리자', import: '업로드' }[a.method] || a.method];
    }).sort((x, y) => (x[0] + x[2] + x[3]).localeCompare(y[0] + y[2] + y[3])));

  return { 명단: roster, 강의별통계: summary, 시간표: timetable, 휴강기간: breaksSheet, 출석부상세: attendance };
}

export function downloadXlsx(bk) {
  const XLSX = window.XLSX; const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(buildSheets(bk))) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = aoa[0].map((_, i) => ({ wch: Math.min(40, Math.max(8, ...aoa.slice(0, 200).map((r) => String(r[i] ?? '').length * 1.8))) }));
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, aoa.length - 1), c: aoa[0].length - 1 } }) };
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  XLSX.writeFile(wb, `인생케어출석부_전체_${stamp()}.xlsx`);
}

const csvCell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function toCsv(aoa) { return '﻿' + aoa.map((r) => r.map(csvCell).join(',')).join('\r\n'); }   // BOM: 엑셀 한글 깨짐 방지

export async function downloadCsvs(bk) {
  const sheets = buildSheets(bk);
  for (const [name, aoa] of Object.entries(sheets)) {
    downloadBlob(new Blob([toCsv(aoa)], { type: 'text/csv;charset=utf-8' }), `인생케어출석부_${name}_${stamp()}.csv`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

export function downloadJson(bk, prefix = '백업') {
  downloadBlob(new Blob([JSON.stringify(bk)], { type: 'application/json' }), `인생케어출석부_${prefix}_${stamp()}.json`);
}
