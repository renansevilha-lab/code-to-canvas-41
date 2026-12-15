import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabaseExternal } from "@/integrations/supabase/external-client";

// ============================================================================
// Pedidos com problema do Monitor (15/dez/2026, pedido do dono): cada linha do quadro
// "Pedidos com problema" do /monitor abre esta tela numa nova aba, já no motivo clicado.
// A lista vem de expedicao_tv_problemas() — a mesma regra do quadro (expedicao_tv), com o
// pedido, o número no Tiny e o produto. Só leitura.
// ============================================================================

type Motivo = "tiny" | "sem_nota" | "shopee_nao_liberou" | "shopee_recusou" | "impressao";
const MOTIVOS: Array<{ k: Motivo; rot: string; ajuda: string }> = [
  { k: "tiny", rot: "Não importados ou sem aprovação no Tiny", ajuda: "Pago no marketplace e ainda fora do Tiny, ou no Tiny em aberto sem aprovação." },
  { k: "sem_nota", rot: "Sem nota fiscal", ajuda: "Na fila de separação, Shopee aguardando envio e sem nota fiscal (o Tiny não faturou)." },
  { k: "shopee_nao_liberou", rot: "Com nota, Shopee não liberou", ajuda: "Já tem nota fiscal, mas a Shopee ainda não confirmou o envio (sem etiqueta)." },
  { k: "shopee_recusou", rot: "Envio liberado, sem etiqueta", ajuda: "A Shopee liberou o envio, mas a etiqueta ainda não foi gerada." },
  { k: "impressao", rot: "Impressão com erro ou presa", ajuda: "Etiqueta mandada hoje que deu erro ou não saiu da impressora." },
];

type Linha = {
  motivo: string; grupo: string | null; pedido: string | null; tiny_numero: string | null; canal: string | null;
  entrou: string | null; vence: string | null; produto: string | null; unidades: number | null;
  situacao_tiny: string | null; status_mkt: string | null; tag: string | null;
};

type Busca = { motivo?: Motivo };

export const Route = createFileRoute("/monitor-problemas")({
  validateSearch: (s: Record<string, unknown>): Busca => ({
    motivo: MOTIVOS.some((m) => m.k === s.motivo) ? (s.motivo as Motivo) : undefined,
  }),
  component: Problemas,
});

const SP = "America/Sao_Paulo";
const dataHora = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: SP, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
const dataCurta = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : "—");
const ENVIO: Record<string, string> = { ER: "Entrega Rápida", SPX: "Shopee Express", ML: "Mercado Livre", ML_FLEX: "ML Flex", TIKTOK: "TikTok" };

function Problemas() {
  const { motivo = "sem_nota" } = Route.useSearch();
  const navigate = useNavigate({ from: "/monitor-problemas" });
  useEffect(() => { document.title = "Monitor · Pedidos com problema"; }, []);

  const q = useQuery({
    queryKey: ["tv-expedicao", "problemas"],
    queryFn: async (): Promise<Linha[]> => {
      const { data, error } = await supabaseExternal.rpc("expedicao_tv_problemas" as never);
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as Linha[];
    },
    refetchInterval: 60_000,
    staleTime: 0,
  });
  const todas = q.data ?? [];
  const conta = (k: Motivo) => todas.filter((l) => l.motivo === k).length;
  const linhas = todas.filter((l) => l.motivo === motivo)
    .sort((a, b) => (a.vence ?? "9999").localeCompare(b.vence ?? "9999") || (a.entrou ?? "").localeCompare(b.entrou ?? ""));
  const atual = MOTIVOS.find((m) => m.k === motivo)!;
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: SP });

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-4 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="gz-crumbs">Monitor › Expedição › <b>Pedidos com problema</b></div>
          <h1 className="gz-title">{atual.rot}</h1>
          <span className="gz-nota">{atual.ajuda} Atualiza a cada minuto.</span>
        </div>
        <button type="button" className="gz-btn" onClick={() => void q.refetch()} disabled={q.isFetching}>
          {q.isFetching ? "Atualizando…" : "Atualizar"}
        </button>
      </div>

      <div className="gz-tabs" role="tablist">
        {MOTIVOS.map((m) => (
          <button key={m.k} type="button" role="tab" className="gz-tab" data-on={m.k === motivo}
            onClick={() => navigate({ search: { motivo: m.k }, replace: true, resetScroll: false })}>
            {m.rot} <span style={{ opacity: 0.7 }}>{q.data ? conta(m.k) : ""}</span>
          </button>
        ))}
      </div>

      {q.isError && <div className="gz-nota" style={{ color: "#c0392b" }}>Não consegui ler a lista: {(q.error as Error).message}</div>}
      {q.isLoading && <div className="gz-nota">Carregando…</div>}
      {q.data && linhas.length === 0 && <div className="gz-nota">Nenhum pedido neste motivo agora.</div>}

      {linhas.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table className="gz-table" style={{ minWidth: 900 }}>
            <thead>
              <tr>
                <th>Pedido</th><th>Nº Tiny</th><th>Canal</th><th>Envio</th><th>Produto</th>
                <th style={{ textAlign: "right" }}>Un</th><th>Pago em</th><th>Prazo</th><th>Tiny</th><th>Marketplace</th>
              </tr>
            </thead>
            <tbody>
              {linhas.map((l, i) => {
                const vencido = !!l.vence && l.vence < hoje;
                const hojeV = l.vence === hoje;
                return (
                  <tr key={`${l.pedido}-${i}`}>
                    <td style={{ fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>
                      {l.pedido ?? "—"}
                      {l.pedido && (
                        <button type="button" title="Copiar" onClick={() => void navigator.clipboard.writeText(l.pedido!)}
                          style={{ marginLeft: 6, border: 0, background: "transparent", cursor: "pointer", opacity: 0.6 }}>⧉</button>
                      )}
                    </td>
                    <td style={{ fontFamily: "ui-monospace, monospace" }}>{l.tiny_numero ?? "—"}</td>
                    <td>{l.canal ?? "—"}</td>
                    <td>{ENVIO[l.grupo ?? ""] ?? l.grupo ?? "—"}</td>
                    <td style={{ maxWidth: 340, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={l.produto ?? ""}>{l.produto ?? "—"}</td>
                    <td style={{ textAlign: "right" }}>{l.unidades ?? "—"}</td>
                    <td>{dataHora(l.entrou)}</td>
                    <td style={{ fontWeight: vencido || hojeV ? 700 : 400, color: vencido ? "#c0392b" : hojeV ? "#b7791f" : undefined }}>
                      {vencido ? `vencido ${dataCurta(l.vence)}` : hojeV ? "hoje" : dataCurta(l.vence)}
                    </td>
                    <td>{l.situacao_tiny ?? (l.motivo === "tiny" ? "fora do Tiny" : "—")}</td>
                    <td>{l.motivo === "impressao" ? `impressão: ${l.status_mkt ?? "?"}` : l.status_mkt ?? "—"}{l.tag ? ` · TAG ${l.tag}` : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
