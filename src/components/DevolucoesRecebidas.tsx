import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BotaoAnexar, GaleriaAnexos, JanelaAnexos, MiniaturasPendentes } from "@/components/devolucoes/Anexos";
import { Copiavel } from "@/components/devolucoes/Copiavel";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PackageSearch, Loader2, Check, ScanLine, AlertTriangle, Package as PackageIcon, Minus, Plus, ClipboardCheck, Paperclip } from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";

import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY } from "@/integrations/supabase/external-client";
import { useAuth } from "@/hooks/useAuth";
import { rotuloCanal } from "@/lib/canais";
import {
  contarAnexos, descartarPendentes, prepararAnexos, registrarAnexos, subirArquivos, type AnexoPendente,
} from "@/lib/devolucaoAnexos";
import { lerVariacoes, textoVariacao } from "@/lib/devolucoes";

// ============================================================================
// Devoluções recebidas (Fase A) — o pacote físico chega, o operador bipa/digita
// o rastreio (BR…) ou o nº do pedido; casa com o pedido e:
//   (a) "Só registrar" — dá entrada rápida (status 'recebida', a conferir); ou
//   (b) "Registrar conferido" — já confere itens (qtd + estado) -> 'conferida'.
// A lista permite CONFERIR depois um registro pendente. Mostra o status Shopee.
// Backend: devolucoes_recebidas + devolucao_recebida_itens.
// Mercado Livre: a etiqueta de devolução NÃO traz o nº do pedido — o QR é
// {"id":"<shipment_id>","t":"lm"} e o código de barras é o mesmo número. Esse id
// não existe em nenhuma tabela nossa, então a bipagem só casa consultando o ML
// (edge fn ml-devolucao-lookup → GET /shipments/{id} → order_id, com cache em
// ml_envio_devolucao). É o único caminho: não há nº de pedido na etiqueta.
// TikTok Shop: a etiqueta J&T (999881…) casa por tiktok_rastreios (edge fn
// tiktok-rastreio); status/itens/motivo vêm de tiktok_pedidos/_itens/_devolucoes.
// Anexos (30/nov/2026): foto/vídeo/PDF por item ou gerais, na conferência e pela lista
// (botão Anexos, inclusive nas já conferidas) — src/lib/devolucaoAnexos.ts.
// ============================================================================

type Estado = "ok" | "quebrado" | "furado" | "faltando";
const ESTADOS: { id: Estado; label: string; cor: string }[] = [
  { id: "ok", label: "OK", cor: "#0E8A5F" },
  { id: "quebrado", label: "Quebrado", cor: "#C9432F" },
  { id: "furado", label: "Furado", cor: "#C9432F" },
  { id: "faltando", label: "Faltando", cor: "#B7791F" },
];

function canalCor(m: string | null): string {
  const u = (m ?? "").toUpperCase();
  if (u.includes("SHOPEE")) return "#EE4D2D";
  if (u.includes("MERCADO")) return "#B7791F";
  if (u.includes("AMAZON")) return "#2F6FB0";
  return "#6C7481";
}
function situacaoCor(s: string | null): string {
  const u = (s ?? "").toLowerCase();
  if (u.includes("entreg")) return "#0E8A5F";
  if (u.includes("trânsit") || u.includes("transit")) return "#2F6FB0";
  return "#6C7481";
}
function shopeeCor(s: string | null): string {
  const u = (s ?? "").toUpperCase();
  if (u === "COMPLETED") return "#0E8A5F";
  if (u === "TO_RETURN" || u === "CANCELLED" || u === "IN_CANCEL") return "#C9432F";
  if (u === "TO_CONFIRM_RECEIVE" || u === "SHIPPED" || u === "PROCESSED") return "#2F6FB0";
  return "#6C7481";
}
function envioCor(e: string | null): string {
  const u = (e ?? "").toLowerCase();
  if (u.includes("full")) return "#6E56CF";
  if (u.includes("xpress") || u.includes("spx")) return "#EE4D2D";
  if (u.includes("rápid") || u.includes("rapid") || u.includes("turbo")) return "#B7791F";
  if (u.includes("mercado") || u.includes("meli")) return "#2F6FB0";
  return "#6C7481";
}

interface ItemEsperado { sku: string | null; nome: string | null; qtd: number }
interface Conferido { sku: string | null; nome: string | null; qtd_esperada: number; qtd_recebida: number; estado: Estado; obs: string }
interface PedidoMatch {
  order_sn: string | null; tiny_numero: string | null; marca_canal: string | null;
  situacao: string | null; shopee_status: string | null; rastreio: string | null;
  forma_envio: string | null; motivo_cancelamento: string | null;
  motivo_devolucao: string | null; texto_devolucao: string | null;
  itens: ItemEsperado[]; ja_recebida_em: string | null;
}
interface Recebida {
  id: string; order_sn: string | null; tiny_numero: string | null; marca_canal: string | null;
  shopee_status: string | null; forma_envio: string | null; motivo_devolucao: string | null;
  status: string; recebido_em: string; recebido_por: string | null;
  conferido_ok: boolean | null; observacao: string | null;
  devolucao_recebida_itens?: {
    sku: string | null; nome_produto?: string | null; estado?: string | null; observacao?: string | null;
    qtd_esperada?: number | null; qtd_recebida?: number | null;
  }[];
}

const num = (x: unknown) => { const n = Number(x ?? 0); return Number.isFinite(n) ? n : 0; };
const empresaDoCanal = (m: string | null) => (/sevilla|svl/i.test(m ?? "") ? "SVL Store" : "ACZ Pet");
const marketplaceDoCanal = (m: string | null): string | null => {
  const u = (m ?? "").toLowerCase();
  if (u.includes("shopee")) return "shopee";
  if (u.includes("mercado")) return "mercadolivre";
  if (u.includes("amazon")) return "amazon";
  return null;
};

type Remetente = { order_id: string; canal: string | null; data_pedido: string; primeiro_produto: string | null; tiny_numero: string | null };

// O status do pedido vem do espelho do marketplace — nem sempre é Shopee.
function rotuloMkt(marca: string | null | undefined): string {
  const m = marca ?? "";
  return /mercado/i.test(m) ? "ML" : /amazon/i.test(m) ? "Amazon" : /tiktok/i.test(m) ? "TikTok" : "Shopee";
}

function construirItens(sep: { itens_json?: unknown; sku_unico?: string | null; nome_produto?: string | null; qtd_unidades?: number | string | null } | undefined): ItemEsperado[] {
  if (!sep) return [];
  const arr = sep.itens_json as Array<{ produto?: { sku?: string; descricao?: string }; quantidade?: number | string }> | null;
  if (Array.isArray(arr) && arr.length) {
    return arr.map((it) => ({ sku: it.produto?.sku ?? null, nome: it.produto?.descricao ?? null, qtd: num(it.quantidade) }));
  }
  if (sep.sku_unico) return [{ sku: sep.sku_unico, nome: sep.nome_produto ?? null, qtd: num(sep.qtd_unidades) }];
  return [];
}

