import { spawnSync } from "node:child_process";
import { MENSAGEM_MIGRACAO_PORTAL } from "./portal-migracao.ts";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import forge from "node-forge";
import { SignedXml } from "xml-crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DomainError, centsToReais, reaisToCents } from "../src/services/erp/domain.ts";
import {
  ambienteNfse,
  ambienteDaBase,
  codigoIbgeConhecido,
  codigoTributacaoNacional,
  emissaoDps,
  instanteBrasil,
  lerCancelamentoAceito,
  lerNotaAutorizada,
  montarDps,
  montarEventoCancelamento,
  numeroDps,
  titulosDaNota,
  validarCancelamentoNfse,
  validarPedidoCancelamento,
  podeEmitirNfse,
  validarPedidoNfse,
  type PedidoNfse,
  type TituloNascido,
} from "../src/services/erp/nfse-nacional.ts";
import { cancelarBoletoAbertoDoTitulo, diretorioNfse, gravarPdfEm } from "./boleto-cora.ts";
import { criarFiscalNfse, type FiscalNfse } from "../src/services/erp/nfse-fiscal.ts";
import {
  calcularFiscal, fimDoMes, fiscalPadrao, hojeGlobal, periodoFiscal, verificarNotaUnica, versaoVigente,
  type CalculoFiscal, type ConfiguracaoGlobal, type FiscalProduto, type LinhaCalculo,
} from "../src/services/erp/portal-global.ts";
import { migracaoAusente } from "./portal-global.ts";
import { pdfDaNota } from "./danfse-pdf.ts";

type Banco = SupabaseClient;

type GravadorNfse = {
  inserir(row: Record<string, unknown>): Promise<string>;
  faturar(id: string): Promise<void>;
  inserirNfse(row: Record<string, unknown>): Promise<void>;
  gravarPdf(id: string, pdf: Uint8Array): Promise<void>;
};

export function incorporarXml(corpo: string): string {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(corpo) as Record<string, unknown>;
  } catch {
    return corpo;
  }
  if (typeof json.nfseXml === "string" && json.nfseXml.trim()) return corpo;
  const gzip = typeof json.nfseXmlGZipB64 === "string" ? json.nfseXmlGZipB64 : "";
  if (!gzip) return corpo;
  try {
    json.nfseXml = gunzipSync(Buffer.from(gzip, "base64")).toString("utf8");
  } catch {
    throw new DomainError("O Emissor Nacional devolveu uma nota ilegível.");
  }
  return JSON.stringify(json);
}

export function assinarDps(xml: string, chave: string, certificado: string): string {
  const id = / Id="(DPS\d{42})"/.exec(xml)?.[1];
  if (!id) throw new DomainError("A DPS da NFS-e ficou sem identificador.");
  const assinatura = new SignedXml({
    privateKey: chave,
    publicCert: certificado,
    signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
  });
  assinatura.addReference({
    xpath: `//*[@Id='${id}']`,
    uri: `#${id}`,
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
    transforms: [
      "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
      "http://www.w3.org/2001/10/xml-exc-c14n#",
    ],
  });
  assinatura.computeSignature(xml, {
    location: { reference: "//*[local-name(.)='infDPS']", action: "after" },
  });
  return assinatura.getSignedXml();
}

/** Assina o pedRegEvento no mesmo padrão da DPS: RSA-SHA256, C14N exclusiva, assinatura depois de infPedReg. */
export function assinarEvento(xml: string, chave: string, certificado: string): string {
  const id = / Id="(PRE\d{56})"/.exec(xml)?.[1];
  if (!id) throw new DomainError("O evento de cancelamento ficou sem identificador.");
  const assinatura = new SignedXml({
    privateKey: chave,
    publicCert: certificado,
    signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
  });
  assinatura.addReference({
    xpath: `//*[@Id='${id}']`,
    uri: `#${id}`,
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
    transforms: [
      "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
      "http://www.w3.org/2001/10/xml-exc-c14n#",
    ],
  });
  assinatura.computeSignature(xml, {
    location: { reference: "//*[local-name(.)='infPedReg']", action: "after" },
  });
  return assinatura.getSignedXml();
}

export function incorporarEvento(corpo: string): string {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(corpo) as Record<string, unknown>;
  } catch {
    return corpo;
  }
  if (typeof json.eventoXml === "string" && json.eventoXml.trim()) return corpo;
  const gzip = typeof json.eventoXmlGZipB64 === "string" ? json.eventoXmlGZipB64 : "";
  if (!gzip) return corpo;
  try {
    json.eventoXml = gunzipSync(Buffer.from(gzip, "base64")).toString("utf8");
  } catch {
    throw new DomainError("O Emissor Nacional devolveu um evento ilegível.");
  }
  return JSON.stringify(json);
}

/** Grava o cancelamento só depois que o portal aceita. Recusa não chama o gravador. */
export async function aplicarCancelamento(gravar: () => Promise<void>, status: number, corpo: string): Promise<void> {
  lerCancelamentoAceito(status, incorporarEvento(corpo));
  await gravar();
}

/** Grava o título só depois da nota autorizada. Rejeição não chama o gravador. */
export async function aplicarNota(
  gravar: Pick<GravadorNfse, "inserir" | "faturar" | "inserirNfse">,
  pedido: PedidoNfse,
  status: number,
  corpo: string,
): Promise<string> {
  const nota = lerNotaAutorizada(status, incorporarXml(corpo), pedido.descricao, pedido.valor);
  const titulos = titulosDaNota(pedido, nota);
  let primeiro = "";
  for (const titulo of titulos) {
    const id = await gravar.inserir(linhaTitulo(titulo));
    if (!primeiro) primeiro = id;
    await gravar.faturar(id);
    await gravar.inserirNfse(linhaNfse(id, titulo));
  }
  return primeiro;
}

/** Grava a nota no título que já existe. Rejeição não chama o gravador. */
export async function aplicarNotaNoTitulo(
  gravar: {
    preparar(row: Record<string, unknown>): Promise<void>;
    faturar(id: string): Promise<void>;
    inserirNfse(row: Record<string, unknown>): Promise<void>;
  },
  tituloId: string,
  pedido: PedidoNfse,
  status: number,
  corpo: string,
): Promise<string> {
  const nota = lerNotaAutorizada(status, incorporarXml(corpo), pedido.descricao, pedido.valor);
  const titulos = titulosDaNota(pedido, nota);
  if (titulos.length !== 1) throw new DomainError("Este título já existe. A nota dele não se divide em outras parcelas.");
  await gravar.preparar(linhaTitulo(titulos[0]));
  await gravar.faturar(tituloId);
  await gravar.inserirNfse(linhaNfse(tituloId, titulos[0]));
  return tituloId;
}

function linhaTitulo(titulo: TituloNascido): Record<string, unknown> {
  return {
    cliente_id: titulo.clienteId,
    centro_custo_id: titulo.centroId,
    descricao: titulo.descricao,
    valor: centsToReais(titulo.valorCents),
    vencimento: titulo.vencimento,
    competencia: titulo.competencia,
    origem: titulo.origem,
    parcela: titulo.parcela,
    quantidade_parcelas: titulo.quantidadeParcelas,
    forma_recebimento: titulo.forma,
    numero_nf: titulo.numeroNf,
    tipo_vencimento: "data_fixa",
    banco: titulo.banco,
    status: "previsto",
  };
}

