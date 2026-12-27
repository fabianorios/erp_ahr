import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { MENSAGEM_MIGRACAO_PORTAL } from "./portal-migracao.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DomainError, formatBrl } from "../src/services/erp/domain.ts";
import { lerConsultaCora, hojeBrasil } from "../src/services/erp/cora.ts";
import {
  PRODUTOS_PORTAL, idValido, objeto, podeConfigurarPortal,
} from "../src/services/erp/portal-consultas.ts";
import { assinarEventoPortal } from "./portal-consultas.ts";
import { bancoGlobal, lerVersoesGlobais, migracaoAusente, receberGlobal } from "./portal-global.ts";
import { arredondar, calcularFiscal, ehSimples, fimDoMes, validarItensConsumo, versaoVigente, type ConfiguracaoGlobal } from "../src/services/erp/portal-global.ts";
import { cancelarBoletoAbertoDoTitulo, consultarFaturaCora, emitirBoletoDoTitulo } from "./boleto-cora.ts";
import { cancelarNfseDoTitulo, emitirNfseECriarTitulo } from "./nfse-nacional.ts";
import { enviarEmail } from "./email.ts";

function obj(v: unknown): v is Record<string, any> {
  return objeto(v);
}

type Db = SupabaseClient;
type Row = Record<string, any>;
type Resultado = { status: number; corpo: any };

export type ServicosCobranca = {
  emitir(db: Db, titulo: string): Promise<unknown>;
  consultar(fatura: string): Promise<unknown>;
  cancelar(db: Db, titulo: string): Promise<{ cancelou: boolean; erro: string | null }>;
  emitirNfse(db: Db, titulo: string): Promise<unknown>;
  cancelarNfse(db: Db, titulo: string, motivo: string, codigo?: string): Promise<unknown>;
  email(para: string, assunto: string, texto: string): Promise<unknown>;
};

const reais: ServicosCobranca = {
  emitir: emitirBoletoDoTitulo,
  consultar: consultarFaturaCora,
  cancelar: cancelarBoletoAbertoDoTitulo,
  emitirNfse: (db, tituloId) => emitirNfseECriarTitulo(db, { tituloId }),
  cancelarNfse: (db, tituloId, motivo, codigo = "1") => cancelarNfseDoTitulo(db, { tituloId, motivo: codigo, justificativa: motivo }),
  email: (para, assunto, texto) => enviarEmail({ para, assunto, texto }),
};

class Erro extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function exigir(condicao: unknown, mensagem: string, status = 400): asserts condicao {
  if (!condicao) throw new Erro(status, mensagem);
}

function ok(r: { data?: any; error: { message: string; code?: string } | null }): any {
  if (r.error) {
    const m = r.error.message ?? "";
    const p = /PORTAL:\s*(.*)/.exec(m);
    if (p) throw new Erro(409, p[1]);
    if (m.includes("PORTAL_EVENTO_CONFLITANTE")) throw new Erro(409, "Evento ou referência já recebido com outro conteúdo.");
    if (m.includes("PORTAL_CONFIGURACAO_INVALIDA")) throw new Erro(400, "Versão da configuração não encontrada.");
    if (m.includes("PORTAL_SEM_CENTRO")) throw new Erro(400, "Cadastre um centro de custo indireto ativo.");
    if (["42P01", "PGRST205", "PGRST202", "42883"].includes(r.error.code ?? "")) {
      throw new Erro(503, MENSAGEM_MIGRACAO_PORTAL);
    }
    if (r.error.code === "23505") throw new Erro(409, "Este registro já existe.");
    console.error("Cobrança do portal: erro no banco", r.error.code ?? "", m.slice(0, 200));
    throw new Erro(500, "Não foi possível acessar as cobranças do portal no banco.");
  }
  return r.data;
}

function mensagem(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 400) : "Não foi possível concluir.";
}

function respostaErro(e: unknown): Resultado {
  if (e instanceof Erro) return { status: e.status, corpo: { message: e.message } };
  if (e instanceof DomainError) return { status: 400, corpo: { message: e.message } };
  console.error("Cobrança do portal: erro inesperado", e instanceof Error ? e.name : "");
  return { status: 500, corpo: { message: "Não foi possível concluir a operação de cobrança." } };
}

/** Valor efetivamente cobrado no banco. Cobranças anteriores mantêm o valor original. */
export function valorLiquidoCobranca(c: Record<string, any>): number {
  return Number(c.contrato) === 2 && c.valor_liquido_centavos != null ? Number(c.valor_liquido_centavos) : Number(c.valor_centavos);
}

function valorEsperado(c: Record<string, any>): number {
  return valorLiquidoCobranca(c) - (Number(c.contrato) === 2 ? Number(c.split_cbs_centavos ?? 0) + Number(c.split_ibs_centavos ?? 0) : 0);
}

