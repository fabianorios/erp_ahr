import { DomainError, formatBrl } from "./domain.ts";
import {
  ehSimples, ehSimplesUnificado, type CalculoFiscal, type ConfiguracaoGlobal, type FiscalProduto, type Regime,
} from "./portal-global.ts";

export type FiscalNfse = {
  leiaute: "1.01" | "1.02";
  regime: Regime;
  competencia: string | null;
  municipio: string;
  fiscal: FiscalProduto;
  calculo: CalculoFiscal;
  informar_aliquota_iss: boolean;
  destacar_ibs_cbs: boolean;
};

export function criarFiscalNfse(
  c: ConfiguracaoGlobal, calculo: CalculoFiscal, fiscal: FiscalProduto, competencia: string | null,
): FiscalNfse {
  const regime = calculo.periodo.regime_ahr;
  if (!regime) throw new DomainError("Defina o regime tributário da AHR antes de emitir a NFS-e.");
  return {
    leiaute: c.nfse.leiaute,
    regime,
    competencia,
    municipio: c.municipio_ahr,
    fiscal,
    calculo,
    informar_aliquota_iss: c.nfse.informar_aliquota_iss,
    destacar_ibs_cbs: !ehSimplesUnificado(regime) || c.nfse.destacar_ibs_cbs_simples,
  };
}

