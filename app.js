const { useState, useEffect, useMemo, useCallback, useRef } = React;

// ── Constants ─────────────────────────────────────────────────────────────────
const DAYS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX'];
const SLOTS = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21];
const DAY_LABELS = { SEG: 'Segunda', TER: 'Terça', QUA: 'Quarta', QUI: 'Quinta', SEX: 'Sexta' };

// Gerar labels de 1h automaticamente
const SLOT_LABELS = {};
SLOTS.forEach(s => {
  const hStr = String(s).padStart(2, '0');
  const hEnd = String(s + 1).padStart(2, '0');
  SLOT_LABELS[hStr] = `${hStr}:00–${hEnd}:00`;
});

const NIVEL_ORDER = ['1º', '2º', '3º', '4º', '5º', '6º', '7º', '8º', '9º', '10º', '-'];
const NIVEL_LABEL = { '-': 'Optativas' };

// ── Utilities ─────────────────────────────────────────────────────────────────
function slotKey(day, slot) { return `${day}${String(slot).padStart(2, '0')}`; }
function turmaLabel(t) { return `${t.Disciplina} (T${t.Turma})`; }

function checkPrereqs(prereqStr, approvedSet) {
  if (!prereqStr || !prereqStr.trim()) return true;
  let s = prereqStr.trim().replace(/G:/g, '');
  s = s.replace(/[A-Z]{2,4}\d{4}/g, c => approvedSet.has(c) ? 'true' : 'false');
  s = s.replace(/\bOU\b/g, '||').replace(/\bE\b/g, '&&');
  try { return new Function(`return (${s})`)(); } catch (e) { return true; }
}