const texto = (v: unknown, max = 200): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const centavos = (v: unknown, minimo = 0): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= minimo && v <= 1_000_000_000;
const mesValido = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
function diaValido(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function validarEventoPortal(e: unknown): asserts e is Row {
  exigir(obj(e), "Evento inválido.");
  exigir(texto(e.evento_id, 120) && idValido(e.erp_cliente_id), "Identificadores do evento inválidos.");
  if (e.tipo === "recarga.solicitada") {
    exigir(texto(e.recarga_id, 120) && centavos(e.valor_centavos, 500), "Recarga inválida. O valor mínimo é R$ 5,00.");
    exigir(e.meio === "pix" || e.meio === "boleto", "Meio de pagamento inválido.");
    exigir(Number.isSafeInteger(e.versao_configuracao) && e.versao_configuracao > 0, "Versão inválida.");
  } else if (e.tipo === "fechamento.criado") {
    exigir(texto(e.fechamento_id, 120) && diaValido(e.periodo) && diaValido(e.vencimento), "Fechamento inválido.");
    exigir(e.modalidade === "pre_pago" || e.modalidade === "pos_pago", "Modalidade inválida.");
    exigir(e.meio === "pix" || e.meio === "boleto", "Meio de pagamento inválido.");
    exigir(centavos(e.consumo_centavos) && centavos(e.mensalidade_centavos) && centavos(e.valor_centavos, 1), "Valores do fechamento inválidos.");
    exigir(e.consumo_centavos + e.mensalidade_centavos === e.valor_centavos, "O total do fechamento não confere.");
    exigir(e.modalidade === "pos_pago" || e.consumo_centavos === 0, "Fechamento pré-pago deve cobrar somente a mensalidade.");
    exigir(Array.isArray(e.itens) && e.itens.length <= Object.keys(PRODUTOS_PORTAL).length + 1, "Itens do fechamento inválidos.");
    let soma = 0;
    for (const i of e.itens) {
      exigir(obj(i) && typeof i.produto === "string" && (Object.hasOwn(PRODUTOS_PORTAL, i.produto) || i.produto === "ajuste_estorno")
        && Number.isSafeInteger(i.quantidade) && i.quantidade >= 0
        && Number.isSafeInteger(i.franquia) && i.franquia >= 0 && centavos(i.valor_centavos), "Item do fechamento inválido.");
      soma += i.valor_centavos;
    }
    exigir(soma === e.consumo_centavos, "Os itens do fechamento não conferem com o consumo.");
    exigir(Number.isSafeInteger(e.versao_configuracao) && e.versao_configuracao > 0, "Versão inválida.");
  } else if (e.tipo === "consumo.resumo") {
    exigir(mesValido(e.mes), "Mês inválido.");
    exigir(Number.isSafeInteger(e.quantidade) && e.quantidade >= 0 && centavos(e.consumido_centavos)
      && centavos(e.estornado_centavos), "Resumo inválido.");
    if (e.consumido_pre_pago_centavos !== undefined) exigir(centavos(e.consumido_pre_pago_centavos), "Consumo pré-pago inválido.");
    exigir(Array.isArray(e.custos) && e.custos.length <= 100, "Custos inválidos.");
    for (const c of e.custos) {
      exigir(obj(c) && texto(c.fornecedor, 100) && Number.isSafeInteger(c.quantidade) && c.quantidade >= 0
        && typeof c.custo_centavos === "number" && Number.isFinite(c.custo_centavos) && c.custo_centavos >= 0, "Custo inválido.");
    }
    exigir(obj(e.carteira), "Carteira inválida.");
  } else {
    throw new Erro(400, "Tipo de evento não suportado.");
  }
}

export function verificarAssinaturaPortal(raw: string, timestamp: unknown, assinatura: unknown): boolean {
  const segredo = process.env.PORTAL_TO_ERP_SECRET || process.env.PORTAL_ERP_SECRET;
  if (!segredo || segredo.length < 32 || typeof timestamp !== "string" || typeof assinatura !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp)) return false;
  const t = Date.parse(timestamp);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t) > 300_000) return false;
  const recebida = assinatura.replace(/^sha256=/, "");
  if (!/^[a-f0-9]{64}$/i.test(recebida)) return false;
  return timingSafeEqual(Buffer.from(recebida, "hex"), Buffer.from(assinarEventoPortal(segredo, timestamp, raw), "hex"));
}

async function enviarAoPortal(corpo: string): Promise<Row> {
  const base = process.env.PORTAL_CONSULTAS_URL?.trim();
  const segredo = process.env.PORTAL_ERP_SECRET;
  if (!base || !segredo || segredo.length < 32) throw new DomainError("A integração com o portal não está configurada.");
  let url: URL;
  try { url = new URL(base); } catch { throw new DomainError("Endereço do portal inválido."); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.search || url.hash) {
    throw new DomainError("O endereço do portal deve usar HTTPS ou HTTP local.");
  }
  const timestamp = new Date().toISOString();
  let resposta: Response;
  try {
    resposta = await fetch(`${base.replace(/\/+$/, "")}/api/v1/interno/erp/eventos`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Integracao-Timestamp": timestamp,
        "X-Integracao-Assinatura": assinarEventoPortal(segredo, timestamp, corpo),
      },
      body: corpo,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new DomainError("Não foi possível comunicar com o portal.");
  }
  const dados: unknown = await resposta.json().catch(() => null);
  if (!resposta.ok) {
    const m = objeto(dados) && objeto(dados.erro) && typeof dados.erro.mensagem === "string"
      ? dados.erro.mensagem.slice(0, 300) : `O portal respondeu com HTTP ${resposta.status}.`;
    throw new DomainError(m);
  }
  if (!objeto(dados)) throw new DomainError("O portal retornou uma resposta inesperada.");
  return dados;
}

function fiscalFornecedor(c: ConfiguracaoGlobal, id: string, mes: string, valor: number, d: Row): Row {
  const f = c.fornecedores.find((x) => x.id === id);
  if (!f) return {};
  const p = c.periodos_fiscais.filter((x) => x.inicio <= fimDoMes(mes)).sort((a, b) => b.inicio.localeCompare(a.inicio))[0];
  if (!p) return {};
  let credito = 0;
  if (p.regime_ahr) {
    const r = calcularFiscal(c, fimDoMes(mes), [], [{ fornecedor: id, quantidade: 0, custo_centavos: valor }]);
    credito = r.credito_cbs + r.credito_ibs + r.credito_pis_cofins;
  }
  const fornecedorSimples = f.credito === "simples_iii" || f.credito === "simples_v";
  const reter = !!p.regime_ahr && !ehSimples(p.regime_ahr) && !fornecedorSimples;
  let irrf = reter ? arredondar(valor * f.retencao_irrf_percentual / 100) : 0;
  let csll = reter ? arredondar(valor * f.retencao_csll_percentual / 100) : 0;
  if (irrf <= p.dispensa_retencao_centavos) irrf = 0;
  if (csll <= p.dispensa_retencao_centavos) csll = 0;
  // Valores destacados na nota do fornecedor podem ser informados pelo financeiro.
  if (d.credito_centavos !== undefined && d.credito_centavos !== null) {
    exigir(centavos(d.credito_centavos) && d.credito_centavos <= valor, "Crédito da nota do fornecedor inválido.");
    credito = d.credito_centavos;
  }
  return {
    regime_fornecedor: f.credito, regime_ahr: p.regime_ahr, periodo_fiscal: p.inicio,
    credito_centavos: credito, credito_informado: d.credito_centavos != null,
    retencao_irrf_centavos: irrf, retencao_csll_centavos: csll,
    valor_liquido_centavos: valor - irrf - csll,
  };
}

