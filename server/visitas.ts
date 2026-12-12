import type { SupabaseClient } from "@supabase/supabase-js";
import { DomainError } from "../src/services/erp/domain.ts";
import { emailsClienteParaRevisao } from "../src/services/erp/assinatura.ts";
import {
  anoSaoPaulo,
  consultorDe,
  duplicarVisita,
  horaCurta,
  hojeSaoPaulo,
  identificacaoUsuario,
  mensagemErroVisita,
  motivoEnvioSemEmail,
  MENSAGEM_SQL_CODIGO,
  AVISO_SEM_VISITA_ANTERIOR,
  participantesDeJson,
  statusAoSalvar,
  validarVisita,
  assertPodeEnviar,
  emailRelatorioVisita,
  emissaoSaoPaulo,
  type StatusRelatorio,
  type VisitaFormulario,
} from "../src/services/erp/visita.ts";
import { COPIA_EMAIL_CLIENTE, enviarEmail } from "./email.ts";
import { pdfVisita, type VisitaPdf } from "./visita-pdf.ts";

type Banco = SupabaseClient;
type Usuario = { nome: string; email: string };

const UUID = /^[0-9a-f-]{36}$/i;

export async function executarVisita(
  db: Banco,
  acao: string,
  corpo: unknown,
  usuario: { nome: string; email: string },
): Promise<{ id?: string; codigo?: string; status?: string; aviso?: string }> {
  const dados = dadosDe(corpo);
  if (acao === "visita.salvar") return salvar(db, dados, usuario, false);
  if (acao === "visita.finalizar") return salvar(db, dados, usuario, true);
  if (acao === "visita.enviar") return enviar(db, dados, usuario);
  if (acao === "visita.duplicar") return duplicar(db, dados, usuario);
  throw new DomainError("Ação da visita inválida.");
}

export async function gerarPdfDaVisita(db: Banco, id: string): Promise<{ pdf: Buffer; nome: string }> {
  const visita = await lerVisita(db, idDe(id));
  return { pdf: pdfVisita(visita.pdf, emissaoSaoPaulo(new Date())), nome: `${visita.pdf.codigo}.pdf` };
}

async function salvar(
  db: Banco,
  dados: Record<string, unknown>,
  usuario: Usuario,
  finalizar: boolean,
): Promise<{ id: string; codigo: string; status: string }> {
  await garantirTabelas(db);
  const id = typeof dados.id === "string" && dados.id ? idDe(dados.id) : "";
  const atual = id ? await lerCapa(db, id) : null;
  const status = statusAoSalvar(atual?.status ?? null, finalizar);
  const visita = validarVisita(formularioDe(dados), { exigente: status === "finalizado", consultorLogado: usuario.nome });
  const linha: Record<string, unknown> = {
    cliente_id: visita.clienteId,
    projeto_sistema: visita.projeto,
    data_visita: visita.data,
    hora_chegada: visita.chegada,
    hora_saida: visita.saida,
    duracao_calculada: visita.duracao,
    consultor_nome: visita.consultor,
    participantes_cliente: visita.participantes,
    objetivo_agenda: visita.objetivo,
    deliberacoes_gerais: visita.deliberacoes,
    status_relatorio: status,
  };
  if (status === "finalizado" && atual?.status !== "finalizado") {
    linha.finalizado_por = identificacaoUsuario(usuario);
    linha.finalizado_em = new Date().toISOString();
  }
  const gravado = id ? await atualizar(db, id, linha) : await inserir(db, linha);
  await substituirFilhos(db, gravado.id, visita);
  return { id: gravado.id, codigo: gravado.codigo, status };
}

async function duplicar(db: Banco, dados: Record<string, unknown>, usuario: Usuario): Promise<{ id: string; codigo: string; status: string }> {
  const clienteId = idDe(dados.clienteId, "Cliente");
  const { data, error } = await db
    .from("erp_visitas_tecnicas")
    .select("id")
    .eq("cliente_id", clienteId)
    .order("data_visita", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1);
  falhar(error);
  const origemId = data?.[0]?.id ? String(data[0].id) : "";
  if (!origemId) throw new DomainError(AVISO_SEM_VISITA_ANTERIOR);
  const origem = await lerVisita(db, origemId);
  const consultor = consultorDe("", usuario.nome);
  const copia = duplicarVisita(
    {
      clienteId: origem.form.clienteId,
      projeto: origem.form.projeto,
      diagnostico: origem.form.diagnostico,
      pendencias: origem.form.pendencias,
      plano: origem.form.plano,
    },
    hojeSaoPaulo(),
    consultor,
  );
  return salvar(db, { ...copia }, usuario, false);
}

