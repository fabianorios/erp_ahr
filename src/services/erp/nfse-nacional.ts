/** Emissão da NFS-e no Emissor Nacional. Não abre conexão. */

import { aplicarFiscalNaDps, type FiscalNfse } from "./nfse-fiscal.ts";
import { DomainError, MUNICIPIO_NFSE, assertData, centsToReais, competenciaDoVencimento, formatBrl, reaisToCents, somenteDigitos, type Cents } from "./domain.ts";

export const CODIGO_MUNICIPIO_PRESTADOR = "3548807";
export const ORIGEM_TITULO_NFSE = "Emissor Nacional";
const HOSTS_SEFIN = ["sefin.nfse.gov.br", "sefin.producaorestrita.nfse.gov.br"] as const;

export type PedidoNfse = {
  clienteId: string;
  descricao: string;
  valor: string;
  vencimento: string;
  centroId: string;
  forma: string;
  banco: string;
  documento: string;
  nome: string;
  email: string;
  logradouro: string;
  numero: string;
  bairro: string;
  cidade: string;
  uf: string;
  cep: string;
  complemento: string;
  cMunTomador: string;
  cMunPrestador: string;
  cnpjPrestador: string;
  inscricaoMunicipal: string;
  codigoServico: string;
  codigoMunicipal: string;
  cNbs: string;
  aliquota: string;
  serie: string;
  numeroDps: string;
  emitidoEm: string;
  competencia: string;
  ambiente: 1 | 2;
  /** Texto do serviço, sem a lista de parcelas. A validação preenche. */
  descricaoServico?: string;
  /** Quando ausente ou com um item, a nota segue com um título no valor cheio. */
  parcelas?: { valor: string; vencimento: string }[];
};

export type ParcelaNota = { valorCents: Cents; vencimento: string };

export type PedidoNfseValidado = PedidoNfse & {
  descricaoServico: string;
  parcelasNota: ParcelaNota[];
};

export type NotaAutorizada = {
  numero: string;
  chave: string;
  dataEmissao: string;
  codigo: string;
  valorCents: Cents;
  descricao: string;
};

export type TituloNascido = {
  clienteId: string;
  centroId: string;
  descricao: string;
  valorCents: Cents;
  vencimento: string;
  competencia: string;
  numeroNf: string;
  origem: typeof ORIGEM_TITULO_NFSE;
  forma: "boleto" | "pix" | "transferencia" | "outro";
  banco: string | null;
  parcela: number;
  quantidadeParcelas: number;
  nfse: {
    numero: string;
    valorCents: Cents;
    vencimento: string;
    dataEmissao: string;
    chave: string;
    codigo: string;
    emissor: "nacional";
    municipio: typeof MUNICIPIO_NFSE;
  };
};

export function validarBaseSefin(valor: string): string {
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    throw new DomainError("A base do Emissor Nacional é inválida.");
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || !(HOSTS_SEFIN as readonly string[]).includes(host)) {
    throw new DomainError("A base do Emissor Nacional não é a de produção nem a restrita.");
  }
  const caminho = url.pathname.replace(/\/+$/, "");
  if (caminho !== "/SefinNacional") throw new DomainError("A base do Emissor Nacional não é a de produção nem a restrita.");
  return `${url.origin}${caminho}`;
}

export function ambienteDaBase(base: string): 1 | 2 {
  return new URL(base).hostname === "sefin.producaorestrita.nfse.gov.br" ? 2 : 1;
}

/** Lê só o nome do ambiente. Não devolve o texto configurado. */
export function ambienteNfse(valor: string): { ambiente: 1 | 2; base: string } {
  const texto = valor.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  if (texto === "1" || texto === "producao" || texto === "prod") {
    return { ambiente: 1, base: "https://sefin.nfse.gov.br/SefinNacional" };
  }
  if (texto === "2" || texto === "homologacao" || texto === "restrita" || texto === "producaorestrita") {
    return { ambiente: 2, base: "https://sefin.producaorestrita.nfse.gov.br/SefinNacional" };
  }
  throw new DomainError("O ambiente da NFS-e não está configurado.");
}

export function idDps(cMun: string, cnpj: string, serie: string, nDps: string): string {
  if (!/^\d{7}$/.test(cMun)) throw new DomainError("O município emissor da NFS-e é inválido.");
  if (!/^\d{14}$/.test(cnpj)) throw new DomainError("O CNPJ do prestador é inválido.");
  if (!/^\d{1,5}$/.test(serie) || !/^\d{1,15}$/.test(nDps)) throw new DomainError("A série ou o número da DPS é inválido.");
  return `DPS${cMun}2${cnpj}${serie.padStart(5, "0")}${nDps.padStart(15, "0")}`;
}

