import { DomainError } from "./domain.ts";
import { dataValida, idValido, objeto, PRODUTOS_PORTAL } from "./portal-consultas.ts";

export const REGIMES = {
  lucro_presumido: "Lucro Presumido",
  lucro_real: "Lucro Real",
  simples_iii: "Simples Nacional — Anexo III",
  simples_v: "Simples Nacional — Anexo V",
  simples_iii_hibrido: "Simples Nacional — Anexo III híbrido",
  simples_v_hibrido: "Simples Nacional — Anexo V híbrido",
} as const;
export type Regime = keyof typeof REGIMES;

export const CREDITOS_FORNECEDOR = {
  regular: "Regime regular",
  simples_iii: "Simples Nacional — Anexo III",
  simples_v: "Simples Nacional — Anexo V",
  sem_credito: "Sem crédito",
  personalizado: "Crédito personalizado",
} as const;

export type FornecedorGlobal = {
  id: string;
  nome: string;
  credito: keyof typeof CREDITOS_FORNECEDOR;
  credito_personalizado_percentual: number;
  iss_percentual: number;
  retencao_irrf_percentual: number;
  retencao_csll_percentual: number;
};

export type FiscalProduto = {
  classificacao: "credito" | "cadastral";
  codigo_tributacao_nacional: string;
  codigo_tributacao_municipal: string | null;
  codigo_nbs: string | null;
  indicador_operacao: string;
  cst: string;
  classificacao_tributaria: string;
  iss_percentual: number | null;
  reducao_cbs_ibs_percentual: number;
  retencao_irrf_percentual: number | null;
  retencao_csll_percentual: number | null;
  reter_pis_cofins: boolean;
  retencao_iss: "padrao" | "sim" | "nao";
  retencao_inss_percentual: number;
};

export type ProdutoGlobal = {
  produto: string;
  nome: string;
  ativo: boolean;
  fornecedor: string | null;
  fornecedor_alternativo: string | null;
  custo_centavos: number | null;
  custo_alternativo_centavos: number | null;
  preco_centavos: number | null;
  participacao_acesys_percentual: number;
  franquia_mensal: number;
  limite_mensal_centavos: number | null;
  fiscal: FiscalProduto;
};

export type PeriodoFiscal = {
  inicio: string;
  nome: string;
  regime_ahr: Regime | null;
  regime_acesys: Regime | null;
  tipo_pessoa: "pj_privada" | "orgao_publico" | "pessoa_fisica";
  confirmado: boolean;
  cbs_efetivo: boolean;
  cbs_percentual: number;
  ibs_percentual: number;
  pis_presumido_percentual: number;
  cofins_presumido_percentual: number;
  pis_real_percentual: number;
  cofins_real_percentual: number;
  iss_percentual: number;
  irpj_percentual: number;
  csll_percentual: number;
  presuncao_percentual: number;
  adicional_irpj_percentual: number;
  limite_adicional_centavos: number;
  cprb_percentual: number;
  retencao_irrf_percentual: number;
  retencao_csll_percentual: number;
  retencao_pis_percentual: number;
  retencao_cofins_percentual: number;
  dispensa_retencao_centavos: number;
  base_retencao: "total" | "sem_cbs_ibs";
  dispensar_retencao_simples: boolean;
  incluir_cbs_ibs_base: boolean;
  split_payment: "nao" | "integral" | "liquido_creditos";
};

export type ConfiguracaoGlobal = {
  vigente_desde: string | null;
  ativo: boolean;
  pagador: {
    erp_cliente_id: string | null;
    razao_social: string | null;
    municipio_ibge: string | null;
  };
  municipio_ahr: string;
  permitir_nao_cadastrados: boolean;
  limite_mensal_centavos: number | null;
  limite_diario_centavos: number | null;
  alerta_saldo_centavos: number | null;
  produtos: ProdutoGlobal[];
  fornecedores: FornecedorGlobal[];
  periodos_fiscais: PeriodoFiscal[];
  regras_iss: { municipio_ibge: string; aliquota_percentual: number; reter: boolean }[];
  faturamento: {
    meio: "pix" | "boleto";
    dia_vencimento: number;
    mensalidade_centavos: number;
    contato_cobranca: string | null;
    emissao: "automatica" | "aprovacao";
    centro_custo: string | null;
    nfse: "manual" | "pagamento" | "consumo";
  };
  nfse: {
    leiaute: "1.01" | "1.02";
    aplicar_outras_notas: boolean;
    informar_aliquota_iss: boolean;
    destacar_ibs_cbs_simples: boolean;
  };
  despesas: {
    falhas_percentual: number;
    inadimplencia_percentual: number;
    pix_percentual: number;
    pix_maximo_centavos: number;
    boleto_centavos: number;
    outras_receitas_anuais_centavos: number;
    credito_simples_iii_percentual: number;
    credito_simples_v_percentual: number;
    adicionais: { nome: string; valor_centavos: number }[];
  };
};

export const ehSimples = (r: Regime | null): boolean => !!r && r.startsWith("simples");
export const ehSimplesUnificado = (r: Regime | null): boolean => r === "simples_iii" || r === "simples_v";
export const ehRegular = (r: Regime | null): boolean =>
  r === "lucro_presumido" || r === "lucro_real" || r === "simples_iii_hibrido" || r === "simples_v_hibrido";

export function arredondar(v: number): number {
  const sinal = v < 0 ? -1 : 1;
  return sinal * Math.floor(Math.abs(v) + 0.5 + 1e-8) || 0;
}

export function fiscalPadrao(produto: string): FiscalProduto {
  const credito = ["serasa", "spc", "boa_vista", "quod", "protestos"].includes(produto);
  return {
    classificacao: credito ? "credito" : "cadastral",
    codigo_tributacao_nacional: "170101",
    codigo_tributacao_municipal: null,
    codigo_nbs: null,
    indicador_operacao: "100301",
    cst: "000",
    classificacao_tributaria: "000001",
    iss_percentual: null,
    reducao_cbs_ibs_percentual: 0,
    // As consultas cadastrais também começam com retenção; a contabilidade pode dispensá-la por serviço.
    retencao_irrf_percentual: null,
    retencao_csll_percentual: null,
    reter_pis_cofins: true,
    retencao_iss: "padrao",
    retencao_inss_percentual: 0,
  };
}

export function produtoPadrao(produto: string, nome: string): ProdutoGlobal {
  return {
    produto, nome, ativo: false, fornecedor: null, fornecedor_alternativo: null,
    custo_centavos: null, custo_alternativo_centavos: null, preco_centavos: null,
    participacao_acesys_percentual: 15, franquia_mensal: 0, limite_mensal_centavos: null,
    fiscal: fiscalPadrao(produto),
  };
}

