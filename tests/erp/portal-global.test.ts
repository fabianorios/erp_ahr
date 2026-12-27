import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  REGIMES, aplicarSaldoCredor, configuracaoGlobalInicial, eventoConfiguracaoGlobal, linhasDoConsumo,
  simularProduto, sugerirPreco, validarConfiguracaoGlobal, validarItensConsumo, versaoVigente,
  type ConfiguracaoGlobal, type Regime,
} from "../../src/services/erp/portal-global.ts";
import { criarFiscalNfse } from "../../src/services/erp/nfse-fiscal.ts";
import { montarDps, type PedidoNfse } from "../../src/services/erp/nfse-nacional.ts";
import { baseNfse } from "../../server/nfse-nacional.ts";
import { calcularMesGlobal } from "../../server/portal-global.ts";

const acesys = "20000000-0000-4000-8000-000000000001";
const agora = new Date("2027-02-01T12:00:00Z");

function config(): ConfiguracaoGlobal {
  const c = configuracaoGlobalInicial();
  c.ativo = true;
  c.pagador.erp_cliente_id = acesys;
  for (const p of c.periodos_fiscais) {
    p.regime_ahr = "lucro_presumido";
    p.regime_acesys = "lucro_presumido";
    p.confirmado = true;
  }
  Object.assign(c.produtos.find((p) => p.produto === "serasa")!, {
    ativo: true, fornecedor: "getbyte", fornecedor_alternativo: "directdata",
    custo_centavos: 790, custo_alternativo_centavos: 810, preco_centavos: 1382,
    participacao_acesys_percentual: 15,
  });
  return validarConfiguracaoGlobal(c, agora);
}
const serasa = (c: ConfiguracaoGlobal) => c.produtos.find((p) => p.produto === "serasa")!;
const item = (parcial: Record<string, unknown> = {}) => ({
  produto: "serasa", versao_configuracao: 1, fornecedor: "getbyte",
  quantidade: 1000, franquia: 0, quantidade_estornada: 0, ...parcial,
});

