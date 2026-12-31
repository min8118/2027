// QR 인쇄: 회차마다 .qr-page 한 장 (CSS에서 page-break-after/break-after: page)
import { sb, $, esc, must, fmtDate, fmtTime, attendUrl, qrSvg, requireAdmin, APP_NAME } from './common.js';

async function main() {
  const me = await requireAdmin(); if (!me) return;
  const q = new URLSearchParams(location.search);
  let ids = (q.get('ids') || '').split(',').filter(Boolean);
  if (q.get('from') === 'session') { try { ids = JSON.parse(sessionStorage.getItem('print-ids') || '[]'); } catch { ids = []; } }

  let query = sb.from('sessions').select('id,session_no,session_date,start_time,end_time,qr_token,course_id,courses(title,location)');
  if (ids.length) query = query.in('id', ids);
  else if (q.get('date')) query = query.eq('session_date', q.get('date'));
  else { $('#pages').innerHTML = '<div class="notice error">인쇄할 회차가 없습니다. 관리자 화면에서 선택해 주세요.</div>'; return; }

  const rows = must(await query.order('session_date').order('start_time'));
  rows.sort((a, b) => (a.session_date + a.start_time).localeCompare(b.session_date + b.start_time) || (a.courses?.title || '').localeCompare(b.courses?.title || ''));
  $('#count').textContent = `총 ${rows.length}장`;
  $('#pages').innerHTML = rows.map((s) => `
    <section class="qr-page">
      <div>
        <div class="p-brand">✔ ${esc(APP_NAME)}</div>
        <div class="p-course">${esc(s.courses?.title || '')}</div>
        <div class="p-when">${s.session_no ? esc(s.session_no) + '회차 · ' : ''}${esc(fmtDate(s.session_date))} ${esc(fmtTime(s.start_time))}~${esc(fmtTime(s.end_time))}</div>
        ${s.courses?.location ? `<div class="p-when" style="font-size:16pt">${esc(s.courses.location)}</div>` : ''}
      </div>
      <div class="p-qr">${qrSvg(attendUrl(s))}</div>
      <div>
        <div class="p-guide">📱 스마트폰 카메라로 스캔해 출석하세요</div>
        <div class="p-sub">목록에서 본인 이름(가운데 * 표시)과 전화번호 뒤 4자리를 찾아 누르세요. 다음부터는 [출석하기]만 누르면 됩니다.</div>
      </div>
    </section>`).join('');
  $('#btn-print').addEventListener('click', () => window.print());
  if (rows.length) setTimeout(() => window.print(), 600);
}
main();
