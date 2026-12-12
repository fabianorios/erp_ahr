import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DomainError,
  MUNICIPIO_NFSE,
  assertPropostaEditavel,
  baixaManual,
  cancelarContrato,
  cancelarDespesa,
  competenciaDoVencimento,
  contratoDaProposta,
  AVISO_MARGEM_SEM_CENTRO,
  centroDoTituloAusente,
  comporMargem,
  despesaFinanceiraDoPeriodo,
  diaCalendario,
  mesEmSaoPaulo,
  editarTituloPrevisto,
  estruturaPessoasAusente,
  fecharRateio,
  faturarTitulo,
  filtrarPeriodo,
  formatBrl,
  mascaraCnpj,
  mascaraCpf,
  mascaraDinheiro,
  mascaraDocumento,
  aplicarCamposVazios,
  validarPreenchimentoGrupo,
  FORMA_COBRANCA,
  margemDoCentro,
  montarAgenda,
  normalizarCliente,
  normalizarPessoa,
  camposDoCnpj,
  cnpjParaConsultar,
  montarFluxo,
  novaVersao,
  montarTitulosAvulsos,
  novoTitulo,
  parcelasPrevistas,
  validarTituloAvulso,
  pagarBoleto,
  pagarDespesa,
  podeCancelarTitulo,
  podeExcluirTitulo,
  emailRevisaoProposta,
  htmlAdicionais,
  mostrarResponsabilidadesAntigas,
  normalizarValidade,
  validarAdicionais,
  proximoNumero,
  validadeNoDocumento,
  validadeNoFormulario,
  validarProposta,
  rateioFechaEm100,
  rateioPessoalAusente,
  reaisToCents,
  receitaJurosDoPeriodo,
  rotuloCentroCusto,
  registrarBoleto,
  registrarNfse,
  somarFluxo,
  totaisDoMes,
  transicionarProposta,
  validarCusto,
  validarDespesa,
  validarDocumento,
  validarRateio,
  validarRecorrenciaPagar,
  parcelasComPrazo,
  parcelasSemPrazoAte,
  manterAoEncerrar,
  valorRateado,
} from "../../src/services/erp/domain.ts";

describe("dinheiro e documento", () => {
  it("guarda reais com duas casas", () => {
    assert.equal(reaisToCents("1.234,56"), 123456);
    assert.equal(reaisToCents("10,5"), 1050);
    assert.equal(formatBrl(-1050), "-R$ 10,50");
    assert.throws(() => reaisToCents("10,555"), DomainError);
  });

  it("aceita CPF ou CNPJ só com dígitos e normaliza o cliente", () => {
    assert.equal(validarDocumento("123.456.789-09"), "12345678909");
    assert.equal(validarDocumento("04.252.011/0001-10"), "04252011000110");
    assert.throws(() => validarDocumento("123"), DomainError);
    const cliente = normalizarCliente({ nome: " AHR ", documento: "04.252.011/0001-10", uf: "sp", cep: "09510-000" });
    assert.equal(cliente.name, "AHR");
    assert.equal(cliente.document, "04252011000110");
    assert.equal(cliente.uf, "SP");
    assert.equal(cliente.cep, "09510000");
    assert.equal(mascaraCpf("12345678901"), "123.456.789-01");
    assert.equal(mascaraCnpj("04252011000110"), "04.252.011/0001-10");
    assert.equal(mascaraDocumento("12345678901"), "123.456.789-01");
    assert.equal(mascaraDocumento("04252011000110"), "04.252.011/0001-10");
    assert.equal(mascaraDinheiro("123456"), "R$ 1.234,56");
    assert.equal(reaisToCents("R$ 1.234,56"), 123456);
  });

  it("acumula tipos na mesma pessoa e só exige documento de cliente ou fornecedor", () => {
    const ambos = normalizarPessoa({ nome: " AHR ", documento: "04.252.011/0001-10", cliente: true, fornecedor: true });
    assert.equal(ambos.name, "AHR");
    assert.equal(ambos.cliente, true);
    assert.equal(ambos.fornecedor, true);
    assert.equal(ambos.colaborador, false);
    assert.equal(ambos.document, "04252011000110");
    const colaborador = normalizarPessoa({ nome: "Ana", colaborador: true, documento: "  " });
    assert.equal(colaborador.document, null);
    assert.equal(colaborador.colaborador, true);
    assert.throws(() => normalizarPessoa({ nome: "Ana" }), DomainError);
    assert.throws(() => normalizarPessoa({ nome: "Ana", cliente: true }), DomainError);
  });

  it("consulta o CNPJ com 14 dígitos e deixa o CPF manual", () => {
    assert.equal(cnpjParaConsultar("123.456.789-09", ""), null);
    assert.equal(cnpjParaConsultar("00.000.000/0001-91", ""), "00000000000191");
    assert.equal(cnpjParaConsultar("00.000.000/0001-91", "00000000000191"), null);
    const campos = camposDoCnpj({
      razao_social: " BANCO DO BRASIL SA ",
      descricao_tipo_de_logradouro: "RUA",
      logradouro: "DAS FLORES",
      numero: "10",
      complemento: "SALA 2",
      bairro: "CENTRO",
      municipio: "BRASILIA",
      uf: "df",
      cep: "70040-912",
    });
    assert.equal(campos.nome, "BANCO DO BRASIL SA");
    assert.equal(campos.logradouro, "RUA DAS FLORES");
    assert.equal(campos.numero, "10");
    assert.equal(campos.complemento, "SALA 2");
    assert.equal(campos.bairro, "CENTRO");
    assert.equal(campos.cidade, "BRASILIA");
    assert.equal(campos.uf, "DF");
    assert.equal(campos.cep, "70040912");
    assert.equal(camposDoCnpj({ descricao_tipo_de_logradouro: "QUADRA", logradouro: "SAUN QUADRA 5" }).logradouro, "SAUN QUADRA 5");
  });

  it("preenche só o campo vazio em mais de um título previsto", () => {
    const centro = "11111111-1111-4111-8111-111111111111";
    const preenchimento = validarPreenchimentoGrupo({
      centroId: centro,
      forma: "pix",
      banco: "",
      numeroNf: "",
      tipoVencimento: "",
      prazoDias: "",
      competencia: "",
    });
    const base = {
      status: "previsto",
      temNfse: false,
      temBoleto: false,
      centroId: null as string | null,
      forma: null as string | null,
      banco: null as string | null,
      numeroNf: null,
      tipoVencimento: "data_fixa",
      competencia: "2026-11-01",
    };
    const primeiro = aplicarCamposVazios(base, preenchimento);
    const segundo = aplicarCamposVazios({ ...base, forma: "boleto" }, preenchimento);
    const faturado = aplicarCamposVazios({ ...base, status: "faturado" }, preenchimento);
    const comNota = aplicarCamposVazios({ ...base, temNfse: true }, preenchimento);
    assert.deepEqual(primeiro, { centro_custo_id: centro, forma_recebimento: "pix" });
    assert.deepEqual(segundo, { centro_custo_id: centro });
    assert.equal(faturado, "ignorar");
    assert.equal(comNota, "ignorar");
    assert.equal(aplicarCamposVazios({ ...base, centroId: centro, forma: "pix" }, preenchimento), "vazio");
  });
});

