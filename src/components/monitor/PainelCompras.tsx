import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabaseExternal } from "@/integrations/supabase/external-client";

// ============================================================================
// Monitor › Compras e recebimento (10/dez/2026, pedido do dono; proposta em
// https://claude.ai/artifact/JU5yzFEiWmAWBbvF2TgXwj). Ordens de compra × notas dos fornecedores,
// previsão de entrega e o que falta em cada ordem (conferência, estoque, contas a pagar, custo).
// Tudo vem de compras_monitor() — que NÃO devolve nenhum valor em R$ (a tela fica exposta na TV).
// Lido ao abrir; depois só de 3 em 3 horas ou no botão "Atualizar". Só mostra: nada é lançado por aqui.
// ============================================================================

const RELER_MS = 3 * 60 * 60 * 1000;
const POR_PAGINA = 11;
const TROCA_PAGINA_MS = 12_000;

type Passo = "ok" | "agora" | "ruim" | "depois" | "na";
type Ordem = {
  tiny_id: string; rotulo: string; fornecedor: string; status: string; grupo: number; materia_prima: boolean;
  data_prevista: string | null; atraso_dias: number; dias_para: number | null; recebido_em: string | null;
  tem_nf: boolean; nf: string | null; nf_em: string | null; itens: number; conferidos: number;
  nota_x_pedido: "igual" | "maior" | "menor" | "itens" | null; passos: Passo[]; falta: string[];
};
type Dados = {
  lido_em: string;
  contadores: {
    a_caminho: number; a_caminho_com_nota: number; atrasadas: number; maior_atraso_dias: number;
    falta_conferir: number; conferir_mais_antiga: { rotulo: string; fornecedor: string; dias: number } | null;
    divergentes: number; falta_estoque: number; falta_contas: number; falta_custo: number;
    notas_sem_ordem: number; notas_pequenas: number; pedido_x_nota: number;
  };
  ordens: Ordem[];
  chegadas: Array<{ data: string; dias_para: number; rotulo: string; fornecedor: string; tem_nf: boolean; nf: string | null }>;
  notas_sem_ordem: Array<{ dia: string; fornecedor: string; numero: string; origem: string }>;
  pedido_x_nota: Array<{ ordem: string; fornecedor: string; nf: string; sentido: "maior" | "menor"; itens_divergentes: number; itens_total: number }>;
};

