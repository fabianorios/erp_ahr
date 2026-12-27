import { createHash } from "node:crypto";
import { MENSAGEM_MIGRACAO_PORTAL } from "./portal-migracao.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DomainError } from "../src/services/erp/domain.ts";
import { idValido, objeto, podeConfigurarPortal } from "../src/services/erp/portal-consultas.ts";
import {
  aplicarSaldoCredor, arredondar, calcularFiscal, configuracaoGlobalInicial, custosDoConsumo,
  eventoConfiguracaoGlobal, fimDoMes, fiscalPadrao, hojeGlobal, linhasDoConsumo, periodoFiscal,
  validarConfiguracaoGlobal, validarItensConsumo, verificarNotaUnica, versaoVigente,
  type CalculoFiscal, type ClientePagador, type ConfiguracaoGlobal, type LinhaCalculo,
  type SaldoCredor, type VersaoGlobal,
} from "../src/services/erp/portal-global.ts";
import { assinarEventoPortal } from "./portal-consultas.ts";

type Row = Record<string, any>;
type Db = SupabaseClient;

export class ErroGlobal extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function bancoGlobal(r: { data?: any; error: { message: string; code?: string } | null }): any {
  if (!r.error) return r.data;
  const m = r.error.message ?? "";
  if (m.includes("PORTAL_SEM_PERMISSAO")) throw new ErroGlobal(403, "Somente administradores e o perfil financeiro podem configurar o portal de consultas.");
  if (m.includes("PORTAL_CONFLITO")) throw new ErroGlobal(409, "Outra pessoa alterou esta configuração. Recarregue os dados antes de salvar.");
  if (m.includes("PORTAL_CLIENTE_NAO_ENCONTRADO")) throw new ErroGlobal(404, "Cadastro da Acesys não encontrado.");
  if (m.includes("PORTAL_NAO_CLIENTE")) throw new ErroGlobal(400, "O pagador precisa estar cadastrado como cliente.");
  if (m.includes("PORTAL_EVENTO_CONFLITANTE")) throw new ErroGlobal(409, "Evento já recebido com outro conteúdo.");
  if (m.includes("PORTAL_RECALCULAR")) throw new ErroGlobal(503, "A configuração ou o saldo mudou durante o fechamento. Envie novamente.");
  const p = /PORTAL:\s*(.*)/.exec(m);
  if (p) throw new ErroGlobal(409, p[1]);
  if (m.includes("PORTAL_SEM_CENTRO")) throw new ErroGlobal(400, "Cadastre um centro de custo indireto ativo.");
  if (["42P01", "PGRST205", "PGRST202", "42883", "42703", "PGRST204"].includes(r.error.code ?? "")) {
    throw new ErroGlobal(503, MENSAGEM_MIGRACAO_PORTAL);
  }
  if (r.error.code === "23505") throw new ErroGlobal(409, "Este registro já existe.");
  console.error("Portal global: erro no banco", r.error.code ?? "", m.slice(0, 200));
  throw new ErroGlobal(503, "Não foi possível acessar os parâmetros globais do portal no banco.");
}

export type RegistroGlobal = VersaoGlobal & {
  alterado_por: string;
  criado_em: string;
  status: string;
  erro: string | null;
  enviado_em: string | null;
};

export function migracaoAusente(error: { code?: string } | null): boolean {
  return !!error && ["42P01", "PGRST205", "PGRST202", "42883", "42703", "PGRST204"].includes(error.code ?? "");
}

export async function lerVersoesGlobais(db: Db): Promise<RegistroGlobal[]> {
  const todas: RegistroGlobal[] = [];
  for (let inicio = 0; ; inicio += 500) {
    const data: Row[] = bancoGlobal(await db.from("erp_portal_global").select("*").order("versao", { ascending: true }).range(inicio, inicio + 499)) ?? [];
    for (const r of data) {
      todas.push({
        versao: Number(r.versao), configuracao: r.configuracao, evento: JSON.parse(r.corpo),
        alterado_por: r.alterado_por_nome || r.alterado_por, criado_em: r.criado_em,
        status: r.status, erro: r.erro, enviado_em: r.enviado_em,
      });
    }
    if (data.length < 500) return todas;
  }
}

const envios = new Map<number, Promise<void>>();

