import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DomainError } from "../src/services/erp/domain.ts";
import {
  idValido,
  objeto,
  PRODUTOS_PORTAL,
  podeConfigurarPortal,
  validarConfiguracaoPortal,
  type EventoPortal,
  type RespostaPortal,
  type StatusEnvioPortal,
  type VersaoPortal,
} from "../src/services/erp/portal-consultas.ts";

type Linha = {
  cliente_id: string;
  versao: number;
  corpo: string;
  alterado_por: string;
  alterado_por_nome: string;
  criado_em: string;
  status: StatusEnvioPortal;
  erro: string | null;
  enviado_em: string | null;
  ultima_tentativa_em: string | null;
  versao_portal: number | null;
};

type Usuario = { id: string; nome: string };
type Resultado = { status: number; corpo: unknown };

class ErroPortal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function bancoFalhou(error: { message: string; code?: string } | null): void {
  if (!error) return;
  if (error.message.includes("PORTAL_SEM_PERMISSAO")) throw new ErroPortal(403, "Somente administradores e o perfil financeiro podem configurar o portal de consultas.");
  if (error.message.includes("PORTAL_CONFLITO")) throw new ErroPortal(409, "Outra pessoa alterou esta configuração. Recarregue os dados antes de salvar.");
  if (error.message.includes("PORTAL_CLIENTE_NAO_ENCONTRADO")) throw new ErroPortal(404, "Cliente não encontrado.");
  if (error.message.includes("PORTAL_NAO_CLIENTE")) throw new ErroPortal(400, "O portal de consultas só pode ser ativado para uma pessoa cadastrada como cliente.");
  if (["42P01", "PGRST205", "PGRST202", "42883"].includes(error.code ?? "")) {
    throw new ErroPortal(503, "Falta criar a configuração do portal no banco. Rode sql/portal-consultas.sql no SQL Editor do projeto do ERP.");
  }
  console.error("Portal de consultas: erro no banco", error.code ?? "");
  throw new ErroPortal(500, "Não foi possível acessar a configuração do portal no banco.");
}

function versaoDe(linha: Linha): VersaoPortal {
  return {
    versao: Number(linha.versao),
    evento: JSON.parse(linha.corpo) as EventoPortal,
    alterado_por: linha.alterado_por_nome || linha.alterado_por,
    criado_em: linha.criado_em,
    status: linha.status,
    erro: linha.erro,
    enviado_em: linha.enviado_em,
  };
}

export function assinarEventoPortal(segredo: string, timestamp: string, corpo: string): string {
  return createHmac("sha256", segredo).update(timestamp).update(".").update(corpo).digest("hex");
}

function destinoPortal(): { url: string; segredo: string } {
  const base = process.env.PORTAL_CONSULTAS_URL?.trim();
  const segredo = process.env.PORTAL_ERP_SECRET;
  if (!base || !segredo || segredo.length < 32) {
    throw new DomainError("A integração com o portal não está configurada no servidor do ERP.");
  }
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new DomainError("O endereço do portal configurado no servidor é inválido.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.search || url.hash) {
    throw new DomainError("O endereço do portal deve usar HTTPS ou HTTP local.");
  }
  return { url: `${base.replace(/\/+$/, "")}/api/v1/interno/erp/eventos`, segredo };
}

const envios = new Map<string, Promise<void>>();

export function enviarConfiguracaoPortal(db: SupabaseClient, linha: Linha): Promise<void> {
  const chave = `${linha.cliente_id}:${linha.versao}`;
  const existente = envios.get(chave);
  if (existente) return existente;
  const envio = enviar(db, linha).finally(() => envios.delete(chave));
  envios.set(chave, envio);
  return envio;
}