describe("forma de pagamento da proposta", () => {
  it("divide o total e mantém a cobrança mista", () => {
    const porData = montarAgenda({
      valor: "100,00",
      quantidade: "3",
      modoParcelas: "datas",
      intervaloDias: "",
      primeiroVencimento: "",
      vencimentos: ["2026-03-10", "2026-04-10", "2026-05-10"],
    });
    assert.deepEqual(porData.parcelas.map((parcela) => parcela.valor), [3333, 3333, 3334]);
    assert.equal(porData.parcelas.reduce((total, parcela) => total + parcela.valor, 0), 10000);
    const porIntervalo = montarAgenda({
      valor: "90,00",
      quantidade: "3",
      modoParcelas: "intervalo",
      intervaloDias: "30",
      primeiroVencimento: "2026-01-10",
      vencimentos: [],
    });
    assert.deepEqual(porIntervalo.parcelas.map((parcela) => parcela.vencimento), ["2026-01-10", "2026-02-09", "2026-03-11"]);
    assert.equal(porIntervalo.parcelas.reduce((total, parcela) => total + parcela.valor, 0), 9000);
    assert.equal(FORMA_COBRANCA, "mista");
    assert.throws(() => montarAgenda({ valor: "10,00", quantidade: "2", modoParcelas: "datas", intervaloDias: "", primeiroVencimento: "", vencimentos: ["2026-03-10"] }), /cada parcela/);
  });
});

describe("despesa e conta a pagar", () => {
  it("aceita qualquer centro ativo e mantém a categoria", () => {
    const operacional = validarDespesa({
      tipo: "operacional",
      categoria: "Deslocamento",
      descricao: "Visita",
      favorecidoNome: "Taxi",
      favorecidoDocumento: "",
      valor: "200,00",
      competencia: "2026-03",
      vencimento: "2026-03-12",
      tipoCentro: "financeiro",
    });
    assert.equal(operacional.competencia, "2026-03-01");
    assert.equal(operacional.categoria, "Deslocamento");
    const financeira = validarDespesa({
      tipo: "financeira",
      categoria: "juros",
      descricao: "Juros",
      favorecidoNome: "Banco",
      favorecidoDocumento: "",
      valor: "15,00",
      competencia: "2026-03",
      vencimento: "2026-03-05",
      tipoCentro: "contrato",
    });
    assert.equal(financeira.categoria, "juros");
    assert.throws(
      () =>
        validarDespesa({
          tipo: "financeira",
          categoria: "aluguel",
          descricao: "Juros",
          favorecidoNome: "Banco",
          favorecidoDocumento: "",
          valor: "15,00",
          competencia: "2026-03",
          vencimento: "2026-03-05",
          tipoCentro: "financeiro",
        }),
      /Categoria financeira/,
    );
    assert.throws(() => pagarDespesa("paga", "2026-03-05"), /conta a pagar/);
    assert.doesNotThrow(() => cancelarDespesa("a_pagar"));
    assert.throws(() => cancelarDespesa("paga"), DomainError);
  });
});