export function enviarGlobal(db: Db, versao: number): Promise<void> {
  const existente = envios.get(versao);
  if (existente) return existente;
  const p = (async () => {
    const r = bancoGlobal(await db.from("erp_portal_global").select("*").eq("versao", versao).maybeSingle());
    if (!r || r.status !== "pendente") return;
    if (!r.cliente_id) {
      bancoGlobal(await db.from("erp_portal_global").update({ status: "local", erro: null }).eq("versao", versao).eq("status", "pendente"));
      return;
    }
    const alteracao: Row = { ultima_tentativa_em: new Date().toISOString() };
    try {
      const base = process.env.PORTAL_CONSULTAS_URL?.trim();
      const segredo = process.env.PORTAL_ERP_SECRET;
      if (!base || !segredo || segredo.length < 32) throw new DomainError("A integração com o portal não está configurada no servidor do ERP.");
      const url = new URL(base);
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.search || url.hash) {
        throw new DomainError("O endereço do portal deve usar HTTPS ou HTTP local.");
      }
      const timestamp = new Date().toISOString();
      const resposta = await fetch(`${base.replace(/\/+$/, "")}/api/v1/interno/erp/eventos`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Integracao-Timestamp": timestamp,
          "X-Integracao-Assinatura": assinarEventoPortal(segredo, timestamp, r.corpo),
        },
        body: r.corpo, redirect: "error", signal: AbortSignal.timeout(8000),
      });
      const corpo: unknown = await resposta.json().catch(() => null);
      if (!resposta.ok) {
        throw new DomainError(objeto(corpo) && objeto(corpo.erro) && typeof corpo.erro.mensagem === "string"
          ? corpo.erro.mensagem.slice(0, 300) : `O portal respondeu com HTTP ${resposta.status}.`);
      }
      if (!objeto(corpo) || corpo.versao !== versao || (corpo.status !== "aplicado" && corpo.status !== "agendado")) {
        throw new DomainError("O portal retornou uma resposta inesperada.");
      }
      alteracao.status = corpo.status;
      alteracao.erro = null;
      alteracao.enviado_em = new Date().toISOString();
    } catch (e) {
      alteracao.erro = e instanceof DomainError ? e.message : "Não foi possível enviar a configuração ao portal. O ERP tentará novamente.";
    }
    bancoGlobal(await db.from("erp_portal_global").update(alteracao).eq("versao", versao).eq("status", "pendente"));
  })().finally(() => envios.delete(versao));
  envios.set(versao, p);
  return p;
}

export async function reenviarGlobais(db: Db): Promise<void> {
  const r = await db.from("erp_portal_global").select("versao").eq("status", "pendente").order("versao").limit(50);
  if (migracaoAusente(r.error)) return;
  for (const l of (bancoGlobal(r) ?? []) as Row[]) await enviarGlobal(db, Number(l.versao));
}

function respostaErro(e: unknown) {
  if (e instanceof ErroGlobal) return { status: e.status, corpo: { message: e.message } };
  if (e instanceof DomainError) return { status: 400, corpo: { message: e.message } };
  console.error("Portal global: erro inesperado", e instanceof Error ? e.message : "");
  return { status: 500, corpo: { message: "Não foi possível concluir a operação do portal." } };
}

async function lerTela(db: Db) {
  const [versoes, clientes, centros, legado, precos, meses] = await Promise.all([
    lerVersoesGlobais(db),
    db.from("clients").select("id,name,document,email,cliente,cidade,uf,cep").order("name").limit(2000),
    db.from("erp_centros_custo").select("id,nome,ativo").order("nome"),
    db.from("erp_cliente_portal").select("cliente_id,versao,corpo,criado_em,status").order("criado_em", { ascending: false }).limit(500),
    db.from("erp_portal_precos").select("*").order("produto"),
    db.from("erp_portal_global_meses").select("mes,cliente_id,revisao,fechado,cobranca_id,atualizado_em").order("mes", { ascending: false }).limit(120),
  ]);
  const pessoas: Row[] = bancoGlobal(clientes) ?? [];
  return {
    inicial: configuracaoGlobalInicial(),
    historico: [...versoes].reverse(),
    vigente: versaoVigente(versoes)?.versao ?? null,
    clientes: pessoas.map((c) => ({
      id: String(c.id), nome: String(c.name), documento: c.document ?? null, email: c.email ?? null,
      cliente: c.cliente === true, cidade: c.cidade ?? null, uf: c.uf ?? null,
    })),
    centros: bancoGlobal(centros) ?? [],
    legado: ((bancoGlobal(legado) ?? []) as Row[]).map((l) => ({
      cliente_id: l.cliente_id,
      cliente: pessoas.find((c) => c.id === l.cliente_id)?.name ?? l.cliente_id,
      versao: Number(l.versao), criado_em: l.criado_em, evento: JSON.parse(l.corpo),
    })),
    precos_anteriores: bancoGlobal(precos) ?? [],
    meses: bancoGlobal(meses) ?? [],
  };
}

