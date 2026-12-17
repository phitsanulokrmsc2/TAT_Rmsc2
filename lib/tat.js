// Shared server code: database access and TAT aggregation.
// Storage: Postgres (Neon, added from Vercel → Storage → Marketplace), env DATABASE_URL or POSTGRES_URL.
//   tat_monthly : monthly counts per work group (imported from the yearly Excel summaries)
//   tat_samples : individual samples from iLab Plus dumps (one row per sample number, re-uploads update it)
// For a month that has dumped samples, those samples are used; otherwise the imported counts.
import { neon } from '@neondatabase/serverless';

export const KEYS = ['path','tox','drug','food','herb','med','cos','rad','other'];
export const ROWS = [
  { k:'path', n:'1. กลุ่มงานพยาธิวิทยาคลินิก' },
  { k:'toxG', n:'2. กลุ่มงานพิษวิทยา', sum:['tox','drug'] },
  { k:'tox', n:'- ด้านพิษวิทยา', s:1 }, { k:'drug', n:'- ด้านยาเสพติด', s:1 },
  { k:'food', n:'3. กลุ่มงานอาหาร' },
  { k:'medG', n:'4. กลุ่มงานยา', sum:['herb','med','cos'] },
  { k:'herb', n:'- ด้านสมุนไพร', s:1 }, { k:'med', n:'- ด้านยา', s:1 }, { k:'cos', n:'- ด้านเครื่องสำอาง', s:1 },
  { k:'rad', n:'5. กลุ่มงานรังสีและเครื่องมือแพทย์' },
  { k:'other', n:'ไม่เข้ากฎกลุ่มงาน', opt:1 },
];

let _sql;
export function db(){
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL_UNPOOLED || process.env.POSTGRES_URL_NON_POOLING;
  if (!url) throw new Error('ยังไม่ได้เชื่อมฐานข้อมูล (DATABASE_URL / POSTGRES_URL)');
  _sql ??= neon(url);
  return (text, params=[]) => (_sql.query ? _sql.query(text, params) : _sql(text, params));
}
export async function ensure(q){
  await q(`create table if not exists tat_monthly(fy int, mi int, k text, t int, ok int, early int, late int, updated timestamptz default now(), primary key(fy,mi,k))`);
  await q(`create table if not exists tat_samples(sid text primary key, recv int, rep int, due int, k text, grp text, unit text, purpose text, uploaded timestamptz default now())`);
  await q(`create index if not exists tat_samples_rep on tat_samples(rep)`);
}
export function authed(req){
  const key = process.env.APP_KEY || process.env.CRON_SECRET;
  return key && req.headers.authorization === `Bearer ${key}`;
}

// day numbers (days since 1970-01-01, UTC)
export const dn = (y,m,d) => Math.round(Date.UTC(y,m-1,d)/864e5);
export const ymd = n => { const d = new Date(n*864e5); return [d.getUTCFullYear(), d.getUTCMonth()+1, d.getUTCDate()]; };
export const fyRange = fy => [dn(fy-544,10,1), dn(fy-543,10,1)];        // [start, end) of a Thai fiscal year (BE)
export const fyMi = n => { const [y,m] = ymd(n); return { fy:(m>=10?y+1:y)+543, mi:(m+2)%12 }; };

// counts per month: { "fy-mi": { k:[t,ok,early,late] } }, samples override imported months
export function effective(monthly, samples){
  const imp = {}, smp = {};
  for (const r of monthly) ((imp[`${r.fy}-${r.mi}`] ??= {})[r.k] = [r.t, r.ok, r.early, r.late]);
  for (const s of samples){
    const { fy, mi } = fyMi(s.rep), I = s.due - s.rep, c = ((smp[`${fy}-${mi}`] ??= {})[s.k] ??= [0,0,0,0]);
    c[0]++; if (I>=0) c[1]++; else c[3]++; if (I>0) c[2]++;
  }
  return { ...imp, ...smp };
}
export function addCounts(list){ const o={}; for (const m of list) for (const [k,v] of Object.entries(m||{})){ const c=(o[k]??=[0,0,0,0]); v.forEach((x,i)=>c[i]+=x); } return o; }
export function tableRows(counts){
  const get = ks => ks.reduce((a,k)=>{ const v=counts[k]||[0,0,0,0]; return a.map((x,i)=>x+v[i]); }, [0,0,0,0]);
  const out = ROWS.map(R => { const [t,ok,early,late] = get(R.sum || [R.k]); return { n:R.n, cls:R.s?'s':'g', opt:R.opt, t, ok, early, late }; }).filter(r => !(r.opt && !r.t));
  const [t,ok,early,late] = get(KEYS); out.push({ n:'รวมจำนวนตัวอย่างทั้งหมด', cls:'t', t, ok, early, late });
  return out;
}
