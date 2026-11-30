const { useState, useEffect, useMemo, useRef } = React;

// ── Constantes ────────────────────────────────────────────────────────────────
const DAYS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX'];
const DAY_LABELS = { SEG: 'Segunda', TER: 'Terça', QUA: 'Quarta', QUI: 'Quinta', SEX: 'Sexta' };
const NIVEL_ORDER = ['1º', '2º', '3º', '4º', '5º', '6º', '7º', '8º', '9º', '10º', '-'];
const NIVEL_LABEL = { '-': 'Optativas' };
const CH_OPTATIVA_ALVO = 256;
const STORAGE_KEY = 'ufca_planner_v2';
const LEGACY_STATE_KEY = 'ufca_planner_state';
const LEGACY_TURMAS_KEY = 'ufca_turmas_customizadas';

// Cores das disciplinas na grade (tons que funcionam sobre o fundo escuro)
const PALETTE = ['#8AB4F8', '#81C995', '#FDD663', '#F28B82', '#C58AF9', '#78D9EC', '#FCAD70', '#FF8BCB', '#A8DAB5', '#AECBFA'];

// ── Utilitários ───────────────────────────────────────────────────────────────
const pad2 = n => String(n).padStart(2, '0');
const slotKey = (day, hour) => `${day}${pad2(hour)}`;
const hourLabel = h => `${pad2(h)}:00–${pad2(h + 1)}:00`;
const turmaKey = t => `${t.Codigo}-${t.Turma}`;
const CODE_RE = /[A-Z]{2,4}\d{4}/g;

function codesIn(str) { return (str || '').match(CODE_RE) || []; }

/** Avalia expressões como "G:(CAR0008 E CAR0009) OU (CAR0008 E CAR0033)". */
function checkPrereqs(prereqStr, approvedSet) {
  if (!prereqStr || !prereqStr.trim()) return true;
  let s = prereqStr.replace(/G:/g, '');
  s = s.replace(CODE_RE, c => approvedSet.has(c) ? 'true' : 'false');
  s = s.replace(/\bOU\b/g, '||').replace(/\bE\b/g, '&&');
  if (!/^[\s()|&a-z]*$/.test(s)) return true; // expressão inesperada: não bloquear
  try { return !!new Function(`return (${s})`)(); } catch (e) { return true; }
}

/** "SEG 08:00-10:00 | QUA 08:00-10:00" -> ['SEG08','SEG09','QUA08','QUA09'] */
function parseHorario(str) {
  if (!str) return [];
  const slots = [];
  str.split('|').forEach(p => {
    const m = p.trim().match(/^([A-Z]{3})\s+(\d{2}):\d{2}-(\d{2}):\d{2}$/);
    if (!m) return;
    for (let h = +m[2]; h < +m[3]; h++) slots.push(slotKey(m[1], h));
  });
  return slots;
}

function normalize(s) { return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }

function downloadBlob(content, filename, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function fetchCSV(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`não foi possível ler ${url} (${res.status})`);
  const text = await res.text();
  return new Promise(resolve => Papa.parse(text, { header: true, skipEmptyLines: true, complete: r => resolve(r.data) }));
}

// ── Persistência ──────────────────────────────────────────────────────────────
function loadState() {
  try {
    const v2 = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (v2 && v2.version === 2) return v2;
  } catch (e) { /* estado corrompido: recomeça */ }
  // Migração do formato antigo (grade única de 2026.2 salva por rótulo)
  const state = { version: 2, paid: {}, grades: {}, legacyLabels: null, semestre: null };
  try {
    const old = JSON.parse(localStorage.getItem(LEGACY_STATE_KEY) || 'null');
    if (old) {
      state.paid = old.paid || {};
      if (old.selectedTurmas && old.selectedTurmas.length) state.legacyLabels = old.selectedTurmas;
    }
  } catch (e) { /* ignora */ }
  return state;
}

function saveState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

// ── Exportações ───────────────────────────────────────────────────────────────
async function exportToImage(id, name) {
  const el = document.getElementById(id);
  if (!el) return;
  const canvas = await html2canvas(el, { backgroundColor: '#202124', scale: 2 });
  canvas.toBlob(b => downloadBlob(b, `grade_ufca_${name}.png`));
}