export function periodoPadrao(inicio: string, nome: string, fase: "2026" | "transicao" | "2027"): PeriodoFiscal {
  const efetivo = fase === "2027";
  return {
    inicio, nome, regime_ahr: null, regime_acesys: null, tipo_pessoa: "pj_privada",
    confirmado: false,
    cbs_efetivo: efetivo,
    cbs_percentual: efetivo ? 10.4 : 0.9,
    ibs_percentual: 0.1,
    pis_presumido_percentual: efetivo ? 0 : 0.65,
    cofins_presumido_percentual: efetivo ? 0 : 3,
    pis_real_percentual: efetivo ? 0 : 1.65,
    cofins_real_percentual: efetivo ? 0 : 7.6,
    iss_percentual: 5,
    irpj_percentual: 15,
    csll_percentual: 9,
    presuncao_percentual: 32,
    adicional_irpj_percentual: 10,
    limite_adicional_centavos: 2_000_000,
    cprb_percentual: 0,
    retencao_irrf_percentual: 1.5,
    retencao_csll_percentual: 1,
    retencao_pis_percentual: fase === "2026" ? 0.65 : 0,
    retencao_cofins_percentual: fase === "2026" ? 3 : 0,
    dispensa_retencao_centavos: 1000,
    base_retencao: "total",
    dispensar_retencao_simples: true,
    incluir_cbs_ibs_base: false,
    split_payment: "nao",
  };
}

export function fornecedorPadrao(id: string, nome = id): FornecedorGlobal {
  return {
    id, nome, credito: "regular", credito_personalizado_percentual: 0, iss_percentual: 5,
    retencao_irrf_percentual: 1.5, retencao_csll_percentual: 1,
  };
}

export function configuracaoGlobalInicial(): ConfiguracaoGlobal {
  return {
    vigente_desde: null,
    ativo: false,
    pagador: { erp_cliente_id: null, razao_social: null, municipio_ibge: null },
    municipio_ahr: "3548807",
    permitir_nao_cadastrados: false,
    limite_mensal_centavos: null,
    limite_diario_centavos: null,
    alerta_saldo_centavos: null,
    produtos: Object.entries(PRODUTOS_PORTAL).map(([p, n]) => produtoPadrao(p, n)),
    fornecedores: [
      ["minhareceita", "Minha Receita"], ["opencnpj", "OpenCNPJ"], ["bigdatacorp", "BigDataCorp"],
      ["getbyte", "getByte"], ["directdata", "Direct Data"], ["apibrasil", "API Brasil"],
    ].map(([id, nome]) => fornecedorPadrao(id, nome)),
    periodos_fiscais: [
      periodoPadrao("2026-01-01", "Até dezembro de 2026", "2026"),
      periodoPadrao("2027-01-01", "Janeiro e fevereiro de 2027", "transicao"),
      periodoPadrao("2027-03-01", "A partir de março de 2027", "2027"),
    ],
    regras_iss: [],
    faturamento: {
      meio: "pix", dia_vencimento: 10, mensalidade_centavos: 0, contato_cobranca: null,
      emissao: "aprovacao", centro_custo: null, nfse: "manual",
    },
    nfse: { leiaute: "1.02", aplicar_outras_notas: false, informar_aliquota_iss: false, destacar_ibs_cbs_simples: false },
    despesas: {
      falhas_percentual: 1, inadimplencia_percentual: 0.6, pix_percentual: 1, pix_maximo_centavos: 50,
      boleto_centavos: 170, outras_receitas_anuais_centavos: 0,
      credito_simples_iii_percentual: 0.936, credito_simples_v_percentual: 2.65825, adicionais: [],
    },
  };
}

type Regra = (v: unknown, nome: string) => unknown;
function falha(nome: string, detalhe: string): never { throw new DomainError(`${nome}: ${detalhe}.`); }
const num = (max: number, casas = 4, min = 0): Regra => (v, n) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) falha(n, `informe um número entre ${min} e ${max}`);
  if (Math.abs(v * 10 ** casas - Math.round(v * 10 ** casas)) > 1e-5) falha(n, `use no máximo ${casas} casas decimais`);
  return v;
};
const pct = num(100, 5);
const dinheiro = num(1_000_000_000, 0);
const custo = num(1_000_000_000, 4);
const bool: Regra = (v, n) => typeof v === "boolean" ? v : falha(n, "informe sim ou não");
const texto = (max = 100, re?: RegExp): Regra => (v, n) => {
  if (typeof v !== "string" || !v.trim() || v.trim().length > max || (re && !re.test(v.trim()))) falha(n, "valor inválido");
  return v.trim();
};
const nulo = (r: Regra): Regra => (v, n) => v === null ? null : r(v, n);
const escolha = (valores: readonly string[]): Regra => (v, n) =>
  typeof v === "string" && valores.includes(v) ? v : falha(n, "opção inválida");