function useFotos(skus: (string | null | undefined)[]) {
  const chave = useMemo(() => Array.from(new Set(skus.filter((s): s is string => !!s))).sort(), [skus]);
  return useQuery({
    queryKey: ["devrec", "fotos", chave],
    enabled: chave.length > 0,
    staleTime: 30 * 60 * 1000,
    queryFn: async (): Promise<Record<string, string>> => {
      const map: Record<string, string> = {};
      for (let i = 0; i < chave.length; i += 300) {
        const lote = chave.slice(i, i + 300);
        const { data } = await supabaseExternal.from("view_foto_produto").select("sku,foto").in("sku", lote);
        for (const r of (data ?? []) as { sku: string; foto: string | null }[]) if (r.foto) map[r.sku] = r.foto;
      }
      return map;
    },
  });
}

function Foto({ url, nome, className }: { url?: string | null; nome?: string | null; className?: string }) {
  if (!url) {
    return (
      <div className={cn("rounded-[13px] bg-muted flex items-center justify-center shrink-0", className)}>
        <PackageIcon className="h-5 w-5 text-muted-foreground" />
      </div>
    );
  }
  return (
    <img src={url} alt={nome ?? ""} loading="lazy"
      className={cn("rounded-[13px] object-cover bg-muted shrink-0", className)}
      onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")} />
  );
}

function Pill({ cor, children }: { cor: string; children: ReactNode }) {
  return (
    <span className="text-[12px] font-semibold px-2.5 py-1 rounded-full whitespace-nowrap"
      style={{ background: `${cor}1F`, color: cor }}>
      {children}
    </span>
  );
}

