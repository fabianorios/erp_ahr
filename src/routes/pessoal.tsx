import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AvisoConsulta, Campo, CampoDinheiro, Pill, TituloPagina, executar, mesAtual, reais, reaisInput } from "@/components/erp/apresentacao";
import { useAuth } from "@/lib/auth-context";
import { excluirCusto, listarCentros, listarColaboradores, obterCusto, salvarCusto, salvarRateio, type Centro } from "@/services/erp/api";
import { formatPercentBp, percentToBp, rotuloCentroCusto, validarCusto, valorRateado } from "@/services/erp/domain";

type LinhaForm = { centroId: string; percentual: string; centroNome: string; centroCodigo: string };

function textoPercentual(bp: number): string {
  if (bp < 0) return `-${formatPercentBp(Math.abs(bp))}`;
  return formatPercentBp(bp);
}

function resumoRateio(linhas: LinhaForm[]): { soma: number; fecha: boolean } {
  let soma = 0;
  let completo = linhas.length > 0;
  const vistos = new Set<string>();
  for (const linha of linhas) {
    if (!linha.centroId || vistos.has(linha.centroId)) completo = false;
    if (linha.centroId) vistos.add(linha.centroId);
    try {
      const bp = percentToBp(linha.percentual);
      if (bp <= 0 || bp > 10000) completo = false;
      else soma += bp;
    } catch {
      completo = false;
    }
  }
  return { soma, fecha: completo && soma === 10000 };
}

function textoCentro(centro: Pick<Centro, "codigo" | "nome" | "ativo">): string {
  const base = rotuloCentroCusto(centro.codigo, centro.nome) || centro.nome;
  return centro.ativo ? base : `${base} (inativo)`;
}

function textoLinhaFechada(linha: LinhaForm, centros: Centro[]): string {
  if (linha.centroNome || linha.centroCodigo) return rotuloCentroCusto(linha.centroCodigo, linha.centroNome) || "Centro";
  const centro = centros.find((item) => item.id === linha.centroId);
  if (centro) return rotuloCentroCusto(centro.codigo, centro.nome) || centro.nome;
  return "Centro";
}

