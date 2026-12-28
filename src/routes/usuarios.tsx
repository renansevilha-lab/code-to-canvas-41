import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2, RefreshCw, Info, Trash2, ShieldCheck, CheckCircle2, UserPlus, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { MODULOS } from "@/hooks/usePerfil";
import { AvatarDe } from "@/components/AvatarUsuario";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/usuarios")({
  component: UsuariosPage,
});

type UsuarioRow = {
  user_id: string;
  email: string | null;
  criado_login: string | null;
  ultimo_login: string | null;
  nome: string | null;
  modulos: string[];
  ativo: boolean;
  tem_perfil: boolean;
  membro_id: string | null;
};

type Membro = { id: string; nome: string };

type Edit = { nome: string; modulos: string[]; ativo: boolean; membro_id: string };

const SENHA_MIN = 6;

function erroSenha(a: string, b: string): string | null {
  if (a.length < SENHA_MIN) return `A senha precisa ter pelo menos ${SENHA_MIN} caracteres.`;
  if (a.trim() !== a) return "A senha não pode começar nem terminar com espaço.";
  if (a !== b) return "As duas senhas não são iguais.";
  return null;
}

async function chamar(body: Record<string, unknown>) {
  const { data, error } = await supabaseExternal.functions.invoke("admin-usuarios", { body });
  if (error) {
    // A função devolve {erro} com status 4xx/5xx: tenta ler a mensagem dela.
    let msg = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx && typeof ctx.json === "function") {
        const j = await ctx.json();
        if (j?.erro) msg = j.erro;
      }
    } catch { /* mantém a mensagem genérica */ }
    throw new Error(msg);
  }
  if ((data as { erro?: string })?.erro) throw new Error((data as { erro?: string }).erro);
  return data as Record<string, unknown>;
}

