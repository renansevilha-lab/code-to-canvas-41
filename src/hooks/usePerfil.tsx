import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { useAuth } from "@/hooks/useAuth";

export type Perfil = {
  nome: string | null;
  modulos: string[];
  ativo: boolean;
};

type PerfilCtx = {
  perfil: Perfil | null;
  loading: boolean;
  temAcesso: (slug: string) => boolean;
};

const Ctx = createContext<PerfilCtx>({
  perfil: null,
  loading: true,
  temAcesso: () => false,
});

export function PerfilProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [perfil, setPerfil] = useState<Perfil | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancel = false;
    if (!user) {
      setPerfil(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    (async () => {
      const { data } = await supabaseExternal
        .from("perfis_usuario")
        .select("nome, modulos, ativo")
        .eq("user_id", user.id)
        .maybeSingle();
      if (cancel) return;
      setPerfil(
        data
          ? {
              nome: (data as any).nome ?? null,
              modulos: ((data as any).modulos ?? []) as string[],
              ativo: !!(data as any).ativo,
            }
          : null,
      );
      setLoading(false);
    })();
    return () => {
      cancel = true;
    };
  }, [user]);

  const temAcesso = (slug: string) => {
    if (!perfil || !perfil.ativo) return false;
    // "livre": tela aberta a qualquer pessoa com login ativo (ex.: Tarefas)
    if (slug === "livre") return true;
    if (perfil.modulos.includes("todos")) return true;
    if (perfil.modulos.includes(slug)) return true;
    // "financeiro" é superconjunto de "devolucoes": quem tem o financeiro
    // completo continua vendo a aba de Devoluções sem precisar do módulo à parte.
    if (slug === "devolucoes" && perfil.modulos.includes("financeiro")) return true;
    // "tv" = só a tela Monitor (TV); quem tem o galpão também abre.
    if (slug === "tv" && perfil.modulos.includes("galpao")) return true;
    return false;
  };

  return <Ctx.Provider value={{ perfil, loading, temAcesso }}>{children}</Ctx.Provider>;
}

export function usePerfil() {
  return useContext(Ctx);
}

// Módulos de acesso (perfis_usuario.modulos). Fonte única — usada também na
// tela de administração de acessos.
export const MODULOS: Array<{ slug: string; label: string; desc: string }> = [
  { slug: "dashboard", label: "Visão & indicadores", desc: "Dashboard, Metas, Tendências, Anomalias" },
  { slug: "galpao", label: "Galpão", desc: "Separação e Fulfillment (operação do galpão)" },
  { slug: "devolucoes", label: "Devoluções", desc: "Só a aba de Devoluções (dar entrada, marcar, emitir NF) — sem os relatórios financeiros" },
  { slug: "separacao", label: "Pedidos", desc: "Pedidos e Pedidos Integrados (com margem/custo)" },
  { slug: "produtos", label: "Produtos", desc: "Catálogo, Produtos, Mapeamento SKUs, Amazon" },
  { slug: "ads", label: "Mídia & Canais", desc: "ADS Shopee, ADS Mercado Livre, Promoções" },
  { slug: "financeiro", label: "Financeiro", desc: "DRE, Fluxo de Caixa, Contas a Pagar, Carteira (inclui Devoluções)" },
  { slug: "ia", label: "IA · Anúncios", desc: "Prompts e contextos do gerador de anúncios com IA" },
  { slug: "custos", label: "Custos e Preços", desc: "Produção › Custos e Preços: custo dos fabricados, cenários e tabela de atacado (precisa também do Galpão para abrir a Produção)" },
  { slug: "tv", label: "Monitor (TV)", desc: "Só a tela Monitor (expedição e compras, sem valores). Use num login próprio da TV: ele não é desconectado por inatividade" },
  { slug: "todos", label: "Administrador", desc: "Acesso total + gestão de usuários" },
];