export function criarCobrancaPortal(db: Db, servicos: ServicosCobranca = reais) {
  const externoHabilitado = () => servicos !== reais || process.env.PORTAL_COBRANCA_HABILITADA === "true";
  let fila: Promise<void> | null = null;

  async function entregar(): Promise<void> {
    if (fila) {
      await fila;
      return entregar();
    }
    fila = (async () => {
      const linhas: Row[] = ok(await db.from("erp_portal_saida").select("*").eq("status", "pendente").order("id").limit(200));
      const bloqueados = new Set<string>();
      for (const l of linhas) {
        if (bloqueados.has(l.cliente_id)) continue;
        try {
          const r = await enviarAoPortal(l.corpo);
          if (r.status !== "aplicado" && r.status !== "duplicado") throw new DomainError("O portal não confirmou o evento.");
          ok(await db.from("erp_portal_saida").update({
            status: "enviado", erro: null, enviado_em: new Date().toISOString(), tentativas: l.tentativas + 1,
          }).eq("id", l.id));
        } catch (e) {
          bloqueados.add(l.cliente_id);
          ok(await db.from("erp_portal_saida").update({ erro: mensagem(e), tentativas: l.tentativas + 1 }).eq("id", l.id));
        }
      }
    })().finally(() => { fila = null; });
    await fila;
  }

  async function entregarSemFalhar() {
    try { await entregar(); } catch { console.error("Cobrança do portal: fila de envio indisponível."); }
  }

  async function obter(id: unknown): Promise<Row> {
    exigir(idValido(id), "Cobrança inválida.");
    const c = ok(await db.from("erp_portal_cobrancas").select("*").eq("id", id).maybeSingle());
    exigir(c, "Cobrança não encontrada.", 404);
    return c;
  }

  async function transicao(id: string, acao: string, dados: Row, autor: string): Promise<Row> {
    return ok(await db.rpc("erp_portal_transicao", { p_id: id, p_acao: acao, p_dados: dados, p_autor: autor }));
  }

  async function bloqueado<T>(id: unknown, fn: (c: Row) => Promise<T>): Promise<T> {
    exigir(idValido(id), "Cobrança inválida.");
    const token = randomUUID();
    const adquiriu = ok(await db.rpc("erp_portal_bloquear", { p_id: id, p_bloqueio: token }));
    exigir(adquiriu, "Esta cobrança está sendo processada. Tente novamente em instantes.", 409);
    try {
      return await fn(await obter(id));
    } finally {
      await db.from("erp_portal_cobrancas").update({ bloqueio: null, bloqueio_ate: null }).eq("id", id).eq("bloqueio", token);
    }
  }

  async function boletoDe(c: Row): Promise<Row | null> {
    return ok(await db.from("erp_boletos").select("*").eq("conta_receber_id", c.titulo_id).maybeSingle());
  }

  async function emitir(c: Row, autor: string): Promise<void> {
    exigir(c.tipo !== "consumo_fiscal", "Este registro é somente fiscal.");
    exigir(c.status === "aguardando_aprovacao", "Esta cobrança não está aguardando emissão.", 409);
    exigir(externoHabilitado(), "A emissão de cobranças do portal está desativada no servidor (PORTAL_COBRANCA_HABILITADA).", 409);
    try {
      const hoje = hojeBrasil();
      if (String(c.vencimento).slice(0, 10) < hoje) {
        const novo = new Date(`${hoje}T12:00:00Z`);
        novo.setUTCDate(novo.getUTCDate() + 3);
        const venc = novo.toISOString().slice(0, 10);
        const titulo = ok(await db.from("erp_contas_receber").select("status").eq("id", c.titulo_id).single());
        if (titulo.status === "previsto") {
          ok(await db.from("erp_contas_receber").update({ vencimento: venc }).eq("id", c.titulo_id));
          ok(await db.from("erp_portal_cobrancas").update({ vencimento: venc }).eq("id", c.id));
        } else {
          throw new DomainError("A cobrança venceu durante a emissão. Confira a fatura na Cora antes de tentar novamente.");
        }
      }
      await servicos.emitir(db, c.titulo_id);
      const b = await boletoDe(c);
      exigir(b?.cora_invoice_id, "A Cora não retornou a cobrança emitida.", 502);
      await transicao(c.id, "emitida", { pix_emv: b.pix_emv ?? null, linha_digitavel: b.linha_digitavel ?? null }, autor);
    } catch (e) {
      await db.from("erp_portal_cobrancas").update({ erro: mensagem(e), atualizado_em: new Date().toISOString() }).eq("id", c.id);
      throw e;
    }
    const contato = c.configuracao?.faturamento?.contato_cobranca;
    if (process.env.PORTAL_COBRANCA_EMAIL === "true" && typeof contato === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contato)) {
      try {
        const b = await boletoDe(c);
        const atual = await obter(c.id);
        await servicos.email(contato, `Cobrança - ${c.descricao}`, [
          c.descricao,
          ...(Number(c.contrato) === 2 ? [
            `Valor bruto: ${formatBrl(Number(c.valor_centavos))}`,
            ...Object.entries((c.dados?.fiscal?.retencoes ?? {}) as Record<string, number>)
              .filter(([, v]) => Number(v) > 0)
              .map(([k, v]) => `Retenção ${k.toUpperCase()}: ${formatBrl(Number(v))}`),
            `Valor líquido: ${formatBrl(valorLiquidoCobranca(c))}`,
          ] : [`Valor: ${formatBrl(Number(c.valor_centavos))}`]),
          `Vencimento: ${String(atual.vencimento).slice(0, 10).split("-").reverse().join("/")}`,
          c.meio === "pix" && b?.pix_emv ? `Pix copia e cola: ${b.pix_emv}` : "",
          c.meio === "boleto" && b?.linha_digitavel ? `Linha digitável: ${b.linha_digitavel}` : "",
          "A cobrança também está disponível no portal de consultas.",
        ].filter(Boolean).join("\n"));
      } catch {
        await db.from("erp_portal_cobrancas").update({ erro: "Cobrança emitida, mas não foi possível enviar o e-mail ao contato de cobrança." }).eq("id", c.id);
      }
    }
  }

  /** Consulta a Cora; nunca confia apenas no conteúdo do aviso recebido. */
  async function verificarBanco(c: Row): Promise<void> {
    const b = await boletoDe(c);
    if (!b?.cora_invoice_id) return;
    const consulta = lerConsultaCora(await servicos.consultar(String(b.cora_invoice_id)));
    if (consulta.status === "PAID") {
      if (c.status === "paga" || c.status === "estornada") return;
      if (consulta.totalPaidCents !== valorEsperado(c) || c.status === "cancelada") {
        ok(await db.from("erp_portal_cobrancas").update({
          divergencia: `A Cora informou pagamento de ${formatBrl(consulta.totalPaidCents)}, incompatível com a cobrança. O portal não foi creditado.`,
          atualizado_em: new Date().toISOString(),
        }).eq("id", c.id));
        return;
      }
      ok(await db.rpc("erp_pagar_boleto", {
        p_boleto_id: b.id,
        p_data: consulta.dataPagamento ?? hojeBrasil(),
        p_valor_recebido: consulta.totalPaidCents / 100,
        p_meio: consulta.meio,
      }));
      ok(await db.from("erp_boletos").update({ cora_status: "PAID" }).eq("id", b.id));
    } else if (consulta.status === "CANCELLED" || consulta.status === "CANCELED") {
      if (["aberto", "atrasado"].includes(b.status)) {
        ok(await db.from("erp_boletos").update({ status: "cancelado", cora_status: "CANCELLED" }).eq("id", b.id));
        ok(await db.from("erp_portal_cobrancas").update({
          erro: "A cobrança foi cancelada na Cora. Cancele-a aqui ou registre um pagamento manual.",
        }).eq("id", c.id));
      }
    } else if (consulta.status === "LATE" && b.status === "aberto") {
      ok(await db.from("erp_boletos").update({ status: "atrasado", cora_status: "LATE" }).eq("id", b.id));
    }
  }

  async function registrarNotaExistente(c: Row, autor: string): Promise<boolean> {
    const notas: Row[] = ok(await db.from("erp_nfse").select("numero,status").eq("conta_receber_id", c.titulo_id));
    const nota = notas.find((n) => n.status === "informada");
    if (!nota) return false;
    if (c.nfse_status !== "emitida" || c.nfse_numero !== nota.numero) {
      await transicao(c.id, "nfse", { numero: String(nota.numero) }, autor);
    }
    return true;
  }

  async function emitirNota(c: Row, autor: string): Promise<void> {
    exigir(c.status !== "cancelada" && c.status !== "estornada", "Não é possível emitir NFS-e para cobrança cancelada ou estornada.", 409);
    if (await registrarNotaExistente(c, autor)) return;
    exigir(externoHabilitado(), "A emissão de NFS-e do portal está desativada no servidor (PORTAL_COBRANCA_HABILITADA).", 409);
    if (c.tipo === "recarga") {
      exigir(c.configuracao?.faturamento?.nfse !== "consumo", "Este cliente emite NFS-e pelo consumo mensal. A recarga é um adiantamento.", 409);
      const consumo: Row[] = ok(await db.from("erp_portal_cobrancas").select("id")
        .eq("cliente_id", c.cliente_id).eq("tipo", "consumo_fiscal").in("nfse_status", ["emitida", "emitindo", "erro"]).limit(1));
      exigir(consumo.length === 0, "Este cliente já possui NFS-e por consumo. Mantenha a emissão pelo consumo para evitar duplicidade.", 409);
    }
    if (c.tipo === "consumo_fiscal") {
      const recargas: Row[] = ok(await db.from("erp_portal_cobrancas").select("id")
        .eq("cliente_id", c.cliente_id).eq("tipo", "recarga").in("nfse_status", ["emitida", "emitindo", "erro"]).limit(1));
      exigir(recargas.length === 0, "Este cliente já possui NFS-e de recarga. Confira as notas anteriores antes de emitir por consumo.", 409);
    }
    exigir(c.nfse_status !== "emitindo", "Há uma emissão de NFS-e sem resultado confirmado. Confira no Emissor Nacional antes de repetir.", 409);
    ok(await db.from("erp_portal_cobrancas").update({ nfse_status: "emitindo" }).eq("id", c.id));
    try {
      await servicos.emitirNfse(db, c.titulo_id);
      const atual = await obter(c.id);
      if (!await registrarNotaExistente(atual, autor)) throw new DomainError("A NFS-e não foi registrada.");
    } catch (e) {
      const atual = await obter(c.id);
      if (await registrarNotaExistente(atual, autor)) {
        await db.from("erp_portal_cobrancas").update({ erro: mensagem(e) }).eq("id", c.id);
        return;
      }
      await db.from("erp_portal_cobrancas").update({ nfse_status: "erro", erro: mensagem(e) }).eq("id", c.id);
      throw e;
    }
  }

  async function notaAutomatica(id: string): Promise<void> {
    const c = await obter(id);
    const politica = c.configuracao?.faturamento?.nfse ?? "manual";
    if (!externoHabilitado() || c.nfse_status !== "pendente") return;
    const emitirAgora =
      (politica === "pagamento" && c.status === "paga" && c.tipo !== "consumo_fiscal") ||
      (politica === "consumo" && c.tipo !== "recarga" && ["emitida", "paga", "aguardando_aprovacao"].includes(c.status));
    if (!emitirAgora) return;
    try {
      await bloqueado(id, async (atual) => {
        if (atual.nfse_status === "pendente") await emitirNota(atual, "Automático");
      });
    } catch {
      // O erro fica registrado na cobrança para análise do financeiro.
    }
  }

  async function receber(raw: string, timestamp: unknown, assinatura: unknown): Promise<Resultado> {
    try {
      if (!verificarAssinaturaPortal(raw, timestamp, assinatura)) return { status: 401, corpo: { message: "Assinatura inválida ou mensagem expirada." } };
      let e: unknown;
      try { e = JSON.parse(raw); } catch { throw new Erro(400, "Dados inválidos."); }
      exigir(obj(e), "Evento inválido.");
      if (e.contrato !== undefined) {
        const global = await receberGlobal(db, e, raw);
        if (global.status === 200 && global.corpo?.cobranca_id && !global.corpo.duplicado) {
          const c = await obter(global.corpo.cobranca_id);
          if (c.configuracao?.faturamento?.emissao === "automatica" && externoHabilitado()) {
            try { await bloqueado(c.id, (atual) => emitir(atual, "Automático")); } catch { /* erro registrado */ }
          }
          await notaAutomatica(c.id);
          await entregarSemFalhar();
        }
        return global;
      }
      if (["recarga.solicitada", "fechamento.criado", "consumo.resumo", "configuracao.consultar"].includes(String(e.tipo))) {
        return { status: 410, corpo: { message: "A integração por cliente foi encerrada. Envie o consumo mensal agregado com contrato 2." } };
      }
      validarEventoPortal(e);
      const hash = createHash("sha256").update(raw).digest("hex");

      // A modalidade e o meio devem corresponder à configuração enviada pelo ERP.
      if (e.tipo !== "consumo.resumo") {
        const cfg = ok(await db.from("erp_cliente_portal").select("corpo")
          .eq("cliente_id", e.erp_cliente_id).eq("versao", e.versao_configuracao).maybeSingle());
        exigir(cfg, "Versão da configuração não encontrada.");
        const f = JSON.parse(cfg.corpo).faturamento;
        const modalidade = e.tipo === "recarga.solicitada" ? "pre_pago" : e.modalidade;
        // Um fechamento pode cobrar consumo pós-pago anterior mesmo após a mudança para pré-pago.
        const saldoAnterior = e.tipo === "fechamento.criado" && f.modalidade === "pre_pago" && modalidade === "pos_pago";
        exigir((f.modalidade === modalidade || saldoAnterior) && f.meio === e.meio, "A cobrança não corresponde à configuração do cliente.");
      } else {
        // Guarda somente dados financeiros, sem informações dos cadastros consultados.
        e = {
          evento_id: e.evento_id, tipo: e.tipo, erp_cliente_id: e.erp_cliente_id, mes: e.mes,
          quantidade: e.quantidade, consumido_centavos: e.consumido_centavos,
          consumido_pre_pago_centavos: e.consumido_pre_pago_centavos ?? 0,
          estornado_centavos: e.estornado_centavos,
          custos: e.custos.map((c: Row) => ({ fornecedor: c.fornecedor, quantidade: c.quantidade, custo_centavos: c.custo_centavos })),
          carteira: {
            saldo_pre_pago_centavos: Number(e.carteira.saldo_pre_pago_centavos) || 0,
            reservado_centavos: Number(e.carteira.reservado_centavos) || 0,
            pospago_usado_centavos: Number(e.carteira.pospago_usado_centavos) || 0,
            bloqueado: e.carteira.bloqueado === true,
          },
        };
      }
      const r = ok(await db.rpc("erp_portal_receber", { p_evento: e, p_hash: hash }));
      const recebido = e as Row;
      if (recebido.tipo === "consumo.resumo" && !r.duplicado && externoHabilitado()
          && recebido.mes < hojeBrasil().slice(0, 7) && Number(recebido.consumido_pre_pago_centavos) > 0) {
        const configs: Row[] = ok(await db.from("erp_cliente_portal").select("corpo")
          .eq("cliente_id", recebido.erp_cliente_id).order("versao", { ascending: false }).limit(100));
        const atual = configs.map((x) => JSON.parse(x.corpo)).find((x) => Date.parse(x.vigente_desde) <= Date.now());
        if (atual?.faturamento?.nfse === "consumo") {
          const fiscal = await db.rpc("erp_portal_criar_fiscal", {
            p_cliente: recebido.erp_cliente_id, p_mes: recebido.mes, p_autor: "Automático",
          });
          if (!fiscal.error && fiscal.data?.id) {
            await notaAutomatica(fiscal.data.id);
            await entregarSemFalhar();
          }
        }
      }
      if (r.cobranca_id && !r.duplicado) {
        const c = await obter(r.cobranca_id);
        if (c.configuracao?.faturamento?.emissao === "automatica" && externoHabilitado()) {
          try { await bloqueado(c.id, (atual) => emitir(atual, "Automático")); } catch { /* erro registrado */ }
        }
        await notaAutomatica(c.id);
        await entregarSemFalhar();
      }
      return { status: 200, corpo: r };
    } catch (e) {
      return respostaErro(e);
    }
  }

  /** Retorna false quando o aviso pertence a outro título do ERP. */
  async function avisoCora(faturaId: string): Promise<boolean> {
    const b = await db.from("erp_boletos").select("conta_receber_id").eq("cora_invoice_id", faturaId).maybeSingle();
    if (b.error || !b.data) return false;
    const c = await db.from("erp_portal_cobrancas").select("id").eq("titulo_id", b.data.conta_receber_id).maybeSingle();
    if (c.error || !c.data) return false;
    if (!externoHabilitado()) return true;
    await bloqueado(c.data.id, verificarBanco);
    await notaAutomatica(c.data.id);
    await entregarSemFalhar();
    return true;
  }

  async function conciliarGlobal(mes: string, autor: string): Promise<Row> {
    const versoes = await lerVersoesGlobais(db);
    const fim = Date.parse(`${fimDoMes(mes)}T23:59:59.999-03:00`);
    const v = versaoVigente(versoes, fim) ?? versaoVigente(versoes);
    const resumo = bancoGlobal(await db.from("erp_portal_global_meses").select("*").eq("mes", mes).maybeSingle());
    const clienteId: string | null = resumo?.cliente_id ?? v?.configuracao.pagador.erp_cliente_id ?? null;
    exigir(clienteId, "Escolha a Acesys nos parâmetros globais.");
    const consultar = async () => {
      const r = await enviarAoPortal(JSON.stringify({
        evento_id: randomUUID(), tipo: "conciliacao.consultar", contrato: 2, erp_cliente_id: clienteId, mes,
      }));
      exigir(r.status === "ok" && r.contrato === 2 && Array.isArray(r.cobrancas) && Array.isArray(r.itens),
        "O portal retornou uma conciliação inválida.", 502);
      validarItensConsumo(r.itens);
      return r;
    };
    await consultar();
    const todas: Row[] = bancoGlobal(await db.from("erp_portal_cobrancas").select("*").eq("contrato", 2).eq("dados->>mes", mes));
    const errosBanco: string[] = [];
    if (externoHabilitado()) {
      for (const c of todas.filter((x) => x.status === "emitida")) {
        try { await bloqueado(c.id, verificarBanco); } catch (e) { errosBanco.push(`${c.descricao}: ${mensagem(e)}`); }
      }
    }
    await entregarSemFalhar();
    const portal = await consultar();
    const erp: Row[] = bancoGlobal(await db.from("erp_portal_cobrancas").select("*").eq("contrato", 2).eq("dados->>mes", mes));
    const divergencias: { referencia: string; mensagem: string }[] = [];
    const mapa = new Map<string, Row>();
    for (const p of portal.cobrancas as unknown[]) {
      exigir(obj(p) && typeof p.referencia === "string", "Cobrança inválida na conciliação.", 502);
      mapa.set(p.referencia, p);
    }
    for (const c of erp) {
      const p = mapa.get(c.referencia);
      if (!p) {
        // Uma cobrança cancelada antes de ser emitida não chega a ser enviada ao portal como emitida.
        if (c.status === "aguardando_aprovacao" || c.status === "cancelada") {
          if (c.divergencia) divergencias.push({ referencia: c.referencia, mensagem: c.divergencia });
          continue;
        }
        divergencias.push({ referencia: c.referencia, mensagem: "Cobrança existe no ERP e não foi encontrada no portal neste mês." });
        continue;
      }
      mapa.delete(c.referencia);
      const esperado = c.status === "aguardando_aprovacao" ? ["solicitada"] : [c.status];
      if (valorLiquidoCobranca(c) !== Number(p.valor_centavos)) {
        divergencias.push({ referencia: c.referencia, mensagem: "Valores diferentes entre ERP e portal." });
      } else if (!esperado.includes(p.status)) {
        divergencias.push({ referencia: c.referencia, mensagem: `Situação no ERP: ${c.status}; no portal: ${p.status}.` });
      }
      if (c.divergencia) divergencias.push({ referencia: c.referencia, mensagem: c.divergencia });
    }
    for (const p of mapa.values()) {
      divergencias.push({ referencia: String(p.referencia), mensagem: "Cobrança existe no portal e não chegou ao ERP." });
    }
    const normalizar = (itens: Row[]) => {
      const m = new Map<string, Row>();
      for (const i of itens) m.set(`${i.produto}|${i.versao_configuracao}|${i.fornecedor}`, i);
      return m;
    };
    const a = normalizar(resumo?.dados?.itens ?? []);
    const b = normalizar(portal.itens);
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(k), y = b.get(k);
      if (!x || !y || ["quantidade", "franquia", "quantidade_estornada"].some((campo) => Number(x[campo]) !== Number(y[campo]))
        || (x.custo_centavos !== undefined && y.custo_centavos !== undefined && Number(x.custo_centavos) !== Number(y.custo_centavos))) {
        divergencias.push({ referencia: k.split("|")[0], mensagem: "Consumo diferente entre o resumo do ERP e o portal." });
      }
    }
    bancoGlobal(await db.from("erp_portal_auditoria").insert({
      cliente_id: clienteId, acao: "conciliacao", autor, dados: { mes, contrato: 2, divergencias: divergencias.length },
    }));
    return { mes, carteira: null, consultas: [], divergencias, errosBanco };
  }

  async function listar(clienteId: string, mes: string, global = false): Promise<Row> {
    let qCobrancas = db.from("erp_portal_cobrancas").select("*");
    let qSaida = db.from("erp_portal_saida").select("id,evento_id,status,erro,tentativas,criado_em");
    let qAuditoria = db.from("erp_portal_auditoria").select("*");
    if (global) {
      qCobrancas = qCobrancas.eq("contrato", 2);
      qAuditoria = qAuditoria.or(`cliente_id.is.null,cliente_id.eq.${clienteId}`);
      qSaida = qSaida.eq("cliente_id", clienteId);
    } else {
      qCobrancas = qCobrancas.eq("cliente_id", clienteId);
      qSaida = qSaida.eq("cliente_id", clienteId);
      qAuditoria = qAuditoria.eq("cliente_id", clienteId);
    }
    const [cobrancas, resumos, saida, precos, auditoria, faturas, centros] = await Promise.all([
      qCobrancas.order("criado_em", { ascending: false }).limit(200),
      global
        ? db.from("erp_portal_global_meses").select("*").eq("mes", mes).maybeSingle()
        : db.from("erp_portal_resumos").select("*").eq("cliente_id", clienteId).eq("mes", mes).maybeSingle(),
      qSaida.eq("status", "pendente").order("id").limit(100),
      db.from("erp_portal_precos").select("*").order("produto"),
      qAuditoria.order("id", { ascending: false }).limit(50),
      db.from("erp_portal_faturas_fornecedor").select("*").eq("mes", mes).order("criado_em"),
      db.from("erp_centros_custo").select("id,nome,ativo").order("nome"),
    ]);
    const lista: Row[] = ok(cobrancas);
    const titulos = lista.map((c) => c.titulo_id).filter(Boolean);
    const boletos: Row[] = titulos.length ? ok(await db.from("erp_boletos").select("conta_receber_id,status,pix_emv,linha_digitavel").in("conta_receber_id", titulos)) : [];
    const fs: Row[] = ok(faturas);
    const rateios: Row[] = fs.length ? ok(await db.from("erp_portal_rateios").select("*").in("fatura_id", fs.map((f) => f.id))) : [];
    let comprovantes: Row[] = [];
    let notas: Row[] = [];
    if (lista.some((c) => Number(c.contrato) === 2)) {
      const ids = lista.filter((c) => Number(c.contrato) === 2).map((c) => c.id);
      comprovantes = bancoGlobal(await db.from("erp_portal_global_comprovantes").select("*").in("cobranca_id", ids));
      const ts = lista.filter((c) => Number(c.contrato) === 2 && c.titulo_id).map((c) => c.titulo_id);
      if (ts.length) notas = bancoGlobal(await db.from("erp_portal_global_notas").select("conta_receber_id,numero,chave,dados,criado_em").in("conta_receber_id", ts));
    }
    const resumo = ok(resumos);
    return {
      cobrancas: lista.map((c) => ({
        ...c,
        configuracao: undefined,
        boleto: boletos.find((b) => b.conta_receber_id === c.titulo_id) ?? null,
        comprovantes: comprovantes.filter((x) => x.cobranca_id === c.id),
        nota_fiscal: notas.filter((x) => x.conta_receber_id === c.titulo_id).at(-1) ?? null,
      })),
      resumo: global ? (resumo ? { ...resumo.dados, calculo: resumo.calculo, cobranca_id: resumo.cobranca_id } : null) : resumo?.dados ?? null,
      pendentes: ok(saida),
      precos: ok(precos),
      auditoria: ok(auditoria),
      faturas: fs.map((f) => ({
        ...f,
        cliente_centavos: Number(rateios.find((r) => r.fatura_id === f.id && r.cliente_id === clienteId)?.valor_centavos ?? 0),
      })),
      centros: ok(centros),
      emissaoHabilitada: externoHabilitado(),
    };
  }

  async function autenticar(publico: Db, token: string): Promise<string> {
    exigir(token, "Entre de novo.", 401);
    const { data, error } = await publico.auth.getUser(token);
    exigir(!error && data.user, "Sessão inválida.", 401);
    const papeis: Row[] = ok(await db.from("user_roles").select("role").eq("user_id", data.user!.id));
    exigir(podeConfigurarPortal(papeis.map((p) => String(p.role))), "Somente administradores e o perfil financeiro podem acessar as cobranças do portal.", 403);
    return data.user!.email || data.user!.id;
  }

  async function tratar(publico: Db, token: string, metodo: string, clienteId: string, url: URL, lerCorpo: () => Promise<unknown>): Promise<Resultado> {
    try {
      const autor = await autenticar(publico, token);
      const global = clienteId === "global";
      if (global) {
        const versoes = await lerVersoesGlobais(db);
        clienteId = versaoVigente(versoes)?.configuracao.pagador.erp_cliente_id
          ?? [...versoes].reverse().find((v) => v.configuracao.pagador.erp_cliente_id)?.configuracao.pagador.erp_cliente_id
          ?? "00000000-0000-0000-0000-000000000000";
      }
      exigir(idValido(clienteId), "Cliente inválido.");
      clienteId = clienteId.toLowerCase();
      let d: Row = {};
      if (metodo === "POST") {
        try {
          const b = await lerCorpo();
          exigir(objeto(b), "Dados inválidos.");
          d = b as Row;
        } catch { throw new Erro(400, "Dados inválidos."); }
      } else {
        exigir(metodo === "GET", "Método não permitido.", 405);
      }
      const mes = d.mes ?? url.searchParams.get("mes") ?? hojeBrasil().slice(0, 7);
      exigir(mesValido(mes), "Mês inválido.");
      if (metodo === "GET") return { status: 200, corpo: await listar(clienteId, mes, global) };

      let extra: Row = {};
      const motivo = () => {
        exigir(texto(d.motivo, 255) && d.motivo.trim().length >= 5, "Informe o motivo com pelo menos 5 caracteres.");
        return d.motivo.trim();
      };
      const daCobranca = <T>(fn: (c: Row) => Promise<T>) => bloqueado(d.id, async (c) => {
        exigir(global ? Number(c.contrato) === 2 : c.cliente_id === clienteId, "Cobrança não encontrada.", 404);
        return fn(c);
      });

      switch (d.acao) {
        case "emitir":
          await daCobranca((c) => emitir(c, autor));
          break;
        case "verificar":
          await daCobranca(async (c) => {
            exigir(externoHabilitado(), "A consulta à Cora está desativada no servidor (PORTAL_COBRANCA_HABILITADA).", 409);
            await verificarBanco(c);
          });
          await notaAutomatica(d.id);
          break;
        case "baixa_manual":
          await daCobranca(async (c) => {
            exigir(texto(d.comprovante, 200), "Informe a referência do comprovante.");
            if (Number(c.contrato) === 2) {
              const cbs = d.split_cbs_centavos ?? 0;
              const ibs = d.split_ibs_centavos ?? 0;
              exigir(centavos(cbs) && centavos(ibs), "Valores de split payment inválidos.");
              const novo = cbs + ibs > 0;
              const esperado = novo ? valorLiquidoCobranca(c) - cbs - ibs : valorEsperado(c);
              exigir(d.valor_centavos === esperado, "O valor recebido deve ser igual ao valor líquido da cobrança, descontado o split payment comprovado.");
              await transicao(c.id, "baixa_manual", {
                comprovante: d.comprovante, split_cbs_centavos: cbs, split_ibs_centavos: ibs,
                split_tipo: d.split_tipo === "recolhimento_direto" ? "recolhimento_direto" : "split_payment",
              }, autor);
            } else {
              exigir(d.valor_centavos === Number(c.valor_centavos), "O valor recebido deve ser igual ao valor da cobrança.");
              await transicao(c.id, "baixa_manual", { comprovante: d.comprovante }, autor);
            }
          });
          await notaAutomatica(d.id);
          break;
        case "split":
          await daCobranca(async (c) => {
            exigir(Number(c.contrato) === 2, "Split payment disponível somente para a fatura mensal da Acesys.");
            exigir(centavos(d.split_cbs_centavos) && centavos(d.split_ibs_centavos), "Valores de split payment inválidos.");
            exigir(texto(d.comprovante, 200), "Informe a referência do comprovante.");
            bancoGlobal(await db.rpc("erp_portal_global_split", {
              p_id: c.id, p_cbs: d.split_cbs_centavos, p_ibs: d.split_ibs_centavos,
              p_comprovante: d.comprovante, p_autor: autor,
              p_tipo: d.split_tipo === "recolhimento_direto" ? "recolhimento_direto" : "split_payment",
            }));
          });
          await notaAutomatica(d.id);
          break;
        case "comprovante_retencao":
          await daCobranca(async (c) => {
            exigir(Number(c.contrato) === 2, "Comprovante disponível somente para a fatura mensal da Acesys.");
            exigir(["irrf", "csll", "pis", "cofins", "iss", "inss"].includes(d.tributo), "Tributo inválido.");
            const valor = Number(c.dados?.fiscal?.retencoes?.[d.tributo] ?? 0);
            exigir(valor > 0, "Esta cobrança não possui retenção desse tributo.");
            exigir(texto(d.comprovante, 200), "Informe a referência do comprovante.");
            bancoGlobal(await db.from("erp_portal_global_comprovantes").insert({
              cobranca_id: c.id, tipo: "retencao", tributo: d.tributo, valor_centavos: valor,
              comprovante: d.comprovante, autor,
            }));
          });
          break;
        case "cancelar_banco":
          await daCobranca(async (c) => {
            exigir(["aguardando_aprovacao", "emitida"].includes(c.status), "Esta cobrança não está em aberto.", 409);
            exigir(externoHabilitado(), "A integração bancária está desativada no servidor.", 409);
            await verificarBanco(c);
            const atual = await obter(c.id);
            exigir(atual.status !== "paga", "A cobrança já foi paga.", 409);
            exigir(!atual.divergencia, "Resolva a divergência de pagamento antes de continuar.", 409);
            const r = await servicos.cancelar(db, c.titulo_id);
            if (r.erro) throw new DomainError(r.erro);
            ok(await db.from("erp_portal_cobrancas").update({
              erro: "Cobrança bancária cancelada. Registre o pagamento manual ou cancele a cobrança.",
            }).eq("id", c.id));
            ok(await db.from("erp_portal_auditoria").insert({
              cliente_id: clienteId, cobranca_id: c.id, acao: "banco.cancelado", autor, dados: {},
            }));
          });
          break;
        case "cancelar": {
          const m = motivo();
          await daCobranca(async (c) => {
            exigir(["aguardando_aprovacao", "emitida"].includes(c.status), "Somente cobranças não pagas podem ser canceladas.", 409);
            const notas: Row[] = ok(await db.from("erp_nfse").select("id").eq("conta_receber_id", c.titulo_id).eq("status", "informada"));
            exigir(!notas.length, "Cancele a NFS-e antes de cancelar a cobrança.", 409);
            const b = await boletoDe(c);
            if (b && ["aberto", "atrasado"].includes(b.status)) {
              exigir(externoHabilitado(), "A integração bancária está desativada no servidor.", 409);
              await verificarBanco(c);
              const atual = await obter(c.id);
              exigir(atual.status !== "paga", "A cobrança já foi paga. Confira o pagamento antes de continuar.", 409);
              const r = await servicos.cancelar(db, c.titulo_id);
              if (r.erro) throw new DomainError(r.erro);
            }
            await transicao(c.id, "cancelar", { motivo: m }, autor);
          });
          break;
        }
        case "estornar": {
          const m = motivo();
          await daCobranca(async (c) => {
            exigir(c.tipo !== "consumo_fiscal", "Registro fiscal não possui pagamento.", 409);
            exigir(texto(d.comprovante, 200), "Informe a referência da devolução realizada no banco.");
            await transicao(c.id, "estornar", { motivo: m, comprovante: d.comprovante }, autor);
          });
          break;
        }
        case "nfse":
          await daCobranca((c) => emitirNota(c, autor));
          break;
        case "nfse_cancelar": {
          const m = motivo();
          await daCobranca(async (c) => {
            exigir(externoHabilitado(), "A integração fiscal está desativada no servidor.", 409);
            exigir(c.nfse_status === "emitida", "Esta cobrança não tem NFS-e emitida.", 409);
            exigir(m.length >= 15, "Informe a justificativa do cancelamento da NFS-e com pelo menos 15 caracteres.");
            const codigo = d.codigo_motivo ?? "1";
            exigir(codigo === "1" || codigo === "2", "Motivo do cancelamento da NFS-e inválido.");
            const cancelamento = await servicos.cancelarNfse(db, c.titulo_id, m, codigo) as Row | undefined;
            ok(await db.from("erp_portal_cobrancas").update({ nfse_status: "cancelada", atualizado_em: new Date().toISOString() }).eq("id", c.id));
            if (cancelamento?.aviso || cancelamento?.erroBoleto) {
              ok(await db.from("erp_portal_cobrancas").update({ erro: String(cancelamento.erroBoleto ?? cancelamento.aviso) }).eq("id", c.id));
            }
            ok(await db.from("erp_portal_auditoria").insert({ cliente_id: clienteId, cobranca_id: c.id, acao: "nfse.cancelada", autor, dados: { motivo: m } }));
          });
          break;
        }
        case "nfse_liberar": {
          const m = motivo();
          await daCobranca(async (c) => {
            exigir(c.nfse_status === "emitindo", "Esta NFS-e não está com emissão pendente.", 409);
            if (await registrarNotaExistente(c, autor)) return;
            ok(await db.from("erp_portal_cobrancas").update({ nfse_status: "erro" }).eq("id", c.id));
            ok(await db.from("erp_portal_auditoria").insert({
              cliente_id: clienteId, cobranca_id: c.id, acao: "nfse.liberada", autor, dados: { motivo: m },
            }));
          });
          break;
        }
        case "nfse_consumo":
          throw new Erro(410, "A NFS-e do consumo pré-pago pertence à integração anterior.");
        case "conciliar":
          extra = { conciliacao: await conciliarGlobal(mes, autor) };
          break;
        case "reenviar":
          break;
        case "estornar_consulta":
        case "regularizar":
          throw new Erro(410, "Os estornos das consultas dos clientes finais são feitos pela Acesys e informados no resumo mensal.");
        case "precos":
          throw new Erro(410, "Altere os preços em Parâmetros globais do portal de consultas.");
        case "fornecedor": {
          exigir(texto(d.fornecedor, 100) && texto(d.numero, 100) && centavos(d.valor_centavos, 1)
            && idValido(d.centro_custo) && diaValido(d.vencimento), "Informe fornecedor, número, valor, centro de custo e vencimento.");
          let fiscal: Row | undefined;
          const consultaGlobal = await db.from("erp_portal_global").select("versao").limit(1);
          if (consultaGlobal.error && !migracaoAusente(consultaGlobal.error)) bancoGlobal(consultaGlobal);
          if (!consultaGlobal.error) {
            const v = versaoVigente(await lerVersoesGlobais(db));
            if (v) fiscal = fiscalFornecedor(v.configuracao, d.fornecedor.trim(), mes, d.valor_centavos, d);
          }
          ok(await db.rpc("erp_portal_registrar_fornecedor", {
            p_dados: {
              fornecedor: d.fornecedor.trim(), numero: d.numero.trim(), mes, valor_centavos: d.valor_centavos,
              centro_custo: d.centro_custo, vencimento: d.vencimento, ...(fiscal ? { fiscal } : {}),
            },
            p_autor: autor,
          }));
          break;
        }
        default:
          throw new Erro(400, "Operação não reconhecida.");
      }
      await entregarSemFalhar();
      return { status: 200, corpo: { ...await listar(clienteId, mes, global), ...extra } };
    } catch (e) {
      return respostaErro(e);
    }
  }

  let ciclo = false;
  async function processar(): Promise<void> {
    if (ciclo) return;
    ciclo = true;
    try {
      await entregar();
      if (!externoHabilitado()) return;
      for (let inicio = 0; ; inicio += 100) {
        const abertas: Row[] = ok(await db.from("erp_portal_cobrancas").select("*")
          .in("status", ["aguardando_aprovacao", "emitida", "paga"])
          .order("id", { ascending: true }).range(inicio, inicio + 99));
        for (const c of abertas) {
          try {
            if (c.status === "aguardando_aprovacao" && c.configuracao?.faturamento?.emissao === "automatica") {
              await bloqueado(c.id, (atual) => emitir(atual, "Automático"));
            } else if (c.status === "emitida" && c.tipo !== "consumo_fiscal") {
              await bloqueado(c.id, verificarBanco);
            }
            await notaAutomatica(c.id);
          } catch {
            // A próxima execução tenta novamente; erros de emissão ficam na cobrança.
          }
        }
        if (abertas.length < 100) break;
      }
      await entregar();
    } finally {
      ciclo = false;
    }
  }

  return { receber, avisoCora, tratar, processar, entregar };
}

export type CobrancaPortalServico = ReturnType<typeof criarCobrancaPortal>;
