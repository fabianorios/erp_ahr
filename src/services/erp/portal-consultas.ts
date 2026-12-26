import { DomainError } from "./domain.ts";

export const PRODUTOS_PORTAL = {
  receita_cnpj_base: "CNPJ — base periódica",
  receita_cnpj: "CNPJ — situação atual",
  receita_cpf: "CPF — situação cadastral",
  sintegra: "Sintegra",
  serasa: "Serasa",
  spc: "SPC",
  boa_vista: "Boa Vista",
  quod: "Quod",
  protestos: "Protestos",
} as const;

export type ProdutoPortal = keyof typeof PRODUTOS_PORTAL;

export type ProdutoConfigurado = {
  produto: ProdutoPortal;
  preco_centavos: number;
  limite_mensal_centavos?: number | null;
  usar_preco_padrao?: boolean;
};

export type FaturamentoPortal = {
  modalidade: "pre_pago" | "pos_pago";
  meio: "pix" | "boleto";
  limite_credito_centavos?: number;
  dia_fechamento?: number;
  dia_vencimento?: number;
  contato_cobranca?: string | null;
  emissao?: "automatica" | "aprovacao";
  centro_custo?: string | null;
  nfse?: "manual" | "pagamento" | "consumo";
};

export type ConfiguracaoPortal = {
  vigente_desde: string | null;
  ativo: boolean;
  produtos: ProdutoConfigurado[];
  limite_mensal_centavos: number | null;
  faturamento: FaturamentoPortal;
  permitir_nao_cadastrados?: boolean;
  mensalidade_centavos?: number;
  franquias?: Partial<Record<ProdutoPortal, number>>;
  limite_diario_centavos?: number | null;
  alerta_saldo_centavos?: number | null;
};

export type EventoPortal = Omit<ConfiguracaoPortal, "vigente_desde"> & {
  evento_id: string;
  tipo: "cliente.configuracao_alterada";
  erp_cliente_id: string;
  versao: number;
  vigente_desde: string;
};

export type StatusEnvioPortal = "pendente" | "aplicado" | "agendado" | "ignorado" | "substituido";

export type VersaoPortal = {
  versao: number;
  evento: EventoPortal;
  alterado_por: string;
  criado_em: string;
  status: StatusEnvioPortal;
  erro: string | null;
  enviado_em: string | null;
};

export type RespostaPortal = {
  cliente: { id: string; nome: string; cliente: boolean };
  historico: VersaoPortal[];
  centros: { id: string; nome: string; ativo: boolean }[];
};

export function podeConfigurarPortal(papeis: readonly string[]): boolean {
  return papeis.includes("admin") || papeis.includes("financeiro");
}

