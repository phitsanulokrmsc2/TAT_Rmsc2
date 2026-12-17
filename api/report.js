// Vercel Serverless Function: /api/report
// GET  (Vercel Cron, 1st of each month 09:00 Asia/Bangkok): reads the Google Sheet, summarises
//      last month and the fiscal year to date, and e-mails the summary to SUMMARY_TO.
// POST (button on the page): e-mails the summary tables computed in the browser, with the
//      monthly PDF report attached.
// Both require the header  Authorization: Bearer <CRON_SECRET>.
import nodemailer from 'nodemailer';

const ROWS = [
  { k:'path', n:'1. กลุ่มงานพยาธิวิทยาคลินิก' },
  { k:'toxG', n:'2. กลุ่มงานพิษวิทยา', sum:['tox','drug'] },
  { k:'tox', n:'- ด้านพิษวิทยา', s:1 }, { k:'drug', n:'- ด้านยาเสพติด', s:1 },
  { k:'food', n:'3. กลุ่มงานอาหาร' },
  { k:'medG', n:'4. กลุ่มงานยา', sum:['herb','med','cos'] },
  { k:'herb', n:'- ด้านสมุนไพร', s:1 }, { k:'med', n:'- ด้านยา', s:1 }, { k:'cos', n:'- ด้านเครื่องสำอาง', s:1 },
  { k:'rad', n:'5. กลุ่มงานรังสีและเครื่องมือแพทย์' },
  { k:'other', n:'ไม่เข้ากฎกลุ่มงาน', opt:1 },
];
const DEF_RULES = [['พยาธิ','path'],['ยาเสพติด','drug'],['พิษ','tox'],['สมุนไพร','herb'],['เครื่องสำอาง','cos'],['อาหาร','food'],['รังสี','rad'],['เครื่องมือแพทย์','rad'],['ยา','med']];
const COLS = [['due',/ควรออก|ครบกำหนด|กำหนดออก/],['rep',/วันที่ออกรายงาน|วันออกรายงาน|วันที่รายงาน/],['grp',/กลุ่มงาน/],['sub',/^ด้าน|ประเภทงาน|ประเภทตัวอย่าง|สาขา/]];
const MONF = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];

