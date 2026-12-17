// /api/data — read and save TAT data in the database.
// GET                    → { monthly:[...], years:[...], counts:{ "fy-mi": n samples } }
// GET ?samples=2570      → { samples:[...] } dumped samples of that fiscal year
// POST {type:'samples', rows:[{sid,recv,rep,due,k,grp,unit,purpose}]}   upsert by sample number
// POST {type:'monthly', fy, months:{ mi:{ k:[t,ok,early,late] } }}      import a yearly Excel summary
// POST {type:'delete', fy, mi}                                           remove one month (both sources)
import { db, ensure, authed, fyRange } from '../lib/tat.js';

export default async function handler(req, res){
  try {
    if (!authed(req)) return res.status(401).json({ error:'รหัสเข้าใช้งานไม่ถูกต้อง' });
    const q = db(); await ensure(q);

    if (req.method === 'GET'){
      if (req.query?.samples){
        const [a,b] = fyRange(+req.query.samples);
        const samples = await q(`select sid,recv,rep,due,k,grp,unit,purpose from tat_samples where rep>=$1 and rep<$2`, [a,b]);
        return res.json({ samples });
      }
      const monthly = await q(`select fy,mi,k,t,ok,early,late from tat_monthly order by fy,mi`);
      const sm = await q(`select rep from tat_samples`);
      const counts = {};
      for (const { rep } of sm){ const d=new Date(rep*864e5), y=d.getUTCFullYear(), m=d.getUTCMonth()+1; const key=`${(m>=10?y+1:y)+543}-${(m+2)%12}`; counts[key]=(counts[key]||0)+1; }
      return res.json({ monthly, counts });
    }

    const b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    if (b.type === 'samples'){
      const rows = (b.rows || []).filter(r => r.sid && Number.isInteger(r.rep) && Number.isInteger(r.due));
      for (let i=0; i<rows.length; i+=1000){
        const c = rows.slice(i, i+1000), col = f => c.map(r => r[f] ?? null);
        await q(`insert into tat_samples(sid,recv,rep,due,k,grp,unit,purpose)
                 select * from unnest($1::text[],$2::int[],$3::int[],$4::int[],$5::text[],$6::text[],$7::text[],$8::text[])
                 on conflict (sid) do update set recv=excluded.recv, rep=excluded.rep, due=excluded.due, k=excluded.k, grp=excluded.grp, unit=excluded.unit, purpose=excluded.purpose, uploaded=now()`,
                [col('sid'),col('recv'),col('rep'),col('due'),col('k'),col('grp'),col('unit'),col('purpose')]);
      }
      return res.json({ saved: rows.length });
    }
    if (b.type === 'monthly'){
      let n = 0;
      for (const [mi, keys] of Object.entries(b.months || {})) for (const [k, v] of Object.entries(keys)){
        await q(`insert into tat_monthly(fy,mi,k,t,ok,early,late) values($1,$2,$3,$4,$5,$6,$7)
                 on conflict (fy,mi,k) do update set t=excluded.t, ok=excluded.ok, early=excluded.early, late=excluded.late, updated=now()`, [b.fy, +mi, k, ...v.map(Number)]);
        n++;
      }
      return res.json({ saved: n });
    }
    if (b.type === 'delete'){
      const y = b.mi < 3 ? b.fy - 544 : b.fy - 543, m = (b.mi + 9) % 12 + 1;
      const a = Math.round(Date.UTC(y, m-1, 1)/864e5), e = Math.round(Date.UTC(y, m, 1)/864e5);
      await q(`delete from tat_monthly where fy=$1 and mi=$2`, [b.fy, b.mi]);
      await q(`delete from tat_samples where rep>=$1 and rep<$2`, [a, e]);
      return res.json({ deleted: true });
    }
    res.status(400).json({ error:'unknown request' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
