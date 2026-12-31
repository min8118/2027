// 관리자 로그인(아이디+비밀번호) / 가입 신청 / 아이디·비밀번호 찾기
import { sb, $, $$, toast, errMsg, esc, idToEmail, ID_RE } from './common.js';

const STATE_TEXT = {
  pending: '가입 신청이 접수되었습니다. 1등급 관리자의 허가(승인)를 기다려 주세요.',
  rejected: '가입 신청이 거절되었습니다. 1등급 관리자에게 문의해 주세요.',
  disabled: '사용이 중지된 계정입니다. 1등급 관리자에게 문의해 주세요.',
  none: '관리자 정보가 없습니다. 가입 신청을 해 주세요.',
};
function showState(state) {
  const el = $('#state-msg');
  el.textContent = STATE_TEXT[state] || '';
  el.classList.toggle('hidden', !STATE_TEXT[state]);
}
function switchTab(name) {
  $$('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  $('#form-login').classList.toggle('hidden', name !== 'login');
  $('#form-signup').classList.toggle('hidden', name !== 'signup');
  $('#form-find').classList.toggle('hidden', name !== 'find');
}
$$('[data-tab]').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
const onlyDigits4 = (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); };
['#f-phone4', '#r-phone4'].forEach((s) => $(s).addEventListener('input', onlyDigits4));

async function routeIfApproved() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return;
  const { data: me } = await sb.from('admins').select('status,grade').eq('id', session.user.id).maybeSingle();
  if (me?.status === 'approved' && me.grade) location.replace('admin.html');
  else { showState(me?.status || 'none'); await sb.auth.signOut(); }
}

$('#form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('#l-id').value.trim().toLowerCase();
  const { error } = await sb.auth.signInWithPassword({ email: idToEmail(id), password: $('#l-pw').value });
  if (error) return toast(/invalid/i.test(error.message) ? '아이디 또는 비밀번호가 올바르지 않습니다.' : errMsg(error), true);
  routeIfApproved();
});

$('#form-signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('#s-id').value.trim().toLowerCase();
  if (!ID_RE.test(id)) return toast('아이디는 영문 소문자·숫자로 4~20자여야 합니다. (. _ - 사용 가능)', true);
  if ($('#s-pw').value !== $('#s-pw2').value) return toast('비밀번호 확인이 일치하지 않습니다.', true);
  const { error } = await sb.auth.signUp({
    email: idToEmail(id),
    password: $('#s-pw').value,
    options: { data: { username: id, name: $('#s-name').value.trim(), phone: $('#s-phone').value.trim() } },
  });
  if (error) return toast(/registered|exists/i.test(error.message) ? '이미 사용 중인 아이디입니다.' : errMsg(error), true);
  await sb.auth.signOut();
  switchTab('login'); $('#l-id').value = id;
  showState('pending');
});

$('#form-find-id').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { data, error } = await sb.rpc('find_admin_id', { p_name: $('#f-name').value.trim(), p_phone4: $('#f-phone4').value });
  const el = $('#find-id-result'); el.classList.remove('hidden');
  if (error) { el.className = 'notice error'; el.textContent = errMsg(error); return; }
  el.className = 'notice';
  el.innerHTML = data.ids.length ? `가입된 아이디: <b>${data.ids.map(esc).join(', ')}</b>` : '일치하는 관리자가 없습니다.';
});

$('#form-find-pw').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { data, error } = await sb.rpc('request_password_reset', {
    p_username: $('#r-id').value.trim(), p_name: $('#r-name').value.trim(), p_phone4: $('#r-phone4').value,
  });
  const el = $('#find-pw-result'); el.classList.remove('hidden');
  el.className = error ? 'notice error' : 'notice';
  el.textContent = error ? errMsg(error) : data.message;
});

showState(new URLSearchParams(location.search).get('state'));
routeIfApproved();