function linhaNfse(tituloId: string, titulo: TituloNascido): Record<string, unknown> {
  return {
    conta_receber_id: tituloId,
    numero: titulo.nfse.numero,
    valor: centsToReais(titulo.nfse.valorCents),
    vencimento: titulo.nfse.vencimento,
    data_emissao: titulo.nfse.dataEmissao,
    status: "informada",
    emissor: titulo.nfse.emissor,
    municipio: titulo.nfse.municipio,
    id_externo: titulo.nfse.chave,
    codigo_verificacao: titulo.nfse.codigo,
  };
}

function texto(dados: Record<string, unknown>, chave: string): string {
  const valor = dados[chave];
  return valor == null ? "" : String(valor);
}

function parcelasDoPedido(dados: Record<string, unknown>): { valor: string; vencimento: string }[] | undefined {
  const bruto = dados.parcelas;
  if (!Array.isArray(bruto) || bruto.length === 0) return undefined;
  return bruto.map((item) => {
    if (!item || typeof item !== "object") return { valor: "", vencimento: "" };
    const registro = item as Record<string, unknown>;
    return { valor: texto(registro, "valor"), vencimento: texto(registro, "vencimento") };
  });
}

type CertificadoA1 = { chave: string; certificado: string };

const RAIZ_GESTAO = "/var/www/gestaoconsultoria";
const IGNORAR_GESTAO = new Set(["node_modules", "vendor", ".git", "storage", "dist", "build"]);

/** Lê o PFX já configurado no Gestão. Não registra senha nem certificado. */
export function certificadoDaGestao(raiz = RAIZ_GESTAO): { caminho: string; senha: string } | null {
  if (!existsSync(raiz)) return null;
  const esocial = certificadoEsocial(raiz);
  if (esocial) return esocial;
  const textos: string[] = [];
  coletarEnv(raiz, 0, textos);
  return escolherCertificado(textos.flatMap(parseEnv));
}

function certificadoEsocial(raiz: string): { caminho: string; senha: string } | null {
  const caminho = join(raiz, "secrets", "esocial.pfx");
  const envPath = join(raiz, "secrets", "esocial.env");
  if (!existsSync(caminho) || !existsSync(envPath)) return null;
  let texto = "";
  try {
    texto = readFileSync(envPath, "utf8");
  } catch {
    return null;
  }
  const senha = parseEnv(texto).find((item) => item.chave.toUpperCase() === "ESOCIAL_CERT_PASSWORD")?.valor ?? "";
  if (!senha.trim()) return null;
  return { caminho, senha };
}

function coletarEnv(dir: string, profundidade: number, textos: string[]): void {
  if (profundidade > 2) return;
  let entradas: string[] = [];
  try {
    entradas = readdirSync(dir);
  } catch {
    return;
  }
  for (const nome of entradas) {
    if (IGNORAR_GESTAO.has(nome)) continue;
    const caminho = join(dir, nome);
    let info;
    try {
      info = statSync(caminho);
    } catch {
      continue;
    }
    if (info.isDirectory()) {
      coletarEnv(caminho, profundidade + 1, textos);
      continue;
    }
    if (nome !== ".env" && !nome.startsWith(".env.") && !nome.endsWith(".env")) continue;
    if (info.size > 200_000) continue;
    try {
      textos.push(readFileSync(caminho, "utf8"));
    } catch {
      continue;
    }
  }
}

function parseEnv(texto: string): { chave: string; valor: string }[] {
  const saida: { chave: string; valor: string }[] = [];
  for (const linha of texto.split("\n")) {
    const limpa = linha.trim();
    if (!limpa || limpa.startsWith("#")) continue;
    const achado = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(limpa);
    if (!achado) continue;
    let valor = achado[2].trim();
    if ((valor.startsWith('"') && valor.endsWith('"')) || (valor.startsWith("'") && valor.endsWith("'"))) valor = valor.slice(1, -1);
    saida.push({ chave: achado[1], valor });
  }
  return saida;
}

function escolherCertificado(entradas: { chave: string; valor: string }[]): { caminho: string; senha: string } | null {
  const pfxs = entradas.filter((item) => /\.(pfx|p12)$/i.test(item.valor.trim()));
  const esocial = pfxs.find((item) => /esocial\.pfx$/i.test(item.valor.trim()) || item.chave.toUpperCase().includes("ESOCIAL"));
  if (esocial) {
    const senha = senhaDoPar(entradas, esocial.chave)
      ?? entradas.find((item) => item.chave.toUpperCase() === "ESOCIAL_CERT_PASSWORD" && item.valor)?.valor
      ?? null;
    if (senha) return { caminho: esocial.valor.trim(), senha };
  }
  const ordenados = [...pfxs].sort((a, b) => pontuarChave(b.chave) - pontuarChave(a.chave));
  for (const item of ordenados) {
    const senha = senhaDoPar(entradas, item.chave);
    if (senha) return { caminho: item.valor.trim(), senha };
  }
  if (pfxs.length === 1) {
    const senhas = entradas.filter((item) => /SENHA|PASSWORD|PASSWD|_PWD/i.test(item.chave) && item.valor && !/\.(pfx|p12)$/i.test(item.valor));
    if (senhas.length === 1) return { caminho: pfxs[0].valor.trim(), senha: senhas[0].valor };
  }
  return null;
}

function pontuarChave(chave: string): number {
  const nome = chave.toUpperCase();
  let pontos = 0;
  if (nome.includes("NFSE") || nome.includes("NFS")) pontos += 4;
  if (nome.includes("A1")) pontos += 3;
  if (nome.includes("CERT")) pontos += 2;
  if (nome.includes("PFX")) pontos += 2;
  return pontos;
}

function senhaDoPar(entradas: { chave: string; valor: string }[], chavePath: string): string | null {
  const base = chavePath.replace(/_(PATH|FILE|CAMINHO|PFX|CERT|CERTIFICADO)$/i, "");
  const nomes = [`${chavePath}_PASSWORD`, `${chavePath}_SENHA`, `${base}_PASSWORD`, `${base}_SENHA`, `${base}_PASS`, `${base}_PWD`];
  for (const nome of nomes) {
    const achado = entradas.find((item) => item.chave.toUpperCase() === nome.toUpperCase() && item.valor);
    if (achado) return achado.valor;
  }
  return null;
}

/** No servidor do Gestão o A1 de lá é obrigatório. Fora dele, vale o PFX do próprio ERP. */
export function certificadoDaEmissao(
  raiz = RAIZ_GESTAO,
  ambiente: NodeJS.ProcessEnv = process.env,
): { caminho: string; senha: string } {
  if (existsSync(raiz)) {
    const gestao = certificadoDaGestao(raiz);
    if (!gestao?.caminho || !gestao.senha || !existsSync(gestao.caminho)) {
      throw new DomainError("O certificado A1 do Gestão não foi encontrado.");
    }
    return gestao;
  }
  const caminho = (ambiente.NFSE_CERT_PATH ?? "").trim();
  const senha = ambiente.NFSE_CERT_PASSWORD ?? "";
  if (!caminho || !senha.trim()) throw new DomainError("O certificado A1 da NFS-e não está configurado no servidor.");
  return { caminho, senha };
}

