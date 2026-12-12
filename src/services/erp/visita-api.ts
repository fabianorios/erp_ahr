import { supabase } from "@/integrations/supabase/client";
import { DomainError } from "@/services/erp/domain";
import {
  horaCurta,
  impeditivasAbertas,
  mensagemErroVisita,
  participantesDeJson,
  type StatusRelatorio,
  type VisitaFormulario,
} from "@/services/erp/visita";

type Result = { data: unknown; error: { message: string } | null };

function banco() {
  if (!supabase) throw new DomainError("Configure VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY no ambiente deste ERP.");
  return supabase as unknown as { from: (table: string) => any };
}

function falha(error: { message: string; code?: string } | null): void {
  if (!error) return;
  const orientacao = mensagemErroVisita(error.message, error.code ?? "");
  if (orientacao) throw new DomainError(orientacao);
  throw new DomainError(error.message.replace(/^.*ERROR:\s*/i, "").trim() || "Não foi possível ler a visita.");
}

async function ler<T>(query: PromiseLike<Result>): Promise<T[]> {
  const { data, error } = await query;
  falha(error);
  return (Array.isArray(data) ? data : []) as T[];
}

async function escrever(acao: string, dados: unknown): Promise<{ id?: string; codigo?: string; status?: string }> {
  if (!supabase) throw new DomainError("Configure VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY no ambiente deste ERP.");
  const sessao = await supabase.auth.getSession();
  const token = sessao.data.session?.access_token;
  if (!token) throw new DomainError("Entre de novo.");
  const resposta = await fetch("/api/erp", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ acao, dados }),
  });
  const corpo = (await resposta.json().catch(() => ({}))) as { id?: string; codigo?: string; status?: string; message?: string };
  if (!resposta.ok) throw new DomainError(corpo.message ?? "Não foi possível gravar a visita.");
  return corpo;
}

export type VisitaListaItem = {
  id: string;
  codigo: string;
  clienteId: string;
  clienteNome: string;
  data: string;
  consultor: string;
  status: StatusRelatorio;
  impeditivas: number;
};

export type VisitaDetalhe = VisitaFormulario & {
  id: string;
  codigo: string;
  status: StatusRelatorio;
  duracao: string;
  finalizadoPor: string;
  finalizadoEm: string;
  enviadoPor: string;
  enviadoEm: string;
};

export async function listarVisitas(): Promise<VisitaListaItem[]> {
  const data = await ler<any>(
    banco()
      .from("erp_visitas_tecnicas")
      .select("id, codigo_sequencial, cliente_id, data_visita, consultor_nome, status_relatorio, clients(name), erp_visitas_pendencias(criticidade, status)")
      .order("data_visita", { ascending: false })
      .order("codigo_sequencial", { ascending: false }),
  );
  return data.map((row) => {
    const cliente = um<{ name?: string }>(row.clients);
    const pendencias = Array.isArray(row.erp_visitas_pendencias) ? row.erp_visitas_pendencias : [];
    return {
      id: String(row.id),
      codigo: String(row.codigo_sequencial ?? ""),
      clienteId: String(row.cliente_id ?? ""),
      clienteNome: cliente?.name ?? "",
      data: String(row.data_visita ?? "").slice(0, 10),
      consultor: String(row.consultor_nome ?? ""),
      status: statusDe(row.status_relatorio),
      impeditivas: impeditivasAbertas(pendencias.map((item: { criticidade?: string; status?: string }) => ({
        criticidade: String(item.criticidade ?? ""),
        status: String(item.status ?? ""),
      }))),
    };
  });
}

