import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, it } from "node:test";
import { DomainError } from "../../src/services/erp/domain.ts";
import forge from "node-forge";
import {
  ambienteNfse,
  descricaoNotaParcelada,
  dividirNota,
  idDps,
  idPedidoCancelamento,
  codigoTributacaoNacional,
  emissaoDps,
  instanteBrasil,
  limitarEmissaoDps,
  lerCancelamentoAceito,
  lerNotaAutorizada,
  montarDps,
  montarEventoCancelamento,
  podeEmitirNfse,
  tituloDaNota,
  titulosDaNota,
  validarBaseSefin,
  type PedidoCancelamentoNfse,
  type PedidoNfse,
} from "../../src/services/erp/nfse-nacional.ts";
import { abrirPfx, aplicarCancelamento, aplicarNota, aplicarNotaNoTitulo, assinarDps, assinarEvento, certificadoDaEmissao, certificadoDaGestao, cookiesSessao, deveSeguirRedirecionamentoDanfse, enderecoDanfse, enderecoLoginDanfse, falhaPdfDanfse, hrefImpressaoNfse, incorporarXml, pdfDaPaginaNfse, pdfDanfse } from "../../server/nfse-nacional.ts";

const CLIENTE = "11111111-1111-4111-8111-111111111111";
const CENTRO = "22222222-2222-4222-8222-222222222222";
const CHAVE = "35488072250516724000160000000000002126046985535602";

function pedido(parcial: Partial<PedidoNfse> = {}): PedidoNfse {
  return {
    clienteId: CLIENTE,
    descricao: "Consultoria mensal",
    valor: "169,00",
    vencimento: "2026-11-20",
    centroId: CENTRO,
    forma: "boleto",
    banco: "Cora",
    documento: "19678493000141",
    nome: "Cliente da Silva",
    email: "financeiro@cliente.example",
    logradouro: "Rua das Flores",
    numero: "100",
    bairro: "Centro",
    cidade: "São Caetano do Sul",
    uf: "SP",
    cep: "09510-000",
    complemento: "",
    cMunTomador: "3548807",
    cMunPrestador: "3548807",
    cnpjPrestador: "50516724000160",
    inscricaoMunicipal: "",
    codigoServico: "170101",
    codigoMunicipal: "3360500",
    cNbs: "114011900",
    aliquota: "2,00",
    serie: "1",
    numeroDps: "100000000000001",
    emitidoEm: "2026-11-06T08:00:00-03:00",
    competencia: "2026-11-06",
    ambiente: 1,
    ...parcial,
  };
}

function xmlNota(): string {
  return "<NFSe><nNFSe>321</nNFSe><dhProc>2026-11-06T08:00:01-03:00</dhProc><vServ>169.00</vServ><xDescServ>Consultoria mensal</xDescServ></NFSe>";
}