describe("recorrência de título a pagar", () => {
  const base = {
    modo: "com_prazo",
    tipo: "operacional" as const,
    categoria: "Aluguel",
    descricao: "Sala",
    favorecidoNome: "Imobiliária",
    favorecidoDocumento: "",
    valor: "1.500,00",
    diaVencimento: "31",
    primeiroVencimento: "2026-01-31",
    quantidadeMeses: "3",
    tipoCentro: "indireto" as const,
  };

  it("projeta um título por mês, com o mesmo valor e o dia limitado ao mês", () => {
    const recorrencia = validarRecorrenciaPagar(base);
    const parcelas = parcelasComPrazo(recorrencia);
    assert.deepEqual(
      parcelas.map((parcela) => parcela.vencimento),
      ["2026-01-31", "2026-02-28", "2026-03-31"],
    );
    assert.deepEqual(
      parcelas.map((parcela) => parcela.competencia),
      ["2026-01-01", "2026-02-01", "2026-03-01"],
    );
    assert.deepEqual(
      parcelas.map((parcela) => parcela.valor),
      [150000, 150000, 150000],
    );
    assert.deepEqual(
      parcelas.map((parcela) => parcela.parcela),
      [1, 2, 3],
    );
    const bissexto = parcelasComPrazo(
      validarRecorrenciaPagar({ ...base, primeiroVencimento: "2024-01-31", quantidadeMeses: "2" }),
    );
    assert.deepEqual(
      bissexto.map((parcela) => parcela.vencimento),
      ["2024-01-31", "2024-02-29"],
    );
    assert.equal(bissexto[1].valor, 150000);
  });

  it("sem prazo cria só até o mês atual e não projeta o futuro", () => {
    const recorrencia = validarRecorrenciaPagar({
      ...base,
      modo: "sem_prazo",
      diaVencimento: "10",
      primeiroVencimento: "2026-11-10",
      quantidadeMeses: "",
      valor: "2500,00",
    });
    const noMes = parcelasSemPrazoAte(recorrencia, "2026-11-13", []);
    assert.deepEqual(
      noMes.map((parcela) => parcela.vencimento),
      ["2026-11-10"],
    );
    assert.equal(noMes[0].valor, 250000);
    assert.equal(noMes[0].quantidade, null);
    assert.deepEqual(parcelasSemPrazoAte(recorrencia, "2026-10-31", []), []);
    const depois = parcelasSemPrazoAte(recorrencia, "2027-01-15", [{ competencia: "2026-11-01" }, { competencia: "2026-12-01" }]);
    assert.deepEqual(
      depois.map((parcela) => [parcela.parcela, parcela.vencimento, parcela.valor]),
      [[3, "2027-01-10", 250000]],
    );
    const emAtraso = parcelasSemPrazoAte(recorrencia, "2027-01-15", []);
    assert.deepEqual(
      emAtraso.map((parcela) => parcela.vencimento),
      ["2026-11-10", "2026-12-10", "2027-01-10"],
    );
    assert.equal(emAtraso.every((parcela) => parcela.valor === 250000), true);
    assert.equal(emAtraso.some((parcela) => parcela.vencimento.startsWith("2027-02")), false);
    assert.deepEqual(parcelasSemPrazoAte(recorrencia, "2027-02-01", [], "encerrada"), []);
    const longa = validarRecorrenciaPagar({
      ...base,
      modo: "sem_prazo",
      diaVencimento: "1",
      primeiroVencimento: "2016-02-01",
      quantidadeMeses: "",
    });
    const centoEVinte = parcelasSemPrazoAte(longa, "2026-01-15", []);
    assert.equal(centoEVinte.length, 120);
    assert.equal(centoEVinte[0].vencimento, "2016-02-01");
    assert.equal(centoEVinte[119].vencimento, "2026-01-01");
    assert.equal(centoEVinte.every((parcela) => parcela.valor === 150000), true);
    assert.throws(() => parcelasSemPrazoAte(longa, "2026-02-15", []), /120 meses/);
  });

  it("encerra sem apagar a parcela paga", () => {
    const parcelas = manterAoEncerrar([
      { id: "paga", status: "paga" as const },
      { id: "aberta", status: "a_pagar" as const },
    ]);
    assert.equal(parcelas.length, 2);
    assert.equal(parcelas.find((parcela) => parcela.id === "paga")?.status, "paga");
    assert.equal(parcelas.find((parcela) => parcela.id === "aberta")?.status, "a_pagar");
  });

  it("recusa folha, dia trocado e quantidade indevida", () => {
    assert.throws(() => validarRecorrenciaPagar({ ...base, descricao: "Pró-labore" }), /pessoal/);
    assert.throws(() => validarRecorrenciaPagar({ ...base, categoria: "Folha de pagamento" }), /pessoal/);
    assert.throws(() => validarRecorrenciaPagar({ ...base, diaVencimento: "10" }), /dia informado/);
    assert.throws(() => validarRecorrenciaPagar({ ...base, quantidadeMeses: "121" }), /120 meses/);
    assert.throws(() => validarRecorrenciaPagar({ ...base, modo: "sem_prazo", quantidadeMeses: "6" }), /não usa quantidade/);
    assert.throws(() => validarRecorrenciaPagar({ ...base, modo: "sem_prazo", quantidadeMeses: "", diaVencimento: "32", primeiroVencimento: "2026-01-31" }), /1 a 31/);
  });
});

