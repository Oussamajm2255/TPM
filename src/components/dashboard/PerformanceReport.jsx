import { auditService } from '../../services/auditService';
import { scoreTone } from '../../utils/reportData';
import { fromISO, toISO } from '../../utils/dateUtils';
import LineHistoryChart from './LineHistoryChart';

// Detailed performance report (all projects / one project / one line) for the selected period.
// Printed by the browser ("Save as PDF"): A4, flows over as many pages as needed.

const RED = '#d50032';
const FG = { emerald: '#047857', amber: '#b45309', rose: '#be123c', slate: '#64748b' };

const eff = (a) => auditService.computeEffectiveScore(a.score, a.actions || []);
const avg = (l) => (l.length ? Math.round(l.reduce((s, x) => s + x, 0) / l.length) : null);
const pct = (v) => (v == null ? '—' : `${v}%`);
const day = (iso) => (iso ? fromISO(iso).toLocaleDateString('fr-FR') : '—');

function stats(periodAudits, allAudits, todayISO) {
  const scores = periodAudits.map(eff);
  const last = [...periodAudits].sort((a, b) => b.date.localeCompare(a.date))[0];
  // Action statuses have no history: open / overdue are the situation today
  const open = allAudits.flatMap((a) => a.actions || []).filter((x) => (x.act || 'open') !== 'closed');
  return {
    count: scores.length, score: avg(scores), min: scores.length ? Math.min(...scores) : null,
    critical: scores.filter((s) => s < 60).length, last,
    open: open.length, overdue: open.filter((x) => x.deadline && String(x.deadline).slice(0, 10) < todayISO).length,
  };
}

const Score = ({ v }) => <b style={{ color: FG[scoreTone(v)] }}>{pct(v)}</b>;

function Table({ head, rows }) {
  return (
    <table className="w-full text-[11px] border-collapse">
      <thead>
        <tr>{head.map((h, i) => <th key={h} className={`py-1.5 px-2 text-[9.5px] font-black uppercase tracking-[0.1em] text-slate-500 border-b-2 border-slate-200 ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="break-inside-avoid border-b border-slate-100">
            {r.cells.map((c, i) => <td key={i} className={`py-1.5 px-2 align-top tabular-nums whitespace-nowrap ${i ? 'text-right' : 'font-semibold text-slate-800'}`}>{c}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const Title = ({ children }) => (
  <h2 className="flex items-center gap-2 mt-6 mb-2 text-[11px] font-black uppercase tracking-[0.14em] text-slate-600 break-after-avoid">
    <span className="w-1 h-3 rounded-sm" style={{ background: RED }} />{children}
  </h2>
);

const lineHead = ['Ligne', 'Audits', 'Score moyen', 'Minimum', 'Dernier audit', 'Critiques', 'Actions ouvertes', 'En retard'];
const lineRow = (key, name, s) => ({
  key,
  cells: [name, s.count, <Score v={s.score} />, <Score v={s.min} />, s.last ? <>{day(s.last.date)} · <Score v={eff(s.last)} /></> : '—',
    s.critical, s.open, <b style={{ color: s.overdue ? RED : undefined }}>{s.overdue}</b>],
});

export default function PerformanceReport({ drill, dateRange, audits, projects }) {
  const todayISO = toISO(new Date());
  const inPeriod = audits.filter((a) => a.date >= dateRange.from && a.date <= dateRange.to);
  const of = (key, id) => stats(inPeriod.filter((a) => a[key] === id), audits.filter((a) => a[key] === id), todayISO);

  const project = drill.level === 'project' ? projects.find((p) => p.id === drill.id) : null;
  const line = drill.level === 'line' ? projects.flatMap((p) => p.lines.map((l) => ({ ...l, project: p.name }))).find((l) => l.id === drill.id) : null;
  const shown = project ? [project] : drill.level === 'global' ? projects : [];
  const scope = line ? 'lineId' : project ? 'projectId' : null;
  const total = scope ? of(scope, drill.id) : stats(inPeriod, audits, todayISO);
  const title = line ? `Ligne ${line.name} — ${line.project}` : project ? `Projet ${project.name}` : 'Tous les projets';
  const lineAudits = line ? inPeriod.filter((a) => a.lineId === line.id).sort((a, b) => b.date.localeCompare(a.date)) : [];

  return (
    <div className="bg-white text-slate-900" style={{ width: 718, fontFamily: "'Inter', sans-serif" }}>
      <header className="flex items-center justify-between pb-3" style={{ borderBottom: `3px solid ${RED}` }}>
        <div className="flex items-center gap-4">
          <img src="/assets/Images/logo-global.png" alt="FORVIA" className="h-11 w-auto" />
          <div>
            <div className="text-[10px] font-black tracking-[0.2em]" style={{ color: RED }}>TPM AUDIT · PERFORMANCE</div>
            <div className="text-[18px] font-extrabold">{title}</div>
          </div>
        </div>
        <div className="text-right text-[11px]">
          <div className="font-bold">{day(dateRange.from)} – {day(dateRange.to)}</div>
          <div className="text-slate-400">Édité le {day(todayISO)}</div>
        </div>
      </header>

      <div className="grid grid-cols-5 gap-2 mt-4">
        {[['Audits', total.count], ['Score moyen', <Score v={total.score} />], ['Audits < 60%', total.critical], ['Actions ouvertes', total.open], ['En retard', total.overdue]].map(([label, value]) => (
          <div key={label} className="border border-slate-200 rounded-lg px-3 py-2">
            <div className="text-[9px] font-black uppercase tracking-[0.1em] text-slate-400">{label}</div>
            <div className="text-[22px] font-extrabold tabular-nums">{value}</div>
          </div>
        ))}
      </div>

      {drill.level === 'global' && (
        <>
          <Title>Performance par projet</Title>
          <Table head={['Projet', ...lineHead.slice(1)]} rows={projects.map((p) => lineRow(p.id, p.name, of('projectId', p.id)))} />
        </>
      )}

      {shown.map((p) => (
        <section key={p.id}>
          <Title>Lignes — {p.name}</Title>
          <Table head={lineHead} rows={p.lines.map((l) => ({ l, s: of('lineId', l.id) }))
            .sort((a, b) => (a.s.score ?? 101) - (b.s.score ?? 101))
            .map(({ l, s }) => lineRow(l.id, l.name, s))} />
        </section>
      ))}

      {line && (
        <>
          <Title>Historique du score</Title>
          <LineHistoryChart width={718} history={lineAudits.map((a) => ({ date: a.date, score: eff(a) }))} />
          <Title>Détail des audits</Title>
          <Table head={['Date', 'Auditeur', 'Score', 'Machines NOK', 'Actions ouvertes']} rows={lineAudits.map((a) => ({
            key: a.id,
            cells: [day(a.date), a.auditeur || '—', <Score v={eff(a)} />,
              (a.machineIssues || []).filter((m) => m.status === 'nok').map((m) => m.machineCode).join(', ') || '—',
              (a.actions || []).filter((x) => (x.act || 'open') !== 'closed').length],
          }))} />
        </>
      )}

      <p className="mt-4 text-[9.5px] text-slate-400">Scores identiques au tableau de bord. Actions ouvertes et en retard : situation à la date d’édition.</p>
    </div>
  );
}