export async function obterVisita(id: string): Promise<VisitaDetalhe | null> {
  const data = await ler<any>(
    banco()
      .from("erp_visitas_tecnicas")
      .select(`
        id, codigo_sequencial, cliente_id, projeto_sistema, data_visita, hora_chegada, hora_saida, duracao_calculada,
        consultor_nome, participantes_cliente, objetivo_agenda, deliberacoes_gerais, status_relatorio,
        finalizado_por, finalizado_em, enviado_por, enviado_em,
        erp_visitas_diagnostico(modulo, estagio_atual, detalhamento_tecnico, ordem),
        erp_visitas_pendencias(codigo_pendencia, descricao_requisito, impacto_operacional, criticidade, responsavel_tecnico, status, previsao_entrega),
        erp_visitas_plano_acao(acao_entrega, responsavel, status_prazo, ordem)
      `)
      .eq("id", id),
  );
  const row = data[0];
  if (!row) return null;
  const diagnostico = (Array.isArray(row.erp_visitas_diagnostico) ? row.erp_visitas_diagnostico : [])
    .slice()
    .sort((a: { ordem?: number }, b: { ordem?: number }) => Number(a.ordem) - Number(b.ordem))
    .map((item: { modulo?: string; estagio_atual?: string; detalhamento_tecnico?: string }) => ({
      modulo: String(item.modulo ?? ""),
      estagio: String(item.estagio_atual ?? ""),
      detalhamento: String(item.detalhamento_tecnico ?? ""),
    }));
  const pendencias = (Array.isArray(row.erp_visitas_pendencias) ? row.erp_visitas_pendencias : [])
    .slice()
    .sort((a: { codigo_pendencia?: string }, b: { codigo_pendencia?: string }) => String(a.codigo_pendencia).localeCompare(String(b.codigo_pendencia)))
    .map((item: { descricao_requisito?: string; impacto_operacional?: string; criticidade?: string; responsavel_tecnico?: string; status?: string; previsao_entrega?: string | null }) => ({
      descricao: String(item.descricao_requisito ?? ""),
      impacto: String(item.impacto_operacional ?? ""),
      criticidade: String(item.criticidade ?? ""),
      responsavel: String(item.responsavel_tecnico ?? ""),
      status: String(item.status ?? ""),
      previsao: item.previsao_entrega ? String(item.previsao_entrega).slice(0, 10) : "",
    }));
  const plano = (Array.isArray(row.erp_visitas_plano_acao) ? row.erp_visitas_plano_acao : [])
    .slice()
    .sort((a: { ordem?: number }, b: { ordem?: number }) => Number(a.ordem) - Number(b.ordem))
    .map((item: { acao_entrega?: string; responsavel?: string; status_prazo?: string }) => ({
      acao: String(item.acao_entrega ?? ""),
      responsavel: String(item.responsavel ?? ""),
      prazo: String(item.status_prazo ?? ""),
    }));
  return {
    id: String(row.id),
    codigo: String(row.codigo_sequencial ?? ""),
    status: statusDe(row.status_relatorio),
    duracao: String(row.duracao_calculada ?? ""),
    finalizadoPor: String(row.finalizado_por ?? ""),
    finalizadoEm: row.finalizado_em ? String(row.finalizado_em) : "",
    enviadoPor: String(row.enviado_por ?? ""),
    enviadoEm: row.enviado_em ? String(row.enviado_em) : "",
    clienteId: String(row.cliente_id ?? ""),
    projeto: String(row.projeto_sistema ?? ""),
    data: String(row.data_visita ?? "").slice(0, 10),
    chegada: horaCurta(String(row.hora_chegada ?? "")),
    saida: horaCurta(String(row.hora_saida ?? "")),
    consultor: String(row.consultor_nome ?? ""),
    participantes: participantesDeJson(row.participantes_cliente),
    objetivo: String(row.objetivo_agenda ?? ""),
    deliberacoes: String(row.deliberacoes_gerais ?? ""),
    diagnostico,
    pendencias,
    plano,
  };
}

export async function salvarVisita(id: string | null, form: VisitaFormulario): Promise<{ id: string; codigo: string }> {
  const corpo = await escrever("visita.salvar", { ...form, id });
  if (!corpo.id) throw new DomainError("Não foi possível salvar a visita.");
  return { id: corpo.id, codigo: corpo.codigo ?? "" };
}

export async function finalizarVisita(id: string | null, form: VisitaFormulario): Promise<{ id: string; codigo: string }> {
  const corpo = await escrever("visita.finalizar", { ...form, id });
  if (!corpo.id) throw new DomainError("Não foi possível finalizar a visita.");
  return { id: corpo.id, codigo: corpo.codigo ?? "" };
}

export async function enviarVisita(id: string): Promise<void> {
  await escrever("visita.enviar", { id });
}

export async function duplicarUltimaVisita(clienteId: string): Promise<string> {
  const corpo = await escrever("visita.duplicar", { clienteId });
  if (!corpo.id) throw new DomainError("Não foi possível duplicar a visita.");
  return corpo.id;
}

function statusDe(valor: unknown): StatusRelatorio {
  if (valor === "rascunho" || valor === "finalizado" || valor === "enviado") return valor;
  return "rascunho";
}

function um<T>(valor: T | T[] | null | undefined): T | null {
  if (Array.isArray(valor)) return valor[0] ?? null;
  return valor ?? null;
}