describe("parâmetros globais do portal", () => {
  it("começa inativo, sem preços comerciais ou regime definidos", () => {
    const c = configuracaoGlobalInicial();
    assert.equal(c.ativo, false);
    assert.ok(c.produtos.every((p) => !p.ativo && p.preco_centavos === null && p.custo_centavos === null));
    assert.ok(c.periodos_fiscais.every((p) => p.regime_ahr === null && !p.confirmado));
    assert.doesNotThrow(() => validarConfiguracaoGlobal(c, agora));
    assert.throws(() => validarConfiguracaoGlobal({ ...c, ativo: true }, agora));
  });

  it("aceita participações de 10%, 15%, 20% e outro percentual", () => {
    for (const participacao of [10, 15, 20, 12.5, 0]) {
      const c = config();
      serasa(c).participacao_acesys_percentual = participacao;
      c.vigente_desde = null;
      const v = validarConfiguracaoGlobal(c, agora);
      const r = simularProduto(v, "2027-03-31", serasa(v), 1000);
      assert.equal(r.participacao_acesys_centavos, Math.round(1382000 * participacao / 100));
      assert.equal(r.valor_bruto_centavos + r.participacao_acesys_centavos, 1382000);
    }
    const c = config();
    c.vigente_desde = null;
    serasa(c).participacao_acesys_percentual = 100;
    assert.throws(() => validarConfiguracaoGlobal(c, agora));
  });

  it("recusa configuração individual e serviços ativos incompatíveis na mesma nota", () => {
    const c = config();
    c.vigente_desde = null;
    assert.throws(() => validarConfiguracaoGlobal({ ...c, clientes: [acesys] }, agora));
    const spc = c.produtos.find((p) => p.produto === "spc")!;
    Object.assign(spc, { ativo: true, fornecedor: "getbyte", custo_centavos: 100, preco_centavos: 300 });
    spc.fiscal.codigo_tributacao_nacional = "010101";
    assert.throws(() => validarConfiguracaoGlobal(c, agora), /NFS-e mensal/);
  });

  it("reproduz a simulação de Lucro Presumido com CBS e IBS", () => {
    const c = config();
    const r = simularProduto(c, "2027-03-31", serasa(c), 1000);
    assert.equal(r.vendas_centavos, 1382000);
    assert.equal(r.participacao_acesys_centavos, 207300);
    assert.equal(r.valor_bruto_centavos, 1174700);
    assert.equal(r.lucro_centavos, 200083);
    assert.equal(r.retencoes.irrf, 17621);
    assert.equal(r.retencoes.csll, 11747);
    assert.equal(r.valor_liquido_centavos, 1145332);
    const preco = sugerirPreco(c, "2027-03-31", serasa(c), 1000, 200000);
    assert.ok(simularProduto(c, "2027-03-31", serasa(c), 1000, preco).lucro_centavos >= 200000);
    assert.equal(serasa(c).preco_centavos, 1382);
  });

  it("aplica PIS e Cofins até fevereiro de 2027 e CBS e IBS a partir de março", () => {
    const c = config();
    const dez = simularProduto(c, "2026-12-31", serasa(c), 1000);
    assert.equal(dez.pis, 7636);
    assert.equal(dez.cofins, 35241);
    assert.equal(dez.cbs, 0);
    assert.equal(dez.retencoes.pis, 7636);
    const fev = simularProduto(c, "2027-02-28", serasa(c), 1000);
    assert.equal(fev.pis, 7636);
    assert.equal(fev.retencoes.pis, 0);
    const mar = simularProduto(c, "2027-03-01", serasa(c), 1000);
    assert.equal(mar.pis, 0);
    assert.ok(mar.cbs > 0 && mar.ibs > 0);
  });

  it("dispensa retenções pequenas e retenções do Simples Nacional", () => {
    const c = config();
    assert.equal(simularProduto(c, "2027-03-31", serasa(c), 1).retencoes_centavos, 0);
    for (const regime of ["simples_iii", "simples_v", "simples_iii_hibrido", "simples_v_hibrido"] as Regime[]) {
      const r = simularProduto(c, "2027-03-31", serasa(c), 1000, 1382, regime);
      assert.equal(r.retencoes_centavos, 0);
      assert.ok(r.das > 0);
    }
    c.periodos_fiscais[2].regime_acesys = "simples_iii";
    assert.equal(simularProduto(c, "2027-03-31", serasa(c), 1000).retencoes_centavos, 0);
  });

  it("calcula consumo agregado por versão e transporta saldo credor", () => {
    const c = config();
    c.faturamento.mensalidade_centavos = 1000;
    const versoes = [{ versao: 1, configuracao: c, evento: {} }];
    const r = calcularMesGlobal([
      item({ quantidade: 600 }),
      item({ fornecedor: "directdata", quantidade: 400, franquia: 2 }),
    ], versoes, "2027-03", c, c, []);
    assert.equal(r.vendas_centavos, 1382000);
    assert.equal(r.fiscal.valor_bruto_centavos, 1174700 + 1000);
    assert.equal(r.custos.find((x) => x.fornecedor === "directdata")?.custo_centavos, 810 * 402);

    c.faturamento.mensalidade_centavos = 0;
    const estorno = calcularMesGlobal([item({ quantidade: 0, quantidade_estornada: 10 })], versoes, "2027-03", c, c, []);
    assert.equal(estorno.saldo_seguinte_centavos, 11747);
    const seguinte = calcularMesGlobal([item({ quantidade: 20 })], versoes, "2027-04", c, c, estorno.saldo_seguinte);
    assert.equal(seguinte.fiscal.valor_bruto_centavos, 11747);
    assert.equal(seguinte.saldo_seguinte_centavos, 0);
    assert.equal(aplicarSaldoCredor([], estorno.saldo_seguinte).saldo_seguinte[0].valor_ahr_centavos, 11747);
  });

  it("recusa dados individuais, itens repetidos e fornecedores não configurados", () => {
    const c = config();
    assert.throws(() => validarItensConsumo([item({ cpf: "00000000000" })]));
    assert.throws(() => validarItensConsumo([item(), item()]));
    assert.throws(() => validarItensConsumo([item({ quantidade: -1 })]));
    const versoes = [{ versao: 1, configuracao: c, evento: {} }];
    assert.throws(() => linhasDoConsumo(validarItensConsumo([item({ fornecedor: "outro" })]), versoes, "2027-03"));
    assert.throws(() => linhasDoConsumo(validarItensConsumo([item()]), versoes, "2026-12"));
  });

  it("aceita somente identificadores de fornecedor reconhecidos pelo portal", () => {
    for (const id of ["novo_fornecedor", "fornecedor2"]) {
      const c = config();
      c.vigente_desde = null;
      c.fornecedores.push({ ...c.fornecedores[0], id, nome: "Novo fornecedor" });
      serasa(c).fornecedor = id;
      assert.doesNotThrow(() => validarConfiguracaoGlobal(c, agora));
    }
    for (const id of ["Fornecedor", "fornecedor-novo", "1fornecedor", "_fornecedor"]) {
      const c = config();
      c.vigente_desde = null;
      c.fornecedores.push({ ...c.fornecedores[0], id, nome: "Novo fornecedor" });
      assert.throws(() => validarConfiguracaoGlobal(c, agora), /identificador do fornecedor/);
    }
  });

  it("envia uma configuração global para a Acesys e escolhe a versão vigente", () => {
    const c = config();
    const e = eventoConfiguracaoGlobal(c, { id: acesys, name: "Acesys", document: "11.222.333/0001-81", email: "a@example.com" });
    assert.equal(e.contrato, 2);
    assert.equal(e.erp_cliente_id, acesys);
    assert.equal((e.pagador as any).documento, "11222333000181");
    const futura = structuredClone(c);
    futura.vigente_desde = "2027-03-01T03:00:00.000Z";
    const versoes = [{ versao: 1, configuracao: c }, { versao: 2, configuracao: futura }];
    assert.equal(versaoVigente(versoes, new Date("2027-02-20"))?.versao, 1);
    assert.equal(versaoVigente(versoes, new Date("2027-03-01T03:00:00Z"))?.versao, 2);
  });

  it("gera NFS-e para todos os regimes e preserva o XML anterior do Simples", () => {
    const c = config();
    const pedido: PedidoNfse = {
      clienteId: acesys, descricao: "Consultas", valor: "11747,00", vencimento: "2027-04-10",
      centroId: "22222222-2222-4222-8222-222222222222", forma: "pix", banco: "Cora",
      documento: "11222333000181", nome: "Acesys", email: "", logradouro: "Rua Teste", numero: "1",
      bairro: "Centro", cidade: "São Paulo", uf: "SP", cep: "01001000", complemento: "",
      cMunTomador: "3550308", cMunPrestador: "3548807", cnpjPrestador: "50516724000160",
      inscricaoMunicipal: "", codigoServico: "170101", codigoMunicipal: "001", cNbs: "115021000",
      aliquota: "5,00", serie: "1", numeroDps: "1", emitidoEm: "2027-04-01T08:00:00-03:00",
      competencia: "2027-03-31", ambiente: 1,
    };
    assert.match(montarDps(pedido), /<opSimpNac>3<\/opSimpNac>/);
    for (const leiaute of ["1.01", "1.02"] as const) {
      c.nfse.leiaute = leiaute;
      for (const regime of Object.keys(REGIMES) as Regime[]) {
        const calculo = simularProduto(c, "2027-03-31", serasa(c), 1000, 1382, regime);
        const xml = montarDps(pedido, criarFiscalNfse(c, calculo, serasa(c).fiscal, "2027-03-31"));
        assert.ok(xml.includes(`versao="${leiaute}"`));
        if (regime.startsWith("simples")) assert.match(xml, /<opSimpNac>3<\/opSimpNac>/);
        else {
          assert.match(xml, /<opSimpNac>1<\/opSimpNac>/);
          assert.match(xml, /<vRetIRRF>176\.21<\/vRetIRRF>/);
          assert.match(xml, /<vRetCSLL>117\.47<\/vRetCSLL>/);
          assert.match(xml, /<tpRetPisCofins>8<\/tpRetPisCofins>/);
        }
        if (regime === "simples_iii" || regime === "simples_v") assert.doesNotMatch(xml, /<IBSCBS>/);
        else assert.match(xml, /<IBSCBS>.*<cClassTrib>000001<\/cClassTrib>.*<\/IBSCBS>/);
      }
    }
    c.nfse.leiaute = "1.02";
    const antigo = simularProduto(c, "2026-12-31", serasa(c), 1000);
    const xml = montarDps(pedido, criarFiscalNfse(c, antigo, serasa(c).fiscal, "2026-12-31"));
    assert.match(xml, /<vPis>76\.36<\/vPis>/);
    assert.match(xml, /<vRetCSLL>546\.24<\/vRetCSLL>/);
    assert.equal(baseNfse("https://sefin.nfse.gov.br/SefinNacional", "1.02"), "https://sefin.nfse.gov.br/v2");
    assert.equal(baseNfse("https://sefin.nfse.gov.br/SefinNacional", "1.01"), "https://sefin.nfse.gov.br/SefinNacional");
  });
});
