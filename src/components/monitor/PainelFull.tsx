import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabaseExternal } from "@/integrations/supabase/external-client";

// ============================================================================
// Envios do Full na TV (28/dez/2026, pedido do dono): o cartão que vai no painel da Expedição e a
// aba própria com os produtos de cada envio. Lê direto fulfillment_envios + itens (os envios abertos,
// os mesmos do quadro de Fulfillment › Envios). Falta = planejado - separado, item a item.
// ============================================================================

const SP = "America/Sao_Paulo";
const n = (v: unknown) => Number(v ?? 0) || 0;
const fmt = (v: unknown) => n(v).toLocaleString("pt-BR");
const LOGO: Record<string, string> = { mercadolivre: "ml", amazon: "amazon", shopee: "shopee", tiktok: "tiktok" };
const NOME: Record<string, string> = { mercadolivre: "Mercado Livre", amazon: "Amazon", shopee: "Shopee", tiktok: "TikTok" };
const ETAPA: Record<string, string> = { separando: "separando", embalar: "embalar", etiquetas: "etiquetas de volume", pronto_envio: "pronto, espera a coleta" };

type Item = { sku: string; nome: string; foto: string | null; plan: number; sep: number; falta: number };
export type EnvioFull = {
  id: string; numero: string; mk: string; empresa: string; centro: string | null; status: string; data: string | null;
  itens: Item[]; plan: number; sep: number; falta: number;
};

export function useEnviosFull() {
  return useQuery({
    queryKey: ["tv-full"],
    queryFn: async (): Promise<EnvioFull[]> => {
      const { data: envs, error } = await supabaseExternal.from("fulfillment_envios")
        .select("id, numero, marketplace, empresa, centro, status, data_envio_agendada")
        .is("arquivado_em", null).neq("status", "enviado").order("data_envio_agendada", { ascending: true, nullsFirst: false }).limit(60);
      if (error) throw new Error(error.message);
      const lista = (envs ?? []) as Array<Record<string, string | null>>;
      if (!lista.length) return [];
      const { data: its, error: e2 } = await supabaseExternal.from("fulfillment_envio_itens")
        .select("envio_id, sku, titulo, qtd_planejada, qtd_separada").in("envio_id", lista.map((x) => x.id as string)).limit(1000);
      if (e2) throw new Error(e2.message);
      const itens = (its ?? []) as Array<{ envio_id: string; sku: string | null; titulo: string | null; qtd_planejada: number; qtd_separada: number | null }>;
      const skus = [...new Set(itens.map((i) => i.sku).filter(Boolean))] as string[];
      // foto e nome são enfeite: se falharem, o painel continua com o título do envio
      const [fs, ns] = skus.length ? await Promise.all([
        supabaseExternal.from("view_foto_produto").select("sku, foto").in("sku", skus),
        supabaseExternal.from("produtos").select("sku, nome").in("sku", skus),
      ]) : [{ data: [] }, { data: [] }];
      const foto = new Map(((fs.data ?? []) as Array<{ sku: string; foto: string }>).map((x) => [x.sku, x.foto]));
      const nome = new Map(((ns.data ?? []) as Array<{ sku: string; nome: string }>).map((x) => [x.sku, x.nome]));
      return lista.map((e) => {
        const meus: Item[] = itens.filter((i) => i.envio_id === e.id).map((i) => ({
          sku: i.sku ?? "sem SKU", nome: nome.get(i.sku ?? "") ?? i.titulo ?? "—", foto: foto.get(i.sku ?? "") ?? null,
          plan: n(i.qtd_planejada), sep: n(i.qtd_separada), falta: Math.max(0, n(i.qtd_planejada) - n(i.qtd_separada)),
        })).sort((a, b) => b.falta - a.falta);
        const soma = (k: "plan" | "sep" | "falta") => meus.reduce((t, i) => t + i[k], 0);
        return { id: e.id as string, numero: e.numero ?? "sem número", mk: e.marketplace ?? "", empresa: e.empresa === "SVL Store" ? "Bumi" : "Ottz",
          centro: e.centro, status: e.status ?? "separando", data: e.data_envio_agendada, itens: meus, plan: soma("plan"), sep: soma("sep"), falta: soma("falta") };
      });
    },
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    refetchOnMount: "always",
    staleTime: 0,
    retry: 0,
  });
}

