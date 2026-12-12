import type { BoletoStatus, ContaPagarStatus } from "./domain.ts";

/** Rótulos que o menu mostrava e que não executavam nada. Não voltam para a lista. */
export const ROTULOS_MENU_SEM_ACAO = ["Baixar", "Prorrogar", "Bloquear"] as const;

export type ItemMenuLista = {
  rotulo: string;
  executar: (id: string) => void;
};

/**
 * Itens do menu Mais ações das listas de contas a pagar e a receber.
 * Vazio: Baixar, Prorrogar e Bloquear não entram, e o menu não é desenhado.
 * Cada item que existir precisa de `executar`.
 */
export function itensMaisAcoes(): ItemMenuLista[] {
  return [];
}

export const TEXTO_BAIXA_LISTA = "A baixa de título com boleto emitido ocorre pelo webhook da Cora.";

const TEXTO_BAIXA_FICHA =
  "A baixa deste título, com boleto emitido, ocorre pelo webhook da Cora quando a fatura é paga. Não há baixa manual nesta ficha.";

export function boletoEmitidoNaCora(boleto: { coraId: string | null; status: BoletoStatus } | null): boolean {
  if (!boleto?.coraId) return false;
  return boleto.status === "aberto" || boleto.status === "atrasado" || boleto.status === "pago";
}

/** Aviso da ficha quando o boleto já foi emitido na Cora e a baixa não é manual. */
export function textoBaixaBoletoEmitido(boleto: { coraId: string | null; status: BoletoStatus } | null): string | null {
  if (!boletoEmitidoNaCora(boleto)) return null;
  return TEXTO_BAIXA_FICHA;
}

export type AcaoFichaPagar = "pagar" | "cancelar";

export const OPERACAO_PAGAR_CONTA = "despesa.pagar";
export const OPERACAO_CANCELAR_CONTA = "despesa.cancelar";

/** Pagar e Cancelar ficam na ficha, só com a conta em aberto e quem pode editar. */
export function acoesFichaPagar(status: ContaPagarStatus, podeEditar: boolean): AcaoFichaPagar[] {
  if (!podeEditar || status !== "a_pagar") return [];
  return ["pagar", "cancelar"];
}

export function operacaoFichaPagar(acao: AcaoFichaPagar): typeof OPERACAO_PAGAR_CONTA | typeof OPERACAO_CANCELAR_CONTA {
  return acao === "pagar" ? OPERACAO_PAGAR_CONTA : OPERACAO_CANCELAR_CONTA;
}

export const TEXTO_ACOES_FICHA_PAGAR =
  "Pagar grava a data informada e muda o status para paga. Cancelar muda o status para cancelada. As duas ficam registradas neste título.";

/** O que a ficha mostra depois da ação, para o status e a data permanecerem visíveis. */
export function textoRastroContaPagar(status: ContaPagarStatus, dataPagamento: string | null): string | null {
  if (status === "paga") {
    return dataPagamento
      ? `Pago em ${dataPagamento}. A data fica registrada neste título.`
      : "Paga. O status fica registrado neste título.";
  }
  if (status === "cancelada") return "Cancelada. O status fica registrado neste título.";
  return null;
}