function falhaCertificado(): DomainError {
  return new DomainError("O certificado A1 não abriu. Confira o arquivo PFX e a senha.");
}

function abrirComForge(pfx: Buffer, senha: string): CertificadoA1 {
  const der = forge.util.createBuffer(pfx.toString("binary"));
  const asn1 = forge.asn1.fromDer(der);
  const pacote = forge.pkcs12.pkcs12FromAsn1(asn1, senha);
  const chaveBag = pacote.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0]?.key
    ?? pacote.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]?.[0]?.key;
  const certBag = pacote.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag]?.[0]?.cert;
  if (!chaveBag || !certBag) throw new Error("sem chave");
  return {
    chave: forge.pki.privateKeyToPem(chaveBag),
    certificado: forge.pki.certificateToPem(certBag),
  };
}

function pemDe(texto: string, rotulo: string): string {
  const inicio = `-----BEGIN ${rotulo}-----`;
  const fim = `-----END ${rotulo}-----`;
  const de = texto.indexOf(inicio);
  const ate = texto.indexOf(fim);
  if (de < 0 || ate < 0) return "";
  return `${texto.slice(de, ate + fim.length)}\n`;
}

function opensslPkcs12(caminho: string, senha: string, extra: string[]): string {
  const resultado = spawnSync(
    "openssl",
    ["pkcs12", "-legacy", "-in", caminho, "-passin", "stdin", ...extra],
    { input: `${senha}\n`, encoding: "utf8", maxBuffer: 2_000_000 },
  );
  if (resultado.status !== 0) throw falhaCertificado();
  return resultado.stdout ?? "";
}

function pemTodos(texto: string, rotulo: string): string {
  const inicio = `-----BEGIN ${rotulo}-----`;
  const fim = `-----END ${rotulo}-----`;
  const partes: string[] = [];
  let de = texto.indexOf(inicio);
  while (de >= 0) {
    const ate = texto.indexOf(fim, de);
    if (ate < 0) break;
    partes.push(`${texto.slice(de, ate + fim.length)}\n`);
    de = texto.indexOf(inicio, ate + fim.length);
  }
  return partes.join("");
}

function abrirComOpenssl(caminho: string, senha: string): CertificadoA1 {
  const chave = pemDe(opensslPkcs12(caminho, senha, ["-nocerts", "-noenc"]), "PRIVATE KEY")
    || pemDe(opensslPkcs12(caminho, senha, ["-nocerts", "-noenc"]), "RSA PRIVATE KEY");
  const certificado = pemTodos(opensslPkcs12(caminho, senha, ["-nokeys"]), "CERTIFICATE");
  if (!chave || !certificado) throw falhaCertificado();
  return { chave, certificado };
}

/** Tenta o leitor interno e, se o PFX for antigo, o OpenSSL com -legacy. A senha não entra na mensagem. */
export function abrirPfx(pfx: Buffer, senha: string, caminho?: string): CertificadoA1 {
  try {
    return abrirComForge(pfx, senha);
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (!caminho) throw falhaCertificado();
    try {
      return abrirComOpenssl(caminho, senha);
    } catch (seguinte) {
      if (seguinte instanceof DomainError) throw seguinte;
      throw falhaCertificado();
    }
  }
}

function configPrestador(fiscal?: FiscalNfse): {
  base: string;
  ambiente: 1 | 2;
  cnpj: string;
  codigoServico: string;
  codigoMunicipal: string;
  cNbs: string;
  aliquota: string;
  serie: string;
  cMun: string;
  chave: string;
  certificado: string;
} {
  const ambiente = ambienteNfse(process.env.NFSE_AMBIENTE ?? "");
  const { caminho: certPath, senha } = certificadoDaEmissao();
  if (!certPath || !senha.trim()) throw new DomainError("O certificado A1 da NFS-e não está configurado no servidor.");
  const serie = (process.env.NFSE_SERIE_DPS ?? "").trim();
  if (!serie) throw new DomainError("A série da DPS não está configurada.");
  const codigoServico = fiscal?.fiscal.codigo_tributacao_nacional || (process.env.NFSE_ITEM_SERVICO ?? "").trim();
  const codigoMunicipal = fiscal?.fiscal.codigo_tributacao_municipal || (process.env.NFSE_CODIGO_TRIBUTACAO ?? "").trim();
  const cNbs = fiscal?.fiscal.codigo_nbs || (process.env.NFSE_CODIGO_NBS ?? "").trim();
  const aliquota = fiscal
    ? (fiscal.fiscal.iss_percentual ?? fiscal.calculo.periodo.iss_percentual).toFixed(2)
    : (process.env.NFSE_ALIQUOTA_ISS ?? "").trim();
  if (!codigoServico) throw new DomainError("O item de serviço da NFS-e não está configurado.");
  if (!codigoMunicipal) throw new DomainError("O código de tributação municipal da NFS-e não está configurado.");
  if (!cNbs) throw new DomainError("O código NBS da NFS-e não está configurado.");
  if (!aliquota) throw new DomainError("A alíquota da NFS-e não está configurada.");
  let pfx: Buffer;
  try {
    pfx = readFileSync(certPath);
  } catch {
    throw new DomainError("O certificado A1 da NFS-e não está no servidor.");
  }
  const aberto = abrirPfx(pfx, senha, certPath);
  return {
    base: ambiente.base,
    ambiente: ambiente.ambiente,
    cnpj: (process.env.NFSE_CNPJ ?? "").trim(),
    codigoServico,
    codigoMunicipal,
    cNbs,
    aliquota,
    serie,
    cMun: fiscal?.municipio || (process.env.NFSE_CODIGO_MUNICIPIO ?? "").trim(),
    chave: aberto.chave,
    certificado: aberto.certificado,
  };
}

async function codigoTomador(cidade: string, uf: string, cep: string): Promise<string> {
  const conhecido = codigoIbgeConhecido(cidade, uf);
  if (conhecido) return conhecido;
  if (!/^\d{8}$/.test(cep)) throw new DomainError("O cliente precisa de CEP para a NFS-e.");
  const resposta = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(8_000) });
  if (!resposta.ok) throw new DomainError("Não foi possível identificar o município do cliente.");
  const json = (await resposta.json()) as { ibge?: string; erro?: boolean };
  if (json.erro || !/^\d{7}$/.test(json.ibge ?? "")) throw new DomainError("Não foi possível identificar o município do cliente.");
  return json.ibge ?? "";
}

export function baseNfse(base: string, leiaute: "1.01" | "1.02"): string {
  if (leiaute === "1.02" && ambienteDaBase(base) === 1) return "https://sefin.nfse.gov.br/v2";
  return base;
}