function icsDate(d) { return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`; }

function exportToIcal(selected, semestre) {
  const JS_DAY = { SEG: 1, TER: 2, QUA: 3, QUI: 4, SEX: 5 };
  const BY_DAY = { SEG: 'MO', TER: 'TU', QUA: 'WE', QUI: 'TH', SEX: 'FR' };
  const inicio = new Date(semestre.inicio + 'T12:00:00');
  const fim = semestre.fim.replace(/-/g, '');
  const esc = s => String(s || '').replace(/[\\;,]/g, m => '\\' + m);
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Planejador UFCA//PT', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  selected.forEach(t => {
    (t.Horarios || '').split('|').forEach((part, i) => {
      const m = part.trim().match(/^([A-Z]{3})\s+(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
      if (!m || !(m[1] in JS_DAY)) return;
      // primeira ocorrência: primeiro dia da semana correto a partir do início do semestre
      const first = new Date(inicio);
      first.setDate(first.getDate() + ((JS_DAY[m[1]] - first.getDay() + 7) % 7));
      const d = icsDate(first);
      ics.push('BEGIN:VEVENT',
        `UID:${turmaKey(t)}-${i}-${semestre.id}@planejador-ufca`,
        `DTSTAMP:${icsDate(new Date())}T000000Z`,
        `SUMMARY:${esc(t.Disciplina)} (T${t.Turma})`,
        `LOCATION:${esc(t.Local || 'A definir')}`,
        `DESCRIPTION:${esc(`Código: ${t.Codigo}`)}\\n${esc(`Docente: ${t.Docentes || 'A definir'}`)}`,
        `DTSTART;TZID=America/Fortaleza:${d}T${m[2]}${m[3]}00`,
        `DTEND;TZID=America/Fortaleza:${d}T${m[4]}${m[5]}00`,
        `RRULE:FREQ=WEEKLY;BYDAY=${BY_DAY[m[1]]};UNTIL=${fim}T235959Z`,
        'END:VEVENT');
    });
  });
  ics.push('END:VCALENDAR');
  downloadBlob(ics.join('\r\n'), `horario_ufca_${semestre.id.replace('.', '_')}.ics`, 'text/calendar;charset=utf-8');
}

// ── Enriquecimento das turmas com dados do currículo ─────────────────────────
function processTurmas(raw, curriculo) {
  const currMap = {};
  const equivalentTo = {};
  curriculo.forEach(c => {
    currMap[c.Codigo] = c;
    codesIn(c.Equivalencias).forEach(code => { if (!equivalentTo[code]) equivalentTo[code] = c; });
  });
  return raw.map(t => {
    const own = currMap[t.Codigo];
    const orig = !own ? equivalentTo[t.Codigo] : null; // código antigo equivalente a uma disciplina do currículo
    const info = own || orig || {};
    return {
      Codigo: t.Codigo,
      Disciplina: t.Disciplina,
      Turma: t.Turma,
      Docentes: t['Docente(s)'] || t.Docentes || '',
      CH: +(t['CH (h)'] || t.CH || info.CH_Total || 0),
      Horarios: t['Dias/Horarios'] || t.Horarios || '',
      Local: t.Local || '',
      Situacao: t.Situacao || '',
      Vagas: (t['Matriculas/Cap'] || '').split('/')[1] || '',
      Natureza: info.Natureza || 'OPTATIVO',
      Nivel: info.Nivel || '-',
      Pre_Requisitos: info.Pre_Requisitos || '',
      Co_Requisitos: info.Co_Requisitos || '',
      originalCodigo: orig ? orig.Codigo : null,
      originalDisciplina: orig ? orig.Disciplina : null,
      slots: parseHorario(t['Dias/Horarios'] || t.Horarios),
    };
  });
}

// ── Componentes pequenos ──────────────────────────────────────────────────────
function Toast({ msg, type, onDone }) {
  useEffect(() => {
    const t = setTimeout(onDone, type === 'warn' ? 4500 : 2600);
    return () => clearTimeout(t);
  }, [msg]);
  return <div className={`toast${type === 'warn' ? ' toast-warn' : ''}`} role="status">{msg}</div>;
}

function ProgressBar({ value, max, color }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="progress"><div className="progress-fill" style={{ width: `${pct}%`, background: color }} /></div>
  );
}

function NaturezaBadge({ t }) {
  if (t.originalCodigo) return <span className="badge badge-gold" title={`Equivalente a ${t.originalDisciplina} (${t.originalCodigo})`}>Equiv.</span>;
  return <span className={`badge ${t.Natureza === 'OBRIGATORIO' ? 'badge-blue' : 'badge-teal'}`}>{t.Natureza === 'OBRIGATORIO' ? 'Obrig.' : 'Optativa'}</span>;
}

const STATUS_INFO = {
  ok: { label: 'Disponível', cls: 'badge-green' },
  selecionada: { label: 'Na grade', cls: 'badge-blue' },
  conflito: { label: 'Conflito', cls: 'badge-red' },
  bloqueada: { label: 'Falta pré-req.', cls: 'badge-amber' },
  aprovada: { label: 'Já aprovada', cls: 'badge-gray' },
};

// ── Sidebar ───────────────────────────────────────────────────────────────────
const NAV = [
  { id: 'inicio', label: 'Início', icon: 'home' },
  { id: 'pagas', label: 'Disciplinas Pagas', icon: 'task_alt' },
  { id: 'ofertas', label: 'Turmas Ofertadas', icon: 'list_alt' },
  { id: 'horario', label: 'Minha Grade', icon: 'calendar_month' },
];

function Sidebar({ view, setView, nc, nt, nAprov, semestre, mobileOpen, onMobileClose }) {
  return (
    <>
      {mobileOpen && <div className="mobile-overlay active" onClick={onMobileClose} />}
      <nav className={`sidebar${mobileOpen ? ' mobile-open' : ''}`}>
        <div className="sidebar-logo">
          <div className="sidebar-logo-title">Planejador UFCA</div>
          <div className="sidebar-logo-sub">Engenharia Civil</div>
        </div>
        <div className="sidebar-section">
          <div className="sidebar-section-label">Menu</div>
          {NAV.map(n => (
            <a key={n.id} href={`#${n.id}`}
              className={`sidebar-item${view === n.id ? ' active' : ''}`}
              onClick={onMobileClose}>
              <span className="material-icons sidebar-icon">{n.icon}</span>
              {n.label}
            </a>
          ))}
        </div>
        <div className="sidebar-bottom">
          <div className="sidebar-stat">
            <strong>{nAprov}</strong> de <strong>{nc}</strong> aprovadas<br />
            <strong>{nt}</strong> turmas em {semestre}
          </div>
        </div>
      </nav>
    </>
  );
}

