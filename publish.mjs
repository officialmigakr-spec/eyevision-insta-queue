// queue/*.json 중 시간이 된 것을 인스타에 넘기는 게시물로 올린다.
// queue 파일: { n, opt, at: "2026-12-14T06:00:00+09:00", caption, images: ["I003/s01.jpg", ...] }
// 끝나면 done/<n>.json 으로 옮기고 사진은 지운다. 실패하면 queue 파일에 error·tries를 적는다(3번까지 다시 시도).
import fs from 'node:fs';
import path from 'node:path';

const { IG_ACCESS_TOKEN: TOKEN, IG_USER_ID: ID, REPO, DRY } = process.env;
const API = 'https://graph.facebook.com/v23.0/';
const RAW = `https://raw.githubusercontent.com/${REPO}/main/`;
const now = Date.now();

if (!TOKEN || !ID) { console.log('토큰 없음'); process.exit(1); }
const clean = s => String(s).split(TOKEN).join('***');

async function call(method, p, params = {}) {
  const body = new URLSearchParams({ ...params, access_token: TOKEN });
  const r = method === 'GET' ? await fetch(API + p + '?' + body) : await fetch(API + p, { method, body });
  const d = await r.json();
  if (d.error) throw new Error(clean(`${p}: ${d.error.message} (code ${d.error.code})`));
  return d;
}
async function waitReady(id, label) {
  for (let i = 0; i < 40; i++) {
    const d = await call('GET', id, { fields: 'status_code,status' });
    if (d.status_code === 'FINISHED') return;
    if (d.status_code === 'ERROR' || d.status_code === 'EXPIRED') throw new Error(`${label} 처리 실패: ${d.status}`);
    await new Promise(r => setTimeout(r, 3000));
  }
  throw new Error(`${label} 처리 시간 초과`);
}

fs.mkdirSync('done', { recursive: true });
const files = fs.existsSync('queue') ? fs.readdirSync('queue').filter(f => f.endsWith('.json')) : [];
if (DRY === 'true') {
  const lim = await call('GET', `${ID}/content_publishing_limit`);
  console.log('시험: 토큰 연결 좋음, 오늘 사용', JSON.stringify(lim.data));
  for (const f of files) { const q = JSON.parse(fs.readFileSync(path.join('queue', f))); console.log('대기', q.n, q.opt + '안', q.at, q.images.length + '장'); }
  process.exit(0);
}

for (const f of files) {
  const fp = path.join('queue', f);
  const q = JSON.parse(fs.readFileSync(fp, 'utf8'));
  if (new Date(q.at).getTime() > now) { console.log('아직', q.n, q.at); continue; }
  if ((q.tries || 0) >= 3) { console.log('3번 실패로 멈춤', q.n); continue; }
  try {
    const children = [];
    for (const [i, img] of q.images.entries()) {
      const d = await call('POST', `${ID}/media`, { image_url: RAW + img, is_carousel_item: 'true' });
      await waitReady(d.id, `${i + 1}장`);
      children.push(d.id);
    }
    const car = await call('POST', `${ID}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption: q.caption });
    await waitReady(car.id, '묶음');
    const pub = await call('POST', `${ID}/media_publish`, { creation_id: car.id });
    const info = await call('GET', pub.id, { fields: 'permalink,timestamp' });
    Object.assign(q, { publishedUrl: info.permalink, mediaId: pub.id, publishedAt: info.timestamp, error: undefined });
    fs.writeFileSync(path.join('done', f), JSON.stringify(q, null, 2));
    fs.unlinkSync(fp);
    for (const img of q.images) fs.rmSync(img, { force: true });
    console.log('올림', q.n, info.permalink);
  } catch (e) {
    q.tries = (q.tries || 0) + 1; q.error = clean(e.message);
    fs.writeFileSync(fp, JSON.stringify(q, null, 2));
    console.log('실패', q.n, q.error);
    process.exitCode = 1;
  }
}