describe("pessoal", () => {
  it("só fecha o rateio em 100 e calcula o custo do centro", () => {
    const fechado = fecharRateio(
      [
        { centroId: "c1", tipoCentro: "contrato", percentual: "70", ativo: true },
        { centroId: "adm", tipoCentro: "indireto", percentual: "30,00", ativo: true },
      ],
      100000,
    );
    assert.deepEqual(
      fechado.map((linha) => linha.valor),
      [70000, 30000],
    );
    assert.equal(valorRateado(1000, 3333), 333);
    const terco = fecharRateio(
      [
        { centroId: "c1", tipoCentro: "contrato", percentual: "33,33", ativo: true },
        { centroId: "adm", tipoCentro: "indireto", percentual: "33.33", ativo: true },
        { centroId: "com", tipoCentro: "indireto", percentual: "33,34", ativo: true },
      ],
      100000,
    );
    assert.equal(terco.reduce((soma, linha) => soma + linha.percentualBp, 0), 10000);
    assert.equal(rateioFechaEm100(["33,33", "33,33", "33,34"]), true);
    assert.equal(rateioFechaEm100(["33,33", "33,33", "33,33"]), false);
    assert.equal(rateioFechaEm100(["50", "40"]), false);
    assert.throws(
      () =>
        fecharRateio(
          [
            { centroId: "c1", tipoCentro: "contrato", percentual: "33,33" },
            { centroId: "adm", tipoCentro: "indireto", percentual: "33,33" },
            { centroId: "com", tipoCentro: "indireto", percentual: "33,33" },
          ],
          100000,
        ),
      /soma dos percentuais é 100/,
    );
    assert.throws(
      () => fecharRateio([{ centroId: "fin", tipoCentro: "financeiro", percentual: "100" }], 1000),
      /contrato ou indireto/,
    );
    const rascunho = validarRateio(
      [{ centroId: "c1", tipoCentro: "contrato", percentual: "40", ativo: true }],
      1000,
      false,
    );
    assert.equal(rascunho[0]?.percentualBp, 4000);
    assert.throws(
      () => validarRateio([{ centroId: "c1", tipoCentro: "indireto", percentual: "0", ativo: true }], 1000, false),
      /maior que zero/,
    );
    assert.throws(
      () =>
        validarRateio(
          [
            { centroId: "c1", tipoCentro: "contrato", percentual: "10", ativo: true },
            { centroId: "c1", tipoCentro: "contrato", percentual: "20", ativo: true },
          ],
          1000,
          false,
        ),
      /uma vez/,
    );
    assert.throws(
      () => validarRateio([{ centroId: "adm", tipoCentro: "indireto", percentual: "10", ativo: false }], 1000, false),
      /ativo/,
    );
    assert.throws(
      () => validarCusto({ salario: "-1,00", encargos: "0", beneficios: "0", competencia: "2026-03" }),
      /negativ/,
    );
    assert.equal(rotuloCentroCusto("ADM", "Administrativo"), "ADM — Administrativo");
    assert.equal(rotuloCentroCusto("", "Administrativo"), "Administrativo");
    assert.equal(estruturaPessoasAusente("Could not find the 'pessoa_id' column of 'erp_colaboradores' in the schema cache"), true);
    assert.equal(rateioPessoalAusente("Could not find the 'centro_nome' column of 'erp_rateios' in the schema cache"), true);
  });
});

