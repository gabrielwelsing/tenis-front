// =============================================================================
// AnaliseTreinoScreen — Biomecânica › Análise do treino
// Câmera ao vivo (relatório a cada intervalo) ou vídeo enviado: detecta os
// golpes sozinho, avalia critérios técnicos e gera parecer automático. O aluno
// envia ao professor, que comenta.
// =============================================================================

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  initPoseLandmarker,
  disposePoseLandmarker,
  detectFrame,
  drawPoseFrame,
} from '@services/poseService';
import {
  salvarAnaliseTreino,
  listarMinhasAnalises,
  listarAnalisesAdmin,
  comentarAnalise,
  excluirAnalise,
  type AnaliseTreinoRecord,
} from '@services/apiService';
import {
  AnalisadorTreino,
  resumirTreino,
  gerarParecer,
  NIVEL_TREINO_LABEL,
  type Golpe,
  type Mao,
  type NivelTreino,
  type ResumoTreino,
} from '@utils/analiseTreino';
import RelatorioTreino, { formatarDuracao } from '@components/RelatorioTreino';

interface Props {
  onBack: () => void;
  onPorQuadro: () => void;
  token: string;
  role: string;
  abaInicial?: 'gravar' | 'video' | 'historico';
}

type Aba = 'gravar' | 'video' | 'historico';

interface Relatorio {
  chave: string;
  titulo: string;
  origem: 'camera' | 'video';
  resumo: ResumoTreino;
  parecer: string;
  salvoId?: number;
  salvando?: boolean;
  erro?: string;
}

const INTERVALOS = [2, 5, 10];
const PASSO_MS = 66; // ~15 quadros por segundo de análise

function lerLocal<T extends string>(chave: string, padrao: T, validos: readonly T[]): T {
  try {
    const v = localStorage.getItem(chave) as T | null;
    return v && validos.includes(v) ? v : padrao;
  } catch {
    return padrao;
  }
}

function gravarLocal(chave: string, valor: string) {
  try { localStorage.setItem(chave, valor); } catch { /* sem armazenamento */ }
}

