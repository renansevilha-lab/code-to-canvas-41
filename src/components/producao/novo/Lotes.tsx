// Produção › Lotes (layout novo, 23/dez/2026): o histórico dos lotes com filtro e busca (rastreio pelo código do lote
// ou do big bag). Clicar abre o lote (a mesma tela da bancada, com o fechamento).
import { useMemo, useState } from "react";
import { Selo } from "../ui";
import { brl, int, kg, minutos, periodoBR, useLotes } from "@/lib/producao";
import { Chip, Secao, ritmoLote } from "./comum";

type Filtro = "todos" | "abertos" | "encerrados" | "sem_horario";

export function Lotes({ onIrLote, buscaInicial }: { onIrLote: (id: number) => void; buscaInicial?: string }) {
  const lotes = useLotes("todas", 250);
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [busca, setBusca] = useState(buscaInicial ?? "");
  const [sku, setSku] = useState("");
  const todos = lotes.data ?? [];
  const skus = useMemo(() => [...new Set(todos.map((l) => l.sku))].sort(), [todos]);
  const q = busca.trim().toUpperCase();
  const lista = todos.filter((l) => l.status !== "cancelada" || filtro === "todos")
    .filter((l) => filtro === "todos" || (filtro === "abertos" && l.status === "aberta") || (filtro === "encerrados" && l.status === "encerrada")
      || (filtro === "sem_horario" && l.status === "encerrada" && ritmoLote(l) == null))
    .filter((l) => !sku || l.sku === sku)
    .filter((l) => !q || l.codigo.toUpperCase().includes(q) || (l.big_bag ?? "").toUpperCase().includes(q) || (l.big_bag2 ?? "").toUpperCase().includes(q) || (l.produto ?? "").toUpperCase().includes(q));
  const semHorario = todos.filter((l) => l.status === "encerrada" && ritmoLote(l) == null).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Chip ativo={filtro === "todos"} onClick={() => setFiltro("todos")}>Todos</Chip>
        <Chip ativo={filtro === "abertos"} onClick={() => setFiltro("abertos")}>Abertos · {todos.filter((l) => l.status === "aberta").length}</Chip>
        <Chip ativo={filtro === "encerrados"} onClick={() => setFiltro("encerrados")}>Encerrados</Chip>
        <Chip ativo={filtro === "sem_horario"} onClick={() => setFiltro("sem_horario")}>Sem horário real · {semHorario}</Chip>
        <span style={{ flex: 1 }} />
        <select value={sku} onChange={(e) => setSku(e.target.value)} aria-label="Produto"
          style={{ height: 36, borderRadius: 9, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)", padding: "0 10px" }}>
          <option value="">Todos os produtos</option>
          {skus.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Lote, big bag ou produto" aria-label="Buscar lote"
          style={{ height: 36, borderRadius: 9, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)", padding: "0 10px", width: 220 }} />
      </div>
      {filtro === "sem_horario" && (
        <p style={{ margin: 0, fontSize: 13, color: "var(--pm-t2)" }}>
          Lotes abertos e encerrados em menos de 10 minutos: foram registrados depois de prontos. Sem o horário real não dá para saber o ritmo nem as horas da equipe.
          Ao encerrar o próximo, preencha "começou às / terminou às".
        </p>
      )}
      <Secao>
        {lotes.isLoading ? <p style={{ margin: 0, color: "var(--pm-t3)" }}>Carregando…</p> : !lista.length ? <p style={{ margin: 0, color: "var(--pm-t3)" }}>Nenhum lote.</p> : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, minWidth: 980 }}>
              <thead><tr style={{ color: "var(--pm-t3)", fontSize: 12, textAlign: "left" }}>
                <th style={{ padding: 6 }}>Lote</th><th style={{ padding: 6 }}>Produto</th><th style={{ padding: 6 }}>Big bag</th><th style={{ padding: 6 }}>Produção</th>
                <th style={{ padding: 6, textAlign: "right" }}>Bons</th><th style={{ padding: 6, textAlign: "right" }}>Refugo</th><th style={{ padding: 6, textAlign: "right" }}>Ritmo</th>
                <th style={{ padding: 6, textAlign: "right" }}>Farinha / saco</th><th style={{ padding: 6, textAlign: "right" }}>Custo / saco</th><th style={{ padding: 6 }}>Situação</th>
              </tr></thead>
              <tbody>
                {lista.map((l) => {
                  const r = ritmoLote(l);
                  const porSaco = l.consumo_real_kg && l.boas ? l.consumo_real_kg / l.boas : null;
                  return (
                    <tr key={l.id} className="pm-linha-hv" style={{ borderTop: "1px solid var(--pm-b)", cursor: "pointer" }} onClick={() => onIrLote(l.id)}>
                      <td style={{ padding: "8px 6px", fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontWeight: 700, whiteSpace: "nowrap" }}>{l.codigo}</td>
                      <td style={{ padding: "8px 6px" }}><b>{l.sku}</b> <span style={{ color: "var(--pm-t2)" }}>{l.produto}</span></td>
                      <td style={{ padding: "8px 6px", whiteSpace: "nowrap", fontSize: 12.5 }}>{l.big_bag}{l.big_bag2 ? ` + ${l.big_bag2}` : ""}</td>
                      <td style={{ padding: "8px 6px", whiteSpace: "nowrap" }}>{periodoBR(l.inicio_em, l.fim_em)}<div style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>{minutos(l.minutos_total)}</div></td>
                      <td style={{ padding: "8px 6px", textAlign: "right", fontWeight: 650 }}>{int(l.status === "aberta" ? l.envasados : l.boas)}</td>
                      <td style={{ padding: "8px 6px", textAlign: "right" }}>{int(l.refugo)}</td>
                      <td style={{ padding: "8px 6px", textAlign: "right", color: r == null && l.status === "encerrada" ? "var(--pm-am)" : undefined }}>{r != null ? `${int(r)}/h` : l.status === "encerrada" ? "sem horário" : "—"}</td>
                      <td style={{ padding: "8px 6px", textAlign: "right", color: porSaco != null && porSaco > l.farinha_padrao_kg * 1.01 ? "var(--pm-r)" : undefined }}>{porSaco != null ? kg(porSaco, 3) : "—"}</td>
                      <td style={{ padding: "8px 6px", textAlign: "right" }}>{brl(l.custo_real_un)}</td>
                      <td style={{ padding: "8px 6px" }}>
                        {l.status === "aberta" ? <Selo tom={l.parado_agora ? "r" : "g"}>{l.parado_agora ? "parado" : "rodando"}</Selo>
                          : l.status === "cancelada" ? <Selo>cancelado</Selo>
                          : l.tiny_lancado_em ? <Selo tom="g">no Tiny</Selo> : <Selo tom="n">encerrado</Selo>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Secao>
    </div>
  );
}