async function enviar(db: SupabaseClient, linha: Linha): Promise<void> {
  if (linha.status !== "pendente") return;
  const alteracao: Record<string, unknown> = { ultima_tentativa_em: new Date().toISOString() };
  try {
    const destino = destinoPortal();
    const timestamp = new Date().toISOString();
    const resposta = await fetch(destino.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Integracao-Timestamp": timestamp,
        "X-Integracao-Assinatura": assinarEventoPortal(destino.segredo, timestamp, linha.corpo),
      },
      body: linha.corpo,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const corpo: unknown = await resposta.json().catch(() => null);
    if (!resposta.ok) {
      const mensagem = objeto(corpo) && objeto(corpo.erro) && typeof corpo.erro.mensagem === "string"
        ? corpo.erro.mensagem.slice(0, 300)
        : `O portal respondeu com HTTP ${resposta.status}.`;
      throw new DomainError(mensagem);
    }
    if (!objeto(corpo) || corpo.versao !== Number(linha.versao)) {
      throw new DomainError("O portal retornou uma resposta inesperada.");
    }
    if (corpo.status === "aplicado" || corpo.status === "agendado") {
      alteracao.status = corpo.status;
      alteracao.erro = null;
      alteracao.enviado_em = new Date().toISOString();
    } else if (corpo.status === "ignorado" && corpo.motivo === "versao_antiga" &&
      typeof corpo.ultima_versao === "number" && Number.isSafeInteger(corpo.ultima_versao) && corpo.ultima_versao >= Number(linha.versao)) {
      alteracao.status = "ignorado";
      alteracao.versao_portal = corpo.ultima_versao;
      alteracao.erro = `O portal já possui a versão ${corpo.ultima_versao}. Salve uma nova versão para enviar esta configuração.`;
    } else {
      throw new DomainError("O portal retornou uma resposta inesperada.");
    }
  } catch (error) {
    alteracao.erro = error instanceof DomainError
      ? error.message
      : "Não foi possível enviar a configuração ao portal. O ERP tentará novamente.";
  }
  const { error } = await db.from("erp_cliente_portal")
    .update(alteracao)
    .eq("cliente_id", linha.cliente_id)
    .eq("versao", linha.versao)
    .eq("status", "pendente");
  bancoFalhou(error);
}

async function ultima(db: SupabaseClient, clienteId: string): Promise<Linha | null> {
  const { data, error } = await db.from("erp_cliente_portal")
    .select("*").eq("cliente_id", clienteId).order("versao", { ascending: false }).limit(1).maybeSingle();
  bancoFalhou(error);
  return data as Linha | null;
}

async function ler(db: SupabaseClient, clienteId: string): Promise<RespostaPortal> {
  const cliente = await db.from("clients").select("id, name, cliente").eq("id", clienteId).maybeSingle();
  bancoFalhou(cliente.error);
  if (!cliente.data) throw new ErroPortal(404, "Cliente não encontrado.");
  const [historico, centros] = await Promise.all([
    db.from("erp_cliente_portal").select("*").eq("cliente_id", clienteId).order("versao", { ascending: false }).limit(21),
    db.from("erp_centros_custo").select("id, nome, ativo").order("nome"),
  ]);
  bancoFalhou(historico.error);
  bancoFalhou(centros.error);
  return {
    cliente: { id: String(cliente.data.id), nome: String(cliente.data.name), cliente: cliente.data.cliente === true },
    historico: ((historico.data ?? []) as Linha[]).map(versaoDe),
    centros: (centros.data ?? []).map((c) => ({ id: String(c.id), nome: String(c.nome), ativo: c.ativo === true })),
  };
}

