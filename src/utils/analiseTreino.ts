// =============================================================================
// analiseTreino — detecta golpes numa sequência de poses (MediaPipe) e avalia
// critérios técnicos por golpe. Roda no aparelho, em fluxo (câmera ao vivo ou
// vídeo): push() recebe cada quadro e devolve os golpes já fechados.
//
// Coordenadas: x é multiplicado pelo aspecto do vídeo, então x e y ficam na
// mesma unidade (altura do quadro). Distâncias são normalizadas pelo tronco
// (meio dos ombros → meio dos quadris) para não depender da distância da câmera.
// =============================================================================

import type { NormalizedLandmark } from '@mediapipe/tasks-vision';

export type Mao = 'destro' | 'canhoto';
export type NivelTreino = 'iniciante' | 'intermediario' | 'avancado';
export type TipoGolpe = 'forehand' | 'backhand' | 'saque' | 'indefinido';
export type CriterioId = 'split_step' | 'joelhos' | 'giro_ombros' | 'terminacao' | 'equilibrio' | 'recuperacao';

interface Pt { x: number; y: number; z: number; v: number }
interface Amostra { t: number; p: Pt[] }

export interface ResultadoCriterio { ok: boolean | null; valor: number | null }

export interface Golpe {
  t: number;                       // ms do contato
  tipo: TipoGolpe;
  leituraBoa: boolean;
  crit: Record<CriterioId, ResultadoCriterio>;
  fases: { prep: number[][]; contato: number[][]; term: number[][] } | null;
}

// ---------------------------------------------------------------------------
// Critérios: textos, referência técnica ("o mais correto") e dicas
// ---------------------------------------------------------------------------

export const CRITERIOS: {
  id: CriterioId;
  nome: string;
  unidade: string;
  referencia: string;
  dica: string;
}[] = [
  {
    id: 'split_step',
    nome: 'Split step antes do golpe',
    unidade: '',
    referencia: 'Pulinho de prontidão quando o adversário bate na bola',
    dica: 'Faça o split step, o pulinho de prontidão, no instante em que o adversário bate na bola. Ele dá o impulso para sair rápido na direção do golpe.',
  },
  {
    id: 'joelhos',
    nome: 'Joelhos dobrados na carga',
    unidade: '°',
    referencia: 'Joelho entre 120° e 145° na preparação',
    dica: 'Dobre mais os joelhos na preparação. A força do golpe vem das pernas; com o joelho esticado o golpe fica só de braço e perde potência.',
  },
  {
    id: 'giro_ombros',
    nome: 'Giro de ombros na preparação',
    unidade: '°',
    referencia: 'Ombros giram 45° ou mais entre preparação e contato',
    dica: 'Gire os ombros na preparação (unit turn): o ombro da frente aponta para a bola antes do golpe. O giro de volta do tronco é o que acelera a raquete.',
  },
  {
    id: 'terminacao',
    nome: 'Terminação completa',
    unidade: '',
    referencia: 'Raquete termina do outro lado do corpo, alta (no saque, junto ao quadril oposto)',
    dica: 'Complete a terminação: a raquete passa para o outro lado do corpo e termina alta, perto do ombro oposto. Parar o braço no contato tira potência e controle.',
  },
  {
    id: 'equilibrio',
    nome: 'Equilíbrio no fim',
    unidade: '°',
    referencia: 'Tronco em pé, inclinação até 22°, sobre a base dos pés',
    dica: 'Termine o golpe equilibrado, com o tronco em pé sobre a base dos pés. Se estiver caindo para o lado, abra mais a base e chegue na bola antes.',
  },
  {
    id: 'recuperacao',
    nome: 'Volta pra posição de espera',
    unidade: '',
    referencia: 'Pés afastados, joelhos flexionados e mão livre na raquete após o golpe',
    dica: 'Depois do golpe, volte para a posição de espera: pés afastados, joelhos levemente dobrados e a mão livre segurando o coração da raquete.',
  },
];

// Referência de % de golpes no padrão: técnica correta e meta por nível
export const PADRAO_TECNICO = 90;
export const META_NIVEL: Record<NivelTreino, number> = { iniciante: 50, intermediario: 70, avancado: 82 };
export const NIVEL_TREINO_LABEL: Record<NivelTreino, string> = {
  iniciante: 'Iniciante', intermediario: 'Intermediário', avancado: 'Avançado',
};