async function enviar(db: Banco, dados: Record<string, unknown>, usuario: Usuario): Promise<{ id: string }> {
  const id = idDe(dados.id);
  const visita = await lerVisita(db, id);
  assertPodeEnviar(visita.status);
  let emails: string[];
  try {
    emails = await emailsDoCliente(db, visita.form.clienteId);
  } catch (error) {
    const motivo = error instanceof DomainError ? motivoEnvioSemEmail(error.message) : null;
    if (motivo) throw new DomainError(motivo);
    throw error;
  }
  const pdf = pdfVisita(visita.pdf, emissaoSaoPaulo(new Date()));
  const mensagem = emailRelatorioVisita(visita.pdf.codigo, visita.pdf.cliente, visita.form.data);
  const anexo = { nome: `${visita.pdf.codigo}.pdf`, tipo: "application/pdf", bytes: pdf };
  const copiaJaInclusa = emails.some((email) => email.toLowerCase() === COPIA_EMAIL_CLIENTE.toLowerCase());
  try {
    for (const [indice, email] of emails.entries()) {
      await enviarEmail({
        para: email,
        assunto: mensagem.assunto,
        texto: mensagem.texto,
        anexo,
        ...(indice === 0 && !copiaJaInclusa ? { copia: COPIA_EMAIL_CLIENTE } : {}),
      });
    }
  } catch (falhaEnvio) {
    const message = falhaEnvio instanceof Error ? falhaEnvio.message : "Não foi possível enviar o e-mail.";
    throw new DomainError(message);
  }
  const { error } = await db.from("erp_visitas_tecnicas").update({
    status_relatorio: "enviado",
    enviado_por: identificacaoUsuario(usuario),
    enviado_em: new Date().toISOString(),
  }).eq("id", id);
  falhar(error);
  return { id };
}

async function emailsDoCliente(db: Banco, clienteId: string): Promise<string[]> {
  const { data: cliente, error: erroCliente } = await db.from("clients").select("email").eq("id", clienteId).maybeSingle();
  falhar(erroCliente);
  const contatos = await db.from("erp_cliente_contatos").select("email").eq("cliente_id", clienteId).order("nome");
  if (contatos.error && !/schema cache|does not exist|could not find/i.test(contatos.error.message)) falhar(contatos.error);
  const gestao = await db.from("client_contacts").select("email").eq("client_id", clienteId).eq("is_active", true).order("name");
  return emailsClienteParaRevisao([
    cliente?.email,
    ...(contatos.data ?? []).map((contato) => contato.email),
    ...(gestao.error ? [] : (gestao.data ?? []).map((contato) => contato.email)),
  ]);
}

async function inserir(db: Banco, linha: Record<string, unknown>): Promise<{ id: string; codigo: string }> {
  for (let tentativa = 0; tentativa < 3; tentativa += 1) {
    const codigo = await proximoCodigo(db);
    const { data, error } = await db.from("erp_visitas_tecnicas").insert({ ...linha, codigo_sequencial: codigo }).select("id").single();
    if (!error && data?.id) return { id: String(data.id), codigo };
    if (error?.code === "23505") continue;
    falhar(error);
  }
  throw new DomainError("Não foi possível gerar o código da visita.");
}

async function garantirTabelas(db: Banco): Promise<void> {
  const { error } = await db.from("erp_visitas_tecnicas").select("id").limit(1);
  if (error) falhar(error);
}

async function proximoCodigo(db: Banco): Promise<string> {
  const { data, error } = await db.rpc("erp_proximo_codigo_visita", { p_ano: anoSaoPaulo() });
  if (error) {
    const orientacao = mensagemErroVisita(error.message, error.code ?? "");
    if (error.code === "PGRST202" || error.code === "42883" || orientacao === MENSAGEM_SQL_CODIGO) {
      throw new DomainError(MENSAGEM_SQL_CODIGO);
    }
    if (orientacao) throw new DomainError(orientacao);
    falhar(error);
  }
  const codigo = typeof data === "string" ? data : "";
  if (!/^VIS-\d{4}-\d{3,}$/.test(codigo)) throw new DomainError(MENSAGEM_SQL_CODIGO);
  return codigo;
}

