// Pedido B2B (catálogo de atacado da Bumi): tipos e o PDF no mesmo layout da ordem de compra.
// Sem imports do React nem do Supabase: o mesmo arquivo roda no Node para conferir o resultado.
// O PDF que vai por e-mail é desenhado em supabase/functions/pedido-b2b-email/pdf.ts: mudou aqui, mude lá.
import { COMPRADOR_PADRAO, ordemCompraHtml, type OcParte } from "../compras/ui/ordemCompraHtml.ts";

export type StatusPedidoB2B = "novo" | "confirmado" | "enviado" | "cancelado";
export interface ItemPedidoB2B {
  sku: string; nome: string; gtin?: string | null; unidade: string; por_fardo?: number | null;
  qtd: number; unidades: number; preco_un: number; peso_kg?: number | null;
}
export interface PedidoB2B {
  id: string; codigo: string; nome: string; email: string | null; whatsapp: string | null; cnpj: string | null; lojista: boolean | null;
  loja: string | null; cidade: string | null; uf: string | null; tabela_id: string; tabela: string; frete: string | null; validade: string | null;
  condicoes: string[] | null; itens: ItemPedidoB2B[]; total: number; peso_kg: number | null; fardos: number;
  pagamento: string | null; previsao: string | null; observacoes: string | null;
  status: StatusPedidoB2B; envios: number; criado_em: string; atualizado_em: string; atualizado_por: string | null;
  email_enviado_em?: string | null; email_enviado_por?: string | null;
}

/** Quem vende: a ACZ com os contatos do atacado (os mesmos do catálogo). */
export const VENDEDOR: OcParte = { ...COMPRADOR_PADRAO, contato: "(64) 99910-3551 · atendimento@bumipet.com.br", responsavel: null };

const n2 = (v: number, casas = 2) => v.toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
export const fmtCnpjB2B = (v: string | null) => {
  const c = (v ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  return c.length === 14 ? c.replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\w{2})$/, "$1.$2.$3/$4-$5") : c;
};
export const fmtWhats = (v: string | null) => {
  const d = (v ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  return d.length === 11 ? d.replace(/^(\d{2})(\d{5})(\d{4})$/, "($1) $2-$3") : d.replace(/^(\d{2})(\d{4})(\d{4})$/, "($1) $2-$3");
};
export const cidadeUf = (p: Pick<PedidoB2B, "cidade" | "uf">) => [p.cidade, p.uf].filter(Boolean).join("/");
const dia = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

/** Subtotal de um item (preço por unidade × unidades), a mesma conta do banco. */
export const subtotal = (i: ItemPedidoB2B) => Math.round(Number(i.unidades) * Number(i.preco_un) * 100) / 100;

export function pedidoVendaHtml(p: PedidoB2B, fotos: Record<string, string | null | undefined>, logoUrl: string, hoje = new Date()): string {
  const itens = p.itens ?? [];
  const condicoes = (p.condicoes ?? []).filter(Boolean);
  const temFardo = itens.some((i) => i.unidade === "fardo");
  return ordemCompraHtml({
    numero: null,
    emissao: hoje.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    comprador: VENDEDOR,
    fornecedor: {
      razao: p.loja || p.nome,
      cnpj: p.cnpj ? fmtCnpjB2B(p.cnpj) : null,
      endereco: p.loja ? `A/C ${p.nome}` : "Loja: a confirmar",
      cidade: cidadeUf(p) || "Cidade/UF: a confirmar",
      contato: [fmtWhats(p.whatsapp), p.email].filter(Boolean).join(" · ") || null,
    },
    condicoes: { pagamento: p.pagamento || "A combinar", frete: p.frete || "A combinar", previsao: p.previsao || "A combinar", comprador: p.tabela },
    observacoes: [
      ...(p.observacoes ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
      `Pedido feito pelo catálogo B2B (catalogo.bumipet.com.br) em ${dia(p.criado_em)}, com os preços da tabela ${p.tabela}${p.validade ? ` ${p.validade.replace(/^tabela\s+/i, "")}` : ""}.`,
      temFardo ? "Areias em fardo fechado de 5 pacotes de 4 kg (20 kg). Impostos inclusos, faturamento com nota fiscal." : "Impostos inclusos, faturamento com nota fiscal.",
      ...(condicoes.length ? [`Condições da tabela ${p.tabela}: ${condicoes.join(" · ")}.`] : []),
    ],
    itens: itens.map((i) => {
      const emFardo = i.unidade === "fardo" && Number(i.por_fardo) > 1;
      const por = emFardo ? Number(i.por_fardo) : 1;
      return {
        sku: i.sku, produto: i.nome, gtin: i.gtin || null, foto: fotos[i.sku] || null,
        qtd: emFardo ? Number(i.unidades) / por : Number(i.unidades), un: emFardo ? "FD" : "un",
        valor: Math.round(Number(i.preco_un) * por * 100) / 100,
        detalhe: emFardo ? `Fardo com ${por} un · ${n2(Number(i.unidades), 0)} un a R$ ${n2(Number(i.preco_un))}` : null,
      };
    }),
    logoUrl,
    venda: {
      referencia: `Nº ${p.codigo}`,
      tituloAba: `Pedido ${p.codigo} - ${p.loja || p.nome}`,
      totais: [
        ["Itens", String(itens.length)],
        ...(p.fardos ? [["Fardos de areia", n2(p.fardos, 0)] as [string, string]] : []),
        ["Unidades", n2(itens.reduce((s, i) => s + Number(i.unidades), 0), 0)],
        ...(p.peso_kg ? [["Peso total", `${n2(Number(p.peso_kg))} kg`] as [string, string]] : []),
      ],
      assinaturas: ["Bumi Pet Care", p.nome],
    },
  });
}
