import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AvisoConsulta, Campo, Pill, TituloPagina, dataBr, reais, rotulo } from "@/components/erp/apresentacao";
import { carregarFluxo } from "@/services/erp/api";
import { agruparFluxo, bloqueioConsulta, filtrarMovimentos, periodoMesAtual, type FiltroFluxo } from "@/services/erp/domain";

export function FluxoPage() {
  const [sugerido] = useState(() => periodoMesAtual());
  const [inicio, setInicio] = useState(sugerido.inicio);
  const [fim, setFim] = useState(sugerido.fim);
  const [tipo, setTipo] = useState<FiltroFluxo["tipo"]>("todos");
  const [status, setStatus] = useState<FiltroFluxo["status"]>("todos");
  const bloqueio = bloqueioConsulta(inicio, fim);
  const fluxo = useQuery({
    queryKey: ["erp", "fluxo", inicio, fim],
    queryFn: () => carregarFluxo(inicio, fim),
    enabled: bloqueio === null,
  });
  const grupos = useMemo(
    () => agruparFluxo(filtrarMovimentos(fluxo.data?.movimentos ?? [], { tipo, status })),
    [fluxo.data?.movimentos, tipo, status],
  );
  const totais = bloqueio === null ? fluxo.data?.totais : undefined;
  const saldo = bloqueio === null ? fluxo.data?.saldoPeriodo : undefined;

  return (
    <div className="space-y-6">
      <TituloPagina
        titulo="Fluxo de caixa"
        descricao="O previsto usa o vencimento dos títulos em aberto e das contas a pagar. O realizado usa a data do recebimento, pelo valor recebido, e a data do pagamento, pelo valor da conta. O saldo é o do período. Registrar nota ou boleto não mexe no caixa."
      />
      <div className="flex flex-wrap gap-4">
        <Campo label="Data início">
          <Input type="date" required className="max-w-xs" value={inicio} onChange={(e) => setInicio(e.target.value)} />
        </Campo>
        <Campo label="Data fim">
          <Input type="date" required className="max-w-xs" value={fim} onChange={(e) => setFim(e.target.value)} />
        </Campo>
      </div>
      {bloqueio === "incompleto" && <p className="text-sm text-muted-foreground">Informe a data início e a data fim.</p>}
      {bloqueio === "invalido" && <p className="text-sm text-destructive">Data inválida.</p>}
      {bloqueio === "invertido" && <p className="text-sm text-destructive">O fim do período não pode ser antes do início.</p>}
      {bloqueio === null && <p className="text-sm text-muted-foreground">Período: {dataBr(inicio)} a {dataBr(fim)}, inclusive.</p>}
      <AvisoConsulta erro={bloqueio === null ? fluxo.error : null} />
      {totais && saldo && (
        <div className="space-y-3">
          <h2 className="font-medium">Saldo do período</h2>
          <div className="grid gap-3 md:grid-cols-2">
            <Card>
              <CardContent className="py-4">
                <div className="text-sm text-muted-foreground">Previsto</div>
                <div>Entradas {reais(totais.previstoEntradas)}</div>
                <div>Saídas {reais(totais.previstoSaidas)}</div>
                <div className="font-medium">Saldo do período {reais(saldo.previsto)}</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-4">
                <div className="text-sm text-muted-foreground">Realizado</div>
                <div>Entradas {reais(totais.realizadoEntradas)}</div>
                <div>Saídas {reais(totais.realizadoSaidas)}</div>
                <div className="font-medium">Saldo do período {reais(saldo.realizado)}</div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
      <div className="space-y-3">
        <h2 className="font-medium">Movimentos</h2>
        <div className="flex flex-wrap gap-4">
          <Campo label="Tipo">
            <Select value={tipo} onValueChange={(valor) => setTipo(valor as FiltroFluxo["tipo"])}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                <SelectItem value="entrada">Entrada</SelectItem>
                <SelectItem value="saida">Saída</SelectItem>
              </SelectContent>
            </Select>
          </Campo>
          <Campo label="Status">
            <Select value={status} onValueChange={(valor) => setStatus(valor as FiltroFluxo["status"])}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                <SelectItem value="previsto">Previsto</SelectItem>
                <SelectItem value="realizado">Realizado</SelectItem>
              </SelectContent>
            </Select>
          </Campo>
        </div>
        {grupos.map((grupo) => (
          <section key={`${grupo.tipo}-${grupo.status}`} className="space-y-2">
            <h3 className="text-sm font-medium">{rotulo(grupo.tipo)} · {rotulo(grupo.status)} · {reais(grupo.total)}</h3>
            <div className="grid gap-2">
              {grupo.movimentos.map((movimento, index) => (
                <Card key={`${movimento.data}-${movimento.descricao}-${index}`}>
                  <CardContent className="py-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-medium">{movimento.descricao}</div>
                      <div className="text-xs text-muted-foreground">{dataBr(movimento.data)} · {rotulo(movimento.natureza)}</div>
                    </div>
                    <div className="text-right">
                      <div>{reais(movimento.valor)}</div>
                      <Pill valor={movimento.situacao} />
                      <div className="text-xs text-muted-foreground">{rotulo(movimento.origem === "receber" ? "receber" : "pagar")}</div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        ))}
        {bloqueio === null && fluxo.data && grupos.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {tipo === "todos" && status === "todos" ? "Nenhum movimento neste período." : "Nenhum movimento neste filtro."}
          </p>
        )}
      </div>
    </div>
  );
}
