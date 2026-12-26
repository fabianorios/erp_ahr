import { formatBrl } from "@/services/erp/domain";
import { ehSimples, NOMES_RETENCOES, REGIMES, type CalculoFiscal } from "@/services/erp/portal-global";

export function ResumoFiscal({ c }: { c: CalculoFiscal }) {
  const simples = ehSimples(c.periodo.regime_ahr);
  const linha = (nome: string, valor: number, forte = false) => (
    <div key={nome} className={`flex justify-between gap-3 border-b py-1.5 ${forte ? "font-semibold" : ""}`}>
      <dt>{nome}</dt><dd className="whitespace-nowrap">{formatBrl(Math.round(valor))}</dd>
    </div>
  );
  const retencoes = (Object.keys(NOMES_RETENCOES) as (keyof typeof NOMES_RETENCOES)[]).filter((k) => c.retencoes[k] > 0);
  return (
    <div className="grid min-w-0 gap-3 text-sm">
      <p className="text-muted-foreground">
        {c.periodo.regime_ahr ? REGIMES[c.periodo.regime_ahr] : "Regime não definido"} · {c.periodo.nome}
        {c.periodo.confirmado ? "" : " · regras fiscais ainda não confirmadas"}
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        <dl>
          {linha("Vendas aos clientes finais", c.vendas_centavos)}
          {linha("Participação da Acesys", c.participacao_acesys_centavos)}
          {linha("Faturamento bruto da AHR", c.valor_bruto_centavos, true)}
          {linha("Base sem CBS e IBS", c.base_centavos)}
          {retencoes.map((k) => linha(`Retenção de ${NOMES_RETENCOES[k]}`, c.retencoes[k]))}
          {linha("Líquido a cobrar da Acesys", c.valor_liquido_centavos, true)}
        </dl>
        <dl>
          {simples && linha("DAS do Simples Nacional", c.das)}
          {(!simples || c.periodo.cbs_efetivo) && <>
            {linha("CBS", c.cbs)}
            {linha("IBS", c.ibs)}
          </>}
          {!simples && <>
            {linha("PIS", c.pis)}
            {linha("Cofins", c.cofins)}
            {linha("ISS", c.iss)}
            {linha("IRPJ", c.irpj)}
            {linha("CSLL", c.csll)}
            {c.cprb > 0 && linha("CPRB", c.cprb)}
          </>}
          {linha("Créditos tributários estimados", c.credito_cbs + c.credito_ibs + c.credito_pis_cofins)}
          {linha("Impostos líquidos estimados", c.impostos_centavos, true)}
        </dl>
        <dl>
          {linha("Custos dos fornecedores", c.custo_centavos)}
          {linha("Despesas adicionais", c.despesas_centavos)}
          {linha("Lucro estimado da AHR", c.lucro_centavos, true)}
          {linha("Crédito estimado da Acesys", c.credito_acesys_centavos)}
          {c.split_cbs + c.split_ibs > 0 && linha("Split payment estimado", c.split_cbs + c.split_ibs)}
        </dl>
      </div>
      <p className="text-xs text-muted-foreground">As retenções reduzem o valor recebido e são compensadas na apuração dos impostos; elas não são descontadas novamente do lucro.</p>
      {c.avisos?.map((a) => <p key={a} className="text-amber-800">{a}</p>)}
    </div>
  );
}