describe("emissão no Emissor Nacional", () => {
  it("monta o id da DPS como o Emissor Nacional e não chama a rede", () => {
    assert.equal(idDps("3106200", "50516724000160", "1", "100000000000001"), "DPS310620025051672400016000001100000000000001");
    assert.match(idDps("3106200", "50516724000160", "1", "100000000000001"), /^DPS\d{42}$/);
    assert.equal(ambienteNfse("producao").ambiente, 1);
    assert.equal(ambienteNfse("2").base, "https://sefin.producaorestrita.nfse.gov.br/SefinNacional");
    assert.throws(() => ambienteNfse("valor-que-nao-pode-vazar"), (error: unknown) => error instanceof DomainError && !String(error.message).includes("valor-que-nao-pode-vazar"));
    assert.equal(validarBaseSefin("https://sefin.nfse.gov.br/SefinNacional"), "https://sefin.nfse.gov.br/SefinNacional");
    assert.throws(() => validarBaseSefin("https://exemplo.invalid/SefinNacional"), DomainError);
    const xml = montarDps(pedido());
    assert.match(xml, /Consultoria mensal/);
    assert.match(xml, /19678493000141/);
    assert.match(xml, /<vServ>169\.00<\/vServ>/);
    assert.match(xml, /versao="1.01"/);
    assert.match(xml, /<verAplic>ERP-AHR-1.0<\/verAplic>/);
    assert.match(xml, /<serie>1<\/serie>/);
    assert.match(xml, /<nDPS>100000000000001<\/nDPS>/);
    assert.match(xml, /<cTribNac>170101<\/cTribNac>/);
    assert.doesNotMatch(xml, /<cTribMun>/);
    assert.match(xml, /<cNBS>114011900<\/cNBS>/);
    assert.match(xml, /<opSimpNac>3<\/opSimpNac><regApTribSN>1<\/regApTribSN><regEspTrib>0<\/regEspTrib>/);
    assert.match(xml, /<pTotTribSN>2.00<\/pTotTribSN>/);
    assert.doesNotMatch(xml, /<email>/);
    assert.doesNotMatch(xml, /<IM>/);
    assert.doesNotMatch(xml, /indTotTrib/);
    assert.equal(codigoTributacaoNacional("17.01"), "170101");
    assert.equal(codigoTributacaoNacional("010601"), "010601");
    assert.match(montarDps(pedido({ codigoServico: "010601" })), /<cTribNac>010601<\/cTribNac>/);
    assert.match(xml, /<dhEmi>2026-11-06T08:00:00-03:00<\/dhEmi>/);
    assert.match(xml, /<dCompet>2026-11-06<\/dCompet>/);
    assert.match(montarDps(pedido({ numeroDps: "1" })), /<nDPS>1<\/nDPS>/);
    assert.doesNotMatch(montarDps(pedido({ inscricaoMunicipal: "12345678" })), /<IM>/);
    assert.match(montarDps(pedido({ codigoMunicipal: "020" })), /<cTribMun>020<\/cTribMun>/);
    assert.doesNotMatch(montarDps(pedido({ codigoMunicipal: "3360500" })), /<cTribMun>/);
    assert.equal(instanteBrasil(new Date("2026-11-06T11:00:00Z")).startsWith("2026-11-06T08:00:00"), true);
    const processamento = new Date("2026-12-07T13:00:00Z");
    const emissao = emissaoDps(processamento);
    assert.equal(emissao.competencia, "2026-12-07");
    assert.equal(emissao.emitidoEm, "2026-12-07T09:58:00-03:00");
    assert.ok(Date.parse(emissao.emitidoEm) <= processamento.getTime());
    const meiaNoite = emissaoDps(new Date("2026-12-07T03:00:30Z"));
    assert.equal(meiaNoite.emitidoEm, "2026-12-07T00:00:00-03:00");
    assert.equal(meiaNoite.competencia, "2026-12-07");
    const limitado = limitarEmissaoDps("2026-12-29T23:00:00-03:00", processamento);
    assert.equal(limitado.emitidoEm, "2026-12-07T09:58:00-03:00");
    assert.equal(limitado.competencia, "2026-12-07");
    assert.equal(limitarEmissaoDps("2026-11-06T08:00:00-03:00", processamento).emitidoEm, "2026-11-06T08:00:00-03:00");
    const notaFutura = montarDps(pedido({ vencimento: "2026-12-29", emitidoEm: "2026-12-29T23:00:00-03:00", competencia: "2026-12-29" }));
    const hoje = instanteBrasil(new Date()).slice(0, 10);
    assert.match(notaFutura, new RegExp(`<dhEmi>${hoje}T`));
    assert.match(notaFutura, new RegExp(`<dCompet>${hoje}</dCompet>`));
    assert.doesNotMatch(notaFutura, /2026-12-29/);
    const dhEmi = /<dhEmi>([^<]+)<\/dhEmi>/.exec(notaFutura)?.[1] ?? "";
    assert.ok(Date.parse(dhEmi) <= Date.now());
    const futuro = montarDps(pedido({ vencimento: "2026-11-02", competencia: "2026-11-02" }));
    assert.match(futuro, /<dCompet>2026-11-06<\/dCompet>/);
    assert.doesNotMatch(montarDps(pedido({ vencimento: "2026-12-20", competencia: "2026-12-20" })), /<dCompet>2026-12/);
  });

  it("rejeição não cria título; nota autorizada nasce com cliente, valor, número e descrição", async () => {
    const chamadas: string[] = [];
    const gravar = {
      async inserir(row: Record<string, unknown>) {
        chamadas.push(`inserir:${row.cliente_id}:${row.numero_nf}:${row.descricao}:${row.valor}:${row.status}`);
        return "33333333-3333-4333-8333-333333333333";
      },
      async faturar() {
        chamadas.push("faturar");
      },
      async inserirNfse(row: Record<string, unknown>) {
        chamadas.push(`nfse:${row.numero}:${row.emissor}:${row.id_externo}`);
      },
    };
    await assert.rejects(
      () => aplicarNota(gravar, pedido(), 400, JSON.stringify({ erros: [{ Codigo: "E001", Descricao: "DPS inválida" }] })),
      /recusou a nota/,
    );
    assert.deepEqual(chamadas, []);

    const corpo = JSON.stringify({
      chaveAcesso: CHAVE,
      nfseXmlGZipB64: gzipSync(Buffer.from(xmlNota())).toString("base64"),
    });
    assert.match(incorporarXml(corpo), /nNFSe/);
    const id = await aplicarNota(gravar, pedido(), 201, corpo);
    assert.equal(id, "33333333-3333-4333-8333-333333333333");
    assert.deepEqual(chamadas, [
      `inserir:${CLIENTE}:321:Consultoria mensal:169.00:previsto`,
      "faturar",
      `nfse:321:nacional:${CHAVE}`,
    ]);
    const nota = lerNotaAutorizada(201, incorporarXml(corpo), "Consultoria mensal", "169.00");
    const titulo = tituloDaNota(pedido(), nota);
    assert.equal(titulo.origem, "Emissor Nacional");
    assert.equal(titulo.numeroNf, "321");
    assert.equal(titulo.valorCents, 16900);
  });

  it("habilita Gerar NF no título previsto recém-gravado e grava a nota nele", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    assert.equal(podeEmitirNfse({ id, status: "previsto", nfse: null }), true);
    assert.equal(podeEmitirNfse({ id, status: "faturado", nfse: null }), true);
    assert.equal(podeEmitirNfse({ id: "", status: "previsto", nfse: null }), false);
    assert.equal(podeEmitirNfse(null), false);
    assert.equal(podeEmitirNfse({ id, status: "cancelado", nfse: null }), false);
    assert.equal(podeEmitirNfse({ id, status: "recebido", nfse: null }), false);
    assert.equal(podeEmitirNfse({ id, status: "previsto", nfse: { status: "informada" } }), false);
    assert.equal(podeEmitirNfse({ id, status: "previsto", nfse: { status: "cancelada" } }), true);

    const chamadas: string[] = [];
    const gravar = {
      async preparar(row: Record<string, unknown>) {
        chamadas.push(`preparar:${row.numero_nf}`);
      },
      async faturar(tituloId: string) {
        chamadas.push(`faturar:${tituloId}`);
      },
      async inserirNfse(row: Record<string, unknown>) {
        chamadas.push(`nfse:${row.conta_receber_id}:${row.numero}`);
      },
    };
    const corpo = JSON.stringify({
      chaveAcesso: CHAVE,
      nfseXmlGZipB64: gzipSync(Buffer.from(xmlNota())).toString("base64"),
    });
    await assert.rejects(
      () => aplicarNotaNoTitulo(gravar, id, pedido(), 400, JSON.stringify({ erros: [{ Codigo: "E001", Descricao: "DPS inválida" }] })),
      /recusou a nota/,
    );
    assert.deepEqual(chamadas, []);
    const gravado = await aplicarNotaNoTitulo(gravar, id, pedido(), 201, corpo);
    assert.equal(gravado, id);
    assert.deepEqual(chamadas, [`preparar:321`, `faturar:${id}`, `nfse:${id}:321`]);
  });

  it("abre o PFX com a senha e não devolve a senha no erro", () => {
    const senha = "senha-de-teste";
    const chaves = forge.pki.rsa.generateKeyPair(2048);
    const certificado = forge.pki.createCertificate();
    certificado.publicKey = chaves.publicKey;
    certificado.serialNumber = "01";
    certificado.validity.notBefore = new Date();
    certificado.validity.notAfter = new Date();
    certificado.validity.notAfter.setFullYear(certificado.validity.notBefore.getFullYear() + 1);
    const nome = [{ name: "commonName", value: "teste" }];
    certificado.setSubject(nome);
    certificado.setIssuer(nome);
    certificado.sign(chaves.privateKey);
    const asn1 = forge.pkcs12.toPkcs12Asn1(chaves.privateKey, [certificado], senha, { algorithm: "3des" });
    const pfx = Buffer.from(forge.asn1.toDer(asn1).getBytes(), "binary");
    const aberto = abrirPfx(pfx, senha);
    assert.match(aberto.chave, /BEGIN RSA PRIVATE KEY|BEGIN PRIVATE KEY/);
    assert.match(aberto.certificado, /BEGIN CERTIFICATE/);
    assert.throws(() => abrirPfx(pfx, `${senha}-errada`), (error: unknown) => error instanceof DomainError && !String(error.message).includes(senha));
  });

  it("usa o PFX configurado no Gestão e abre o formato antigo com openssl -legacy", () => {
    const dir = mkdtempSync(join(tmpdir(), "gestao-cert-"));
    const senha = "senha-de-teste";
    const pfx = join(dir, "certificado.pfx");
    const chave = join(dir, "key.pem");
    const cert = join(dir, "cert.pem");
    try {
      writeFileSync(join(dir, ".env"), `CERTIFICADO_A1=${pfx}\nCERTIFICADO_A1_SENHA=${senha}\n`);
      const achado = certificadoDaGestao(dir);
      assert.equal(achado?.caminho, pfx);
      assert.equal(achado?.senha, senha);
      const pedido = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", chave, "-out", cert, "-days", "2", "-nodes", "-subj", "/CN=teste"], { encoding: "utf8" });
      assert.equal(pedido.status, 0);
      const pacote = spawnSync("openssl", ["pkcs12", "-export", "-legacy", "-certpbe", "PBE-SHA1-RC2-40", "-keypbe", "PBE-SHA1-RC2-40", "-macalg", "SHA1", "-inkey", chave, "-in", cert, "-out", pfx, "-passout", `pass:${senha}`], { encoding: "utf8" });
      assert.equal(pacote.status, 0);
      const emissao = certificadoDaEmissao(dir, { NFSE_CERT_PATH: "/tmp/outro.pfx", NFSE_CERT_PASSWORD: "outra" });
      assert.equal(emissao.caminho, pfx);
      mkdirSync(join(dir, "vazio"));
      assert.throws(
        () => certificadoDaEmissao(join(dir, "vazio"), { NFSE_CERT_PATH: "/tmp/outro.pfx", NFSE_CERT_PASSWORD: "outra" }),
        (error: unknown) => error instanceof DomainError && !String(error.message).includes("outra"),
      );
      const semGestao = certificadoDaEmissao(join(dir, "nao-existe"), { NFSE_CERT_PATH: pfx, NFSE_CERT_PASSWORD: senha });
      assert.equal(semGestao.caminho, pfx);
      const aberto = abrirPfx(Buffer.from("nao-e-pfx"), senha, pfx);
      assert.match(aberto.chave, /BEGIN (RSA )?PRIVATE KEY/);
      assert.match(aberto.certificado, /BEGIN CERTIFICATE/);
      assert.throws(() => abrirPfx(Buffer.from("nao-e-pfx"), `${senha}-errada`, pfx), (error: unknown) => error instanceof DomainError && !String(error.message).includes(senha));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prefere o esocial.pfx do Gestão e entra no host do certificado", () => {
    const dir = mkdtempSync(join(tmpdir(), "gestao-esocial-"));
    const senha = "senha-esocial-teste";
    try {
      mkdirSync(join(dir, "secrets"));
      const pfx = join(dir, "secrets", "esocial.pfx");
      writeFileSync(pfx, "pfx");
      writeFileSync(join(dir, "secrets", "esocial.env"), `ESOCIAL_CERT_PASSWORD=${senha}\n`);
      writeFileSync(join(dir, ".env"), "NFSE_CERT_PATH=/tmp/erpahr.pfx\nNFSE_CERT_PASSWORD=outra-senha\n");
      const achado = certificadoDaGestao(dir);
      assert.equal(achado?.caminho, pfx);
      assert.equal(achado?.senha, senha);
      const emissao = certificadoDaEmissao(dir, { NFSE_CERT_PATH: "/tmp/erpahr.pfx", NFSE_CERT_PASSWORD: "outra-senha" });
      assert.equal(emissao.caminho, pfx);
      assert.equal(emissao.senha, senha);
      assert.equal(enderecoLoginDanfse(true), "https://certificado.nfse.gov.br/EmissorNacional/Certificado");
      assert.equal(enderecoLoginDanfse(false), "https://certificado.producaorestrita.nfse.gov.br/EmissorNacional/Certificado");
      const chaveNota = "2".repeat(50);
      assert.equal(enderecoDanfse(true, chaveNota), `https://www.nfse.gov.br/EmissorNacional/Notas/Visualizar/Index/${chaveNota}`);
      assert.equal(enderecoDanfse(false, chaveNota), `https://www.producaorestrita.nfse.gov.br/EmissorNacional/Notas/Visualizar/Index/${chaveNota}`);
      const pagina = `<a href="/EmissorNacional/Notas/Visualizar/Impressao?chave=${chaveNota}">chave</a><a href="/EmissorNacional/Notas/Visualizar/Impressao?chave=tok-en_abc&amp;origem=nota">Imprimir</a>`;
      assert.equal(hrefImpressaoNfse(pagina, enderecoDanfse(true, chaveNota)), "https://www.nfse.gov.br/EmissorNacional/Notas/Visualizar/Impressao?chave=tok-en_abc&origem=nota");
      assert.equal(hrefImpressaoNfse(`<a href="/EmissorNacional/Notas/Visualizar/Impressao?chave=${chaveNota}">só a chave</a>`, enderecoDanfse(true, chaveNota)), null);
      const origem = enderecoDanfse(true, chaveNota);
      assert.equal(deveSeguirRedirecionamentoDanfse(301, `https://www.nfse.gov.br/EmissorNacional/Notas/Download/DANFSe/${chaveNota}`, origem), true);
      assert.equal(deveSeguirRedirecionamentoDanfse(302, "https://www.nfse.gov.br/EmissorNacional/Login", "https://certificado.nfse.gov.br/EmissorNacional/Certificado"), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reconhece o PDF cru ou em base64 e descreve a falha sem a chave", () => {
    const cru = Buffer.from("%PDF-1.4\n%teste\n");
    assert.equal(pdfDanfse(cru)?.toString("utf8"), cru.toString("utf8"));
    const embrulhado = Buffer.from(JSON.stringify({ arquivo: { conteudo: cru.toString("base64") } }));
    assert.equal(pdfDanfse(embrulhado)?.subarray(0, 5).toString("utf8"), "%PDF-");
    assert.equal(pdfDanfse(Buffer.from("<html>senha-super-secreta</html>")), null);
    assert.deepEqual(cookiesSessao(["ASP.NET_SessionId=abc; path=/; HttpOnly", "ARRAffinity=zzz; Path=/"]), ["ASP.NET_SessionId=abc", "ARRAffinity=zzz"]);
    const chave = "1".repeat(50);
    const mensagem = falhaPdfDanfse([
      { url: `https://adn.nfse.gov.br/danfse/${chave}`, status: 404 },
      { url: `https://www.nfse.gov.br/EmissorNacional/Notas/Download/DANFSe/${chave}`, status: 200 },
    ]);
    assert.equal(mensagem, "O PDF da NFS-e não foi obtido (adn.nfse.gov.br/danfse HTTP 404; www.nfse.gov.br/EmissorNacional/Notas/Download/DANFSe HTTP 200).");
    assert.equal(mensagem.includes(chave), false);
    assert.equal(mensagem.includes("senha-super-secreta"), false);
    assert.equal(mensagem.includes("BEGIN"), false);
    const html = `<html><head><title>NFS-e | Emissor Nacional</title></head><body><table><tr><td>Prestador</td><td>AHR Consultoria</td></tr><tr><td>Servi&ccedil;o</td><td>S&atilde;o Caetano</td></tr><tr><td>Valor</td><td>R$ 169,00</td></tr></table></body></html>`;
    const pdf = pdfDaPaginaNfse(html);
    assert.ok(pdf);
    assert.equal(pdf.subarray(0, 5).toString("utf8"), "%PDF-");
    const texto = pdf.toString("latin1");
    assert.match(texto, /AHR Consultoria/);
    assert.match(texto, /S\\343o Caetano/);
    assert.match(texto, /169,00/);
    assert.equal(pdfDaPaginaNfse("<html><head><title>NFS-e | Portal Contribuinte</title></head><body><input type=\"password\"></body></html>"), null);
    assert.equal(pdfDaPaginaNfse(""), null);
  });

  it("assina a DPS sem enviar", () => {
    const par = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const chave = par.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const certificado = par.publicKey.export({ type: "spki", format: "pem" }).toString();
    const assinado = assinarDps(montarDps(pedido()), chave, certificado);
    assert.match(assinado, /<Signature/);
    assert.match(assinado, /Consultoria mensal/);
  });
});

function cancelamento(parcial: Partial<PedidoCancelamentoNfse> = {}): PedidoCancelamentoNfse {
  return {
    chave: CHAVE,
    cnpjAutor: "50.516.724/0001-60",
    motivo: "1",
    justificativa: "Erro na descrição do serviço prestado",
    ambiente: 1,
    emitidoEm: "2026-11-11T08:15:00-03:00",
    ...parcial,
  };
}

describe("evento de cancelamento da NFS-e", () => {
  it("monta o XML 101101 do leiaute v1.01 sem chamar a Sefin", () => {
    const id = idPedidoCancelamento(CHAVE);
    assert.equal(id, `PRE${CHAVE}101101`);
    assert.match(id, /^PRE\d{56}$/);
    const xml = montarEventoCancelamento(cancelamento());
    assert.match(xml, /<pedRegEvento xmlns="http:\/\/www.sped.fazenda.gov.br\/nfse" versao="1.01">/);
    assert.match(xml, new RegExp(`<infPedReg Id="${id}">`));
    assert.match(xml, /<tpAmb>1<\/tpAmb><verAplic>ERP-AHR-1.0<\/verAplic><dhEvento>2026-11-11T08:15:00-03:00<\/dhEvento>/);
    assert.match(xml, /<CNPJAutor>50516724000160<\/CNPJAutor>/);
    assert.match(xml, new RegExp(`<chNFSe>${CHAVE}<\\/chNFSe>`));
    assert.match(xml, /<e101101><xDesc>Cancelamento de NFS-e<\/xDesc><cMotivo>1<\/cMotivo><xMotivo>Erro na descrição do serviço prestado<\/xMotivo><\/e101101>/);
    assert.doesNotMatch(xml, /nPedRegEvento|<tpEvento>/);
    const servico = montarEventoCancelamento(cancelamento({ motivo: "2", justificativa: "O serviço desta nota não foi prestado" }));
    assert.match(servico, /<cMotivo>2<\/cMotivo><xMotivo>O serviço desta nota não foi prestado<\/xMotivo>/);
    const escapado = montarEventoCancelamento(cancelamento({ justificativa: "Erro <na> emissão & \"nota\" do cliente" }));
    assert.match(escapado, /<xMotivo>Erro &lt;na&gt; emissão &amp; &quot;nota&quot; do cliente<\/xMotivo>/);
    assert.throws(() => montarEventoCancelamento(cancelamento({ justificativa: "curta demais" })), /15 caracteres/);
    assert.throws(() => montarEventoCancelamento({ ...cancelamento(), motivo: "9" }), /motivo/);
    assert.throws(() => montarEventoCancelamento(cancelamento({ chave: "123" })), /chave de acesso/);
  });

  it("assina o evento sem enviar e só grava quando o portal aceita", async () => {
    const par = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const chave = par.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const certificado = par.publicKey.export({ type: "spki", format: "pem" }).toString();
    const xml = montarEventoCancelamento(cancelamento());
    const assinado = assinarEvento(xml, chave, certificado);
    assert.match(assinado, /<Signature/);
    assert.match(assinado, new RegExp(`URI="#PRE${CHAVE}101101"`));
    assert.match(assinado, /<e101101>/);
    assert.match(assinado, /<cMotivo>1<\/cMotivo>/);
    assert.doesNotMatch(assinado, /sefin\.nfse\.gov\.br/);

    let gravou = false;
    const recusa = JSON.stringify({ erro: [{ Codigo: "E0840", Descricao: "Evento de cancelamento não permitido" }] });
    await assert.rejects(() => aplicarCancelamento(async () => {
      gravou = true;
    }, 400, recusa), (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.match(error.message, /E0840/);
      assert.match(error.message, /Evento de cancelamento não permitido/);
      return true;
    });
    assert.equal(gravou, false);
    assert.throws(() => lerCancelamentoAceito(201, JSON.stringify({ eventoXml: "<pedRegEvento></pedRegEvento>" })), /recusou o cancelamento/);
    assert.doesNotThrow(() => lerCancelamentoAceito(201, JSON.stringify({ eventoXml: "<nfse:e101101 xmlns:nfse=\"http://www.sped.fazenda.gov.br/nfse\"></nfse:e101101>" })));

    const evento = `<pedRegEvento><infPedReg><e101101><xDesc>Cancelamento de NFS-e</xDesc></e101101></infPedReg></pedRegEvento>`;
    await aplicarCancelamento(async () => {
      gravou = true;
    }, 201, JSON.stringify({ eventoXmlGZipB64: gzipSync(Buffer.from(evento)).toString("base64") }));
    assert.equal(gravou, true);
  });
});

describe("parcelas da NFS-e", () => {
  const parcelas = [
    { valor: "100,00", vencimento: "2026-11-20" },
    { valor: "69,00", vencimento: "2026-12-20" },
  ];

  it("uma parcela mantém o valor cheio e a descrição do serviço", () => {
    const uma = dividirNota({ valor: "169,00", vencimento: "2026-11-20" });
    assert.equal(uma.valorCents, 16900);
    assert.deepEqual(uma.parcelas, [{ valorCents: 16900, vencimento: "2026-11-20" }]);
    assert.equal(descricaoNotaParcelada("Consultoria mensal", uma.parcelas), "Consultoria mensal");
    const explicita = dividirNota({ valor: "169,00", vencimento: "2026-11-01", parcelas: [{ valor: "169,00", vencimento: "2026-11-20" }] });
    assert.equal(explicita.parcelas[0].valorCents, 16900);
    assert.equal(descricaoNotaParcelada("Consultoria mensal", explicita.parcelas), "Consultoria mensal");
    assert.throws(() => dividirNota({ valor: "169,00", vencimento: "2026-11-20", parcelas: [{ valor: "100,00", vencimento: "2026-11-20" }] }), /soma das parcelas/);
  });

  it("soma as parcelas no valor da nota e descreve valor e vencimento de cada uma", () => {
    const divisao = dividirNota({ valor: "169,00", vencimento: "2026-11-20", parcelas });
    assert.equal(divisao.valorCents, 16900);
    assert.equal(divisao.parcelas.reduce((total, parcela) => total + parcela.valorCents, 0), divisao.valorCents);
    const centavos = dividirNota({
      valor: "169,00",
      vencimento: "2026-11-20",
      parcelas: [
        { valor: "56,33", vencimento: "2026-11-20" },
        { valor: "56,33", vencimento: "2026-12-20" },
        { valor: "56,34", vencimento: "2027-01-20" },
      ],
    });
    assert.equal(centavos.parcelas.reduce((total, parcela) => total + parcela.valorCents, 0), 16900);
    const texto = descricaoNotaParcelada("Consultoria mensal", divisao.parcelas);
    assert.match(texto, /^Consultoria mensal Valor dividido em 2 parcelas: /);
    assert.match(texto, /1\) R\$ 100,00 com vencimento em 20\/11\/2026/);
    assert.match(texto, /2\) R\$ 69,00 com vencimento em 20\/12\/2026/);
    const xml = montarDps(pedido({ valor: "169,00", parcelas }));
    assert.equal(xml.split("Valor dividido").length - 1, 1);
    assert.match(xml, /<vServ>169\.00<\/vServ>/);
    assert.match(xml, /20\/11\/2026/);
    assert.match(xml, /20\/12\/2026/);
    assert.throws(
      () => dividirNota({ valor: "169,00", vencimento: "2026-11-20", parcelas: [{ valor: "100,00", vencimento: "2026-11-20" }, { valor: "100,00", vencimento: "2026-12-20" }] }),
      /soma das parcelas/,
    );
    assert.throws(() => dividirNota({ valor: "10,00", vencimento: "2026-11-20", parcelas: [{ valor: "0,00", vencimento: "2026-11-20" }, { valor: "10,00", vencimento: "2026-12-20" }] }), /parcela 1/);
  });

  it("nota autorizada abre um título por parcela, com a mesma chave e o valor cheio na NFS-e", async () => {
    const chamadas: string[] = [];
    const gravar = {
      async inserir(row: Record<string, unknown>) {
        chamadas.push(`inserir:${row.parcela}/${row.quantidade_parcelas}:${row.descricao}:${row.valor}:${row.vencimento}`);
        return `33333333-3333-4333-8333-33333333333${row.parcela}`;
      },
      async faturar() {
        chamadas.push("faturar");
      },
      async inserirNfse(row: Record<string, unknown>) {
        chamadas.push(`nfse:${row.valor}:${row.vencimento}:${row.id_externo}:${row.numero}`);
      },
    };
    const corpo = JSON.stringify({ chaveAcesso: CHAVE, nfseXmlGZipB64: gzipSync(Buffer.from(xmlNota())).toString("base64") });
    await assert.rejects(
      () => aplicarNota(gravar, pedido({ parcelas: [{ valor: "100,00", vencimento: "2026-11-20" }, { valor: "50,00", vencimento: "2026-12-20" }] }), 201, corpo),
      /soma das parcelas/,
    );
    assert.deepEqual(chamadas, []);

    const id = await aplicarNota(gravar, pedido({ valor: "169,00", parcelas }), 201, corpo);
    assert.equal(id, "33333333-3333-4333-8333-333333333331");
    assert.deepEqual(chamadas, [
      "inserir:1/2:Consultoria mensal · Parcela 1/2:100.00:2026-11-20",
      "faturar",
      `nfse:169.00:2026-11-20:${CHAVE}:321`,
      "inserir:2/2:Consultoria mensal · Parcela 2/2:69.00:2026-12-20",
      "faturar",
      `nfse:169.00:2026-12-20:${CHAVE}:321`,
    ]);
    const nota = lerNotaAutorizada(201, incorporarXml(corpo), "Consultoria mensal", "169.00");
    const titulos = titulosDaNota(pedido({ valor: "169,00", parcelas }), nota);
    assert.equal(titulos.reduce((total, titulo) => total + titulo.valorCents, 0), nota.valorCents);
    assert.ok(titulos.every((titulo) => titulo.nfse.chave === CHAVE && titulo.nfse.valorCents === nota.valorCents && titulo.numeroNf === "321"));
    assert.equal(tituloDaNota(pedido(), nota).valorCents, 16900);
    assert.equal(tituloDaNota(pedido(), nota).quantidadeParcelas, 1);
  });
});