async function atualizar(db: Banco, id: string, linha: Record<string, unknown>): Promise<{ id: string; codigo: string }> {
  const { data, error } = await db.from("erp_visitas_tecnicas").update(linha).eq("id", id).select("id, codigo_sequencial").single();
  falhar(error);
  if (!data?.id) throw new DomainError("Visita não encontrada.");
  return { id: String(data.id), codigo: String(data.codigo_sequencial) };
}

async function substituirFilhos(db: Banco, visitaId: string, visita: ReturnType<typeof validarVisita>): Promise<void> {
  falhar((await db.from("erp_visitas_diagnostico").delete().eq("visita_id", visitaId)).error);
  falhar((await db.from("erp_visitas_pendencias").delete().eq("visita_id", visitaId)).error);
  falhar((await db.from("erp_visitas_plano_acao").delete().eq("visita_id", visitaId)).error);
  if (visita.diagnostico.length) {
    falhar((await db.from("erp_visitas_diagnostico").insert(visita.diagnostico.map((item, ordem) => ({
      visita_id: visitaId,
      modulo: item.modulo,
      estagio_atual: item.estagio,
      detalhamento_tecnico: item.detalhamento,
      ordem,
    })))).error);
  }
  if (visita.pendencias.length) {
    falhar((await db.from("erp_visitas_pendencias").insert(visita.pendencias.map((item) => ({
      visita_id: visitaId,
      codigo_pendencia: item.codigo,
      descricao_requisito: item.descricao,
      impacto_operacional: item.impacto,
      criticidade: item.criticidade,
      responsavel_tecnico: item.responsavel,
      status: item.status,
      previsao_entrega: item.previsao,
    })))).error);
  }
  if (visita.plano.length) {
    falhar((await db.from("erp_visitas_plano_acao").insert(visita.plano.map((item, ordem) => ({
      visita_id: visitaId,
      acao_entrega: item.acao,
      responsavel: item.responsavel,
      status_prazo: item.prazo,
      ordem,
    })))).error);
  }
}

async function lerCapa(db: Banco, id: string): Promise<{ status: StatusRelatorio }> {
  const { data, error } = await db.from("erp_visitas_tecnicas").select("status_relatorio").eq("id", id).maybeSingle();
  falhar(error);
  if (!data) throw new DomainError("Visita não encontrada.");
  return { status: statusDe(data.status_relatorio) };
}

async function lerVisita(db: Banco, id: string): Promise<{ status: string; form: VisitaFormulario; pdf: VisitaPdf }> {
  const { data, error } = await db
    .from("erp_visitas_tecnicas")
    .select(`
      id, codigo_sequencial, cliente_id, projeto_sistema, data_visita, hora_chegada, hora_saida, duracao_calculada,
      consultor_nome, participantes_cliente, objetivo_agenda, deliberacoes_gerais, status_relatorio,
      clients(name),
      erp_visitas_diagnostico(modulo, estagio_atual, detalhamento_tecnico, ordem),
      erp_visitas_pendencias(codigo_pendencia, descricao_requisito, impacto_operacional, criticidade, responsavel_tecnico, status, previsao_entrega),
      erp_visitas_plano_acao(acao_entrega, responsavel, status_prazo, ordem)
    `)
    .eq("id", id)
    .maybeSingle();
  falhar(error);
  if (!data) throw new DomainError("Visita não encontrada.");
  const cliente = um<{ name?: string }>(data.clients);
  const diagnostico = listaDe(data.erp_visitas_diagnostico)
    .slice()
    .sort((a, b) => Number(a.ordem) - Number(b.ordem))
    .map((item) => ({
      modulo: String(item.modulo ?? ""),
      estagio: String(item.estagio_atual ?? ""),
      detalhamento: String(item.detalhamento_tecnico ?? ""),
    }));
  const pendencias = listaDe(data.erp_visitas_pendencias)
    .slice()
    .sort((a, b) => String(a.codigo_pendencia).localeCompare(String(b.codigo_pendencia)))
    .map((item) => ({
      descricao: String(item.descricao_requisito ?? ""),
      impacto: String(item.impacto_operacional ?? ""),
      criticidade: String(item.criticidade ?? ""),
      responsavel: String(item.responsavel_tecnico ?? ""),
      status: String(item.status ?? ""),
      previsao: item.previsao_entrega ? String(item.previsao_entrega).slice(0, 10) : "",
      codigo: String(item.codigo_pendencia ?? ""),
    }));
  const plano = listaDe(data.erp_visitas_plano_acao)
    .slice()
    .sort((a, b) => Number(a.ordem) - Number(b.ordem))
    .map((item) => ({
      acao: String(item.acao_entrega ?? ""),
      responsavel: String(item.responsavel ?? ""),
      prazo: String(item.status_prazo ?? ""),
    }));
  const form: VisitaFormulario = {
    clienteId: String(data.cliente_id),
    projeto: String(data.projeto_sistema ?? ""),
    data: String(data.data_visita).slice(0, 10),
    chegada: horaCurta(String(data.hora_chegada ?? "")),
    saida: horaCurta(String(data.hora_saida ?? "")),
    consultor: String(data.consultor_nome ?? ""),
    participantes: participantesDeJson(data.participantes_cliente),
    objetivo: String(data.objetivo_agenda ?? ""),
    deliberacoes: String(data.deliberacoes_gerais ?? ""),
    diagnostico,
    pendencias,
    plano,
  };
  return {
    status: statusDe(data.status_relatorio),
    form,
    pdf: {
      codigo: String(data.codigo_sequencial),
      cliente: cliente?.name ?? "",
      projeto: form.projeto,
      data: form.data,
      chegada: form.chegada,
      saida: form.saida,
      duracao: String(data.duracao_calculada ?? ""),
      consultor: form.consultor,
      participantes: form.participantes,
      objetivo: form.objetivo,
      deliberacoes: form.deliberacoes,
      diagnostico,
      pendencias,
      plano,
    },
  };
}