const dn = (y,m,d) => Math.round(Date.UTC(y,m-1,d)/864e5);
const ymd = n => { const d = new Date(n*864e5); return [d.getUTCFullYear(), d.getUTCMonth()+1, d.getUTCDate()]; };
function parseDate(v){
  const s = String(v ?? '').trim(); if (!s) return null; let m;
  if (m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/)) { let y=+m[3]; if (y<100) y += y>40?2500:2000; if (y>2400) y-=543; return dn(y,+m[2],+m[1]); }
  if (m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)) { let y=+m[1]; if (y>2400) y-=543; return dn(y,+m[2],+m[3]); }
  if (/^\d+(\.\d+)?$/.test(s)) return Math.floor(+s) - 25569;
  return null;
}
function csv(text){
  const rows=[]; let row=[], f='', q=false;
  for (let i=0;i<text.length;i++){ const c=text[i];
    if (q){ if (c==='"'){ if (text[i+1]==='"'){ f+='"'; i++; } else q=false; } else f+=c; }
    else if (c==='"') q=true; else if (c===','){ row.push(f); f=''; }
    else if (c==='\n'){ row.push(f); rows.push(row); row=[]; f=''; } else if (c!=='\r') f+=c; }
  if (f!=='' || row.length){ row.push(f); rows.push(row); }
  return rows;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => Number(n||0).toLocaleString('en-US');
const pp = (a,t) => !t ? '' : (a===t ? '100' : (a/t*100).toFixed(2));

function stat(list){ let ok=0, early=0, late=0; for (const I of list){ if (I>=0) ok++; else late++; if (I>0) early++; } return { t:list.length, ok, early, late }; }
function tableRows(recs){
  return ROWS.map(R => ({ n:R.n, cls:R.s?'s':'g', opt:R.opt, ...stat(recs.filter(r => R.sum ? R.sum.includes(r.key) : r.key===R.k).map(r=>r.I)) }))
    .filter(r => !(r.opt && !r.t)).concat([{ n:'รวมจำนวนตัวอย่างทั้งหมด', cls:'t', ...stat(recs.map(r=>r.I)) }]);
}
function tableHtml(title, rows){
  const cell = (a,t) => t ? `${fmt(a)} <span style="color:#5b6d63">(${pp(a,t)})</span>` : '-';
  const tr = r => {
    const bg = r.cls==='t' ? '#073d27' : r.cls==='g' ? '#e3f1e8' : '#ffffff';
    const c = r.cls==='t' ? '#ffffff' : '#10231a';
    const w = r.cls==='s' ? 400 : 700;
    return `<tr style="background:${bg};color:${c};font-weight:${w}"><td style="padding:6px 10px;${r.cls==='s'?'padding-left:26px':''}">${esc(r.n)}</td><td align="center">${r.t?fmt(r.t):'-'}</td><td align="center">${cell(r.ok,r.t)}</td><td align="center">${cell(r.early,r.t)}</td><td align="center" style="color:${r.late?(r.cls==='t'?'#ffd75e':'#c62828'):c};font-weight:800">${r.late?fmt(r.late):'-'}</td></tr>`;
  };
  return `<h3 style="color:#073d27;margin:22px 0 8px">${esc(title)}</h3>
<table cellpadding="6" style="border-collapse:collapse;font-size:14px;min-width:640px"><tr style="background:#0b5d3b;color:#fff"><th align="left">กลุ่มงาน</th><th>ทั้งหมด*</th><th>ทันเวลา (%)</th><th>เสร็จก่อนระยะเวลา (%)</th><th>ไม่ทันเวลา</th></tr>${rows.map(tr).join('')}</table>`;
}
function mailHtml(org, heading, tables, note){
  return `<div style="font-family:Sarabun,Tahoma,sans-serif;font-size:15px;color:#10231a">
<div style="background:#073d27;color:#fff;padding:14px 18px;border-bottom:4px solid #c9a227"><b>${esc(org)}</b><br>${esc(heading)}</div>
${tables.map(t => tableHtml(t.title, t.rows)).join('')}
<p style="color:#c62828;font-size:13px">${esc(note || '*หมายเหตุ : ตัวอย่างทั้งหมดนับจากตัวอย่างที่ออกรายงานในเดือนนั้น')}</p>
<p style="color:#5b6d63;font-size:13px">อีเมลนี้ส่งจากระบบติดตามรายงานตัวอย่างทันเวลา (TAT)</p></div>`;
}

export default async function handler(req, res){
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error:'unauthorized' });
    const org = process.env.ORG_NAME || 'ศูนย์วิทยาศาสตร์การแพทย์ที่ 2 พิษณุโลก';
    const tx = nodemailer.createTransport({ host:process.env.SMTP_HOST, port:+(process.env.SMTP_PORT||587), secure:process.env.SMTP_PORT==='465', auth:{ user:process.env.SMTP_USER, pass:process.env.SMTP_PASS } });
    const from = process.env.MAIL_FROM || process.env.SMTP_USER;
    const defTo = (process.env.SUMMARY_TO || '').split(',').map(s=>s.trim()).filter(Boolean);

    if (req.method === 'POST') {
      const b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const to = (Array.isArray(b.to) && b.to.length ? b.to : defTo);
      if (!to.length) return res.status(400).json({ error:'ไม่มีผู้รับ' });
      const attachments = b.pdf ? [{ filename: b.filename || 'TAT.pdf', content: b.pdf, encoding:'base64', contentType:'application/pdf' }] : [];
      await tx.sendMail({ from, to, subject: b.subject || '[TAT] สรุปรายงานตัวอย่างทันเวลา', html: mailHtml(org, b.heading || 'สรุปรายงานตัวอย่างทันเวลา', b.tables || [], b.note), attachments });
      return res.json({ sent: to.length });
    }

    // GET from cron: last month + fiscal year to date, from Google Sheet
    const url = process.env.SHEET_URL || '';
    const id = (url.match(/\/d\/([\w-]+)/)||[])[1]; const gid = (url.match(/gid=(\d+)/)||[])[1] || '0';
    if (!id) return res.status(500).json({ error:'ยังไม่ได้ตั้งค่า SHEET_URL' });
    if (!defTo.length) return res.status(500).json({ error:'ยังไม่ได้ตั้งค่า SUMMARY_TO' });
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&gid=${gid}`);
    if (!r.ok) return res.status(502).json({ error:`อ่าน Google Sheet ไม่ได้ (HTTP ${r.status})` });
    const rows = csv(await r.text());
    let hi=-1, map={};
    for (let i=0; i<Math.min(15, rows.length); i++){ const m={}; rows[i].forEach((h,j)=>{ h=String(h).trim(); for (const [k,re] of COLS) if (m[k]==null && re.test(h)){ m[k]=j; break; } }); if (m.rep!=null && m.due!=null){ hi=i; map=m; break; } }
    if (hi<0) return res.status(500).json({ error:'ไม่พบคอลัมน์วันที่ออกรายงาน / วันที่ควรออกรายงาน ในชีต' });
    const rules = process.env.RULES ? JSON.parse(process.env.RULES) : DEF_RULES;
    const recs = [];
    for (const row of rows.slice(hi+1)){
      const g = k => map[k]==null ? '' : row[map[k]];
      const rep = parseDate(g('rep')), due = parseDate(g('due')); if (rep==null || due==null) continue;
      const text = `${g('grp')} ${g('sub')}`;
      recs.push({ rep, I: due-rep, key: (rules.find(([w]) => text.includes(w)) || [,'other'])[1] });
    }
    // last month in Bangkok time (or ?month=YYYY-MM)
    const bkk = new Date(Date.now() + 7*3600e3);
    let y = bkk.getUTCFullYear(), m = bkk.getUTCMonth(); if (m===0){ m=12; y--; }
    const q = String(req.query?.month || '').match(/^(\d{4})-(\d{1,2})$/); if (q){ y=+q[1]; if (y>2400) y-=543; m=+q[2]; }
    const inMonth = r => { const [a,b] = ymd(r.rep); return a===y && b===m; };
    const fyStart = dn(m>=10 ? y : y-1, 10, 1), monthEnd = dn(y, m+1, 1);
    const ytd = recs.filter(r => r.rep>=fyStart && r.rep<monthEnd);
    const fyBE = (m>=10 ? y+1 : y) + 543;
    const label = `${MONF[m-1]} ${y+543}`, startLabel = `ตุลาคม ${(m>=10?y:y-1)+543}`;
    const tables = [
      { title:`ตัวอย่างประจำเดือน ${label}`, rows: tableRows(recs.filter(inMonth)) },
      { title:`ตัวอย่างประจำเดือน ${startLabel} - ${label} (สะสมปีงบประมาณ พ.ศ. ${fyBE})`, rows: tableRows(ytd) },
    ];
    const t = tables[0].rows.at(-1);
    await tx.sendMail({ from, to: defTo, subject:`[TAT] สรุปรายงานตัวอย่างทันเวลา เดือน${label} – ทันเวลา ${pp(t.ok,t.t)||0}%`, html: mailHtml(org, `สรุปรายงานตัวอย่างทันเวลา ประจำเดือน${label}`, tables) });
    res.json({ month: label, sent: defTo.length, samples: t.t });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