// Mapa rota -> módulo. Prefix match (mais longo vence).
const ROTA_MODULO: Array<[string, string]> = [
  ["/metas", "dashboard"],
  ["/anomalias", "dashboard"],
  ["/tendencias", "dashboard"],
  ["/vendas", "dashboard"],
  ["/relatorios", "dashboard"],
  ["/decisoes", "todos"],
  ["/pedidos-integrados", "separacao"],
  ["/abastecimento", "galpao"],
  ["/pedidos-b2b", "financeiro"],
  ["/clientes-b2b", "financeiro"],
  ["/clientes-b2c", "financeiro"],
  ["/email-marketing", "financeiro"],
  ["/entregas-loja", "galpao"],
  ["/pedidos", "separacao"],
  ["/separacao", "galpao"],
  ["/monitoramento", "galpao"],
  ["/monitor", "tv"],
  ["/tv-expedicao", "tv"],
  ["/historico-separacao", "galpao"],
  ["/risco-cancelamento", "galpao"],
  ["/a-enviar", "galpao"],
  ["/processos", "galpao"],
  ["/rotinas", "galpao"],
  ["/tarefas", "livre"],
  ["/registro-horas", "galpao"],
  ["/fulfillment", "galpao"],
  ["/estoque", "galpao"],
  ["/compras", "galpao"],
  ["/producao", "galpao"],
  ["/usuarios", "todos"],
  ["/financeiro", "financeiro"],
  ["/contas-pagar", "financeiro"],
  ["/notas-fiscais", "financeiro"],
  ["/fiscal-impostos", "financeiro"],
  ["/fiscal-produtos", "financeiro"],
  ["/fiscal-config", "financeiro"],
  ["/fluxo-caixa", "financeiro"],
  ["/carteira-saldos", "financeiro"],
  ["/carteira", "financeiro"],
  ["/devolucoes", "devolucoes"],
  ["/atendimento-shopee", "devolucoes"],
  ["/atendimento", "devolucoes"],
  ["/reprocessar-cmv", "financeiro"],
  ["/dre", "financeiro"],
  ["/produtos-margem", "produtos"],
  ["/mapeamento-skus", "produtos"],
  ["/amazon", "produtos"],
  ["/produtos", "produtos"],
  ["/ads-shopee", "ads"],
  ["/ads", "ads"],
  ["/ads-ml", "ads"],
  ["/ads-amazon", "ads"],
  ["/saude-ml", "ads"],
  ["/promocoes-ml", "ads"],
  ["/promocoes", "ads"],
  ["/pesquisa-produtos", "ads"],
  ["/afiliados-tiktok", "ads"],
  ["/flash-sale", "ads"],
  ["/promocoes-shopee", "ads"],
  ["/ia/", "ia"],
  ["/", "dashboard"],
];

export function moduloDaRota(pathname: string): string {
  const match = ROTA_MODULO.find(([p]) => (p === "/" ? pathname === "/" : pathname.startsWith(p)));
  return match ? match[1] : "dashboard";
}

export function primeiraRotaPermitida(modulos: string[]): string {
  const preferencia: Array<[string, string]> = [
    ["dashboard", "/"],
    // Galpão cai no checklist do dia, não na fila de separação: a rotina
    // matinal é a primeira coisa a fazer ao abrir o sistema. Quem tem
    // `dashboard` (ou `todos`) continua indo para o Dashboard.
    ["galpao", "/processos"],
    ["separacao", "/pedidos-integrados"],
    ["financeiro", "/dre"],
    ["produtos", "/amazon"],
    ["ads", "/ads-shopee"],
    ["devolucoes", "/devolucoes"],
    ["ia", "/ia/anuncios"],
    ["tv", "/monitor"],
  ];
  if (modulos.includes("todos")) return "/";
  for (const [slug, rota] of preferencia) {
    if (modulos.includes(slug)) return rota;
  }
  return "/";
}
