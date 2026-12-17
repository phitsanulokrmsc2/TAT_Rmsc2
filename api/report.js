// /api/report — e-mail the TAT summary.
// GET  (Vercel Cron, 1st of each month 09:00 Asia/Bangkok, or ?month=2569-11): last month + fiscal year to date,
//      read from the database, sent to SUMMARY_TO.
// POST (button on the page): tables computed in the browser + the PDF report attached.
import nodemailer from 'nodemailer';
import { db, ensure, authed, effective, addCounts, tableRows, fyRange } from '../lib/tat.js';

const MONF = ['ตุลาคม','พฤศจิกายน','ธันวาคม','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน'];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => Number(n||0).toLocaleString('en-US');
const pp = (a,t) => !t ? '0' : (a===t ? '100' : (a/t*100).toFixed(2));

function tableHtml(title, rows){
  const cell = (a,t) => t ? `${fmt(a)} <span style="color:#6b7785">(${pp(a,t)})</span>` : '-';
  const tr = r => {
    const bg = r.cls==='t' ? '#eef3fa' : r.cls==='g' ? '#f7f9fc' : '#ffffff';
    return `<tr style="background:${bg};font-weight:${r.cls==='s'?400:600}"><td style="padding:7px 10px;border-bottom:1px solid #e3e8ef;${r.cls==='s'?'padding-left:26px;color:#4b5563':''}">${esc(r.n)}</td>`+
      `<td align="center" style="border-bottom:1px solid #e3e8ef">${r.t?fmt(r.t):'-'}</td><td align="center" style="border-bottom:1px solid #e3e8ef">${cell(r.ok,r.t)}</td><td align="center" style="border-bottom:1px solid #e3e8ef">${cell(r.early,r.t)}</td>`+
      `<td align="center" style="border-bottom:1px solid #e3e8ef;color:${r.late?'#d14343':'#9aa4b2'};font-weight:700">${r.late?fmt(r.late):'-'}</td></tr>`;
  };
  return `<h3 style="color:#1f4e8c;margin:24px 0 8px;font-size:17px">${esc(title)}</h3>
<table cellpadding="6" style="border-collapse:collapse;font-size:14px;min-width:640px;color:#1f2937"><tr style="background:#e8f0fb;color:#1f4e8c"><th align="left" style="padding:8px 10px">กลุ่มงาน</th><th>ทั้งหมด*</th><th>ทันเวลา (%)</th><th>เสร็จก่อนระยะเวลา (%)</th><th>ไม่ทันเวลา</th></tr>${rows.map(tr).join('')}</table>`;
}
function mailHtml(org, heading, tables, note){
  return `<div style="font-family:'Noto Sans Thai',Tahoma,sans-serif;font-size:15px;color:#1f2937;max-width:760px">
<div style="border-left:5px solid #2f6fca;padding:6px 14px;margin-bottom:6px"><div style="color:#6b7785;font-size:13px">${esc(org)}</div><div style="font-size:19px;font-weight:700;color:#1f4e8c">${esc(heading)}</div></div>
${tables.map(t => tableHtml(t.title, t.rows)).join('')}
<p style="color:#6b7785;font-size:13px">${esc(note || '*ตัวอย่างทั้งหมดนับจากตัวอย่างที่ออกรายงานในเดือนนั้น')}</p>
<p style="color:#9aa4b2;font-size:12px">ส่งจากระบบสรุปรายงานตัวอย่างทันเวลา (TAT)</p></div>`;
}

