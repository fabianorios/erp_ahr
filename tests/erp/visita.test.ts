import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DomainError } from "../../src/services/erp/domain.ts";
import {
  CONSULTOR_PADRAO,
  assertPodeEnviar,
  clienteComNome,
  codigoPendencia,
  codigoVisita,
  consultorDe,
  duplicarVisita,
  duracaoCalculada,
  emailRelatorioVisita,
  emissaoSaoPaulo,
  AVISO_EXEMPLO_SEM_CLIENTE,
  AVISO_SEM_VISITA_ANTERIOR,
  auditoriaTexto,
  exemploVisita,
  exibirExemplo,
  identificacaoUsuario,
  mensagemErroVisita,
  motivoEnvioSemEmail,
  MENSAGEM_SQL_CODIGO,
  MENSAGEM_SQL_VISITA,
  filtrarVisitas,
  formularioVisitaVazio,
  impeditivasAbertas,
  precarregarModulos,
  proximaSequenciaVisita,
  statusAoSalvar,
  validarVisita,
  visitaConteudoVazio,
  type VisitaFormulario,
} from "../../src/services/erp/visita.ts";
import { pdfVisita, type VisitaPdf } from "../../server/visita-pdf.ts";

const CLIENTE = "11111111-1111-4111-8111-111111111111";

function base(parcial: Partial<VisitaFormulario> = {}): VisitaFormulario {
  return { ...formularioVisitaVazio("Fabiano Oliveira Rios", "2026-11-27"), clienteId: CLIENTE, ...parcial };
}

