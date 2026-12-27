import { DomainError } from "../src/services/erp/domain.ts";
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { reenviarGlobais } from "./portal-global.ts";
import {
  idValido,
  podeConfigurarPortal,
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
    throw new ErroPortal(410, "A configuração por cliente foi substituída pelos parâmetros globais do portal de consultas.");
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
      await reenviarGlobais(db);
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