function formularioDe(dados: Record<string, unknown>): VisitaFormulario {
  return {
    clienteId: typeof dados.clienteId === "string" ? dados.clienteId : "",
    projeto: typeof dados.projeto === "string" ? dados.projeto : "",
    data: typeof dados.data === "string" ? dados.data : "",
    chegada: typeof dados.chegada === "string" ? dados.chegada : "",
    saida: typeof dados.saida === "string" ? dados.saida : "",
    consultor: typeof dados.consultor === "string" ? dados.consultor : "",
    participantes: participantesDeJson(dados.participantes),
    objetivo: typeof dados.objetivo === "string" ? dados.objetivo : "",
    deliberacoes: typeof dados.deliberacoes === "string" ? dados.deliberacoes : "",
    diagnostico: listaDe(dados.diagnostico).map((item) => ({
      modulo: String(item.modulo ?? ""),
      estagio: String(item.estagio ?? ""),
      detalhamento: String(item.detalhamento ?? ""),
    })),
    pendencias: listaDe(dados.pendencias).map((item) => ({
      descricao: String(item.descricao ?? ""),
      impacto: String(item.impacto ?? ""),
      criticidade: String(item.criticidade ?? ""),
      responsavel: String(item.responsavel ?? ""),
      status: String(item.status ?? ""),
      previsao: String(item.previsao ?? ""),
    })),
    plano: listaDe(dados.plano).map((item) => ({
      acao: String(item.acao ?? ""),
      responsavel: String(item.responsavel ?? ""),
      prazo: String(item.prazo ?? ""),
    })),
  };
}

function statusDe(valor: unknown): StatusRelatorio {
  if (valor === "rascunho" || valor === "finalizado" || valor === "enviado") return valor;
  throw new DomainError("Status do relatório inválido.");
}

function dadosDe(dados: unknown): Record<string, unknown> {
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) throw new DomainError("Dados inválidos.");
  return dados as Record<string, unknown>;
}

function idDe(valor: unknown, rotulo = "Visita"): string {
  const id = typeof valor === "string" ? valor : "";
  if (!UUID.test(id)) throw new DomainError(`${rotulo} inválido.`);
  return id;
}

function listaDe(valor: unknown): Record<string, unknown>[] {
  if (!Array.isArray(valor)) return [];
  return valor.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}

function um<T>(valor: T | T[] | null | undefined): T | null {
  if (Array.isArray(valor)) return valor[0] ?? null;
  return valor ?? null;
}

function falhar(error: { message: string; code?: string } | null): void {
  if (!error) return;
  const orientacao = mensagemErroVisita(error.message, error.code ?? "");
  if (orientacao) throw new DomainError(orientacao);
  const texto = error.message.replace(/^.*ERROR:\s*/i, "").trim();
  throw new DomainError(texto || "Não foi possível gravar a visita.");
}
