import { Bar, BarChart, CartesianGrid, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fromISO, toISO } from '../../utils/dateUtils';

// Line score history on a real time axis: one stem per audit date, so the distance between two
// stems is the actual time elapsed, and long periods without audit stay visibly empty.

const DAY = 86400000;
const GAP_DAYS = 30;
const tone = (s) => (s >= 80 ? '#10B981' : s >= 60 ? '#F59E0B' : '#E11D48');
const fmtDate = (ts) => new Date(ts).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
const fmtMonth = (ts) => new Date(ts).toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' });

function prepare(history, labels) {
  const byDate = new Map();
  for (const h of history) byDate.set(h.date, [...(byDate.get(h.date) || []), h.score]);
  const points = [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, s]) => ({ ts: fromISO(date).getTime(), score: Math.round(s.reduce((x, y) => x + y, 0) / s.length), count: s.length }));
  if (!points.length) return null;

  const first = points[0].ts, last = points[points.length - 1].ts;
  const pad = Math.max(3 * DAY, (last - first) * 0.015);
  const min = Math.min(...points.map((p) => p.score));

  // Percent labels only where there is room; the lowest and latest are always shown
  const spacing = (last - first) / labels;
  let shown = -Infinity;
  points.forEach((p, i) => {
    const key = p.score === min || i === points.length - 1;
    p.showLabel = key || (p.ts - shown >= spacing && last - p.ts >= spacing);
    if (p.showLabel) shown = p.ts;
  });

  const gaps = points.slice(1)
    .map((p, i) => ({ from: points[i].ts, to: p.ts, days: Math.round((p.ts - points[i].ts) / DAY) }))
    .filter((g) => g.days > GAP_DAYS);

  const ticks = [];
  const d = new Date(first);
  for (let m = new Date(d.getFullYear(), d.getMonth() + 1, 1); m.getTime() <= last; m.setMonth(m.getMonth() + 1)) ticks.push(m.getTime());

  return {
    points, gaps, ticks: ticks.length ? ticks : [first], domain: [first - pad, last + pad],
    min, avg: Math.round(history.reduce((s, h) => s + h.score, 0) / history.length),
    latest: points[points.length - 1],
  };
}

function Lollipop({ x, y, width, height, payload }) {
  const cx = x + width / 2;
  const color = tone(payload.score);
  return (
    <g>
      <line x1={cx} x2={cx} y1={y} y2={y + height} stroke={color} strokeWidth={2} strokeOpacity={0.35} />
      <circle cx={cx} cy={y} r={4.5} fill={color} stroke="#fff" strokeWidth={2} />
      {payload.showLabel && (
        <text x={cx} y={y - 10} textAnchor="middle" fontSize={11} fontWeight={700} fill="#334155">{payload.score}%</text>
      )}
    </g>
  );
}

function HistoryTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-card px-3 py-2">
      <div className="text-[11px] text-slate-400 font-semibold">{fmtDate(p.ts)}</div>
      <div className="text-lg font-extrabold text-slate-900">{p.score}%</div>
      {p.count > 1 && <div className="text-[11px] text-slate-500">Moyenne de {p.count} audits</div>}
    </div>
  );
}

const Figure = ({ label, value }) => (
  <div>
    <div className="text-[10px] font-black text-slate-400 uppercase tracking-[0.14em]">{label}</div>
    <div className="text-xl font-extrabold text-slate-900 tabular-nums">{value}</div>
  </div>
);

// width: fixed size for printing (the responsive container has no size there)
export default function LineHistoryChart({ history, width }) {
  const data = prepare(history, width ? 20 : 32);
  if (!data) return <div className="h-[320px] grid place-items-center text-sm text-slate-400">Aucun audit pour cette ligne</div>;

  const chart = (
    <BarChart data={data.points} width={width} height={width && 300} margin={{ top: 20, right: 12, bottom: 4, left: 0 }}>
      <CartesianGrid vertical={false} stroke="#eef2f7" />
      <XAxis type="number" dataKey="ts" domain={data.domain} ticks={data.ticks} tickFormatter={fmtMonth}
        axisLine={{ stroke: '#e2e8f0' }} tickLine tick={{ fill: '#64748B', fontSize: 11 }} />
      <YAxis domain={[0, 100]} ticks={[0, 20, 40, 60, 80, 100]} unit="%" axisLine={false} tickLine={false}
        tick={{ fill: '#94A3B8', fontSize: 11 }} />
      {data.gaps.map((g) => (
        <ReferenceArea key={g.from} x1={g.from + 2 * DAY} x2={g.to - 2 * DAY} fill="#f1f5f9" fillOpacity={0.8}
          label={{ value: `Aucun audit · ${g.days} j`, fill: '#94A3B8', fontSize: 11, fontWeight: 600 }} />
      ))}
      <ReferenceLine y={data.avg} stroke="#6366F1" strokeDasharray="4 4" />
      <Tooltip content={<HistoryTooltip />} cursor={{ stroke: '#c7d2fe' }} />
      <Bar dataKey="score" barSize={8} shape={<Lollipop />} isAnimationActive={false} />
    </BarChart>
  );

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex gap-8">
          <Figure label={`Dernier (${toISO(new Date(data.latest.ts))})`} value={`${data.latest.score}%`} />
          <Figure label="Moyenne" value={`${data.avg}%`} />
          <Figure label="Minimum" value={`${data.min}%`} />
          <Figure label="Audits" value={history.length} />
        </div>
        <div className="flex gap-4 text-[11px] font-semibold text-slate-500">
          {[[80, '≥ 80%'], [60, '60–79%'], [0, '< 60%']].map(([s, label]) => (
            <span key={label} className="inline-flex items-center gap-1.5">
              <i className="w-2 h-2 rounded-full" style={{ background: tone(s) }} />{label}
            </span>
          ))}
        </div>
      </div>

      <div className={width ? 'mt-3' : 'h-[290px] sm:h-[320px] w-full mt-4'}>
        {width ? chart : <ResponsiveContainer width="100%" height="100%">{chart}</ResponsiveContainer>}
      </div>
    </div>
  );
}
