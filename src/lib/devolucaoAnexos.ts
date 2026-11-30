// ============================================================================
// Anexos da conferência de devolução (30/nov/2026) — docs/devolucao-anexos.sql.
// Bucket privado `devolucoes-anexos`, pasta `<devolucao_id>/`; registro em
// devolucao_anexos por devolução + SKU/nome do item (os itens são apagados e
// recriados quando a conferência é salva, por isso o anexo não aponta para eles).
// Ordem ao salvar uma conferência: ARQUIVOS → conferência → registro dos anexos.
// Arquivo que falha não deixa nada salvo, e tentar de novo não repete o que já subiu.
// ============================================================================
import { supabaseExternal } from "@/integrations/supabase/external-client";

export const BUCKET_ANEXOS = "devolucoes-anexos";
export const ACEITA_ANEXOS = "image/*,video/*,application/pdf";
const LIMITE = 50 * 1024 * 1024;
const LADO_MAX = 2000;

const EXT_POR_TIPO: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/3gpp": "3gp", "application/pdf": "pdf",
};

export interface ItemDoAnexo { sku: string | null; nome: string | null }

/** Arquivo escolhido na tela e ainda não salvo. `item` nulo = anexo geral da devolução. */
export interface AnexoPendente {
  chave: string;
  arquivo: File;
  tipo: string;
  /** posição do item na conferência aberta (nulo = geral) */
  indice: number | null;
  item: ItemDoAnexo | null;
  previa: string | null;
  /** preenchido quando o arquivo já está no armazenamento */
  enviado?: { caminho: string; tipo: string; tamanho: number };
}

export interface AnexoSalvo {
  id: number; devolucao_id: string; sku: string | null; item_nome: string | null; caminho: string;
  nome_arquivo: string; tipo: string; enviado_por: string; enviado_email: string | null; criado_em: string;
  url: string | null;
}

/** Celular às vezes entrega o arquivo sem tipo: deduz pela extensão. */
function tipoDe(a: File): string {
  if (a.type) return a.type.toLowerCase().split(";")[0];
  const ext = (a.name.split(".").pop() ?? "").toLowerCase();
  if (ext === "jpeg") return "image/jpeg";
  return Object.entries(EXT_POR_TIPO).find(([, e]) => e === ext)?.[0] ?? "";
}

export const temPrevia = (tipo: string) => ["image/jpeg", "image/png", "image/webp"].includes(tipo);

/** Separa o que pode ser anexado do que não pode (com o motivo, para avisar quem escolheu). */
export function prepararAnexos(arquivos: File[], indice: number | null, item: ItemDoAnexo | null): { ok: AnexoPendente[]; recusados: string[] } {
  const ok: AnexoPendente[] = [];
  const recusados: string[] = [];
  for (const a of arquivos) {
    const tipo = tipoDe(a);
    // outras imagens (gif, bmp…) entram se o navegador conseguir converter para JPG no envio
    if (!EXT_POR_TIPO[tipo] && !tipo.startsWith("image/")) { recusados.push(`${a.name}: use foto, vídeo (MP4/MOV) ou PDF`); continue; }
    if (a.size > LIMITE && !tipo.startsWith("image/")) { recusados.push(`${a.name}: passa de 50 MB`); continue; }
    ok.push({ chave: crypto.randomUUID(), arquivo: a, tipo, indice, item, previa: temPrevia(tipo) ? URL.createObjectURL(a) : null });
  }
  return { ok, recusados };
}

/** Reduz a foto no navegador (o celular manda 5–10 MB); o que não der para abrir vai como está. */
async function reduzir(p: AnexoPendente): Promise<{ blob: Blob; tipo: string }> {
  if (p.tipo.startsWith("image/")) {
    try {
      const bmp = await createImageBitmap(p.arquivo);
      const escala = Math.min(1, LADO_MAX / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bmp.width * escala); canvas.height = Math.round(bmp.height * escala);
      canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close?.();
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
      if (blob) return { blob, tipo: "image/jpeg" };
    } catch { /* HEIC fora do Safari etc.: manda o original */ }
  }
  return { blob: p.arquivo, tipo: p.tipo };
}