export async function tratarPortalConsultas(
  publico: SupabaseClient,
  db: SupabaseClient,
  token: string,
  metodo: string,
  clienteId: string,
  lerCorpo: () => Promise<unknown>,
): Promise<Resultado> {
  try {
    if (!token) throw new ErroPortal(401, "Entre de novo.");
    const { data: usuario, error } = await publico.auth.getUser(token);
    if (error || !usuario.user) throw new ErroPortal(401, "Sessão inválida.");
    const papeis = await db.from("user_roles").select("role").eq("user_id", usuario.user.id);
    if (papeis.error) throw new ErroPortal(500, "Não foi possível ler os papéis.");
    if (!podeConfigurarPortal((papeis.data ?? []).map((p) => String(p.role)))) {
      throw new ErroPortal(403, "Somente administradores e o perfil financeiro podem configurar o portal de consultas.");
    }
    if (!idValido(clienteId)) throw new ErroPortal(400, "Cliente inválido.");
    clienteId = clienteId.toLowerCase();
    if (metodo === "GET") return { status: 200, corpo: await ler(db, clienteId) };
    if (metodo !== "POST") throw new ErroPortal(405, "Método não permitido.");

    let bruto: unknown;
    try {
      bruto = await lerCorpo();
    } catch {
      throw new ErroPortal(400, "Dados inválidos.");
    }
    if (!objeto(bruto)) throw new ErroPortal(400, "Dados inválidos.");

    let registro: Linha | null;
    if (bruto.acao === "salvar") {
      if (typeof bruto.versao !== "number" || !Number.isSafeInteger(bruto.versao) || bruto.versao < 0) {
        throw new ErroPortal(400, "Versão inválida.");
      }
      const config = validarConfiguracaoPortal(bruto.configuracao);
      if (config.produtos.some((p) => p.usar_preco_padrao)) {
        const padrao = await db.from("erp_portal_precos").select("produto,preco_centavos");
        bancoFalhou(padrao.error);
        for (const p of config.produtos) {
          if (!p.usar_preco_padrao) continue;
          const preco = (padrao.data ?? []).find((x) => x.produto === p.produto);
          if (!preco) throw new ErroPortal(400, `Cadastre o preço padrão de ${PRODUTOS_PORTAL[p.produto]} ou informe um preço específico.`);
          p.preco_centavos = Number(preco.preco_centavos);
        }
      }
      const anterior = await ultima(db, clienteId);
      if (config.faturamento.centro_custo) {
        const centro = await db.from("erp_centros_custo").select("id, ativo").eq("id", config.faturamento.centro_custo).maybeSingle();
        // Um identificador malformado é rejeitado pelo PostgreSQL.
        if (centro.error?.code === "22P02") throw new ErroPortal(400, "Centro de custo inválido.");
        bancoFalhou(centro.error);
        const anteriorCentro = anterior ? (JSON.parse(anterior.corpo) as EventoPortal).faturamento.centro_custo : null;
        if (!centro.data || (!centro.data.ativo && anteriorCentro !== config.faturamento.centro_custo)) {
          throw new ErroPortal(400, "Escolha um centro de custo ativo.");
        }
      }
      const email = usuario.user.email ?? "";
      const meta = usuario.user.user_metadata as Record<string, unknown> | undefined;
      const nome = typeof meta?.full_name === "string" ? meta.full_name.trim() : typeof meta?.name === "string" ? meta.name.trim() : "";
      const autor: Usuario = { id: usuario.user.id, nome: nome && email ? `${nome} (${email})` : nome || email || usuario.user.id };
      const salvo = await db.rpc("erp_salvar_cliente_portal", {
        p_cliente_id: clienteId,
        p_versao_esperada: bruto.versao,
        p_config: config,
        p_usuario: autor.id,
        p_nome: autor.nome,
      });
      bancoFalhou(salvo.error);
      registro = (Array.isArray(salvo.data) ? salvo.data[0] : salvo.data) as Linha | null;
      if (!registro) throw new ErroPortal(500, "Não foi possível gravar a configuração do portal.");
    } else if (bruto.acao === "reenviar") {
      registro = await ultima(db, clienteId);
      if (!registro) throw new ErroPortal(404, "Este cliente ainda não tem configuração do portal.");
    } else {
      throw new ErroPortal(400, "Operação não reconhecida.");
    }

    try {
      await enviarConfiguracaoPortal(db, registro);
    } catch {
      // A configuração já foi gravada e continua pendente para nova tentativa.
      console.error("Portal de consultas: não foi possível registrar o resultado do envio.");
    }
    return { status: 200, corpo: await ler(db, clienteId) };
  } catch (error) {
    if (error instanceof ErroPortal) return { status: error.status, corpo: { message: error.message } };
    if (error instanceof DomainError) return { status: 400, corpo: { message: error.message } };
    console.error("Portal de consultas: erro inesperado.");
    return { status: 500, corpo: { message: "Não foi possível concluir a operação do portal." } };
  }
}

export function iniciarReenvioPortal(db: SupabaseClient): void {
  if (!process.env.PORTAL_CONSULTAS_URL || !process.env.PORTAL_ERP_SECRET) return;
  let executando = false;
  let avisou = false;
  const executar = async () => {
    if (executando) return;
    executando = true;
    try {
      const { data, error } = await db.from("erp_cliente_portal")
        .select("*")
        .eq("status", "pendente")
        .order("ultima_tentativa_em", { ascending: true, nullsFirst: true })
        .limit(20);
      bancoFalhou(error);
      for (const linha of (data ?? []) as Linha[]) {
        const atual = await ultima(db, linha.cliente_id);
        if (atual && Number(atual.versao) === Number(linha.versao)) await enviarConfiguracaoPortal(db, atual);
      }
      avisou = false;
    } catch {
      if (!avisou) console.error("Portal de consultas: não foi possível reenviar as configurações pendentes.");
      avisou = true;
    } finally {
      executando = false;
    }
  };
  setInterval(() => void executar(), 60_000).unref();
}