function UsuariosPage() {
  const [usuarios, setUsuarios] = useState<UsuarioRow[]>([]);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [equipe, setEquipe] = useState<Membro[]>([]);
  const [eu, setEu] = useState<string | null>(null);
  const [novoAberto, setNovoAberto] = useState(false);
  const [senhaDe, setSenhaDe] = useState<UsuarioRow | null>(null);

  async function carregar() {
    setLoading(true);
    setErro(null);
    try {
      const data = await chamar({ modulo: "listar" });
      setEquipe(((data as { equipe?: Membro[] }).equipe ?? []) as Membro[]);
      setEu(((data as { eu?: string }).eu ?? null) as string | null);
      const us = ((data as { usuarios?: UsuarioRow[] }).usuarios ?? []) as UsuarioRow[];
      setUsuarios(us);
      const e: Record<string, Edit> = {};
      // `perfis_usuario.nome` é NOT NULL: quem ainda não tem nome entra com o
      // prefixo do e-mail (o admin edita se quiser) em vez de ir vazio/null.
      for (const u of us) {
        e[u.user_id] = {
          nome: u.nome ?? (u.email ? u.email.split("@")[0] : ""),
          modulos: [...u.modulos],
          ativo: u.tem_perfil ? u.ativo : true,
          membro_id: u.membro_id ?? "",
        };
      }
      setEdits(e);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void carregar();
  }, []);

  function patch(uid: string, p: Partial<Edit>) {
    setEdits((prev) => ({ ...prev, [uid]: { ...prev[uid], ...p } }));
  }
  function toggleModulo(uid: string, slug: string) {
    const cur = edits[uid];
    if (!cur) return;
    patch(uid, {
      modulos: cur.modulos.includes(slug) ? cur.modulos.filter((m) => m !== slug) : [...cur.modulos, slug],
    });
  }

  function sujo(u: UsuarioRow): boolean {
    const ed = edits[u.user_id];
    if (!ed) return false;
    if (!u.tem_perfil) return ed.modulos.length > 0; // conceder acesso a quem não tem
    const mesmaLista =
      ed.modulos.length === u.modulos.length && ed.modulos.every((m) => u.modulos.includes(m));
    return !(mesmaLista && ed.ativo === u.ativo && (ed.nome || "") === (u.nome || "") && ed.membro_id === (u.membro_id ?? ""));
  }

  async function salvar(u: UsuarioRow) {
    const ed = edits[u.user_id];
    if (!ed) return;
    setBusyId(u.user_id);
    try {
      await chamar({
        modulo: "salvar", user_id: u.user_id, nome: ed.nome || null, modulos: ed.modulos, ativo: ed.ativo,
        membro_id: ed.membro_id === (u.membro_id ?? "") ? undefined : (ed.membro_id || null),
      });
      toast.success(`Acesso de ${u.email ?? "usuário"} salvo`);
      await carregar();
    } catch (e) {
      toast.error("Falha ao salvar", { description: (e as Error).message });
    } finally {
      setBusyId(null);
    }
  }

  async function remover(u: UsuarioRow) {
    if (!window.confirm(`Revogar o acesso de ${u.email ?? "usuário"}? O login continua existindo no Supabase, mas ele perde a permissão de entrar no sistema.`)) return;
    setBusyId(u.user_id);
    try {
      await chamar({ modulo: "remover", user_id: u.user_id });
      toast.success("Acesso revogado");
      await carregar();
    } catch (e) {
      toast.error("Falha ao revogar", { description: (e as Error).message });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="w-full px-6 md:px-8 py-6 flex flex-col gap-[18px]">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-2 text-[13px] text-muted-foreground max-w-2xl">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            Para um funcionário novo, clique em <strong>Novo usuário</strong>: escolha o login, a senha e os módulos que
            ele pode ver. Para só a operação do galpão, marque apenas <strong>Galpão</strong>. Ligue o login à pessoa da
            equipe para o crédito do que ela faz sair no nome certo. Cada pessoa deve usar o próprio usuário.
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void carregar()} disabled={loading} className="gap-2">
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
            Atualizar
          </Button>
          <Button size="sm" onClick={() => setNovoAberto(true)} disabled={loading && usuarios.length === 0} className="gap-2">
            <UserPlus className="h-3.5 w-3.5" />
            Novo usuário
          </Button>
        </div>
      </div>

      {erro && (
        <Card className="p-4 border-destructive/30 bg-destructive/5">
          <p className="text-sm text-destructive font-medium">Erro ao carregar usuários</p>
          <p className="text-xs text-muted-foreground mt-1">{erro}</p>
        </Card>
      )}

      {loading && usuarios.length === 0 ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
          <Loader2 className="h-4 w-4 animate-spin" /> Carregando usuários…
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {usuarios.map((u) => {
            const ed = edits[u.user_id];
            if (!ed) return null;
            const admin = ed.modulos.includes("todos");
            const dirty = sujo(u);
            const busy = busyId === u.user_id;
            const semAcesso = !u.tem_perfil;
            return (
              <Card key={u.user_id} className={cn("p-5 flex flex-col gap-4", semAcesso && "border-dashed")}>
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="flex min-w-0 items-center gap-3">
                  <AvatarDe id={u.user_id} nome={u.nome || u.email || ""} tam="h-12 w-12 text-[19px]" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-[14.5px] font-semibold truncate">{u.email ?? "(sem e-mail)"}</span>
                      {semAcesso ? (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground">Sem acesso</span>
                      ) : u.ativo ? (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">Ativo</span>
                      ) : (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">Inativo</span>
                      )}
                      {admin && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                          <ShieldCheck className="h-3 w-3" /> Admin
                        </span>
                      )}
                    </div>
                    <div className="text-[11.5px] text-muted-foreground mt-0.5 tabular-nums">
                      {u.ultimo_login ? `Último acesso ${format(parseISO(u.ultimo_login), "dd/MM/yyyy HH:mm")}` : "Nunca acessou"}
                    </div>
                  </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
                    <Input
                      value={ed.nome}
                      onChange={(e) => patch(u.user_id, { nome: e.target.value })}
                      placeholder="Nome (opcional)"
                      className="h-9 w-full sm:w-56 bg-card"
                    />
                    <SeletorEquipe
                      equipe={equipe}
                      valor={ed.membro_id}
                      onChange={(v) => patch(u.user_id, { membro_id: v })}
                      ocupados={usuarios.filter((x) => x.user_id !== u.user_id && x.membro_id).map((x) => x.membro_id as string)}
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Módulos que pode ver</span>
                  <div className="flex flex-wrap gap-2">
                    {MODULOS.map((m) => {
                      const on = ed.modulos.includes(m.slug);
                      const opaco = admin && m.slug !== "todos"; // 'todos' cobre tudo
                      return (
                        <button
                          key={m.slug}
                          onClick={() => toggleModulo(u.user_id, m.slug)}
                          title={m.desc}
                          className={cn(
                            "flex items-center gap-1.5 rounded-[9px] border px-3 py-1.5 text-[12.5px] font-medium transition-colors",
                            on
                              ? "bg-primary text-primary-foreground border-transparent"
                              : "bg-card text-secondary-foreground border-border hover:border-[#C9CFD8]",
                            opaco && !on && "opacity-40",
                          )}
                        >
                          {on && <CheckCircle2 className="h-3.5 w-3.5" />}
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                  {admin && (
                    <span className="text-[11px] text-muted-foreground">Administrador vê tudo — os demais módulos ficam implícitos.</span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                  <button
                    onClick={() => patch(u.user_id, { ativo: !ed.ativo })}
                    className="inline-flex items-center gap-2 text-[13px] font-medium"
                    title="Ativar/desativar o acesso"
                  >
                    <span
                      className={cn(
                        "relative h-5 w-9 rounded-full transition-colors",
                        ed.ativo ? "bg-primary" : "bg-muted",
                      )}
                    >
                      <span className={cn("absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all", ed.ativo ? "left-[18px]" : "left-0.5")} />
                    </span>
                    {ed.ativo ? "Acesso ativo" : "Acesso desativado"}
                  </button>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground gap-1.5"
                      onClick={() => setSenhaDe(u)}
                      disabled={busy}
                    >
                      <KeyRound className="h-4 w-4" /> {u.user_id === eu ? "Trocar minha senha" : "Trocar senha"}
                    </Button>
                    {u.tem_perfil && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-muted-foreground hover:text-destructive gap-1.5"
                        onClick={() => void remover(u)}
                        disabled={busy}
                      >
                        <Trash2 className="h-4 w-4" /> Revogar
                      </Button>
                    )}
                    <Button size="sm" onClick={() => void salvar(u)} disabled={busy || !dirty} className="gap-1.5">
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                      {semAcesso ? "Conceder acesso" : "Salvar"}
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
          {usuarios.length === 0 && !loading && (
            <Card className="p-10 text-center text-sm text-muted-foreground">
              Nenhum login encontrado. Clique em Novo usuário para criar o primeiro.
            </Card>
          )}
        </div>
      )}

      <NovoUsuario
        aberto={novoAberto}
        onFechar={() => setNovoAberto(false)}
        equipe={equipe}
        ocupados={usuarios.filter((x) => x.membro_id).map((x) => x.membro_id as string)}
        onCriado={() => void carregar()}
      />
      <TrocarSenha usuario={senhaDe} proprio={!!senhaDe && senhaDe.user_id === eu} onFechar={() => setSenhaDe(null)} />
    </div>
  );
}

function SeletorEquipe({
  equipe, valor, onChange, ocupados,
}: { equipe: Membro[]; valor: string; onChange: (v: string) => void; ocupados: string[] }) {
  return (
    <select
      value={valor}
      onChange={(e) => onChange(e.target.value)}
      title="Pessoa da equipe: o que este login fizer (embalar, finalizar TAG, tarefas) sai no nome dela"
      className="h-9 rounded-md border border-input bg-card px-2 text-[13px] w-full sm:w-44"
    >
      <option value="">Pessoa da equipe: nenhuma</option>
      {equipe.map((m) => (
        <option key={m.id} value={m.id}>
          {m.nome}{ocupados.includes(m.id) && m.id !== valor ? " (já tem login)" : ""}
        </option>
      ))}
    </select>
  );
}

function NovoUsuario({
  aberto, onFechar, equipe, ocupados, onCriado,
}: { aberto: boolean; onFechar: () => void; equipe: Membro[]; ocupados: string[]; onCriado: () => void }) {
  const vazio = { login: "", nome: "", senha: "", senha2: "", membro_id: "", modulos: ["galpao"] as string[], ativo: true };
  const [f, setF] = useState(vazio);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (aberto) { setF(vazio); setErro(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberto]);

  const emailFinal = f.login.trim() ? (f.login.includes("@") ? f.login.trim().toLowerCase() : `${f.login.trim().toLowerCase()}@ottzpet.com.br`) : "";
  const admin = f.modulos.includes("todos");

  async function criar() {
    setErro(null);
    if (!emailFinal) return setErro("Informe o login ou e-mail.");
    const es = erroSenha(f.senha, f.senha2);
    if (es) return setErro(es);
    if (f.modulos.length === 0) return setErro("Marque pelo menos um módulo.");
    const mods = f.modulos.map((m) => MODULOS.find((x) => x.slug === m)?.label ?? m).join(", ");
    if (!window.confirm(`Criar o login ${emailFinal}${f.nome.trim() ? ` (${f.nome.trim()})` : ""} com acesso a: ${mods}?`)) return;
    setSalvando(true);
    try {
      const r = await chamar({
        modulo: "criar", email: emailFinal, senha: f.senha, nome: f.nome.trim() || null,
        modulos: f.modulos, ativo: f.ativo, membro_id: f.membro_id || undefined,
      });
      toast.success(`Login ${emailFinal} criado`, {
        description: (r.aviso as string) || "Entregue a senha à pessoa; ela já pode entrar.",
      });
      onCriado();
      onFechar();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Dialog open={aberto} onOpenChange={(o) => { if (!o && !salvando) onFechar(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Novo usuário</DialogTitle>
          <DialogDescription>
            O login já nasce confirmado: a pessoa entra com o login e a senha que você definir aqui.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-[12.5px] font-medium">
            Login ou e-mail
            <Input
              value={f.login}
              onChange={(e) => setF({ ...f, login: e.target.value })}
              placeholder="ex.: tania"
              autoComplete="off"
            />
            {emailFinal && !f.login.includes("@") && (
              <span className="text-[11px] text-muted-foreground font-normal">Vai entrar como {emailFinal}</span>
            )}
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-[12.5px] font-medium">
              Nome
              <Input value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} placeholder="ex.: Tânia" />
            </label>
            <label className="flex flex-col gap-1 text-[12.5px] font-medium">
              Pessoa da equipe
              <SeletorEquipe equipe={equipe} valor={f.membro_id} onChange={(v) => setF({ ...f, membro_id: v })} ocupados={ocupados} />
            </label>
            <label className="flex flex-col gap-1 text-[12.5px] font-medium">
              Senha
              <Input type="password" autoComplete="new-password" value={f.senha} onChange={(e) => setF({ ...f, senha: e.target.value })} placeholder={`mín. ${SENHA_MIN} caracteres`} />
            </label>
            <label className="flex flex-col gap-1 text-[12.5px] font-medium">
              Repita a senha
              <Input type="password" autoComplete="new-password" value={f.senha2} onChange={(e) => setF({ ...f, senha2: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") void criar(); }} />
            </label>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Módulos que pode ver</span>
            <div className="flex flex-wrap gap-2">
              {MODULOS.map((m) => {
                const on = f.modulos.includes(m.slug);
                return (
                  <button
                    key={m.slug}
                    type="button"
                    title={m.desc}
                    onClick={() => setF({ ...f, modulos: on ? f.modulos.filter((x) => x !== m.slug) : [...f.modulos, m.slug] })}
                    className={cn(
                      "flex items-center gap-1.5 rounded-[9px] border px-3 py-1.5 text-[12.5px] font-medium transition-colors",
                      on ? "bg-primary text-primary-foreground border-transparent" : "bg-card text-secondary-foreground border-border hover:border-[#C9CFD8]",
                      admin && m.slug !== "todos" && !on && "opacity-40",
                    )}
                  >
                    {on && <CheckCircle2 className="h-3.5 w-3.5" />}
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          {erro && <p className="text-[12.5px] text-destructive">{erro}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onFechar} disabled={salvando}>Cancelar</Button>
          <Button onClick={() => void criar()} disabled={salvando} className="gap-1.5">
            {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
            Criar usuário
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TrocarSenha({ usuario, proprio, onFechar }: { usuario: UsuarioRow | null; proprio: boolean; onFechar: () => void }) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => { setA(""); setB(""); setErro(null); }, [usuario?.user_id]);

  async function salvar() {
    if (!usuario) return;
    const es = erroSenha(a, b);
    if (es) return setErro(es);
    setSalvando(true);
    setErro(null);
    try {
      await chamar({ modulo: "senha", user_id: usuario.user_id, senha: a });
      toast.success(proprio ? "Sua senha foi trocada" : `Senha de ${usuario.email ?? "usuário"} trocada`, {
        description: proprio ? "Use a senha nova no próximo login." : "A senha antiga deixa de funcionar; entregue a nova à pessoa.",
      });
      onFechar();
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Dialog open={!!usuario} onOpenChange={(o) => { if (!o && !salvando) onFechar(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{proprio ? "Trocar minha senha" : "Trocar senha"}</DialogTitle>
          <DialogDescription>{usuario?.email ?? ""}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Input type="password" autoComplete="new-password" placeholder={`Senha nova (mín. ${SENHA_MIN} caracteres)`} value={a} onChange={(e) => setA(e.target.value)} />
          <Input type="password" autoComplete="new-password" placeholder="Repita a senha nova" value={b} onChange={(e) => setB(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void salvar(); }} />
          {erro && <p className="text-[12.5px] text-destructive">{erro}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onFechar} disabled={salvando}>Cancelar</Button>
          <Button onClick={() => void salvar()} disabled={salvando} className="gap-1.5">
            {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
            Salvar senha
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