export async function tratarPortalGlobal(publico: Db, db: Db, token: string, metodo: string, lerCorpo: () => Promise<unknown>) {
  try {
    if (!token) throw new ErroGlobal(401, "Entre de novo.");
    const { data: usuario, error } = await publico.auth.getUser(token);
    if (error || !usuario.user) throw new ErroGlobal(401, "Sessão inválida.");
    const papeis = bancoGlobal(await db.from("user_roles").select("role").eq("user_id", usuario.user.id)) as Row[];
    if (!podeConfigurarPortal(papeis.map((p) => String(p.role)))) {
      throw new ErroGlobal(403, "Somente administradores e o perfil financeiro podem configurar o portal de consultas.");
    }
    if (metodo === "GET") return { status: 200, corpo: await lerTela(db) };
    if (metodo !== "POST") throw new ErroGlobal(405, "Método não permitido.");
    let b: unknown;
    try { b = await lerCorpo(); } catch { throw new ErroGlobal(400, "Dados inválidos."); }
    if (!objeto(b)) throw new ErroGlobal(400, "Dados inválidos.");
    const autor = usuario.user.email || usuario.user.id;

    if (b.acao === "salvar") {
      if (typeof b.versao !== "number" || !Number.isSafeInteger(b.versao) || b.versao < 0) throw new ErroGlobal(400, "Versão inválida.");
      const c = validarConfiguracaoGlobal(b.configuracao);
      let cliente: ClientePagador | null = null;
      if (c.pagador.erp_cliente_id) {
        cliente = bancoGlobal(await db.from("clients").select("id,name,document,email").eq("id", c.pagador.erp_cliente_id).maybeSingle());
        if (!cliente) throw new ErroGlobal(404, "Cadastro da Acesys não encontrado.");
        if (c.ativo && String(cliente.document ?? "").replace(/\D/g, "").length !== 14) {
          throw new ErroGlobal(400, "Complete o CNPJ no cadastro da Acesys antes de ativar o portal.");
        }
      }
      if (c.faturamento.centro_custo) {
        const centro = bancoGlobal(await db.from("erp_centros_custo").select("id,ativo").eq("id", c.faturamento.centro_custo).maybeSingle());
        if (!centro?.ativo) throw new ErroGlobal(400, "Escolha um centro de custo ativo.");
      }
      if (!c.faturamento.contato_cobranca && cliente?.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cliente.email)) {
        c.faturamento.contato_cobranca = cliente.email;
      }
      const evento = eventoConfiguracaoGlobal(c, cliente);
      evento.vigencias_fiscais = c.periodos_fiscais.map((p) => ({
        inicio: p.inicio, regime_ahr: p.regime_ahr, regime_acesys: p.regime_acesys,
        cbs_efetivo: p.cbs_efetivo, cbs_percentual: p.cbs_percentual, ibs_percentual: p.ibs_percentual,
      }));
      const salvo = bancoGlobal(await db.rpc("erp_portal_global_salvar", {
        p_versao_esperada: b.versao, p_config: c, p_evento: evento, p_usuario: usuario.user.id, p_nome: autor,
      }));
      const registro = Array.isArray(salvo) ? salvo[0] : salvo;
      if (!registro) throw new ErroGlobal(500, "Não foi possível gravar os parâmetros globais.");
      try { await reenviarGlobais(db); } catch { console.error("Portal global: envio pendente."); }
    } else if (b.acao === "reenviar") {
      await reenviarGlobais(db);
    } else if (b.acao === "liberar_mes") {
      if (typeof b.mes !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(b.mes)) throw new ErroGlobal(400, "Mês inválido.");
      if (typeof b.motivo !== "string" || b.motivo.trim().length < 5 || b.motivo.length > 255) throw new ErroGlobal(400, "Informe o motivo com pelo menos 5 caracteres.");
      bancoGlobal(await db.rpc("erp_portal_global_liberar", { p_mes: b.mes, p_autor: autor, p_motivo: b.motivo.trim() }));
    } else {
      throw new ErroGlobal(400, "Operação não reconhecida.");
    }
    return { status: 200, corpo: await lerTela(db) };
  } catch (e) {
    return respostaErro(e);
  }
}