describe("proposta, contrato e título", () => {
  it("guarda título, visão geral e validade como data ou texto curto", () => {
    assert.equal(normalizarValidade("31/12/2026"), "2026-12-31");
    assert.equal(validadeNoFormulario("2026-12-31"), "31/12/2026");
    assert.equal(validadeNoDocumento("2026-12-31"), "31 de dezembro de 2026");
    assert.equal(normalizarValidade("30 dias"), "30 dias");
    assert.equal(validadeNoDocumento("30 dias"), "30 dias");
    assert.throws(() => normalizarValidade("31/13/2026"), /Validade/);
    assert.throws(
      () =>
        validarProposta({
          clienteId: "cli",
          titulo: "  ",
          visaoGeral: "",
          escopo: "",
          responsabilidades: "",
          prazo: "",
          execucao: "",
          validade: "",
          responsabilidadeCliente: "",
          responsabilidadeAhr: "",
          formaPagamento: "",
          valor: "100,00",
          inicio: "",
          fim: "",
          quantidade: "1",
          modoParcelas: "datas",
          intervaloDias: "",
          primeiroVencimento: "",
          vencimentos: ["2026-12-31"],
        }),
      /título da proposta/,
    );
    const salva = validarProposta({
      clienteId: "cli",
      titulo: "DIRF",
      visaoGeral: "",
      escopo: "",
      responsabilidades: "",
      prazo: "",
      execucao: "",
      validade: "",
      responsabilidadeCliente: "  ",
      responsabilidadeAhr: "",
      formaPagamento: "",
      valor: "100,00",
      inicio: "",
      fim: "",
      quantidade: "1",
      modoParcelas: "datas",
      intervaloDias: "",
      primeiroVencimento: "",
      vencimentos: ["2026-12-31"],
    });
    assert.equal(salva.responsabilidadeCliente, "");
    assert.equal(salva.responsabilidadeAhr, "");
    assert.equal(mostrarResponsabilidadesAntigas("<p>Texto antigo</p>", "", ""), true);
    assert.equal(mostrarResponsabilidadesAntigas("<p><br></p>", "", ""), false);
    assert.equal(mostrarResponsabilidadesAntigas("<p>Texto antigo</p>", "<p>Cliente</p>", ""), false);
    assert.equal(mostrarResponsabilidadesAntigas("", "", ""), false);
    const revisao = emailRevisaoProposta("DIRF mensal");
    assert.equal(revisao.assunto, "Proposta DIRF mensal — para revisão dos valores");
    assert.match(revisao.texto, /disponível para revisão dos valores/);
    assert.match(revisao.texto, /PDF segue em anexo/);
    assert.doesNotMatch(`${revisao.assunto}\n${revisao.texto}`, /assinatura|código|7 dias/i);
    assert.throws(() => emailRevisaoProposta("  "), /título da proposta/);
  });

  it("leva ao PDF só transporte e refeição cobrados", () => {
    const itens = validarAdicionais({
      transporte: { cobrado: true, regra: "reembolso", valor: "", meio: "reembolso", descricao: "" },
      refeicao: { cobrado: true, regra: "valor_fixo", valor: "80,00", meio: "pix", descricao: "" },
      outras: [{ cobrado: false, regra: "valor_fixo", valor: "999,00", meio: "boleto", descricao: "Hotel" }],
    });
    const html = htmlAdicionais(itens);
    assert.match(html, /Transporte/);
    assert.match(html, /Reembolso mediante comprovante/);
    assert.match(html, /Refeição/);
    assert.match(html, /R\$ 80,00/);
    assert.match(html, /PIX/);
    assert.doesNotMatch(html, /Hotel/);
    assert.doesNotMatch(html, /999/);
    assert.equal(htmlAdicionais(validarAdicionais(null)), "");
  });

  it("aceite gera um contrato e a correção vira versão nova", () => {
    assert.equal(transicionarProposta("rascunho", "enviar"), "enviada");
    assert.equal(transicionarProposta("enviada", "aceitar"), "aceita");
    assert.throws(() => transicionarProposta("rascunho", "aceitar"), DomainError);
    assert.throws(() => assertPropostaEditavel("enviada"), /versão nova/);
    assert.deepEqual(novaVersao("aceita", 1, false), { versao: 2, status: "rascunho" });
    const contrato = contratoDaProposta({
      status: "aceita",
      clienteId: "cli",
      valor: 500000,
      formaCobranca: "mista",
      jaTemContrato: false,
    });
    assert.equal(contrato.formaCobranca, "mista");
    assert.equal(contrato.valorContratado, 500000);
    assert.throws(
      () => contratoDaProposta({ status: "aceita", clienteId: "cli", valor: 1, formaCobranca: "mista", jaTemContrato: true }),
      /no máximo um contrato/,
    );
  });

  it("abre o título na mão e trava o valor ao faturar", () => {
    const previstas = parcelasPrevistas({
      modo: "datas",
      quantidade: 4,
      intervaloDias: null,
      primeiroVencimento: null,
      parcelas: [
        { vencimento: "2026-11-23", valor: 250000 },
        { vencimento: "2026-12-23", valor: 0 },
        { vencimento: "", valor: 250000 },
        { vencimento: "2027-01-22", valor: 250000 },
      ],
    });
    assert.deepEqual(previstas.map((parcela) => parcela.parcela), [1, 4]);
    assert.equal(previstas[0].descricao, "Parcela 1/4");
    assert.equal(previstas[0].competencia, "2026-11-01");
    assert.equal(previstas[1].vencimento, "2027-01-22");
    const avulso = validarTituloAvulso({ descricao: "Sinal", valor: "2.500,00", vencimento: "2026-11-23", competencia: "", origem: "Word" });
    assert.equal(avulso.status, "previsto");
    assert.equal(avulso.origem, "Word");
    assert.equal(validarTituloAvulso({ descricao: "Sinal", valor: "100", vencimento: "2026-11-23", competencia: "", origem: "planilha antiga" }).origem, "planilha antiga");
    assert.throws(() => validarTituloAvulso({ descricao: "Sinal", valor: "100", vencimento: "2026-11-23", competencia: "", origem: " " }), /onde veio/);
    const base = {
      descricao: "Sinal",
      valor: "2.500,00",
      origem: "Word",
      clienteId: "cliente-1",
      forma: "pix",
      numeroNf: "",
      banco: "Cora",
      centroId: "11111111-1111-4111-8111-111111111111",
    };
    const porData = montarTitulosAvulsos({
      ...base,
      tipoVencimento: "data_fixa",
      prazoDias: "",
      quantidade: "2",
      vencimentos: ["2026-11-23", "2026-12-23"],
      primeiroVencimento: "",
    });
    assert.deepEqual(porData.map((titulo) => [titulo.parcela, titulo.quantidade, titulo.vencimento, titulo.clienteId, titulo.forma, titulo.banco]), [
      [1, 2, "2026-11-23", "cliente-1", "pix", "Cora"],
      [2, 2, "2026-12-23", "cliente-1", "pix", "Cora"],
    ]);
    assert.equal(porData[0].numeroNf, null);
    assert.equal(porData[0].centroId, "11111111-1111-4111-8111-111111111111");
    assert.equal(porData[1].centroId, porData[0].centroId);
    const porPrazo = montarTitulosAvulsos({
      ...base,
      tipoVencimento: "prazo_dias",
      prazoDias: "30",
      quantidade: "3",
      vencimentos: [],
      primeiroVencimento: "2026-11-23",
      numeroNf: "123",
    });
    assert.deepEqual(porPrazo.map((titulo) => titulo.vencimento), ["2026-11-23", "2026-12-23", "2027-01-22"]);
    assert.equal(porPrazo[2].prazoDias, 30);
    assert.equal(porPrazo[2].descricao, "Sinal · Parcela 3/3");
    assert.throws(() => montarTitulosAvulsos({ ...base, tipoVencimento: "data_fixa", prazoDias: "", quantidade: "1", vencimentos: ["2026-11-23"], primeiroVencimento: "", clienteId: " " }), /cliente/);
    assert.throws(() => montarTitulosAvulsos({ ...base, tipoVencimento: "data_fixa", prazoDias: "", quantidade: "1", vencimentos: ["2026-11-23"], primeiroVencimento: "", banco: " " }), /banco/);
    assert.throws(() => montarTitulosAvulsos({ ...base, tipoVencimento: "data_fixa", prazoDias: "", quantidade: "1", vencimentos: ["2026-11-23"], primeiroVencimento: "", centroId: " " }), /centro de custo/);
    assert.throws(() => novoTitulo({ contratoStatus: "rascunho", descricao: "Parcela", valor: "100", vencimento: "2026-03-10", competencia: "" }), /vigente/);
    const titulo = novoTitulo({
      contratoStatus: "vigente",
      descricao: "Parcela 1",
      valor: "1.000,00",
      vencimento: "2026-03-10",
      competencia: "",
    });
    assert.equal(titulo.competencia, competenciaDoVencimento("2026-03-10"));
    assert.equal(titulo.status, "previsto");
    faturarTitulo("previsto");
    assert.throws(() => editarTituloPrevisto("faturado", { descricao: "x", valor: "10", vencimento: "2026-03-10", competencia: "2026-03" }), /previsto/);
  });
});