describe("visita técnica", () => {
  it("calcula a duração no servidor e ignora um valor inventado", () => {
    assert.equal(duracaoCalculada("09:15", "11:45"), "2h30");
    assert.equal(duracaoCalculada("10:00", "11:00"), "1h");
    assert.throws(() => duracaoCalculada("11:45", "09:15"), DomainError);
    const visita = validarVisita(base({ chegada: "09:15", saida: "11:45", duracao: "9h99" } as VisitaFormulario), {
      exigente: false,
      consultorLogado: "",
    });
    assert.equal(visita.duracao, "2h30");
  });

  it("gera o código do ano e numera as pendências", () => {
    assert.equal(codigoVisita(2026, proximaSequenciaVisita(["VIS-2026-001", "VIS-2025-040", "outra"], 2026)), "VIS-2026-002");
    assert.equal(codigoPendencia(1), "PEND-01");
    const visita = validarVisita(base({
      chegada: "09:15",
      saida: "11:45",
      pendencias: [
        { descricao: "  ", impacto: "", criticidade: "Médio", responsavel: "", status: "Em andamento", previsao: "" },
        { descricao: "Cálculo da chapa", impacto: "Trava o custo", criticidade: "Impeditivo / Crítico", responsavel: "Santiago", status: "Em andamento", previsao: "" },
      ],
    }), { exigente: false, consultorLogado: "" });
    assert.deepEqual(visita.pendencias.map((item) => item.codigo), ["PEND-01"]);
  });

  it("usa o usuário logado e, sem nome, Fabiano Oliveira Rios", () => {
    assert.equal(consultorDe("", ""), CONSULTOR_PADRAO);
    assert.equal(consultorDe("", "AHR"), CONSULTOR_PADRAO);
    assert.equal(consultorDe("", "Maria Souza"), "Maria Souza");
    assert.equal(consultorDe("Consultor da visita", "Maria Souza"), "Consultor da visita");
  });

  it("conta só as impeditivas que ainda não foram concluídas", () => {
    assert.equal(impeditivasAbertas([
      { criticidade: "Impeditivo / Crítico", status: "Em andamento" },
      { criticidade: "Impeditivo / Crítico", status: "Concluído" },
      { criticidade: "Alto", status: "Em andamento" },
    ]), 1);
  });

  it("só envia um relatório finalizado", () => {
    assert.doesNotThrow(() => assertPodeEnviar("finalizado"));
    assert.throws(() => assertPodeEnviar("rascunho"), /Finalize/);
    assert.throws(() => assertPodeEnviar("enviado"), /já foi enviado/);
    assert.equal(statusAoSalvar("finalizado", false), "finalizado");
    assert.equal(statusAoSalvar("rascunho", true), "finalizado");
    assert.throws(() => statusAoSalvar("enviado", false), DomainError);
  });

  it("preenche o exemplo da Andorra sem gravar e só oferece em visita nova vazia", () => {
    const exemplo = exemploVisita("", "Maria Souza");
    assert.equal(exemplo.clienteId, "");
    assert.equal(exemplo.data, "2026-11-27");
    assert.equal(duracaoCalculada(exemplo.chegada, exemplo.saida), "2h30");
    assert.deepEqual(exemplo.participantes.map((item) => item.nome), ["Sr. Junior", "Sr. Ismar"]);
    assert.match(exemplo.diagnostico.map((item) => item.detalhamento).join(" "), /Filial 00 SEFAZ/);
    assert.match(exemplo.diagnostico.map((item) => item.detalhamento).join(" "), /Preço Médio de Compra/);
    assert.deepEqual(exemplo.pendencias.map((item) => item.descricao), [
      "Cálculo da chapa",
      "Notas de saída no Lucro Real",
      "Metragem do alumínio diferente de 6.000 mm",
    ]);
    assert.equal(exemplo.pendencias.every((item) => item.responsavel.startsWith("Santiago")), true);
    assert.equal(clienteComNome([{ id: CLIENTE, nome: "Andorra Metais Ltda" }, { id: "b", nome: "Outra" }], "andorra"), CLIENTE);
    assert.equal(clienteComNome([{ id: "b", nome: "Outra" }], "andorra"), "");
    const vazio = formularioVisitaVazio("Maria", "2026-12-04");
    assert.equal(visitaConteudoVazio(vazio), true);
    assert.equal(exemplo.clienteId, "");
    assert.equal(exibirExemplo(true, vazio), true);
    assert.equal(exibirExemplo(true, exemplo), false);
    assert.equal(exibirExemplo(false, vazio), false);
    assert.match(AVISO_EXEMPLO_SEM_CLIENTE, /Escolha o cliente antes de salvar/);
    assert.match(AVISO_SEM_VISITA_ANTERIOR, /Nada foi copiado/);
  });

  it("duplica módulos, pendências e plano num rascunho de hoje", () => {
    const origem = validarVisita(exemploVisita(CLIENTE, "Maria Souza"), { exigente: true, consultorLogado: "Maria Souza" });
    const copia = duplicarVisita(origem, "2026-12-04", "Maria Souza");
    assert.equal(copia.data, "2026-12-04");
    assert.equal(copia.objetivo, "");
    assert.equal(copia.deliberacoes, "");
    assert.equal(copia.participantes.length, 0);
    assert.equal(copia.diagnostico.length, origem.diagnostico.length);
    assert.equal(copia.pendencias.length, 3);
    assert.equal(copia.plano.length, origem.plano.length);
    assert.equal(precarregarModulos([{ modulo: "Estoque", estagio: "Concluído", detalhamento: "ok" }]).some((item) => item.modulo === "Estoque" && item.detalhamento === "ok"), true);
    assert.equal(precarregarModulos([{ modulo: "Estoque", estagio: "Concluído", detalhamento: "" }]).filter((item) => item.modulo === "Estoque").length, 1);
  });

  it("monta o e-mail e o PDF executivo", () => {
    const email = emailRelatorioVisita("VIS-2026-001", "Andorra Metais", "2026-11-27");
    assert.match(email.assunto, /VIS-2026-001/);
    assert.match(email.texto, /27\/11\/2026/);
    const origem = validarVisita(exemploVisita(CLIENTE, "Maria Souza"), { exigente: true, consultorLogado: "Maria Souza" });
    const pdf = pdfVisita(documento(origem, "Andorra Metais"), "04/12/2026 11:04");
    const texto = pdf.toString("latin1");
    assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.match(texto, /RELAT/);
    assert.match(texto, /92149-0919/);
    assert.match(texto, /suportesistemasrh@ahrbrasil.com.br/);
    assert.match(texto, /suporte\.ahrbrasil\.com\.br/);
    assert.match(texto, /04\/12\/2026 11:04/);
    assert.match(texto, /2h30/);
    assert.match(texto, /Junior/);
    assert.match(texto, /Ismar/);
    assert.match(texto, /SEFAZ/);
    assert.match(texto, /PEND-01/);
    assert.match(texto, /6\.000/);
    assert.match(texto, /Santiago/);
    const longo = documento(origem, "Andorra Metais");
    longo.deliberacoes = "Acordo registrado. ".repeat(400);
    const varias = pdfVisita(longo, emissaoSaoPaulo(new Date("2026-12-04T14:04:00Z")));
    assert.ok(varias.toString("latin1").includes("de 2") || varias.toString("latin1").includes("de 3"));
    assert.equal(mensagemErroVisita("Could not find the table public.erp_visitas_tecnicas in the schema cache"), MENSAGEM_SQL_VISITA);
    assert.equal(mensagemErroVisita("Could not find the function public.erp_proximo_codigo_visita in the schema cache"), MENSAGEM_SQL_CODIGO);
    assert.equal(mensagemErroVisita("column finalizado_por of erp_visitas_tecnicas does not exist"), MENSAGEM_SQL_CODIGO);
    assert.equal(mensagemErroVisita("duplicate key value"), null);
    assert.match(motivoEnvioSemEmail("O e-mail do cliente está inválido. Corrija o cadastro da pessoa antes de enviar.") ?? "", /continua como Finalizado/);
    assert.match(motivoEnvioSemEmail("Informe o e-mail do cliente antes de enviar a proposta.") ?? "", /não tem e-mail/);
    assert.equal(motivoEnvioSemEmail("Microsoft Graph 403"), null);
    assert.equal(identificacaoUsuario({ nome: "Maria Souza", email: "maria@ahrbrasil.com.br" }), "Maria Souza · maria@ahrbrasil.com.br");
    assert.equal(identificacaoUsuario({ nome: "AHR", email: "maria@ahrbrasil.com.br" }), "maria@ahrbrasil.com.br");
    assert.equal(auditoriaTexto("Finalizado", "Maria Souza · maria@ahrbrasil.com.br", "2026-12-04T14:04:00Z"), "Finalizado por Maria Souza · maria@ahrbrasil.com.br em 04/12/2026 11:04.");
    assert.equal(filtrarVisitas([{ clienteId: CLIENTE, data: "2026-11-27", consultor: "Maria", status: "rascunho" }], {
      clienteId: CLIENTE,
      data: "2026-11-27",
      consultor: "todos",
      status: "rascunho",
    }).length, 1);
  });
});

function documento(origem: ReturnType<typeof validarVisita>, cliente: string): VisitaPdf {
  return {
    codigo: "VIS-2026-001",
    cliente,
    projeto: origem.projeto,
    data: origem.data,
    chegada: origem.chegada ?? "",
    saida: origem.saida ?? "",
    duracao: origem.duracao,
    consultor: origem.consultor,
    participantes: origem.participantes,
    objetivo: origem.objetivo,
    deliberacoes: origem.deliberacoes,
    diagnostico: origem.diagnostico,
    pendencias: origem.pendencias,
    plano: origem.plano,
  };
}
