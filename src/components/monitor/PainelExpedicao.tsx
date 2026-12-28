import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { CartaoFull } from "./PainelFull";

// ============================================================================
// Painel da expedição para a TV (10/dez/2026, pedido do dono; proposta aprovada em
// https://claude.ai/artifact/Cy1pgzkKjiWMtAw9FSdQTS). É um dos painéis de /monitor (a moldura,
// a tela cheia e as abas ficam em src/routes/monitor.tsx), relido a cada 15 s. Tudo vem da função expedicao_tv() do banco:
// cortes por envio (expedicao_corte), embalados do dia (separacao_log), fila e pedidos com
// problema (fora do Tiny, sem nota, sem etiqueta, impressão com erro). Aqui só se desenha.
// ============================================================================

const INTERVALO_MS = 15_000;

type Corte = {
  grupo: string; nome: string; sigla: string; hora: string; corte_em: string;
  embalados: number; embalados_ate_corte: number;
  pendentes: number; prontos: number; aguardando: number; travados: number;
  // "do dia" = prazo de envio até hoje (sem prazo fora da Shopee: pago antes do corte)
  dia: number; dia_separar: number; dia_aguardando: number; dia_travados: number; dia_vencidos: number;
  depois: number; sem_prazo: number; flex: number;
};
type Painel = {
  agora: string;
  prazos: { importacao_min: number; etiqueta_min: number };
  cortes: Corte[];
  outros: { pendentes: number; embalados: number };
  embalados: {
    pedidos: number; unidades: number; ultima_hora: number; ontem_hora: number;
    por_hora: Array<{ h: number; n: number }>; ontem_por_hora: Array<{ h: number; n: number }>;
    pessoas: Array<{ nome: string; pedidos: number; unidades: number; ultimo: string }>;
    ultimos: Array<{ em: string; quem: string | null; produto: string | null; unidades: number | null; grupo: string }>;
  };
  fila: { pendentes: number; prontos: number; impressos: number; aguardando: number; falta_finalizar?: number };
  problemas: {
    total: number; nao_importado: number; tiny_nao_aprovou: number; sem_nota: number;
    shopee_nao_liberou: number; shopee_recusou: number; impressao: number;
  };
  atencao: {
    prazo_vencido: number; vence_hoje: number; falta_estoque: number; cancelados_na_fila: number;
    cancela_hoje: number; cancela_amanha: number; cancela_amanha_fila: number; ml_programados: number;
  };
};

const n = (v: unknown) => Number(v ?? 0) || 0;
const fmt = (v: unknown) => n(v).toLocaleString("pt-BR");
const SP = "America/Sao_Paulo";
const horaSP = (d: Date | string) =>
  new Date(d).toLocaleTimeString("pt-BR", { timeZone: SP, hour: "2-digit", minute: "2-digit" });
const horaCheiaSP = (d: Date) => Number(d.toLocaleString("en-US", { timeZone: SP, hour: "2-digit", hour12: false })) % 24;

