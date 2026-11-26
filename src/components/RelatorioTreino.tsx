// =============================================================================
// RelatorioTreino — relatório da Análise do treino: fases do golpe, critérios
// com barra (você × meta do nível × padrão técnico), parecer automático e
// comentário do professor.
// =============================================================================

import React, { useMemo, useState } from 'react';
import {
  CRITERIOS,
  META_NIVEL,
  NIVEL_TREINO_LABEL,
  PADRAO_TECNICO,
  type ResumoCriterio,
  type ResumoTreino,
  type TipoGolpe,
} from '@utils/analiseTreino';

const LIGACOES: [number, number][] = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28],
];

function Esqueleto({ pts, mao }: { pts: number[][]; mao: 'destro' | 'canhoto' }) {
  const visiveis = pts.filter((p, i) => p[2] && (i === 0 || i >= 11));
  if (visiveis.length < 6) return <div style={st.semPose}>sem leitura</div>;
  const xs = visiveis.map(p => p[0]), ys = visiveis.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const esc = Math.min(80 / Math.max(maxX - minX, 0.01), 96 / Math.max(maxY - minY, 0.01));
  const ox = 50 - ((minX + maxX) / 2) * esc, oy = 60 - ((minY + maxY) / 2) * esc;
  const P = (i: number) => ({ x: pts[i][0] * esc + ox, y: pts[i][1] * esc + oy, ok: !!pts[i]?.[2] });
  const braco = mao === 'destro' ? [12, 14, 16] : [11, 13, 15];

  return (
    <svg viewBox="0 0 100 120" style={{ width: '100%', height: 86 }}>
      {LIGACOES.map(([a, b]) => {
        const A = P(a), B = P(b);
        if (!A.ok || !B.ok) return null;
        const raquete = braco.includes(a) && braco.includes(b);
        return <line key={`${a}-${b}`} x1={A.x} y1={A.y} x2={B.x} y2={B.y}
          stroke={raquete ? '#d8e64a' : 'rgba(255,255,255,0.78)'} strokeWidth={raquete ? 3.4 : 2.6} strokeLinecap="round" />;
      })}
      {P(0).ok && <circle cx={P(0).x} cy={P(0).y} r={5} fill="rgba(255,255,255,0.85)" />}
      {P(braco[2]).ok && <circle cx={P(braco[2]).x} cy={P(braco[2]).y} r={3.2} fill="#d8e64a" />}
    </svg>
  );
}

const STATUS: Record<ResumoCriterio['status'], { txt: string; bg: string; cor: string }> = {
  bom:       { txt: 'Bom',       bg: '#e3f0d5', cor: '#3f6b22' },
  atencao:   { txt: 'Atenção',   bg: '#fbe9c8', cor: '#8a5a00' },
  corrigir:  { txt: 'Corrigir',  bg: '#f8d9d2', cor: '#a33a24' },
  sem_dados: { txt: 'Poucos golpes', bg: '#efe8e2', cor: '#8f7769' },
};

const TIPO_LABEL: Record<'todos' | TipoGolpe, string> = {
  todos: 'Todos', forehand: 'Forehand', backhand: 'Backhand', saque: 'Saque', indefinido: 'Outros',
};