export default async function handler(req, res){
  try {
    if (!authed(req)) return res.status(401).json({ error:'unauthorized' });
    const hook = process.env.MAIL_WEBHOOK;
    if (!hook && !process.env.SMTP_HOST) return res.status(500).json({ error:'ยังไม่ได้ตั้งค่าการส่งอีเมลใน Vercel (MAIL_WEBHOOK หรือ SMTP_HOST)' });
    const org = process.env.ORG_NAME || 'ศูนย์วิทยาศาสตร์การแพทย์ที่ 2 พิษณุโลก';
    const from = process.env.MAIL_FROM || process.env.SMTP_USER;
    // send through Google Apps Script (MAIL_WEBHOOK) or SMTP
    const tx = { sendMail: async m => {
      if (hook){
        const pdf = m.attachments?.[0];
        const r = await fetch(hook, { method:'POST', headers:{'content-type':'text/plain'}, redirect:'follow',
          body: JSON.stringify({ key:process.env.APP_KEY || process.env.CRON_SECRET, to:[].concat(m.to).join(','), subject:m.subject, html:m.html, pdf:pdf?.content, filename:pdf?.filename }) });
        const t = await r.text(); let j; try { j = JSON.parse(t); } catch { throw new Error('Apps Script ตอบกลับไม่ถูกต้อง ตรวจว่า deploy เป็น Web app และให้ Anyone เข้าถึงได้'); }
        if (!j.ok) throw new Error(j.error || 'Apps Script ส่งอีเมลไม่สำเร็จ');
        return;
      }
      return nodemailer.createTransport({ host:process.env.SMTP_HOST, port:+(process.env.SMTP_PORT||587), secure:process.env.SMTP_PORT==='465', auth:{ user:process.env.SMTP_USER, pass:process.env.SMTP_PASS } }).sendMail({ from, ...m });
    } };
    const defTo = (process.env.SUMMARY_TO || '').split(',').map(s=>s.trim()).filter(Boolean);

    if (req.method === 'POST'){
      const b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const to = Array.isArray(b.to) && b.to.length ? b.to : defTo;
      if (!to.length) return res.status(400).json({ error:'ไม่มีผู้รับ' });
      const attachments = b.pdf ? [{ filename:b.filename || 'TAT.pdf', content:b.pdf, encoding:'base64', contentType:'application/pdf' }] : [];
      await tx.sendMail({ to, subject:b.subject || '[TAT] สรุปรายงานตัวอย่างทันเวลา', html:mailHtml(org, b.heading || 'สรุปรายงานตัวอย่างทันเวลา', b.tables || [], b.note), attachments });
      return res.json({ sent: to.length });
    }

    if (!defTo.length) return res.status(500).json({ error:'ยังไม่ได้ตั้งค่า SUMMARY_TO' });
    // last month in Bangkok time, or ?month=YYYY-MM (BE or CE)
    const bkk = new Date(Date.now() + 7*3600e3);
    let y = bkk.getUTCFullYear(), m = bkk.getUTCMonth(); if (m===0){ m=12; y--; }
    const qm = String(req.query?.month || '').match(/^(\d{4})-(\d{1,2})$/); if (qm){ y=+qm[1]; if (y>2400) y-=543; m=+qm[2]; }
    const fy = (m>=10 ? y+1 : y) + 543, mi = (m+2)%12;
    const q = db(); await ensure(q);
    const [a,e] = fyRange(fy);
    const monthly = await q(`select fy,mi,k,t,ok,early,late from tat_monthly where fy=$1`, [fy]);
    const samples = await q(`select rep,due,k from tat_samples where rep>=$1 and rep<$2`, [a,e]);
    const eff = effective(monthly, samples);
    const month = eff[`${fy}-${mi}`] || {};
    const ytd = addCounts(Array.from({ length:mi+1 }, (_,i) => eff[`${fy}-${i}`]));
    const label = `${MONF[mi]} ${y+543}`;
    const tables = [
      { title:`ตัวอย่างประจำเดือน ${label}`, rows:tableRows(month) },
      { title:`ตัวอย่างประจำเดือน ตุลาคม ${fy-1} - ${label} (สะสมปีงบประมาณ พ.ศ. ${fy})`, rows:tableRows(ytd) },
    ];
    const t = tables[0].rows.at(-1);
    if (!t.t) return res.json({ skipped:`ยังไม่มีข้อมูลเดือน${label}` });
    await tx.sendMail({ to:defTo, subject:`[TAT] สรุปรายงานตัวอย่างทันเวลา เดือน${label} – ทันเวลา ${pp(t.ok,t.t)}%`, html:mailHtml(org, `สรุปรายงานตัวอย่างทันเวลา ประจำเดือน${label}`, tables) });
    res.json({ month:label, sent:defTo.length, samples:t.t });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