export function numeroDps(agora: Date, aleatorio: number): string {
  const base = String(agora.getTime()).slice(-13).padStart(13, "0");
  const sufixo = String(Math.abs(Math.trunc(aleatorio)) % 100).padStart(2, "0");
  return `${base}${sufixo}`;
}

export function instanteBrasil(agora: Date): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(agora);
  const pegar = (tipo: string) => partes.find((parte) => parte.type === tipo)?.value ?? "00";
  return `${pegar("year")}-${pegar("month")}-${pegar("day")}T${pegar("hour")}:${pegar("minute")}:${pegar("second")}-03:00`;
}

const MARGEM_EMISSAO_MS = 120_000;

/** dhEmi e dCompet no dia do processamento em São Paulo, dois minutos antes, nunca no futuro. */
export function emissaoDps(agora: Date): { emitidoEm: string; competencia: string } {
  const hoje = instanteBrasil(agora).slice(0, 10);
  const recuado = instanteBrasil(new Date(agora.getTime() - MARGEM_EMISSAO_MS));
  const emitidoEm = recuado.slice(0, 10) === hoje && Date.parse(recuado) <= agora.getTime()
    ? recuado
    : `${hoje}T00:00:00-03:00`;
  return { emitidoEm, competencia: hoje };
}

/** Se dhEmi vier depois do processamento, ou num dia futuro, troca pelo instante de emissaoDps. O vencimento não entra aqui. */
export function limitarEmissaoDps(emitidoEm: string, agora: Date): { emitidoEm: string; competencia: string } {
  const hoje = instanteBrasil(agora).slice(0, 10);
  const dia = emitidoEm.slice(0, 10);
  const instante = Date.parse(emitidoEm);
  const valido = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/.test(emitidoEm) && Number.isFinite(instante);
  if (valido && dia <= hoje && instante <= agora.getTime()) return { emitidoEm, competencia: dia };
  return emissaoDps(agora);
}

/** Seis dígitos da lista nacional. Item com quatro dígitos recebe 01 no fim, como na nota autorizada. */
export function codigoTributacaoNacional(item: string): string {
  const digitos = somenteDigitos(item);
  if (digitos.length === 6) return digitos;
  if (digitos.length === 4) return `${digitos}01`;
  throw new DomainError("O item de serviço da NFS-e não está configurado.");
}

export function codigoIbgeConhecido(cidade: string, uf: string): string | null {
  const nome = cidade.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z]/g, "");
  if (nome === "saocaetanodosul" && uf.trim().toUpperCase() === "SP") return CODIGO_MUNICIPIO_PRESTADOR;
  return null;
}