export function calcularMesGlobal(
  itensBrutos: unknown, versoes: VersaoGlobal[], mes: string,
  configMes: ConfiguracaoGlobal, configFiscal: ConfiguracaoGlobal, anteriores: SaldoCredor[],
) {
  const itens = validarItensConsumo(itensBrutos);
  const originais = linhasDoConsumo(itens, versoes, mes);
  const custos = custosDoConsumo(itens, versoes);
  const linhas = [...originais];
  const vendas = arredondar(originais.reduce((s, l) => s + l.vendas_centavos, 0));
  if (configMes.faturamento.mensalidade_centavos > 0) {
    const modelo = configMes.produtos.find((p) => p.ativo)?.fiscal ?? configMes.produtos[0]?.fiscal ?? fiscalPadrao("mensalidade");
    const valor = configMes.faturamento.mensalidade_centavos;
    linhas.push({
      produto: "mensalidade", nome: "Mensalidade", versao_configuracao: null, fornecedor: null,
      quantidade: 1, franquia: 0, quantidade_estornada: 0, vendas_centavos: valor,
      participacao_acesys_centavos: 0, valor_ahr_centavos: valor, custo_centavos: 0, fiscal: modelo,
    });
  }
  const ajuste = aplicarSaldoCredor(linhas, anteriores);
  const data = fimDoMes(mes);
  const fiscal: CalculoFiscal = calcularFiscal(configFiscal, data, ajuste.linhas, custos);
  const total = (fn: (l: LinhaCalculo) => number) => arredondar(linhas.reduce((s, l) => s + fn(l), 0));
  return {
    vendas_centavos: vendas,
    participacao_acesys_centavos: total((l) => l.participacao_acesys_centavos),
    linhas: ajuste.linhas,
    linhas_originais: linhas,
    custos,
    fiscal,
    saldo_anterior_centavos: ajuste.saldo_anterior,
    saldo_seguinte: ajuste.saldo_seguinte,
    saldo_seguinte_centavos: ajuste.saldo_seguinte.reduce((s, x) => s + x.valor_ahr_centavos, 0),
  };
}