export function formatarDuracao(s: number): string {
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

interface Props {
  titulo?: string;
  resumo: ResumoTreino;
  parecer: string;
  comentario?: string | null;
  comentadoEm?: string | null;
  podeComentar?: boolean;
  onComentar?: (texto: string) => Promise<void>;
  acoes?: React.ReactNode;
}

export default function RelatorioTreino({ titulo, resumo, parecer, comentario, comentadoEm, podeComentar, onComentar, acoes }: Props) {
  const filtros = useMemo(
    () => (['todos', 'forehand', 'backhand', 'saque'] as const).filter(k => resumo.criterios[k]),
    [resumo],
  );
  const [filtro, setFiltro] = useState<(typeof filtros)[number]>('todos');
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState(comentario ?? '');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState('');

  const lista = resumo.criterios[filtro] ?? resumo.criterios.todos ?? [];
  const meta = META_NIVEL[resumo.nivel];

  async function salvarComentario() {
    if (!onComentar) return;
    setSalvando(true); setErro('');
    try {
      await onComentar(texto.trim());
      setEditando(false);
    } catch (e: any) {
      setErro(e.message || 'Não foi possível salvar.');
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div style={st.wrap}>
      {titulo && (
        <div style={st.topo}>
          <strong style={st.titulo}>{titulo}</strong>
          <span style={st.sub}>{formatarDuracao(resumo.duracao_s)} · {resumo.golpes_total} golpes</span>
        </div>
      )}

      {resumo.fases && (
        <div style={st.fases}>
          {([['prep', 'Preparação'], ['contato', 'Contato'], ['term', 'Terminação']] as const).map(([k, nome]) => (
            <div key={k} style={st.fase}>
              <Esqueleto pts={resumo.fases![k]} mao={resumo.mao} />
              <span style={st.faseNome}>{nome}</span>
            </div>
          ))}
        </div>
      )}

      {filtros.length > 1 && (
        <div style={st.chips}>
          {filtros.map(f => (
            <button key={f} type="button" onClick={() => setFiltro(f)}
              style={{ ...st.chip, ...(filtro === f ? st.chipAtivo : null) }}>
              {TIPO_LABEL[f]}{f !== 'todos' ? ` · ${resumo.porTipo[f]}` : ''}
            </button>
          ))}
        </div>
      )}

      <div style={st.legenda}>
        <span style={st.legItem}><i style={{ ...st.legBarra }} />você</span>
        <span style={st.legItem}><i style={{ ...st.legMarca, background: '#2d2521' }} />meta {NIVEL_TREINO_LABEL[resumo.nivel].toLowerCase()}</span>
        <span style={st.legItem}><i style={{ ...st.legMarca, background: '#4f8a2b' }} />padrão técnico</span>
      </div>

      <div style={st.lista}>
        {lista.map(c => {
          const def = CRITERIOS.find(x => x.id === c.id)!;
          const s = STATUS[c.status];
          return (
            <div key={c.id} style={st.item}>
              <div style={st.itemTopo}>
                <strong style={st.itemNome}>{def.nome}</strong>
                {c.confiavel && <span style={{ ...st.badge, background: s.bg, color: s.cor }}>{s.txt}</span>}
              </div>
              <div style={st.barraLinha}>
                <div style={st.barra}>
                  <div style={{ ...st.barraFill, width: `${c.pct ?? 0}%`, opacity: c.confiavel ? 1 : 0.45 }} />
                  <div style={{ ...st.marca, left: `${meta}%`, background: '#2d2521' }} />
                  <div style={{ ...st.marca, left: `${PADRAO_TECNICO}%`, background: '#4f8a2b' }} />
                </div>
                <span style={st.pct}>{c.pct !== null ? `${c.pct}%` : c.n ? `${c.ok ?? 0}/${c.n}` : '—'}</span>
              </div>
              <span style={st.ref}>
                {c.valorMedio !== null && `Você: ${c.valorMedio}${def.unidade} · `}Correto: {def.referencia}
              </span>
              {!c.confiavel && c.pct !== null && (
                <span style={st.info}>Só informativo: nesta posição do celular a leitura deste ponto é fraca.</span>
              )}
            </div>
          );
        })}
      </div>

      <p style={st.rodape}>
        {resumo.golpes_validos} de {resumo.golpes_total} golpes com leitura boa entraram nas porcentagens.
      </p>

      <div style={st.parecer}>
        <strong style={st.parecerTit}>Parecer automático</strong>
        <p style={st.parecerTxt}>{parecer}</p>
      </div>

      {(comentario || podeComentar) && (
        <div style={st.prof}>
          <strong style={st.parecerTit}>Comentário do Prof. Carlão</strong>
          {editando ? (
            <>
              <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={4} style={st.textarea}
                placeholder="Escreva o que o aluno deve ajustar…" />
              {erro && <span style={st.erro}>{erro}</span>}
              <div style={st.linhaBtns}>
                <button type="button" style={st.btnSec} onClick={() => { setEditando(false); setTexto(comentario ?? ''); }}>Cancelar</button>
                <button type="button" style={st.btnPrim} disabled={salvando} onClick={salvarComentario}>
                  {salvando ? 'Salvando…' : 'Salvar comentário'}
                </button>
              </div>
            </>
          ) : comentario ? (
            <>
              <p style={st.parecerTxt}>{comentario}</p>
              {comentadoEm && <span style={st.sub}>{new Date(comentadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>}
              {podeComentar && <button type="button" style={st.btnLink} onClick={() => setEditando(true)}>Editar comentário</button>}
            </>
          ) : (
            <button type="button" style={st.btnPrim} onClick={() => setEditando(true)}>Comentar</button>
          )}
        </div>
      )}

      {acoes}
    </div>
  );
}

const st: Record<string, React.CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 12 },
  topo: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  titulo: { fontSize: 15, fontWeight: 900, color: '#2d2521' },
  sub: { fontSize: 12, color: '#8f7769', fontWeight: 700 },
  fases: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 },
  fase: {
    background: 'linear-gradient(160deg, #3d2c25, #2a1f1a)', borderRadius: 16, padding: '8px 6px 10px',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
  },
  faseNome: { color: '#fff', fontSize: 12, fontWeight: 850 },
  semPose: { height: 86, display: 'flex', alignItems: 'center', color: 'rgba(255,255,255,0.5)', fontSize: 11 },
  chips: { display: 'flex', gap: 6, flexWrap: 'wrap' },
  chip: {
    border: '1px solid rgba(130,82,62,0.12)', background: '#fff', color: '#8f7769', borderRadius: 999,
    padding: '7px 12px', fontSize: 12, fontWeight: 850, cursor: 'pointer', fontFamily: 'inherit',
  },
  chipAtivo: { background: '#c66b4d', color: '#fff', border: '1px solid #c66b4d' },
  legenda: { display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12, color: '#6f5a4f', fontWeight: 700 },
  legItem: { display: 'inline-flex', alignItems: 'center', gap: 6 },
  legBarra: { display: 'inline-block', width: 18, height: 8, borderRadius: 4, background: '#c66b4d' },
  legMarca: { display: 'inline-block', width: 3, height: 13, borderRadius: 2 },
  lista: {
    background: '#fff', borderRadius: 18, border: '1px solid rgba(130,82,62,0.08)',
    boxShadow: '0 10px 26px rgba(123,72,52,0.06)', overflow: 'hidden',
  },
  item: { padding: '12px 14px', borderBottom: '1px solid rgba(130,82,62,0.08)', display: 'flex', flexDirection: 'column', gap: 6 },
  itemTopo: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  itemNome: { fontSize: 14, fontWeight: 850, color: '#2d2521' },
  badge: { fontSize: 11, fontWeight: 850, padding: '3px 9px', borderRadius: 999, flexShrink: 0 },
  barraLinha: { display: 'flex', alignItems: 'center', gap: 10 },
  barra: { position: 'relative', flex: 1, height: 8, borderRadius: 4, background: '#f1e7de' },
  barraFill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 4, background: 'linear-gradient(90deg, #c66b4d, #934836)' },
  marca: { position: 'absolute', top: -4, width: 3, height: 16, borderRadius: 2, transform: 'translateX(-1.5px)' },
  pct: { width: 42, textAlign: 'right', fontSize: 14, fontWeight: 900, color: '#2d2521' },
  ref: { fontSize: 11.5, color: '#8f7769', lineHeight: 1.35 },
  info: { fontSize: 11.5, color: '#6f5a4f', fontStyle: 'italic', lineHeight: 1.35 },
  rodape: { margin: 0, fontSize: 12, color: '#8f7769', fontWeight: 700 },
  parecer: {
    background: '#fff7ef', border: '1px solid rgba(198,107,77,0.18)', borderRadius: 18, padding: 14,
    display: 'flex', flexDirection: 'column', gap: 6,
  },
  prof: {
    background: '#f3f8ec', border: '1px solid rgba(79,138,43,0.2)', borderRadius: 18, padding: 14,
    display: 'flex', flexDirection: 'column', gap: 8,
  },
  parecerTit: { fontSize: 13, fontWeight: 900, color: '#2d2521' },
  parecerTxt: { margin: 0, fontSize: 13, color: '#4a3c35', lineHeight: 1.5, whiteSpace: 'pre-line' },
  textarea: {
    width: '100%', boxSizing: 'border-box', borderRadius: 12, border: '1px solid rgba(130,82,62,0.2)',
    padding: 10, fontSize: 14, fontFamily: 'inherit', resize: 'vertical',
  },
  erro: { color: '#a33a24', fontSize: 12, fontWeight: 700 },
  linhaBtns: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 },
  btnPrim: {
    padding: 12, borderRadius: 14, border: 'none', background: 'linear-gradient(135deg, #c66b4d, #934836)',
    color: '#fff', fontWeight: 900, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit',
  },
  btnSec: {
    padding: 12, borderRadius: 14, border: '1px solid rgba(130,82,62,0.15)', background: '#fff',
    color: '#934836', fontWeight: 900, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit',
  },
  btnLink: {
    alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, color: '#4f8a2b',
    fontWeight: 850, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit',
  },
};