const n = (v: unknown) => Number(v ?? 0) || 0;
const SP = "America/Sao_Paulo";
const horaSP = (d: Date | string) => new Date(d).toLocaleTimeString("pt-BR", { timeZone: SP, hour: "2-digit", minute: "2-digit" });
/** dd/mm de uma data pura (AAAA-MM-DD) ou de um instante em Brasília. */
function diaMes(iso: string | null | undefined): string {
  if (!iso) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: SP, day: "2-digit", month: "2-digit" });
}
const SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
function diaSemana(iso: string): string {
  const [a, m, d] = iso.split("-").map(Number);
  return SEMANA[new Date(Date.UTC(a, m - 1, d)).getUTCDay()];
}
/** Nome curto do fornecedor: tira o sufixo de razão social para caber na TV. */
function curto(nome: string): string {
  const s = (nome || "").replace(/\s+/g, " ").trim();
  const limpo = s
    .replace(/\b(INDUSTRIA|IND\.?|COMERCIO|COM\.?|E|DE|DOS|DAS|DO|DA|LTDA|LIMITADA|EIRELI|ME|EPP|S\/?A|ATACADISTA|PRODUTOS?|PRODS|PARA|ANIMAIS|TECNOLOGIA|EM|EMBALAGENS|PLASTICAS|BRASIL|BRAZIL|LT)\b\.?/gi, " ")
    .replace(/\s+/g, " ").trim();
  const base = (limpo.length >= 3 ? limpo : s).replace(/\s+\p{L}$/u, "");
  return base.toLowerCase().replace(/(^|[\s·-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
}

const FALTA: Record<string, string> = {
  chegar: "Chegar", conferir: "Conferir", divergencia: "Resolver divergência", nota: "Ligar a nota",
  estoque: "Estoque", contas: "Contas", custo: "Custo",
};
const NOTA_X: Record<string, string> = { maior: "maior que o pedido", menor: "menor que o pedido", itens: "itens diferentes" };

export function PainelCompras({ abas }: { abas: ReactNode }) {
  const q = useQuery({
    queryKey: ["monitor-compras"],
    queryFn: async (): Promise<Dados> => {
      const { data, error } = await supabaseExternal.rpc("compras_monitor");
      if (error) throw new Error(error.message);
      return data as unknown as Dados;
    },
    refetchOnMount: "always",
    refetchInterval: RELER_MS,
    refetchIntervalInBackground: true,
    staleTime: 0,
    retry: 1,
  });

  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setAgora(new Date()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  // a lista troca de página sozinha quando não cabe tudo
  const total = q.data?.ordens.length ?? 0;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const [pagina, setPagina] = useState(0);
  useEffect(() => {
    if (paginas <= 1) { setPagina(0); return; }
    const t = window.setInterval(() => setPagina((p) => (p + 1) % paginas), TROCA_PAGINA_MS);
    return () => window.clearInterval(t);
  }, [paginas]);

  const d = q.data;
  if (!d) {
    return (
      <div className="tvx-tela tvx-vazia">
        {abas}
        {q.isError
          ? <><b>Não consegui ler o monitor de compras.</b><span>{(q.error as Error)?.message}</span>
              <button type="button" className="tvx-atualizar" onClick={() => void q.refetch()}>Tentar de novo</button></>
          : <span>Carregando compras e recebimento…</span>}
      </div>
    );
  }

  const c = d.contadores;
  const dataExtenso = agora.toLocaleDateString("pt-BR", { timeZone: SP, weekday: "long", day: "numeric", month: "long" });
  const pag = Math.min(pagina, paginas - 1);
  const visiveis = d.ordens.slice(pag * POR_PAGINA, (pag + 1) * POR_PAGINA);

  return (
    <div className="tvx-tela cmp">
      <div className="tvx-topo">
        <div className="tvx-esq">{abas}<span className="tvx-data">{dataExtenso}</span></div>
        <div className="tvx-dir">
          <span className={"tvx-vivo" + (q.isError ? " ruim" : "")}>
            <i />{q.isError ? "não consegui atualizar" : `lido às ${horaSP(d.lido_em)}`}
          </span>
          <button type="button" className="tvx-atualizar" onClick={() => void q.refetch()} disabled={q.isFetching}>
            {q.isFetching ? "Atualizando…" : "Atualizar"}
          </button>
          <span className="tvx-relogio">{horaSP(agora)}</span>
        </div>
      </div>

      <div className="tvx-cont">
        <div className="tvx-cx">
          <p className="tvx-rot">A caminho</p>
          <div className={"tvx-num " + (n(c.a_caminho) ? "c-roxo" : "c-zero")}>{n(c.a_caminho)}</div>
          <div className="tvx-leg">{n(c.a_caminho) === 1 ? "ordem" : "ordens"} · <b>{n(c.a_caminho_com_nota)}</b> já com nota emitida</div>
        </div>
        <div className={"tvx-cx" + (n(c.atrasadas) ? " ruim" : "")}>
          <p className="tvx-rot">Entrega atrasada</p>
          <div className={"tvx-num " + (n(c.atrasadas) ? "c-verm" : "c-zero")}>{n(c.atrasadas)}</div>
          <div className="tvx-leg">{n(c.atrasadas)
            ? <>passaram da previsão<br />a mais antiga há <b>{n(c.maior_atraso_dias)} dias</b></>
            : "nenhuma ordem passou da previsão"}</div>
        </div>
        <div className="tvx-cx">
          <p className="tvx-rot">Chegou, falta conferir</p>
          <div className={"tvx-num " + (n(c.falta_conferir) ? "c-amb" : "c-zero")}>{n(c.falta_conferir)}</div>
          <div className="tvx-leg">{c.conferir_mais_antiga
            ? <>{c.conferir_mais_antiga.rotulo} {curto(c.conferir_mais_antiga.fornecedor)}<br />parada há <b>{n(c.conferir_mais_antiga.dias)} dias</b></>
            : "nada esperando conferência"}</div>
        </div>
        <div className="tvx-cx">
          <p className="tvx-rot">Com divergência</p>
          <div className={"tvx-num " + (n(c.divergentes) ? "c-amb" : "c-zero")}>{n(c.divergentes)}</div>
          <div className="tvx-leg">conferidas com diferença,<br />esperando resolver</div>
        </div>
        <div className="tvx-cx">
          <p className="tvx-rot">Falta lançar</p>
          <div className="tvx-trio">
            <div><div className={"tvx-num " + (n(c.falta_estoque) ? "c-amb" : "c-zero")}>{n(c.falta_estoque)}</div><small>estoque</small></div>
            <div><div className={"tvx-num " + (n(c.falta_contas) ? "c-amb" : "c-zero")}>{n(c.falta_contas)}</div><small>contas</small></div>
            <div><div className={"tvx-num " + (n(c.falta_custo) ? "c-amb" : "c-zero")}>{n(c.falta_custo)}</div><small>custo</small></div>
          </div>
        </div>
        <div className="tvx-cx">
          <p className="tvx-rot">Notas sem ordem</p>
          <div className={"tvx-num " + (n(c.notas_sem_ordem) ? "c-amb" : "c-zero")}>{n(c.notas_sem_ordem)}</div>
          <div className="tvx-leg">de fornecedor, nos últimos 30 dias,<br />sem ordem de compra ligada</div>
        </div>
      </div>

      <div className="tvx-corpo">
        <div className="tvx-cx">
          <p className="tvx-rot">Ordens em andamento · {total}</p>
          <div className="tvx-cab-l">
            <span>Ordem</span><span>Fornecedor · nota</span><span>Previsão</span>
            <span className="tvx-passos-cab"><span>Pedido</span><span>Nota</span><span>Conf.</span><span>Estoq.</span><span>Contas</span><span>Custo</span></span>
            <span>O que falta</span>
          </div>
          <div className="tvx-linhas">
            {total === 0 && <div className="tvx-nada" style={{ padding: "1em 0" }}>Nenhuma ordem em andamento.</div>}
            {visiveis.map((o) => <LinhaOrdem key={o.tiny_id} o={o} />)}
          </div>
          <div className="tvx-rodape-l">
            <span className="tvx-leg-p">
              <span><i className="tvx-p ok" />feito</span><span><i className="tvx-p agora" />falta fazer</span>
              <span><i className="tvx-p ruim" />problema</span><span><i className="tvx-p" />ainda não</span><span>– não se aplica</span>
            </span>
            <span>{paginas > 1 ? `página ${pag + 1} de ${paginas} · troca sozinha` : `${total} ${total === 1 ? "ordem" : "ordens"}`}</span>
          </div>
        </div>

        <div className="tvx-lado">
          <div className="tvx-cx">
            <p className="tvx-rot">Chegadas previstas · 14 dias</p>
            <ul className="tvx-itens">
              {d.chegadas.length === 0 && <li className="tvx-nada">Nenhuma entrega prevista.</li>}
              {d.chegadas.slice(0, 4).map((x) => (
                <li key={x.rotulo}>
                  <span className={"q" + (n(x.dias_para) <= 2 ? " c-amb" : "")}>{n(x.dias_para) === 0 ? "hoje" : `${diaSemana(x.data)} ${diaMes(x.data)}`}</span>
                  <span className="n">{curto(x.fornecedor)} <small>· {x.rotulo}</small></span>
                  <span className="v">{x.tem_nf ? (x.nf ? `nota ${x.nf}` : "com nota") : "sem nota"}</span>
                </li>
              ))}
            </ul>
            <div className="tvx-mais">{n(c.atrasadas) ? `Mais ${n(c.atrasadas)} ${n(c.atrasadas) === 1 ? "ordem está atrasada" : "ordens estão atrasadas"}.` : "Nenhuma ordem atrasada."}</div>
          </div>

          <div className="tvx-cx">
            <p className="tvx-rot">Notas de fornecedor sem ordem</p>
            <ul className="tvx-itens">
              {d.notas_sem_ordem.length === 0 && <li className="tvx-nada">Toda nota tem ordem ligada.</li>}
              {d.notas_sem_ordem.slice(0, 4).map((x) => (
                <li key={x.fornecedor + x.numero}>
                  <span className="q">{diaMes(x.dia)}</span>
                  <span className="n">{curto(x.fornecedor)}</span>
                  <span className="v">nota {x.numero}</span>
                </li>
              ))}
            </ul>
            <div className="tvx-mais">
              {n(c.notas_sem_ordem) > 4 ? `Mais ${n(c.notas_sem_ordem) - 4}. ` : ""}
              {n(c.notas_pequenas) ? `${n(c.notas_pequenas)} notas pequenas ficam de fora.` : ""}
            </div>
          </div>

          <div className="tvx-cx">
            <p className="tvx-rot">Pedido × nota com diferença</p>
            <ul className="tvx-itens">
              {d.pedido_x_nota.length === 0 && <li className="tvx-nada">As notas batem com os pedidos.</li>}
              {d.pedido_x_nota.slice(0, 4).map((x) => (
                <li key={x.ordem + x.nf}>
                  <span className="q">{x.ordem}</span>
                  <span className="n">{curto(x.fornecedor)} <small>· nota {x.nf}</small></span>
                  <span className="v dif">{x.sentido === "maior" ? "nota maior" : "nota menor"}</span>
                </li>
              ))}
            </ul>
            <div className="tvx-mais">{n(c.pedido_x_nota) > 4 ? `Mais ${n(c.pedido_x_nota) - 4}. ` : ""}Notas dos últimos 45 dias.</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function LinhaOrdem({ o }: { o: Ordem }) {
  const atrasada = n(o.atraso_dias) > 0;
  let prev = "—";
  let sub = "";
  let cls = "";
  if (o.status === "aguardando") {
    prev = o.data_prevista ? diaMes(o.data_prevista) : "sem previsão";
    if (atrasada) { sub = `atrasada ${n(o.atraso_dias)} ${n(o.atraso_dias) === 1 ? "dia" : "dias"}`; cls = "ruim"; }
    else if (o.dias_para != null) { sub = n(o.dias_para) === 0 ? "chega hoje" : `em ${n(o.dias_para)} ${n(o.dias_para) === 1 ? "dia" : "dias"}`; cls = n(o.dias_para) <= 2 ? "perto" : ""; }
  } else if (o.status === "conferencia") {
    prev = "chegou";
    sub = o.nf_em ? `nota de ${diaMes(o.nf_em)}` : "";
    cls = "perto";
  } else {
    prev = o.recebido_em ? `chegou ${diaMes(o.recebido_em)}` : "chegou";
  }

  const nota = o.tem_nf ? (o.nf ? `nota ${o.nf}` : "com nota") : "sem nota";
  const dif = o.nota_x_pedido && o.nota_x_pedido !== "igual" ? NOTA_X[o.nota_x_pedido] : "";
  const falta = (o.falta ?? []).map((f) => FALTA[f] ?? f);
  const faltaTxt = falta.length ? falta.join(" · ") : "Nada";

  return (
    <div className={"tvx-lin" + (atrasada ? " atrasada" : "")}>
      <span className="ord">{o.rotulo}</span>
      <span className="forn">
        {curto(o.fornecedor)}{o.materia_prima && !/mat[ée]ria/i.test(o.fornecedor) ? " (matéria-prima)" : ""}
        <small className={dif ? "dif" : undefined}>{dif ? `${nota} · ${dif}` : nota}</small>
      </span>
      <span className={"prev " + cls}>{prev}{sub && <small>{sub}</small>}</span>
      <span className="tvx-passos">{(o.passos ?? []).map((p, i) => <i key={i} className={"tvx-p " + (p === "depois" ? "" : p)} />)}</span>
      <span className={"falta" + (atrasada ? " c-verm" : "")}>{faltaTxt}</span>
    </div>
  );
}
