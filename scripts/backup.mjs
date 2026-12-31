// 매일 자동 백업 (GitHub Actions 에서 실행)
//  1) export_all() 로 강의·회차·명단·출석·휴강·담당강좌·설정 전체를 JSON 으로 받음
//  2) gzip 압축해 Supabase Storage 'backups/daily/backup-YYYYMMDD-HHMMSS.json.gz' 저장 (최근 30개 = 약 한 달)
//  3) 일요일 백업은 'backups/weekly/' 에도 저장 (최근 12개 = 약 석 달)
//  4) backup-out/ 폴더에도 저장 (워크플로가 암호화해 아티팩트로 보관)
//  ※ BACKUP_FOLDER 를 주면 그 폴더에만 저장 (예: DB 변경 배포 직전 'pre-deploy')
//  → 관리자 화면 '내려받기·백업·복구' 탭 목록에서 [복구] 버튼으로 다시 입력
import { createClient } from '@supabase/supabase-js';
import fs from 'node:fs';
import zlib from 'node:zlib';

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const KEEP_DAILY = Math.max(1, Number(process.env.BACKUP_KEEP_DAILY || 30));
const KEEP_WEEKLY = Math.max(1, Number(process.env.BACKUP_KEEP_WEEKLY || 12));
const WEEKLY_DAY = Number(process.env.BACKUP_WEEKLY_DAY || 7);   // 1=월 … 7=일 (한국시간)
const OUT_DIR = process.env.BACKUP_OUT_DIR || 'backup-out';
const ONLY_FOLDER = process.env.BACKUP_FOLDER || '';
const KEEP_ONLY = Math.max(1, Number(process.env.BACKUP_KEEP || 20));
if (!url || !key) { console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 가 필요합니다.'); process.exit(1); }

const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const { data: backup, error } = await sb.rpc('export_all');
if (error) { console.error('내보내기 실패:', error.message); process.exit(1); }
const t = backup?.tables;
if (!t || !Array.isArray(t.courses)) { console.error('백업 형식이 올바르지 않습니다.'); process.exit(1); }
backup.source = 'github-actions-daily';

const kst = new Date(Date.now() + 9 * 3600e3);
const stamp = kst.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
const weekday = kst.getUTCDay() === 0 ? 7 : kst.getUTCDay();
const name = `backup-${stamp}.json.gz`;
const json = JSON.stringify(backup);
const gz = zlib.gzipSync(json, { level: 9 });
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(`${OUT_DIR}/${name}`, gz);

async function save(folder, keep) {
  const up = await sb.storage.from('backups').upload(`${folder}/${name}`, gz, { contentType: 'application/gzip', upsert: true });
  if (up.error) { console.error(`Storage 업로드 실패(${folder}):`, up.error.message); process.exit(1); }
  const { data: list, error: le } = await sb.storage.from('backups').list(folder, { limit: 1000, sortBy: { column: 'name', order: 'desc' } });
  if (le) { console.warn('목록 조회 실패(정리 생략):', le.message); return; }
  const old = list.filter((f) => /\.json(\.gz)?$/.test(f.name)).sort((a, b) => b.name.localeCompare(a.name)).slice(keep).map((f) => `${folder}/${f.name}`);
  if (old.length) {
    const rm = await sb.storage.from('backups').remove(old);
    console.log(rm.error ? `정리 실패: ${rm.error.message}` : `${folder}: 오래된 백업 ${old.length}개 삭제`);
  }
}

if (ONLY_FOLDER) await save(ONLY_FOLDER, KEEP_ONLY);
else {
  await save('daily', KEEP_DAILY);
  if (weekday === WEEKLY_DAY) await save('weekly', KEEP_WEEKLY);
}

console.log(`백업 완료: ${ONLY_FOLDER || 'daily'}/${name}${!ONLY_FOLDER && weekday === WEEKLY_DAY ? ' + weekly' : ''} (원본 ${Math.ceil(json.length / 1024)}KB → 압축 ${Math.ceil(gz.length / 1024)}KB) — 강의 ${t.courses.length}, 회차 ${t.sessions.length}, 명단 ${t.students.length}, 출석 ${t.attendance.length}, 휴강 ${(t.breaks || []).length}`);
