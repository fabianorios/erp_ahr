import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DomainError,
  agruparFluxo,
  bloqueioConsulta,
  dataCalendario,
  filtrarMovimentos,
  filtrarPeriodo,
  hojeCalendario,
  montarFluxo,
  pagarBoleto,
  periodoMesAtual,
  registrarBoleto,
  registrarNfse,
  saldoDoPeriodo,
  somarFluxo,
} from "../../src/services/erp/domain.ts";

describe("fluxo de caixa", () => {
  it("mantém o dia de calendário e usa America/Sao_Paulo para o instante de hoje", () => {
    assert.equal(dataCalendario("2026-03-01"), "2026-03-01");
    assert.equal(dataCalendario("2026-03-01T00:00:00.000Z"), "2026-03-01");
    assert.equal(dataCalendario(" 2026-03-31T23:59:00-03:00 "), "2026-03-31");
    assert.throws(() => dataCalendario("2026-02-31"), DomainError);
    assert.equal(hojeCalendario(new Date("2026-03-15T02:00:00.000Z")), "2026-03-14");
    assert.equal(hojeCalendario(new Date("2026-03-15T03:00:00.000Z")), "2026-03-15");
    assert.deepEqual(periodoMesAtual(new Date("2026-03-01T02:30:00.000Z")), { inicio: "2026-02-01", fim: "2026-02-28" });
    assert.deepEqual(periodoMesAtual(new Date("2024-03-01T02:30:00.000Z")), { inicio: "2024-02-01", fim: "2024-02-29" });
    assert.equal(bloqueioConsulta("", "2026-03-31"), "incompleto");
    assert.equal(bloqueioConsulta("2026-03-31", "2026-03-01"), "invertido");
    assert.equal(bloqueioConsulta("2026-02-31", "2026-03-01"), "invalido");
    assert.equal(bloqueioConsulta("2026-03-15", "2026-03-15"), null);
  });

  it("consulta o período inclusive e separa previsto de realizado sem lançar nota ou boleto no caixa", () => {
    const nota = registrarNfse({
      tituloStatus: "faturado",
      jaInformada: false,
      numero: "123",
      valor: "1.000,00",
      vencimento: "2026-03-15",
      dataEmissao: "2026-03-02",
    });
    const boleto = registrarBoleto({
      tituloStatus: "faturado",
      jaTem: false,
      numero: "9988",
      valor: "1.000,00",
      vencimento: "2026-03-15",
      status: "aberto",
      meio: "boleto",
      linhaDigitavel: "",
    });
    const baixa = pagarBoleto({ tituloStatus: "faturado", boletoStatus: "aberto", valor: "1.050,00", data: "2026-03-20", meio: "pix" });
    const movimentos = montarFluxo({
      titulos: [
        { descricao: "Com nota", status: "faturado", valor: nota.valor, vencimento: `${nota.vencimento}T00:00:00.000Z`, valorRecebido: null, dataRecebimento: null },
        { descricao: "Ainda previsto", status: "previsto", valor: 20000, vencimento: "2026-03-31", valorRecebido: null, dataRecebimento: null },
        { descricao: "Antes do período", status: "previsto", valor: 9000, vencimento: "2026-02-28", valorRecebido: null, dataRecebimento: null },
        { descricao: "Cancelado", status: "cancelado", valor: 999, vencimento: "2026-03-10", valorRecebido: null, dataRecebimento: null },
        { descricao: "Recebido no período", status: "recebido", valor: 80000, vencimento: "2026-02-01", valorRecebido: baixa.valorRecebido, dataRecebimento: baixa.data },
        { descricao: "Recebido fora", status: "recebido", valor: 50000, vencimento: "2026-03-10", valorRecebido: 50000, dataRecebimento: "2026-04-01" },
        { descricao: "Recebido sem data", status: "recebido", valor: 1000, vencimento: "2026-03-10", valorRecebido: 1000, dataRecebimento: null },
      ],
      contas: [
        { descricao: "A pagar no início", status: "a_pagar", valor: 3000, vencimento: "2026-03-01", dataPagamento: null },
        { descricao: "Paga no fim", status: "paga", valor: 4000, vencimento: "2026-02-01", dataPagamento: "2026-03-31T23:59:00-03:00" },
        { descricao: "Paga fora", status: "paga", valor: 7000, vencimento: "2026-03-15", dataPagamento: "2026-04-02" },
        { descricao: "Cancelada", status: "cancelada", valor: 8000, vencimento: "2026-03-12", dataPagamento: null },
        { descricao: "Paga sem data", status: "paga", valor: 6000, vencimento: "2026-03-12", dataPagamento: null },
      ],
    });
    const comNota = movimentos.find((movimento) => movimento.descricao === "Com nota");
    assert.equal(comNota?.data, "2026-03-15");
    assert.equal(comNota?.situacao, "previsto");
    assert.equal(comNota?.valor, nota.valor);
    assert.equal(movimentos.some((movimento) => movimento.data === nota.dataEmissao), false);
    assert.equal(boleto.numero, "9988");
    assert.equal(movimentos.filter((movimento) => movimento.descricao === "Com nota").length, 1);

    assert.throws(() => filtrarPeriodo(movimentos, "2026-03-31", "2026-03-01"), /antes do início/);
    const periodo = filtrarPeriodo(movimentos, "2026-03-01T00:00:00.000Z", "2026-03-31");
    assert.deepEqual(
      periodo.map((movimento) => movimento.descricao),
      ["A pagar no início", "Com nota", "Recebido no período", "Ainda previsto", "Paga no fim"],
    );
    assert.equal(filtrarPeriodo(movimentos, "2026-03-02", "2026-03-30").some((movimento) => movimento.descricao === "A pagar no início" || movimento.descricao === "Paga no fim"), false);
    const mesmoDia = filtrarPeriodo(movimentos, "2026-03-15", "2026-03-15");
    assert.deepEqual(mesmoDia.map((movimento) => movimento.descricao), ["Com nota"]);

    const totais = somarFluxo(periodo);
    assert.deepEqual(totais, {
      previstoEntradas: 120000,
      previstoSaidas: 3000,
      realizadoEntradas: 105000,
      realizadoSaidas: 4000,
    });
    assert.deepEqual(saldoDoPeriodo(totais), { previsto: 117000, realizado: 101000 });

    const recebido = periodo.find((movimento) => movimento.descricao === "Recebido no período");
    assert.equal(recebido?.situacao, "realizado");
    assert.equal(recebido?.valor, baixa.valorRecebido);
    assert.equal(recebido?.data, "2026-03-20");
    assert.equal(periodo.some((movimento) => movimento.descricao === "Recebido no período" && movimento.situacao === "previsto"), false);

    const grupos = agruparFluxo(periodo);
    assert.deepEqual(
      grupos.map((grupo) => [grupo.tipo, grupo.status, grupo.total]),
      [
        ["entrada", "previsto", 120000],
        ["entrada", "realizado", 105000],
        ["saida", "previsto", 3000],
        ["saida", "realizado", 4000],
      ],
    );
    const lista = filtrarMovimentos(periodo, { tipo: "saida", status: "previsto" });
    assert.deepEqual(agruparFluxo(lista).map((grupo) => grupo.tipo + ":" + grupo.status), ["saida:previsto"]);
    assert.deepEqual(saldoDoPeriodo(somarFluxo(periodo)), saldoDoPeriodo(totais));
    assert.notDeepEqual(somarFluxo(lista), totais);
  });
});