export function DevolucoesRecebidas({ buscaInicial }: { buscaInicial?: { codigo: string; n: number } | null } = {}) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [termo, setTermo] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [pedido, setPedido] = useState<PedidoMatch | null>(null);
  const [conf, setConf] = useState<Conferido[]>([]);
  const [obs, setObs] = useState("");
  const [salvando, setSalvando] = useState(false);
  // Se setado, estamos conferindo um registro JÁ existente (da lista).
  const [conferindoId, setConferindoId] = useState<string | null>(null);
  // Etiqueta do ML que a API não mostra (devolução ao remetente): lista de candidatos
  const [mostrarRemetente, setMostrarRemetente] = useState(false);
  // Anexos escolhidos e ainda não salvos. O id da devolução nova nasce aqui (e não no
  // banco) porque os arquivos sobem antes dela, e tentar de novo reaproveita o mesmo id.
  const [anexos, setAnexos] = useState<AnexoPendente[]>([]);
  const novoId = useRef<string | null>(null);
  const [janela, setJanela] = useState<Recebida | null>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  // Vindo de "Dar entrada" (aba Perdas Shopee): já busca o pedido.
  useEffect(() => {
    if (!buscaInicial?.codigo) return;
    setTermo(buscaInicial.codigo);
    void buscar(buscaInicial.codigo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buscaInicial?.n]);

  // Pedidos ML não entregues (despachados por nós) que voltam ao vendedor e
  // ainda não foram recebidos. A etiqueta da volta ("MELI #0", QR 4788…) não
  // existe na API; o "Ref. ID" impresso nela é o envio original.
  const remetenteQ = useQuery({
    queryKey: ["devrec", "ao-remetente"],
    enabled: mostrarRemetente,
    staleTime: 60 * 1000,
    queryFn: async (): Promise<Remetente[]> => {
      const { data, error } = await supabaseExternal
        .from("view_ml_devolucao_ao_remetente")
        .select("order_id, canal, data_pedido, primeiro_produto, tiny_numero")
        .is("recebido_em", null)
        .order("data_pedido", { ascending: false })
        .limit(40);
      if (error) throw error;
      return (data ?? []) as Remetente[];
    },
  });

  const listaQ = useQuery({
    queryKey: ["devolucoes-recebidas"],
    queryFn: async (): Promise<Recebida[]> => {
      const { data, error } = await supabaseExternal
        .from("devolucoes_recebidas")
        .select("id, order_sn, tiny_numero, marca_canal, shopee_status, forma_envio, motivo_devolucao, status, recebido_em, recebido_por, conferido_ok, observacao, devolucao_recebida_itens(sku, nome_produto, estado, observacao, qtd_esperada, qtd_recebida)")
        .order("recebido_em", { ascending: false })
        .limit(100);
      if (error) throw error;
      return (data ?? []) as Recebida[];
    },
    refetchOnWindowFocus: false,
  });

  const lista = listaQ.data ?? [];
  const idsLista = lista.map((r) => r.id);
  const qtdAnexosQ = useQuery({
    queryKey: ["devolucao-anexos", "contagem", idsLista],
    enabled: idsLista.length > 0,
    queryFn: () => contarAnexos(idsLista),
    placeholderData: (ant) => ant,
  });
  const fotosItens = useFotos(conf.map((c) => c.sku));
  const fotosLista = useFotos(lista.map((r) => r.devolucao_recebida_itens?.[0]?.sku));
  // variação vendida (08/dez/2026, pedido do dono): nome da variação pelo pedido, na lista e na conferência
  const idsVar = useMemo(() => [...new Set([...lista.map((r) => r.order_sn ?? ""), pedido?.order_sn ?? ""].filter(Boolean))].sort(), [lista, pedido?.order_sn]);
  const variacoesQ = useQuery({ queryKey: ["devrec", "variacoes", idsVar.join(",")], queryFn: () => lerVariacoes(idsVar), enabled: idsVar.length > 0, staleTime: 10 * 60_000 });

  /** salvos = os arquivos já pertencem a uma devolução gravada: não apagar do armazenamento. */
  function limparAnexos(salvos = false) {
    descartarPendentes(anexos, !salvos);
    setAnexos([]);
    novoId.current = null;
  }
  function anexar(arquivos: File[], indice: number | null) {
    const c = indice == null ? null : conf[indice];
    const { ok, recusados } = prepararAnexos(arquivos, indice, c ? { sku: c.sku, nome: c.nome } : null);
    if (recusados.length) toast.error("Arquivo não anexado", { description: recusados.join(" · ") });
    setAnexos((v) => [...v, ...ok]);
  }
  function tirarAnexo(p: AnexoPendente) {
    descartarPendentes([p], true);
    setAnexos((v) => v.filter((x) => x.chave !== p.chave));
  }

  function limpar(anexosSalvos = false) {
    limparAnexos(anexosSalvos);
    setTermo(""); setPedido(null); setConf([]); setObs(""); setConferindoId(null); inputRef.current?.focus();
  }

  async function buscar(valor?: string) {
    const raw = (valor ?? termo).trim();
    if (!raw || salvando) return;
    limparAnexos();
    setBuscando(true); setErro(null); setPedido(null); setConf([]); setConferindoId(null); setObs(""); setMostrarRemetente(false);
    try {
      // Blocos alfanuméricos do valor bipado (>= 8) + o texto inteiro se for puro
      // alfanumérico. Cobre order_sn, rastreio com/sem "BR" e com/sem sufixo SPX,
      // e QR embrulhado (URL). Match: order_sn/Tiny exato ou rastreio por prefixo.
      const up = raw.toUpperCase();
      const tokens = Array.from(new Set([
        ...(/^[A-Z0-9]+$/.test(up) ? [up] : []),
        ...(up.match(/[A-Z0-9]{8,}/g) ?? []),
      ])).slice(0, 6);
      const sel = "numero_ecommerce, numero_pedido, marca_canal, situacao, codigo_rastreamento, forma_envio";
      type PT = { numero_ecommerce: string | null; numero_pedido: string | null; marca_canal: string | null; situacao: string | null; codigo_rastreamento: string | null; forma_envio: string | null };
      const ors: string[] = [];
      for (const t of tokens) ors.push(`numero_ecommerce.eq.${t}`, `numero_pedido.eq.${t}`, `codigo_rastreamento.ilike.${t}*`);
      let data: PT[] = [];
      if (ors.length) {
        const r1 = await supabaseExternal.from("pedidos_tiny").select(sel).or(ors.join(",")).limit(5);
        if (r1.error) throw r1.error;
        data = (r1.data ?? []) as PT[];
      }
      // Fallback: rastreio que CONTÉM um dos blocos (QR com prefixo/sufixo diferente, ou
      // leitor que entrega só os dígitos do BR…F da Shopee). Tenta do maior para o menor —
      // olhar só o maior falhava quando o QR trazia outro bloco mais comprido.
      if (data.length === 0) {
        for (const t of [...tokens].filter((x) => x.length >= 10).sort((a, b) => b.length - a.length).slice(0, 3)) {
          const r2 = await supabaseExternal.from("pedidos_tiny").select(sel).ilike("codigo_rastreamento", `%${t}%`).limit(3);
          data = (r2.data ?? []) as PT[];
          if (data.length) break;
        }
      }
      // Fallback 3: rastreio FORWARD que o Tiny não capturou (~1/3 dos pedidos Shopee vêm
      // com codigo_rastreamento NULL). shopee_rastreio guarda o rastreio de ida completo
      // (BR…SPXLM…) puxado da Shopee (cron); a etiqueta bipada é o prefixo dele.
      if (data.length === 0) {
        const maior = [...tokens].sort((a, b) => b.length - a.length)[0];
        if (maior && maior.length >= 10) {
          const rr = await supabaseExternal.from("shopee_rastreio")
            .select("order_sn, shop_id")
            .ilike("tracking_number", `${maior}%`)
            .limit(1);
          const osn = (rr.data?.[0] as { order_sn?: string } | undefined)?.order_sn;
          if (osn) {
            const r3 = await supabaseExternal.from("pedidos_tiny").select(sel).eq("numero_ecommerce", osn).limit(1);
            data = (r3.data ?? []) as PT[];
            if (data.length === 0) {
              const shop = (rr.data?.[0] as { shop_id?: number } | undefined)?.shop_id;
              const canal = shop === 522186766 ? "Shopee (Ottz Pet)" : shop === 759046323 ? "Bumi Pet [Shopee]" : null;
              data = [{ numero_ecommerce: osn, numero_pedido: null, marca_canal: canal, situacao: null, codigo_rastreamento: maior, forma_envio: null }];
            }
          }
        }
      }
      // Fallback 4: rastreio REVERSO de devolução Shopee (buyer return) -> order_sn -> pedido.
      // A etiqueta de devolução do comprador traz um rastreio NOVO (BR…Y/G), diferente do
      // forward que guardamos; ele fica em shopee_devolucoes.tracking_number.
      if (data.length === 0) {
        const maior = [...tokens].sort((a, b) => b.length - a.length)[0];
        if (maior && maior.length >= 10) {
          const rd = await supabaseExternal.from("shopee_devolucoes")
            .select("order_sn, shop_id")
            .ilike("tracking_number", `%${maior}%`)
            .limit(1);
          const osn = (rd.data?.[0] as { order_sn?: string } | undefined)?.order_sn;
          if (osn) {
            const r3 = await supabaseExternal.from("pedidos_tiny").select(sel).eq("numero_ecommerce", osn).limit(1);
            data = (r3.data ?? []) as PT[];
            if (data.length === 0) {
              // pedido não está no espelho Tiny — monta card mínimo pelo order_sn do return
              const shop = (rd.data?.[0] as { shop_id?: number } | undefined)?.shop_id;
              const canal = shop === 522186766 ? "Shopee (Ottz Pet)" : shop === 759046323 ? "Bumi Pet [Shopee]" : null;
              data = [{ numero_ecommerce: osn, numero_pedido: null, marca_canal: canal, situacao: null, codigo_rastreamento: maior, forma_envio: null }];
            }
          }
        }
      }
      // nº do pedido no marketplace quando difere da chave do Tiny (pack do ML)
      let pedidoMkt: string | null = null;
      // Fallback TikTok: etiqueta J&T/TikTok (999881…). O Tiny não guarda o rastreio
      // dos pedidos TikTok da ACZ; tiktok_rastreios é preenchida pela edge fn
      // tiktok-rastreio (cron) a partir da API do TikTok.
      if (data.length === 0) {
        const numeros = tokens.filter((t) => /^\d{10,20}$/.test(t));
        if (numeros.length) {
          const rt = await supabaseExternal.from("tiktok_rastreios").select("order_id").in("rastreio", numeros).limit(1);
          const oid = (rt.data?.[0] as { order_id?: string } | undefined)?.order_id;
          if (oid) {
            pedidoMkt = oid;
            const r6 = await supabaseExternal.from("pedidos_tiny").select(sel).eq("numero_ecommerce", oid).limit(1);
            data = (r6.data ?? []) as PT[];
            if (data.length === 0) {
              data = [{ numero_ecommerce: oid, numero_pedido: null, marca_canal: "TikTok Shop", situacao: null, codigo_rastreamento: numeros[0], forma_envio: null }];
            }
          }
        }
      }
      // Fallback 5: etiqueta de DEVOLUÇÃO do Mercado Livre — o código bipado é o
      // id do ENVIO de retorno, que só o ML sabe traduzir em nº de pedido.
      let avisoMl: string | null = null;
      // Só pergunta ao ML quando o código TEM CARA de ML: o QR {"id":…,"t":"lm"} ou um
      // número puro de 10–11 dígitos (id de envio / Ref. ID). Rastreio da Shopee
      // (BR26…F, 12–13 dígitos), dos Correios (AP…BR) e da J&T/TikTok (15 dígitos)
      // não vão ao ML — antes iam, e a tela mostrava a mensagem do ML para pacote
      // da Shopee que não estava no espelho.
      const ehEtiquetaMl = /"t"\s*:\s*"lm"/i.test(raw) || /^\s*\d{10,11}\s*$/.test(raw);
      if (data.length === 0 && ehEtiquetaMl) {
        try {
          const { data: mlData, error: mlErro } = await supabaseExternal.functions.invoke(
            "ml-devolucao-lookup",
            { body: { codigo: raw } },
          );
          if (mlErro) throw mlErro;
          const ml = mlData as {
            ok?: boolean; order_id?: string | null; motivo?: string;
            tipo?: string | null; tracking?: string | null;
            tentativas?: { erro?: string }[];
          } | null;
          if (ml?.ok && ml.order_id) {
            pedidoMkt = ml.order_id;
            // Pedido de carrinho (pack) no ML: o Tiny registra pelo pack_id, não
            // pelo order_id — procurar só pelo order_id deixava o card vazio.
            const { data: pk } = await supabaseExternal.from("pedidos").select("pack_id").eq("id", ml.order_id).maybeSingle();
            const chaves = [ml.order_id, (pk as { pack_id?: string | null } | null)?.pack_id]
              .filter((x): x is string => !!x);
            const r5 = await supabaseExternal.from("pedidos_tiny").select(sel).in("numero_ecommerce", chaves).limit(1);
            data = (r5.data ?? []) as PT[];
            if (data.length === 0) {
              // pedido do ML fora do espelho do Tiny — card mínimo pelo nº do ML
              data = [{
                numero_ecommerce: ml.order_id, numero_pedido: null,
                marca_canal: "Mercado Livre", situacao: null,
                codigo_rastreamento: ml.tracking ?? null, forma_envio: null,
              }];
            }
          } else if (ml) {
            avisoMl = ml.tentativas?.[0]?.erro ?? ml.motivo ?? null;
          }
        } catch {
          /* ML fora do ar / sem token: cai na mensagem padrão abaixo */
        }
      }
      if (data.length === 0) {
        if (avisoMl) {
          setErro(
            "O Mercado Livre não mostra esta etiqueta — costuma ser DEVOLUÇÃO AO REMETENTE (pacote não entregue, remetente \"MELI #0\"). " +
            "Digite o Ref. ID impresso no topo da etiqueta, ou escolha o pedido abaixo.",
          );
          setMostrarRemetente(true);
        } else {
          setErro(`Pedido não encontrado para "${raw}". Confira o código e tente de novo.`);
        }
        return;
      }
      const pt = data[0] as { numero_ecommerce: string | null; numero_pedido: string | null; marca_canal: string | null; situacao: string | null; codigo_rastreamento: string | null; forma_envio: string | null };

      // separacao_tiny é chaveada como o Tiny (pack); pedidos/itens do marketplace, pelo pedido
      const idMkt = pedidoMkt ?? pt.numero_ecommerce ?? "";
      const [{ data: sepRows }, { data: pRow }, { data: jaRec }, { data: devRows }, { data: itensMkt }] = await Promise.all([
        supabaseExternal.from("separacao_tiny").select("sku_unico, nome_produto, qtd_unidades, qtd_skus, itens_json").eq("numero_ecommerce", pt.numero_ecommerce).limit(1),
        supabaseExternal.from("pedidos").select("status_pedido, opcao_envio, motivo_cancelamento").eq("id", idMkt).maybeSingle(),
        supabaseExternal.from("devolucoes_recebidas").select("recebido_em").eq("order_sn", idMkt).order("recebido_em", { ascending: false }).limit(1),
        supabaseExternal.from("shopee_devolucoes").select("reason, text_reason").eq("order_sn", idMkt).order("update_time", { ascending: false, nullsFirst: false }).limit(1),
        supabaseExternal.from("pedido_itens").select("sku_pai, sku_filho, nome_produto, quantidade").eq("pedido_id", idMkt).limit(50),
      ]);
      const p = pRow as { status_pedido?: string; opcao_envio?: string; motivo_cancelamento?: string } | null;
      const dev = devRows?.[0] as { reason?: string; text_reason?: string } | undefined;
      let itens = construirItens(sepRows?.[0]);
      if (itens.length === 0) {
        // Full / pedido que não passou pela nossa separação: itens do espelho do marketplace
        itens = ((itensMkt ?? []) as { sku_pai: string | null; sku_filho: string | null; nome_produto: string | null; quantidade: number | string | null }[])
          .map((it) => ({ sku: it.sku_filho || it.sku_pai || null, nome: it.nome_produto, qtd: num(it.quantidade) }));
      }
      // TikTok Shop: status, motivo e itens vêm do espelho TikTok (não de `pedidos`)
      type TtPed = { status?: string | null; cancelado_motivo?: string | null };
      type TtDev = { motivo?: string | null; motivo_texto?: string | null };
      let tt: TtPed | null = null;
      let ttDev: TtDev | null = null;
      let ttRastreio: string | null = null;
      if (/tiktok/i.test(pt.marca_canal ?? "")) {
        const [{ data: tp }, { data: td }, { data: ti }, { data: tr }, { data: tc }] = await Promise.all([
          supabaseExternal.from("tiktok_pedidos").select("status, cancelado_motivo").eq("id", idMkt).maybeSingle(),
          supabaseExternal.from("tiktok_devolucoes").select("motivo, motivo_texto").eq("order_id", idMkt).order("criado_em", { ascending: false }).limit(1),
          supabaseExternal.from("tiktok_pedido_itens").select("sku, produto_nome, is_gift").eq("pedido_id", idMkt).limit(100),
          supabaseExternal.from("tiktok_rastreios").select("rastreio").eq("order_id", idMkt).limit(1),
          supabaseExternal.from("tiktok_cancelamentos").select("motivo_texto").eq("order_id", idMkt).order("criado_em", { ascending: false }).limit(1),
        ]);
        tt = tp as TtPed | null;
        // motivo legível do cancelamento (ex.: "collection time out") quando houver
        const cancTexto = (tc?.[0] as { motivo_texto?: string | null } | undefined)?.motivo_texto;
        if (cancTexto) tt = { ...(tt ?? {}), cancelado_motivo: cancTexto };
        ttDev = (td?.[0] ?? null) as TtDev | null;
        ttRastreio = (tr?.[0] as { rastreio?: string } | undefined)?.rastreio ?? null;
        if (itens.length === 0) {
          // no TikTok cada linha é UMA unidade: agrupa por SKU
          const porSku = new Map<string, ItemEsperado>();
          for (const it of (ti ?? []) as { sku: string | null; produto_nome: string | null; is_gift: boolean | null }[]) {
            const k = `${it.sku ?? it.produto_nome ?? "?"}|${it.is_gift ? 1 : 0}`;
            const atual = porSku.get(k);
            if (atual) atual.qtd += 1;
            else porSku.set(k, { sku: it.sku, nome: it.is_gift ? `${it.produto_nome ?? ""} (brinde)` : it.produto_nome, qtd: 1 });
          }
          itens = [...porSku.values()];
        }
      }
      setPedido({
        order_sn: idMkt || null, tiny_numero: pt.numero_pedido, marca_canal: pt.marca_canal,
        situacao: pt.situacao, shopee_status: p?.status_pedido ?? tt?.status ?? null,
        forma_envio: p?.opcao_envio || pt.forma_envio || null,
        motivo_cancelamento: p?.motivo_cancelamento ?? tt?.cancelado_motivo ?? null,
        motivo_devolucao: dev?.reason ?? ttDev?.motivo ?? null, texto_devolucao: dev?.text_reason ?? ttDev?.motivo_texto ?? null,
        rastreio: pt.codigo_rastreamento ?? ttRastreio, itens,
        ja_recebida_em: (jaRec?.[0]?.recebido_em as string) ?? null,
      });
      setConf(itens.map((it) => ({ sku: it.sku, nome: it.nome, qtd_esperada: it.qtd, qtd_recebida: it.qtd, estado: "ok", obs: "" })));
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setBuscando(false);
      inputRef.current?.focus();
    }
  }

  // Abre a conferência de um registro JÁ recebido (pendente) a partir da lista.
  async function abrirConferencia(r: Recebida) {
    if (salvando) return;
    limparAnexos();
    const { data: itens } = await supabaseExternal
      .from("devolucao_recebida_itens")
      .select("sku, nome_produto, qtd_esperada, qtd_recebida, estado, observacao")
      .eq("devolucao_id", r.id).order("criado_em", { ascending: true });
    setPedido({
      order_sn: r.order_sn, tiny_numero: r.tiny_numero, marca_canal: r.marca_canal,
      situacao: null, shopee_status: r.shopee_status, forma_envio: r.forma_envio, motivo_cancelamento: null,
      motivo_devolucao: r.motivo_devolucao ?? null, texto_devolucao: null, rastreio: null, itens: [], ja_recebida_em: null,
    });
    setConf((itens ?? []).map((it) => {
      const i = it as { sku: string | null; nome_produto: string | null; qtd_esperada: number; qtd_recebida: number | null; estado: string | null; observacao: string | null };
      return { sku: i.sku, nome: i.nome_produto, qtd_esperada: num(i.qtd_esperada), qtd_recebida: i.qtd_recebida == null ? num(i.qtd_esperada) : num(i.qtd_recebida), estado: (i.estado as Estado) ?? "ok", obs: i.observacao ?? "" };
    }));
    setObs(r.observacao ?? "");
    setConferindoId(r.id);
    setErro(null); setTermo("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /** entrada de estoque da devolução conferida (só age se a venda tem nota do sistema e a saída já foi baixada) */
  async function entradaDeEstoque(devolucaoId: string, orderSn: string) {
    try {
      const { data } = await supabaseExternal.auth.getSession();
      const token = data.session?.access_token; if (!token) return;
      const r = await fetch(`${EXTERNAL_URL}/functions/v1/estoque`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, apikey: EXTERNAL_PUBLISHABLE_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ modulo: "devolucao-entrada", devolucao_id: devolucaoId, confirmar: true }),
      });
      const j = await r.json().catch(() => null);
      if (j?.nada) return; // venda sem nota do sistema, saída não baixada ou nada novo: silêncio
      const entrou = ((j?.entrou ?? []) as { sku: string; qtd: number }[]).map((x) => `${x.qtd} × ${x.sku}`).join(", ");
      if (entrou) toast.success(`Estoque: entrada lançada no Tiny (${orderSn})`, { description: entrou });
      if (j && j.ok === false) toast.error(`Estoque da devolução ${orderSn}: confira`, { description: String(j.erro ?? "não foi possível lançar a entrada"), duration: 15000 });
    } catch { /* a conferência já está salva; a entrada pode ser lançada pela tela de Estoque */ }
  }

  function setConfItem(i: number, patch: Partial<Conferido>) {
    setConf((old) => old.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  }

  async function salvar(conferir: boolean) {
    if (!pedido) return;
    setSalvando(true);
    try {
      const conferidoOk = conferir ? conf.every((c) => c.estado === "ok" && c.qtd_recebida === c.qtd_esperada) : null;
      // Arquivos primeiro: se um falhar, nada é salvo e a conferência continua na tela.
      const idAlvo = conferindoId ?? (novoId.current ??= crypto.randomUUID());
      await subirArquivos(idAlvo, anexos);

      if (conferindoId) {
        // Conferência de um registro já existente -> UPDATE.
        const { error } = await supabaseExternal.from("devolucoes_recebidas").update({
          status: "conferida", conferido_ok: conferidoOk, observacao: obs.trim() || null, atualizado_em: new Date().toISOString(),
        }).eq("id", conferindoId);
        if (error) throw error;
        await supabaseExternal.from("devolucao_recebida_itens").delete().eq("devolucao_id", conferindoId);
        if (conf.length) {
          const linhas = conf.map((c) => ({
            devolucao_id: conferindoId, sku: c.sku, nome_produto: c.nome, qtd_esperada: c.qtd_esperada,
            qtd_recebida: c.qtd_recebida, estado: c.estado, observacao: c.obs.trim() || null,
          }));
          const { error: e2 } = await supabaseExternal.from("devolucao_recebida_itens").insert(linhas);
          if (e2) throw e2;
        }
        toast.success(`Conferência do pedido ${pedido.order_sn} salva`, { description: conferidoOk ? "Tudo certo ✓" : "Com ressalva" });
      } else {
        // Novo registro (scan) -> grava com o id desta tela (só registrar OU já conferido).
        // Upsert + limpar itens: tentar de novo depois de uma falha não duplica nada.
        const devId = idAlvo;
        const { error } = await supabaseExternal.from("devolucoes_recebidas").upsert({
          id: devId, order_sn: pedido.order_sn, tiny_numero: pedido.tiny_numero, rastreio: pedido.rastreio,
          marketplace: marketplaceDoCanal(pedido.marca_canal), marca_canal: pedido.marca_canal,
          empresa: empresaDoCanal(pedido.marca_canal), shopee_status: pedido.shopee_status,
          forma_envio: pedido.forma_envio,
          motivo_devolucao: pedido.motivo_devolucao, texto_devolucao: pedido.texto_devolucao,
          status: conferir ? "conferida" : "recebida", recebido_por: user?.email ?? null,
          conferido_ok: conferidoOk, observacao: obs.trim() || null,
        }, { onConflict: "id" });
        if (error) throw error;
        if (conf.length) {
          const { error: e1 } = await supabaseExternal.from("devolucao_recebida_itens").delete().eq("devolucao_id", devId);
          if (e1) throw e1;
          const linhas = conf.map((c) => ({
            devolucao_id: devId, sku: c.sku, nome_produto: c.nome, qtd_esperada: c.qtd_esperada,
            qtd_recebida: conferir ? c.qtd_recebida : null, estado: conferir ? c.estado : null, observacao: c.obs.trim() || null,
          }));
          const { error: e2 } = await supabaseExternal.from("devolucao_recebida_itens").insert(linhas);
          if (e2) throw e2;
        }
        toast.success(
          conferir ? `Devolução ${pedido.order_sn} registrada e conferida` : `Devolução ${pedido.order_sn} registrada — a conferir`,
          { description: conferir ? (conferidoOk ? "Tudo certo ✓" : "Com ressalva") : "Confira os itens quando quiser, pela lista." },
        );
      }
      // A devolução já está salva: se só o registro dos anexos falhar, avisa e segue
      // (sem apagar os arquivos — a resposta pode ter se perdido com o registro feito).
      try {
        await registrarAnexos(idAlvo, anexos);
      } catch (e) {
        toast.error("A devolução foi salva, mas os anexos podem ter ficado de fora", {
          description: `Confira no botão Anexos da lista e anexe de novo se faltar. (${(e as Error).message})`, duration: 15000,
        });
      }
      void qc.invalidateQueries({ queryKey: ["devolucao-anexos"] });
      // Venda com nota do sistema: os itens conferidos como OK voltam ao estoque (depósito Geral do Tiny). Em segundo plano.
      if (conferir && pedido.order_sn) void entradaDeEstoque(idAlvo, pedido.order_sn);
      limpar(true);
      listaQ.refetch();
    } catch (e) {
      toast.error("Falha ao salvar devolução", { description: (e as Error).message });
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Barra de recebimento (scan-first) */}
      <Card className="p-5 border-[1.5px] border-primary flex flex-col gap-3">
        <form onSubmit={(e) => { e.preventDefault(); void buscar(); }} className="flex items-center gap-3.5">
          <ScanLine className="h-6 w-6 text-primary shrink-0" />
          <input
            ref={inputRef}
            value={termo}
            onChange={(e) => setTermo(e.target.value)}
            placeholder="Rastreio (BR…) ou nº do pedido"
            className="flex-1 min-w-0 bg-transparent border-0 outline-none font-mono text-[22px] font-semibold text-foreground placeholder:text-muted-foreground/60"
          />
          <Button type="submit" className="h-12 px-6 text-[14.5px] font-bold gap-2 shrink-0" disabled={buscando || salvando || !termo.trim()}>
            {buscando ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackageSearch className="h-4 w-4" />}
            Buscar
          </Button>
        </form>
        {erro && (
          <div className="flex items-center gap-2 rounded-[10px] px-3.5 py-2.5" style={{ background: "#C9432F14", border: "1px solid #C9432F40" }}>
            <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: "#C9432F" }} />
            <span className="text-[13px] font-medium" style={{ color: "#C9432F" }}>{erro}</span>
          </div>
        )}
        {mostrarRemetente && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Não entregues aguardando recebimento {remetenteQ.data ? `(${remetenteQ.data.length})` : ""}
            </span>
            {remetenteQ.isLoading && <Skeleton className="h-10 w-full" />}
            {remetenteQ.data?.length === 0 && (
              <span className="text-[12.5px] text-muted-foreground">Nenhum pedido não entregue pendente.</span>
            )}
            <div className="flex flex-col divide-y divide-border rounded-[10px] border max-h-72 overflow-y-auto">
              {remetenteQ.data?.map((r) => (
                <button
                  key={r.order_id}
                  type="button"
                  onClick={() => { setTermo(r.order_id); void buscar(r.order_id); }}
                  className="flex items-center gap-3 px-3 py-2 text-left hover:bg-muted/60"
                >
                  <span className="text-[12px] font-mono text-muted-foreground shrink-0">{format(parseISO(r.data_pedido), "dd/MM")}</span>
                  <span className="text-[12.5px] font-medium truncate flex-1 min-w-0">{r.primeiro_produto ?? "—"}</span>
                  <span className="text-[11px] text-muted-foreground shrink-0 hidden sm:inline">{rotuloCanal(r.canal)}</span>
                  <span className="text-[11px] font-mono text-muted-foreground shrink-0">{r.tiny_numero ? `Tiny ${r.tiny_numero}` : r.order_id}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </Card>

      {/* Pedido encontrado + conferência */}
      {pedido && (
        <Card className="p-5 flex flex-col gap-4">
          <div className="flex flex-col gap-2.5">
            {conferindoId && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-primary self-start">
                <ClipboardCheck className="h-3.5 w-3.5" /> Conferindo devolução já registrada
              </span>
            )}
            <div className="flex items-center gap-2.5 flex-wrap">
              <Copiavel valor={pedido.order_sn} className="text-2xl font-extrabold tracking-tight" />
              <Pill cor="#6C7481">Tiny <Copiavel valor={pedido.tiny_numero} oQue="Número do Tiny" /></Pill>
              <Pill cor={canalCor(pedido.marca_canal)}>{rotuloCanal(pedido.marca_canal)}</Pill>
              {pedido.forma_envio && <Pill cor={envioCor(pedido.forma_envio)}>{pedido.forma_envio}</Pill>}
              {pedido.situacao && <Pill cor={situacaoCor(pedido.situacao)}><span className="capitalize">{pedido.situacao}</span></Pill>}
              {pedido.shopee_status && <Pill cor={shopeeCor(pedido.shopee_status)}>{rotuloMkt(pedido.marca_canal)}: {pedido.shopee_status}</Pill>}
            </div>
            {pedido.rastreio && <span className="text-[12.5px] text-muted-foreground font-mono">{pedido.rastreio}</span>}
            {pedido.motivo_cancelamento && (
              <div className="inline-flex items-center gap-2 rounded-[10px] px-3 py-2 self-start" style={{ background: "#C9432F12", border: "1px solid #C9432F33" }}>
                <span className="text-[11px] font-bold uppercase tracking-wide shrink-0" style={{ color: "#C9432F" }}>Motivo cancelamento</span>
                <span className="text-[12.5px] font-medium text-foreground">{pedido.motivo_cancelamento}</span>
              </div>
            )}
            {pedido.motivo_devolucao && (
              <div className="flex flex-col gap-1 rounded-[10px] px-3 py-2 self-start max-w-full" style={{ background: "#B7791F12", border: "1px solid #B7791F33" }}>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wide shrink-0" style={{ color: "#B7791F" }}>Motivo devolução</span>
                  <span className="text-[12.5px] font-semibold text-foreground">{pedido.motivo_devolucao}</span>
                </div>
                {pedido.texto_devolucao && <span className="text-[12px] text-muted-foreground italic">“{pedido.texto_devolucao}”</span>}
              </div>
            )}
            {pedido.ja_recebida_em && !conferindoId && (
              <div className="inline-flex items-center gap-2 rounded-[10px] px-3 py-2 self-start" style={{ background: "#B7791F16", border: "1px solid #B7791F44" }}>
                <AlertTriangle className="h-3.5 w-3.5" style={{ color: "#B7791F" }} />
                <span className="text-[12.5px] font-semibold" style={{ color: "#B7791F" }}>
                  Já registrada em {format(parseISO(pedido.ja_recebida_em), "dd/MM HH:mm")}
                </span>
              </div>
            )}
          </div>

          <div className="h-px bg-border" />

          {conf.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sem itens detalhados para este pedido — registre mesmo assim e confira manualmente.</p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {conf.map((c, i) => {
                const mismatch = c.qtd_recebida !== c.qtd_esperada;
                const estCor = ESTADOS.find((e) => e.id === c.estado)?.cor ?? "#0E8A5F";
                const tint = c.estado !== "ok" ? estCor : mismatch ? "#B7791F" : null;
                return (
                  <div key={i}
                    className={cn("flex items-center gap-4 rounded-[14px] p-3.5 flex-wrap border-[1.5px]", !tint && "border-border bg-muted/50")}
                    style={tint ? { borderColor: tint, background: `${tint}12` } : undefined}>
                    <Foto url={c.sku ? fotosItens.data?.[c.sku] : undefined} nome={c.nome} className="w-[76px] h-[76px]" />
                    <div className="flex flex-col gap-0.5 min-w-[160px] flex-[1.4]">
                      <span className="text-[14.5px] font-semibold leading-tight line-clamp-2">{c.nome ?? "—"}</span>
                      {(() => { const v = pedido?.order_sn ? textoVariacao(variacoesQ.data?.[pedido.order_sn], c.sku) : null; return v ? <span className="text-[13px] font-bold" style={{ color: "#6E56CF" }}>Variação: {v.nome}</span> : null; })()}
                      <span className="text-[11.5px] text-muted-foreground font-mono">SKU {c.sku ?? "—"}</span>
                    </div>
                    <div className="flex flex-col items-center gap-0.5">
                      <span className="text-[22px] font-extrabold tabular-nums leading-none">{c.qtd_esperada}</span>
                      <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Esperado</span>
                    </div>
                    <div className="flex flex-col items-center gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setConfItem(i, { qtd_recebida: Math.max(0, c.qtd_recebida - 1) })} disabled={c.qtd_recebida <= 0}>
                          <Minus className="h-3.5 w-3.5" />
                        </Button>
                        <Input value={String(c.qtd_recebida)} onChange={(e) => setConfItem(i, { qtd_recebida: Math.max(0, parseInt(e.target.value.replace(/[^\d]/g, ""), 10) || 0) })}
                          inputMode="numeric" className="h-8 w-12 text-center text-[18px] font-extrabold font-mono px-1 tabular-nums" />
                        <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setConfItem(i, { qtd_recebida: c.qtd_recebida + 1 })}>
                          <Plus className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Recebido</span>
                    </div>
                    <div className="flex gap-1.5 flex-wrap">
                      {ESTADOS.map((e) => {
                        const active = c.estado === e.id;
                        return (
                          <button key={e.id} onClick={() => setConfItem(i, { estado: e.id })}
                            className="text-[11.5px] font-bold px-2.5 py-1.5 rounded-[8px] cursor-pointer transition-colors"
                            style={{ border: `1.5px solid ${e.cor}`, background: active ? e.cor : "transparent", color: active ? "#fff" : e.cor }}>
                            {e.label}
                          </button>
                        );
                      })}
                    </div>
                    <Input value={c.obs} onChange={(e) => setConfItem(i, { obs: e.target.value })} placeholder="Observação do item"
                      className="h-8 flex-1 min-w-[140px] text-[12.5px]" />
                    <BotaoAnexar onArquivos={(a) => anexar(a, i)} disabled={salvando}
                      rotulo={tint ? "Anexar divergência" : "Anexar"} cor={tint} />
                    <MiniaturasPendentes pendentes={anexos.filter((p) => p.indice === i)} onTirar={tirarAnexo} disabled={salvando} />
                  </div>
                );
              })}
            </div>
          )}

          {conferindoId && <GaleriaAnexos devolucaoId={conferindoId} titulo="Anexos já salvos" />}
          <MiniaturasPendentes pendentes={anexos.filter((p) => p.indice == null)} onTirar={tirarAnexo} disabled={salvando} />

          <div className="flex items-center gap-3 flex-wrap">
            <Input value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Observação geral"
              className="flex-1 min-w-[220px] h-11 bg-muted/50" />
            <BotaoAnexar onArquivos={(a) => anexar(a, null)} disabled={salvando} rotulo="Anexo geral" className="h-11 px-4 text-sm" />
            <Button variant="outline" className="h-11 px-4" disabled={salvando} onClick={() => limpar()}>Cancelar</Button>
            {conferindoId ? (
              <Button className="h-11 px-5 gap-2 font-bold" disabled={salvando} onClick={() => void salvar(true)}>
                {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
                Salvar conferência
              </Button>
            ) : (
              <>
                <Button variant="outline" className="h-11 px-4 gap-2" disabled={salvando} onClick={() => void salvar(false)}
                  title="Dá entrada agora; a conferência dos itens fica pra depois (pela lista)">
                  {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  Só registrar
                </Button>
                <Button className="h-11 px-5 gap-2 font-bold" disabled={salvando} onClick={() => void salvar(true)}>
                  {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
                  Registrar conferido
                </Button>
              </>
            )}
          </div>
        </Card>
      )}

      {/* Lista de recebidas */}
      <div className="flex flex-col gap-3">
        <span className="text-[13px] font-semibold">Devoluções recebidas</span>
        {listaQ.isLoading ? (
          <Skeleton className="h-28 w-full" />
        ) : lista.length === 0 ? (
          <Card className="border-dashed py-11 px-8 flex items-center justify-center">
            <span className="text-[13.5px] text-muted-foreground">Nenhuma devolução recebida ainda — bipe uma etiqueta para começar</span>
          </Card>
        ) : (
          <Card className="overflow-hidden p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[760px]">
                <thead>
                  <tr className="bg-muted/50 border-b text-[10.5px] uppercase tracking-wider text-muted-foreground">
                    <th className="w-[80px] py-3 px-4"></th>
                    <th className="text-left py-3 px-2 font-bold whitespace-nowrap">Recebido</th>
                    <th className="text-left py-3 px-2 font-bold whitespace-nowrap">Pedido</th>
                    <th className="text-left py-3 px-2 font-bold whitespace-nowrap">Canal</th>
                    <th className="text-left py-3 px-2 font-bold whitespace-nowrap">Conferência / Observação</th>
                    <th className="text-left py-3 px-2 font-bold whitespace-nowrap">Anexos</th>
                    <th className="text-left py-3 px-2 font-bold whitespace-nowrap">Por</th>
                  </tr>
                </thead>
                <tbody>
                  {lista.map((r) => {
                    const sku = r.devolucao_recebida_itens?.[0]?.sku ?? null;
                    const cCor = canalCor(r.marca_canal);
                    const pendente = r.status === "recebida";
                    return (
                      <tr key={r.id} className="border-b last:border-0">
                        <td className="py-2 px-4"><Foto url={sku ? fotosLista.data?.[sku] : undefined} className="w-[60px] h-[60px] rounded-[14px]" /></td>
                        <td className="py-3 px-2 text-[12.5px] text-muted-foreground font-mono whitespace-nowrap">{format(parseISO(r.recebido_em), "dd/MM HH:mm")}</td>
                        <td className="py-3 px-2 min-w-0">
                          <div className="flex flex-col leading-tight gap-0.5">
                            <Copiavel valor={r.order_sn} className="text-[12.5px] font-semibold" />
                            <span className="text-[10.5px] text-muted-foreground">Tiny <Copiavel valor={r.tiny_numero} oQue="Número do Tiny" /></span>
                            {(() => { const v = r.order_sn ? textoVariacao(variacoesQ.data?.[r.order_sn]) : null; return v ? <span className="text-[11px] font-bold" style={{ color: "#6E56CF" }} title={`SKU vendido: ${v.skus}`}>Variação: {v.nome}</span> : null; })()}
                            {r.shopee_status && (
                              <span className="text-[10px] font-semibold" style={{ color: shopeeCor(r.shopee_status) }}>{rotuloMkt(r.marca_canal)}: {r.shopee_status}</span>
                            )}
                            {r.motivo_devolucao && (
                              <span className="text-[10px] font-semibold" style={{ color: "#B7791F" }} title="Motivo da devolução (Shopee)">Devol: {r.motivo_devolucao}</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-2">
                          <div className="flex flex-col gap-1 items-start">
                            <span className="text-[11.5px] font-medium px-2.5 py-1 rounded-md whitespace-nowrap" style={{ background: `${cCor}1F`, color: cCor }}>{rotuloCanal(r.marca_canal)}</span>
                            {r.forma_envio && <span className="text-[10.5px] font-semibold" style={{ color: envioCor(r.forma_envio) }}>{r.forma_envio}</span>}
                          </div>
                        </td>
                        <td className="py-3 px-2 min-w-0">
                          {pendente ? (
                            <div className="flex items-center gap-2">
                              <span className="text-[11.5px] font-semibold px-2.5 py-1 rounded-full whitespace-nowrap shrink-0" style={{ background: "#B7791F1F", color: "#B7791F" }}>A conferir</span>
                              <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={() => void abrirConferencia(r)}>
                                <ClipboardCheck className="h-3.5 w-3.5" /> Conferir
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-3 min-w-0">
                              {r.conferido_ok ? (
                                <span className="text-[11.5px] font-semibold px-2.5 py-1 rounded-full whitespace-nowrap shrink-0" style={{ background: "#0E8A5F1F", color: "#0E8A5F" }}>Tudo certo ✓</span>
                              ) : (
                                <span className="text-[11.5px] font-semibold px-2.5 py-1 rounded-full whitespace-nowrap shrink-0" style={{ background: "#B7791F1F", color: "#B7791F" }}>Com ressalva ⚠</span>
                              )}
                              {/* QUAL é a ressalva (pedido do dono, 25/ago): item
                                  fora de "ok" e divergência de quantidade, com a
                                  observação de quem conferiu. Sempre esteve no
                                  banco — só não era exibido. */}
                              <div className="flex flex-col gap-0.5 min-w-0">
                                {!r.conferido_ok && (r.devolucao_recebida_itens ?? [])
                                  .filter((it) => (it.estado && it.estado !== "ok") || (it.qtd_recebida != null && it.qtd_esperada != null && it.qtd_recebida !== it.qtd_esperada))
                                  .map((it, i) => (
                                    <span key={i} className="text-[11px] leading-tight" style={{ color: "#B7791F" }}>
                                      <span className="font-mono font-semibold">{it.sku ?? "?"}</span>
                                      {it.estado && it.estado !== "ok" && <> · {it.estado}</>}
                                      {it.qtd_recebida != null && it.qtd_esperada != null && it.qtd_recebida !== it.qtd_esperada && (
                                        <> · recebido {it.qtd_recebida}/{it.qtd_esperada}</>
                                      )}
                                      {it.observacao && <span className="text-muted-foreground"> — {it.observacao}</span>}
                                    </span>
                                  ))}
                                <span className="text-[12.5px] text-muted-foreground truncate">{r.observacao ?? ""}</span>
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-2">
                          <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={() => setJanela(r)}
                            title="Ver ou incluir fotos, vídeos e PDF desta devolução">
                            <Paperclip className="h-3.5 w-3.5" />
                            {qtdAnexosQ.data?.[r.id] ? <span className="font-bold tabular-nums">{qtdAnexosQ.data[r.id]}</span> : "Anexar"}
                          </Button>
                        </td>
                        <td className="py-3 px-2 text-[12.5px] whitespace-nowrap">{(r.recebido_por ?? "").split("@")[0]}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>

      <JanelaAnexos onFechar={() => setJanela(null)}
        devolucao={janela && {
          id: janela.id, order_sn: janela.order_sn,
          itens: (janela.devolucao_recebida_itens ?? []).map((it) => ({ sku: it.sku, nome: it.nome_produto ?? null })),
        }} />
    </div>
  );
}