async function leiauteDaNota(db: Banco, chave: string): Promise<"1.01" | "1.02"> {
  if (!chave) return "1.01";
  const r = await db.from("erp_portal_global_notas").select("dados").eq("chave", chave).limit(1);
  if (migracaoAusente(r.error)) return "1.01";
  if (r.error) throw new DomainError("Não foi possível ler os dados fiscais da NFS-e.");
  return (r.data?.[0]?.dados as FiscalNfse | undefined)?.leiaute === "1.02" ? "1.02" : "1.01";
}

type ContextoFiscal = { fiscal: FiscalNfse; pagador?: ConfiguracaoGlobal["pagador"] };

async function contextoFiscal(
  db: Banco, tituloId: string, clienteId: string, cliente: Record<string, unknown>,
  valor: string,
): Promise<ContextoFiscal | null> {
  if (tituloId) {
    const r = await db.from("erp_portal_cobrancas").select("*").eq("titulo_id", tituloId).maybeSingle();
    if (r.error && !migracaoAusente(r.error)) throw new DomainError("Não foi possível ler a cobrança do portal.");
    const c = r.data as Record<string, any> | null;
    if (c && Number(c.contrato) === 2) {
      if (c.status === "cancelada" || c.status === "estornada") throw new DomainError("Não é possível emitir NFS-e para cobrança cancelada ou estornada.");
      const config = c.configuracao as ConfiguracaoGlobal;
      const calculo = c.dados?.fiscal as CalculoFiscal | undefined;
      if (!calculo?.periodo) throw new DomainError("A cobrança não tem o cálculo fiscal.");
      if (String(c.cliente_id) !== clienteId || reaisToCents(valor) !== calculo.valor_bruto_centavos) {
        throw new DomainError("O título difere do fechamento do portal. Confira o cliente e o valor antes de emitir a NFS-e.");
      }
      const linhas = (c.dados?.linhas ?? []) as LinhaCalculo[];
      const fiscais = linhas.filter((l) => l.valor_ahr_centavos > 0).map((l) => l.fiscal);
      verificarNotaUnica(fiscais);
      const modelo = fiscais[0] ?? config.produtos.find((p) => p.ativo)?.fiscal ?? fiscalPadrao("mensalidade");
      return { fiscal: criarFiscalNfse(config, calculo, modelo, fimDoMes(String(c.dados.mes))), pagador: config.pagador };
    }
  }

  const r = await db.from("erp_portal_global").select("versao,configuracao").order("versao", { ascending: true });
  if (migracaoAusente(r.error)) return null;
  if (r.error) throw new DomainError("Não foi possível ler os parâmetros fiscais da NFS-e.");
  const atual = versaoVigente((r.data ?? []) as { versao: number; configuracao: ConfiguracaoGlobal }[]);
  if (!atual?.configuracao.nfse.aplicar_outras_notas) return null;
  const config = atual.configuracao;
  const data = hojeGlobal();
  const periodo = periodoFiscal(config, data);
  if (!periodo.confirmado || !periodo.regime_ahr) throw new DomainError(`Confirme as regras fiscais de "${periodo.nome}" nos parâmetros globais.`);
  const ehAcesys = config.pagador.erp_cliente_id === clienteId;
  const documento = String(cliente.document ?? "").replace(/\D/g, "");
  // As demais notas preservam os códigos de serviço já configurados no servidor.
  const modelo: FiscalProduto = {
    ...fiscalPadrao("outro"),
    codigo_tributacao_nacional: codigoTributacaoNacional((process.env.NFSE_ITEM_SERVICO ?? "").trim()),
    codigo_tributacao_municipal: null,
    codigo_nbs: null,
  };
  let p = periodo;
  if (!ehAcesys) {
    p = {
      ...periodo,
      tipo_pessoa: documento.length === 11 ? "pessoa_fisica" : "pj_privada",
      regime_acesys: null,
    };
  }
  const c: ConfiguracaoGlobal = { ...config, periodos_fiscais: [p] };
  const bruto = reaisToCents(valor);
  const calculo = calcularFiscal(c, data, [{
    produto: "outro", nome: "Serviço", versao_configuracao: null, fornecedor: null,
    quantidade: 1, franquia: 0, quantidade_estornada: 0, vendas_centavos: bruto,
    participacao_acesys_centavos: 0, valor_ahr_centavos: bruto, custo_centavos: 0, fiscal: modelo,
  }], []);
  calculo.periodo = { ...calculo.periodo };
  return { fiscal: criarFiscalNfse(config, calculo, modelo, null), pagador: ehAcesys ? config.pagador : undefined };
}