function xml(valor: string): string {
  return valor.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Uma parcela repete o valor da nota. Várias parcelas somam esse valor, cada uma com vencimento. */
export function dividirNota(input: {
  valor: string;
  vencimento: string;
  parcelas?: { valor: string; vencimento: string }[];
}): { valorCents: Cents; parcelas: ParcelaNota[] } {
  const valorCents = reaisToCents(input.valor);
  if (valorCents <= 0) throw new DomainError("O valor do título precisa ser maior que zero.");
  const informadas = input.parcelas ?? [];
  if (informadas.length === 0) {
    return { valorCents, parcelas: [{ valorCents, vencimento: assertData(input.vencimento, "Vencimento") }] };
  }
  if (informadas.length > 60) throw new DomainError("A quantidade de parcelas vai de 1 a 60.");
  const parcelas = informadas.map((parcela, indice) => {
    const valorParcela = reaisToCents(parcela.valor);
    if (valorParcela <= 0) throw new DomainError(`O valor da parcela ${indice + 1} precisa ser maior que zero.`);
    return {
      valorCents: valorParcela,
      vencimento: assertData(parcela.vencimento, `Vencimento da parcela ${indice + 1}`),
    };
  });
  const soma = parcelas.reduce((total, parcela) => total + parcela.valorCents, 0);
  if (soma !== valorCents) throw new DomainError("A soma das parcelas precisa ser o valor da nota.");
  return { valorCents, parcelas };
}

/** A descrição da nota é o serviço. Com duas ou mais parcelas, a divisão fica no mesmo texto. */
export function descricaoNotaParcelada(servico: string, parcelas: ParcelaNota[]): string {
  const texto = servico.trim();
  if (parcelas.length <= 1) return texto;
  const linhas = parcelas.map((parcela, indice) => {
    const [ano, mes, dia] = parcela.vencimento.split("-");
    return `${indice + 1}) ${formatBrl(parcela.valorCents)} com vencimento em ${dia}/${mes}/${ano}`;
  });
  return `${texto} Valor dividido em ${parcelas.length} parcelas: ${linhas.join("; ")}.`;
}

export function validarPedidoNfse(input: PedidoNfse): PedidoNfseValidado {
  const clienteId = input.clienteId.trim();
  if (!/^[0-9a-f-]{36}$/i.test(clienteId)) throw new DomainError("Informe o cliente.");
  const centroId = input.centroId.trim();
  if (!/^[0-9a-f-]{36}$/i.test(centroId)) throw new DomainError("Informe o centro de custo.");
  const descricaoServico = (input.descricaoServico ?? input.descricao).trim();
  if (!descricaoServico) throw new DomainError("Informe a descrição do título.");
  const divisao = dividirNota({ valor: input.valor, vencimento: input.vencimento, parcelas: input.parcelas });
  const descricao = descricaoNotaParcelada(descricaoServico, divisao.parcelas);
  if (descricao.length > 2000) throw new DomainError("A descrição passou de 2000 caracteres.");
  const vencimento = divisao.parcelas[0].vencimento;
  const documento = somenteDigitos(input.documento);
  if (documento.length !== 11 && documento.length !== 14) throw new DomainError("O documento do cliente não é CPF nem CNPJ.");
  const nome = input.nome.trim();
  if (nome.length < 2) throw new DomainError("Informe o cliente.");
  const cep = somenteDigitos(input.cep);
  if (cep.length !== 8) throw new DomainError("O cliente precisa de CEP para a NFS-e.");
  if (!input.logradouro.trim() || !input.numero.trim() || !input.bairro.trim()) {
    throw new DomainError("O cliente precisa de logradouro, número e bairro para a NFS-e.");
  }
  if (!/^\d{7}$/.test(input.cMunTomador)) throw new DomainError("Não foi possível identificar o município do cliente.");
  const cnpj = somenteDigitos(input.cnpjPrestador);
  if (cnpj.length !== 14) throw new DomainError("O CNPJ do prestador não está configurado.");
  const codigoServico = codigoTributacaoNacional(input.codigoServico);
  const codigoMunicipal = somenteDigitos(input.codigoMunicipal);
  if (!codigoMunicipal) throw new DomainError("O código de tributação municipal da NFS-e não está configurado.");
  const cNbs = somenteDigitos(input.cNbs);
  if (!cNbs) throw new DomainError("O código NBS da NFS-e não está configurado.");
  const aliquotaNumero = Number(input.aliquota.trim().replace(",", "."));
  if (!Number.isFinite(aliquotaNumero) || aliquotaNumero < 0) throw new DomainError("A alíquota da NFS-e não está configurada.");
  const aliquota = aliquotaNumero.toFixed(2);
  const cMunPrestador = somenteDigitos(input.cMunPrestador);
  if (!/^\d{7}$/.test(cMunPrestador)) throw new DomainError("O município emissor da NFS-e não está configurado.");
  const forma = input.forma.trim() || "boleto";
  if (forma !== "boleto" && forma !== "pix" && forma !== "transferencia" && forma !== "outro") {
    throw new DomainError("Informe a forma de recebimento.");
  }
  const banco = input.banco.trim();
  if (banco && (banco.length < 2 || banco.length > 80)) throw new DomainError("Informe o banco de recebimento.");
  if (input.ambiente !== 1 && input.ambiente !== 2) throw new DomainError("O ambiente do Emissor Nacional é inválido.");
  idDps(cMunPrestador, cnpj, input.serie, input.numeroDps);
  const emissao = limitarEmissaoDps(input.emitidoEm, new Date());
  return {
    ...input,
    emitidoEm: emissao.emitidoEm,
    clienteId,
    centroId,
    descricao,
    valor: centsToReais(divisao.valorCents),
    vencimento,
    competencia: emissao.competencia,
    documento,
    nome,
    cep,
    cMunPrestador,
    cnpjPrestador: cnpj,
    codigoServico,
    codigoMunicipal,
    cNbs,
    aliquota,
    forma,
    banco,
    inscricaoMunicipal: "",
    descricaoServico,
    parcelasNota: divisao.parcelas,
  };
}

export function montarDps(pedido: PedidoNfse, fiscal?: FiscalNfse): string {
  const pronto = validarPedidoNfse(pedido);
  const id = idDps(pronto.cMunPrestador, pronto.cnpjPrestador, pronto.serie, pronto.numeroDps);
  const doc = pronto.documento.length === 14 ? "CNPJ" : "CPF";
  const complemento = pronto.complemento.trim();
  const codigoMunicipal = /^\d{3}$/.test(pronto.codigoMunicipal) ? `<cTribMun>${pronto.codigoMunicipal}</cTribMun>` : "";
  const dps = `<?xml version="1.0" encoding="UTF-8"?>` +
    `<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">` +
    `<infDPS Id="${id}">` +
    `<tpAmb>${pronto.ambiente}</tpAmb>` +
    `<dhEmi>${xml(pronto.emitidoEm)}</dhEmi>` +
    `<verAplic>ERP-AHR-1.0</verAplic>` +
    `<serie>${xml(pronto.serie)}</serie>` +
    `<nDPS>${xml(pronto.numeroDps)}</nDPS>` +
    `<dCompet>${pronto.competencia}</dCompet>` +
    `<tpEmit>1</tpEmit>` +
    `<cLocEmi>${pronto.cMunPrestador}</cLocEmi>` +
    `<prest><CNPJ>${pronto.cnpjPrestador}</CNPJ>` +
    `<regTrib><opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest>` +
    `<toma><${doc}>${pronto.documento}</${doc}><xNome>${xml(pronto.nome)}</xNome>` +
    `<end><endNac><cMun>${pronto.cMunTomador}</cMun><CEP>${pronto.cep}</CEP></endNac>` +
    `<xLgr>${xml(pronto.logradouro.trim())}</xLgr><nro>${xml(pronto.numero.trim())}</nro>` +
    (complemento ? `<xCpl>${xml(complemento)}</xCpl>` : "") +
    `<xBairro>${xml(pronto.bairro.trim())}</xBairro></end></toma>` +
    `<serv><locPrest><cLocPrestacao>${pronto.cMunPrestador}</cLocPrestacao></locPrest>` +
    `<cServ><cTribNac>${pronto.codigoServico}</cTribNac>${codigoMunicipal}<xDescServ>${xml(pronto.descricao)}</xDescServ><cNBS>${pronto.cNbs}</cNBS></cServ></serv>` +
    `<valores><vServPrest><vServ>${pronto.valor}</vServ></vServPrest>` +
    `<trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun>` +
    `<totTrib><pTotTribSN>${pronto.aliquota}</pTotTribSN></totTrib></trib></valores>` +
    `</infDPS></DPS>`;
  return fiscal ? aplicarFiscalNaDps(dps, fiscal) : dps;
}

function tag(xmlNota: string, nome: string): string {
  const achado = new RegExp(`<${nome}>([^<]*)</${nome}>`).exec(xmlNota);
  return achado?.[1]?.trim() ?? "";
}

export function lerNotaAutorizada(status: number, corpo: string, descricaoPedida: string, valorPedido: string): NotaAutorizada {
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(corpo) as Record<string, unknown>;
  } catch {
    json = {};
  }
  if (status < 200 || status >= 300) {
    const erros = Array.isArray(json.erros) ? json.erros : Array.isArray(json.Erros) ? json.Erros : [];
    const textos = erros.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const descricao = "Descricao" in item ? item.Descricao : "descricao" in item ? item.descricao : "";
      const codigo = "Codigo" in item ? item.Codigo : "codigo" in item ? item.codigo : "";
      const texto = `${codigo ?? ""} ${descricao ?? ""}`.trim();
      return texto ? [texto] : [];
    });
    throw new DomainError(textos[0] ? `O Emissor Nacional recusou a nota. ${textos[0]}` : "O Emissor Nacional recusou a nota.");
  }
  const chave = typeof json.chaveAcesso === "string" ? json.chaveAcesso.trim() : "";
  if (!/^\d{50}$/.test(chave)) throw new DomainError("O Emissor Nacional não devolveu a chave da nota.");
  const xmlNota = typeof json.nfseXml === "string" ? json.nfseXml : "";
  const numero = (tag(xmlNota, "nNFSe") || tag(xmlNota, "nNF")).replace(/\D/g, "");
  if (!numero || numero.length > 40) throw new DomainError("O Emissor Nacional não devolveu o número da nota.");
  const dataBruta = tag(xmlNota, "dhProc") || tag(xmlNota, "dhEmi");
  const dataEmissao = /^\d{4}-\d{2}-\d{2}/.test(dataBruta) ? dataBruta.slice(0, 10) : "";
  if (!dataEmissao) throw new DomainError("O Emissor Nacional não devolveu a data da nota.");
  const valorTexto = tag(xmlNota, "vServ") || tag(xmlNota, "vLiq");
  const valorCents = valorTexto ? reaisToCents(valorTexto) : reaisToCents(valorPedido);
  if (valorCents <= 0) throw new DomainError("O Emissor Nacional não devolveu o valor da nota.");
  const descricao = tag(xmlNota, "xDescServ").trim() || descricaoPedida.trim();
  if (!descricao) throw new DomainError("O Emissor Nacional não devolveu a descrição da nota.");
  return {
    numero,
    chave,
    dataEmissao,
    codigo: chave.slice(-8),
    valorCents,
    descricao,
  };
}

