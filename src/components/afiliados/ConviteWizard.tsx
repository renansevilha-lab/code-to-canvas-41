import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Loader2, X } from "lucide-react";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { aplicarNome, chamar, MODELOS_CONVITE, pct, sobraDoProduto, useProdutosBumi, type Criador, type Produto } from "./dados";
import { Caixa, Carregando, Erro, Foto } from "./ui";

type Amostra = "nao" | "aprovar" | "auto";
const EMAIL_KEY = "tiktok.afiliados.email";
const brl = (v: number | null | undefined) => (v == null ? "—" : `R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

// Convite com comissão (colaboração direcionada do TikTok) em 3 passos. Por decisão do dono (02/dez/2026) só entram
// os produtos da Bumi com comissão aberta e no ar. A "sobra por venda" usa a margem SEM a comissão de afiliado
// (view_tiktok_afiliados_produtos) menos a comissão digitada; a conta da variação mais apertada vale para o produto.
export function ConviteWizard({ criadores: iniciais, onFechar }: { criadores: Criador[]; onFechar: () => void }) {
  const qc = useQueryClient();
  const prodQ = useProdutosBumi();
  const [passo, setPasso] = useState<1 | 2 | 3>(1);
  const [criadores, setCriadores] = useState(iniciais);
  const [comissoes, setComissoes] = useState<Record<string, number>>({});
  const [todos, setTodos] = useState("");
  const [modelo, setModelo] = useState(MODELOS_CONVITE[0].id);
  const [nome, setNome] = useState(MODELOS_CONVITE[0].titulo);
  const [mensagem, setMensagem] = useState(MODELOS_CONVITE[0].msg);
  const [fim, setFim] = useState(() => new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10));
  const [email, setEmail] = useState(() => (typeof localStorage !== "undefined" ? localStorage.getItem(EMAIL_KEY) ?? "" : ""));
  const [amostra, setAmostra] = useState<Amostra>("nao");
  const [ciente, setCiente] = useState(false);
  const [previa, setPrevia] = useState<{ pendencias: string[]; por_criador: boolean; exemplo: string } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<{ ok: string[]; falhou: string[]; faltam: string[]; msg: string | null } | null>(null);

  const produtos = prodQ.data ?? [];
  const escolhidos = produtos.filter((p) => p.id in comissoes);
  const linhas = escolhidos.map((p) => ({ p, c: comissoes[p.id], ...sobraDoProduto(p, comissoes[p.id]) }));
  const prejuizo = linhas.filter((l) => l.pior && l.pior.sobra < 0);
  const abaixoAberta = linhas.filter((l) => l.c < l.p.comissaoAberta);
  const jaConvidados = criadores.filter((c) => c.situacao === "convidado");
  const nomes = useMemo(() => Object.fromEntries(criadores.map((c) => [c.open_id, aplicarNome("{nome}", c)])), [criadores]);
  const porCriador = mensagem.includes("{nome}");
  useEffect(() => { setPrevia(null); setResultado(null); }, [passo]);

  const corpo = {
    nome: nome.trim(), mensagem: mensagem.trim(), fim, email: email.trim(),
    amostra_gratis: amostra !== "nao", amostra_sem_aprovacao: amostra === "auto",
    criadores: criadores.map((c) => c.open_id), nomes,
    produtos: escolhidos.map((p) => ({ id: p.id, comissao_pct: comissoes[p.id] })),
  };
  async function conferir() {
    try { localStorage.setItem(EMAIL_KEY, email.trim()); } catch { /* sem localStorage */ }
    try { setPrevia(await chamar("convite", corpo)); } catch (e) { toast.error((e as Error).message); }
  }
  async function enviar(somente?: string[]) {
    setEnviando(true);
    try {
      const alvo = somente ? { ...corpo, criadores: somente } : corpo;
      const j = await chamar("convite", { ...alvo, confirmar: true });
      const ok = (j.resultado ?? []).filter((r: any) => r.ok).flatMap((r: any) => r.criadores) as string[];
      const falhou = (j.resultado ?? []).filter((r: any) => !r.ok).flatMap((r: any) => r.criadores) as string[];
      setResultado((ant) => ({ ok: [...(ant?.ok ?? []), ...ok], falhou, faltam: j.faltam ?? [], msg: j.message ?? null }));
      qc.invalidateQueries({ queryKey: ["tiktok-afiliados"] });
      if (j.tudo) toast.success(`Convite enviado a ${criadores.length === 1 ? "1 criador" : `${ok.length} criadores`}.`);
      else if (ok.length) toast.warning(`${ok.length} enviado(s); veja os que faltaram.`);
      else toast.error(`Não enviou: ${j.message ?? "o TikTok recusou"}`);
    } catch (e) { toast.error(`Não enviou: ${(e as Error).message}`); } finally { setEnviando(false); }
  }
  const quem = (id: string) => { const c = criadores.find((x) => x.open_id === id); return c ? "@" + c.username : id; };

  return (
    <Dialog open onOpenChange={(o) => !o && !enviando && onFechar()}>
      <DialogContent className="pm-ui gz-ui" style={{ maxWidth: "min(1500px, 97vw)", width: "97vw", maxHeight: "94vh", overflowY: "auto", gridTemplateColumns: "minmax(0, 1fr)" }}>
        <DialogHeader>
          <DialogTitle>Convite com comissão para {criadores.length === 1 ? (criadores[0].nome || "@" + criadores[0].username) : `${criadores.length} criadores`}</DialogTitle>
          <DialogDescription>Colaboração direcionada do TikTok: o criador recebe na Central de Afiliados. Só produtos da Bumi com comissão aberta.</DialogDescription>
        </DialogHeader>
        <ol style={{ display: "flex", gap: 6, listStyle: "none", margin: 0, padding: 0, flexWrap: "wrap" }}>
          {(["Produtos e comissão", "Mensagem", "Revisar e enviar"] as const).map((t, i) => {
            const n = (i + 1) as 1 | 2 | 3;
            const feito = passo > n, atual = passo === n;
            return (
              <li key={t}>
                <button type="button" disabled={n > passo} onClick={() => setPasso(n)}
                  style={{ display: "flex", alignItems: "center", gap: 8, height: 30, padding: "0 14px", borderRadius: 999, fontWeight: 500, fontSize: 13.5, cursor: n > passo ? "default" : "pointer",
                    border: atual ? "1px solid var(--pm-a)" : "1px solid var(--pm-b)", background: atual ? "var(--pm-a)" : "var(--pm-s)", color: atual ? "var(--pm-oa)" : feito ? "var(--pm-g)" : "var(--pm-t3)" }}>
                  <b>{feito ? <Check className="h-3.5 w-3.5" /> : n}</b>{t}
                </button>
              </li>
            );
          })}
        </ol>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {criadores.map((c) => (
            <span key={c.open_id} className="gz-status" style={{ height: 26 }}>
              @{c.username}
              {criadores.length > 1 && passo < 3 && <button type="button" aria-label={`Tirar @${c.username}`} onClick={() => setCriadores((l) => l.filter((x) => x.open_id !== c.open_id))} style={{ background: "none", border: 0, cursor: "pointer", color: "var(--pm-t3)", padding: 0, display: "grid" }}><X className="h-3.5 w-3.5" /></button>}
            </span>
          ))}
        </div>

        {passo === 1 && (
          prodQ.isLoading ? <Carregando texto="Carregando produtos da Bumi…" /> : prodQ.error ? <Erro texto={(prodQ.error as Error).message} /> : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: 12 }}>
                <Caixa style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
                  <b style={{ fontWeight: 600 }}>Comissão em massa</b>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                    {[10, 12, 15, 20].map((v) => <button key={v} type="button" className="gz-chip" style={{ height: 30 }} data-on={todos === String(v)} onClick={() => setTodos(String(v))}>{v}%</button>)}
                    <input value={todos} onChange={(e) => setTodos(e.target.value)} inputMode="decimal" placeholder="outro %" aria-label="Comissão em massa" style={{ ...campoPct, width: 84 }} />
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    <button type="button" className="gz-btn gz-btn--primary" style={{ height: 32 }} disabled={!lerPct(todos)}
                      onClick={() => { const v = lerPct(todos)!; setComissoes(Object.fromEntries(produtos.map((p) => [p.id, v]))); }}>Aplicar a todos os {produtos.length} produtos</button>
                    <button type="button" className="gz-btn gz-btn--outline" style={{ height: 32 }} disabled={!lerPct(todos) || !escolhidos.length}
                      onClick={() => { const v = lerPct(todos)!; setComissoes((m) => Object.fromEntries(Object.keys(m).map((k) => [k, v]))); }}>Só aos marcados ({escolhidos.length})</button>
                    <button type="button" className="gz-btn gz-btn--outline" style={{ height: 32 }} onClick={() => setComissoes(Object.fromEntries(produtos.map((p) => [p.id, comissoes[p.id] ?? p.comissaoAberta])))}>Marcar todos com a aberta</button>
                    <button type="button" className="gz-btn gz-btn--text" style={{ height: 32 }} onClick={() => setComissoes({})}>Desmarcar</button>
                  </div>
                </Caixa>
                <Caixa style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
                  <b style={{ fontWeight: 600 }}>Campanha temporária: a comissão especial vale até</b>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                    <input type="date" value={fim} min={new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)} onChange={(e) => setFim(e.target.value)} aria-label="Vale até" style={{ ...campo, height: 32 }} />
                    {[7, 15, 30, 60].map((d) => {
                      const v = new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
                      return <button key={d} type="button" className="gz-chip" style={{ height: 30 }} data-on={fim === v} onClick={() => setFim(v)}>{d} dias</button>;
                    })}
                  </div>
                  <span className="gz-nota">No fim do prazo o convite encerra sozinho no TikTok. Depois disso o criador só recebe a comissão aberta do produto, se ela existir.</span>
                </Caixa>
              </div>
              <Caixa style={{ overflowX: "auto" }}>
                <table className="gz-table" style={{ minWidth: 900 }}>
                  <thead><tr><th style={{ width: 30 }} /><th>Produto</th><th className="r">Preço</th><th className="r">Vendas 30 d</th><th className="r">Comissão aberta hoje</th><th className="r">Margem antes da comissão</th><th className="r">Comissão do convite</th><th className="r">Sobra por venda</th><th className="r" title="maior comissão sem prejuízo na variação mais apertada">Comissão máx.</th></tr></thead>
                  <tbody>
                    {produtos.map((p) => <LinhaProduto key={p.id} p={p} valor={comissoes[p.id]} onValor={(v) => setComissoes((m) => { const n = { ...m }; if (v == null) delete n[p.id]; else n[p.id] = v; return n; })} />)}
                  </tbody>
                </table>
                {!produtos.length && <p style={{ padding: 20, textAlign: "center", color: "var(--pm-t3)" }}>Nenhum produto da Bumi com comissão aberta. Abra a comissão no Seller Center do TikTok (Afiliados › Colaboração aberta) e clique em "Atualizar do TikTok".</p>}
                <p className="gz-nota" style={{ padding: "10px 14px", margin: 0 }}>
                  Sobra por venda = margem do produto sem comissão de afiliado menos a comissão do convite, na variação mais apertada.
                  {produtos[0]?.skus[0]?.parte_afiliado_na_taxa != null && ` A taxa do TikTok de hoje já tinha ${pct((produtos[0].skus[0].parte_afiliado_na_taxa ?? 0) * 100)} de comissões de afiliado; ela foi tirada para não contar duas vezes.`}
                </p>
              </Caixa>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                {prejuizo.length > 0 && <span style={{ color: "var(--pm-r)", fontWeight: 500 }}>{prejuizo.length} produto(s) dão prejuízo com essa comissão</span>}
                <button type="button" className="gz-btn gz-btn--outline" onClick={onFechar}>Cancelar</button>
                <button type="button" className="gz-btn gz-btn--primary" disabled={!escolhidos.length || !criadores.length} onClick={() => setPasso(2)}>Próximo: mensagem</button>
              </div>
            </div>
          )
        )}

        {passo === 2 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 20, alignItems: "flex-start" }}>
            <div style={{ flex: "999 1 480px", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <div className="gz-nota" style={{ marginBottom: 6 }}>Comece por um modelo</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 8 }}>
                  {MODELOS_CONVITE.map((m) => (
                    <button key={m.id} type="button" onClick={() => { setModelo(m.id); setNome(m.titulo); setMensagem(m.msg); if (m.id === "amostra") setAmostra("aprovar"); }}
                      style={{ textAlign: "left", padding: "10px 12px", borderRadius: 10, cursor: "pointer", font: "inherit", color: "var(--pm-t)",
                        border: `1px solid ${modelo === m.id ? "var(--pm-a)" : "var(--pm-bc)"}`, background: modelo === m.id ? "var(--pm-as)" : "var(--pm-s)" }}>
                      <b style={{ fontWeight: 600, display: "block" }}>{m.nome}</b><span className="gz-nota">{m.desc}</span>
                    </button>
                  ))}
                </div>
              </div>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="gz-nota">Nome do convite (o criador vê)</span>
                <input value={nome} maxLength={100} onChange={(e) => setNome(e.target.value)} style={campo} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ display: "flex", justifyContent: "space-between" }}><span className="gz-nota">Mensagem</span>
                  <button type="button" className="gz-link" style={{ background: "none", border: 0, cursor: "pointer", fontSize: 12.5 }} onClick={() => setMensagem((t) => t + "{nome}")}>+ nome do criador</button></span>
                <textarea rows={6} value={mensagem} maxLength={500} onChange={(e) => setMensagem(e.target.value)} style={{ ...campo, height: "auto", padding: "10px 12px", resize: "vertical" }} />
                <span className="gz-nota" style={{ textAlign: "right" }}>{mensagem.length}/500{porCriador ? ` · com "{nome}" vai um convite para cada criador${criadores.length > 25 ? " (máximo 25 por vez)" : ""}` : ""}</span>
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}><span className="gz-nota">Vale até</span><input type="date" value={fim} onChange={(e) => setFim(e.target.value)} style={campo} /></label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}><span className="gz-nota">E-mail de contato da loja (o criador vê)</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="contato@…" style={campo} /></label>
              </div>
              <fieldset style={{ border: "1px solid var(--pm-b)", borderRadius: 12, padding: "10px 14px", margin: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                <legend style={{ padding: "0 6px", fontWeight: 600 }}>Amostra grátis</legend>
                {([["nao", "Não oferecer", "o criador divulga sem receber produto"], ["aprovar", "Oferecer, com a minha aprovação", "o pedido cai em Convites e amostras e você aprova um por um"], ["auto", "Oferecer e aprovar sozinho", "o TikTok aprova sem passar por você; a loja precisa enviar a amostra"]] as const).map(([v, t, d]) => (
                  <label key={v} style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
                    <input type="radio" name="amostra" checked={amostra === v} onChange={() => setAmostra(v)} style={{ marginTop: 3 }} />
                    <span><b style={{ fontWeight: 600 }}>{t}</b><span className="gz-nota" style={{ display: "block" }}>{d}</span></span>
                  </label>
                ))}
              </fieldset>
            </div>
            <div style={{ flex: "1 1 320px", maxWidth: 400, display: "flex", flexDirection: "column", gap: 8 }}>
              <span className="gz-nota">Como o criador vê (desenho aproximado)</span>
              <div style={{ borderRadius: 18, background: "#111", padding: 14, color: "#fff", display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#BDBDBD" }}><span>Convite da loja</span><span>até {fim.split("-").reverse().join("/")}</span></div>
                <b style={{ fontSize: 15, fontWeight: 600 }}>{nome || "Nome do convite"}</b>
                <span style={{ fontSize: 13, lineHeight: "19px", color: "#E6E6E6", whiteSpace: "pre-wrap" }}>{aplicarNome(mensagem, criadores[0] ?? {})}</span>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, background: "#1E1E1E", borderRadius: 12, padding: 10 }}>
                  {escolhidos.slice(0, 5).map((p) => (
                    <div key={p.id} style={{ display: "flex", gap: 10, alignItems: "center" }}>
                      <Foto src={p.imagem} tam={36} />
                      <span style={{ flex: 1, fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.titulo}</span>
                      <b style={{ color: "#FF5C7A", fontSize: 13 }}>{pct(comissoes[p.id])}</b>
                    </div>
                  ))}
                  {escolhidos.length > 5 && <span style={{ fontSize: 12, color: "#BDBDBD" }}>e mais {escolhidos.length - 5}</span>}
                  {amostra !== "nao" && <span style={{ fontSize: 12, color: "#9FE3B5" }}>amostra grátis disponível</span>}
                </div>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                <button type="button" className="gz-btn gz-btn--outline" onClick={() => setPasso(1)}>Voltar</button>
                <button type="button" className="gz-btn gz-btn--primary" disabled={!nome.trim() || !mensagem.trim()} onClick={() => setPasso(3)}>Próximo: revisar</button>
              </div>
            </div>
          </div>
        )}

        {passo === 3 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 20, alignItems: "flex-start" }}>
            <div style={{ flex: "999 1 480px", minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
              <b style={{ fontWeight: 600 }}>Antes de enviar</b>
              <Checagem ok={!prejuizo.length} texto={prejuizo.length ? `${prejuizo.length} produto(s) com prejuízo: ${prejuizo.map((l) => l.p.titulo.slice(0, 40)).join("; ")}` : "Nenhum produto com prejuízo"} />
              <Checagem ok={!abaixoAberta.length} aviso texto={abaixoAberta.length ? `${abaixoAberta.length} produto(s) com comissão abaixo da aberta: o criador ganha mais pelo catálogo aberto do que pelo convite` : "Comissão igual ou acima da aberta em todos os produtos"} />
              <Checagem ok={!jaConvidados.length} aviso texto={jaConvidados.length ? `Já convidados antes: ${jaConvidados.map((c) => "@" + c.username).join(", ")}` : "Nenhum criador com convite enviado pelo app"} />
              <Checagem ok={/^\S+@\S+\.\S+$/.test(email)} texto={/^\S+@\S+\.\S+$/.test(email) ? `Contato da loja: ${email}` : "Falta o e-mail de contato da loja (passo 2)"} />
              {criadores.some((c) => c.dados?.com != null) && (
                <Checagem ok aviso info texto={`Comissão média que eles costumam aceitar: ${criadores.filter((c) => c.dados?.com != null).slice(0, 6).map((c) => `@${c.username} ${pct(c.dados!.com)}`).join(" · ")}`} />
              )}
              {prejuizo.length > 0 && (
                <label style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--pm-r)" }}><input type="checkbox" checked={ciente} onChange={(e) => setCiente(e.target.checked)} />Sei que esses produtos dão prejuízo e quero enviar mesmo assim</label>
              )}
              {previa?.pendencias?.length ? <div style={{ background: "var(--pm-rs)", color: "var(--pm-r)", borderRadius: 8, padding: 10 }}>Falta: {previa.pendencias.join(", ")}.</div> : null}
              {resultado && (
                <Caixa style={{ padding: 12, display: "flex", flexDirection: "column", gap: 4 }}>
                  {resultado.ok.length > 0 && <span style={{ color: "var(--pm-g)" }}>Enviado: {resultado.ok.map(quem).join(", ")}</span>}
                  {resultado.falhou.length > 0 && <span style={{ color: "var(--pm-r)" }}>Recusado pelo TikTok: {resultado.falhou.map(quem).join(", ")}{resultado.msg ? ` (${resultado.msg})` : ""}</span>}
                  {resultado.faltam.length > 0 && <span>Faltam: {resultado.faltam.map(quem).join(", ")}</span>}
                </Caixa>
              )}
            </div>
            <Caixa style={{ flex: "1 1 320px", maxWidth: 400, padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
              <b style={{ fontWeight: 600 }}>{nome}</b>
              <span className="gz-nota">vale até {fim.split("-").reverse().join("/")} · {amostra === "nao" ? "sem amostra" : amostra === "auto" ? "amostra aprovada sozinha" : "amostra com sua aprovação"}</span>
              {linhas.map((l) => (
                <div key={l.p.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13 }}>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.p.titulo}</span>
                  <b style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{pct(l.c)}</b>
                </div>
              ))}
              <span className="gz-nota">{criadores.length} criador(es){porCriador ? " · um convite para cada, com o nome dele" : " · um convite para todos"}</span>
              {previa && !previa.pendencias?.length && (
                <div style={{ border: "1px solid var(--pm-am)", background: "var(--pm-ams)", borderRadius: 10, padding: 10, fontSize: 13 }}>
                  <div style={{ display: "flex", gap: 6, alignItems: "center", fontWeight: 600 }}><AlertTriangle className="h-4 w-4" />Vai ser enviado no TikTok, sem volta</div>
                  <div style={{ whiteSpace: "pre-wrap", marginTop: 4 }}>{previa.exemplo}</div>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
                <button type="button" className="gz-btn gz-btn--outline" disabled={enviando} onClick={() => setPasso(2)}>Voltar</button>
                {resultado?.ok.length && !resultado.falhou.length && !resultado.faltam.length
                  ? <button type="button" className="gz-btn gz-btn--primary" onClick={onFechar}>Fechar</button>
                  : !previa || previa.pendencias?.length
                    ? <button type="button" className="gz-btn gz-btn--primary" onClick={conferir}>Conferir</button>
                    : <button type="button" className="gz-btn gz-btn--primary" disabled={enviando || (prejuizo.length > 0 && !ciente)}
                        onClick={() => enviar(resultado ? [...resultado.falhou, ...resultado.faltam] : undefined)}>
                        {enviando && <Loader2 className="h-4 w-4 animate-spin" />}{resultado ? "Tentar os que faltaram" : "Enviar convite"}
                      </button>}
              </div>
            </Caixa>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const campo: React.CSSProperties = { height: 38, border: "1px solid var(--pm-bc)", borderRadius: 6, padding: "0 12px", font: "inherit", background: "var(--pm-s)", color: "var(--pm-t)" };
const campoPct: React.CSSProperties = { width: 64, height: 32, border: "1px solid var(--pm-bc)", borderRadius: 6, padding: "0 8px", textAlign: "right", font: "inherit", background: "var(--pm-s)", color: "var(--pm-t)" };
const lerPct = (s: string) => { const v = Number(String(s).replace("%", "").replace(",", ".").trim()); return Number.isFinite(v) && v >= 1 && v <= 80 ? Math.round(v * 2) / 2 : null; };

function LinhaProduto({ p, valor, onValor }: { p: Produto; valor: number | undefined; onValor: (v: number | undefined) => void }) {
  const marcado = valor != null;
  const [txt, setTxt] = useState(valor != null ? String(valor).replace(".", ",") : "");
  useEffect(() => { setTxt(valor != null ? String(valor).replace(".", ",") : ""); }, [valor]);
  const c = valor ?? p.comissaoAberta;
  const { pior, maxPct } = sobraDoProduto(p, c);
  const antes = sobraDoProduto(p, 0).pior;
  const cor = !pior ? "var(--pm-t3)" : pior.sobra < 0 ? "var(--pm-r)" : pior.sobra / (pior.sku.preco || 1) < 0.08 ? "var(--pm-am)" : "var(--pm-g)";
  return (
    <tr style={marcado ? undefined : { opacity: 0.75 }}>
      <td><input type="checkbox" checked={marcado} onChange={(e) => onValor(e.target.checked ? p.comissaoAberta || 10 : undefined)} aria-label={`Incluir ${p.titulo}`} /></td>
      <td>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <Foto src={p.imagem} />
          <div style={{ minWidth: 0 }}>
            <b style={{ fontWeight: 600, display: "block", maxWidth: 340, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={p.titulo}>{p.titulo}</b>
            <span className="gz-nota">{p.skus.length > 1 ? `${p.skus.length} variações` : p.skus[0]?.seller_sku ? `SKU ${p.skus[0].seller_sku}` : "sem SKU ativo"}{p.criadoresVitrine ? ` · ${p.criadoresVitrine} criadores com ele na vitrine` : ""}</span>
          </div>
        </div>
      </td>
      <td className="r">{brl(p.precoMin)}{p.precoMax != null && p.precoMax !== p.precoMin && <span className="gz-nota" style={{ display: "block" }}>a {brl(p.precoMax)}</span>}</td>
      <td className="r">{p.vendas30d}</td>
      <td className="r">{pct(p.comissaoAberta)}</td>
      <td className="r">{antes ? <>{brl(antes.sobra)}<span className="gz-nota" style={{ display: "block" }}>{pct((antes.sobra / (antes.sku.preco || 1)) * 100)}</span></> : <span className="gz-nota">sem custo</span>}</td>
      <td className="r">
        <input value={txt} disabled={!marcado} inputMode="decimal" aria-label={`Comissão do convite para ${p.titulo}`} style={campoPct}
          onChange={(e) => setTxt(e.target.value)} onBlur={() => { const v = lerPct(txt); if (v != null) onValor(v); else setTxt(String(valor ?? "").replace(".", ",")); }} />
      </td>
      <td className="r">{pior ? <><b style={{ color: cor, fontWeight: 600 }}>{brl(pior.sobra)}</b><span className="gz-nota" style={{ display: "block" }}>{p.skus.length > 1 ? `na de ${brl(pior.sku.preco)}` : `${pct((pior.sobra / (pior.sku.preco || 1)) * 100)} do preço`}</span></> : "—"}</td>
      <td className="r gz-nota">{maxPct != null ? pct(maxPct) : "—"}</td>
    </tr>
  );
}

function Checagem({ ok, texto, aviso, info }: { ok: boolean; texto: string; aviso?: boolean; info?: boolean }) {
  const cor = info ? "var(--pm-st5)" : ok ? "var(--pm-g)" : aviso ? "var(--pm-am)" : "var(--pm-r)";
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 13.5 }}>
      <span aria-hidden="true" style={{ width: 18, height: 18, borderRadius: "50%", background: cor, color: "#fff", display: "grid", placeItems: "center", fontSize: 11, fontWeight: 700, flex: "none", marginTop: 1 }}>{info ? "i" : ok ? "✓" : "!"}</span>
      <span>{texto}</span>
    </div>
  );
}