/** Eventos autenticados do contrato 2. */
export async function receberGlobal(db: Db, e: Row, raw: string): Promise<{ status: number; corpo: any }> {
  try {
    if (typeof e.evento_id !== "string" || !e.evento_id.trim() || e.evento_id.length > 120) throw new ErroGlobal(400, "Identificador do evento inválido.");
    if (e.contrato !== 2) {
      if (e.contrato === undefined) throw new ErroGlobal(410, "A integração por cliente foi encerrada. Envie o consumo mensal agregado com contrato 2.");
      throw new ErroGlobal(400, "Versão do contrato não suportada.");
    }
    if (e.tipo === "configuracao.consultar") {
      if (Object.keys(e).some((k) => !["evento_id", "tipo", "contrato"].includes(k))) throw new ErroGlobal(400, "Evento contém campo não permitido.");
      const versoes = await lerVersoesGlobais(db);
      const agora = Date.now();
      const vigente = versaoVigente(versoes, agora);
      return {
        status: 200,
        corpo: {
          ok: true,
          configuracao: vigente?.configuracao.pagador.erp_cliente_id ? vigente.evento : null,
          agendadas: versoes.filter((v) => v.configuracao.pagador.erp_cliente_id && Date.parse(v.configuracao.vigente_desde!) > agora).map((v) => v.evento),
        },
      };
    }
    if (e.tipo !== "consumo.resumo") {
      if (["recarga.solicitada", "fechamento.criado"].includes(String(e.tipo))) {
        throw new ErroGlobal(410, "A integração por cliente foi encerrada. Envie o consumo mensal agregado com contrato 2.");
      }
      throw new ErroGlobal(400, "Tipo de evento não suportado.");
    }
    const campos = ["evento_id", "tipo", "contrato", "erp_cliente_id", "mes", "revisao", "fechado", "itens"];
    if (Object.keys(e).some((k) => !campos.includes(k))) throw new ErroGlobal(400, "Evento contém campo não permitido. Envie somente totais agregados.");
    if (!idValido(e.erp_cliente_id)) throw new ErroGlobal(400, "Pagador inválido.");
    if (typeof e.mes !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(e.mes)) throw new ErroGlobal(400, "Mês inválido.");
    if (!Number.isSafeInteger(e.revisao) || e.revisao < 1) throw new ErroGlobal(400, "Revisão inválida.");
    if (typeof e.fechado !== "boolean") throw new ErroGlobal(400, "Informe se o mês está fechado.");
    const itens = validarItensConsumo(e.itens);
    const mes: string = e.mes;
    const cliente = e.erp_cliente_id.toLowerCase();
    const hash = createHash("sha256").update(raw).digest("hex");

    const anteriorEvento = bancoGlobal(await db.from("erp_portal_recebidos").select("hash,resposta").eq("evento_id", e.evento_id).maybeSingle());
    if (anteriorEvento) {
      if (anteriorEvento.hash !== hash) throw new ErroGlobal(409, "Evento já recebido com outro conteúdo.");
      return { status: 200, corpo: { ...anteriorEvento.resposta, duplicado: true } };
    }

    const versoes = await lerVersoesGlobais(db);
    const fim = Date.parse(`${fimDoMes(mes)}T23:59:59.999-03:00`);
    const doMes = versaoVigente(versoes, fim);
    if (!doMes || doMes.configuracao.pagador.erp_cliente_id !== cliente) {
      throw new ErroGlobal(403, "O pagador informado não é a Acesys cadastrada nos parâmetros globais.");
    }
    const hoje = hojeGlobal();
    if (mes > hoje.slice(0, 7)) throw new ErroGlobal(400, "Não é possível informar consumo de um mês futuro.");
    if (e.fechado && mes >= hoje.slice(0, 7)) throw new ErroGlobal(409, "O fechamento só pode ocorrer depois do encerramento do mês.");

    const atual = versaoVigente(versoes) ?? doMes;
    const configFiscal = atual.configuracao;
    const periodo = periodoFiscal(configFiscal, fimDoMes(mes));
    if (e.fechado && (!periodo.regime_ahr || !periodo.regime_acesys || !periodo.confirmado)) {
      throw new ErroGlobal(409, `Confirme as regras fiscais de "${periodo.nome}" nos parâmetros globais antes de fechar o mês.`);
    }
    const anterior = bancoGlobal(await db.from("erp_portal_global_meses").select("*")
      .lt("mes", mes).eq("fechado", true).order("mes", { ascending: false }).limit(1).maybeSingle());
    const saldo: SaldoCredor[] = anterior?.saldo_seguinte ?? [];

    let calculo: Row;
    try {
      calculo = calcularMesGlobal(itens, versoes, mes, doMes.configuracao, configFiscal, saldo);
    } catch (erro) {
      if (e.fechado || !(erro instanceof DomainError) || periodo.regime_ahr) throw erro;
      // Um resumo parcial pode chegar antes da definição fiscal; ele não gera cobrança.
      const linhas = linhasDoConsumo(itens, versoes, mes);
      calculo = {
        vendas_centavos: linhas.reduce((s, l) => s + l.vendas_centavos, 0),
        participacao_acesys_centavos: linhas.reduce((s, l) => s + l.participacao_acesys_centavos, 0),
        linhas, linhas_originais: linhas, custos: custosDoConsumo(itens, versoes),
        fiscal: { valor_bruto_centavos: 0, valor_liquido_centavos: 0, retencoes_centavos: 0, indisponivel: erro.message },
        saldo_seguinte: [],
      };
    }
    if (e.fechado) {
      verificarNotaUnica((calculo.linhas as LinhaCalculo[]).filter((l) => l.valor_ahr_centavos > 0).map((l) => l.fiscal));
      const bruto = Number(calculo.fiscal.valor_bruto_centavos);
      if (!Number.isSafeInteger(bruto) || bruto > 100_000_000_000) throw new ErroGlobal(400, "Valor do fechamento fora do limite.");
    }
    // A cobrança guarda as regras fiscais efetivamente usadas e os dados de faturamento do mês.
    const configuracao: ConfiguracaoGlobal = {
      ...configFiscal,
      pagador: doMes.configuracao.pagador,
      faturamento: doMes.configuracao.faturamento,
    };
    const resposta = bancoGlobal(await db.rpc("erp_portal_global_receber", {
      p_evento: { ...e, erp_cliente_id: cliente, itens },
      p_hash: hash,
      p_calculo: calculo,
      p_config: configuracao,
      p_controle: {
        anterior_mes: anterior?.mes ?? "",
        anterior_revisao: anterior ? Number(anterior.revisao) : 0,
        anterior_saldo: saldo,
        ultima_versao: versoes.length ? versoes[versoes.length - 1].versao : 0,
      },
    }));
    return { status: 200, corpo: resposta };
  } catch (e) {
    return respostaErro(e);
  }
}