export async function emitirNfseECriarTitulo(db: Banco, dados: Record<string, unknown>): Promise<{ id: string }> {
  const tituloId = texto(dados, "tituloId").trim();
  const salvo = tituloId ? await tituloSalvoParaNota(db, tituloId) : null;
  const clienteId = salvo?.clienteId ?? texto(dados, "clienteId").trim();
  const centroId = salvo?.centroId ?? texto(dados, "centroId").trim();
  const { data: cliente, error: clienteErro } = await db
    .from("clients")
    .select("id, name, document, email, logradouro, numero, bairro, cidade, uf, cep, complemento")
    .eq("id", clienteId)
    .maybeSingle();
  if (clienteErro) throw new DomainError("Não foi possível ler o cliente.");
  if (!cliente) throw new DomainError("Informe o cliente.");
  const { data: centro, error: centroErro } = await db.from("erp_centros_custo").select("id, ativo").eq("id", centroId).maybeSingle();
  if (centroErro) throw new DomainError("Não foi possível ler o centro de custo.");
  if (!centro?.ativo) throw new DomainError("Informe o centro de custo.");
  const contexto = await contextoFiscal(db, salvo?.id ?? "", clienteId, cliente, salvo?.valor ?? texto(dados, "valor"));
  const fiscal = contexto?.fiscal;
  const prestador = configPrestador(fiscal);
  if (fiscal) {
    // A produção restrita aceita somente o leiaute 1.02.
    if (prestador.ambiente === 2) fiscal.leiaute = "1.02";
    const disponivel = await db.from("erp_portal_global_notas").select("id").limit(1);
    if (disponivel.error) throw new DomainError(MENSAGEM_MIGRACAO_PORTAL);
  }
  const agora = new Date();
  const emissao = emissaoDps(agora);
  const vencimento = salvo?.vencimento ?? texto(dados, "vencimento");
  const cep = String(cliente.cep ?? "").replace(/\D/g, "");
  const pedido = validarPedidoNfse({
    clienteId,
    descricao: salvo?.descricao ?? texto(dados, "descricao"),
    valor: salvo?.valor ?? texto(dados, "valor"),
    vencimento,
    parcelas: salvo ? undefined : parcelasDoPedido(dados),
    competencia: emissao.competencia,
    centroId,
    forma: salvo?.forma ?? texto(dados, "forma"),
    banco: salvo?.banco ?? texto(dados, "banco"),
    documento: String(cliente.document ?? ""),
    nome: contexto?.pagador?.razao_social || String(cliente.name ?? ""),
    email: String(cliente.email ?? ""),
    logradouro: String(cliente.logradouro ?? ""),
    numero: String(cliente.numero ?? ""),
    bairro: String(cliente.bairro ?? ""),
    cidade: String(cliente.cidade ?? ""),
    uf: String(cliente.uf ?? ""),
    cep,
    complemento: String(cliente.complemento ?? ""),
    cMunTomador: contexto?.pagador?.municipio_ibge || await codigoTomador(String(cliente.cidade ?? ""), String(cliente.uf ?? ""), cep),
    cMunPrestador: prestador.cMun,
    cnpjPrestador: prestador.cnpj,
    inscricaoMunicipal: "",
    codigoServico: prestador.codigoServico,
    codigoMunicipal: prestador.codigoMunicipal,
    cNbs: prestador.cNbs,
    aliquota: prestador.aliquota,
    serie: prestador.serie,
    numeroDps: numeroDps(agora, agora.getMilliseconds()),
    emitidoEm: emissao.emitidoEm,
    ambiente: prestador.ambiente,
  });
  const xml = assinarDps(montarDps(pedido, fiscal), prestador.chave, prestador.certificado);
  const enviado = gzipSync(Buffer.from(xml, "utf8")).toString("base64");
  const base = fiscal ? baseNfse(prestador.base, fiscal.leiaute) : prestador.base;
  const resposta = await postarSefin(base, prestador.certificado, prestador.chave, enviado);
  const corpo = incorporarXml(resposta.texto);
  const id = salvo
    ? await aplicarNotaNoTitulo(gravadorNoTitulo(db, salvo.id), salvo.id, pedido, resposta.status, corpo)
    : await aplicarNota(gravador(db), pedido, resposta.status, corpo);
  if (fiscal) {
    const nota = lerNotaAutorizada(resposta.status, corpo, pedido.descricao, pedido.valor);
    const notas = await db.from("erp_nfse").select("conta_receber_id").eq("id_externo", nota.chave);
    const ids = [...new Set([id, ...(notas.data ?? []).map((n) => String(n.conta_receber_id))])];
    const gravado = await db.from("erp_portal_global_notas").upsert(
      ids.map((conta) => ({ conta_receber_id: conta, chave: nota.chave, numero: nota.numero, dados: fiscal, xml })),
      { onConflict: "conta_receber_id,chave" },
    );
    if (gravado.error) throw new DomainError("A nota foi autorizada, mas os dados fiscais não foram gravados. Confira a nota antes de emitir outra.");
  }
  try {
    const chaveNota = lerNotaAutorizada(resposta.status, corpo, pedido.descricao, pedido.valor).chave;
    await guardarPdf(db, id, chaveNota, prestador.certificado, prestador.chave, pedido.ambiente === 1, corpo);
  } catch (erro) {
    if (erro instanceof DomainError && /autorizada/.test(erro.message)) throw erro;
    const detalhe = erro instanceof DomainError ? erro.message : "O PDF não foi gravado.";
    const aberto = salvo ? "o título foi atualizado" : pedido.parcelasNota.length > 1 ? "os títulos foram abertos" : "o título foi aberto";
    throw new DomainError(`A nota foi autorizada e ${aberto}. ${detalhe}`);
  }
  return { id };
}

async function tituloSalvoParaNota(db: Banco, tituloId: string): Promise<{
  id: string;
  clienteId: string;
  centroId: string;
  descricao: string;
  valor: string;
  vencimento: string;
  forma: string;
  banco: string;
}> {
  if (!/^[0-9a-f-]{36}$/i.test(tituloId)) throw new DomainError("Título inválido.");
  const { data, error } = await db
    .from("erp_contas_receber")
    .select("id, status, descricao, valor, vencimento, cliente_id, centro_custo_id, forma_recebimento, banco")
    .eq("id", tituloId)
    .maybeSingle();
  if (error) throw new DomainError("Não foi possível ler o título.");
  if (!data) throw new DomainError("Título não encontrado.");
  const notas = await db.from("erp_nfse").select("status").eq("conta_receber_id", tituloId);
  if (notas.error) throw new DomainError("Não foi possível ler a NFS-e do título.");
  const informada = (notas.data ?? []).some((nota) => String(nota.status ?? "") === "informada");
  let statusNfse = String(data.status ?? "");
  if (statusNfse === "recebido") {
    const portal = await db.from("erp_portal_cobrancas").select("id").eq("titulo_id", tituloId).maybeSingle();
    if (!portal.error && portal.data) statusNfse = "faturado";
  }
  if (!podeEmitirNfse({ id: String(data.id ?? ""), status: statusNfse, nfse: informada ? { status: "informada" } : null })) {
    throw new DomainError("Este título não pode emitir NFS-e.");
  }
  const vencimento = String(data.vencimento ?? "").slice(0, 10);
  return {
    id: tituloId,
    clienteId: String(data.cliente_id ?? ""),
    centroId: String(data.centro_custo_id ?? ""),
    descricao: String(data.descricao ?? ""),
    valor: reaisComVirgula(data.valor),
    vencimento,
    forma: String(data.forma_recebimento ?? ""),
    banco: String(data.banco ?? ""),
  };
}

function reaisComVirgula(valor: unknown): string {
  const bruto = typeof valor === "number" ? valor : Number(String(valor ?? "").trim().replace(",", "."));
  if (!Number.isFinite(bruto)) throw new DomainError("O valor do título precisa ser maior que zero.");
  return centsToReais(Math.round(bruto * 100 + Math.sign(bruto) * 1e-6)).replace(".", ",");
}

function gravadorNoTitulo(db: Banco, tituloId: string): {
  preparar(row: Record<string, unknown>): Promise<void>;
  faturar(id: string): Promise<void>;
  inserirNfse(row: Record<string, unknown>): Promise<void>;
} {
  const base = gravador(db);
  return {
    async preparar(row) {
      const numero = typeof row.numero_nf === "string" ? row.numero_nf : "";
      const { data, error } = await db.from("erp_contas_receber").update({ numero_nf: numero }).eq("id", tituloId).select("id");
      if (error || !data?.[0]?.id) throw new DomainError("A nota foi autorizada, mas o número não foi gravado no título.");
    },
    faturar: async (id) => {
      const { data } = await db.from("erp_contas_receber").select("status").eq("id", id).maybeSingle();
      if (data?.status === "recebido") return;
      await base.faturar(id);
    },
    inserirNfse: (row) => base.inserirNfse(row),
  };
}