function duracao(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h${String(r).padStart(2, "0")}` : `${h}h`;
}
function prazoTexto(min: number): string {
  if (min % 60 === 0) return min === 60 ? "1 hora" : `${min / 60} horas`;
  return `${min} min`;
}

// Logo do marketplace de cada corte (o nome do cartão diz o tipo de envio: Entrega Rápida × Shopee Express, Flex × normal).
const LOGO_GRUPO: Record<string, { src: string; alt: string }> = {
  ER: { src: "/logos/shopee-icon.png", alt: "Shopee" },
  SPX: { src: "/logos/shopee-icon.png", alt: "Shopee" },
  ML: { src: "/logos/ml-icon.png", alt: "Mercado Livre" },
  ML_FLEX: { src: "/logos/ml-icon.png", alt: "Mercado Livre" },
  TIKTOK: { src: "/logos/tiktok-icon.png", alt: "TikTok" },
};

// Período do bloco "Quem embalou" (15/dez, pedido do dono). "Hoje" usa o expedicao_tv;
// os outros leem expedicao_embaladores(p_de, p_ate) do banco.
type PeriodoEmb = "hoje" | "ontem" | "7d" | "mes" | "mes_ant";
const PERIODOS_EMB: Array<[PeriodoEmb, string]> = [["hoje", "Hoje"], ["ontem", "Ontem"], ["7d", "7 dias"], ["mes", "Mês"], ["mes_ant", "Mês passado"]];
function diaSP(d: Date): string { return d.toLocaleDateString("en-CA", { timeZone: SP }); }
function intervaloEmb(p: PeriodoEmb, agora: Date): [string, string] {
  const hoje = diaSP(agora);
  const [y, m] = hoje.split("-").map(Number);
  const menos = (dias: number) => diaSP(new Date(agora.getTime() - dias * 86_400_000));
  if (p === "ontem") return [menos(1), menos(1)];
  if (p === "7d") return [menos(6), hoje];
  if (p === "mes") return [`${y}-${String(m).padStart(2, "0")}-01`, hoje];
  if (p === "mes_ant") {
    const ya = m === 1 ? y - 1 : y, ma = m === 1 ? 12 : m - 1;
    const ult = new Date(Date.UTC(ya, ma, 0)).getUTCDate();
    return [`${ya}-${String(ma).padStart(2, "0")}-01`, `${ya}-${String(ma).padStart(2, "0")}-${String(ult).padStart(2, "0")}`];
  }
  return [hoje, hoje];
}
type Pessoa = { nome: string; pedidos: number; unidades: number; ultimo: string; dias?: number };

/** "Quem embalou" com filtro de período. */
function QuemEmbalou({ hoje, agora }: { hoje: Pessoa[]; agora: Date }) {
  const [per, setPer] = useState<PeriodoEmb>("hoje");
  const idx = PERIODOS_EMB.findIndex(([id]) => id === per);
  const [de, ate] = intervaloEmb(per, agora);
  const q = useQuery({
    queryKey: ["tv-expedicao", "embaladores", de, ate],
    enabled: per !== "hoje",
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("expedicao_embaladores" as never, { p_de: de, p_ate: ate } as never);
      if (error) throw new Error(error.message);
      return data as unknown as { pedidos: number; unidades: number; pessoas: Pessoa[] };
    },
  });
  const pessoas = per === "hoje" ? hoje : q.data?.pessoas ?? [];
  const maior = Math.max(1, ...pessoas.map((x) => n(x.pedidos)));
  const total = pessoas.reduce((a, x) => a + n(x.pedidos), 0);
  const varios = per !== "hoje" && per !== "ontem";
  return (
    <div className="tvx-cx">
      <div className="tvx-rot-linha">
        <p className="tvx-rot">Quem embalou{total > 0 ? ` · ${fmt(total)}` : ""}</p>
        <div className="tvx-per">
          <button type="button" aria-label="Período anterior" disabled={idx === PERIODOS_EMB.length - 1} onClick={() => setPer(PERIODOS_EMB[idx + 1][0])}>‹</button>
          <span>{PERIODOS_EMB[idx][1]}</span>
          <button type="button" aria-label="Período seguinte" disabled={idx === 0} onClick={() => setPer(PERIODOS_EMB[idx - 1][0])}>›</button>
        </div>
      </div>
      <div className="tvx-lista">
        {per !== "hoje" && q.isLoading && <div className="tvx-nada">Carregando…</div>}
        {per !== "hoje" && q.isError && <div className="tvx-nada">Não consegui ler: {(q.error as Error)?.message}</div>}
        {!(per !== "hoje" && (q.isLoading || q.isError)) && pessoas.length === 0 && <div className="tvx-nada">Ninguém embalou neste período.</div>}
        {pessoas.slice(0, 6).map((pe) => (
          <div className="tvx-pes" key={pe.nome}>
            <div className="tvx-nome">
              <span>{pe.nome}</span>
              <small>{fmt(pe.unidades)} un · {varios ? `${fmt(pe.dias ?? 0)} dia(s)` : horaSP(pe.ultimo)}</small>
              <b>{fmt(pe.pedidos)}</b>
            </div>
            <div className="tvx-trilho"><span style={{ width: `${(n(pe.pedidos) / maior) * 100}%` }} /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

function LogoGrupo({ grupo, className }: { grupo: string; className: string }) {
  const l = LOGO_GRUPO[grupo];
  if (!l) return <span className={className + " sem"} />;
  return <img className={className} src={l.src} alt={l.alt} />;
}

export function PainelExpedicao({ abas }: { abas: ReactNode }) {
  const q = useQuery({
    queryKey: ["tv-expedicao"],
    queryFn: async (): Promise<{ dados: Painel; lidoEm: number }> => {
      const { data, error } = await supabaseExternal.rpc("expedicao_tv");
      if (error) throw new Error(error.message);
      return { dados: data as unknown as Painel, lidoEm: Date.now() };
    },
    refetchInterval: INTERVALO_MS,
    refetchIntervalInBackground: true,
    refetchOnMount: "always",
    refetchOnReconnect: true,
    staleTime: 0,
    retry: 0,
  });

  // relógio da tela (1 s): hora, contagem dos cortes e o "atualizado há"
  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setAgora(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const d = q.data?.dados;
  const lidoEm = q.data?.lidoEm ?? 0;
  const segundos = lidoEm ? Math.max(0, Math.round((agora.getTime() - lidoEm) / 1000)) : null;
  const semSinal = segundos != null && segundos > 60;

  if (!d) {
    return (
      <div className="tvx-tela tvx-vazia">
        {abas}
        {q.isError
          ? <><b>Não consegui ler o painel.</b><span>{(q.error as Error)?.message}</span><span>Nova tentativa a cada 15 segundos.</span></>
          : <span>Carregando o painel da expedição…</span>}
      </div>
    );
  }

  const dataExtenso = agora.toLocaleDateString("pt-BR", { timeZone: SP, weekday: "long", day: "numeric", month: "long" });
  const dif = n(d.embalados.pedidos) - n(d.embalados.ontem_hora);
  const p = d.problemas;
  // [rótulo, quantidade, chave da lista que abre numa nova aba]
  const motivos: Array<[string, number, string]> = [
    ["Não importados ou sem aprovação no Tiny", n(p.nao_importado) + n(p.tiny_nao_aprovou), "tiny"],
    [`Sem nota fiscal há mais de ${prazoTexto(n(d.prazos.etiqueta_min))}`, n(p.sem_nota), "sem_nota"],
    ["Com nota, Shopee não liberou o envio", n(p.shopee_nao_liberou), "shopee_nao_liberou"],
    ["Envio liberado, etiqueta não gerada", n(p.shopee_recusou), "shopee_recusou"],
    ["Impressão com erro ou presa", n(p.impressao), "impressao"],
  ];
  const a = d.atencao;
  // Números do dia: só os pedidos com prazo de envio até hoje (a conta vem pronta do banco, por corte).
  const doDia = d.cortes.reduce(
    (acc, c) => {
      acc.falta += n(c.dia);
      acc.separar += n(c.dia_separar);
      return acc;
    },
    { falta: n(d.outros.pendentes), separar: 0 },
  );

  return (
      <div className="tvx-tela exp">
        <div className="tvx-topo">
          <div className="tvx-esq">{abas}<span className="tvx-data">{dataExtenso}</span></div>
          <div className="tvx-dir">
            <span className={"tvx-vivo" + (semSinal || q.isError ? " ruim" : "")}>
              <i />
              {q.isError || semSinal
                ? `sem atualizar há ${duracao((segundos ?? 0) / 60)}`
                : segundos == null || segundos < 2 ? "atualizado agora" : `atualizado há ${segundos} s`}
            </span>
            <span className="tvx-relogio">{horaSP(agora)}</span>
          </div>
        </div>

        <div className="tvx-avisos">
          <div className="tvx-aviso alerta"><b>!</b><span>NÃO IMPRIMIR MUITAS TAGS DE UMA VEZ</span></div>
          <div className="tvx-aviso info"><b>!</b><span>Cada um use seu próprio usuário: o embalado fica no nome de quem está logado.</span></div>
        </div>

        <div className="tvx-linha tvx-l1" style={{ gridTemplateColumns: `repeat(${Math.max(1, d.cortes.length)}, 1fr)` }}>
          {d.cortes.map((c) => <CartaoCorte key={c.grupo} c={c} agora={agora} />)}
        </div>

        <div className="tvx-linha tvx-l2">
          <div className="tvx-cx tvx-heroi">
            <p className="tvx-rot">Embalados hoje</p>
            <div className="tvx-gigante">{fmt(d.embalados.pedidos)}<small>pedidos</small></div>
            <div className="tvx-sub">
              <b>{fmt(d.embalados.unidades)}</b> unidades · ontem a esta hora: <b>{fmt(d.embalados.ontem_hora)}</b>{" "}
              {dif !== 0 && <span className={dif > 0 ? "tvx-sobe" : "tvx-desce"}>{dif > 0 ? "▲" : "▼"} {fmt(Math.abs(dif))}</span>}
            </div>
            <div className="tvx-ritmo">
              <span><b>{fmt(d.embalados.ultima_hora)}</b>na última hora</span>
              <span><b>{fmt(doDia.falta)}</b>do dia, falta embalar</span>
              <span><b>{fmt(doDia.separar)}</b>a separar agora</span>
              {n(d.fila.falta_finalizar) > 0 && <span className="tvx-ff"><b>{fmt(d.fila.falta_finalizar)}</b>embalados, falta finalizar a TAG</span>}
            </div>
          </div>

          <div className={"tvx-cx tvx-alerta" + (n(p.total) === 0 ? " limpo" : "")}>
            <p className="tvx-rot">Pedidos com problema</p>
            <div className="tvx-topo2">
              <div className="tvx-num">{fmt(p.total)}</div>
              <span>{n(p.total) === 0 ? <>nenhum pedido<br />travado agora</> : <>passaram do prazo normal<br />e não dá para separar</>}</span>
            </div>
            <ul className="tvx-motivos">
              {motivos.map(([rot, v, chave]) => (
                <li key={rot} className={v ? "clica" : "zero"} title={v ? "Abrir a lista destes pedidos numa nova aba" : undefined}
                  onClick={v ? () => window.open(`/monitor-problemas?motivo=${chave}`, "_blank", "noopener") : undefined}>
                  <span>{rot}</span><b>{fmt(v)}</b>
                </li>
              ))}
            </ul>
          </div>

          <GraficoHoras d={d} agora={agora} />
        </div>

        <div className="tvx-linha tvx-l3 com-full">
          <QuemEmbalou hoje={d.embalados.pessoas} agora={agora} />

          <div className="tvx-cx">
            <p className="tvx-rot">Últimos embalados</p>
            <ul className="tvx-fluxo">
              {d.embalados.ultimos.length === 0 && <li className="tvx-nada">Nenhum pedido embalado ainda hoje.</li>}
              {d.embalados.ultimos.slice(0, 5).map((u, i) => (
                <li key={u.em + i}>
                  <span className="h">{horaSP(u.em)}</span>
                  <LogoGrupo grupo={u.grupo} className="tvx-logo-p" />
                  <span className="p">{u.quem || "—"}</span>
                  <span className="n">{u.produto || "Pedido com vários produtos"}</span>
                  <span className="x">{fmt(u.unidades)} un</span>
                </li>
              ))}
            </ul>
          </div>

          <CartaoFull agora={agora} />

          <div className="tvx-cx">
            <p className="tvx-rot">Pede atenção</p>
            <div className="tvx-tres">
              <Mini valor={n(a.prazo_vencido)} tom="verm" leg="com prazo de envio vencido" />
              {n(a.cancela_hoje) > 0
                ? <Mini valor={n(a.cancela_hoje)} tom="verm" leg="cancelam hoje se não saírem" />
                : <Mini valor={n(a.cancela_amanha)} tom="amb" leg={`cancelam amanhã (${fmt(a.cancela_amanha_fila)} ainda na fila)`} />}
              {n(a.cancelados_na_fila) > 0
                ? <Mini valor={n(a.cancelados_na_fila)} tom="amb" leg="cancelados que ainda estão na fila" />
                : <Mini valor={n(a.falta_estoque)} tom="amb" leg="com falta de estoque" />}
            </div>
          </div>
        </div>
      </div>
  );
}

function Mini({ valor, tom, leg }: { valor: number; tom: "verm" | "amb"; leg: string }) {
  return (
    <div className="tvx-mini">
      <div className={"tvx-num " + (valor > 0 ? `c-${tom}` : "c-zero")}>{fmt(valor)}</div>
      <div className="tvx-leg">{leg}</div>
    </div>
  );
}

function CartaoCorte({ c, agora }: { c: Corte; agora: Date }) {
  const corte = new Date(c.corte_em).getTime();
  const minutos = (corte - agora.getTime()) / 60000;
  const passou = minutos <= 0;

  // Número grande = pedidos do DIA: prazo de envio até hoje e ainda não embalados.
  // Os de prazo mais à frente e os que a Shopee ainda não deu prazo ficam na linha pequena.
  const falta = n(c.dia);
  const prontos = n(c.dia_separar);
  const aguard = n(c.dia_aguardando);
  const trav = n(c.dia_travados);
  const vencidos = n(c.dia_vencidos);
  const semPrazo = n(c.sem_prazo);
  const depois = Math.max(0, n(c.depois) - semPrazo);
  const emb = n(c.embalados);
  const semMovimento = emb === 0 && n(c.pendentes) === 0;

  let estado = "antes";
  let oque = "faltam para o corte";
  let tempo = `corte em ${duracao(minutos)}`;
  if (passou) {
    tempo = `corte passou há ${duracao(-minutos)}`;
    if (falta > 0) { estado = "ruim"; oque = falta === 1 ? "ficou para trás" : "ficaram para trás"; }
    else if (semMovimento) { estado = "vazio"; oque = "sem pedidos hoje"; }
    else { estado = "ok"; oque = "nada do dia ficou para trás"; }
  } else if (falta === 0) {
    estado = semMovimento ? "vazio" : "ok";
    oque = semMovimento ? "sem pedidos até agora" : "tudo do dia embalado";
  } else if (minutos <= 30) {
    estado = "perto";
    if (falta === 1) oque = "falta para o corte";
  } else if (falta === 1) oque = "falta para o corte";

  const total = emb + prontos + aguard + trav || 1;
  const partes: Array<[string, number]> = [["b-verde", emb], ["b-roxo", prontos], ["b-amb", aguard], ["b-verm", trav]];

  const extras: string[] = [];
  if (vencidos > 0) extras.push(`${fmt(vencidos)} com prazo vencido`);
  if (aguard > 0) extras.push(`${fmt(aguard)} aguardando etiqueta`);
  if (depois > 0) extras.push(`+ ${fmt(depois)} com prazo a partir de amanhã`);
  if (semPrazo > 0) extras.push(`+ ${fmt(semPrazo)} sem prazo, a Shopee não liberou`);
  const extra = extras.join(" · ");

  return (
    <div className={`tvx-cx tvx-corte ${estado}`}>
      <div className="tvx-cab">
        <LogoGrupo grupo={c.grupo} className="tvx-logo" />
        <span className="tvx-titulo">
          <span className="tvx-nome">{c.nome}</span>
          <span className="tvx-hora">corte {c.hora.replace(":", "h")}</span>
        </span>
      </div>
      <div className="tvx-meio">
        <div className="tvx-num">{fmt(falta)}</div>
        <div className="tvx-oque">{oque}<small>{tempo}</small></div>
      </div>
      <div className="tvx-barra">
        {partes.map(([cls, v]) => v > 0 && <span key={cls} className={cls} style={{ width: `${(v / total) * 100}%` }} />)}
      </div>
      <div className="tvx-det">
        <b>{fmt(emb)}</b> embalados · <b>{fmt(prontos)}</b> a separar{trav > 0 && <> · <b>{fmt(trav)}</b> travados</>}
      </div>
      <div className="tvx-novos">{extra}</div>
    </div>
  );
}

function GraficoHoras({ d, agora }: { d: Painel; agora: Date }) {
  const { horas, hoje, ontem, teto } = useMemo(() => {
    const hj = new Map(d.embalados.por_hora.map((x) => [n(x.h), n(x.n)]));
    const on = new Map(d.embalados.ontem_por_hora.map((x) => [n(x.h), n(x.n)]));
    const chaves = [...hj.keys(), ...on.keys()];
    const de = Math.min(7, ...chaves);
    const ate = Math.max(18, ...chaves);
    const hs: number[] = [];
    for (let h = de; h <= ate; h++) hs.push(h);
    const maior = Math.max(10, ...hj.values(), ...on.values());
    return { horas: hs, hoje: hj, ontem: on, teto: maior * 1.12 };
  }, [d.embalados.por_hora, d.embalados.ontem_por_hora]);

  const hAgora = horaCheiaSP(agora);
  // traço de cada corte dentro da coluna da hora (12h30 = meio da coluna das 12h)
  const cortesPorHora = new Map<number, number[]>();
  for (const c of d.cortes) {
    const [h, m] = c.hora.split(":").map(Number);
    cortesPorHora.set(h, [...(cortesPorHora.get(h) ?? []), m]);
  }
  const colunas = { gridTemplateColumns: `repeat(${horas.length}, 1fr)` };

  return (
    <div className="tvx-cx">
      <div className="tvx-cab2">
        <p className="tvx-rot">Embalados por hora</p>
        <div className="tvx-graf-leg"><span><i className="q" />hoje</span><span><i className="t" />ontem</span><span>┊ cortes</span></div>
      </div>
      <div className="tvx-graf" style={colunas}>
        {horas.map((h) => {
          const v = hoje.get(h) ?? 0;
          const o = ontem.get(h);
          return (
            <div key={h} className={"tvx-col" + (h === hAgora ? " agora" : "") + (v ? "" : " vazia")}>
              {[...new Set(cortesPorHora.get(h) ?? [])].map((m) => <div key={m} className="ct" style={{ left: `${(m / 60) * 100}%` }} />)}
              <div className="v">{v}</div>
              <div className="b" style={{ height: `${(v / teto) * 82}%` }} />
              {o != null && h <= hAgora && <div className="o" style={{ bottom: `${(o / teto) * 82}%` }} />}
            </div>
          );
        })}
      </div>
      <div className="tvx-horas" style={colunas}>
        {horas.map((h) => <div key={h} className={h === hAgora ? "agora" : undefined}>{h}h</div>)}
      </div>
    </div>
  );
}