/** Sobe os arquivos que ainda não subiram. Marca `enviado` em cada um; para no primeiro erro. */
export async function subirArquivos(devolucaoId: string, pendentes: AnexoPendente[]): Promise<void> {
  for (const p of pendentes) {
    if (p.enviado) continue;
    const { blob, tipo } = await reduzir(p);
    const ext = EXT_POR_TIPO[tipo];
    if (!ext) throw new Error(`${p.arquivo.name}: formato de imagem não aceito`);
    if (blob.size > LIMITE) throw new Error(`${p.arquivo.name}: passa de 50 MB`);
    const caminho = `${devolucaoId}/${p.chave}.${ext}`;
    const { error } = await supabaseExternal.storage.from(BUCKET_ANEXOS).upload(caminho, blob, { contentType: tipo, upsert: false });
    // "já existe" = subiu na tentativa anterior e só a resposta se perdeu (o nome é único por arquivo)
    if (error && !/already exists|duplicate/i.test(error.message)) throw new Error(`Anexo ${p.arquivo.name}: ${error.message}`);
    p.enviado = { caminho, tipo, tamanho: blob.size };
  }
}

/** Liga os arquivos enviados à devolução. Repetir é seguro (o caminho é único); tenta duas vezes. */
export async function registrarAnexos(devolucaoId: string, pendentes: AnexoPendente[]): Promise<void> {
  const linhas = pendentes.filter((p) => p.enviado).map((p) => ({
    devolucao_id: devolucaoId, sku: p.item?.sku ?? null, item_nome: p.item?.nome ?? null,
    caminho: p.enviado!.caminho, nome_arquivo: p.arquivo.name, tipo: p.enviado!.tipo, tamanho: p.enviado!.tamanho,
  }));
  if (!linhas.length) return;
  let erro: { message: string } | null = null;
  for (let t = 0; t < 2; t++) {
    const { error } = await supabaseExternal.from("devolucao_anexos" as never)
      .upsert(linhas as never, { onConflict: "caminho", ignoreDuplicates: true });
    if (!error) return;
    erro = error;
  }
  throw new Error(erro?.message ?? "falha ao registrar os anexos");
}

/** Solta as prévias e, se a conferência foi abandonada, apaga o que já tinha subido. */
export function descartarPendentes(pendentes: AnexoPendente[], apagarArquivos: boolean): void {
  for (const p of pendentes) if (p.previa) URL.revokeObjectURL(p.previa);
  const caminhos = pendentes.flatMap((p) => (p.enviado ? [p.enviado.caminho] : []));
  if (apagarArquivos && caminhos.length) void supabaseExternal.storage.from(BUCKET_ANEXOS).remove(caminhos);
}

export async function lerAnexos(devolucaoId: string): Promise<AnexoSalvo[]> {
  const { data, error } = await supabaseExternal.from("devolucao_anexos" as never)
    .select("id, devolucao_id, sku, item_nome, caminho, nome_arquivo, tipo, enviado_por, enviado_email, criado_em")
    .eq("devolucao_id", devolucaoId).order("criado_em", { ascending: true }).order("id", { ascending: true });
  if (error) throw error;
  const linhas = (data ?? []) as unknown as Omit<AnexoSalvo, "url">[];
  if (!linhas.length) return [];
  const { data: urls, error: e2 } = await supabaseExternal.storage.from(BUCKET_ANEXOS)
    .createSignedUrls(linhas.map((l) => l.caminho), 3600);
  if (e2) throw e2;
  const mapa = new Map((urls ?? []).map((u) => [u.path, u.signedUrl]));
  return linhas.map((l) => ({ ...l, url: mapa.get(l.caminho) || null }));
}

/** Quantos anexos cada devolução da lista tem. */
export async function contarAnexos(ids: string[]): Promise<Record<string, number>> {
  if (!ids.length) return {};
  const { data, error } = await supabaseExternal.from("devolucao_anexos" as never).select("devolucao_id").in("devolucao_id", ids);
  if (error) throw error;
  const n: Record<string, number> = {};
  for (const r of (data ?? []) as unknown as { devolucao_id: string }[]) n[r.devolucao_id] = (n[r.devolucao_id] ?? 0) + 1;
  return n;
}

/** Apaga o registro (o banco só deixa quem enviou ou o administrador) e depois o arquivo. */
export async function apagarAnexo(a: AnexoSalvo): Promise<void> {
  const { data, error } = await supabaseExternal.from("devolucao_anexos" as never).delete().eq("id", a.id).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("Só quem enviou ou o administrador pode apagar este anexo.");
  await supabaseExternal.storage.from(BUCKET_ANEXOS).remove([a.caminho]);
}