/** Evento 101101 do Anexo II / tiposEventos v1.01. cMotivo 1 = Erro na Emissão; 2 = Serviço não Prestado. */
export const TIPO_EVENTO_CANCELAMENTO_NFSE = "101101";

export type PedidoCancelamentoNfse = {
  chave: string;
  cnpjAutor: string;
  motivo: "1" | "2";
  justificativa: string;
  ambiente: 1 | 2;
  emitidoEm: string;
};

export function idPedidoCancelamento(chave: string): string {
  if (!/^\d{50}$/.test(chave)) throw new DomainError("Esta NFS-e não tem chave de acesso.");
  return `PRE${chave}${TIPO_EVENTO_CANCELAMENTO_NFSE}`;
}

export function validarPedidoCancelamento(input: {
  status: string;
  chave: string;
  motivo: string;
  justificativa: string;
}): { chave: string; motivo: "1" | "2"; justificativa: string } {
  if (input.status !== "informada") throw new DomainError("Não há NFS-e informada para cancelar.");
  const chave = input.chave.trim();
  idPedidoCancelamento(chave);
  const motivo = input.motivo.trim();
  if (motivo !== "1" && motivo !== "2") throw new DomainError("Escolha o motivo do cancelamento.");
  const justificativa = input.justificativa.trim();
  if (justificativa.length < 15) throw new DomainError("A justificativa precisa ter no mínimo 15 caracteres.");
  if (justificativa.length > 255) throw new DomainError("A justificativa passou de 255 caracteres.");
  return { chave, motivo, justificativa };
}