/** Quando sai, contado em dias de Brasília. */
function saida(data: string | null, agora: Date): { txt: string; tom: "ruim" | "perto" | "" } {
  if (!data) return { txt: "sem data", tom: "" };
  const hoje = agora.toLocaleDateString("en-CA", { timeZone: SP });
  const dias = Math.round((Date.parse(data) - Date.parse(hoje)) / 86_400_000);
  const dm = `${data.slice(8, 10)}/${data.slice(5, 7)}`;
  if (dias < 0) return { txt: `era ${dm}`, tom: "ruim" };
  if (dias === 0) return { txt: "sai hoje", tom: "ruim" };
  if (dias === 1) return { txt: "sai amanhã", tom: "perto" };
  return { txt: `sai ${dm}`, tom: "" };
}
/** Só preocupa a data de quem ainda tem o que separar. */
const tomDe = (e: EnvioFull, agora: Date) => (e.falta > 0 ? saida(e.data, agora).tom : "");
function Logo({ mk }: { mk: string }) {
  return LOGO[mk] ? <img className="tvx-logo" src={`/logos/${LOGO[mk]}-icon.png`} alt={NOME[mk]} /> : <span className="tvx-logo sem" />;
}
const pct = (e: { sep: number; plan: number }) => (e.plan ? Math.min(100, (e.sep / e.plan) * 100) : 0);

/** Cartão do painel da Expedição. */
export function CartaoFull({ agora }: { agora: Date }) {
  const q = useEnviosFull();
  const l = q.data ?? [];
  const falta = l.reduce((t, e) => t + e.falta, 0);
  const vis = l.slice(0, l.length > 3 ? 2 : 3);
  const resto = l.slice(vis.length);
  return (
    <div className="tvx-cx">
      <p className="tvx-rot">Envios do Full{falta > 0 && <> · <span className="c-amb">{fmt(falta)} un a separar</span></>}</p>
      <div className="tvx-fulls">
        {!q.data && <div className="tvx-nada">{q.isError ? "Não consegui ler os envios." : "Carregando…"}</div>}
        {q.data && l.length === 0 && <div className="tvx-nada">Nenhum envio aberto.</div>}
        {vis.map((e) => (
          <div className="tvx-full" key={e.id}>
            <Logo mk={e.mk} />
            <div className="m">
              <div className="t"><b>{e.numero}</b><span className={tomDe(e, agora)}>{saida(e.data, agora).txt}</span></div>
              <div className="tvx-trilho"><span style={{ width: `${pct(e)}%` }} /></div>
            </div>
            <div className={"q" + (e.falta ? "" : " ok")}>{e.falta ? fmt(e.falta) : "✓"}</div>
          </div>
        ))}
        {resto.length > 0 && <div className="tvx-mais">+ {resto.length} {resto.length === 1 ? "envio" : "envios"} · {fmt(resto.reduce((t, e) => t + e.falta, 0))} un</div>}
      </div>
    </div>
  );
}