describe("NFS-e e boleto à mão", () => {
  it("grava a nota de São Caetano sem chamada externa e baixa pelo boleto", () => {
    assert.throws(() => registrarNfse({ tituloStatus: "previsto", jaInformada: false, numero: "1", valor: "10", vencimento: "2026-03-10", dataEmissao: "2026-03-01" }), /faturada/);
    const nota = registrarNfse({
      tituloStatus: "faturado",
      jaInformada: false,
      numero: "123",
      valor: "1000,00",
      vencimento: "2026-03-15",
      dataEmissao: "2026-03-02",
    });
    assert.equal(nota.municipio, MUNICIPIO_NFSE);
    assert.equal(nota.emissor, "manual");
    const boleto = registrarBoleto({
      tituloStatus: "faturado",
      jaTem: false,
      numero: "9988",
      valor: "1000,00",
      vencimento: "2026-03-15",
      status: "aberto",
      meio: "pix",
      linhaDigitavel: "",
    });
    assert.equal(boleto.numero, "9988");
    const baixa = pagarBoleto({ tituloStatus: "faturado", boletoStatus: "aberto", valor: "1.050,00", data: "2026-03-20", meio: "pix" });
    assert.equal(baixa.valorRecebido, 105000);
    assert.throws(() => baixaManual({ tituloStatus: "faturado", boleto: "aberto", valor: "1000", data: "2026-03-20", meio: "manual" }), /boleto pago/);
    assert.throws(() => podeCancelarTitulo({ id: "t", status: "faturado", nfse: "informada", boleto: "cancelado" }), /NFS-e/);
    podeExcluirTitulo(false, false);
    assert.throws(() => podeExcluirTitulo(true, false), /nota ou boleto/);
    assert.throws(() => podeExcluirTitulo(false, true), /nota ou boleto/);
  });
});

describe("fase 1 pronta quando", () => {
  it("mostra despesa no centro, pessoal rateado, título, baixa, fluxo e margem", () => {
    const centroContrato = "c1";
    const adm = "adm";
    const fin = "fin";
    const operacional = validarDespesa({
      tipo: "operacional",
      categoria: "Deslocamento",
      descricao: "Visita ao cliente",
      favorecidoNome: "Taxi",
      favorecidoDocumento: "",
      valor: "200,00",
      competencia: "2026-03",
      vencimento: "2026-03-12",
      tipoCentro: "contrato",
    });
    const financeira = validarDespesa({
      tipo: "financeira",
      categoria: "juros",
      descricao: "Juros do limite",
      favorecidoNome: "Banco",
      favorecidoDocumento: "",
      valor: "15,00",
      competencia: "2026-03",
      vencimento: "2026-03-05",
      tipoCentro: "financeiro",
    });
    const cancelada = validarDespesa({
      tipo: "operacional",
      categoria: "Material",
      descricao: "Cancelada",
      favorecidoNome: "Papelaria",
      favorecidoDocumento: "",
      valor: "40,00",
      competencia: "2026-03",
      vencimento: "2026-03-08",
      tipoCentro: "indireto",
    });
    const pessoal = fecharRateio(
      [
        { centroId: centroContrato, tipoCentro: "contrato", percentual: "70" },
        { centroId: adm, tipoCentro: "indireto", percentual: "30" },
      ],
      100000,
    );
    const titulos = [
      { centroId: centroContrato, competencia: "2026-03-01", status: "faturado" as const, valor: 500000, valorRecebido: null, descricao: "Parcela prevista faturada", vencimento: "2026-03-15", dataRecebimento: null },
      { centroId: centroContrato, competencia: "2026-03-01", status: "previsto" as const, valor: 100000, valorRecebido: null, descricao: "Ainda não faturada", vencimento: "2026-03-10", dataRecebimento: null },
      { centroId: centroContrato, competencia: "2026-03-01", status: "recebido" as const, valor: 80000, valorRecebido: 85000, descricao: "Já recebida", vencimento: "2026-03-01", dataRecebimento: "2026-03-20" },
      { centroId: centroContrato, competencia: "2026-03-01", status: "cancelado" as const, valor: 999, valorRecebido: null, descricao: "Cancelada", vencimento: "2026-03-01", dataRecebimento: null },
    ];
    const despesas = [
      { centroId: centroContrato, centroNome: "Contrato", tipo: operacional.tipo, valor: operacional.valor, competencia: operacional.competencia, cancelada: false },
      { centroId: fin, centroNome: "Financeiro", tipo: financeira.tipo, valor: financeira.valor, competencia: financeira.competencia, cancelada: false },
      { centroId: adm, centroNome: "Administrativo", tipo: cancelada.tipo, valor: cancelada.valor, competencia: cancelada.competencia, cancelada: true },
    ];
    const margem = margemDoCentro({
      centroId: centroContrato,
      inicio: "2026-03-01",
      fim: "2026-03-31",
      titulos,
      pessoal: pessoal.map((linha) => ({ centroId: linha.centroId, competencia: "2026-03-01", valor: linha.valor })),
      despesas,
    });
    assert.deepEqual(margem, { receita: 680000, pessoal: 70000, operacional: 20000, margem: 590000 });
    const overhead = margemDoCentro({
      centroId: adm,
      inicio: "2026-03-01",
      fim: "2026-03-31",
      titulos,
      pessoal: pessoal.map((linha) => ({ centroId: linha.centroId, competencia: "2026-03-01", valor: linha.valor })),
      despesas,
    });
    assert.equal(overhead.receita, 0);
    assert.equal(overhead.pessoal, 30000);
    assert.equal(overhead.operacional, 0);
    assert.equal(despesaFinanceiraDoPeriodo(despesas, "2026-03-01", "2026-03-31"), 1500);
    assert.equal(receitaJurosDoPeriodo(titulos, "2026-03-01", "2026-03-31"), 5000);

    const baixa = pagarBoleto({ tituloStatus: "faturado", boletoStatus: "atrasado", valor: "5.000,00", data: "2026-03-21", meio: "boleto" });
    const movimentos = montarFluxo({
      titulos: [
        { ...titulos[1], valorRecebido: null, dataRecebimento: null },
        { ...titulos[0], status: "recebido", valorRecebido: baixa.valorRecebido, dataRecebimento: baixa.data },
      ],
      contas: [
        { descricao: operacional.descricao, status: "a_pagar", valor: operacional.valor, vencimento: operacional.vencimento, dataPagamento: null },
        { descricao: financeira.descricao, status: "paga", valor: financeira.valor, vencimento: financeira.vencimento, dataPagamento: "2026-03-05" },
        { descricao: cancelada.descricao, status: "cancelada", valor: cancelada.valor, vencimento: cancelada.vencimento, dataPagamento: null },
      ],
    });
    const noMes = filtrarPeriodo(movimentos, "2026-03-01", "2026-03-31");
    assert.deepEqual(somarFluxo(noMes), {
      previstoEntradas: 100000,
      previstoSaidas: 20000,
      realizadoEntradas: 500000,
      realizadoSaidas: 1500,
    });
    const totais = totaisDoMes(despesas, "2026-03");
    assert.equal(totais.find((linha) => linha.centroId === centroContrato && linha.tipo === "operacional")?.total, 20000);
    assert.equal(totais.find((linha) => linha.centroId === fin && linha.tipo === "financeira")?.total, 1500);
    assert.equal(proximoNumero(["P-0001", "P-0007"]), "P-0008");
    assert.deepEqual(cancelarContrato("vigente", [{ id: "a", status: "previsto", nfse: "ausente", boleto: "ausente" }]), ["a"]);
  });
});