export function validarCancelamentoNfse(input: Omit<PedidoCancelamentoNfse, "motivo"> & { motivo: string }): PedidoCancelamentoNfse {
  const pedido = validarPedidoCancelamento({ status: "informada", ...input });
  const cnpjAutor = somenteDigitos(input.cnpjAutor);
  if (cnpjAutor.length !== 14) throw new DomainError("O CNPJ do prestador não está configurado.");
  if (input.ambiente !== 1 && input.ambiente !== 2) throw new DomainError("O ambiente do Emissor Nacional é inválido.");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/.test(input.emitidoEm)) throw new DomainError("A data do evento é inválida.");
  return { ...pedido, cnpjAutor, ambiente: input.ambiente, emitidoEm: input.emitidoEm };
}

/** pedRegEvento v1.01. O Id é PRE + chave (50) + 101101. O XSD não tem nPedRegEvento nem tpEvento solto. */
export function montarEventoCancelamento(input: Omit<PedidoCancelamentoNfse, "motivo"> & { motivo: string }): string {
  const pronto = validarCancelamentoNfse(input);
  const id = idPedidoCancelamento(pronto.chave);
  return `<?xml version="1.0" encoding="UTF-8"?>` +
    `<pedRegEvento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">` +
    `<infPedReg Id="${id}">` +
    `<tpAmb>${pronto.ambiente}</tpAmb>` +
    `<verAplic>ERP-AHR-1.0</verAplic>` +
    `<dhEvento>${xml(pronto.emitidoEm)}</dhEvento>` +
    `<CNPJAutor>${pronto.cnpjAutor}</CNPJAutor>` +
    `<chNFSe>${pronto.chave}</chNFSe>` +
    `<e101101>` +
    `<xDesc>Cancelamento de NFS-e</xDesc>` +
    `<cMotivo>${pronto.motivo}</cMotivo>` +
    `<xMotivo>${xml(pronto.justificativa)}</xMotivo>` +
    `</e101101>` +
    `</infPedReg></pedRegEvento>`;
}