// ── Export to Image ───────────────────────────────────────────────────────────
async function exportToImage(id, name) {
  const el = document.getElementById(id);
  if (!el) return;
  const canvas = await html2canvas(el, {
    backgroundColor: '#202124',
    scale: 2 // Melhor qualidade
  });
  const link = document.createElement('a');
  link.download = `grade_ufca_${name}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}

// ── CSV & PDF Parsing ─────────────────────────────────────────────────────────
async function fetchCSV(url) {
  const response = await fetch(url);
  const text = await response.text();
  return new Promise((resolve) => {
    Papa.parse(text, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => resolve(results.data)
    });
  });
}

async function fetchPDFText(urlOrFile) {
  const data = typeof urlOrFile === 'string'
    ? await fetch(urlOrFile).then(r => r.arrayBuffer())
    : await urlOrFile.arrayBuffer();

  const pdf = await pdfjsLib.getDocument({ data }).promise;
  let fullText = "";
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const pageText = textContent.items.map(item => item.str).join(' ');
    fullText += pageText + "\n";
  }
  return fullText;
}

// Heurística para extrair turmas do PDF do SIGAA (B5 Portrait)
function scrapPDFTurmas(text) {
  const turmas = [];
  const blocks = text.split(/(?=[A-Z]{2,4}\d{4}\s+-\s+)/); // Divide por código de disciplina

  blocks.forEach(block => {
    const headerMatch = block.match(/^([A-Z]{2,4}\d{4})\s+-\s+(.*?)(?=\s+\d{2}\s+|$)/);
    if (!headerMatch) return;

    const codigo = headerMatch[1];
    const disciplina = headerMatch[2].trim();

    // Encontrar turmas dentro do bloco
    const turmaParts = block.split(/(?=Turma:\s+\d{2})/);
    turmaParts.forEach(tp => {
      const tMatch = tp.match(/Turma:\s+(\d{2})/);
      if (!tMatch) return;

      const turma = tMatch[1];
      const docentes = (tp.match(/Docente\(s\):\s*(.*?)(?=\s+Horário:|$)/s) || ["", ""])[1].trim();
      const horarios = (tp.match(/Horário:\s*(.*?)(?=\s+Local:|$)/s) || ["", ""])[1].trim();
      const local = (tp.match(/Local:\s*(.*?)(?=\s+Matrículas|$)/s) || ["", ""])[1].trim();
      const ch = (tp.match(/CH:\s*(\d+)/) || ["", ""])[1];

      if (horarios) {
        turmas.push({
          Codigo: codigo,
          Disciplina: disciplina,
          Turma: turma,
          Docentes: docentes || 'A definir',
          Horarios: horarios,
          Local: local || 'A definir',
          CH: ch || '64'
        });
      }
    });
  });
  return turmas;
}

// Heurística para extrair currículo do PDF (B5 Portrait)
function scrapPDFCurriculo(text) {
  const items = [];
  // Procura padrões como "1º Semestre", "2º Semestre" etc ou códigos de disciplina
  const lines = text.split('\n');
  let currentNivel = "-";

  lines.forEach(line => {
    const nivelMatch = line.match(/(\d+)º\s+Semestre/i);
    if (nivelMatch) currentNivel = nivelMatch[1] + "º";

    // Match: CODIGO DISCIPLINA CH NATUREZA
    // Ex: ECI0002 ALGEBRA LINEAR 64 OBRIGATORIO
    const discMatch = line.match(/([A-Z]{2,4}\d{4})\s+(.*?)\s+(\d{2,3})\s+(OBRIGATORIO|OPTATIVO)/);
    if (discMatch) {
      items.push({
        Codigo: discMatch[1],
        Disciplina: discMatch[2].trim(),
        CH_Total: discMatch[3],
        Natureza: discMatch[4],
        Nivel: currentNivel,
        Pre_Requisitos: "", // Difícil extrair de linha única, mas as equivalências costumam estar próximas
        Equivalencias: ""
      });
    }
  });
  return items;
}

function parseHorario(horarioStr) {
  if (!horarioStr || horarioStr === 'A DEFINIR') return [];
  const slots = [];
  const parts = horarioStr.split('|').map(p => p.trim());
  parts.forEach(p => {
    const match = p.match(/^([A-Z]{3})\s+(\d{2}):\d{2}-(\d{2}):\d{2}$/);
    if (match) {
      const [_, day, startH, endH] = match;
      const h1 = parseInt(startH);
      const h2 = parseInt(endH);
      for (let h = h1; h < h2; h += 1) {
        if (h >= SLOTS[0] && h <= SLOTS[SLOTS.length - 1]) {
          slots.push(`${day}${String(h).padStart(2, '0')}`);
        }
      }
    }
  });
  return slots;
}

// ── iCal Export ───────────────────────────────────────────────────────────────
function exportToIcal(selectedLabels, turmas) {
  const SEMESTER_START = "20260811"; // 11/08/2026
  const SEMESTER_END = "20261220"; // 20/12/2026
  const DAY_MAP = { SEG: 'MO', TER: 'TU', QUA: 'WE', QUI: 'TH', SEX: 'FR' };
  let ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//UFCA//Academic Planner//PT',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH'
  ];
  selectedLabels.forEach(lbl => {
    const t = turmas.find(curr => `${curr.Disciplina} (T${curr.Turma})` === lbl);
    if (!t) return;
    const parts = t.Horarios.split('|').map(s => s.trim());
    parts.forEach(part => {
      const match = part.match(/^([A-Z]{3})\s+(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
      if (!match) return;
      const [_, day, h1, m1, h2, m2] = match;
      const byDay = DAY_MAP[day];
      ics.push('BEGIN:VEVENT');
      ics.push(`SUMMARY:${t.Disciplina} (T${t.Turma})`);
      ics.push(`LOCATION:${t.Local || 'A definir'}`);
      ics.push(`DESCRIPTION:Código: ${t.Codigo}\\nDocente: ${t.Docentes || 'Não informado'}`);
      ics.push(`DTSTART;TZID=America/Fortaleza:${SEMESTER_START}T${h1}${m1}00`);
      ics.push(`DTEND;TZID=America/Fortaleza:${SEMESTER_START}T${h2}${m2}00`);
      ics.push(`RRULE:FREQ=WEEKLY;BYDAY=${byDay};UNTIL=${SEMESTER_END}T235959Z`);
      ics.push('END:VEVENT');
    });
  });
  ics.push('END:VCALENDAR');
  const blob = new Blob([ics.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', 'horario_ufca_2026_2.ics');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ── Toast ─────────────────────────────────────────────────────────────────────
function Toast({ msg, type, onDone }) {
  useEffect(() => {
    const t = setTimeout(onDone, type === 'warn' ? 4500 : 2600);
    return () => clearTimeout(t);
  }, []);
  return <div className={`toast${type === 'warn' ? ' toast-warn' : ''}`}>{msg}</div>;
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
const NAV = [
  { id: 'inicio', label: 'Início' },
  { id: 'pagas', label: 'Disciplinas Pagas' },
  { id: 'horario', label: 'Horário' },
];

function Sidebar({ view, setView, nc, nt, nAprov, mobileOpen, onMobileClose }) {
  return (
    <>
      {mobileOpen && <div className="mobile-overlay active" onClick={onMobileClose} />}
      <div className={`sidebar${mobileOpen ? ' mobile-open' : ''}`}>
        <div className="sidebar-logo">
          <div className="sidebar-logo-title">Planejador UFCA</div>
          <div className="sidebar-logo-sub">Engenharia Civil</div>
        </div>
        <div className="sidebar-section">
          <div className="sidebar-section-label">Menu</div>
          {NAV.map(n => (
            <div key={n.id}
              className={`sidebar-item${view === n.id ? ' active' : ''}${n.mobileHidden ? ' tt-desktop-only' : ''}`}
              onClick={() => { setView(n.id); onMobileClose(); }}>
              {n.label}
            </div>
          ))}
        </div>
        <div className="sidebar-bottom">
          <div className="sidebar-stat">
            <strong>{nAprov}</strong> de <strong>{nc}</strong> aprovadas<br />
            <strong>{nt}</strong> turmas em 2026.2
          </div>
        </div>
      </div>
    </>
  );
}

// ── Início ────────────────────────────────────────────────────────────────────
function Inicio({ curriculo, turmas, paid, selectedTurmas, setView }) {
  const aprov = Object.values(paid).filter(v => v === 'APROVADO').length;
  const totalCHObrig = curriculo.filter(c => c.Natureza === 'OBRIGATORIO').reduce((s, c) => s + (+c.CH_Total || 0), 0);
  const currentCHObrig = curriculo.filter(c => c.Natureza === 'OBRIGATORIO' && paid[c.Codigo] === 'APROVADO').reduce((s, c) => s + (+c.CH_Total || 0), 0);
  const currentCHOpta = curriculo.filter(c => c.Natureza !== 'OBRIGATORIO' && paid[c.Codigo] === 'APROVADO').reduce((s, c) => s + (+c.CH_Total || 0), 0);
  const targetCHOpta = 256;

  return (
    <div className="gap-12">
      <div className="stats-grid">
        {[
          { label: 'Aprovadas', value: aprov, sub: `de ${curriculo.length} disciplinas` },
          { label: 'CH Obrigatória', value: `${currentCHObrig}h`, sub: `de ${totalCHObrig}h total` },
          { label: 'CH Optativa', value: `${currentCHOpta}h`, sub: `alvo: ${targetCHOpta}h` },
          { label: 'Na Grade', value: selectedTurmas.length, sub: 'disciplinas selecionadas' },
        ].map(s => (
          <div className="stat-card" key={s.label}>
            <div className="stat-label">{s.label}</div>
            <div className="stat-value">{s.value}</div>
            <div className="stat-sub">{s.sub}</div>
          </div>
        ))}
      </div>

      {/* Quick Nav (Mobile Only) */}
      <div className="tt-mobile">
        <div className="stats-grid" style={{ marginTop: '4px' }}>
          {[
            { id: 'pagas', label: 'Checklist Curricular', icon: 'task_alt', color: '#8AB4F8', sub: 'Marque o que já pagou' },
            { id: 'horario', label: 'Planejar Horário', icon: 'calendar_month', color: '#81C995', sub: 'Monte sua nova grade' },
          ].map(n => (
            <div key={n.id} className="stat-card" style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', padding: '20px' }} onClick={() => setView(n.id)}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
                <div className="material-icons" style={{ fontSize: '28px', color: n.color }}>{n.icon}</div>
                <div style={{ fontWeight: 700, fontSize: '15px' }}>{n.label}</div>
              </div>
              <div style={{ fontSize: '12px', color: 'var(--text2)' }}>{n.sub}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="card" style={{ background: 'linear-gradient(145deg, var(--card), #323336)' }}>
        <div className="card-header"><div className="card-title">Resumo do Curso</div></div>
        <div className="card-body gap-12" style={{ padding: '20px' }}>
          <div className="gap-12">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px' }}>
              <span style={{ fontWeight: 600 }}>Horas Obrigatórias</span>
              <span style={{ color: 'var(--text2)' }}>{Math.round(currentCHObrig / totalCHObrig * 100)}% concluído</span>
            </div>
            <div style={{ height: '8px', background: 'var(--border)', borderRadius: '4px', overflow: 'hidden' }}>
              <div style={{ width: `${(currentCHObrig / totalCHObrig) * 100}%`, height: '100%', background: 'var(--blue)', transition: 'width .5s' }} />
            </div>
          </div>
          <div className="gap-12" style={{ marginTop: '4px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px' }}>
              <span style={{ fontWeight: 600 }}>Horas Optativas</span>
              <span style={{ color: 'var(--text2)' }}>{currentCHOpta}h / 256h</span>
            </div>
            <div style={{ height: '8px', background: 'var(--border)', borderRadius: '4px', overflow: 'hidden' }}>
              <div style={{ width: `${Math.min((currentCHOpta / 256) * 100, 100)}%`, height: '100%', background: 'var(--teal)', transition: 'width .5s' }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Disciplinas Pagas ─────────────────────────────────────────────────────────
function DisciplinasPagas({ curriculo, paid, setPaid, setDirty, setToast, onShowPrereqs }) {

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('todos');
  const [openSections, setOpenSections] = useState(() => new Set());

  const aprov = Object.values(paid).filter(v => v === 'APROVADO').length;
  const totalCHObrig = curriculo.filter(c => c.Natureza === 'OBRIGATORIO').reduce((s, c) => s + (+c.CH_Total || 0), 0);
  const currentCHObrig = curriculo.filter(c => c.Natureza === 'OBRIGATORIO' && paid[c.Codigo] === 'APROVADO').reduce((s, c) => s + (+c.CH_Total || 0), 0);

  const currentCHOpta = curriculo.filter(c => c.Natureza !== 'OBRIGATORIO' && paid[c.Codigo] === 'APROVADO').reduce((s, c) => s + (+c.CH_Total || 0), 0);
  const targetCHOpta = 256;

  function toggleSemester(nivel, mark) {
    const rows = curriculo.filter(c => c.Nivel === nivel);
    const newPaid = { ...paid };
    rows.forEach(c => {
      if (mark) newPaid[c.Codigo] = 'APROVADO';
      else delete newPaid[c.Codigo];
    });
    setPaid(newPaid);
    setDirty(true);
  }

  function toggleSection(nivel) {
    setOpenSections(prev => {
      const next = new Set(prev);
      if (next.has(nivel)) next.delete(nivel); else next.add(nivel);
      return next;
    });
  }

  const grouped = useMemo(() => {
    const filtered = curriculo.filter(c => {
      const matchSearch = !search ||
        c.Disciplina.toLowerCase().includes(search.toLowerCase()) ||
        c.Codigo.toLowerCase().includes(search.toLowerCase());
      const status = paid[c.Codigo] || '';
      if (filter === 'aprovado') return matchSearch && status === 'APROVADO';
      if (filter === 'pendente') return matchSearch && status !== 'APROVADO';
      if (filter === 'obrig') return matchSearch && c.Natureza === 'OBRIGATORIO';
      return matchSearch;
    });
    const groups = {};
    NIVEL_ORDER.forEach(n => { groups[n] = []; });
    filtered.forEach(c => {
      const n = c.Nivel || '-';
      if (!groups[n]) groups[n] = [];
      groups[n].push(c);
    });
    return groups;
  }, [curriculo, paid, search, filter]);

  return (
    <div className="gap-12">
      <div className="card" style={{ background: 'linear-gradient(145deg, var(--card), #323336)' }}>
        <div className="card-header"><div className="card-title">Situação da Carga Horária</div></div>
        <div className="card-body gap-12" style={{ padding: '20px' }}>
          <div className="gap-12">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px' }}>
              <span style={{ fontWeight: 600 }}>Obrigatórias ({totalCHObrig}h no currículo)</span>
              <span style={{ color: 'var(--text2)' }}>{currentCHObrig}h integralizadas</span>
            </div>
            <div style={{ height: '8px', background: 'var(--border)', borderRadius: '4px', overflow: 'hidden' }}>
              <div style={{ width: `${(currentCHObrig / totalCHObrig) * 100}%`, height: '100%', background: 'var(--blue)', transition: 'width .5s' }} />
            </div>
          </div>
          <div className="gap-12" style={{ marginTop: '8px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px' }}>
              <span style={{ fontWeight: 600 }}>Optativas (Exigido: 256h)</span>
              <span style={{ color: 'var(--text2)' }}>{currentCHOpta}h / 256h</span>
            </div>
            <div style={{ height: '8px', background: 'var(--border)', borderRadius: '4px', overflow: 'hidden' }}>
              <div style={{ width: `${Math.min((currentCHOpta / 256) * 100, 100)}%`, height: '100%', background: 'var(--teal)', transition: 'width .5s' }} />
            </div>
            {currentCHOpta >= 256 && <div style={{ fontSize: '10px', color: 'var(--green)', fontWeight: 600 }}>✓ Carga horária optativa concluída!</div>}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div><div className="card-title">Todas as Disciplinas</div><div className="card-sub">Clique nos botões para registrar o status · Agrupadas por semestre</div></div>
        </div>
        <div className="card-body" style={{ paddingBottom: 0 }}>
          <div className="filter-row">
            <input id="search-disciplinas" className="filter-input" placeholder="Buscar disciplina ou código..."
              value={search} onChange={e => setSearch(e.target.value)} />
            {[['todos', 'Todos'], ['aprovado', 'Aprovadas'], ['pendente', 'Pendentes'], ['obrig', 'Obrigatórias']].map(([v, l]) => (
              <button key={v} id={`filter-${v}`} className={`btn ${filter === v ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setFilter(v)}>{l}</button>
            ))}
          </div>
        </div>

        <div>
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
                    <div style={{ display: 'flex', gap: '8px', marginRight: '12px' }}>
                      <button className="btn btn-ghost" style={{ padding: '2px 8px', fontSize: '10px' }}
                        onClick={(e) => { e.stopPropagation(); toggleSemester(nivel, true); }}>
                        Marcar Tudo
                      </button>
                      <button className="btn btn-ghost" style={{ padding: '2px 8px', fontSize: '10px' }}
                        onClick={(e) => { e.stopPropagation(); toggleSemester(nivel, false); }}>
                        Limpar
                      </button>
                    </div>
                    <span className="accord-progress">{aprovNivel}/{rows.length} concluídas</span>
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
                          <th style={{ width: 150, textAlign: 'right' }}>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(c => {
                          const status = paid[c.Codigo] || '';
                          return (
                            <tr key={c.Codigo} className={c.Natureza === 'OBRIGATORIO' ? 'obrig' : 'opta'}>
                              <td><span style={{ fontFamily: 'JetBrains Mono,monospace', fontSize: 11, color: 'var(--text2)' }}>{c.Codigo}</span></td>
                              <td
                                style={{
                                  fontWeight: status === 'APROVADO' ? 600 : 400,
                                  color: status === 'APROVADO' ? 'var(--green)' : 'var(--text)',
                                  cursor: 'pointer'
                                }}
                                title="Clique para ver detalhes e pré-requisitos"
                                onClick={() => {
                                  onShowPrereqs(c);
                                }}
                              >
                                {c.Disciplina}
                              </td>


                              <td><span className={`badge ${c.Natureza === 'OBRIGATORIO' ? 'badge-blue' : 'badge-teal'}`}>{c.Natureza === 'OBRIGATORIO' ? 'Obrig.' : 'Optativa'}</span></td>
                              <td style={{ textAlign: 'center', fontFamily: 'JetBrains Mono,monospace', fontSize: 12 }}>{c.CH_Total}</td>
                              <td style={{ textAlign: 'right' }}>
                                <button
                                  className={status === 'APROVADO' ? 'btn-paid-on' : 'btn-paid-off'}
                                  onClick={() => {
                                    const newPaid = { ...paid };
                                    if (status === 'APROVADO') delete newPaid[c.Codigo];
                                    else newPaid[c.Codigo] = 'APROVADO';
                                    setPaid(newPaid);
                                    setDirty(true);
                                  }}
                                >
                                  {status === 'APROVADO' ? 'Concluído' : 'Pendente'}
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
      </div>
    </div>
  );
}

// ── Prerequisites Modal ──────────────────────────────────────────────────────
function PrereqModal({ subject, curriculo, onClose }) {
  if (!subject) return null;

  const resolveName = (code) => {
    const found = curriculo.find(c => c.Codigo === code);
    return found ? found.Disciplina : `Código: ${code}`;
  };

  const parsePrereqs = (str) => {
    if (!str || !str.trim()) return [];
    let clean = str.replace(/G:/g, '').trim();

    // Separa as opções principais (OU)
    // Heurística simples: divide por OU fora de parênteses
    const options = clean.split(/\bOU\b/).map(o => o.trim());

    return options.map(opt => {
      // Dentro de cada opção, separa os requisitos (E)
      const requirements = opt.match(/[A-Z]{2,4}\d{4}/g) || [];
      return requirements.map(code => ({
        code,
        name: resolveName(code),
      }));
    });
  };

  const options = parsePrereqs(subject.Pre_Requisitos);

  return (
    <div className="modal-overlay" onClick={e => e.target.className === 'modal-overlay' && onClose()}>
      <div className="modal" style={{ width: 420 }}>
        <div className="modal-header">
          <div>
            <div className="modal-title">Pré-requisitos</div>
            <div className="modal-slot">{subject.Disciplina} ({subject.Codigo})</div>
          </div>
          <button className="modal-close" onClick={onClose}>&times;</button>
        </div>
        <div className="modal-body" style={{ padding: '20px' }}>
          {options.length === 0 ? (
            <div className="modal-empty">Esta disciplina não possui pré-requisitos.</div>
          ) : (
            <div className="gap-12">
              <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 5 }}>Para cursar esta disciplina, você precisa de:</div>
              {options.map((opt, i) => (
                <div key={i}>
                  {i > 0 && <div style={{ textAlign: 'center', margin: '10px 0', fontSize: 10, fontWeight: 700, color: 'var(--amber)' }}>—— OU ——</div>}
                  <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 8, padding: 12, border: '1px solid var(--border)' }}>
                    {opt.map((req, j) => (
                      <div key={req.code} style={{ marginBottom: j === opt.length - 1 ? 0 : 8, display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--blue)' }}></div>
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--blue-l)' }}>{req.name}</div>
                          <div className="badge-navy" style={{ fontSize: 9, padding: '1px 5px', borderRadius: 4, display: 'inline-block', marginTop: 2 }}>{req.code}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Cell Picker Modal ─────────────────────────────────────────────────────────
function CellPickerModal({ day, slot, availableTurmas, selectedLabels, onSelect, onRemove, onClose, setToast, onShowPrereqs }) {

  const [search, setSearch] = useState('');
  const dayLabel = DAY_LABELS[day];
  const slotLabel = SLOT_LABELS[String(slot).padStart(2, '0')];

  const filtered = availableTurmas.filter(t =>
    !search || t.Disciplina.toLowerCase().includes(search.toLowerCase()) ||
    t.Codigo.toLowerCase().includes(search.toLowerCase())
  );

  const currentInSlot = selectedLabels.filter(lbl =>
    availableTurmas.some(t => turmaLabel(t) === lbl)
  );

  return (
    <div className="modal-overlay" onClick={e => e.target.className === 'modal-overlay' && onClose()}>
      <div className="modal">
        <div className="modal-header">
          <div>
            <div className="modal-title">{dayLabel} · {slotLabel}</div>
            <div className="modal-slot">{filtered.length} disciplina{filtered.length !== 1 ? 's' : ''} disponível{filtered.length !== 1 ? 'is' : ''}</div>
          </div>
          <button className="modal-close" onClick={onClose}>&times;</button>
        </div>
        <div className="modal-body">
          {currentInSlot.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--teal)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 6 }}>Selecionadas neste horário</div>
              {currentInSlot.map(lbl => (
                <div key={lbl} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--green-l)', borderRadius: 6, padding: '8px 12px', marginBottom: 4 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--green)' }}>{lbl}</span>
                  <button className="btn-remove" onClick={() => onRemove(lbl)}>Remover</button>
                </div>
              ))}
              <div className="divider" />
            </div>
          )}
          <input id="modal-search-input" className="modal-search" placeholder="Buscar disciplina..."
            value={search} onChange={e => setSearch(e.target.value)} autoFocus />
          {filtered.length === 0 ? (
            <div className="modal-empty">Nenhuma disciplina disponível para este horário.<br />Verifique seus pré-requisitos em "Disciplinas Pagas".</div>
          ) : (
            filtered.map(t => {
              const label = turmaLabel(t);
              const isSelected = selectedLabels.includes(label);
              return (
                <div className="modal-item" key={label}>
                  <div>
                    <div className="modal-item-name"
                      style={{ cursor: 'pointer' }}
                      title="Clique para ver pré-requisitos"
                      onClick={(e) => {
                        e.stopPropagation();
                        onShowPrereqs(t);
                      }}
                    >
                      {t.Disciplina}
                    </div>



                    <div className="modal-item-meta">
                      {t.Codigo} · Turma {t.Turma} · {t.CH}h · {t.Nivel || '-'}<br />
                      {t.Docentes && <span>Docente: {t.Docentes}</span>}
                      {t.Local && <span> · Local: {t.Local}</span>}<br />
                      <span style={{ color: 'var(--text3)' }}>{t.Horarios}</span>
                    </div>
                  </div>
                  <div className="modal-item-right">
                    <span className={`badge ${t.Natureza === 'OBRIGATORIO' ? 'badge-blue' : 'badge-teal'}`}>
                      {t.Natureza === 'OBRIGATORIO' ? 'Obrig.' : 'Optativa'}
                    </span>
                    {t.isEquivalent && <span className="badge badge-gold" title={`Equivalente a ${t.equivalentOf}`}>Equiv.</span>}

                    {isSelected
                      ? <button className="btn-remove" onClick={() => onRemove(label)}>Remover</button>
                      : <button className="btn-sel" onClick={() => onSelect(label)}>Selecionar</button>
                    }
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

// ── Mobile Day-View Timetable ─────────────────────────────────────────────────
function TimetableMobile({ cellMap, availableForSlot, turmas, onCellClick }) {
  const [activeDay, setActiveDay] = useState(DAYS[0]);
  return (
    <div className="tt-mobile">
      <div className="tt-mobile-tabs">
        {DAYS.map(d => (
          <button key={d} id={`day-tab-${d}`}
            className={`tt-mobile-tab ${activeDay === d ? 'active' : ''}`}
            onClick={() => setActiveDay(d)}>
            {DAY_LABELS[d].slice(0, 3)}
          </button>
        ))}
      </div>
      <div>
        {SLOTS.map(s => {
          const sk = slotKey(activeDay, s);
          const labels = cellMap[sk] || [];
          const avail = availableForSlot(activeDay, s);
          const cls = labels.length > 1 ? 'conflict' : labels.length > 0 ? 'filled' : 'empty';
          return (
            <div key={s} className={`tt-mobile-slot ${cls}`} onClick={() => onCellClick(activeDay, s)}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                <div className="tt-mobile-time">{SLOT_LABELS[String(s).padStart(2, '0')]}</div>
                {cls === 'filled' && <span className="badge badge-blue" style={{ fontSize: '8px' }}>OCUPADO</span>}
                {cls === 'conflict' && <span className="badge badge-red" style={{ fontSize: '8px' }}>CONFLITO</span>}
              </div>
              {labels.length > 0
                ? labels.map((lbl, i) => {
                  const t = turmas.find(t => turmaLabel(t) === lbl);
                  return (
                    <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                      <div className="tt-mobile-disc">{t?.Disciplina || lbl}</div>
                      <div style={{ fontSize: '10px', color: 'var(--text3)' }}>{t ? `Turma ${t.Turma} · ${t.Local || '—'}` : ''}</div>
                    </div>
                  );
                })
                : <div className="tt-mobile-empty">
                  {avail.length > 0 ? `+ ${avail.length} turmas disponíveis` : 'Sem aulas neste período'}
                </div>
              }
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Horário 2026.2 ────────────────────────────────────────────────────────────
function Horario2026({ turmas, curriculo, paid, selectedTurmas, setSelectedTurmas, setDirty, setToast, onShowPrereqs }) {


  const [activeCell, setActiveCell] = useState(null);

  const approvedSet = useMemo(() =>
    new Set(Object.entries(paid).filter(([, v]) => v === 'APROVADO').map(([k]) => k)), [paid]);

  const slotMap = useMemo(() => {
    const m = {};
    DAYS.forEach(d => SLOTS.forEach(s => { m[slotKey(d, s)] = []; }));
    turmas.forEach(t => t.slots.forEach(sk => m[sk]?.push(t)));
    return m;
  }, [turmas]);

  const availableSet = useMemo(() =>
    new Set(turmas.filter(t => {
      if (paid[t.Codigo] === 'APROVADO') return false;
      return checkPrereqs(t.Pre_Requisitos, approvedSet);
    }).map(turmaLabel)),
    [turmas, paid, approvedSet]);

  function availableForSlot(day, slot) {
    const sk = slotKey(day, slot);
    return (slotMap[sk] || []).filter(t => availableSet.has(turmaLabel(t)));
  }

  const cellMap = useMemo(() => {
    const m = {};
    DAYS.forEach(d => SLOTS.forEach(s => { m[slotKey(d, s)] = []; }));
    selectedTurmas.forEach(lbl => {
      const t = turmas.find(t => turmaLabel(t) === lbl);
      if (t) t.slots.forEach(sk => { if (m[sk]) m[sk].push(lbl); });
    });
    return m;
  }, [selectedTurmas, turmas]);

  function handleSelect(label) {
    setSelectedTurmas(prev => prev.includes(label) ? prev : [...prev, label]);
    setDirty(true); setActiveCell(null);
  }
  function handleRemove(label) {
    setSelectedTurmas(prev => prev.filter(l => l !== label));
    setDirty(true);
  }

  const conflicts = useMemo(() => {
    const c = new Set();
    Object.entries(cellMap).forEach(([, lbls]) => { if (lbls.length > 1) lbls.forEach(l => c.add(l)); });
    return c;
  }, [cellMap]);

  const totalCH = selectedTurmas.reduce((s, lbl) => {
    const t = turmas.find(t => turmaLabel(t) === lbl);
    return s + (t ? (+t.CH || 0) : 0);
  }, 0);

  function buildTooltip(labels) {
    return labels.map(lbl => {
      const t = turmas.find(t => turmaLabel(t) === lbl);
      if (!t) return lbl;
      return [t.Disciplina, `Prof: ${t.Docentes || '—'}`, `Local: ${t.Local || '—'}`].join('\n');
    }).join('\n─────\n');
  }

  return (
    <div className="gap-12">
      {conflicts.size > 0 && (
        <div className="conflict-warn">Atenção: Conflito de horário detectado: {[...conflicts].join(', ')}</div>
      )}

      <div className="card">
        <div className="card-header">
          <div>
            <div className="card-title">Grade Horária</div>
            <div className="card-sub">Clique em uma célula para ver turmas disponíveis filtradas por pré-requisito</div>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            {selectedTurmas.length > 0 && (
              <div style={{ display: 'flex', gap: '8px' }}>
                <button className="btn btn-ghost" onClick={() => exportToImage('timetable-img', '2026_2')} style={{ padding: '7px 12px' }}>
                  Baixar Imagem
                </button>
                <button className="btn btn-ghost" onClick={() => exportToIcal(selectedTurmas, turmas)} style={{ padding: '7px 12px' }}>
                  Exportar .ics
                </button>
              </div>
            )}
            <span className="badge badge-navy">{selectedTurmas.length} selecionadas</span>
            <span className="badge badge-teal">{totalCH}h total</span>
          </div>
        </div>
        <div className="card-body" style={{ padding: 16 }}>
          {/* Desktop grid */}
          <div className="timetable-wrap" id="timetable-img">
            <table className="timetable">
              <thead>
                <tr>
                  <th>Horário</th>
                  {DAYS.map(d => <th key={d}>{DAY_LABELS[d]}</th>)}
                </tr>
              </thead>
              <tbody>
                {SLOTS.map(s => (
                  <tr key={s}>
                    <td className="slot-label">{SLOT_LABELS[String(s).padStart(2, '0')]}</td>
                    {DAYS.map(d => {
                      const sk = slotKey(d, s);
                      const labels = cellMap[sk] || [];
                      const isEmpty = labels.length === 0;
                      const isConflict = labels.length > 1;
                      const avail = availableForSlot(d, s);
                      return (
                        <td key={d}
                          id={`cell-${d}-${s}`}
                          className={`${isConflict ? 'conflict' : isEmpty ? 'empty' : 'filled'}`}
                          title={!isEmpty ? buildTooltip(labels) : avail.length > 0 ? `${avail.length} disciplina(s) disponível(is)` : ''}
                          onClick={() => setActiveCell({ day: d, slot: s })}>
                          {isEmpty ? (
                            <div className="cell-add"
                              style={{
                                opacity: avail.length > 0 ? 1 : .25,
                                color: avail.length > 0 ? 'var(--blue-l)' : 'var(--border)'
                              }}>
                              {avail.length > 0 ? '+' : '–'}
                            </div>
                          ) : (
                            <div className="cell-content">
                              {isConflict && <div className="cell-conflict-badge">⚠ CONFLITO</div>}
                              {labels.map((lbl, i) => {
                                const t = turmas.find(t => turmaLabel(t) === lbl);
                                return (
                                  <div key={i}>
                                    <div className="cell-disc-name" style={{ marginBottom: '1px', display: 'flex', alignItems: 'center', gap: '3px' }}>
                                      {t?.Disciplina || lbl}
                                      {t?.isEquivalent && <span className="badge-gold" style={{ fontSize: '7px', padding: '0px 2px', borderRadius: '2px' }} title={`Equivalente a ${t.equivalentOf}`}>EQ</span>}
                                    </div>

                                    <div className="cell-turma">
                                      <span style={{ opacity: 0.7 }}>T{t?.Turma}</span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile day-view */}
          <TimetableMobile
            cellMap={cellMap}
            availableForSlot={availableForSlot}
            turmas={turmas}
            onCellClick={(d, s) => setActiveCell({ day: d, slot: s })}
          />
        </div>
      </div>

      {selectedTurmas.length > 0 && (
        <div className="selected-panel">
          <div className="selected-panel-title">Disciplinas selecionadas</div>
          <div className="chip-list">
            {selectedTurmas.map(lbl => {
              const t = turmas.find(t => turmaLabel(t) === lbl);
              return (
                <div key={lbl} className={`chip ${t?.Natureza === 'OBRIGATORIO' ? 'obrig' : 'opta'}`}>
                  <span>{lbl}</span>
                  <button className="chip-rm" onClick={() => handleRemove(lbl)}>&times;</button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activeCell && (
        <CellPickerModal
          day={activeCell.day}
          slot={activeCell.slot}
          availableTurmas={availableForSlot(activeCell.day, activeCell.slot)}
          selectedLabels={selectedTurmas}
          onSelect={handleSelect}
          onRemove={lbl => { handleRemove(lbl); }}
          onClose={() => setActiveCell(null)}
          setToast={setToast}
          onShowPrereqs={onShowPrereqs}
        />


      )}
    </div>
  );
}



// ── App ───────────────────────────────────────────────────────────────────────
const VIEW_TITLES = {
  inicio: ['Início', 'Bem-vindo ao Planejador Acadêmico UFCA'],
  pagas: ['Disciplinas Pagas', 'Registre suas aprovações para habilitar a verificação de pré-requisitos'],
  horario: ['Horário', 'Grade filtrada por pré-requisitos e disponibilidade'],
};

function App() {
  const [view, setView] = useState('inicio');
  const [curriculo, setCurriculo] = useState([]);
  const [turmas, setTurmas] = useState([]);
  const [paid, setPaid] = useState({});
  const [selectedTurmas, setSelectedTurmas] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const [loading, setLoading] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activePrereq, setActivePrereq] = useState(null);

  useEffect(() => {
    const handleHash = () => {
      const h = window.location.hash.replace('#', '') || 'inicio';
      if (NAV.some(n => n.id === h)) setView(h);
    };
    window.addEventListener('hashchange', handleHash);
    handleHash();
    return () => window.removeEventListener('hashchange', handleHash);
  }, []);

  const setViewWithHash = (v) => {
    window.location.hash = v;
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
  }, []);

  async function loadAll() {
    try {
      // 1. Carregar currículo (Sempre CSV para velocidade)
      const curr = await fetchCSV('./data/estrutura_curricular.csv');

      // 2. Carregar turmas (localStorage > CSV)
      let turmasRaw;
      const custom = localStorage.getItem('ufca_turmas_customizadas');
      if (custom) {
        turmasRaw = JSON.parse(custom);
      } else {
        turmasRaw = await fetchCSV('./data/turmas_2026_2.csv');
      }

      // 3. Processar e enriquecer turmas (Equivalências como informação visual)
      const currMap = {};
      const equivalentTo = {}; // Mapeia código equivalente -> info da original obrigatória
      curr.forEach(c => {
        currMap[c.Codigo] = c;
        if (c.Natureza === 'OBRIGATORIO' && c.Equivalencias) {
          const codes = c.Equivalencias.match(/[A-Z]{2,4}\d{4}/g) || [];
          codes.forEach(code => {
            if (!equivalentTo[code]) {
              equivalentTo[code] = {
                originalCodigo: c.Codigo,
                originalDisciplina: c.Disciplina,
                Nivel: c.Nivel,
                Pre_Requisitos: c.Pre_Requisitos
              };
            }
          });
        }
      });

      const processedTurmas = turmasRaw.map(t => {
        const info = currMap[t.Codigo] || {};
        let isEquivalent = false;
        let equivalentOf = null;
        let prereqs = info.Pre_Requisitos || '';
        let nivel = info.Nivel || '-';
        let natureza = info.Natureza || 'OPTATIVO';

        // Verificar equivalências: se a turma NÃO é obrigatória diretamente,
        // mas é equivalente a uma obrigatória, marcamos visualmente
        if (natureza !== 'OBRIGATORIO') {
          const equivInfo = equivalentTo[t.Codigo];
          if (equivInfo) {
            isEquivalent = true;
            equivalentOf = equivInfo.originalDisciplina;
            // Usar pré-requisitos da disciplina original para filtragem
            if (!prereqs) prereqs = equivInfo.Pre_Requisitos || '';
            if (nivel === '-') nivel = equivInfo.Nivel || '-';
            // Manter natureza original (OPTATIVO) - equivalência é só informação visual
          }
        }

        return {
          ...t,
          // Normalizar chaves para o frontend
          Disciplina: t.Disciplina,
          Codigo: t.Codigo,
          Turma: t.Turma,
          Docentes: t['Docente(s)'] || t.Docentes,
          CH: t['CH (h)'] || t.CH,
          Horarios: t['Dias/Horarios'] || t.Horarios,
          Local: t.Local,
          // Dados do currículo
          Natureza: natureza,
          Nivel: nivel,
          Pre_Requisitos: prereqs,
          CH_Total: info.CH_Total || t['CH (h)'] || t.CH,
          // Flag de equivalência (informação visual apenas)
          isEquivalent,
          equivalentOf,
          // Gerar slots
          slots: parseHorario(t['Dias/Horarios'] || t.Horarios)
        };
      });


      // 4. Carregar estado do localStorage
      const savedState = localStorage.getItem('ufca_planner_state');
      const state = savedState ? JSON.parse(savedState) : { paid: {}, selectedTurmas: [] };

      setCurriculo(curr);
      setTurmas(processedTurmas);
      setPaid(state.paid || {});
      setSelectedTurmas(state.selectedTurmas || []);
    } catch (e) {
      setToast({ msg: 'Erro ao carregar dados: ' + e.message, type: 'error' });
      console.error(e);
    } finally { setLoading(false); }
  }

  useEffect(() => { loadAll(); }, []);

  async function save() {
    setSaving(true);
    try {
      const stateToSave = { paid, selectedTurmas, plans: {} };
      localStorage.setItem('ufca_planner_state', JSON.stringify(stateToSave));
      setDirty(false);
      setToast({ msg: 'Salvo com sucesso no seu navegador!', type: 'ok' });
    } catch (e) {
      setToast({ msg: 'Erro ao salvar: ' + e.message, type: 'error' });
    } finally { setSaving(false); }
  }

  const nAprov = Object.values(paid).filter(v => v === 'APROVADO').length;
  const [viewTitle, viewSub] = VIEW_TITLES[view] || ['', ''];

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', flexDirection: 'column', gap: 12, color: 'var(--blue-l)', fontFamily: 'Sora,sans-serif' }}>
      <div style={{ fontWeight: 600, fontSize: 15 }}>Carregando planejador...</div>
    </div>
  );

  return (
    <>
      <Sidebar
        view={view} setView={setViewWithHash}
        nc={curriculo.length} nt={turmas.length} nAprov={nAprov}
        mobileOpen={mobileMenuOpen} onMobileClose={() => setMobileMenuOpen(false)}
      />
      <div className="main">
        <div className="topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {view !== 'inicio' ? (
              <button className="mobile-menu-btn" onClick={() => setViewWithHash('inicio')} title="Voltar para o Início">←</button>
            ) : null}
            <div>
              <div className="topbar-title">{viewTitle}</div>
              <div className="topbar-sub">{viewSub}</div>
            </div>
          </div>
          <button id="save-btn" className="topbar-save" onClick={save} disabled={saving}>
            {saving ? 'Salvando...' : 'Salvar'}
          </button>
        </div>
        <div className="content">
          {view === 'inicio' && <Inicio curriculo={curriculo} turmas={turmas} paid={paid} selectedTurmas={selectedTurmas} setView={setViewWithHash} />}
          {view === 'pagas' && <DisciplinasPagas curriculo={curriculo} paid={paid} setPaid={setPaid} setDirty={setDirty} setToast={setToast} onShowPrereqs={setActivePrereq} />}
          {view === 'horario' && <Horario2026 turmas={turmas} curriculo={curriculo} paid={paid} selectedTurmas={selectedTurmas} setSelectedTurmas={setSelectedTurmas} setDirty={setDirty} setToast={setToast} onShowPrereqs={setActivePrereq} />}
        </div>
      </div>
      {toast && <Toast msg={toast.msg} type={toast.type} onDone={() => setToast(null)} />}
      {activePrereq && (
        <PrereqModal
          subject={activePrereq}
          curriculo={curriculo}
          onClose={() => setActivePrereq(null)}
        />
      )}
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