export function PessoalPage() {
  const { canEdit } = useAuth();
  const qc = useQueryClient();
  const [colaboradorId, setColaboradorId] = useState("");
  const [mes, setMes] = useState(mesAtual);
  const [salario, setSalario] = useState("0,00");
  const [encargos, setEncargos] = useState("0,00");
  const [beneficios, setBeneficios] = useState("0,00");
  const [linhas, setLinhas] = useState<LinhaForm[]>([]);
  const colaboradores = useQuery({ queryKey: ["erp", "colaboradores"], queryFn: listarColaboradores });
  const centros = useQuery({ queryKey: ["erp", "centros"], queryFn: listarCentros });
  const custo = useQuery({
    queryKey: ["erp", "custo", colaboradorId, mes],
    queryFn: () => obterCusto(colaboradorId, mes),
    enabled: Boolean(colaboradorId),
  });
  const listaCentros = centros.data ?? [];
  const destinos = listaCentros.filter((centro) => centro.ativo && centro.tipo !== "financeiro");
  const chave = custo.data ? `${custo.data.id}:${custo.data.status}` : `novo:${colaboradorId}:${mes}`;

  useEffect(() => {
    if (custo.data) {
      setSalario(reaisInput(custo.data.salario));
      setEncargos(reaisInput(custo.data.encargos));
      setBeneficios(reaisInput(custo.data.beneficios));
      setLinhas(custo.data.linhas);
      return;
    }
    setSalario("0,00");
    setEncargos("0,00");
    setBeneficios("0,00");
    setLinhas([]);
  }, [chave, custo.data]);

  const fechado = custo.data?.status === "fechado";
  let total = 0;
  try {
    total = validarCusto({ salario, encargos, beneficios, competencia: mes }).total;
  } catch {
    total = 0;
  }
  const { soma, fecha } = resumoRateio(linhas);
  const centrosOk = linhas.every((linha) => {
    const centro = listaCentros.find((item) => item.id === linha.centroId);
    return Boolean(centro && centro.ativo && centro.tipo !== "financeiro");
  });
  const podeFechar = fecha && centrosOk;
  const pessoas = colaboradores.data ?? [];

  const recarregar = async () => {
    await qc.invalidateQueries({ queryKey: ["erp"] });
  };

  const gravar = (fechar: boolean) =>
    executar(async () => {
      const id = await salvarCusto({
        id: custo.data?.id ?? null,
        colaboradorId,
        competencia: mes,
        salario,
        encargos,
        beneficios,
        status: custo.data?.status ?? null,
      });
      await salvarRateio({
        custoId: id,
        status: custo.data?.status ?? "rascunho",
        total,
        fechar,
        linhas: linhas.map((linha) => {
          const centro = listaCentros.find((item) => item.id === linha.centroId);
          return {
            centroId: linha.centroId,
            percentual: linha.percentual,
            tipoCentro: centro?.tipo ?? "indireto",
            ativo: centro?.ativo === true,
          };
        }),
      });
      await recarregar();
    }, fechar ? "Custo fechado" : "Custo salvo");

  const titulo = (
    <TituloPagina
      titulo="Custo de pessoal"
      descricao="Escolha uma pessoa já marcada como colaborador em Pessoas e a competência. O total é a soma de salário, encargos e benefícios."
    />
  );

  if (colaboradores.isLoading) {
    return (
      <div className="space-y-6">
        {titulo}
        <p className="text-sm text-muted-foreground">Carregando…</p>
      </div>
    );
  }

  if (colaboradores.error) {
    return (
      <div className="space-y-6">
        {titulo}
        <AvisoConsulta erro={colaboradores.error} />
      </div>
    );
  }

  if (pessoas.length === 0) {
    return (
      <div className="space-y-6">
        {titulo}
        <div className="overflow-x-auto rounded-lg border border-border">
          <p className="px-3 py-4 text-sm text-muted-foreground">
            Nenhuma pessoa marcada como colaborador. Em Pessoas, marque o tipo Colaborador e grave.
          </p>
        </div>
        <Button asChild variant="outline">
          <Link to="/pessoas">Abrir Pessoas</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {titulo}
      <AvisoConsulta erro={centros.error ?? custo.error} />
      <p className="text-sm text-muted-foreground">Um custo por pessoa em cada competência.</p>
      <div className="grid gap-3 md:grid-cols-2">
        <Campo label="Pessoa">
          <Select value={colaboradorId || undefined} onValueChange={setColaboradorId}>
            <SelectTrigger><SelectValue placeholder="Escolha" /></SelectTrigger>
            <SelectContent>
              {pessoas.map((pessoa) => (
                <SelectItem key={pessoa.id} value={pessoa.id}>{pessoa.nome}{pessoa.ativo ? "" : " (inativo)"}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Campo>
        <Campo label="Competência">
          <Input type="month" value={mes} onChange={(e) => setMes(e.target.value)} />
        </Campo>
      </div>
      {colaboradorId && (
        <Card>
          <CardContent className="py-4 space-y-4">
            <div className="flex items-center gap-2">
              <h2 className="font-medium">Custo do mês</h2>
              {custo.data && <Pill valor={custo.data.status} />}
            </div>
            {fechado && (
              <p className="text-sm text-muted-foreground">
                Custo fechado não pode ser alterado nem excluído. O centro permanece com o nome e o código gravados no fechamento, mesmo que seja inativado depois.
              </p>
            )}
            <div className="grid gap-3 md:grid-cols-3">
              <Campo label="Salário">
                <CampoDinheiro disabled={fechado || !canEdit} value={salario} onChange={setSalario} />
              </Campo>
              <Campo label="Encargos">
                <CampoDinheiro disabled={fechado || !canEdit} value={encargos} onChange={setEncargos} />
              </Campo>
              <Campo label="Benefícios">
                <CampoDinheiro disabled={fechado || !canEdit} value={beneficios} onChange={setBeneficios} />
              </Campo>
            </div>
            <p className="text-sm">
              Total {reais(total)}. Alocado {textoPercentual(soma)}. Resta {textoPercentual(10000 - soma)}.
            </p>
            <div className="space-y-2">
              {linhas.map((linha, index) => {
                let valor = 0;
                try {
                  valor = valorRateado(total, percentToBp(linha.percentual || "0"));
                } catch {
                  valor = 0;
                }
                const usados = new Set(linhas.filter((_, i) => i !== index).map((item) => item.centroId));
                const opcoes = destinos.filter((centro) => centro.id === linha.centroId || !usados.has(centro.id));
                const atual = listaCentros.find((centro) => centro.id === linha.centroId);
                if (atual && !opcoes.some((centro) => centro.id === atual.id)) opcoes.push(atual);
                return (
                  <div key={`${linha.centroId}:${index}`} className="grid gap-2 md:grid-cols-[1fr_8rem_8rem_auto] items-end">
                    <Campo label="Centro">
                      {fechado ? (
                        <Input readOnly value={textoLinhaFechada(linha, listaCentros)} />
                      ) : (
                        <Select
                          disabled={!canEdit}
                          value={linha.centroId || undefined}
                          onValueChange={(centroId) => setLinhas(linhas.map((item, i) => (i === index ? { ...item, centroId } : item)))}
                        >
                          <SelectTrigger><SelectValue placeholder="Centro" /></SelectTrigger>
                          <SelectContent>
                            {opcoes.map((centro) => (
                              <SelectItem key={centro.id} value={centro.id}>{textoCentro(centro)}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </Campo>
                    <Campo label="Percentual">
                      <Input
                        disabled={fechado || !canEdit}
                        value={linha.percentual}
                        onChange={(e) => setLinhas(linhas.map((item, i) => (i === index ? { ...item, percentual: e.target.value } : item)))}
                      />
                    </Campo>
                    <Campo label={fechado ? "No centro" : "Prévia"}>
                      <Input readOnly value={reais(valor)} />
                    </Campo>
                    {canEdit && !fechado && (
                      <Button variant="ghost" onClick={() => setLinhas(linhas.filter((_, i) => i !== index))}>Tirar</Button>
                    )}
                  </div>
                );
              })}
            </div>
            {canEdit && !fechado && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    const usados = new Set(linhas.map((linha) => linha.centroId));
                    const proximo = destinos.find((centro) => !usados.has(centro.id));
                    setLinhas([...linhas, { centroId: proximo?.id ?? "", percentual: "", centroNome: "", centroCodigo: "" }]);
                  }}
                >
                  Adicionar centro
                </Button>
                <Button variant="outline" onClick={() => gravar(false)}>Salvar rascunho</Button>
                <Button onClick={() => gravar(true)} disabled={!podeFechar}>Fechar em 100%</Button>
                {custo.data?.status === "rascunho" && (
                  <Button variant="ghost" onClick={() => executar(() => excluirCusto(custo.data!.id, custo.data!.status).then(recarregar), "Custo excluído")}>
                    Excluir custo
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