/** Aba "Envios do Full". */
export function PainelFull({ abas }: { abas: ReactNode }) {
  const q = useEnviosFull();
  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setAgora(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const l = q.data;
  if (!l) {
    return (
      <div className="tvx-tela tvx-vazia">
        {abas}
        {q.isError ? <><b>Não consegui ler os envios.</b><span>{(q.error as Error)?.message}</span></> : <span>Carregando os envios do Full…</span>}
      </div>
    );
  }
  const aSeparar = l.filter((e) => e.falta > 0);
  const prontos = l.filter((e) => e.falta === 0);
  const falta = aSeparar.reduce((t, e) => t + e.falta, 0);
  const plan = l.reduce((t, e) => t + e.plan, 0), sep = l.reduce((t, e) => t + e.sep, 0);
  const prox = aSeparar.find((e) => e.data);
  const urg = prox ? saida(prox.data, agora) : null;
  const noDia = prox ? aSeparar.filter((e) => e.data === prox.data) : [];
  // o mesmo produto em mais de um envio, somado: quanto pegar de uma vez
  const juntos = new Map<string, Item & { envios: number }>();
  for (const e of aSeparar) for (const i of e.itens) if (i.falta) {
    const j = juntos.get(i.sku);
    if (j) { j.falta += i.falta; j.envios++; } else juntos.set(i.sku, { ...i, envios: 1 });
  }
  const pegar = [...juntos.values()].sort((a, b) => b.falta - a.falta);
  const vis = aSeparar.slice(0, 3), resto = aSeparar.slice(3);
  const min = q.dataUpdatedAt ? Math.floor((agora.getTime() - q.dataUpdatedAt) / 60000) : 0;
  return (
    <div className="tvx-tela ful">
      <div className="tvx-topo">
        <div className="tvx-esq">{abas}</div>
        <div className="tvx-dir">
          <span className={"tvx-vivo" + (q.isError || min >= 3 ? " ruim" : "")}><i />{min < 1 ? "atualizado agora" : `atualizado há ${min} min`}</span>
          <span className="tvx-relogio">{agora.toLocaleTimeString("pt-BR", { timeZone: SP, hour: "2-digit", minute: "2-digit" })}</span>
        </div>
      </div>

      <div className="tvx-cont quatro">
        <div className="tvx-cx"><p className="tvx-rot">Unidades a separar</p><div className={"tvx-num " + (falta ? "c-amb" : "c-verde")}>{fmt(falta)}</div><div className="tvx-leg">em {aSeparar.length} {aSeparar.length === 1 ? "envio" : "envios"}</div></div>
        <div className={"tvx-cx" + (urg?.tom === "ruim" ? " ruim" : "")}><p className="tvx-rot">Próxima coleta</p><div className={"tvx-num " + (urg?.tom === "ruim" ? "c-verm" : urg?.tom === "perto" ? "c-amb" : "")}>{urg ? urg.txt.replace("sai ", "") : "—"}</div><div className="tvx-leg">{noDia.length ? <><b>{fmt(noDia.reduce((t, e) => t + e.falta, 0))}</b> un para esse dia</> : "nada pendente"}</div></div>
        <div className="tvx-cx"><p className="tvx-rot">Já separadas</p><div className="tvx-num c-verde">{fmt(sep)}</div><div className="tvx-leg">de {fmt(plan)} unidades</div></div>
        <div className="tvx-cx"><p className="tvx-rot">Prontos para a coleta</p><div className={"tvx-num " + (prontos.length ? "c-verde" : "c-zero")}>{prontos.length}</div><div className="tvx-leg">{prontos.length ? prontos.slice(0, 2).map((e) => e.numero).join(" · ") : "nenhum envio completo"}</div></div>
      </div>

      <div className="tvx-ful-corpo" style={{ gridTemplateColumns: vis.length ? `repeat(${vis.length}, 1fr) 0.95fr` : "1fr" }}>
        {vis.length === 0 && <div className="tvx-cx tvx-ful-ok"><b>Tudo separado</b><span>Nenhuma unidade pendente nos envios do Full.</span></div>}
        {vis.map((e) => {
          const s = saida(e.data, agora);
          const pend = e.itens.filter((i) => i.falta);
          return (
            <div className={"tvx-cx tvx-ful-c " + s.tom} key={e.id}>
              <div className="tvx-cab"><Logo mk={e.mk} /><span className="tvx-titulo"><span className="tvx-nome">{e.numero}</span><span className="tvx-hora">{NOME[e.mk] ?? e.mk} · {e.empresa}{e.centro ? ` · ${e.centro}` : ""}</span></span></div>
              <div className="tvx-meio"><div className="tvx-num">{fmt(e.falta)}</div><div className="tvx-oque">un a separar<small className={s.tom}>{s.txt} · {ETAPA[e.status] ?? e.status}</small></div></div>
              <div className="tvx-trilho"><span style={{ width: `${pct(e)}%` }} /></div>
              <div className="tvx-det"><b>{fmt(e.sep)}</b> de {fmt(e.plan)} separadas</div>
              <ListaItens itens={pend} max={5} />
            </div>
          );
        })}
        {vis.length > 0 && <div className="tvx-cx tvx-ful-c soma">
          <p className="tvx-rot">Total para pegar</p>
          <ListaItens itens={pegar} max={8} envios />
          {resto.length > 0 && <div className="tvx-mais">Depois destes: mais {resto.length} {resto.length === 1 ? "envio" : "envios"}, {resto.map((e) => `${e.numero} (${fmt(e.falta)})`).join(" · ")}</div>}
        </div>}
      </div>
    </div>
  );
}

function ListaItens({ itens, max, envios }: { itens: Array<Item & { envios?: number }>; max: number; envios?: boolean }) {
  const vis = itens.slice(0, itens.length > max ? max - 1 : max);
  const resto = itens.slice(vis.length);
  return (
    <ul className="tvx-ful-itens">
      {vis.map((i) => (
        <li key={i.sku}>
          {i.foto ? <img src={i.foto} alt="" /> : <span className="sf" />}
          <span className="n"><span>{i.nome}</span><small>{i.sku}{envios && (i.envios ?? 1) > 1 ? ` · em ${i.envios} envios` : ""}</small></span>
          <b>{fmt(i.falta)}</b>
        </li>
      ))}
      {resto.length > 0 && <li className="r">+ {resto.length} {resto.length === 1 ? "produto" : "produtos"} · {fmt(resto.reduce((t, i) => t + i.falta, 0))} un</li>}
    </ul>
  );
}
