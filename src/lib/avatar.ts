import { supabase } from "@/integrations/supabase/client";

// Foto do usuário no topo do sistema (28/dez/2026, pedido do dono). Sem tabela nova: o arquivo fica no bucket
// privado `fulfillment-docs`, pasta avatares/<id do usuário>/, e o caminho vai nos dados do próprio login
// (user_metadata.avatar_path), então a foto acompanha a pessoa em qualquer computador. É sempre reduzida a um
// quadrado de 160 px (~8 kB) e fica guardada no navegador para não ser baixada a cada tela.
const BUCKET = "fulfillment-docs";
const LADO = 160;
const chave = (userId: string) => `avatar.${userId}`;
/** Disparado nesta aba quando a foto de alguém muda (detail = id do usuário). */
export const EV_AVATAR_MUDOU = "avatar-mudou";
const avisar = (userId: string) => window.dispatchEvent(new CustomEvent(EV_AVATAR_MUDOU, { detail: userId }));

/** Caminho da foto de OUTRO usuário (o próprio vem do login): o arquivo mais novo da pasta dele. */
export async function caminhoDoAvatar(userId: string): Promise<string | null> {
  const { data } = await supabase.storage.from(BUCKET).list(`avatares/${userId}`, { limit: 10 });
  const nomes = (data ?? []).map((a) => a.name).filter((n) => /^\d+\.jpg$/.test(n)).sort((a, b) => parseInt(b) - parseInt(a));
  return nomes.length ? `avatares/${userId}/${nomes[0]}` : null;
}

async function reduzir(arquivo: File): Promise<Blob> {
  const url = URL.createObjectURL(arquivo);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error("Não consegui abrir esta imagem. Use JPG ou PNG."); });
    // recorta o quadrado do meio, um pouco acima do centro nas fotos em pé (onde costuma estar o rosto)
    const lado = Math.min(img.naturalWidth, img.naturalHeight);
    const x = (img.naturalWidth - lado) / 2;
    const y = (img.naturalHeight - lado) * 0.35;
    const c = document.createElement("canvas");
    c.width = c.height = LADO;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, LADO, LADO);
    ctx.drawImage(img, x, y, lado, lado, 0, 0, LADO, LADO);
    return await new Promise((ok, falha) => c.toBlob((b) => (b ? ok(b) : falha(new Error("Não consegui preparar a foto."))), "image/jpeg", 0.88));
  } finally {
    URL.revokeObjectURL(url);
  }
}

const paraDataUrl = (b: Blob) => new Promise<string>((ok, falha) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result));
  r.onerror = () => falha(new Error("Não consegui ler a foto."));
  r.readAsDataURL(b);
});

function guardar(userId: string, caminho: string, dados: string) {
  try { localStorage.setItem(chave(userId), JSON.stringify({ caminho, dados })); } catch { /* noop */ }
}

/** Foto da pessoa como data URL; null = sem foto ou não deu para baixar (a tela mostra a inicial). */
export async function lerAvatar(userId: string, caminho: string | null): Promise<string | null> {
  if (!caminho) return null;
  try {
    const g = JSON.parse(localStorage.getItem(chave(userId)) ?? "null") as { caminho: string; dados: string } | null;
    if (g?.caminho === caminho && g.dados.startsWith("data:image/")) return g.dados;
  } catch { /* noop */ }
  const { data, error } = await supabase.storage.from(BUCKET).download(caminho);
  if (error || !data) return null;
  const dados = await paraDataUrl(new Blob([data], { type: "image/jpeg" }));
  guardar(userId, caminho, dados);
  return dados;
}

/** Sobe a foto nova, grava no login e só então apaga a anterior. */
export async function salvarAvatar(userId: string, arquivo: File, anterior: string | null): Promise<{ caminho: string; dados: string }> {
  const blob = await reduzir(arquivo);
  const caminho = `avatares/${userId}/${Date.now()}.jpg`;
  const { error } = await supabase.storage.from(BUCKET).upload(caminho, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
  if (error) throw new Error(`Não consegui enviar a foto: ${error.message}`);
  const { error: e2 } = await supabase.auth.updateUser({ data: { avatar_path: caminho } });
  if (e2) {
    await supabase.storage.from(BUCKET).remove([caminho]);
    throw new Error(`Não consegui salvar a foto: ${e2.message}`);
  }
  if (anterior) await supabase.storage.from(BUCKET).remove([anterior]);
  const dados = await paraDataUrl(blob);
  guardar(userId, caminho, dados);
  avisar(userId);
  return { caminho, dados };
}

export async function tirarAvatar(userId: string, caminho: string): Promise<void> {
  const { error } = await supabase.auth.updateUser({ data: { avatar_path: null } });
  if (error) throw new Error(`Não consegui tirar a foto: ${error.message}`);
  try { localStorage.removeItem(chave(userId)); } catch { /* noop */ }
  await supabase.storage.from(BUCKET).remove([caminho]);
  avisar(userId);
}