function textoCampo(item: Record<string, unknown>, ...nomes: string[]): string {
  for (const nome of nomes) {
    const valor = item[nome];
    if (typeof valor === "string" && valor.trim()) return valor.trim();
  }
  return "";
}

function errosDoRetorno(json: Record<string, unknown>): { codigo: string; descricao: string }[] {
  const bruto = json.erro ?? json.erros ?? json.Erro ?? json.Erros;
  if (!Array.isArray(bruto)) return [];
  return bruto.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const registro = item as Record<string, unknown>;
    const codigo = textoCampo(registro, "Codigo", "codigo");
    const descricao = textoCampo(registro, "Descricao", "descricao", "Mensagem", "mensagem");
    const complemento = textoCampo(registro, "Complemento", "complemento");
    const mensagem = [descricao, complemento].filter((parte, indice, lista) => parte && lista.indexOf(parte) === indice).join(" ");
    if (!codigo && !mensagem) return [];
    return [{ codigo, descricao: mensagem }];
  });
}

/** Aceita só resposta 2xx com o evento e101101 e sem lista de erro. Recusa não altera a nota. */
export function lerCancelamentoAceito(status: number, corpo: string): void {
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(corpo) as Record<string, unknown>;
  } catch {
    json = {};
  }
  const evento = typeof json.eventoXml === "string" ? json.eventoXml : "";
  const erros = errosDoRetorno(json);
  if (status >= 200 && status < 300 && /<(?:[\w.-]+:)?e101101[\s>]/.test(evento) && erros.length === 0) return;
  const primeiro = erros[0];
  const detalhe = primeiro ? [primeiro.codigo, primeiro.descricao].filter(Boolean).join(": ") : "";
  throw new DomainError(detalhe ? `O Emissor Nacional recusou o cancelamento. ${detalhe}` : "O Emissor Nacional recusou o cancelamento.");
}

/** Uma nota autorizada abre um título por parcela. Sem nota, esta função não é chamada. */
export function titulosDaNota(pedido: PedidoNfse, nota: NotaAutorizada): TituloNascido[] {
  const pronto = validarPedidoNfse(pedido);
  const parcelas = pronto.parcelasNota;
  if (parcelas.length > 1 && nota.valorCents !== reaisToCents(pronto.valor)) {
    throw new DomainError("O Emissor Nacional devolveu um valor diferente do serviço.");
  }
  const total = parcelas.length;
  const forma = pronto.forma as TituloNascido["forma"];
  return parcelas.map((parcela, indice) => ({
    clienteId: pronto.clienteId,
    centroId: pronto.centroId,
    descricao: total === 1 ? nota.descricao : `${pronto.descricaoServico} · Parcela ${indice + 1}/${total}`,
    valorCents: total === 1 ? nota.valorCents : parcela.valorCents,
    vencimento: parcela.vencimento,
    competencia: competenciaDoVencimento(parcela.vencimento),
    numeroNf: nota.numero,
    origem: ORIGEM_TITULO_NFSE,
    forma,
    banco: pronto.banco || null,
    parcela: indice + 1,
    quantidadeParcelas: total,
    nfse: {
      numero: nota.numero,
      valorCents: nota.valorCents,
      vencimento: parcela.vencimento,
      dataEmissao: nota.dataEmissao,
      chave: nota.chave,
      codigo: nota.codigo,
      emissor: "nacional",
      municipio: MUNICIPIO_NFSE,
    },
  }));
}

export function tituloDaNota(pedido: PedidoNfse, nota: NotaAutorizada): TituloNascido {
  return titulosDaNota(pedido, nota)[0];
}

/** Título já gravado, previsto ou faturado, sem NFS-e informada. Sem id, fica indisponível. */
export function podeEmitirNfse(titulo: {
  id?: string | null;
  status?: string | null;
  nfse?: { status?: string | null } | null;
} | null | undefined): boolean {
  const id = titulo?.id?.trim() ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  if (titulo?.status !== "previsto" && titulo?.status !== "faturado") return false;
  return titulo?.nfse?.status !== "informada";
}