function gravador(db: Banco): GravadorNfse {
  return {
    async inserir(row) {
      const { data, error } = await db.from("erp_contas_receber").insert(row).select("id");
      if (error || !data?.[0]?.id) {
        throw new DomainError(`A nota foi autorizada no Emissor Nacional, mas o título não foi gravado. ${error?.message ?? ""}`.trim());
      }
      return String(data[0].id);
    },
    async faturar(id) {
      const { data, error } = await db.from("erp_contas_receber").update({ status: "faturado" }).eq("id", id).select("id");
      if (error || !data?.length) {
        throw new DomainError(`A nota foi autorizada no Emissor Nacional, mas o título não ficou faturado. ${error?.message ?? ""}`.trim());
      }
    },
    async inserirNfse(row) {
      const primeira = await db.from("erp_nfse").insert(row).select("id");
      const erro = primeira.error;
      if (!erro && primeira.data?.[0]?.id) return;
      const textoErro = `${erro?.message ?? ""}`;
      if (/check|emissor/i.test(textoErro)) {
        const deNovo = await db.from("erp_nfse").insert({ ...row, emissor: "giss" }).select("id");
        if (!deNovo.error && deNovo.data?.[0]?.id) return;
      }
      throw new DomainError(`A nota foi autorizada no Emissor Nacional e o título foi aberto, mas a NFS-e não foi gravada. Rode sql/nfse-nacional.sql. ${textoErro}`.trim());
    },
    async gravarPdf(id, pdf) {
      await gravarPdfEm(diretorioNfse(), id, pdf);
      const nome = `${id.toLowerCase()}.pdf`;
      const lido = await db.from("erp_nfse").select("id_externo").eq("conta_receber_id", id).maybeSingle();
      const chave = typeof lido.data?.id_externo === "string" ? lido.data.id_externo.trim() : "";
      const atualizado = chave
        ? await db.from("erp_nfse").update({ pdf_path: nome }).eq("id_externo", chave)
        : await db.from("erp_nfse").update({ pdf_path: nome }).eq("conta_receber_id", id);
      if (atualizado.error && !/pdf_path/i.test(atualizado.error.message ?? "")) throw new DomainError("A nota foi autorizada, mas o PDF não foi gravado.");
    },
  };
}

export async function gravarPdfDaNota(db: Banco, tituloId: string): Promise<void> {
  const { data, error } = await db.from("erp_nfse").select("id_externo, pdf_path, status").eq("conta_receber_id", tituloId).maybeSingle();
  if (error) throw new DomainError("Não foi possível ler a NFS-e.");
  if (!data) throw new DomainError("Este título não tem NFS-e.");
  if (String(data.status ?? "") !== "informada") throw new DomainError("Não há NFS-e informada para buscar o PDF.");
  const chaveAcesso = typeof data.id_externo === "string" ? data.id_externo : "";
  const conexao = conexaoNfse();
  await guardarPdf(db, tituloId, chaveAcesso, conexao.certificado, conexao.chave, conexao.producao);
}

function conexaoNfse(): { certificado: string; chave: string; producao: boolean } {
  const ambiente = ambienteNfse(process.env.NFSE_AMBIENTE ?? "");
  const { caminho, senha } = certificadoDaEmissao();
  if (!caminho || !senha.trim()) throw new DomainError("O certificado A1 da NFS-e não está configurado no servidor.");
  let pfx: Buffer;
  try {
    pfx = readFileSync(caminho);
  } catch {
    throw new DomainError("O certificado A1 da NFS-e não está no servidor.");
  }
  let aberto: CertificadoA1;
  try {
    aberto = abrirComOpenssl(caminho, senha);
  } catch (erro) {
    if (!(erro instanceof DomainError)) throw falhaCertificado();
    try {
      aberto = abrirComForge(pfx, senha);
    } catch {
      throw erro;
    }
  }
  return { certificado: aberto.certificado, chave: aberto.chave, producao: ambiente.ambiente === 1 };
}

async function guardarPdf(
  db: Banco,
  tituloId: string,
  chaveAcesso: string,
  certificado: string,
  chave: string,
  producao: boolean,
  corpo?: string,
): Promise<void> {
  if (!/^\d{50}$/.test(chaveAcesso)) throw new DomainError("A NFS-e não tem chave de acesso.");
  const oficial = await pdfOficialDanfse(chaveAcesso, certificado, chave, producao);
  if (oficial) {
    await gravador(db).gravarPdf(tituloId, oficial);
    return;
  }
  const xml = xmlNoCorpo(corpo) || (await consultarXmlNfse(chaveAcesso, certificado, chave, producao, await leiauteDaNota(db, chaveAcesso)));
  await gravador(db).gravarPdf(tituloId, pdfDaNota(null, xml, chaveAcesso));
}

function xmlNoCorpo(corpo: string | undefined): string {
  if (!corpo) return "";
  try {
    const json = JSON.parse(corpo) as { nfseXml?: unknown };
    if (typeof json.nfseXml === "string" && /<(?:[\w.-]+:)?infNFSe\b/.test(json.nfseXml)) return json.nfseXml;
  } catch {
    if (corpo.includes("<infNFSe")) return corpo;
  }
  return "";
}