export default function AnaliseTreinoScreen({ onBack, onPorQuadro, token, role, abaInicial }: Props) {
  const isAdmin = role === 'admin';
  const [aba, setAba] = useState<Aba>(abaInicial ?? 'gravar');
  const [modelo, setModelo] = useState<'carregando' | 'pronto' | 'erro'>('carregando');

  const [mao, setMao] = useState<Mao>(() => lerLocal('mao', 'destro', ['destro', 'canhoto'] as const));
  const [nivel, setNivel] = useState<NivelTreino>(() => lerLocal('nivel_treino', 'intermediario', ['iniciante', 'intermediario', 'avancado'] as const));
  const [intervalo, setIntervalo] = useState<number>(() => Number(lerLocal('intervalo_treino', '5', ['2', '5', '10'] as const)));
  const [camera, setCamera] = useState<'environment' | 'user'>('environment');

  // Sessão em andamento
  const [rodando, setRodando] = useState(false);
  const [stats, setStats] = useState({ seg: 0, golpes: 0, bons: 0, proximo: 0 });
  const [progresso, setProgresso] = useState(0);
  const [msg, setMsg] = useState('');
  const [relatorios, setRelatorios] = useState<Relatorio[]>([]);

  const videoRef  = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef   = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wakeRef   = useRef<any>(null);
  const loopRef   = useRef<number | null>(null);
  const sessaoRef = useRef<{
    analisador: AnalisadorTreino;
    origem: 'camera' | 'video';
    inicio: number;
    blocoInicio: number;
    bloco: Golpe[];
    todos: Golpe[];
    nBloco: number;
    ultimo: number;
    ultimoT: number;
  } | null>(null);

  // Modelo de pose
  useEffect(() => {
    let vivo = true;
    initPoseLandmarker()
      .then(() => vivo && setModelo('pronto'))
      .catch(() => vivo && setModelo('erro'));
    return () => {
      vivo = false;
      pararTudo();
      disposePoseLandmarker();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------------------
  // Relatórios
  // ---------------------------------------------------------------------------

  const fecharBloco = useCallback((titulo: string, golpes: Golpe[], duracaoMs: number, inicioMs: number) => {
    const s = sessaoRef.current;
    if (!s || !golpes.length) return;
    const resumo = resumirTreino(golpes, {
      inicio_ms: Math.round(inicioMs),
      duracao_s: Math.round(duracaoMs / 1000),
      mao, nivel, vista: s.analisador.vista(), escala: s.analisador.escala(),
    });
    const rel: Relatorio = {
      chave: `${Date.now()}-${Math.random()}`,
      titulo,
      origem: s.origem,
      resumo,
      parecer: gerarParecer(resumo),
    };
    setRelatorios(r => [rel, ...r]);
  }, [mao, nivel]);

  async function enviar(chave: string) {
    const rel = relatorios.find(r => r.chave === chave);
    if (!rel || rel.salvoId) return;
    setRelatorios(rs => rs.map(r => r.chave === chave ? { ...r, salvando: true, erro: undefined } : r));
    try {
      const { id } = await salvarAnaliseTreino(token, {
        origem: rel.origem,
        mao: rel.resumo.mao,
        duracao_s: rel.resumo.duracao_s,
        golpes_total: rel.resumo.golpes_total,
        golpes_validos: rel.resumo.golpes_validos,
        resumo: rel.resumo,
        parecer: rel.parecer,
      });
      setRelatorios(rs => rs.map(r => r.chave === chave ? { ...r, salvando: false, salvoId: id } : r));
    } catch (e: any) {
      setRelatorios(rs => rs.map(r => r.chave === chave ? { ...r, salvando: false, erro: e.message } : r));
    }
  }

  // ---------------------------------------------------------------------------
  // Laço de análise (câmera e vídeo)
  // ---------------------------------------------------------------------------

  function desenhar(frame: ReturnType<typeof detectFrame>) {
    const c = canvasRef.current, v = videoRef.current;
    if (!c || !v) return;
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    if (frame) drawPoseFrame(ctx, frame, w, h, v, { badges: false });
    else ctx.clearRect(0, 0, w, h);
  }

  function processar(t: number) {
    const s = sessaoRef.current, v = videoRef.current;
    if (!s || !v) return;
    const frame = detectFrame(v, s.origem === 'camera' ? performance.now() : t + 1);
    desenhar(frame);
    if (frame) {
      const novos = s.analisador.push(t, frame.landmarks);
      if (novos.length) { s.bloco.push(...novos); s.todos.push(...novos); }
    }
    s.ultimoT = t;

    if (s.origem === 'camera' && t - s.blocoInicio >= intervalo * 60_000) {
      s.nBloco++;
      fecharBloco(`Bloco ${s.nBloco} · ${formatarHora(s.inicio + s.blocoInicio)}`, s.bloco, t - s.blocoInicio, s.blocoInicio);
      s.bloco = [];
      s.blocoInicio = t;
    }

    if (t - s.ultimo >= 500) {
      s.ultimo = t;
      setStats({
        seg: Math.round(t / 1000),
        golpes: s.todos.length,
        bons: s.todos.filter(g => g.leituraBoa).length,
        proximo: Math.max(0, Math.round((intervalo * 60_000 - (t - s.blocoInicio)) / 1000)),
      });
    }
  }

  function pararTudo() {
    if (loopRef.current !== null) cancelAnimationFrame(loopRef.current);
    loopRef.current = null;
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    try { wakeRef.current?.release?.(); } catch { /* ignore */ }
    wakeRef.current = null;
  }

  function encerrar() {
    const s = sessaoRef.current;
    pararTudo();
    setRodando(false);
    if (!s) return;
    const fim = s.analisador.flush();
    s.bloco.push(...fim);
    s.todos.push(...fim);
    const dur = s.ultimoT;

    if (s.origem === 'video') {
      fecharBloco('Vídeo enviado', s.todos, dur, 0);
    } else {
      if (s.bloco.length) {
        s.nBloco++;
        fecharBloco(`Bloco ${s.nBloco} · ${formatarHora(s.inicio + s.blocoInicio)}`, s.bloco, dur - s.blocoInicio, s.blocoInicio);
      }
      if (s.nBloco > 1) fecharBloco('Sessão completa', s.todos, dur, 0);
    }
    if (!s.todos.length) setMsg('Nenhum golpe detectado. Confira se o corpo inteiro aparece no vídeo e se o braço da raquete está visível.');
    sessaoRef.current = null;
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
  }

  async function prepararSessao(origem: 'camera' | 'video', aspecto: number) {
    // Reinicia o modelo para zerar o relógio interno (timestamps crescentes)
    disposePoseLandmarker();
    await initPoseLandmarker();
    sessaoRef.current = {
      analisador: new AnalisadorTreino(mao, aspecto),
      origem,
      inicio: Date.now(),
      blocoInicio: 0,
      bloco: [],
      todos: [],
      nBloco: 0,
      ultimo: -1000,
      ultimoT: 0,
    };
    setStats({ seg: 0, golpes: 0, bons: 0, proximo: intervalo * 60 });
    setMsg('');
  }

  async function iniciarCamera() {
    setMsg('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: camera, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      const v = videoRef.current!;
      v.srcObject = stream;
      v.muted = true;
      await v.play();
      if (!v.videoWidth) await new Promise(r => v.addEventListener('loadedmetadata', r, { once: true }));
      await prepararSessao('camera', v.videoWidth / v.videoHeight);
      try { wakeRef.current = await (navigator as any).wakeLock?.request('screen'); } catch { /* opcional */ }
      setRodando(true);

      const t0 = performance.now();
      let ultimo = 0;
      const laco = () => {
        const agora = performance.now();
        if (agora - ultimo >= PASSO_MS) {
          ultimo = agora;
          processar(agora - t0);
        }
        loopRef.current = requestAnimationFrame(laco);
      };
      loopRef.current = requestAnimationFrame(laco);
    } catch (e: any) {
      pararTudo();
      setMsg(e?.name === 'NotAllowedError'
        ? 'Permita o uso da câmera para gravar a análise.'
        : 'Não foi possível abrir a câmera neste aparelho.');
    }
  }

  async function iniciarVideo(arq: File) {
    setMsg('');
    setProgresso(0);
    const v = videoRef.current!;
    v.srcObject = null;
    v.src = URL.createObjectURL(arq);
    v.muted = true;
    v.playbackRate = 1;
    try {
      await new Promise((ok, erro) => { v.onloadeddata = ok; v.onerror = erro; });
    } catch {
      setMsg('Não foi possível abrir esse vídeo.');
      return;
    }
    await prepararSessao('video', v.videoWidth / v.videoHeight);
    setRodando(true);

    let ultimo = -PASSO_MS;
    const tick = () => {
      if (!sessaoRef.current) return;
      const t = v.currentTime * 1000;
      if (t - ultimo >= PASSO_MS) {
        ultimo = t;
        processar(t);
        setProgresso(v.duration ? v.currentTime / v.duration : 0);
      }
      if (v.ended) { encerrar(); URL.revokeObjectURL(v.src); return; }
      loopRef.current = requestAnimationFrame(tick);
    };
    v.onended = () => { if (sessaoRef.current) { encerrar(); URL.revokeObjectURL(v.src); } };
    await v.play();
    loopRef.current = requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------------------
  // Histórico
  // ---------------------------------------------------------------------------

  const [historico, setHistorico] = useState<AnaliseTreinoRecord[] | null>(null);
  const [abertoId, setAbertoId] = useState<number | null>(null);
  const [histErro, setHistErro] = useState('');

  const carregarHistorico = useCallback(async () => {
    setHistErro('');
    try {
      setHistorico(await (isAdmin ? listarAnalisesAdmin(token) : listarMinhasAnalises(token)));
    } catch (e: any) {
      setHistErro(e.message);
    }
  }, [isAdmin, token]);

  useEffect(() => { if (aba === 'historico') carregarHistorico(); }, [aba, carregarHistorico]);

  async function apagar(id: number) {
    if (!window.confirm('Excluir esta análise?')) return;
    try {
      await excluirAnalise(token, id);
      setHistorico(h => h?.filter(a => a.id !== id) ?? null);
    } catch (e: any) {
      setHistErro(e.message);
    }
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const trocarAba = (a: Aba) => { if (!rodando) setAba(a); };
  const mostrarVideo = aba !== 'historico' && rodando;

  return (
    <div style={s.page}>
      <div style={s.header}>
        <button type="button" onClick={() => { if (rodando) encerrar(); onBack(); }} style={s.backBtn}>← Voltar</button>
        <div style={s.headerTit}>
          <span style={s.titulo}>Análise Biomecânica</span>
        </div>
        <span />
      </div>

      <div style={s.subnav}>
        <button type="button" style={{ ...s.subBtn, ...s.subBtnAtivo }}>Análise do treino</button>
        <button type="button" style={s.subBtn} onClick={() => { if (!rodando) onPorQuadro(); }}>Por quadro</button>
      </div>

      <div style={s.corpo}>
        <div style={s.abas}>
          {([['gravar', 'Gravar treino'], ['video', 'Enviar vídeo'], ['historico', isAdmin ? 'Alunos' : 'Histórico']] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => trocarAba(k)}
              style={{ ...s.aba, ...(aba === k ? s.abaAtiva : null), opacity: rodando && aba !== k ? 0.4 : 1 }}>
              {l}
            </button>
          ))}
        </div>

        {modelo === 'carregando' && aba !== 'historico' && <div style={s.aviso}>Carregando o modelo de IA…</div>}
        {modelo === 'erro' && aba !== 'historico' && <div style={s.erro}>Falha ao carregar o modelo de IA. Verifique a conexão e reabra a tela.</div>}

        {aba !== 'historico' && !rodando && (
          <div style={s.card}>
            <div style={s.linhaOpc}>
              <span style={s.rotulo}>Mão</span>
              {(['destro', 'canhoto'] as Mao[]).map(m => (
                <button key={m} type="button" onClick={() => { setMao(m); gravarLocal('mao', m); }}
                  style={{ ...s.opc, ...(mao === m ? s.opcAtiva : null) }}>{m === 'destro' ? 'Destro' : 'Canhoto'}</button>
              ))}
            </div>
            <div style={s.linhaOpc}>
              <span style={s.rotulo}>Nível</span>
              {(['iniciante', 'intermediario', 'avancado'] as NivelTreino[]).map(n => (
                <button key={n} type="button" onClick={() => { setNivel(n); gravarLocal('nivel_treino', n); }}
                  style={{ ...s.opc, ...(nivel === n ? s.opcAtiva : null) }}>{NIVEL_TREINO_LABEL[n]}</button>
              ))}
            </div>
            {aba === 'gravar' && (
              <>
                <div style={s.linhaOpc}>
                  <span style={s.rotulo}>Relatório a cada</span>
                  {INTERVALOS.map(n => (
                    <button key={n} type="button" onClick={() => { setIntervalo(n); gravarLocal('intervalo_treino', String(n)); }}
                      style={{ ...s.opc, ...(intervalo === n ? s.opcAtiva : null) }}>{n} min</button>
                  ))}
                </div>
                <div style={s.linhaOpc}>
                  <span style={s.rotulo}>Câmera</span>
                  <button type="button" onClick={() => setCamera('environment')} style={{ ...s.opc, ...(camera === 'environment' ? s.opcAtiva : null) }}>Traseira</button>
                  <button type="button" onClick={() => setCamera('user')} style={{ ...s.opc, ...(camera === 'user' ? s.opcAtiva : null) }}>Frontal</button>
                </div>
              </>
            )}
            <p style={s.dica}>
              {aba === 'gravar'
                ? 'Deixe o celular parado (tripé ou apoiado na grade), a uns 6 a 10 metros, filmando de trás da linha de base ou na diagonal, com o corpo inteiro no quadro. A tela fica acesa enquanto grava.'
                : 'Escolha um vídeo do treino com o corpo inteiro aparecendo. A análise acompanha o vídeo em velocidade normal.'}
            </p>
            <button type="button" disabled={modelo !== 'pronto'} style={{ ...s.btnPrim, opacity: modelo === 'pronto' ? 1 : 0.5 }}
              onClick={() => (aba === 'gravar' ? iniciarCamera() : fileRef.current?.click())}>
              {aba === 'gravar' ? 'Iniciar gravação' : 'Escolher vídeo'}
            </button>
            <input ref={fileRef} type="file" accept="video/*" style={{ display: 'none' }}
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) iniciarVideo(f); }} />
          </div>
        )}

        {/* Vídeo/câmera fica montado para o ref existir; aparece só durante a análise */}
        <div style={{ ...s.palco, display: mostrarVideo ? 'block' : 'none' }}>
          <video ref={videoRef} playsInline muted style={s.video} />
          <canvas ref={canvasRef} style={s.canvas} />
          <div style={s.placar}>
            <span>{formatarDuracao(stats.seg)}</span>
            <span>{stats.golpes} golpes · {stats.bons} bons</span>
          </div>
        </div>

        {rodando && (
          <div style={s.card}>
            {aba === 'gravar' ? (
              <p style={s.dica}>Próximo relatório em {formatarDuracao(stats.proximo)}. Pode continuar treinando.</p>
            ) : (
              <div style={s.progresso}><div style={{ ...s.progressoFill, width: `${Math.round(progresso * 100)}%` }} /></div>
            )}
            <button type="button" style={s.btnSec} onClick={encerrar}>
              {aba === 'gravar' ? 'Encerrar e gerar relatório' : 'Parar análise'}
            </button>
          </div>
        )}

        {msg && <div style={s.erro}>{msg}</div>}

        {aba !== 'historico' && relatorios.map(r => (
          <div key={r.chave} style={s.card}>
            <RelatorioTreino
              titulo={r.titulo}
              resumo={r.resumo}
              parecer={r.parecer}
              acoes={
                <>
                  {r.erro && <span style={s.erroTxt}>{r.erro}</span>}
                  <button type="button" style={{ ...s.btnPrim, opacity: r.salvoId || r.salvando ? 0.6 : 1 }}
                    disabled={!!r.salvoId || r.salvando} onClick={() => enviar(r.chave)}>
                    {r.salvoId ? 'Enviado ao professor ✓' : r.salvando ? 'Enviando…' : isAdmin ? 'Salvar no histórico' : 'Enviar ao Prof. Carlão'}
                  </button>
                </>
              }
            />
          </div>
        ))}

        {aba === 'historico' && (
          <>
            {histErro && <div style={s.erro}>{histErro}</div>}
            {historico === null && !histErro && <div style={s.aviso}>Carregando…</div>}
            {historico?.length === 0 && (
              <div style={s.aviso}>{isAdmin ? 'Nenhum aluno enviou análise ainda.' : 'Você ainda não enviou nenhuma análise.'}</div>
            )}
            {historico?.map(a => {
              const aberto = abertoId === a.id;
              return (
                <div key={a.id} style={s.card}>
                  <button type="button" style={s.histTopo} onClick={() => setAbertoId(aberto ? null : a.id)}>
                    <div style={s.histInfo}>
                      <strong>{isAdmin ? a.aluno_nome ?? 'Aluno' : new Date(a.criado_em).toLocaleDateString('pt-BR')}</strong>
                      <span>
                        {isAdmin && `${new Date(a.criado_em).toLocaleDateString('pt-BR')} · `}
                        {a.golpes_validos} golpes bons · {formatarDuracao(a.duracao_s)}
                      </span>
                    </div>
                    <span style={{ ...s.histStatus, ...(a.comentario_professor ? s.histStatusOk : null) }}>
                      {a.comentario_professor ? 'Comentado' : isAdmin ? 'Comentar' : 'Aguardando'}
                    </span>
                  </button>
                  {aberto && (
                    <RelatorioTreino
                      resumo={a.resumo as ResumoTreino}
                      parecer={a.parecer}
                      comentario={a.comentario_professor}
                      comentadoEm={a.comentado_em}
                      podeComentar={isAdmin}
                      onComentar={async texto => {
                        const r = await comentarAnalise(token, a.id, texto);
                        setHistorico(h => h?.map(x => x.id === a.id ? { ...x, ...r } : x) ?? null);
                      }}
                      acoes={<button type="button" style={s.btnLink} onClick={() => apagar(a.id)}>Excluir análise</button>}
                    />
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

function formatarHora(ms: number): string {
  return new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

const s: Record<string, React.CSSProperties> = {
  page: {
    position: 'fixed', inset: 0, overflowY: 'auto', background: '#fbf7f1', color: '#2d2521',
    fontFamily: 'Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  header: {
    display: 'grid', gridTemplateColumns: '88px 1fr 88px', alignItems: 'center', gap: 10,
    padding: 'max(16px, env(safe-area-inset-top, 16px)) 16px 10px', background: '#fbf7f1',
    position: 'sticky', top: 0, zIndex: 10,
  },
  backBtn: {
    background: '#f3e8de', border: 'none', color: '#7a5142', padding: '10px 12px', borderRadius: 999,
    fontSize: 13, cursor: 'pointer', fontWeight: 850, fontFamily: 'inherit',
  },
  headerTit: { display: 'flex', justifyContent: 'center' },
  titulo: { fontSize: 17, fontWeight: 950, letterSpacing: -0.35 },
  subnav: {
    display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, margin: '0 16px', padding: 4,
    background: '#f3e8de', borderRadius: 999,
  },
  subBtn: {
    border: 'none', background: 'transparent', color: '#7a5142', borderRadius: 999, padding: '9px 6px',
    fontSize: 13, fontWeight: 850, cursor: 'pointer', fontFamily: 'inherit',
  },
  subBtnAtivo: { background: '#fff', color: '#2d2521', boxShadow: '0 4px 12px rgba(117,76,56,0.10)' },
  corpo: { padding: '14px 16px 40px', display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 560, margin: '0 auto' },
  abas: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 },
  aba: {
    border: '1px solid rgba(130,82,62,0.12)', background: '#fff', color: '#8f7769', borderRadius: 999,
    padding: '9px 4px', fontSize: 12.5, fontWeight: 900, cursor: 'pointer', fontFamily: 'inherit',
  },
  abaAtiva: { background: '#c66b4d', color: '#fff', border: '1px solid #c66b4d' },
  card: {
    background: '#fff', borderRadius: 20, border: '1px solid rgba(130,82,62,0.08)', padding: 14,
    boxShadow: '0 10px 26px rgba(123,72,52,0.06)', display: 'flex', flexDirection: 'column', gap: 10,
  },
  linhaOpc: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  rotulo: { fontSize: 12, fontWeight: 850, color: '#8f7769', minWidth: 64 },
  opc: {
    border: '1px solid rgba(130,82,62,0.14)', background: '#fff', color: '#7a5142', borderRadius: 999,
    padding: '7px 11px', fontSize: 12, fontWeight: 850, cursor: 'pointer', fontFamily: 'inherit',
  },
  opcAtiva: { background: '#2d2521', color: '#fff', border: '1px solid #2d2521' },
  dica: { margin: 0, fontSize: 12.5, color: '#6f5a4f', lineHeight: 1.5 },
  aviso: { textAlign: 'center', fontSize: 13, color: '#8f7769', fontWeight: 700, padding: 10 },
  erro: {
    background: '#fbe5df', color: '#a33a24', borderRadius: 14, padding: 12, fontSize: 13, fontWeight: 700, lineHeight: 1.4,
  },
  erroTxt: { color: '#a33a24', fontSize: 12, fontWeight: 700 },
  palco: { position: 'relative', width: '100%', aspectRatio: '3 / 4', maxHeight: '62vh', background: '#111', borderRadius: 18, overflow: 'hidden' },
  video: { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' },
  canvas: { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' },
  placar: {
    position: 'absolute', left: 10, right: 10, bottom: 10, display: 'flex', justifyContent: 'space-between',
    color: '#fff', fontSize: 13, fontWeight: 900, textShadow: '0 1px 3px rgba(0,0,0,0.8)',
  },
  progresso: { height: 8, borderRadius: 4, background: '#f1e7de', overflow: 'hidden' },
  progressoFill: { height: '100%', background: '#c66b4d', transition: 'width .3s' },
  btnPrim: {
    width: '100%', padding: 14, borderRadius: 16, border: 'none', background: 'linear-gradient(135deg, #c66b4d, #934836)',
    color: '#fff', fontSize: 15, fontWeight: 900, cursor: 'pointer', fontFamily: 'inherit',
    boxShadow: '0 12px 24px rgba(147,72,54,0.22)',
  },
  btnSec: {
    width: '100%', padding: 12, borderRadius: 14, border: '1px solid rgba(130,82,62,0.15)', background: '#fff',
    color: '#934836', fontSize: 14, fontWeight: 900, cursor: 'pointer', fontFamily: 'inherit',
  },
  btnLink: {
    alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, color: '#a33a24',
    fontWeight: 850, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit',
  },
  histTopo: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, background: 'none',
    border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', color: 'inherit',
  },
  histInfo: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 14 },
  histStatus: { fontSize: 11.5, fontWeight: 900, padding: '4px 10px', borderRadius: 999, background: '#fbe9c8', color: '#8a5a00', flexShrink: 0 },
  histStatusOk: { background: '#e3f0d5', color: '#3f6b22' },
};