const lista = (r: Regra, max: number): Regra => (v, n) => {
  if (!Array.isArray(v) || v.length > max) falha(n, `informe uma lista com até ${max} itens`);
  return v.map((x, i) => r(x, `${n} ${i + 1}`));
};
const grupo = (campos: Record<string, Regra>): Regra => (v, n) => {
  if (!objeto(v)) falha(n, "dados inválidos");
  const extra = Object.keys(v).find((k) => !Object.hasOwn(campos, k));
  if (extra) falha(n, `campo não suportado (${extra})`);
  const saida: Record<string, unknown> = {};
  for (const [k, r] of Object.entries(campos)) {
    if (!Object.hasOwn(v, k)) falha(n, `falta o campo ${k}`);
    saida[k] = r(v[k], `${n} — ${k}`);
  }
  return saida;
};
export function diaValido(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
const dia: Regra = (v, n) => diaValido(v) ? v : falha(n, "data inválida");
const codigo = texto(50, /^[a-z][a-z0-9_]{0,49}$/);
export const PADRAO_FORNECEDOR_PORTAL = /^[a-z][a-z0-9_]{0,49}$/;
export const MENSAGEM_FORNECEDOR_PORTAL = "Use no identificador do fornecedor letras minúsculas, números ou _, começando por uma letra (até 50 caracteres).";
const fornecedorId: Regra = (v, n) => {
  if (typeof v !== "string" || !PADRAO_FORNECEDOR_PORTAL.test(v.trim())) falha(n, MENSAGEM_FORNECEDOR_PORTAL.slice(0, -1));
  return v.trim();
};
const municipio = texto(7, /^\d{7}$/);
const regime = nulo(escolha(Object.keys(REGIMES)));

const esquema = grupo({
  vigente_desde: nulo((v, n) => dataValida(v) ? new Date(v).toISOString() : falha(n, "data inválida")),
  ativo: bool,
  pagador: grupo({
    erp_cliente_id: nulo((v, n) => idValido(v) ? v.toLowerCase() : falha(n, "pagador inválido")),
    razao_social: nulo(texto(150)),
    municipio_ibge: nulo(municipio),
  }),
  municipio_ahr: municipio,
  permitir_nao_cadastrados: bool,
  limite_mensal_centavos: nulo(dinheiro),
  limite_diario_centavos: nulo(dinheiro),
  alerta_saldo_centavos: nulo(dinheiro),
  produtos: lista(grupo({
    produto: codigo, nome: texto(100), ativo: bool,
    fornecedor: nulo(fornecedorId), fornecedor_alternativo: nulo(fornecedorId),
    custo_centavos: nulo(custo), custo_alternativo_centavos: nulo(custo),
    preco_centavos: nulo(dinheiro),
    participacao_acesys_percentual: (v, n) => {
      const p = pct(v, n) as number;
      if (p >= 100) falha(n, "a participação deve ser menor que 100%");
      return p;
    },
    franquia_mensal: num(1_000_000, 0),
    limite_mensal_centavos: nulo(dinheiro),
    fiscal: grupo({
      classificacao: escolha(["credito", "cadastral"]),
      codigo_tributacao_nacional: texto(6, /^\d{6}$/),
      codigo_tributacao_municipal: nulo(texto(3, /^\d{3}$/)),
      codigo_nbs: nulo(texto(9, /^\d{9}$/)),
      indicador_operacao: texto(6, /^\d{6}$/),
      cst: texto(3, /^\d{3}$/),
      classificacao_tributaria: texto(6, /^\d{6}$/),
      iss_percentual: nulo(num(5, 2)),
      reducao_cbs_ibs_percentual: pct,
      retencao_irrf_percentual: nulo(pct),
      retencao_csll_percentual: nulo(pct),
      reter_pis_cofins: bool,
      retencao_iss: escolha(["padrao", "sim", "nao"]),
      retencao_inss_percentual: pct,
    }),
  }), 50),
  fornecedores: lista(grupo({
    id: fornecedorId, nome: texto(100), credito: escolha(Object.keys(CREDITOS_FORNECEDOR)),
    credito_personalizado_percentual: pct, iss_percentual: num(5, 2),
    retencao_irrf_percentual: pct, retencao_csll_percentual: pct,
  }), 50),
  periodos_fiscais: lista(grupo({
    inicio: dia, nome: texto(100), regime_ahr: regime, regime_acesys: regime,
    tipo_pessoa: escolha(["pj_privada", "orgao_publico", "pessoa_fisica"]),
    confirmado: bool, cbs_efetivo: bool,
    cbs_percentual: num(99, 2), ibs_percentual: num(99, 2),
    pis_presumido_percentual: num(99, 2), cofins_presumido_percentual: num(99, 2),
    pis_real_percentual: num(99, 2), cofins_real_percentual: num(99, 2),
    iss_percentual: num(5, 2), irpj_percentual: pct, csll_percentual: pct, presuncao_percentual: pct,
    adicional_irpj_percentual: pct, limite_adicional_centavos: dinheiro, cprb_percentual: pct,
    retencao_irrf_percentual: pct, retencao_csll_percentual: pct,
    retencao_pis_percentual: pct, retencao_cofins_percentual: pct,
    dispensa_retencao_centavos: dinheiro,
    base_retencao: escolha(["total", "sem_cbs_ibs"]),
    dispensar_retencao_simples: bool, incluir_cbs_ibs_base: bool,
    split_payment: escolha(["nao", "integral", "liquido_creditos"]),
  }), 30),
  regras_iss: lista(grupo({ municipio_ibge: municipio, aliquota_percentual: num(5, 2), reter: bool }), 100),
  faturamento: grupo({
    meio: escolha(["pix", "boleto"]), dia_vencimento: num(31, 0, 1), mensalidade_centavos: dinheiro,
    contato_cobranca: nulo(texto(200, /^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
    emissao: escolha(["automatica", "aprovacao"]),
    centro_custo: nulo((v, n) => idValido(v) ? v : falha(n, "centro de custo inválido")),
    nfse: escolha(["manual", "pagamento", "consumo"]),
  }),
  nfse: grupo({
    leiaute: escolha(["1.01", "1.02"]), aplicar_outras_notas: bool,
    informar_aliquota_iss: bool, destacar_ibs_cbs_simples: bool,
  }),
  despesas: grupo({
    falhas_percentual: pct, inadimplencia_percentual: pct, pix_percentual: pct,
    pix_maximo_centavos: dinheiro, boleto_centavos: dinheiro,
    outras_receitas_anuais_centavos: num(100_000_000_000, 0),
    credito_simples_iii_percentual: pct, credito_simples_v_percentual: pct,
    adicionais: lista(grupo({ nome: texto(100), valor_centavos: dinheiro }), 30),
  }),
});

export function hojeGlobal(agora = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
}

export function periodoFiscal(c: ConfiguracaoGlobal, data: string): PeriodoFiscal {
  const p = [...c.periodos_fiscais].filter((x) => x.inicio <= data).sort((a, b) => b.inicio.localeCompare(a.inicio))[0];
  if (!p) throw new DomainError(`Não há regra fiscal vigente em ${data.split("-").reverse().join("/")}.`);
  return p;
}

function unicos(valores: string[], nome: string) {
  if (new Set(valores).size !== valores.length) throw new DomainError(`${nome}: há itens repetidos.`);
}

export function validarConfiguracaoGlobal(bruto: unknown, agora = new Date()): ConfiguracaoGlobal & { vigente_desde: string } {
  const c = esquema(bruto, "Configuração") as ConfiguracaoGlobal;
  if (c.vigente_desde !== null && Date.parse(c.vigente_desde) <= agora.getTime()) {
    throw new DomainError("Informe uma data futura para agendar a vigência ou escolha aplicação imediata.");
  }
  unicos(c.produtos.map((p) => p.produto), "Serviços");
  unicos(c.fornecedores.map((f) => f.id), "Fornecedores");
  unicos(c.periodos_fiscais.map((p) => p.inicio), "Vigências fiscais");
  unicos(c.regras_iss.map((r) => r.municipio_ibge), "Regras municipais de ISS");
  if (!c.periodos_fiscais.length) throw new DomainError("Cadastre ao menos uma vigência fiscal.");
  const fornecedores = new Set(c.fornecedores.map((f) => f.id));
  for (const p of c.produtos) {
    for (const f of [p.fornecedor, p.fornecedor_alternativo]) {
      if (f && !fornecedores.has(f)) throw new DomainError(`${p.nome}: fornecedor ${f} não cadastrado.`);
    }
    if (p.fornecedor_alternativo) {
      if (p.fornecedor_alternativo === p.fornecedor) throw new DomainError(`${p.nome}: o fornecedor alternativo deve ser diferente do principal.`);
      if (p.custo_alternativo_centavos === null) throw new DomainError(`${p.nome}: informe o custo do fornecedor alternativo.`);
    }
    if (!p.fiscal.classificacao_tributaria.startsWith(p.fiscal.cst)) {
      throw new DomainError(`${p.nome}: a classificação tributária deve começar com o CST de CBS e IBS.`);
    }
    if (p.ativo && (!p.fornecedor || p.custo_centavos === null || p.preco_centavos === null || p.preco_centavos <= 0)) {
      throw new DomainError(`${p.nome}: informe fornecedor, custo e preço final antes de ativar o serviço.`);
    }
  }
  const vigente = c.vigente_desde ?? agora.toISOString();
  if (c.ativo || c.nfse.aplicar_outras_notas) {
    const data = hojeGlobal(new Date(vigente));
    const p = periodoFiscal(c, data);
    if (!p.regime_ahr || !p.confirmado) throw new DomainError(`Defina e confirme o regime tributário da AHR em "${p.nome}".`);
    if (c.ativo) {
      if (!c.pagador.erp_cliente_id) throw new DomainError("Escolha o cadastro da Acesys, que é a pagadora.");
      if (!p.regime_acesys) throw new DomainError(`Defina o regime tributário da Acesys em "${p.nome}".`);
      if (!c.produtos.some((x) => x.ativo)) throw new DomainError("Ative ao menos um serviço de consulta.");
      verificarNotaUnica(c.produtos.filter((x) => x.ativo).map((x) => x.fiscal));
    }
  }
  c.periodos_fiscais.sort((a, b) => a.inicio.localeCompare(b.inicio));
  return { ...c, vigente_desde: vigente };
}

/** Uma NFS-e mensal informa um único código de serviço e uma classificação de CBS/IBS. */
export function verificarNotaUnica(fiscais: FiscalProduto[]): void {
  const chave = (f: FiscalProduto) => JSON.stringify([
    f.codigo_tributacao_nacional, f.codigo_tributacao_municipal, f.codigo_nbs,
    f.indicador_operacao, f.cst, f.classificacao_tributaria,
  ]);
  if (new Set(fiscais.map(chave)).size > 1) {
    throw new DomainError("A NFS-e mensal é única para a Acesys. Use os mesmos códigos de serviço, NBS e classificação de CBS/IBS nos serviços ativos.");
  }
}

// Anexo III e Anexo V: limite anual, alíquota nominal, dedução e repartição do DAS em %.
type FaixaSimples = { limite: number; nominal: number; deducao: number; irpj: number; csll: number; cbs: number; cpp: number; iss: number; ibs: number };
const faixa = (limite: number, nominal: number, deducao: number, irpj: number, csll: number, cbs: number, cpp: number, iss: number, ibs: number): FaixaSimples =>
  ({ limite, nominal, deducao, irpj, csll, cbs, cpp, iss, ibs });
const SIMPLES = {
  iii: [
    faixa(180000, 6, 0, 4, 3.5, 15.43, 43.4, 33.5, .17),
    faixa(360000, 11.2, 9360, 4, 3.5, 16.91, 43.4, 32, .19),
    faixa(720000, 13.5, 17640, 4, 3.5, 16.41, 43.4, 32.5, .19),
    faixa(1800000, 16, 35640, 4, 3.5, 16.41, 43.4, 32.5, .19),
    faixa(3600000, 21, 125640, 4, 3.5, 15.43, 43.4, 33.5, .17),
  ],
  v: [
    faixa(180000, 15.5, 0, 25, 15, 16.96, 28.85, 14, .19),
    faixa(360000, 18, 4500, 23, 15, 16.96, 28.85, 17, .19),
    faixa(720000, 19.5, 9900, 24, 15, 16.96, 28.85, 19, .19),
    faixa(1800000, 20.5, 17100, 21, 15, 16.96, 28.85, 21, .19),
    faixa(3600000, 23, 62100, 23, 12.5, 16.96, 28.85, 23.5, .19),
  ],
};

function simples(r: Regime, anualCentavos: number) {
  const tabela = r.startsWith("simples_v") ? SIMPLES.v : SIMPLES.iii;
  const anual = Math.max(0, anualCentavos / 100);
  const i = tabela.findIndex((f) => anual <= f.limite);
  const f = tabela[i < 0 ? tabela.length - 1 : i];
  const efetiva = anual > 0 ? Math.max(0, (anual * f.nominal / 100 - f.deducao) / anual) : f.nominal / 100;
  return { f, efetiva, excedeu: i < 0 };
}

export type Retencoes = { irrf: number; csll: number; pis: number; cofins: number; iss: number; inss: number };
export const NOMES_RETENCOES: Record<keyof Retencoes, string> = {
  irrf: "IRRF", csll: "CSLL", pis: "PIS", cofins: "Cofins", iss: "ISS", inss: "INSS",
};

export type LinhaCalculo = {
  produto: string;
  nome: string;
  versao_configuracao: number | null;
  fornecedor: string | null;
  quantidade: number;
  franquia: number;
  quantidade_estornada: number;
  vendas_centavos: number;
  participacao_acesys_centavos: number;
  valor_ahr_centavos: number;
  custo_centavos: number;
  fiscal: FiscalProduto;
};

export type ItemConsumoGlobal = {
  produto: string;
  versao_configuracao: number;
  fornecedor: string;
  quantidade: number;
  franquia: number;
  quantidade_estornada: number;
  custo_centavos?: number;
};

export function validarItensConsumo(itens: unknown): ItemConsumoGlobal[] {
  if (!Array.isArray(itens) || itens.length > 500) throw new DomainError("Itens de consumo inválidos.");
  const vistos = new Set<string>();
  return itens.map((i) => {
    if (!objeto(i)) throw new DomainError("Item de consumo inválido.");
    const permitidos = ["produto", "versao_configuracao", "fornecedor", "quantidade", "franquia", "quantidade_estornada", "custo_centavos"];
    if (Object.keys(i).some((k) => !permitidos.includes(k))) throw new DomainError("Item de consumo contém campo não permitido. Envie somente totais agregados.");
    if (typeof i.produto !== "string" || !/^[a-z][a-z0-9_]{0,49}$/.test(i.produto)
      || typeof i.versao_configuracao !== "number" || !Number.isSafeInteger(i.versao_configuracao) || i.versao_configuracao < 1
      || typeof i.fornecedor !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,49}$/.test(i.fornecedor)) {
      throw new DomainError("Serviço, versão ou fornecedor inválido.");
    }
    for (const k of ["quantidade", "franquia", "quantidade_estornada"]) {
      const q = i[k];
      if (typeof q !== "number" || !Number.isSafeInteger(q) || q < 0 || q > 100_000_000) throw new DomainError("Quantidade de consultas inválida.");
    }
    if (i.custo_centavos !== undefined) custo(i.custo_centavos, "Custo");
    const chave = JSON.stringify([i.produto, i.versao_configuracao, i.fornecedor]);
    if (vistos.has(chave)) throw new DomainError("Serviço, versão e fornecedor repetidos no resumo.");
    vistos.add(chave);
    return { ...i } as ItemConsumoGlobal;
  });
}

export function fimDoMes(mes: string): string {
  const [a, m] = mes.split("-").map(Number);
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
}

export type VersaoGlobal = { versao: number; configuracao: ConfiguracaoGlobal; evento: Record<string, unknown> };

export function versaoVigente<T extends { versao: number; configuracao: ConfiguracaoGlobal }>(versoes: T[], instante: number | Date = Date.now()): T | null {
  const t = Number(instante);
  return [...versoes]
    .filter((v) => v.configuracao.vigente_desde !== null && Date.parse(v.configuracao.vigente_desde) <= t)
    .sort((a, b) => Date.parse(b.configuracao.vigente_desde!) - Date.parse(a.configuracao.vigente_desde!) || b.versao - a.versao)[0] ?? null;
}

export function linhasDoConsumo(itens: ItemConsumoGlobal[], versoes: VersaoGlobal[], mes: string): LinhaCalculo[] {
  const grupos = new Map<string, LinhaCalculo[]>();
  const fim = Date.parse(`${fimDoMes(mes)}T23:59:59.999-03:00`);
  for (const i of itens) {
    const v = versoes.find((x) => x.versao === i.versao_configuracao);
    if (!v) throw new DomainError(`Versão ${i.versao_configuracao} da configuração global não encontrada.`);
    const p = v.configuracao.produtos.find((x) => x.produto === i.produto);
    if (!p || p.preco_centavos === null || p.custo_centavos === null) throw new DomainError(`Serviço ${i.produto} sem preço na versão ${i.versao_configuracao}.`);
    if ((i.quantidade > 0 || i.franquia > 0) && (!p.ativo || Date.parse(v.configuracao.vigente_desde!) > fim)) {
      throw new DomainError(`Serviço ${i.produto} indisponível na versão ${i.versao_configuracao} para ${mes}.`);
    }
    let unitario: number;
    if (i.fornecedor === p.fornecedor) unitario = p.custo_centavos;
    else if (i.fornecedor === p.fornecedor_alternativo && p.custo_alternativo_centavos !== null) unitario = p.custo_alternativo_centavos;
    else throw new DomainError(`Fornecedor ${i.fornecedor} não configurado para ${p.nome} na versão ${i.versao_configuracao}.`);
    const venda = i.quantidade * p.preco_centavos;
    const estorno = i.quantidade_estornada * p.preco_centavos;
    const linha: LinhaCalculo = {
      produto: p.produto, nome: p.nome, versao_configuracao: v.versao, fornecedor: i.fornecedor,
      quantidade: i.quantidade, franquia: i.franquia, quantidade_estornada: i.quantidade_estornada,
      vendas_centavos: venda - estorno, participacao_acesys_centavos: 0, valor_ahr_centavos: 0,
      custo_centavos: i.custo_centavos ?? unitario * (i.quantidade + i.franquia),
      fiscal: p.fiscal,
    };
    const chave = `${p.produto}:${v.versao}`;
    grupos.set(chave, [...(grupos.get(chave) ?? []), linha]);
  }
  const saida: LinhaCalculo[] = [];
  for (const linhas of grupos.values()) {
    const p = versoes.find((v) => v.versao === linhas[0].versao_configuracao)!.configuracao.produtos.find((x) => x.produto === linhas[0].produto)!;
    const q = linhas.reduce((s, l) => s + l.quantidade, 0);
    const e = linhas.reduce((s, l) => s + l.quantidade_estornada, 0);
    const venda = q * p.preco_centavos!;
    const estorno = e * p.preco_centavos!;
    const participacao = arredondar(venda * p.participacao_acesys_percentual / 100)
      - arredondar(estorno * p.participacao_acesys_percentual / 100);
    // Mantém uma linha por produto e versão; os custos por fornecedor ficam no resumo.
    const primeira = linhas[0];
    saida.push({
      ...primeira,
      quantidade: q,
      quantidade_estornada: e,
      franquia: linhas.reduce((s, l) => s + l.franquia, 0),
      vendas_centavos: venda - estorno,
      participacao_acesys_centavos: participacao,
      valor_ahr_centavos: venda - estorno - participacao,
      custo_centavos: linhas.reduce((s, l) => s + l.custo_centavos, 0),
    });
  }
  return saida;
}

export type CustoFornecedor = { fornecedor: string; quantidade: number; custo_centavos: number };

export function custosDoConsumo(itens: ItemConsumoGlobal[], versoes: VersaoGlobal[]): CustoFornecedor[] {
  const mapa = new Map<string, CustoFornecedor>();
  for (const i of itens) {
    const p = versoes.find((v) => v.versao === i.versao_configuracao)?.configuracao.produtos.find((x) => x.produto === i.produto);
    if (!p) throw new DomainError("Serviço ou versão não encontrado.");
    const unitario = i.fornecedor === p.fornecedor_alternativo ? p.custo_alternativo_centavos : p.custo_centavos;
    const atual = mapa.get(i.fornecedor) ?? { fornecedor: i.fornecedor, quantidade: 0, custo_centavos: 0 };
    atual.quantidade += i.quantidade + i.franquia;
    atual.custo_centavos += i.custo_centavos ?? (unitario ?? 0) * (i.quantidade + i.franquia);
    mapa.set(i.fornecedor, atual);
  }
  return [...mapa.values()];
}

function creditoFornecedor(c: ConfiguracaoGlobal, p: PeriodoFiscal, fornecedor: string | null, valor: number): number {
  const f = c.fornecedores.find((x) => x.id === fornecedor);
  if (!f || valor <= 0) return 0;
  if (!p.cbs_efetivo) {
    if (p.regime_ahr !== "lucro_real" || f.credito === "sem_credito") return 0;
    if (f.credito === "personalizado") return valor * f.credito_personalizado_percentual / 100;
    return valor * (p.pis_real_percentual + p.cofins_real_percentual) / 100;
  }
  switch (f.credito) {
    case "regular": {
      const t = (p.cbs_percentual + p.ibs_percentual) / 100 * (1 - f.iss_percentual / 100);
      return valor * t / (1 + t);
    }
    case "simples_iii": return valor * c.despesas.credito_simples_iii_percentual / 100;
    case "simples_v": return valor * c.despesas.credito_simples_v_percentual / 100;
    case "personalizado": return valor * f.credito_personalizado_percentual / 100;
    case "sem_credito": return 0;
  }
}

export type CalculoFiscal = {
  data: string;
  periodo: PeriodoFiscal;
  vendas_centavos: number;
  participacao_acesys_centavos: number;
  valor_bruto_centavos: number;
  base_centavos: number;
  pis: number;
  cofins: number;
  cbs: number;
  ibs: number;
  iss: number;
  irpj: number;
  csll: number;
  cprb: number;
  das: number;
  credito_cbs: number;
  credito_ibs: number;
  credito_pis_cofins: number;
  impostos_centavos: number;
  retencoes: Retencoes;
  retencoes_centavos: number;
  valor_liquido_centavos: number;
  split_cbs: number;
  split_ibs: number;
  custo_centavos: number;
  despesas_centavos: number;
  lucro_centavos: number;
  credito_acesys_centavos: number;
  aliquota_simples_percentual: number | null;
  avisos: string[];
};

export function calcularFiscal(
  c: ConfiguracaoGlobal,
  data: string,
  linhas: LinhaCalculo[],
  custos: CustoFornecedor[],
  opcoes: { simulacao?: boolean; regime?: Regime } = {},
): CalculoFiscal {
  const original = periodoFiscal(c, data);
  const p = opcoes.regime ? { ...original, regime_ahr: opcoes.regime } : original;
  const r = p.regime_ahr;
  if (!r) throw new DomainError(`Defina o regime tributário da AHR em "${p.nome}".`);
  const soma = (fn: (l: LinhaCalculo) => number) => linhas.reduce((s, l) => s + fn(l), 0);
  const vendas = soma((l) => l.vendas_centavos);
  const participacao = soma((l) => l.participacao_acesys_centavos);
  const bruto = soma((l) => l.valor_ahr_centavos);
  const avisos: string[] = [];
  const unificado = ehSimplesUnificado(r);
  const hibrido = r === "simples_iii_hibrido" || r === "simples_v_hibrido";
  const normal = r === "lucro_presumido" || r === "lucro_real";
  const municipal = c.regras_iss.find((x) => x.municipio_ibge === c.municipio_ahr);

  let sn = ehSimples(r) ? simples(r, bruto * 12 + c.despesas.outras_receitas_anuais_centavos) : null;
  const issDe = (l: LinhaCalculo): number => {
    if (sn) return sn.efetiva * sn.f.iss / 100;
    return (l.fiscal.iss_percentual ?? municipal?.aliquota_percentual ?? p.iss_percentual) / 100;
  };
  const separar = (l: LinhaCalculo) => {
    const v = l.valor_ahr_centavos;
    const reducao = 1 - l.fiscal.reducao_cbs_ibs_percentual / 100;
    const cbs = p.cbs_percentual / 100 * reducao;
    const ibs = p.ibs_percentual / 100 * reducao;
    const iss = issDe(l);
    if (unificado || !p.cbs_efetivo) {
      if (unificado && sn) return { base: v, iss: v * iss, cbs: v * sn.efetiva * sn.f.cbs / 100, ibs: v * sn.efetiva * sn.f.ibs / 100 };
      return { base: v, iss: v * iss, cbs: 0, ibs: 0 };
    }
    const base = v / (1 + (cbs + ibs) * (1 - iss));
    return { base, iss: base * iss, cbs: (base - base * iss) * cbs, ibs: (base - base * iss) * ibs };
  };
  if (hibrido && p.cbs_efetivo) {
    for (let i = 0; i < 5; i++) {
      sn = simples(r, soma((l) => separar(l).base) * 12 + c.despesas.outras_receitas_anuais_centavos);
    }
  }
  if (sn?.excedeu) avisos.push("A receita anual estimada ultrapassa a 5ª faixa do Simples Nacional. Revise o enquadramento com a contabilidade.");

  const partes = linhas.map((l) => ({ l, ...separar(l) }));
  const total = (fn: (x: typeof partes[number]) => number) => partes.reduce((s, x) => s + fn(x), 0);
  const base = total((x) => x.base);
  let cbs = total((x) => x.cbs);
  let ibs = total((x) => x.ibs);
  const iss = total((x) => x.iss);
  const baseRenda = p.incluir_cbs_ibs_base ? bruto : base;

  const custoTotal = custos.reduce((s, x) => s + x.custo_centavos, 0);
  const fatorFalha = opcoes.simulacao ? 1 + c.despesas.falhas_percentual / 100 : 1;
  const falhas = custoTotal * (fatorFalha - 1);
  let credito = 0;
  if (!unificado && (p.cbs_efetivo || r === "lucro_real")) {
    credito = custos.reduce((s, x) => s + creditoFornecedor(c, p, x.fornecedor, x.custo_centavos * fatorFalha), 0);
  }
  const creditoCbs = p.cbs_efetivo && p.cbs_percentual + p.ibs_percentual > 0 ? credito * p.cbs_percentual / (p.cbs_percentual + p.ibs_percentual) : 0;
  const creditoIbs = p.cbs_efetivo ? credito - creditoCbs : 0;
  const creditoPisCofins = p.cbs_efetivo ? 0 : credito;

  let pis = 0, cofins = 0;
  if (!p.cbs_efetivo && normal) {
    pis = bruto * (r === "lucro_real" ? p.pis_real_percentual : p.pis_presumido_percentual) / 100;
    cofins = bruto * (r === "lucro_real" ? p.cofins_real_percentual : p.cofins_presumido_percentual) / 100;
  }

  // Retenções federais: calcula o total da nota e aplica a dispensa uma única vez.
  const federal = p.tipo_pessoa !== "pessoa_fisica"
    && (!p.dispensar_retencao_simples || (!ehSimples(r) && !ehSimples(p.regime_acesys)));
  if (p.tipo_pessoa === "orgao_publico") avisos.push("O pagador é órgão público. Confirme com a contabilidade as retenções específicas e ajuste as regras fiscais.");
  const ret = { irrf: 0, csll: 0, pis: 0, cofins: 0, iss: 0, inss: 0 };
  for (const x of partes) {
    const l = x.l;
    const b = p.base_retencao === "total" ? l.valor_ahr_centavos : x.base;
    if (federal) {
      ret.irrf += b * (l.fiscal.retencao_irrf_percentual ?? p.retencao_irrf_percentual) / 100;
      ret.csll += b * (l.fiscal.retencao_csll_percentual ?? p.retencao_csll_percentual) / 100;
      if (l.fiscal.reter_pis_cofins) {
        ret.pis += b * p.retencao_pis_percentual / 100;
        ret.cofins += b * p.retencao_cofins_percentual / 100;
      }
      ret.inss += l.valor_ahr_centavos * l.fiscal.retencao_inss_percentual / 100;
    }
    const reterIss = l.fiscal.retencao_iss === "sim" || (l.fiscal.retencao_iss === "padrao" && municipal?.reter === true);
    if (reterIss) ret.iss += x.iss;
  }
  for (const k of Object.keys(ret) as (keyof Retencoes)[]) ret[k] = Math.max(0, arredondar(ret[k]));
  if (ret.irrf <= p.dispensa_retencao_centavos) ret.irrf = 0;
  if (ret.csll + ret.pis + ret.cofins <= p.dispensa_retencao_centavos) {
    ret.csll = 0; ret.pis = 0; ret.cofins = 0;
  }
  if (ret.inss <= p.dispensa_retencao_centavos) ret.inss = 0;
  const retencoes = Object.values(ret).reduce((s, x) => s + x, 0);

  const liquido = bruto - retencoes;
  const d = c.despesas;
  const tarifa = bruto <= 0 ? 0 : c.faturamento.meio === "pix"
    ? Math.min(bruto * d.pix_percentual / 100, d.pix_maximo_centavos) : d.boleto_centavos;
  const inadimplencia = Math.max(0, bruto) * d.inadimplencia_percentual / 100;
  const fixas = d.adicionais.reduce((s, x) => s + x.valor_centavos, 0);
  const despesas = tarifa + inadimplencia + fixas;

  let irpj = 0, csll = 0, cprb = 0, das = 0;
  if (sn) {
    irpj = base * sn.efetiva * sn.f.irpj / 100;
    csll = base * sn.efetiva * sn.f.csll / 100;
    cprb = base * sn.efetiva * sn.f.cpp / 100;
    das = base * sn.efetiva * (hibrido && p.cbs_efetivo ? 1 - (sn.f.cbs + sn.f.ibs) / 100 : 1);
  } else {
    cprb = base * p.cprb_percentual / 100;
    const antes = bruto - custoTotal - falhas - despesas - cbs - ibs + creditoCbs + creditoIbs
      - pis - cofins + creditoPisCofins - iss - cprb;
    const tributavel = r === "lucro_presumido" ? Math.max(0, baseRenda) * p.presuncao_percentual / 100 : Math.max(0, antes);
    irpj = tributavel * p.irpj_percentual / 100
      + Math.max(0, tributavel - p.limite_adicional_centavos) * p.adicional_irpj_percentual / 100;
    csll = tributavel * p.csll_percentual / 100;
  }
  const impostos = sn
    ? das + (hibrido && p.cbs_efetivo ? cbs + ibs : 0) - credito
    : cbs + ibs + pis + cofins + iss + cprb + irpj + csll - credito;

  let splitCbs = 0, splitIbs = 0;
  if (p.cbs_efetivo && !unificado && p.split_payment !== "nao") {
    splitCbs = Math.max(0, arredondar(p.split_payment === "integral" ? cbs : cbs - creditoCbs));
    splitIbs = Math.max(0, arredondar(p.split_payment === "integral" ? ibs : ibs - creditoIbs));
  }
  const creditoAcesys = p.cbs_efetivo && ehRegular(p.regime_acesys) ? cbs + ibs : 0;
  if (!p.cbs_efetivo && unificado) { cbs = 0; ibs = 0; }

  return {
    data, periodo: p,
    vendas_centavos: arredondar(vendas),
    participacao_acesys_centavos: arredondar(participacao),
    valor_bruto_centavos: arredondar(bruto),
    base_centavos: arredondar(base),
    pis: arredondar(pis), cofins: arredondar(cofins), cbs: arredondar(cbs), ibs: arredondar(ibs),
    iss: arredondar(iss), irpj: arredondar(irpj), csll: arredondar(csll), cprb: arredondar(cprb), das: arredondar(das),
    credito_cbs: arredondar(creditoCbs), credito_ibs: arredondar(creditoIbs), credito_pis_cofins: arredondar(creditoPisCofins),
    impostos_centavos: arredondar(impostos),
    retencoes: ret, retencoes_centavos: retencoes, valor_liquido_centavos: arredondar(liquido),
    split_cbs: splitCbs, split_ibs: splitIbs,
    custo_centavos: arredondar(custoTotal + falhas), despesas_centavos: arredondar(despesas),
    lucro_centavos: arredondar(bruto - custoTotal - falhas - despesas - impostos),
    credito_acesys_centavos: arredondar(creditoAcesys),
    aliquota_simples_percentual: sn ? Math.round(sn.efetiva * 10000) / 100 : null,
    avisos,
  };
}

export function linhaSimulacao(p: ProdutoGlobal, quantidade: number, preco = p.preco_centavos): LinhaCalculo {
  const vendas = (preco ?? 0) * quantidade;
  const participacao = arredondar(vendas * p.participacao_acesys_percentual / 100);
  return {
    produto: p.produto, nome: p.nome, versao_configuracao: null, fornecedor: p.fornecedor,
    quantidade, franquia: 0, quantidade_estornada: 0, vendas_centavos: vendas,
    participacao_acesys_centavos: participacao, valor_ahr_centavos: vendas - participacao,
    custo_centavos: (p.custo_centavos ?? 0) * quantidade, fiscal: p.fiscal,
  };
}

export function simularProduto(c: ConfiguracaoGlobal, data: string, p: ProdutoGlobal, quantidade: number, preco = p.preco_centavos, regime?: Regime): CalculoFiscal {
  const l = linhaSimulacao(p, quantidade, preco);
  return calcularFiscal(c, data, [l], [{ fornecedor: p.fornecedor ?? "", quantidade, custo_centavos: l.custo_centavos }], { simulacao: true, regime });
}

export function sugerirPreco(c: ConfiguracaoGlobal, data: string, p: ProdutoGlobal, quantidade: number, lucro: number): number {
  if (!Number.isSafeInteger(quantidade) || quantidade <= 0 || p.custo_centavos === null || !Number.isFinite(lucro) || lucro < 0) {
    throw new DomainError("Informe custo, quantidade e meta de lucro para sugerir um preço.");
  }
  const atende = (preco: number) => simularProduto(c, data, p, quantidade, preco).lucro_centavos >= lucro;
  let baixo = 1, alto = 100;
  while (!atende(alto)) {
    alto *= 2;
    if (alto > 1_000_000_000) throw new DomainError("Não foi possível encontrar um preço para essa meta.");
  }
  while (baixo < alto) {
    const meio = Math.floor((baixo + alto) / 2);
    if (atende(meio)) alto = meio; else baixo = meio + 1;
  }
  return baixo;
}

export type ClientePagador = { id: string; name: string; document: string | null; email: string | null };

export function eventoConfiguracaoGlobal(c: ConfiguracaoGlobal, cliente: ClientePagador | null): Record<string, unknown> {
  const data = hojeGlobal(new Date(c.vigente_desde ?? Date.now()));
  let p: PeriodoFiscal | null = null;
  try { p = periodoFiscal(c, data); } catch { p = null; }
  return {
    contrato: 2,
    vigente_desde: c.vigente_desde,
    ativo: c.ativo,
    erp_cliente_id: c.pagador.erp_cliente_id,
    pagador: cliente ? {
      erp_cliente_id: cliente.id,
      nome: c.pagador.razao_social || cliente.name,
      documento: String(cliente.document ?? "").replace(/\D/g, ""),
      email: c.faturamento.contato_cobranca || cliente.email || null,
      regime: p?.regime_acesys ?? null,
      tipo_pessoa: p?.tipo_pessoa ?? null,
      municipio_ibge: c.pagador.municipio_ibge,
    } : null,
    permitir_nao_cadastrados: c.permitir_nao_cadastrados,
    limite_mensal_centavos: c.limite_mensal_centavos,
    limite_diario_centavos: c.limite_diario_centavos,
    alerta_saldo_centavos: c.alerta_saldo_centavos,
    produtos: c.produtos.map((x) => {
      const preco = x.preco_centavos;
      const acesys = preco === null ? null : preco * x.participacao_acesys_percentual / 100;
      let fiscal: Record<string, unknown> | null = null;
      if (p) {
        let creditoAcesys: number | null = null;
        if (p.regime_ahr && preco !== null) {
          creditoAcesys = simularProduto(c, data, { ...x, custo_centavos: x.custo_centavos ?? 0 }, 1).credito_acesys_centavos;
        }
        let creditoFinal: number | null = null;
        if (preco !== null) {
          creditoFinal = 0;
          if (p.cbs_efetivo && p.regime_acesys) {
            const reducao = 1 - x.fiscal.reducao_cbs_ibs_percentual / 100;
            if (ehRegular(p.regime_acesys)) {
              const municipal = c.regras_iss.find((r) => r.municipio_ibge === c.pagador.municipio_ibge);
              const iss = (x.fiscal.iss_percentual ?? municipal?.aliquota_percentual ?? p.iss_percentual) / 100;
              const t = (p.cbs_percentual + p.ibs_percentual) / 100 * reducao * (1 - iss);
              creditoFinal = preco * t / (1 + t);
            } else if (p.regime_acesys === "simples_iii") creditoFinal = preco * c.despesas.credito_simples_iii_percentual / 100;
            else if (p.regime_acesys === "simples_v") creditoFinal = preco * c.despesas.credito_simples_v_percentual / 100;
          }
        }
        const reducao = 1 - x.fiscal.reducao_cbs_ibs_percentual / 100;
        fiscal = {
          classificacao: x.fiscal.classificacao,
          codigo_tributacao_nacional: x.fiscal.codigo_tributacao_nacional,
          codigo_nbs: x.fiscal.codigo_nbs,
          cbs_percentual: Number((p.cbs_percentual * reducao).toFixed(4)),
          ibs_percentual: Number((p.ibs_percentual * reducao).toFixed(4)),
          cbs_efetivo: p.cbs_efetivo,
          credito_acesys_estimado_centavos: creditoAcesys,
          credito_cliente_final_estimado_centavos: creditoFinal === null ? null : Math.round(creditoFinal * 100) / 100,
          credito_estimado: true,
        };
      }
      return {
        produto: x.produto, nome: x.nome, ativo: x.ativo,
        fornecedor: x.fornecedor, fornecedor_alternativo: x.fornecedor_alternativo,
        custo_centavos: x.custo_centavos, custo_alternativo_centavos: x.custo_alternativo_centavos,
        preco_centavos: preco, participacao_acesys_percentual: x.participacao_acesys_percentual,
        valor_acesys_centavos: acesys === null ? null : Math.round(acesys * 10000) / 10000,
        valor_ahr_centavos: preco === null || acesys === null ? null : Math.round((preco - acesys) * 10000) / 10000,
        franquia_mensal: x.franquia_mensal, limite_mensal_centavos: x.limite_mensal_centavos,
        fiscal,
      };
    }),
    faturamento: {
      modalidade: "pos_pago", periodicidade: "mensal", meio: c.faturamento.meio,
      dia_vencimento: c.faturamento.dia_vencimento, mensalidade_centavos: c.faturamento.mensalidade_centavos,
    },
  };
}

export type SaldoCredor = {
  produto: string;
  nome: string;
  valor_ahr_centavos: number;
  vendas_centavos: number;
  participacao_acesys_centavos: number;
  fiscal: FiscalProduto;
};

/** Distribui o saldo credor anterior entre os valores positivos, sem gerar nota negativa. */
export function aplicarSaldoCredor(linhas: LinhaCalculo[], anteriores: SaldoCredor[]): {
  linhas: LinhaCalculo[]; saldo_anterior: number; saldo_utilizado: number; saldo_seguinte: SaldoCredor[];
} {
  type Parte = SaldoCredor & { linha: LinhaCalculo };
  const positivas: Parte[] = [];
  const negativas: SaldoCredor[] = anteriores.map((x) => ({ ...x }));
  for (const l of linhas) {
    if (l.valor_ahr_centavos < 0) {
      negativas.push({
        produto: l.produto, nome: l.nome, valor_ahr_centavos: -l.valor_ahr_centavos,
        vendas_centavos: -l.vendas_centavos, participacao_acesys_centavos: -l.participacao_acesys_centavos, fiscal: l.fiscal,
      });
    } else positivas.push({ ...l, linha: { ...l } });
  }
  const saldoAnterior = anteriores.reduce((s, x) => s + x.valor_ahr_centavos, 0);
  let utilizado = 0;
  const restante: SaldoCredor[] = [];
  for (const n of negativas) {
    let falta = n.valor_ahr_centavos;
    // Abate primeiro o mesmo serviço; depois os demais.
    const ordem = [...positivas].sort((a, b) => Number(b.produto === n.produto) - Number(a.produto === n.produto));
    for (const p of ordem) {
      if (falta <= 0) break;
      if (p.linha.valor_ahr_centavos <= 0) continue;
      const abater = Math.min(falta, p.linha.valor_ahr_centavos);
      p.linha.valor_ahr_centavos -= abater;
      const fator = n.valor_ahr_centavos > 0 ? abater / n.valor_ahr_centavos : 0;
      p.linha.vendas_centavos -= arredondar(n.vendas_centavos * fator);
      p.linha.participacao_acesys_centavos = p.linha.vendas_centavos - p.linha.valor_ahr_centavos;
      falta -= abater;
      utilizado += abater;
    }
    if (falta > 0) {
      const fator = falta / n.valor_ahr_centavos;
      restante.push({
        ...n, valor_ahr_centavos: falta,
        vendas_centavos: arredondar(n.vendas_centavos * fator),
        participacao_acesys_centavos: arredondar(n.vendas_centavos * fator) - falta,
      });
    }
  }
  return {
    linhas: positivas.map((p) => p.linha),
    saldo_anterior: saldoAnterior,
    saldo_utilizado: utilizado,
    saldo_seguinte: restante,
  };
}