async function pdfOficialDanfse(chave: string, certificado: string, chavePrivada: string, producao: boolean): Promise<Buffer | null> {
  const host = producao ? "https://www.nfse.gov.br" : "https://www.producaorestrita.nfse.gov.br";
  try {
    const login = await httpsGet(
      enderecoLoginDanfse(producao),
      certificado,
      chavePrivada,
      cabecalhosPortal("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
      true,
    );
    if (!login.jar.length || login.status === 403) return null;
    const resposta = await httpsGet(
      `${host}/EmissorNacional/Notas/Download/DANFSe/${chave}`,
      certificado,
      chavePrivada,
      { ...cabecalhosPortal("application/pdf,*/*"), cookie: login.jar.join("; "), referer: enderecoDanfse(producao, chave) },
      true,
    );
    return pdfDanfse(resposta.corpo);
  } catch {
    return null;
  }
}

async function consultarXmlNfse(chave: string, certificado: string, chavePrivada: string, producao: boolean, leiaute: "1.01" | "1.02" = "1.01"): Promise<string> {
  const base = baseNfse(producao ? "https://sefin.nfse.gov.br/SefinNacional" : "https://sefin.producaorestrita.nfse.gov.br/SefinNacional", leiaute);
  const resposta = await httpsGet(`${base}/nfse/${chave}`, certificado, chavePrivada, { accept: "application/json" });
  if (resposta.status !== 200) throw new DomainError("Não foi possível ler a NFS-e autorizada.");
  const xml = xmlNoCorpo(incorporarXml(resposta.corpo.toString("utf8")));
  if (!xml) throw new DomainError("A NFS-e autorizada não trouxe os dados da nota.");
  return xml;
}

export function pdfDanfse(corpo: Buffer): Buffer | null {
  if (corpo.subarray(0, 5).toString("utf8") === "%PDF-") return corpo;
  try {
    const achado = pdfNoJson(JSON.parse(corpo.toString("utf8")) as unknown);
    if (achado) return achado;
  } catch {
    /* o corpo não era JSON */
  }
  return null;
}

function pdfNoJson(valor: unknown): Buffer | null {
  if (typeof valor === "string" && valor.length >= 20) {
    const binario = Buffer.from(valor, "base64");
    if (binario.subarray(0, 5).toString("utf8") === "%PDF-") return binario;
  }
  if (!valor || typeof valor !== "object") return null;
  for (const item of Object.values(valor as Record<string, unknown>)) {
    const achado = pdfNoJson(item);
    if (achado) return achado;
  }
  return null;
}

export function cookiesSessao(setCookie: string | string[] | undefined): string[] {
  const lista = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return lista.map((item) => item.split(";", 1)[0]?.trim() ?? "").filter((item) => item.includes("="));
}

export function falhaPdfDanfse(tentativas: { url: string; status: number | "sem resposta" }[]): string {
  const partes = tentativas.map((tentativa) => `${rotuloDanfse(tentativa.url)} HTTP ${tentativa.status}`);
  return `O PDF da NFS-e não foi obtido (${partes.join("; ")}).`;
}

function rotuloDanfse(url: string): string {
  const alvo = new URL(url);
  return `${alvo.host}${alvo.pathname.replace(/\/\d{50}(?=$)/, "")}`;
}

export function enderecoLoginDanfse(producao: boolean): string {
  return producao
    ? "https://certificado.nfse.gov.br/EmissorNacional/Certificado"
    : "https://certificado.producaorestrita.nfse.gov.br/EmissorNacional/Certificado";
}

export function enderecoDanfse(producao: boolean, chave: string): string {
  const host = producao ? "https://www.nfse.gov.br" : "https://www.producaorestrita.nfse.gov.br";
  return `${host}/EmissorNacional/Notas/Visualizar/Index/${chave}`;
}

export function hrefImpressaoNfse(html: string, base: string): string | null {
  for (const achado of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    const href = decodificarHtml(achado[1] ?? "");
    if (!/Impressao\?chave=/i.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    const token = url.searchParams.get("chave") ?? "";
    if (!token || /^\d{50}$/.test(token)) continue;
    if (url.protocol !== "https:" || !url.hostname.endsWith("nfse.gov.br")) continue;
    if (!/\/Notas\/Visualizar\/Impressao$/i.test(url.pathname)) continue;
    return url.toString();
  }
  return null;
}

export function pdfDaPaginaNfse(html: string): Buffer | null {
  const titulo = decodificarHtml(/<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? "");
  if (!/Emissor Nacional/i.test(titulo)) return null;
  if (/type=["']password["']/i.test(html) || /Download\/DANFSe/i.test(html) && /403/.test(titulo)) return null;
  const linhas = linhasDaPagina(html);
  if (linhas.join(" ").length < 40) return null;
  return pdfDeTexto([titulo, ...linhas]);
}

function textoHtml(corpo: Buffer): string {
  const inicio = corpo.subarray(0, 500).toString("latin1");
  const charset = /charset=([\w-]+)/i.exec(inicio)?.[1]?.toLowerCase() ?? "utf-8";
  if (charset.includes("8859") || charset === "latin1") return corpo.toString("latin1");
  return corpo.toString("utf8");
}

function linhasDaPagina(html: string): string[] {
  const semCodigo = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section|header|footer)>/gi, "\n")
    .replace(/<(td|th)[^>]*>/gi, " ");
  const texto = decodificarHtml(semCodigo.replace(/<[^>]+>/g, " "));
  return texto
    .split(/\n/)
    .map((linha) => linha.replace(/\s+/g, " ").trim())
    .filter((linha) => linha.length > 0)
    .slice(0, 400);
}

function decodificarHtml(texto: string): string {
  const nomes: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: "\"", nbsp: " ",
    aacute: "á", acirc: "â", atilde: "ã", agrave: "à",
    eacute: "é", ecirc: "ê", iacute: "í",
    oacute: "ó", ocirc: "ô", otilde: "õ", uacute: "ú", ccedil: "ç",
    Aacute: "Á", Atilde: "Ã", Ccedil: "Ç", Eacute: "É", Oacute: "Ó",
  };
  return texto
    .replace(/&#(\d+);/g, (_, numero: string) => String.fromCodePoint(Number(numero)))
    .replace(/&#x([0-9a-f]+);/gi, (_, numero: string) => String.fromCodePoint(parseInt(numero, 16)))
    .replace(/&([a-z]+);/gi, (todo, nome: string) => nomes[nome] ?? nomes[nome.toLowerCase()] ?? todo);
}

function pdfDeTexto(linhas: string[]): Buffer {
  const quebradas = linhas.flatMap((linha) => quebrarLinha(linha, 95));
  const paginas: string[][] = [];
  for (let i = 0; i < quebradas.length; i += 56) paginas.push(quebradas.slice(i, i + 56));
  if (!paginas.length) paginas.push([""]);
  const fontId = 3 + paginas.length * 2;
  const objetos = new Array<string>(2 + paginas.length * 2 + 1);
  const kids: number[] = [];
  paginas.forEach((linhasPagina, indice) => {
    const pageId = 3 + indice * 2;
    const contId = pageId + 1;
    kids.push(pageId);
    const conteudo = conteudoPagina(linhasPagina);
    objetos[pageId - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    objetos[contId - 1] = `<< /Length ${Buffer.byteLength(conteudo, "latin1")} >>\nstream\n${conteudo}\nendstream`;
  });
  objetos[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objetos[1] = `<< /Type /Pages /Count ${paginas.length} /Kids [${kids.map((id) => `${id} 0 R`).join(" ")}] >>`;
  objetos[fontId - 1] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objetos.forEach((objeto, indice) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${indice + 1} 0 obj\n${objeto}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objetos.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i += 1) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

function quebrarLinha(linha: string, limite: number): string[] {
  const saida: string[] = [];
  let resto = linha;
  while (resto.length > limite) {
    let corte = resto.lastIndexOf(" ", limite);
    if (corte < 20) corte = limite;
    saida.push(resto.slice(0, corte).trimEnd());
    resto = resto.slice(corte).trimStart();
  }
  if (resto) saida.push(resto);
  return saida;
}

function conteudoPagina(linhas: string[]): string {
  const comandos = ["BT", "/F1 9 Tf", "40 800 Td", "12 TL"];
  linhas.forEach((linha, indice) => {
    if (indice > 0) comandos.push("T*");
    comandos.push(`${literalPdf(linha)} Tj`);
  });
  comandos.push("ET");
  return comandos.join("\n");
}

function literalPdf(texto: string): string {
  let saida = "";
  for (const caractere of texto) {
    const byte = byteWinAnsi(caractere);
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) saida += `\\${String.fromCharCode(byte)}`;
    else if (byte < 32 || byte > 126) saida += `\\${byte.toString(8).padStart(3, "0")}`;
    else saida += String.fromCharCode(byte);
  }
  return `(${saida})`;
}

function byteWinAnsi(caractere: string): number {
  const codigo = caractere.codePointAt(0) ?? 0x3f;
  if (codigo === 0x20ac) return 0x80;
  if (codigo >= 32 && codigo <= 126) return codigo;
  if (codigo >= 160 && codigo <= 255) return codigo;
  return 0x3f;
}

function postarSefin(base: string, certificado: string, chave: string, dpsXmlGZipB64: string): Promise<{ status: number; texto: string }> {
  return httpsTexto({
    url: `${base}/nfse`,
    method: "POST",
    certificado,
    chave,
    body: JSON.stringify({ dpsXmlGZipB64 }),
    headers: { "content-type": "application/json", accept: "application/json" },
    limite: 8_000_000,
  });
}

function postarEvento(base: string, chaveNfse: string, certificado: string, chave: string, pedidoRegistroEventoXmlGZipB64: string): Promise<{ status: number; texto: string }> {
  return httpsTexto({
    url: `${base}/nfse/${chaveNfse}/eventos`,
    method: "POST",
    certificado,
    chave,
    body: JSON.stringify({ pedidoRegistroEventoXmlGZipB64 }),
    headers: { "content-type": "application/json", accept: "application/json" },
    limite: 8_000_000,
  });
}

/** Cancela a NFS-e autorizada no Emissor Nacional. Com a nota aceita, cancela o boleto Cora que ainda está em aberto. */
export async function cancelarNfseDoTitulo(db: Banco, dados: Record<string, unknown>): Promise<{ id?: string; aviso?: string; erroBoleto?: string }> {
  const tituloId = texto(dados, "tituloId").trim();
  if (!/^[0-9a-f-]{36}$/i.test(tituloId)) throw new DomainError("Título inválido.");
  const { data, error } = await db.from("erp_nfse").select("id, status, id_externo").eq("conta_receber_id", tituloId).maybeSingle();
  if (error) throw new DomainError("Não foi possível ler a NFS-e.");
  if (!data) throw new DomainError("Este título não tem NFS-e.");
  const ambiente = ambienteNfse(process.env.NFSE_AMBIENTE ?? "");
  const pedido = validarCancelamentoNfse({
    ...validarPedidoCancelamento({
      status: String(data.status ?? ""),
      chave: typeof data.id_externo === "string" ? data.id_externo : "",
      motivo: texto(dados, "motivo"),
      justificativa: texto(dados, "justificativa"),
    }),
    cnpjAutor: (process.env.NFSE_CNPJ ?? "").trim(),
    ambiente: ambiente.ambiente,
    emitidoEm: instanteBrasil(new Date()),
  });
  const conexao = conexaoNfse();
  const leiaute = await leiauteDaNota(db, typeof data.id_externo === "string" ? data.id_externo.trim() : "");
  const pedidoXml = montarEventoCancelamento(pedido);
  const xml = assinarEvento(
    leiaute === "1.02" ? pedidoXml.replace('<pedRegEvento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">', '<pedRegEvento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">') : pedidoXml,
    conexao.chave, conexao.certificado,
  );
  const enviado = gzipSync(Buffer.from(xml, "utf8")).toString("base64");
  const resposta = await postarEvento(baseNfse(ambiente.base, leiaute), pedido.chave, conexao.certificado, conexao.chave, enviado);
  const nfseId = String(data.id);
  const chaveNota = typeof data.id_externo === "string" ? data.id_externo.trim() : "";
  await aplicarCancelamento(async () => {
    const filtro = db.from("erp_nfse").update({ status: "cancelada" }).eq("status", "informada");
    const { data: gravado, error: gravacao } = await (chaveNota ? filtro.eq("id_externo", chaveNota) : filtro.eq("id", nfseId)).select("id");
    if (gravacao || !gravado?.length) throw new DomainError("O Emissor Nacional cancelou a NFS-e, mas o status não foi gravado.");
  }, resposta.status, resposta.texto);
  const boleto = await cancelarBoletoAbertoDoTitulo(db, tituloId);
  if (boleto.erro) return { id: nfseId, erroBoleto: boleto.erro };
  if (boleto.cancelou) return { id: nfseId, aviso: "NFS-e cancelada. O boleto Cora também foi cancelado." };
  return { id: nfseId, aviso: "NFS-e cancelada." };
}

type RespostaHttp = { status: number; corpo: Buffer; cookies: string[]; location: string; jar: string[]; url: string };

export function deveSeguirRedirecionamentoDanfse(status: number, location: string, atual: string): boolean {
  if (status < 300 || status >= 400 || !location) return false;
  let proxima: URL;
  try {
    proxima = new URL(location, atual);
  } catch {
    return false;
  }
  if (/\/Login(?:\/|$|\?)/i.test(proxima.pathname + proxima.search)) return false;
  return proxima.protocol === "https:" && proxima.hostname.endsWith("nfse.gov.br");
}

function cabecalhosPortal(accept: string): Record<string, string> {
  return {
    accept,
    "user-agent": "Mozilla/5.0",
    "accept-language": "pt-BR,pt;q=0.9",
  };
}

function juntarCookies(cookieHeader: string | undefined, novos: string[]): string[] {
  const atuais = cookieHeader ? cookieHeader.split(";").map((item) => item.trim()).filter((item) => item.includes("=")) : [];
  const mapa = new Map<string, string>();
  for (const item of [...atuais, ...novos]) mapa.set(item.split("=", 1)[0] ?? item, item);
  return [...mapa.values()];
}

function httpsGet(
  url: string,
  certificado: string,
  chave: string,
  headers: Record<string, string>,
  seguir = false,
  saltos = 0,
): Promise<RespostaHttp> {
  const alvo = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        protocol: alvo.protocol,
        hostname: alvo.hostname,
        path: `${alvo.pathname}${alvo.search}`,
        method: "GET",
        cert: certificado,
        key: chave,
        headers,
        timeout: 20_000,
      },
      (res) => {
        const partes: Buffer[] = [];
        let tamanho = 0;
        res.on("data", (chunk: Buffer) => {
          tamanho += chunk.length;
          if (tamanho > 8_000_000) {
            req.destroy();
            reject(new DomainError("O Emissor Nacional devolveu uma resposta grande demais."));
            return;
          }
          partes.push(chunk);
        });
        res.on("end", () => {
          const cookies = cookiesSessao(res.headers["set-cookie"]);
          const location = typeof res.headers.location === "string" ? res.headers.location : "";
          const status = res.statusCode ?? 0;
          const corpo = Buffer.concat(partes);
          const jar = juntarCookies(headers.cookie, cookies);
          if (seguir && saltos < 5 && deveSeguirRedirecionamentoDanfse(status, location, url)) {
            const proxima = new URL(location, url);
            resolve(httpsGet(proxima.toString(), certificado, chave, { ...headers, cookie: jar.join("; ") }, true, saltos + 1));
            return;
          }
          resolve({ status, corpo, cookies, location, jar, url });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new DomainError("O Emissor Nacional não respondeu."));
    });
    req.on("error", () => reject(new DomainError("O Emissor Nacional não respondeu.")));
    req.end();
  });
}

function httpsTexto(opcoes: {
  url: string;
  method: string;
  certificado: string;
  chave: string;
  body?: string;
  headers: Record<string, string>;
  limite: number;
}): Promise<{ status: number; texto: string }> {
  const alvo = new URL(opcoes.url);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        protocol: alvo.protocol,
        hostname: alvo.hostname,
        path: `${alvo.pathname}${alvo.search}`,
        method: opcoes.method,
        cert: opcoes.certificado,
        key: opcoes.chave,
        headers: opcoes.headers,
        timeout: 20_000,
      },
      (res) => {
        const partes: Buffer[] = [];
        let tamanho = 0;
        res.on("data", (chunk: Buffer) => {
          tamanho += chunk.length;
          if (tamanho > opcoes.limite) {
            req.destroy();
            reject(new DomainError("O Emissor Nacional devolveu uma resposta grande demais."));
            return;
          }
          partes.push(chunk);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, texto: Buffer.concat(partes).toString("utf8") }));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new DomainError("O Emissor Nacional não respondeu."));
    });
    req.on("error", () => reject(new DomainError("O Emissor Nacional não respondeu.")));
    if (opcoes.body) req.write(opcoes.body);
    req.end();
  });
}