describe("margem no período", () => {
  it("conta previsto, faturado e recebido uma vez e deixa o cancelado de fora", () => {
    const painel = comporMargem({
      inicio: "2026-03-01",
      fim: "2026-03-31",
      contratos: [
        { id: "ct1", centroId: "cc" },
        { id: "ct2", centroId: "cc" },
      ],
      centrosIndiretos: ["adm"],
      titulos: [
        { id: "no-centro", centroId: "cc", contratoId: null, status: "previsto", valor: 100000, valorRecebido: null, vencimento: "2026-03-10", dataRecebimento: null },
        { id: "pelo-contrato", centroId: null, contratoId: "ct1", status: "faturado", valor: 50000, valorRecebido: null, vencimento: "2026-03-12", dataRecebimento: null },
        { id: "recebido-dentro", centroId: "cc", contratoId: null, status: "recebido", valor: 80000, valorRecebido: 85000, vencimento: "2026-02-01", dataRecebimento: "2026-03-20" },
        { id: "recebido-fora", centroId: "cc", contratoId: null, status: "recebido", valor: 70000, valorRecebido: 70000, vencimento: "2026-03-15", dataRecebimento: "2026-04-02" },
        { id: "previsto-fora", centroId: "cc", contratoId: null, status: "previsto", valor: 60000, valorRecebido: null, vencimento: "2026-04-01", dataRecebimento: null },
        { id: "cancelado", centroId: "cc", contratoId: null, status: "cancelado", valor: 999, valorRecebido: null, vencimento: "2026-03-01", dataRecebimento: null },
        { id: "outro-contrato", centroId: "cc", contratoId: "ct2", status: "faturado", valor: 10000, valorRecebido: null, vencimento: "2026-03-18", dataRecebimento: null },
        { id: "sem-centro", centroId: null, contratoId: null, status: "previsto", valor: 25000, valorRecebido: null, vencimento: "2026-03-22", dataRecebimento: null },
        { id: "indireto", centroId: "adm", contratoId: null, status: "previsto", valor: 5000, valorRecebido: null, vencimento: "2026-03-08", dataRecebimento: null },
      ],
      pessoal: [{ centroId: "cc", competencia: "2026-03-01", valor: 70000 }],
      despesas: [],
    });
    const ct1 = painel.contratos.find((linha) => linha.id === "ct1");
    const ct2 = painel.contratos.find((linha) => linha.id === "ct2");
    assert.equal(ct1?.receita, 230000);
    assert.equal(ct1?.pessoal, 70000);
    assert.equal(ct2?.receita, 10000);
    assert.equal(ct2?.pessoal, 70000);
    assert.equal(painel.avulsos.find((linha) => linha.centroId === null)?.receita, 25000);
    assert.equal(painel.overhead.find((linha) => linha.centroId === "adm")?.receita, 5000);
    assert.equal(painel.receitaJuros, 5000);
    const receita = (ct1?.receita ?? 0) + (ct2?.receita ?? 0) + painel.avulsos.reduce((acc, linha) => acc + linha.receita, 0) + painel.overhead.reduce((acc, linha) => acc + linha.receita, 0);
    assert.equal(receita, 270000);
  });

  it("mantém o dia de calendário e o mês de São Paulo", () => {
    assert.equal(diaCalendario("2026-03-01"), "2026-03-01");
    assert.equal(diaCalendario("2026-03-01T00:00:00.000Z"), "2026-03-01");
    assert.equal(diaCalendario(" 2026-03-31T23:59:59-03:00 "), "2026-03-31");
    const deslocado = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date("2026-03-01T00:00:00.000Z"));
    assert.equal(deslocado, "2026-02-28");
    assert.equal(mesEmSaoPaulo(new Date("2026-03-01T02:30:00.000Z")), "2026-02");
    assert.equal(mesEmSaoPaulo(new Date("2026-03-01T03:00:00.000Z")), "2026-03");
    assert.throws(() => diaCalendario("01/03/2026"), DomainError);
  });

  it("inclui o dia inicial e o final e recusa fim anterior", () => {
    const base = {
      contratos: [{ id: "ct", centroId: "cc" }],
      centrosIndiretos: [] as string[],
      pessoal: [{ centroId: "cc", competencia: "2026-03-01", valor: 1000 }],
      despesas: [
        { centroId: "cc", competencia: "2026-03-15", tipo: "operacional" as const, valor: 200, cancelada: false },
        { centroId: "cc", competencia: "2026-03-15T00:00:00.000Z", tipo: "operacional" as const, valor: 50, cancelada: true },
        { centroId: "fin", competencia: "2026-02-28", tipo: "operacional" as const, valor: 900, cancelada: false },
      ],
    };
    const noDia = comporMargem({
      ...base,
      inicio: "2026-03-15",
      fim: "2026-03-15",
      titulos: [
        { id: "no-dia", centroId: "cc", contratoId: "ct", status: "faturado", valor: 4000, valorRecebido: null, vencimento: "2026-03-15T00:00:00.000Z", dataRecebimento: null },
        { id: "depois", centroId: "cc", contratoId: "ct", status: "previsto", valor: 8000, valorRecebido: null, vencimento: "2026-03-16", dataRecebimento: null },
      ],
    });
    assert.equal(noDia.contratos[0]?.receita, 4000);
    assert.equal(noDia.contratos[0]?.operacional, 200);
    assert.equal(noDia.contratos[0]?.pessoal, 0);
    assert.equal(noDia.contratos[0]?.margem, 3800);
    assert.throws(() => comporMargem({ ...base, inicio: "2026-03-16", fim: "2026-03-15", titulos: [] }), /antes do início/);
  });

  it("sem centro no título junta a receita avulsa e avisa a limitação", () => {
    assert.equal(
      centroDoTituloAusente({ code: "PGRST204", message: "Could not find the 'centro_custo_id' column of 'erp_contas_receber' in the schema cache" }),
      true,
    );
    assert.equal(centroDoTituloAusente({ message: "Could not find the table 'public.erp_contas_receber' in the schema cache" }), false);
    assert.equal(centroDoTituloAusente({ message: "permission denied" }), false);
    assert.match(AVISO_MARGEM_SEM_CENTRO, /titulos-centro\.sql/);
    assert.match(AVISO_MARGEM_SEM_CENTRO, /titulos-grupo\.sql/);

    const painel = comporMargem({
      inicio: "2026-03-01",
      fim: "2026-03-31",
      centroNoTitulo: false,
      contratos: [{ id: "ct", centroId: "cc" }],
      centrosIndiretos: ["adm"],
      titulos: [
        { id: "ligado", centroId: "adm", contratoId: "ct", status: "faturado", valor: 50000, valorRecebido: null, vencimento: "2026-03-10", dataRecebimento: null },
        { id: "indireto", centroId: "adm", contratoId: null, status: "previsto", valor: 7000, valorRecebido: null, vencimento: "2026-03-11", dataRecebimento: null },
        { id: "outro", centroId: "loja", contratoId: null, status: "previsto", valor: 3000, valorRecebido: null, vencimento: "2026-03-12", dataRecebimento: null },
        { id: "cancelado", centroId: "adm", contratoId: null, status: "cancelado", valor: 999, valorRecebido: null, vencimento: "2026-03-12", dataRecebimento: null },
      ],
      pessoal: [{ centroId: "adm", competencia: "2026-03-01", valor: 4000 }],
      despesas: [
        { centroId: "adm", competencia: "2026-03-01", tipo: "operacional", categoria: "Deslocamento", valor: 1500, cancelada: false },
        { centroId: "fin", competencia: "2026-03-05", tipo: "financeira", categoria: "juros", valor: 100, cancelada: false },
        { centroId: "fin", competencia: "2026-03-06", tipo: "financeira", categoria: "tarifa_bancaria", valor: 200, cancelada: false },
        { centroId: "fin", competencia: "2026-03-07", tipo: "financeira", categoria: "iof", valor: 300, cancelada: false },
        { centroId: "fin", competencia: "2026-03-08", tipo: "financeira", categoria: "iof", valor: 900, cancelada: true },
        { centroId: "fin", competencia: "2026-03-09", tipo: "financeira", categoria: "multa", valor: 400, cancelada: false },
        { centroId: "fin", competencia: "2026-04-01", tipo: "financeira", categoria: "juros", valor: 500, cancelada: false },
      ],
    });
    assert.equal(painel.contratos[0]?.receita, 50000);
    assert.equal(painel.overhead.find((linha) => linha.centroId === "adm")?.receita, 0);
    assert.equal(painel.overhead.find((linha) => linha.centroId === "adm")?.pessoal, 4000);
    assert.equal(painel.overhead.find((linha) => linha.centroId === "adm")?.operacional, 1500);
    assert.equal(painel.overhead.find((linha) => linha.centroId === "adm")?.margem, -5500);
    assert.equal(painel.avulsos.length, 1);
    assert.equal(painel.avulsos[0]?.centroId, null);
    assert.equal(painel.avulsos[0]?.receita, 10000);
    assert.equal(painel.despesaFinanceira, 600);
    assert.equal(
      receitaJurosDoPeriodo(
        [
          { status: "recebido", valor: 1000, valorRecebido: 1000, dataRecebimento: "2026-03-20" },
          { status: "recebido", valor: 1000, valorRecebido: 800, dataRecebimento: "2026-03-21" },
          { status: "recebido", valor: 1000, valorRecebido: 1500, dataRecebimento: "2026-04-01" },
        ],
        "2026-03-01",
        "2026-03-31",
      ),
      0,
    );
  });
});