// ── Início ────────────────────────────────────────────────────────────────────
function Inicio({ curriculo, paid, turmas, statusOf, selected, semestre, onToggle, onShowInfo, onExport, onImport }) {
  const fileRef = useRef(null);
  const aprov = curriculo.filter(c => paid[c.Codigo] === 'APROVADO').length;
  const obrig = curriculo.filter(c => c.Natureza === 'OBRIGATORIO');
  const totalObrig = obrig.reduce((s, c) => s + (+c.CH_Total || 0), 0);
  const chObrig = obrig.filter(c => paid[c.Codigo] === 'APROVADO').reduce((s, c) => s + (+c.CH_Total || 0), 0);
  const chOpta = curriculo.filter(c => c.Natureza !== 'OBRIGATORIO' && paid[c.Codigo] === 'APROVADO').reduce((s, c) => s + (+c.CH_Total || 0), 0);
  const chGrade = selected.reduce((s, t) => s + t.CH, 0);

  // Sugestões: uma turma por disciplina disponível, obrigatórias de níveis mais baixos primeiro
  const sugestoes = useMemo(() => {
    const seen = new Set();
    return turmas
      .filter(t => ['ok', 'conflito'].includes(statusOf(t).status) && !seen.has(t.Codigo) && seen.add(t.Codigo))
      .sort((a, b) => (a.Natureza === 'OBRIGATORIO' ? 0 : 1) - (b.Natureza === 'OBRIGATORIO' ? 0 : 1)
        || NIVEL_ORDER.indexOf(a.Nivel) - NIVEL_ORDER.indexOf(b.Nivel))
      .slice(0, 8);
  }, [turmas, statusOf]);

  return (
    <div className="gap-12">
      <div className="stats-grid">
        {[
          { label: 'Aprovadas', value: aprov, sub: `de ${curriculo.length} disciplinas` },
          { label: 'CH Obrigatória', value: `${chObrig}h`, sub: `de ${totalObrig}h` },
          { label: 'CH Optativa', value: `${chOpta}h`, sub: `exigido: ${CH_OPTATIVA_ALVO}h` },
          { label: `Grade ${semestre.id}`, value: selected.length, sub: `${chGrade}h no semestre` },
        ].map(s => (
          <div className="stat-card" key={s.label}>
            <div className="stat-label">{s.label}</div>
            <div className="stat-value">{s.value}</div>
            <div className="stat-sub">{s.sub}</div>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-header"><div className="card-title">Progresso no curso</div></div>
        <div className="card-body gap-12">
          <div>
            <div className="progress-row"><span>Obrigatórias</span><span>{totalObrig ? Math.round(chObrig / totalObrig * 100) : 0}% · {chObrig}h / {totalObrig}h</span></div>
            <ProgressBar value={chObrig} max={totalObrig} color="var(--blue)" />
          </div>
          <div>
            <div className="progress-row"><span>Optativas</span><span>{chOpta}h / {CH_OPTATIVA_ALVO}h</span></div>
            <ProgressBar value={chOpta} max={CH_OPTATIVA_ALVO} color="var(--teal)" />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <div className="card-title">Você pode cursar em {semestre.id}</div>
            <div className="card-sub">{aprov === 0 ? 'Marque suas aprovações em "Disciplinas Pagas" para sugestões mais precisas' : 'Disciplinas ofertadas com pré-requisitos atendidos'}</div>
          </div>
          <a className="btn btn-ghost" href="#ofertas">Ver todas as turmas</a>
        </div>
        <div className="card-body">
          {sugestoes.length === 0
            ? <div className="empty-note">Nenhuma disciplina nova disponível — confira suas aprovações ou a grade atual.</div>
            : <div className="suggest-list">
              {sugestoes.map(t => {
                const st = statusOf(t);
                return (
                  <div key={turmaKey(t)} className="suggest-item">
                    <div className="suggest-main" onClick={() => onShowInfo(t)} title="Ver pré-requisitos">
                      <div className="suggest-name">{t.Disciplina}</div>
                      <div className="suggest-meta">{t.Nivel === '-' ? 'Optativa' : `${t.Nivel} sem.`} · {t.CH}h · {t.Horarios}</div>
                    </div>
                    {st.status === 'conflito' && <span className="badge badge-red" title={`Conflita com ${st.conflitos.join(', ')}`}>Conflito</span>}
                    <button className="btn-sel" onClick={() => onToggle(t)}>Adicionar</button>
                  </div>
                );
              })}
            </div>}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <div className="card-title">Seus dados</div>
            <div className="card-sub">Tudo fica salvo automaticamente só neste navegador. Faça um backup para levar para outro dispositivo.</div>
          </div>
          <div className="btn-row">
            <button className="btn btn-ghost" onClick={onExport}><span className="material-icons btn-icon">download</span>Exportar backup</button>
            <button className="btn btn-ghost" onClick={() => fileRef.current.click()}><span className="material-icons btn-icon">upload</span>Importar backup</button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden
              onChange={e => { if (e.target.files[0]) onImport(e.target.files[0]); e.target.value = ''; }} />
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Disciplinas Pagas ─────────────────────────────────────────────────────────
function DisciplinasPagas({ curriculo, paid, setPaid, onShowInfo, ofertadas }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('todos');
  const [openSections, setOpenSections] = useState(() => new Set());

  function setMany(codes, mark) {
    setPaid(prev => {
      const next = { ...prev };
      codes.forEach(c => { if (mark) next[c] = 'APROVADO'; else delete next[c]; });
      return next;
    });
  }

  function toggleSection(nivel) {
    setOpenSections(prev => {
      const next = new Set(prev);
      next.has(nivel) ? next.delete(nivel) : next.add(nivel);
      return next;
    });
  }

  const grouped = useMemo(() => {
    const q = normalize(search);
    const groups = {};
    curriculo.forEach(c => {
      if (q && !normalize(c.Disciplina).includes(q) && !normalize(c.Codigo).includes(q)) return;
      const aprovado = paid[c.Codigo] === 'APROVADO';
      if (filter === 'aprovado' && !aprovado) return;
      if (filter === 'pendente' && aprovado) return;
      if (filter === 'obrig' && c.Natureza !== 'OBRIGATORIO') return;
      const n = c.Nivel || '-';
      (groups[n] = groups[n] || []).push(c);
    });
    return groups;
  }, [curriculo, paid, search, filter]);

  return (
    <div className="card">
      <div className="card-header">
        <div><div className="card-title">Todas as disciplinas</div><div className="card-sub">Clique no status para marcar · clique no nome para ver pré-requisitos</div></div>
      </div>
      <div className="card-body" style={{ paddingBottom: 0 }}>
        <div className="filter-row">
          <input className="filter-input" placeholder="Buscar disciplina ou código..." value={search} onChange={e => setSearch(e.target.value)} />
          {[['todos', 'Todas'], ['aprovado', 'Aprovadas'], ['pendente', 'Pendentes'], ['obrig', 'Obrigatórias']].map(([v, l]) => (
            <button key={v} className={`btn ${filter === v ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setFilter(v)}>{l}</button>
          ))}
        </div>
      </div>
      {NIVEL_ORDER.map(nivel => {
        const rows = grouped[nivel] || [];
        if (rows.length === 0) return null;
        const aprovNivel = rows.filter(c => paid[c.Codigo] === 'APROVADO').length;
        const isOpen = openSections.has(nivel) || !!search;
        return (
          <div key={nivel} className="accord-section">
            <div className="accord-header" onClick={() => toggleSection(nivel)}>
              <div className="accord-sem-label">{NIVEL_LABEL[nivel] || `${nivel} Semestre`}</div>
              <div className="accord-meta">
                <button className="btn btn-ghost btn-xs" onClick={e => { e.stopPropagation(); setMany(rows.map(c => c.Codigo), true); }}>Marcar tudo</button>
                <button className="btn btn-ghost btn-xs" onClick={e => { e.stopPropagation(); setMany(rows.map(c => c.Codigo), false); }}>Limpar</button>
                <span className={`accord-progress${aprovNivel === rows.length ? ' done' : ''}`}>{aprovNivel}/{rows.length}</span>
                <span className={`accord-chevron ${isOpen ? 'open' : ''}`}>▼</span>
              </div>
            </div>
            {isOpen && (
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl">
                  <thead>
                    <tr>
                      <th style={{ width: 90 }}>Código</th>
                      <th>Disciplina</th>
                      <th style={{ width: 90 }}>Tipo</th>
                      <th style={{ width: 52 }}>CH</th>
                      <th style={{ width: 130, textAlign: 'right' }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(c => {
                      const ok = paid[c.Codigo] === 'APROVADO';
                      return (
                        <tr key={c.Codigo} className={c.Natureza === 'OBRIGATORIO' ? 'obrig' : 'opta'}>
                          <td><span className="mono-sm">{c.Codigo}</span></td>
                          <td className={`clickable${ok ? ' txt-ok' : ''}`} onClick={() => onShowInfo(c)} title="Ver pré-requisitos">
                            {c.Disciplina}
                            {!ok && ofertadas.has(c.Codigo) && <span className="badge badge-navy badge-xs" title="Tem turma no semestre selecionado">ofertada</span>}
                          </td>
                          <td><span className={`badge ${c.Natureza === 'OBRIGATORIO' ? 'badge-blue' : 'badge-teal'}`}>{c.Natureza === 'OBRIGATORIO' ? 'Obrig.' : 'Optativa'}</span></td>
                          <td className="mono-sm" style={{ textAlign: 'center' }}>{c.CH_Total}</td>
                          <td style={{ textAlign: 'right' }}>
                            <button className={ok ? 'btn-paid-on' : 'btn-paid-off'} onClick={() => setMany([c.Codigo], !ok)}>
                              {ok ? 'Concluída' : 'Pendente'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Modal de pré-requisitos ───────────────────────────────────────────────────
/** "G:(A OU B) E (C)" -> {op:'E', items:[{op:'OU', items:[A,B]}, C]} (folhas são strings) */
function parseReqExpr(str) {
  const tokens = (str || '').replace(/G:/g, '').match(/\(|\)|\bOU\b|\bE\b|[A-Z]{2,4}\d{4}/g) || [];
  if (!tokens.length) return null;
  let i = 0;
  const flat = (op, items) => items.length === 1 ? items[0] : { op, items: items.flatMap(x => x && x.op === op ? x.items : [x]) };
  function atom() {
    if (tokens[i] === '(') { i++; const n = or(); if (tokens[i] === ')') i++; return n; }
    return tokens[i++];
  }
  function and() { const items = [atom()]; while (tokens[i] === 'E') { i++; items.push(atom()); } return flat('E', items); }
  function or() { const items = [and()]; while (tokens[i] === 'OU') { i++; items.push(and()); } return flat('OU', items); }
  try { return or(); } catch (e) { return null; }
}

function ReqNode({ node, Req }) {
  if (!node) return null;
  if (typeof node === 'string') return <Req code={node} />;
  if (node.op === 'E') return <>{node.items.map((n, i) => <ReqNode key={i} node={n} Req={Req} />)}</>;
  return (
    <div className="req-or">
      <div className="hint">uma entre:</div>
      {node.items.map((n, i) => <ReqNode key={i} node={n} Req={Req} />)}
    </div>
  );
}

function InfoModal({ subject, curriculo, approvedSet, onClose }) {
  const byCode = useMemo(() => Object.fromEntries(curriculo.map(c => [c.Codigo, c])), [curriculo]);
  if (!subject) return null;
  const info = byCode[subject.Codigo] || byCode[subject.originalCodigo] || subject;
  const nameOf = code => byCode[code]?.Disciplina || code;

  const tree = parseReqExpr(info.Pre_Requisitos);
  // Alternativas de topo ("A OU B") viram caixas separadas; o resto é uma caixa só
  const opts = !tree ? [] : tree.op === 'OU' ? tree.items : [tree];
  const coreq = codesIn(info.Co_Requisitos);
  const Req = ({ code }) => {
    const ok = approvedSet.has(code);
    return (
      <div className="req-item">
        <span className={`material-icons req-icon ${ok ? 'ok' : ''}`}>{ok ? 'check_circle' : 'radio_button_unchecked'}</span>
        <div>
          <div className="req-name">{nameOf(code)}</div>
          <div className="mono-sm">{code}</div>
        </div>
      </div>
    );
  };

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: 440 }} role="dialog" aria-modal="true">
        <div className="modal-header">
          <div>
            <div className="modal-title">{subject.Disciplina}</div>
            <div className="modal-slot">{subject.Codigo}{info.Nivel && info.Nivel !== '-' ? ` · ${info.Nivel} semestre` : ''}{info.CH_Total ? ` · ${info.CH_Total}h` : ''}</div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Fechar">&times;</button>
        </div>
        <div className="modal-body gap-12" style={{ padding: 20 }}>
          {subject.originalCodigo && (
            <div className="note">Código antigo equivalente a <strong>{subject.originalDisciplina}</strong> ({subject.originalCodigo}).</div>
          )}
          <div className="section-label">Pré-requisitos</div>
          {opts.length === 0 ? <div className="modal-empty" style={{ padding: 8 }}>Nenhum.</div> : opts.map((opt, i) => (
            <div key={i}>
              {i > 0 && <div className="or-sep">— ou —</div>}
              <div className="req-box"><ReqNode node={opt} Req={Req} /></div>
            </div>
          ))}
          {coreq.length > 0 && <>
            <div className="section-label">Co-requisitos <span className="hint">(cursar junto ou antes)</span></div>
            <div className="req-box">{coreq.map(code => <Req key={code} code={code} />)}</div>
          </>}
        </div>
      </div>
    </div>
  );
}

// ── Linha de turma (usada no modal da célula e na lista de ofertas) ──────────
function TurmaActions({ t, st, onToggle }) {
  if (st.status === 'selecionada') return <button className="btn-remove" onClick={() => onToggle(t)}>Remover</button>;
  if (st.status === 'aprovada') return null;
  return <button className={st.status === 'bloqueada' ? 'btn-sel btn-sel-muted' : 'btn-sel'} onClick={() => onToggle(t)}
    title={st.status === 'bloqueada' ? 'Pré-requisitos não atendidos — adicionar mesmo assim' : ''}>Adicionar</button>;
}

function StatusBadge({ st }) {
  const info = STATUS_INFO[st.status];
  const title = st.status === 'conflito' ? `Conflita com: ${st.conflitos.join(', ')}`
    : st.status === 'bloqueada' ? `Requer: ${st.faltando.join(', ')}` : '';
  return <span className={`badge ${info.cls}`} title={title}>{info.label}</span>;
}

// ── Modal da célula da grade ──────────────────────────────────────────────────
function CellPickerModal({ day, hour, turmasNoSlot, statusOf, onToggle, onClose, onShowInfo }) {
  const [showAll, setShowAll] = useState(false);
  const [search, setSearch] = useState('');
  const q = normalize(search);
  const withStatus = turmasNoSlot.map(t => ({ t, st: statusOf(t) }));
  const hidden = withStatus.filter(x => ['bloqueada', 'aprovada'].includes(x.st.status)).length;
  const list = withStatus
    .filter(x => showAll || !['bloqueada', 'aprovada'].includes(x.st.status))
    .filter(x => !q || normalize(x.t.Disciplina).includes(q) || normalize(x.t.Codigo).includes(q))
    .sort((a, b) => Object.keys(STATUS_INFO).indexOf(a.st.status) - Object.keys(STATUS_INFO).indexOf(b.st.status));

  useEffect(() => {
    const onKey = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-header">
          <div>
            <div className="modal-title">{DAY_LABELS[day]} · {hourLabel(hour)}</div>
            <div className="modal-slot">{list.length} turma{list.length !== 1 ? 's' : ''}{hidden > 0 && !showAll ? ` · ${hidden} oculta${hidden !== 1 ? 's' : ''} (pré-requisito ou já aprovada)` : ''}</div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Fechar">&times;</button>
        </div>
        <div className="modal-body">
          <div className="filter-row" style={{ marginBottom: 10 }}>
            <input className="modal-search" style={{ marginBottom: 0, flex: 1 }} placeholder="Buscar disciplina..." value={search} onChange={e => setSearch(e.target.value)} autoFocus />
            {hidden > 0 && <label className="check-label"><input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} /> Mostrar todas</label>}
          </div>
          {list.length === 0 ? (
            <div className="modal-empty">Nenhuma turma disponível neste horário.<br />Confira suas aprovações em "Disciplinas Pagas".</div>
          ) : list.map(({ t, st }) => (
            <div className={`modal-item${st.status === 'selecionada' ? ' is-selected' : ''}`} key={turmaKey(t)}>
              <div style={{ minWidth: 0 }}>
                <div className="modal-item-name clickable" onClick={() => onShowInfo(t)} title="Ver pré-requisitos">{t.Disciplina}</div>
                <div className="modal-item-meta">
                  {t.Codigo} · Turma {t.Turma} · {t.CH}h · {t.Nivel === '-' ? 'Optativa' : `${t.Nivel} sem.`}<br />
                  {t.Horarios}{t.Docentes && t.Docentes !== 'A DEFINIR' && <> · {t.Docentes}</>}{t.Local && t.Local !== 'A DEFINIR' && <> · {t.Local}</>}
                  {st.status === 'conflito' && <div className="txt-warn">Conflita com {st.conflitos.join(', ')}</div>}
                  {st.status === 'bloqueada' && <div className="txt-amber">Requer: {st.faltando.join(', ')}</div>}
                </div>
              </div>
              <div className="modal-item-right">
                <NaturezaBadge t={t} />
                <StatusBadge st={st} />
                <TurmaActions t={t} st={st} onToggle={onToggle} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Turmas ofertadas ──────────────────────────────────────────────────────────
function Ofertas({ turmas, statusOf, onToggle, onShowInfo, semestre }) {
  const [search, setSearch] = useState('');
  const [filtro, setFiltro] = useState('disponiveis');
  const [nivel, setNivel] = useState('');
  const q = normalize(search);

  const rows = useMemo(() => turmas
    .map(t => ({ t, st: statusOf(t) }))
    .filter(({ t, st }) => {
      if (q && !normalize(t.Disciplina).includes(q) && !normalize(t.Codigo).includes(q)) return false;
      if (nivel && t.Nivel !== nivel) return false;
      if (filtro === 'disponiveis') return ['ok', 'selecionada', 'conflito'].includes(st.status);
      if (filtro === 'grade') return st.status === 'selecionada';
      return true;
    })
    .sort((a, b) => NIVEL_ORDER.indexOf(a.t.Nivel) - NIVEL_ORDER.indexOf(b.t.Nivel)
      || a.t.Disciplina.localeCompare(b.t.Disciplina) || a.t.Turma.localeCompare(b.t.Turma)),
    [turmas, statusOf, q, filtro, nivel]);

  const niveis = NIVEL_ORDER.filter(n => turmas.some(t => t.Nivel === n));

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="card-title">Turmas de {semestre.id}</div>
          <div className="card-sub">{rows.length} de {turmas.length} turmas · clique no nome para ver pré-requisitos</div>
        </div>
      </div>
      <div className="card-body" style={{ paddingBottom: 0 }}>
        <div className="filter-row">
          <input className="filter-input" placeholder="Buscar disciplina ou código..." value={search} onChange={e => setSearch(e.target.value)} />
          {[['disponiveis', 'Posso cursar'], ['grade', 'Na minha grade'], ['todas', 'Todas']].map(([v, l]) => (
            <button key={v} className={`btn ${filtro === v ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setFiltro(v)}>{l}</button>
          ))}
          <select className="filter-select" value={nivel} onChange={e => setNivel(e.target.value)} aria-label="Filtrar por semestre">
            <option value="">Todos os semestres</option>
            {niveis.map(n => <option key={n} value={n}>{NIVEL_LABEL[n] || `${n} semestre`}</option>)}
          </select>
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="tbl tbl-ofertas">
          <thead>
            <tr>
              <th>Disciplina</th>
              <th style={{ width: 60 }}>Turma</th>
              <th>Horário</th>
              <th style={{ width: 60 }}>Vagas</th>
              <th style={{ width: 120 }}>Situação</th>
              <th style={{ width: 110, textAlign: 'right' }}></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan="6" className="empty-note" style={{ textAlign: 'center', padding: 24 }}>Nenhuma turma encontrada com esses filtros.</td></tr>}
            {rows.map(({ t, st }) => (
              <tr key={turmaKey(t)} className={`${t.Natureza === 'OBRIGATORIO' ? 'obrig' : 'opta'}${st.status === 'aprovada' ? ' row-dim' : ''}`}>
                <td>
                  <div className="clickable" style={{ fontWeight: 500 }} onClick={() => onShowInfo(t)}>{t.Disciplina}</div>
                  <div className="row-meta">
                    <span className="mono-sm">{t.Codigo}</span> · T{t.Turma} · {t.Nivel === '-' ? 'Optativa' : `${t.Nivel} sem.`} · {t.CH}h <NaturezaBadge t={t} />
                  </div>
                  <div className="row-meta only-mobile">{t.Horarios} · <StatusBadge st={st} /></div>
                  {st.status === 'bloqueada' && <div className="row-meta txt-amber">Requer: {st.faltando.join(', ')}</div>}
                  {st.status === 'conflito' && <div className="row-meta txt-warn">Conflita com {st.conflitos.join(', ')}</div>}
                </td>
                <td className="mono-sm">{t.Turma}</td>
                <td className="horario-cell">{t.Horarios.split(' | ').map(h => <div key={h}>{h}</div>)}</td>
                <td className="mono-sm">{t.Vagas}</td>
                <td><StatusBadge st={st} /></td>
                <td style={{ textAlign: 'right' }}><TurmaActions t={t} st={st} onToggle={onToggle} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Grade horária ─────────────────────────────────────────────────────────────
function useGradeLayout(turmas, selected) {
  return useMemo(() => {
    // Faixa de horas: da primeira à última aula ofertada no semestre (mín. 08–18h)
    let min = 8, max = 17;
    turmas.forEach(t => t.slots.forEach(sk => { const h = +sk.slice(3); min = Math.min(min, h); max = Math.max(max, h); }));
    const hours = []; for (let h = min; h <= max; h++) hours.push(h);

    const cell = {};
    selected.forEach(t => t.slots.forEach(sk => { (cell[sk] = cell[sk] || []).push(t); }));
    const sig = sk => (cell[sk] || []).map(turmaKey).join(',');

    // Agrupa horas consecutivas com as mesmas turmas em um único bloco (rowSpan)
    const blocks = {}; // blocks[day][hour] = { span, turmas } | 'skip'
    DAYS.forEach(d => {
      blocks[d] = {};
      for (let i = 0; i < hours.length; i++) {
        const h = hours[i], s = sig(slotKey(d, h));
        if (!s) { blocks[d][h] = { span: 1, turmas: [] }; continue; }
        let span = 1;
        while (i + span < hours.length && sig(slotKey(d, hours[i + span])) === s) { blocks[d][hours[i + span]] = 'skip'; span++; }
        blocks[d][h] = { span, turmas: cell[slotKey(d, h)] };
        i += span - 1;
      }
    });
    return { hours, blocks, cell };
  }, [turmas, selected]);
}

function Horario({ turmas, selected, statusOf, colorOf, onToggle, onClear, onShowInfo, semestre, setToast }) {
  const [activeCell, setActiveCell] = useState(null);
  const [mobileDay, setMobileDay] = useState(DAYS[0]);
  const { hours, blocks, cell } = useGradeLayout(turmas, selected);

  const bySlot = useMemo(() => {
    const m = {};
    turmas.forEach(t => t.slots.forEach(sk => { (m[sk] = m[sk] || []).push(t); }));
    return m;
  }, [turmas]);

  const availCount = (d, h) => (bySlot[slotKey(d, h)] || []).filter(t => statusOf(t).status === 'ok').length;
  const conflitos = Object.values(cell).some(l => l.length > 1);
  const totalCH = selected.reduce((s, t) => s + t.CH, 0);
  const horasSemana = selected.reduce((s, t) => s + t.slots.length, 0);

  function renderBlock(d, h, mobile) {
    const b = blocks[d][h];
    if (b === 'skip') return null;
    const conflict = b.turmas.length > 1;
    const n = b.turmas.length === 0 ? availCount(d, h) : 0;
    const onClick = () => setActiveCell({ day: d, hour: h });
    if (mobile) {
      return (
        <div key={h} className={`tt-mobile-slot ${conflict ? 'conflict' : b.turmas.length ? 'filled' : 'empty'}`} onClick={onClick}>
          <div className="tt-mobile-time">{pad2(h)}:00–{pad2(h + b.span)}:00 {conflict && <span className="badge badge-red badge-xs">conflito</span>}</div>
          {b.turmas.length ? b.turmas.map(t => (
            <div key={turmaKey(t)} className="tt-mobile-disc" style={{ borderLeftColor: colorOf(t) }}>
              {t.Disciplina} <span className="cell-turma">T{t.Turma}{t.Local && t.Local !== 'A DEFINIR' ? ` · ${t.Local}` : ''}</span>
            </div>
          )) : <div className="tt-mobile-empty">{n > 0 ? `+ ${n} turma${n > 1 ? 's' : ''} disponíve${n > 1 ? 'is' : 'l'}` : 'Livre'}</div>}
        </div>
      );
    }
    return (
      <td key={d} rowSpan={b.span} onClick={onClick}
        className={conflict ? 'conflict' : b.turmas.length ? 'filled' : 'empty'}
        title={b.turmas.length ? b.turmas.map(t => `${t.Disciplina} (T${t.Turma})\n${t.Horarios}`).join('\n───\n') : n ? `${n} turma(s) disponível(is)` : ''}>
        {b.turmas.length === 0
          ? <div className={`cell-add${n ? ' has' : ''}`}>{n ? `+${n}` : ''}</div>
          : <div className="cell-content">
            {conflict && <div className="cell-conflict-badge">⚠ CONFLITO</div>}
            {b.turmas.map(t => (
              <div key={turmaKey(t)} className="cell-block" style={{ '--c': colorOf(t) }}>
                <div className="cell-disc-name">{t.Disciplina}</div>
                <div className="cell-turma">T{t.Turma}{t.Local && t.Local !== 'A DEFINIR' ? ` · ${t.Local}` : ''}</div>
              </div>
            ))}
          </div>}
      </td>
    );
  }

  const icsOk = semestre.inicio && semestre.fim;

  return (
    <div className="gap-12">
      {conflitos && <div className="conflict-warn">Há conflito de horário na sua grade — clique na célula vermelha para resolver.</div>}

      <div className="card">
        <div className="card-header">
          <div>
            <div className="card-title">Grade {semestre.id}</div>
            <div className="card-sub">Clique em um horário para ver as turmas disponíveis · o número indica quantas você pode cursar</div>
          </div>
          <div className="btn-row">
            <span className="badge badge-navy">{selected.length} disciplinas</span>
            <span className="badge badge-teal">{totalCH}h · {horasSemana}h/semana</span>
          </div>
        </div>
        <div className="card-body" style={{ padding: 16 }}>
          <div className="timetable-wrap" id="timetable-img">
            <table className="timetable">
              <thead>
                <tr><th>Horário</th>{DAYS.map(d => <th key={d}>{DAY_LABELS[d]}</th>)}</tr>
              </thead>
              <tbody>
                {hours.map(h => (
                  <tr key={h}>
                    <td className="slot-label">{hourLabel(h)}</td>
                    {DAYS.map(d => renderBlock(d, h, false))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="tt-mobile">
            <div className="tt-mobile-tabs">
              {DAYS.map(d => (
                <button key={d} className={`tt-mobile-tab ${mobileDay === d ? 'active' : ''}`} onClick={() => setMobileDay(d)}>
                  {DAY_LABELS[d].slice(0, 3)}
                </button>
              ))}
            </div>
            {hours.map(h => renderBlock(mobileDay, h, true))}
          </div>
        </div>
      </div>

      {selected.length > 0 && (
        <div className="card">
          <div className="card-header">
            <div className="card-title">Disciplinas na grade</div>
            <div className="btn-row">
              <button className="btn btn-ghost" onClick={() => exportToImage('timetable-img', semestre.id.replace('.', '_'))}>
                <span className="material-icons btn-icon">image</span>Baixar imagem
              </button>
              <button className="btn btn-ghost" disabled={!icsOk}
                title={icsOk ? 'Importe no Google Agenda, Outlook ou Apple Calendar' : 'As datas do semestre ainda não foram divulgadas'}
                onClick={() => exportToIcal(selected, semestre)}>
                <span className="material-icons btn-icon">event</span>Exportar .ics
              </button>
              <button className="btn btn-ghost btn-danger" onClick={() => { if (confirm(`Remover todas as disciplinas da grade ${semestre.id}?`)) onClear(); }}>
                Limpar grade
              </button>
            </div>
          </div>
          <div className="selected-list">
            {selected.map(t => (
              <div key={turmaKey(t)} className="selected-item" style={{ '--c': colorOf(t) }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="clickable selected-name" onClick={() => onShowInfo(t)}>{t.Disciplina} <span className="cell-turma">T{t.Turma}</span></div>
                  <div className="row-meta">{t.Codigo} · {t.CH}h · {t.Horarios}</div>
                </div>
                {statusOf(t).conflitos.length > 0 && <span className="badge badge-red">Conflito</span>}
                <button className="chip-rm" onClick={() => onToggle(t)} aria-label={`Remover ${t.Disciplina}`}>&times;</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeCell && (
        <CellPickerModal
          day={activeCell.day} hour={activeCell.hour}
          turmasNoSlot={bySlot[slotKey(activeCell.day, activeCell.hour)] || []}
          statusOf={statusOf}
          onToggle={t => { onToggle(t); if (statusOf(t).status !== 'selecionada') setActiveCell(null); }}
          onClose={() => setActiveCell(null)}
          onShowInfo={onShowInfo}
        />
      )}
    </div>
  );
}

// ── App ───────────────────────────────────────────────────────────────────────
const VIEW_TITLES = {
  inicio: ['Início', 'Seu progresso e o que dá para cursar'],
  pagas: ['Disciplinas Pagas', 'Registre suas aprovações para liberar os pré-requisitos'],
  ofertas: ['Turmas Ofertadas', 'Todas as turmas do semestre, filtradas para você'],
  horario: ['Minha Grade', 'Monte seu horário sem conflitos'],
};

function App() {
  const [view, setView] = useState('inicio');
  const [curriculo, setCurriculo] = useState([]);
  const [semestres, setSemestres] = useState([]);
  const [semId, setSemId] = useState(null);
  const [turmas, setTurmas] = useState([]);
  const [state, setState] = useState(loadState);
  const [toast, setToast] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [info, setInfo] = useState(null);
  const turmasCache = useRef({});

  const paid = state.paid;
  const setPaid = updater => setState(s => ({ ...s, paid: typeof updater === 'function' ? updater(s.paid) : updater }));
  const semestre = semestres.find(s => s.id === semId) || { id: semId || '' };

  // Navegação por hash (#inicio, #pagas, ...)
  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash.replace('#', '') || 'inicio';
      if (NAV.some(n => n.id === h)) { setView(h); setInfo(null); }
    };
    window.addEventListener('hashchange', onHash);
    onHash();
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Salvamento automático
  useEffect(() => {
    try { saveState(state); } catch (e) { setToast({ msg: 'Não foi possível salvar no navegador: ' + e.message, type: 'warn' }); }
  }, [state]);

  // Carga inicial: currículo + lista de semestres
  useEffect(() => {
    (async () => {
      try {
        localStorage.removeItem(LEGACY_TURMAS_KEY); // upload manual antigo: sobrescrevia os dados oficiais
        const [curr, sems] = await Promise.all([
          fetchCSV('./data/estrutura_curricular.csv'),
          fetch('./data/semestres.json', { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error('semestres.json'); return r.json(); }),
        ]);
        setCurriculo(curr);
        setSemestres(sems);
        setSemId(sems.some(s => s.id === state.semestre) ? state.semestre : sems[0].id);
      } catch (e) {
        console.error(e);
        setLoadError(e.message);
        setLoading(false);
      }
    })();
  }, []);

  // Turmas do semestre selecionado
  useEffect(() => {
    if (!semId || !curriculo.length) return;
    const sem = semestres.find(s => s.id === semId);
    (async () => {
      try {
        if (!turmasCache.current[semId]) {
          turmasCache.current[semId] = processTurmas(await fetchCSV(`./data/${sem.arquivo}`), curriculo);
        }
        const list = turmasCache.current[semId];
        setTurmas(list);
        setState(s => {
          const next = { ...s, semestre: semId };
          // migra a grade antiga (rótulos "DISCIPLINA (T01)") para o semestre 2026.2
          if (semId === '2026.2' && s.legacyLabels && !s.grades['2026.2']) {
            const keys = list.filter(t => s.legacyLabels.includes(`${t.Disciplina} (T${t.Turma})`)).map(turmaKey);
            next.grades = { ...s.grades, '2026.2': keys };
            next.legacyLabels = null;
          }
          return next;
        });
      } catch (e) {
        console.error(e);
        setToast({ msg: 'Erro ao carregar turmas: ' + e.message, type: 'warn' });
      } finally { setLoading(false); }
    })();
  }, [semId, curriculo]);

  const approvedSet = useMemo(() => new Set(Object.keys(paid).filter(k => paid[k] === 'APROVADO')), [paid]);
  const gradeKeys = state.grades[semId] || [];
  const selected = useMemo(() => gradeKeys.map(k => turmas.find(t => turmaKey(t) === k)).filter(Boolean), [gradeKeys, turmas]);

  const colorOf = useMemo(() => {
    const map = {};
    selected.forEach((t, i) => { map[t.Codigo] = PALETTE[i % PALETTE.length]; });
    return t => map[t.Codigo] || 'var(--blue)';
  }, [selected]);

  // Situação de cada turma para o aluno
  const statusOf = useMemo(() => {
    const selKeys = new Set(selected.map(turmaKey));
    const slotOwners = {};
    selected.forEach(t => t.slots.forEach(sk => { (slotOwners[sk] = slotOwners[sk] || []).push(t); }));
    const nameOf = Object.fromEntries(curriculo.map(c => [c.Codigo, c.Disciplina]));
    const cache = new Map();
    return t => {
      const k = turmaKey(t);
      if (cache.has(k)) return cache.get(k);
      const conflitos = [...new Set(t.slots.flatMap(sk => (slotOwners[sk] || [])
        .filter(o => o.Codigo !== t.Codigo).map(o => o.Disciplina)))];
      let status;
      let faltando = [];
      if (selKeys.has(k)) status = 'selecionada';
      else if (approvedSet.has(t.Codigo) || (t.originalCodigo && approvedSet.has(t.originalCodigo))) status = 'aprovada';
      else if (!checkPrereqs(t.Pre_Requisitos, approvedSet)) {
        status = 'bloqueada';
        faltando = [...new Set(codesIn(t.Pre_Requisitos).filter(c => !approvedSet.has(c)))].map(c => nameOf[c] || c);
      } else status = conflitos.length ? 'conflito' : 'ok';
      const r = { status, conflitos, faltando };
      cache.set(k, r);
      return r;
    };
  }, [selected, approvedSet, curriculo]);

  function setGrade(fn) {
    setState(s => ({ ...s, grades: { ...s.grades, [semId]: fn(s.grades[semId] || []) } }));
  }

  function toggleTurma(t) {
    const k = turmaKey(t);
    if (gradeKeys.includes(k)) {
      setGrade(keys => keys.filter(x => x !== k));
      return;
    }
    const outra = selected.find(o => o.Codigo === t.Codigo);
    setGrade(keys => [...keys.filter(x => !outra || x !== turmaKey(outra)), k]);
    const st = statusOf(t);
    const coreqPend = codesIn(t.Co_Requisitos).filter(c => !approvedSet.has(c) && !selected.some(s => s.Codigo === c));
    if (outra) setToast({ msg: `Trocada para a turma ${t.Turma} de ${t.Disciplina}.`, type: 'ok' });
    else if (st.conflitos.length) setToast({ msg: `Atenção: ${t.Disciplina} conflita com ${st.conflitos.join(', ')}.`, type: 'warn' });
    else if (st.status === 'bloqueada') setToast({ msg: `Adicionada, mas faltam pré-requisitos: ${st.faltando.join(', ')}.`, type: 'warn' });
    else if (coreqPend.length) setToast({ msg: `Lembre-se do co-requisito: ${coreqPend.map(c => curriculo.find(x => x.Codigo === c)?.Disciplina || c).join(', ')}.`, type: 'warn' });
    else setToast({ msg: `${t.Disciplina} adicionada à grade.`, type: 'ok' });
  }

  function exportBackup() {
    const data = { app: 'planejador-ufca', exportadoEm: new Date().toISOString(), paid: state.paid, grades: state.grades };
    downloadBlob(JSON.stringify(data, null, 2), `planejador_ufca_backup_${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  }

  async function importBackup(file) {
    try {
      const data = JSON.parse(await file.text());
      const imported = data.paid ? data : data.version === 2 ? data : null;
      if (!imported || typeof imported.paid !== 'object') throw new Error('arquivo não reconhecido');
      // aceita também o formato antigo { paid, selectedTurmas }
      const grades = imported.grades || {};
      const legacyLabels = !imported.grades && imported.selectedTurmas ? imported.selectedTurmas : null;
      if (!confirm('Substituir seus dados atuais pelos do backup?')) return;
      setState(s => ({ ...s, paid: imported.paid, grades, legacyLabels }));
      if (legacyLabels) { delete turmasCache.current['2026.2']; setSemId('2026.2'); }
      setToast({ msg: 'Backup importado.', type: 'ok' });
    } catch (e) {
      setToast({ msg: 'Não foi possível importar: ' + e.message, type: 'warn' });
    }
  }

  const nAprov = curriculo.filter(c => approvedSet.has(c.Codigo)).length;
  const ofertadas = useMemo(() => new Set(turmas.flatMap(t => [t.Codigo, t.originalCodigo].filter(Boolean))), [turmas]);
  const [viewTitle, viewSub] = VIEW_TITLES[view] || ['', ''];

  if (loadError) return (
    <div className="splash">
      <div className="splash-title">Não foi possível carregar os dados</div>
      <div className="splash-sub">
        {location.protocol === 'file:'
          ? 'O navegador bloqueia a leitura dos arquivos quando o index.html é aberto direto do disco. Rode um servidor local (ex.: python -m http.server) ou use a versão publicada.'
          : `Detalhe: ${loadError}`}
      </div>
    </div>
  );
  if (loading) return <div className="splash"><div className="splash-title">Carregando planejador...</div></div>;

  return (
    <>
      <Sidebar view={view} setView={setView} nc={curriculo.length} nt={turmas.length} nAprov={nAprov} semestre={semestre.id}
        mobileOpen={mobileMenuOpen} onMobileClose={() => setMobileMenuOpen(false)} />
      <div className="main">
        <header className="topbar">
          <div className="topbar-left">
            <button className="mobile-menu-btn" onClick={() => setMobileMenuOpen(true)} aria-label="Abrir menu">
              <span className="material-icons">menu</span>
            </button>
            <div style={{ minWidth: 0 }}>
              <div className="topbar-title">{viewTitle}</div>
              <div className="topbar-sub">{viewSub}</div>
            </div>
          </div>
          <div className="topbar-right">
            <span className="autosave" title="Seus dados são salvos automaticamente neste navegador">
              <span className="material-icons">cloud_done</span><span className="autosave-txt">Salvo</span>
            </span>
            <label className="sem-select">
              <span className="sem-select-label">Semestre</span>
              <select value={semId || ''} onChange={e => setSemId(e.target.value)}>
                {semestres.map(s => <option key={s.id} value={s.id}>{s.id}{s.previa ? ' (prévia)' : ''}</option>)}
              </select>
            </label>
          </div>
        </header>
        <main className="content">
          {semestre.aviso && view !== 'pagas' && (
            <div className="notice"><span className="material-icons">info</span><span>{semestre.aviso}</span></div>
          )}
          {view === 'inicio' && <Inicio curriculo={curriculo} paid={paid} turmas={turmas} statusOf={statusOf} selected={selected} semestre={semestre}
            onToggle={toggleTurma} onShowInfo={setInfo} onExport={exportBackup} onImport={importBackup} />}
          {view === 'pagas' && <DisciplinasPagas curriculo={curriculo} paid={paid} setPaid={setPaid} onShowInfo={setInfo} ofertadas={ofertadas} />}
          {view === 'ofertas' && <Ofertas turmas={turmas} statusOf={statusOf} onToggle={toggleTurma} onShowInfo={setInfo} semestre={semestre} />}
          {view === 'horario' && <Horario turmas={turmas} selected={selected} statusOf={statusOf} colorOf={colorOf} onToggle={toggleTurma}
            onClear={() => setGrade(() => [])} onShowInfo={setInfo} semestre={semestre} setToast={setToast} />}
        </main>
      </div>
      {toast && <Toast msg={toast.msg} type={toast.type} onDone={() => setToast(null)} />}
      {info && <InfoModal subject={info} curriculo={curriculo} approvedSet={approvedSet} onClose={() => setInfo(null)} />}
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