const v = (centavos: number) => (Math.max(0, Math.round(centavos)) / 100).toFixed(2);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function aplicarFiscalNaDps(dps: string, f: FiscalNfse): string {
  const c = f.calculo;
  const p = c.periodo;
  const r = c.retencoes;
  const simples = ehSimples(f.regime);
  let x = dps;
  const trocar = (alvo: string | RegExp, novo: string) => {
    const antes = x;
    x = x.replace(alvo, () => novo);
    if (x === antes && !antes.includes(novo)) throw new DomainError("Não foi possível montar os dados fiscais da NFS-e.");
  };

  if (f.leiaute === "1.02") {
    trocar('<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">', '<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">');
    trocar("<tpEmit>1</tpEmit>", "<tpEmit>1</tpEmit><finNFSe>0</finNFSe>");
    trocar("</toma>", "</toma><indDest>0</indDest>");
    const servico = /<xDescServ>([\s\S]*?)<\/xDescServ><cNBS>([^<]*)<\/cNBS>/.exec(x);
    if (!servico) throw new DomainError("Não foi possível montar o serviço da NFS-e.");
    trocar(servico[0], `<cNBS>${servico[2]}</cNBS><xDescServ>${servico[1]}</xDescServ>`);
  }
  if (f.competencia) trocar(/<dCompet>[^<]*<\/dCompet>/, `<dCompet>${f.competencia}</dCompet>`);

  // No Simples híbrido, os demais tributos continuam no DAS; CBS e IBS vão no grupo próprio.
  const regime = simples
    ? "<opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN>"
    : "<opSimpNac>1</opSimpNac>";
  trocar(/<regTrib>[\s\S]*?<\/regTrib>/, `<regTrib>${regime}<regEspTrib>0</regEspTrib></regTrib>`);

  const municipal = c.base_centavos > 0 ? c.iss / c.base_centavos * 100 : p.iss_percentual;
  const aliquotaIss = (f.fiscal.iss_percentual ?? municipal).toFixed(2);
  trocar(/<tribMun>[\s\S]*?<\/tribMun>/,
    `<tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>${r.iss > 0 ? 2 : 1}</tpRetISSQN>` +
    (f.informar_aliquota_iss ? `<pAliq>${aliquotaIss}</pAliq>` : "") + "</tribMun>");

  const chave = `${r.pis > 0 ? 1 : 0}${r.cofins > 0 ? 1 : 0}${r.csll > 0 ? 1 : 0}`;
  const tipos: Record<string, number> = {
    "000": 0, "111": 3, "110": 4, "100": 5, "010": 6, "011": 7, "001": 8, "101": 9,
  };
  let federal = "";
  const temPisCofins = !simples && !p.cbs_efetivo;
  if (temPisCofins || r.pis > 0 || r.cofins > 0 || r.csll > 0) {
    const pis = f.regime === "lucro_real" ? p.pis_real_percentual : p.pis_presumido_percentual;
    const cofins = f.regime === "lucro_real" ? p.cofins_real_percentual : p.cofins_presumido_percentual;
    federal += "<piscofins>" + (temPisCofins
      ? `<CST>01</CST><vBCPisCofins>${v(c.valor_bruto_centavos)}</vBCPisCofins>` +
        `<pAliqPis>${pis.toFixed(2)}</pAliqPis><pAliqCofins>${cofins.toFixed(2)}</pAliqCofins>` +
        `<vPis>${v(c.pis)}</vPis><vCofins>${v(c.cofins)}</vCofins>`
      : "<CST>00</CST>") +
      `<tpRetPisCofins>${tipos[chave]}</tpRetPisCofins></piscofins>`;
  }
  if (r.inss > 0) federal += `<vRetCP>${v(r.inss)}</vRetCP>`;
  if (r.irrf > 0) federal += `<vRetIRRF>${v(r.irrf)}</vRetIRRF>`;
  // NT 007: vRetCSLL reúne PIS, Cofins e CSLL retidos.
  const contribuicoes = r.csll + r.pis + r.cofins;
  if (contribuicoes > 0) federal += `<vRetCSLL>${v(contribuicoes)}</vRetCSLL>`;

  let totais: string;
  if (simples) {
    const aliquota = c.aliquota_simples_percentual ?? 0;
    totais = `<totTrib><pTotTribSN>${aliquota.toFixed(2)}</pTotTribSN></totTrib>`;
  } else {
    const fed = c.pis + c.cofins + c.cbs + c.irpj + c.csll + c.cprb;
    totais = `<totTrib><vTotTrib><vTotTribFed>${v(fed)}</vTotTribFed><vTotTribEst>0.00</vTotTribEst>` +
      `<vTotTribMun>${v(c.iss + c.ibs)}</vTotTribMun></vTotTrib></totTrib>`;
  }
  trocar(/<totTrib>[\s\S]*?<\/totTrib>/, (federal ? `<tribFed>${federal}</tribFed>` : "") + totais);

  const info: string[] = [];
  if (f.destacar_ibs_cbs) {
    const reducao = 1 - f.fiscal.reducao_cbs_ibs_percentual / 100;
    let cbs = c.cbs, ibs = c.ibs;
    if (!p.cbs_efetivo && !simples) {
      // Em teste, CBS e IBS são apenas informativos.
      const base = c.valor_bruto_centavos - c.iss - c.pis - c.cofins;
      cbs = Math.round(Math.max(0, base) * p.cbs_percentual / 100 * reducao);
      ibs = Math.round(Math.max(0, base) * p.ibs_percentual / 100 * reducao);
    }
    info.push(`${p.cbs_efetivo ? "" : "Tributos em fase de teste: "}CBS estimada ${formatBrl(cbs)}; IBS estimado ${formatBrl(ibs)}.`);
    const grupo = `<CST>${f.fiscal.cst}</CST><cClassTrib>${f.fiscal.classificacao_tributaria}</cClassTrib>`;
    const ibscbs = f.leiaute === "1.02"
      ? `<IBSCBS><indFinal>0</indFinal><cIndOp>${f.fiscal.indicador_operacao}</cIndOp><valores><trib>${grupo}</trib></valores></IBSCBS>`
      : `<IBSCBS><finNFSe>0</finNFSe><indFinal>0</indFinal><cIndOp>${f.fiscal.indicador_operacao}</cIndOp><indDest>0</indDest><valores><trib><gIBSCBS>${grupo}</gIBSCBS></trib></valores></IBSCBS>`;
    trocar("</infDPS>", ibscbs + "</infDPS>");
  }
  if (c.retencoes_centavos > 0) {
    const nomes = { irrf: "IRRF", csll: "CSLL", pis: "PIS", cofins: "Cofins", iss: "ISS", inss: "INSS" } as const;
    const partes = (Object.keys(nomes) as (keyof typeof nomes)[])
      .filter((k) => r[k] > 0).map((k) => `${nomes[k]} ${formatBrl(r[k])}`);
    info.push(`Retenções: ${partes.join("; ")}. Valor líquido: ${formatBrl(c.valor_liquido_centavos)}.`);
  }
  if (info.length) trocar("</serv>", `<infoCompl><xInfComp>${esc(info.join(" "))}</xInfComp></infoCompl></serv>`);
  return x;
}