export function objeto(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function idValido(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function exigirObjeto(v: unknown, campos: string[], nome: string): Record<string, unknown> {
  if (!objeto(v)) throw new DomainError(`${nome}: dados inválidos.`);
  if (Object.keys(v).some((k) => !campos.includes(k))) throw new DomainError(`${nome}: campo não suportado.`);
  return v;
}

function dinheiro(v: unknown, nome: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > 1_000_000_000) {
    throw new DomainError(`${nome}: informe um valor entre R$ 0,00 e R$ 10.000.000,00.`);
  }
  return v;
}

export function dataValida(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)) return false;
  if (!Number.isFinite(Date.parse(v))) return false;
  const dia = v.slice(0, 10);
  const d = new Date(`${dia}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === dia;
}

/** vigente_desde nulo significa aplicação imediata, com o horário do servidor. */
export function validarConfiguracaoPortal(bruto: unknown, agora = new Date()): Omit<ConfiguracaoPortal, "vigente_desde"> & { vigente_desde: string } {
  const c = exigirObjeto(bruto, ["vigente_desde", "ativo", "produtos", "limite_mensal_centavos", "faturamento", "permitir_nao_cadastrados", "mensalidade_centavos", "franquias", "limite_diario_centavos", "alerta_saldo_centavos"], "Configuração");
  if (typeof c.ativo !== "boolean") throw new DomainError("Informe se o portal está ativo ou suspenso.");

  let vigente = agora.toISOString();
  if (c.vigente_desde !== null) {
    if (!dataValida(c.vigente_desde)) throw new DomainError("Data de início da vigência inválida.");
    if (Date.parse(c.vigente_desde) <= agora.getTime()) throw new DomainError("Informe uma data futura para agendar a vigência ou escolha aplicação imediata.");
    vigente = new Date(c.vigente_desde).toISOString();
  }

  if (!Array.isArray(c.produtos) || c.produtos.length > Object.keys(PRODUTOS_PORTAL).length) {
    throw new DomainError("Lista de consultas inválida.");
  }
  const vistos = new Set<string>();
  const produtos: ProdutoConfigurado[] = c.produtos.map((item) => {
    const p = exigirObjeto(item, ["produto", "preco_centavos", "limite_mensal_centavos", "usar_preco_padrao"], "Consulta");
    if (typeof p.produto !== "string" || !Object.hasOwn(PRODUTOS_PORTAL, p.produto) || vistos.has(p.produto)) {
      throw new DomainError("Tipo de consulta inválido ou repetido.");
    }
    vistos.add(p.produto);
    const produto = p.produto as ProdutoPortal;
    const resultado: ProdutoConfigurado = {
      produto,
      preco_centavos: dinheiro(p.preco_centavos, `Preço de ${PRODUTOS_PORTAL[produto]}`),
    };
    if (p.usar_preco_padrao !== undefined) {
      if (typeof p.usar_preco_padrao !== "boolean") throw new DomainError("Origem do preço inválida.");
      if (p.usar_preco_padrao) resultado.usar_preco_padrao = true;
    }
    if (p.limite_mensal_centavos != null) {
      resultado.limite_mensal_centavos = dinheiro(p.limite_mensal_centavos, `Limite de ${PRODUTOS_PORTAL[produto]}`);
    }
    return resultado;
  });

  const limite = c.limite_mensal_centavos === null ? null : dinheiro(c.limite_mensal_centavos, "Limite mensal");
  const b = exigirObjeto(c.faturamento, [
    "modalidade", "meio", "limite_credito_centavos", "dia_fechamento", "dia_vencimento",
    "contato_cobranca", "emissao", "centro_custo", "nfse",
  ], "Faturamento");
  if (b.modalidade !== "pre_pago" && b.modalidade !== "pos_pago") throw new DomainError("Escolha faturamento pré-pago ou pós-pago.");
  if (b.meio !== "pix" && b.meio !== "boleto") throw new DomainError("Escolha Pix ou boleto.");
  const faturamento: FaturamentoPortal = { modalidade: b.modalidade, meio: b.meio };

  if (b.modalidade === "pos_pago") {
    faturamento.limite_credito_centavos = dinheiro(b.limite_credito_centavos, "Limite de crédito");
    for (const k of ["dia_fechamento", "dia_vencimento"] as const) {
      if (b[k] !== undefined) {
        const dia = b[k];
        if (typeof dia !== "number" || !Number.isInteger(dia) || dia < 1 || dia > 31) {
          throw new DomainError("Os dias de fechamento e vencimento devem estar entre 1 e 31.");
        }
        faturamento[k] = dia;
      }
    }
  } else if (b.limite_credito_centavos !== undefined || b.dia_fechamento !== undefined || b.dia_vencimento !== undefined) {
    throw new DomainError("Limite de crédito, fechamento e vencimento pertencem ao faturamento pós-pago.");
  }

  for (const k of ["contato_cobranca", "centro_custo"] as const) {
    const valor = b[k];
    if (valor !== undefined && valor !== null) {
      if (typeof valor !== "string" || !valor.trim() || valor.length > 200) {
        throw new DomainError(k === "contato_cobranca" ? "Contato para cobrança inválido." : "Centro de custo inválido.");
      }
      faturamento[k] = valor.trim();
    }
  }
  if (b.emissao !== undefined) {
    if (b.emissao !== "automatica" && b.emissao !== "aprovacao") throw new DomainError("Tipo de emissão inválido.");
    faturamento.emissao = b.emissao;
  }

  if (b.nfse !== undefined) {
    if (b.nfse !== "manual" && b.nfse !== "pagamento" && b.nfse !== "consumo") throw new DomainError("Momento de emissão da NFS-e inválido.");
    faturamento.nfse = b.nfse;
  }
  const adicionais: Partial<Omit<ConfiguracaoPortal, "vigente_desde">> = {};
  if (c.permitir_nao_cadastrados !== undefined) {
    if (typeof c.permitir_nao_cadastrados !== "boolean") throw new DomainError("Permissão para documentos não cadastrados inválida.");
    adicionais.permitir_nao_cadastrados = c.permitir_nao_cadastrados;
  }
  if (c.mensalidade_centavos !== undefined) adicionais.mensalidade_centavos = dinheiro(c.mensalidade_centavos, "Mensalidade");
  for (const k of ["limite_diario_centavos", "alerta_saldo_centavos"] as const) {
    if (c[k] !== undefined) adicionais[k] = c[k] === null ? null : dinheiro(c[k], k === "limite_diario_centavos" ? "Limite diário" : "Alerta de saldo");
  }
  if (c.franquias !== undefined) {
    if (!objeto(c.franquias)) throw new DomainError("Franquias inválidas.");
    const franquias: Partial<Record<ProdutoPortal, number>> = {};
    for (const [produto, quantidade] of Object.entries(c.franquias)) {
      if (!Object.hasOwn(PRODUTOS_PORTAL, produto) || typeof quantidade !== "number" || !Number.isSafeInteger(quantidade) || quantidade < 0 || quantidade > 1_000_000) {
        throw new DomainError("A franquia deve ser uma quantidade inteira de consultas, igual ou maior que zero.");
      }
      franquias[produto as ProdutoPortal] = quantidade;
    }
    adicionais.franquias = franquias;
  }
  return { vigente_desde: vigente, ativo: c.ativo, produtos, limite_mensal_centavos: limite, faturamento, ...adicionais };
}

export function lerValorPortal(texto: string, nome: string): number {
  const valor = texto.trim().replace(/^R\$\s*/i, "");
  let normalizado: string;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(valor)) normalizado = valor.replace(/\./g, "").replace(",", ".");
  else if (/^\d+([,.]\d{1,2})?$/.test(valor)) normalizado = valor.replace(",", ".");
  else throw new DomainError(`${nome}: informe um valor em reais com até duas casas decimais.`);
  const [inteiro, fracao = ""] = normalizado.split(".");
  return dinheiro(Number(inteiro) * 100 + Number(fracao.padEnd(2, "0")), nome);
}
