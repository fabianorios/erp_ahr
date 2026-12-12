import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  OPERACAO_CANCELAR_CONTA,
  OPERACAO_PAGAR_CONTA,
  ROTULOS_MENU_SEM_ACAO,
  TEXTO_ACOES_FICHA_PAGAR,
  TEXTO_BAIXA_LISTA,
  acoesFichaPagar,
  itensMaisAcoes,
  operacaoFichaPagar,
  textoBaixaBoletoEmitido,
  textoRastroContaPagar,
} from "../../src/services/erp/acoes-financeiras.ts";

function fonte(caminho: string): string {
  return readFileSync(new URL(caminho, import.meta.url), "utf8");
}

describe("ações das listas e fichas financeiras", () => {
  it("não oferece Baixar, Prorrogar nem Bloquear, e o que restar executa", () => {
    const itens = itensMaisAcoes();
    const rotulos = itens.map((item) => item.rotulo);
    assert.deepEqual(rotulos, []);
    for (const rotulo of ROTULOS_MENU_SEM_ACAO) {
      assert.equal(rotulos.includes(rotulo), false);
    }
    for (const item of itens) {
      assert.equal(typeof item.executar, "function");
    }
    const lista = fonte("../../src/components/erp/lista-financeira.tsx");
    assert.equal(lista.includes("Baixar"), false);
    assert.equal(lista.includes("Prorrogar"), false);
    assert.equal(lista.includes("Bloquear"), false);
    assert.equal(lista.includes("Mais ações"), false);
    assert.equal(lista.includes("itensMaisAcoes"), true);
  });

  it("avisa que a baixa com boleto emitido é o webhook da Cora", () => {
    assert.match(TEXTO_BAIXA_LISTA, /webhook da Cora/);
    assert.match(TEXTO_BAIXA_LISTA, /boleto emitido/);
    const aviso = textoBaixaBoletoEmitido({ coraId: "inv_1", status: "aberto" });
    assert.equal(aviso, textoBaixaBoletoEmitido({ coraId: "inv_1", status: "atrasado" }));
    assert.equal(aviso, textoBaixaBoletoEmitido({ coraId: "inv_1", status: "pago" }));
    assert.match(aviso ?? "", /webhook da Cora/);
    assert.match(aviso ?? "", /Não há baixa manual/);
    assert.equal(textoBaixaBoletoEmitido({ coraId: "inv_1", status: "cancelado" }), null);
    assert.equal(textoBaixaBoletoEmitido({ coraId: null, status: "aberto" }), null);
    assert.equal(textoBaixaBoletoEmitido(null), null);
    const contas = fonte("../../src/routes/contas.tsx");
    assert.equal(contas.includes("TEXTO_BAIXA_LISTA"), true);
    assert.equal(contas.includes("textoBaixaBoletoEmitido"), true);
  });

  it("mantém Pagar e Cancelar na ficha, com operação e rastro", () => {
    assert.deepEqual(acoesFichaPagar("a_pagar", true), ["pagar", "cancelar"]);
    assert.deepEqual(acoesFichaPagar("a_pagar", false), []);
    assert.deepEqual(acoesFichaPagar("paga", true), []);
    assert.deepEqual(acoesFichaPagar("cancelada", true), []);
    assert.equal(operacaoFichaPagar("pagar"), OPERACAO_PAGAR_CONTA);
    assert.equal(operacaoFichaPagar("cancelar"), OPERACAO_CANCELAR_CONTA);
    assert.equal(OPERACAO_PAGAR_CONTA, "despesa.pagar");
    assert.equal(OPERACAO_CANCELAR_CONTA, "despesa.cancelar");
    assert.match(TEXTO_ACOES_FICHA_PAGAR, /Pagar grava a data/);
    assert.match(TEXTO_ACOES_FICHA_PAGAR, /Cancelar muda o status para cancelada/);
    assert.match(textoRastroContaPagar("paga", "10/12/2026") ?? "", /Pago em 10\/12\/2026/);
    assert.match(textoRastroContaPagar("paga", null) ?? "", /Paga/);
    assert.match(textoRastroContaPagar("cancelada", null) ?? "", /Cancelada/);
    assert.equal(textoRastroContaPagar("a_pagar", null), null);
    const ficha = fonte("../../src/routes/despesas.tsx");
    assert.match(ficha, />\s*Pagar\s*</);
    assert.match(ficha, />\s*Cancelar\s*</);
    assert.equal(ficha.includes("acoesFichaPagar"), true);
    assert.equal(ficha.includes("pagarConta"), true);
    assert.equal(ficha.includes("cancelarConta"), true);
    const api = fonte("../../src/services/erp/api.ts");
    assert.equal(api.includes("OPERACAO_PAGAR_CONTA"), true);
    assert.equal(api.includes("OPERACAO_CANCELAR_CONTA"), true);
  });
});