// ---------------------------------------------------------------------------
// Geometria
// ---------------------------------------------------------------------------

const I = { NOSE: 0, LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16, LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28 };
const VIS = 0.5;

const vis = (p?: Pt) => !!p && p.v >= VIS;
const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2, v: Math.min(a.v, b.v) });
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

function ang3(a: Pt, b: Pt, c: Pt): number {
  const abx = a.x - b.x, aby = a.y - b.y, cbx = c.x - b.x, cby = c.y - b.y;
  const m = Math.hypot(abx, aby) * Math.hypot(cbx, cby);
  if (!m) return 180;
  return (Math.acos(Math.max(-1, Math.min(1, (abx * cbx + aby * cby) / m))) * 180) / Math.PI;
}

function mediana(v: number[]): number {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function lados(mao: Mao) {
  return mao === 'destro'
    ? { R: { S: I.RS, E: I.RE, W: I.RW, H: I.RH }, O: { S: I.LS, E: I.LE, W: I.LW, H: I.LH } }
    : { R: { S: I.LS, E: I.LE, W: I.LW, H: I.LH }, O: { S: I.RS, E: I.RE, W: I.RW, H: I.RH } };
}

function tronco(p: Pt[]): number | null {
  const ls = p[I.LS], rs = p[I.RS], lh = p[I.LH], rh = p[I.RH];
  if (!vis(ls) || !vis(rs) || !vis(lh) || !vis(rh)) return null;
  const d = dist(mid(ls, rs), mid(lh, rh));
  return d > 0.02 ? d : null;
}

// Posição do pulso ao longo do eixo dos ombros (+ = lado da raquete), em troncos
function ladoDoPulso(p: Pt[], mao: Mao, tr: number): number | null {
  const { R, O } = lados(mao);
  const rs = p[R.S], os = p[O.S], w = p[R.W];
  if (!vis(rs) || !vis(os) || !vis(w)) return null;
  const ax = rs.x - os.x, ay = rs.y - os.y;
  const n = Math.hypot(ax, ay);
  if (n < 0.01) return null;
  const m = mid(rs, os);
  return ((w.x - m.x) * ax + (w.y - m.y) * ay) / n / tr;
}

function joelhoMin(p: Pt[]): number | null {
  const a: number[] = [];
  if (vis(p[I.LH]) && vis(p[I.LK]) && vis(p[I.LA])) a.push(ang3(p[I.LH], p[I.LK], p[I.LA]));
  if (vis(p[I.RH]) && vis(p[I.RK]) && vis(p[I.RA])) a.push(ang3(p[I.RH], p[I.RK], p[I.RA]));
  return a.length ? Math.min(...a) : null;
}

// ---------------------------------------------------------------------------
// Analisador em fluxo
// ---------------------------------------------------------------------------

const LIMIAR_VEL   = 4.5;   // troncos/s do pulso para considerar um golpe
const JANELA_PICO  = 350;   // ms: o pico precisa ser o máximo nessa vizinhança
const INTERVALO_MIN = 900;  // ms entre golpes
const ESPERA_FECHAR = 1800; // ms após o contato para avaliar recuperação
const BUFFER_MS    = 4500;
const AMPLITUDE_MIN = 1.0;  // troncos: o pulso precisa percorrer isso num golpe

export class AnalisadorTreino {
  private amostras: Amostra[] = [];
  private vel: number[] = [];
  private picos: number[] = [];
  private ultimoPico = -Infinity;
  private varridoAte = -Infinity;
  private torsoRef: number[] = [];
  private larguraOmbro: number[] = [];

  constructor(private mao: Mao, private aspecto: number) {}

  /** Proporção largura dos ombros / tronco (indica de onde a câmera filma). */
  vista(): 'lateral' | 'diagonal' | 'frontal' {
    const r = mediana(this.larguraOmbro);
    if (!this.larguraOmbro.length) return 'diagonal';
    return r < 0.3 ? 'lateral' : r < 0.55 ? 'diagonal' : 'frontal';
  }

  /** Tamanho do tronco no quadro (fração da altura): pequeno = câmera longe. */
  escala(): number {
    return Math.round(mediana(this.torsoRef) * 1000) / 1000;
  }

  // Pulso da raquete em relação ao quadril: andar não conta como golpe
  private pulsoRelativo(p: Pt[]): Pt | null {
    const w = p[lados(this.mao).R.W];
    if (!vis(w)) return null;
    if (!vis(p[I.LH]) || !vis(p[I.RH])) return w;
    const h = mid(p[I.LH], p[I.RH]);
    return { x: w.x - h.x, y: w.y - h.y, z: 0, v: w.v };
  }

  // Amplitude do movimento do pulso em volta do pico (em troncos)
  private amplitude(t0: number): number {
    const pts = this.janela(t0, -500, 400).map(a => this.pulsoRelativo(a.p)).filter((q): q is Pt => q !== null);
    if (pts.length < 3) return 0;
    const xs = pts.map(q => q.x), ys = pts.map(q => q.y);
    const tr = mediana(this.torsoRef) || 0.25;
    return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / tr;
  }

  // Pessoa se aproximando/afastando da câmera (tamanho do tronco muda muito)
  private andando(t0: number): boolean {
    const trs = this.janela(t0, -500, 500).map(a => tronco(a.p)).filter((v): v is number => v !== null);
    if (trs.length < 4) return false;
    return Math.max(...trs) / Math.min(...trs) > 1.4;
  }

  // Saque: braço do lançamento sobe acima da cabeça antes do golpe
  private ehSaque(t0: number): boolean {
    const { R, O } = lados(this.mao);
    const tr = mediana(this.torsoRef) || 0.25;
    // mãos separadas: no backhand de duas mãos as duas sobem juntas na terminação
    const lancou = this.janela(t0, -1600, -100).some(a => vis(a.p[O.W]) && vis(a.p[R.W]) && vis(a.p[I.NOSE])
      && a.p[O.W].y < a.p[I.NOSE].y && dist(a.p[O.W], a.p[R.W]) / tr > 0.8);
    const alto = this.janela(t0, -700, 100).some(a => vis(a.p[R.W]) && vis(a.p[I.NOSE]) && a.p[R.W].y < a.p[I.NOSE].y);
    return lancou && alto;
  }

  push(t: number, lm: NormalizedLandmark[]): Golpe[] {
    const p: Pt[] = lm.map(l => ({ x: l.x * this.aspecto, y: l.y, z: (l.z ?? 0) * this.aspecto, v: l.visibility ?? 0 }));
    this.amostras.push({ t, p });

    const tr = tronco(p);
    if (tr) {
      this.torsoRef.push(tr);
      if (this.torsoRef.length > 300) this.torsoRef.shift();
      this.larguraOmbro.push(dist(p[I.LS], p[I.RS]) / tr);
      if (this.larguraOmbro.length > 2000) this.larguraOmbro.shift();
    }

    // Velocidade do pulso da raquete na amostra anterior (diferença central)
    const n = this.amostras.length;
    this.vel.push(0);
    if (n >= 3) {
      const a = this.amostras[n - 3], c = this.amostras[n - 1];
      const ref = mediana(this.torsoRef) || 0.25;
      const pa = this.pulsoRelativo(a.p), pc = this.pulsoRelativo(c.p);
      if (pa && pc && c.t > a.t) {
        this.vel[n - 2] = dist(pa, pc) / ref / ((c.t - a.t) / 1000);
      }
    }

    this.detectarPicos(t);
    const fechados = this.fecharGolpes(t, false);
    this.aparar(t);
    return fechados;
  }

  /** Fecha os golpes pendentes com o que houver (fim da gravação/vídeo). */
  flush(): Golpe[] {
    const t = this.amostras.length ? this.amostras[this.amostras.length - 1].t : 0;
    this.detectarPicos(t + JANELA_PICO);
    return this.fecharGolpes(t, true);
  }

  private detectarPicos(agora: number) {
    const A = this.amostras;
    for (let i = 0; i < A.length; i++) {
      const ti = A[i].t;
      if (ti <= this.varridoAte) continue;
      if (ti > agora - JANELA_PICO) break;
      this.varridoAte = ti;
      const v = this.vel[i];
      if (v < LIMIAR_VEL) continue;
      let maximo = true;
      for (let j = i - 1; j >= 0 && A[j].t >= ti - JANELA_PICO; j--) if (this.vel[j] > v) { maximo = false; break; }
      for (let j = i + 1; maximo && j < A.length && A[j].t <= ti + JANELA_PICO; j++) if (this.vel[j] > v) maximo = false;
      if (!maximo || ti - this.ultimoPico < INTERVALO_MIN) continue;
      // Golpe de verdade acelera por vários quadros; um salto isolado é ruído
      let sustentado = 0;
      for (let j = 0; j < A.length; j++) if (Math.abs(A[j].t - ti) <= 200 && this.vel[j] >= LIMIAR_VEL * 0.35) sustentado++;
      if (sustentado < 3) continue;
      this.picos.push(ti);
      this.ultimoPico = ti;
    }
  }

  private fecharGolpes(agora: number, tudo: boolean): Golpe[] {
    const out: Golpe[] = [];
    while (this.picos.length && (tudo || this.picos[0] <= agora - ESPERA_FECHAR)) {
      const t0 = this.picos.shift()!;
      const prox = this.picos.length ? this.picos[0] : null;
      if (prox !== null && prox - t0 < 1600 && this.ehSaque(prox)) continue;
      if (this.amplitude(t0) < AMPLITUDE_MIN || this.andando(t0)) continue;
      out.push(this.avaliar(t0, prox));
    }
    return out;
  }

  private aparar(agora: number) {
    let k = 0;
    while (k < this.amostras.length && this.amostras[k].t < agora - BUFFER_MS) k++;
    if (k > 0) {
      this.amostras.splice(0, k);
      this.vel.splice(0, k);
    }
  }

  private janela(t0: number, de: number, ate: number): Amostra[] {
    return this.amostras.filter(a => a.t >= t0 + de && a.t <= t0 + ate);
  }

  private maisProxima(t: number): Amostra | null {
    let best: Amostra | null = null;
    for (const a of this.amostras) if (!best || Math.abs(a.t - t) < Math.abs(best.t - t)) best = a;
    return best;
  }

  private avaliar(pico: number, prox: number | null): Golpe {
    const mao = this.mao;
    const { R, O } = lados(mao);
    const tr = mediana(this.torsoRef) || 0.25;
    const saque = this.ehSaque(pico);

    // No saque o pico de velocidade vem na descida do braço; o contato é o
    // ponto mais alto do pulso logo antes
    let t0 = pico;
    if (saque) {
      let menorY = Infinity;
      for (const a of this.janela(pico, -600, 100)) {
        const w = a.p[R.W];
        if (vis(w) && w.y < menorY) { menorY = w.y; t0 = a.t; }
      }
    }
    const contato = this.maisProxima(t0);

    // Qualidade da leitura em volta do contato
    const nucleo = [R.S, R.E, R.W, I.LH, I.RH, I.LK, I.RK];
    const viz = this.janela(t0, -1000, 900);
    const boas = viz.filter(a => nucleo.every(k => vis(a.p[k]))).length;
    const leituraBoa = viz.length >= 10 && boas / viz.length >= 0.75;

    // Tipo do golpe
    let tipo: TipoGolpe = 'indefinido';
    if (saque) {
      tipo = 'saque';
    } else if (contato) {
      if (this.vista() !== 'lateral') {
        const s = this.janela(t0, -600, -150).map(a => ladoDoPulso(a.p, mao, tr)).filter((v): v is number => v !== null);
        if (s.length >= 2) {
          const m = mediana(s);
          tipo = m > 0.1 ? 'forehand' : m < -0.25 ? 'backhand' : 'indefinido';
        }
      }
    }

    const crit = {} as Record<CriterioId, ResultadoCriterio>;

    // 1. Split step: pés saem do chão e quadril sobe/desce antes do golpe
    {
      const j = this.janela(t0, -1300, -300).filter(a => vis(a.p[I.LA]) && vis(a.p[I.RA]) && vis(a.p[I.LH]) && vis(a.p[I.RH]));
      if (j.length < 5) crit.split_step = { ok: null, valor: null };
      else {
        const pe = j.map(a => mid(a.p[I.LA], a.p[I.RA]).y / tr);
        const qd = j.map(a => mid(a.p[I.LH], a.p[I.RH]).y / tr);
        const subidaPe = mediana(pe) - Math.min(...pe);
        const faixaQd  = Math.max(...qd) - Math.min(...qd);
        crit.split_step = { ok: subidaPe >= 0.05 && faixaQd >= 0.06, valor: null };
      }
    }

    // 2. Joelhos na carga: menor ângulo de joelho na preparação
    {
      const a = this.janela(t0, -800, -50).map(x => joelhoMin(x.p)).filter((v): v is number => v !== null);
      if (a.length < 3) crit.joelhos = { ok: null, valor: null };
      else {
        const min = Math.min(...a);
        crit.joelhos = { ok: min <= 150, valor: Math.round(min) };
      }
    }

    // 3. Giro de ombros: rotação da linha dos ombros (usa profundidade z)
    {
      const yaw = (a: Amostra) => {
        const rs = a.p[R.S], os = a.p[O.S];
        if (!vis(rs) || !vis(os)) return null;
        return (Math.atan2(rs.z - os.z, rs.x - os.x) * 180) / Math.PI;
      };
      const y0 = contato ? yaw(contato) : null;
      const prep = this.janela(t0, -700, -150).map(yaw).filter((v): v is number => v !== null);
      if (y0 === null || prep.length < 3) crit.giro_ombros = { ok: null, valor: null };
      else {
        const giro = Math.max(...prep.map(v => {
          let d = Math.abs(v - y0) % 360;
          if (d > 180) d = 360 - d;
          return d;
        }));
        crit.giro_ombros = giro > 120 ? { ok: null, valor: null } : { ok: giro >= 45, valor: Math.round(giro) };
      }
    }

    // 4. Terminação: pulso cruza para o outro lado e termina alto
    {
      const j = this.janela(t0, 100, 800);
      const pontos = j.map(a => {
        const s = ladoDoPulso(a.p, mao, tr);
        const w = a.p[R.W];
        const ms = vis(a.p[I.LS]) && vis(a.p[I.RS]) ? mid(a.p[I.LS], a.p[I.RS]) : null;
        const mh = vis(a.p[I.LH]) && vis(a.p[I.RH]) ? mid(a.p[I.LH], a.p[I.RH]) : null;
        if (s === null || !vis(w) || !ms || !mh) return null;
        return { s, alto: w.y < ms.y + 0.35 * tr, quadril: w.y > mh.y - 0.25 * tr };
      }).filter((v): v is { s: number; alto: boolean; quadril: boolean } => v !== null);
      if (pontos.length < 3) crit.terminacao = { ok: null, valor: null };
      else if (tipo === 'saque') crit.terminacao = { ok: pontos.some(q => q.quadril), valor: null };
      else if (tipo === 'backhand') crit.terminacao = { ok: pontos.some(q => q.s > 0.35 && q.alto), valor: null };
      else if (tipo === 'forehand') crit.terminacao = { ok: pontos.some(q => q.s < -0.15 && q.alto), valor: null };
      else {
        const s = pontos.map(q => q.s);
        crit.terminacao = { ok: Math.max(...s) - Math.min(...s) >= 0.5 && pontos.some(q => q.alto), valor: null };
      }
    }

    // 5. Equilíbrio no fim: tronco em pé e centrado sobre os pés. No saque o
    // corpo entra na quadra depois do contato, então mede-se mais tarde.
    {
      const sq = tipo === 'saque';
      const j = this.janela(t0, sq ? 600 : 350, sq ? 1400 : 900).map(a => {
        const p = a.p;
        if (![I.LS, I.RS, I.LH, I.RH, I.LA, I.RA].every(k => vis(p[k]))) return null;
        const ms = mid(p[I.LS], p[I.RS]), mh = mid(p[I.LH], p[I.RH]), ma = mid(p[I.LA], p[I.RA]);
        const inclin = (Math.atan2(Math.abs(ms.x - mh.x), Math.abs(mh.y - ms.y)) * 180) / Math.PI;
        const desvio = Math.abs(ms.x - ma.x) / tr;
        return { inclin, estavel: inclin <= 22 && desvio <= (sq ? 0.45 : 0.35) };
      }).filter((v): v is { inclin: number; estavel: boolean } => v !== null);
      if (j.length < 3) crit.equilibrio = { ok: null, valor: null };
      else crit.equilibrio = {
        ok: j.filter(q => q.estavel).length / j.length >= 0.6,
        valor: Math.round(mediana(j.map(q => q.inclin))),
      };
    }

    // 6. Recuperação: posição de espera antes do próximo golpe
    {
      const fim = Math.min(1700, prox !== null ? prox - t0 - 250 : 1700);
      const j = fim - 700 >= 300 ? this.janela(t0, 700, fim) : [];
      if (j.length < 4) crit.recuperacao = { ok: null, valor: null };
      else crit.recuperacao = {
        ok: j.some(a => {
          const p = a.p;
          if (![I.LS, I.RS, I.LH, I.RH, I.LA, I.RA, I.LW, I.RW].every(k => vis(p[k]))) return false;
          const ms = mid(p[I.LS], p[I.RS]), mh = mid(p[I.LH], p[I.RH]);
          const joelho = joelhoMin(p);
          const maosNaFrente = [p[I.LW], p[I.RW]].every(w => w.y > ms.y - 0.1 * tr && w.y < mh.y + 0.25 * tr);
          return dist(p[I.LA], p[I.RA]) / tr >= 0.45
            && joelho !== null && joelho <= 168
            && maosNaFrente
            && dist(p[I.LW], p[I.RW]) / tr <= 0.45;
        }),
        valor: null,
      };
    }

    // Esqueletos das três fases (para os cartões do relatório)
    const pose = (t: number) => {
      const a = this.maisProxima(t);
      return a ? a.p.map(q => [Math.round(q.x * 1000) / 1000, Math.round(q.y * 1000) / 1000, q.v >= VIS ? 1 : 0]) : [];
    };
    const fases = leituraBoa ? { prep: pose(t0 - 350), contato: pose(t0), term: pose(t0 + 450) } : null;

    return { t: t0, tipo, leituraBoa, crit, fases };
  }
}

// ---------------------------------------------------------------------------
// Resumo do bloco/sessão
// ---------------------------------------------------------------------------

export type StatusCriterio = 'bom' | 'atencao' | 'corrigir' | 'sem_dados';

export interface ResumoCriterio {
  id: CriterioId;
  pct: number | null;
  ok: number;
  n: number;
  valorMedio: number | null;
  status: StatusCriterio;
  confiavel: boolean;
}

export interface ResumoTreino {
  versao: 1;
  inicio_ms: number;
  duracao_s: number;
  mao: Mao;
  nivel: NivelTreino;
  vista: 'lateral' | 'diagonal' | 'frontal';
  escala?: number;
  golpes_total: number;
  golpes_validos: number;
  porTipo: Record<TipoGolpe, number>;
  criterios: Partial<Record<'todos' | TipoGolpe, ResumoCriterio[]>>;
  fases: { prep: number[][]; contato: number[][]; term: number[][] } | null;
}

function statusDe(pct: number | null): StatusCriterio {
  if (pct === null) return 'sem_dados';
  return pct >= 80 ? 'bom' : pct >= 60 ? 'atencao' : 'corrigir';
}

function confiavelNaVista(id: CriterioId, vista: ResumoTreino['vista']): boolean {
  if (id === 'giro_ombros') return false; // profundidade (z) de uma câmera só é ruidosa
  if (id === 'terminacao' || id === 'recuperacao') return vista !== 'lateral';
  return true;
}

function resumirCriterios(golpes: Golpe[], vista: ResumoTreino['vista']): ResumoCriterio[] {
  return CRITERIOS.map(c => {
    const r = golpes.map(g => g.crit[c.id]).filter(x => x.ok !== null);
    const ok = r.filter(x => x.ok).length;
    const pct = r.length >= 3 ? Math.round((ok / r.length) * 100) : null;
    const vals = r.map(x => x.valor).filter((v): v is number => v !== null);
    return {
      id: c.id,
      pct,
      ok,
      n: r.length,
      valorMedio: vals.length ? Math.round(mediana(vals)) : null,
      status: statusDe(pct),
      confiavel: confiavelNaVista(c.id, vista),
    };
  });
}

export function resumirTreino(
  golpes: Golpe[],
  opts: { inicio_ms: number; duracao_s: number; mao: Mao; nivel: NivelTreino; vista: ResumoTreino['vista']; escala?: number },
): ResumoTreino {
  const validos = golpes.filter(g => g.leituraBoa);
  const porTipo: Record<TipoGolpe, number> = { forehand: 0, backhand: 0, saque: 0, indefinido: 0 };
  validos.forEach(g => { porTipo[g.tipo]++; });

  const criterios: ResumoTreino['criterios'] = { todos: resumirCriterios(validos, opts.vista) };
  (['forehand', 'backhand', 'saque'] as TipoGolpe[]).forEach(t => {
    const gs = validos.filter(g => g.tipo === t);
    if (gs.length >= 3) criterios[t] = resumirCriterios(gs, opts.vista);
  });

  // Golpe representativo: o de leitura boa com mais critérios no padrão
  const rep = [...validos].filter(g => g.fases)
    .sort((a, b) => Object.values(b.crit).filter(x => x.ok).length - Object.values(a.crit).filter(x => x.ok).length)[0];

  return {
    versao: 1,
    ...opts,
    golpes_total: golpes.length,
    golpes_validos: validos.length,
    porTipo,
    criterios,
    fases: rep?.fases ?? null,
  };
}

// ---------------------------------------------------------------------------
// Parecer automático (texto)
// ---------------------------------------------------------------------------

export function gerarParecer(r: ResumoTreino): string {
  const nome = (id: CriterioId) => CRITERIOS.find(c => c.id === id)!.nome;
  const linhas: string[] = [];

  const tipos = ([['forehand', 'forehand'], ['backhand', 'backhand'], ['saque', 'saque']] as const)
    .filter(([k]) => r.porTipo[k] > 0)
    .map(([k, l]) => `${r.porTipo[k]} ${l}${r.porTipo[k] > 1 ? 's' : ''}`);
  linhas.push(`Foram lidos ${r.golpes_total} golpes, ${r.golpes_validos} com leitura boa${tipos.length ? ` (${tipos.join(', ')})` : ''}.`);

  if (r.escala !== undefined && r.escala > 0 && r.escala < 0.05) {
    linhas.push('Você aparece pequeno no vídeo, o que reduz a precisão. Aproxime o celular (uns 5 a 8 metros) mantendo o corpo inteiro no quadro.');
  }
  if (r.golpes_validos < 8) {
    linhas.push('Poucos golpes com leitura boa. Para um resultado mais confiável, deixe o celular parado, a uns 6 a 10 metros, com o corpo inteiro no quadro (dos pés à cabeça).');
  }

  const todos = r.criterios.todos ?? [];
  const fortes = todos.filter(c => c.status === 'bom' && c.confiavel);
  if (fortes.length) linhas.push(`Pontos fortes: ${fortes.map(c => nome(c.id).toLowerCase()).join(', ')}.`);

  const faltando = todos
    .filter(c => (c.status === 'atencao' || c.status === 'corrigir') && c.confiavel)
    .sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0));
  if (faltando.length) {
    linhas.push('');
    linhas.push('O que falta para o padrão técnico:');
    faltando.forEach((c, i) => {
      const def = CRITERIOS.find(x => x.id === c.id)!;
      let extra = '';
      if (c.id === 'joelhos' && c.valorMedio !== null) extra = c.valorMedio <= 145
        ? ` Na média seu joelho chega a ${c.valorMedio}°, dentro do padrão; o que pesa são os golpes em que a perna fica quase esticada (acima de 150°).`
        : ` Seu joelho chegou em média a ${c.valorMedio}°; o correto é entre 120° e 145°.`;
      if (c.id === 'terminacao' && r.porTipo.saque > 0) extra = ' No saque, o braço desce até o quadril do lado oposto.';
      if (c.id === 'equilibrio' && c.valorMedio !== null) extra = ` Inclinação média do tronco no fim: ${c.valorMedio}°.`;
      linhas.push(`${i + 1}. ${def.nome} (${c.pct}% dos golpes no padrão). ${def.dica}${extra}`);
    });
  } else if (todos.some(c => c.pct !== null)) {
    linhas.push('Todos os critérios com leitura confiável estão no padrão. Continue assim.');
  }

  const fracos = todos.filter(c => !c.confiavel && c.pct !== null);
  if (fracos.length) {
    linhas.push('');
    linhas.push(`Só informativo (leitura fraca nesta posição do celular): ${fracos.map(c => nome(c.id).toLowerCase()).join(', ')}.`);
  }

  return linhas.join('\n');
}
