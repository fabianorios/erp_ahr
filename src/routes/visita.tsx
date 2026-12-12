import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AvisoConsulta, Campo, Pill, TituloPagina, executar } from "@/components/erp/apresentacao";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-context";
import { listarClientesFinanceiros } from "@/services/erp/api";
import {
  CRITICIDADES,
  ESTAGIOS,
  STATUS_PENDENCIA,
  AVISO_EXEMPLO_SEM_CLIENTE,
  auditoriaTexto,
  clienteComNome,
  codigoPendencia,
  consultorDe,
  duracaoCalculada,
  exemploVisita,
  exibirExemplo,
  formularioVisitaVazio,
  hojeSaoPaulo,
  mensagemDuracao,
  modulosRestantes,
  precarregarModulos,
  visitaEditavel,
  type PendenciaForm,
  type VisitaFormulario,
} from "@/services/erp/visita";
import { enviarVisita, finalizarVisita, obterVisita, salvarVisita, type VisitaDetalhe } from "@/services/erp/visita-api";

export function VisitaPage() {
  const { id } = useParams();
  const nova = !id;
  const { canEdit, nome } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const visita = useQuery({ queryKey: ["erp", "visita", id], queryFn: () => obterVisita(id ?? ""), enabled: Boolean(id) });
  const clientes = useQuery({ queryKey: ["erp", "clientes"], queryFn: listarClientesFinanceiros });
  const [form, setForm] = useState<VisitaFormulario>(() => formularioVisitaVazio(consultorDe("", nome), hojeSaoPaulo()));
  const [avisoExemplo, setAvisoExemplo] = useState("");
  const [moduloNovo, setModuloNovo] = useState("");
  const atual = visita.data;
  const editavel = canEdit && (nova || (atual ? visitaEditavel(atual.status) : false));
  const duracao = form.chegada && form.saida ? tentarDuracao(form.chegada, form.saida) : "";
  const avisoHorario = mensagemDuracao(form.chegada, form.saida);

  useEffect(() => {
    if (!atual) return;
    setForm(formularioDaVisita(atual));
  }, [atual]);

  if (!nova && visita.isLoading) return <p className="text-sm text-muted-foreground">Carregando…</p>;
  if (!nova && visita.isError) {
    return (
      <div className="space-y-3">
        <AvisoConsulta erro={visita.error} />
      </div>
    );
  }
  if (!nova && !atual) {
    return (
      <div className="space-y-3">
        <AvisoConsulta erro={visita.error} />
        <p className="text-sm text-muted-foreground">Visita não encontrada.</p>
      </div>
    );
  }

  const recarregar = async (destino?: string) => {
    await qc.invalidateQueries({ queryKey: ["erp", "visitas"] });
    if (destino) navigate(destino);
    else if (id) await qc.invalidateQueries({ queryKey: ["erp", "visita", id] });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <TituloPagina
          titulo={atual ? atual.codigo : "Nova visita técnica"}
          descricao={atual ? "Relatório de visita técnica e implantação." : "O código sai na hora de salvar."}
        />
        <div className="flex flex-wrap gap-2">
          {atual && <Pill valor={atual.status} />}
          {exibirExemplo(nova, form) && editavel && (
            <Button
              type="button"
              variant="outline"
              disabled={clientes.isLoading}
              onClick={() => {
                const clienteId = clienteComNome(clientes.data ?? [], "Andorra");
                setForm(exemploVisita(clienteId, form.consultor || consultorDe("", nome)));
                if (clienteId) {
                  setAvisoExemplo("");
                  return;
                }
                setAvisoExemplo(AVISO_EXEMPLO_SEM_CLIENTE);
                toast.warning(AVISO_EXEMPLO_SEM_CLIENTE);
              }}
            >
              Preencher com exemplo
            </Button>
          )}
        </div>
      </div>
      {avisoExemplo && <p className="text-sm text-destructive">{avisoExemplo}</p>}
      {atual?.finalizadoEm && <p className="text-sm text-muted-foreground">{auditoriaTexto("Finalizado", atual.finalizadoPor, atual.finalizadoEm)}</p>}
      {atual?.enviadoEm && <p className="text-sm text-muted-foreground">{auditoriaTexto("Enviado ao cliente", atual.enviadoPor, atual.enviadoEm)}</p>}
      <AvisoConsulta erro={visita.error ?? clientes.error} />

      <Card>
        <CardContent className="grid gap-3 py-4">
          <h2 className="text-sm font-semibold">1. Identificação</h2>
          <div className="grid gap-3 md:grid-cols-2">
            <Campo label="Cliente">
              <Select disabled={!editavel} value={form.clienteId || undefined} onValueChange={(clienteId) => { setForm({ ...form, clienteId }); if (clienteId) setAvisoExemplo(""); }}>
                <SelectTrigger><SelectValue placeholder="Escolha o cliente" /></SelectTrigger>
                <SelectContent>
                  {(clientes.data ?? []).map((cliente) => (
                    <SelectItem key={cliente.id} value={cliente.id}>{cliente.nome}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Campo>
            <Campo label="Projeto / sistema">
              <Input disabled={!editavel} value={form.projeto} onChange={(event) => setForm({ ...form, projeto: event.target.value })} />
            </Campo>
            <Campo label="Data da visita">
              <Input disabled={!editavel} type="date" value={form.data} onChange={(event) => setForm({ ...form, data: event.target.value })} />
            </Campo>
            <Campo label="Consultor">
              <Input disabled={!editavel} value={form.consultor} onChange={(event) => setForm({ ...form, consultor: event.target.value })} />
            </Campo>
            <Campo label="Chegada">
              <Input disabled={!editavel} type="time" value={form.chegada} onChange={(event) => setForm({ ...form, chegada: event.target.value })} />
            </Campo>
            <Campo label="Saída">
              <Input disabled={!editavel} type="time" value={form.saida} onChange={(event) => setForm({ ...form, saida: event.target.value })} />
            </Campo>
          </div>
          <Campo label="Duração">
            <p className="text-sm">{duracao || "—"}</p>
            {avisoHorario && <p className="text-xs text-destructive">{avisoHorario}</p>}
          </Campo>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">Participantes do cliente</p>
              {editavel && (
                <Button type="button" variant="outline" size="sm" onClick={() => setForm({ ...form, participantes: [...form.participantes, { nome: "", cargo: "" }] })}>
                  Adicionar participante
                </Button>
              )}
            </div>
            {form.participantes.map((participante, indice) => (
              <div key={indice} className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
                <Input
                  disabled={!editavel}
                  placeholder="Nome"
                  value={participante.nome}
                  onChange={(event) => setForm({ ...form, participantes: trocar(form.participantes, indice, { ...participante, nome: event.target.value }) })}
                />
                <Input
                  disabled={!editavel}
                  placeholder="Cargo"
                  value={participante.cargo}
                  onChange={(event) => setForm({ ...form, participantes: trocar(form.participantes, indice, { ...participante, cargo: event.target.value }) })}
                />
                {editavel && (
                  <Button type="button" variant="outline" onClick={() => setForm({ ...form, participantes: form.participantes.filter((_, item) => item !== indice) })}>
                    Remover
                  </Button>
                )}
              </div>
            ))}
          </div>
          <Campo label="Objetivo">
            <Textarea disabled={!editavel} value={form.objetivo} onChange={(event) => setForm({ ...form, objetivo: event.target.value })} />
          </Campo>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="grid gap-3 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">2. Diagnóstico</h2>
            {editavel && (
              <Button type="button" variant="outline" size="sm" onClick={() => setForm({ ...form, diagnostico: precarregarModulos(form.diagnostico) })}>
                Pré-carregar módulos
              </Button>
            )}
          </div>
          {form.diagnostico.map((item, indice) => (
            <div key={`${item.modulo}-${indice}`} className="grid gap-2 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">{item.modulo}</p>
                {editavel && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setForm({ ...form, diagnostico: form.diagnostico.filter((_, itemIndice) => itemIndice !== indice) })}>
                    Remover
                  </Button>
                )}
              </div>
              <Campo label="Estágio atual">
                <Select
                  disabled={!editavel}
                  value={item.estagio}
                  onValueChange={(estagio) => setForm({ ...form, diagnostico: trocar(form.diagnostico, indice, { ...item, estagio }) })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ESTAGIOS.map((estagio) => (
                      <SelectItem key={estagio} value={estagio}>{estagio}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Campo>
              <Campo label="Detalhamento técnico">
                <Textarea
                  disabled={!editavel}
                  value={item.detalhamento}
                  onChange={(event) => setForm({ ...form, diagnostico: trocar(form.diagnostico, indice, { ...item, detalhamento: event.target.value }) })}
                />
              </Campo>
            </div>
          ))}
          {editavel && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-64 flex-1">
                <Campo label="Incluir módulo">
                  <Select value={moduloNovo || undefined} onValueChange={setModuloNovo}>
                    <SelectTrigger><SelectValue placeholder="Escolha o módulo" /></SelectTrigger>
                    <SelectContent>
                      {modulosRestantes(form.diagnostico).map((modulo) => (
                        <SelectItem key={modulo} value={modulo}>{modulo}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Campo>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={!modulosRestantes(form.diagnostico).some((item) => item === moduloNovo)}
                onClick={() => {
                  const modulo = modulosRestantes(form.diagnostico).find((item) => item === moduloNovo);
                  if (!modulo) return;
                  setForm({ ...form, diagnostico: [...form.diagnostico, { modulo, estagio: "Não Iniciado", detalhamento: "" }] });
                  setModuloNovo("");
                }}
              >
                Incluir
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="grid gap-3 py-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">3. Pendências</h2>
            {editavel && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setForm({
                  ...form,
                  pendencias: [...form.pendencias, { descricao: "", impacto: "", criticidade: "Médio", responsavel: "", status: "Em andamento", previsao: "" }],
                })}
              >
                Adicionar pendência
              </Button>
            )}
          </div>
          {form.pendencias.map((item, indice) => (
            <PendenciaCampos
              key={indice}
              indice={indice}
              item={item}
              editavel={editavel}
              onChange={(pendencia) => setForm({ ...form, pendencias: trocar(form.pendencias, indice, pendencia) })}
              onRemover={() => setForm({ ...form, pendencias: form.pendencias.filter((_, itemIndice) => itemIndice !== indice) })}
            />
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="grid gap-3 py-4">
          <h2 className="text-sm font-semibold">4. Deliberações e plano de ação</h2>
          <Campo label="Deliberações gerais">
            <Textarea disabled={!editavel} value={form.deliberacoes} onChange={(event) => setForm({ ...form, deliberacoes: event.target.value })} />
          </Campo>
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Plano de ação</p>
            {editavel && (
              <Button type="button" variant="outline" size="sm" onClick={() => setForm({ ...form, plano: [...form.plano, { acao: "", responsavel: "", prazo: "" }] })}>
                Adicionar ação
              </Button>
            )}
          </div>
          {form.plano.map((item, indice) => (
            <div key={indice} className="grid gap-2 rounded-lg border p-3">
              <Campo label="Ação / entrega">
                <Input disabled={!editavel} value={item.acao} onChange={(event) => setForm({ ...form, plano: trocar(form.plano, indice, { ...item, acao: event.target.value }) })} />
              </Campo>
              <div className="grid gap-2 md:grid-cols-2">
                <Campo label="Responsável">
                  <Input disabled={!editavel} value={item.responsavel} onChange={(event) => setForm({ ...form, plano: trocar(form.plano, indice, { ...item, responsavel: event.target.value }) })} />
                </Campo>
                <Campo label="Status / prazo">
                  <Input disabled={!editavel} value={item.prazo} onChange={(event) => setForm({ ...form, plano: trocar(form.plano, indice, { ...item, prazo: event.target.value }) })} />
                </Campo>
              </div>
              {editavel && (
                <Button type="button" variant="ghost" className="w-fit" size="sm" onClick={() => setForm({ ...form, plano: form.plano.filter((_, itemIndice) => itemIndice !== indice) })}>
                  Remover
                </Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {editavel && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              void executar(async () => {
                const gravado = await salvarVisita(id ?? null, form);
                await recarregar(nova ? `/visitas/${gravado.id}` : undefined);
                return "Rascunho salvo.";
              }, "Rascunho salvo.");
            }}
          >
            {atual?.status === "finalizado" ? "Salvar alterações" : "Salvar rascunho"}
          </Button>
          <Button
            type="button"
            onClick={() => {
              void executar(async () => {
                const gravado = await finalizarVisita(id ?? null, form);
                await recarregar(nova ? `/visitas/${gravado.id}` : undefined);
                return "Relatório finalizado.";
              }, "Relatório finalizado.");
            }}
          >
            Finalizar
          </Button>
        </div>
      )}
      {atual && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => void executar(() => baixarPdf(atual.id, `${atual.codigo}.pdf`), "PDF gerado.")}>
            Baixar PDF
          </Button>
          {canEdit && atual.status === "finalizado" && (
            <Button
              type="button"
              onClick={() => {
                void executar(async () => {
                  await salvarVisita(atual.id, form);
                  await enviarVisita(atual.id);
                  await recarregar();
                  return "Relatório enviado ao cliente.";
                }, "Relatório enviado ao cliente.");
              }}
            >
              Enviar ao cliente
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function PendenciaCampos({
  indice,
  item,
  editavel,
  onChange,
  onRemover,
}: {
  indice: number;
  item: PendenciaForm;
  editavel: boolean;
  onChange: (item: PendenciaForm) => void;
  onRemover: () => void;
}) {
  return (
    <div className="grid gap-2 rounded-lg border p-3">
      <p className="text-sm font-medium">{codigoPendencia(indice + 1)}</p>
      <Campo label="Pendência / requisito">
        <Textarea disabled={!editavel} value={item.descricao} onChange={(event) => onChange({ ...item, descricao: event.target.value })} />
      </Campo>
      <Campo label="Impacto operacional">
        <Textarea disabled={!editavel} value={item.impacto} onChange={(event) => onChange({ ...item, impacto: event.target.value })} />
      </Campo>
      <div className="grid gap-2 md:grid-cols-2">
        <Campo label="Responsável técnico">
          <Input disabled={!editavel} value={item.responsavel} onChange={(event) => onChange({ ...item, responsavel: event.target.value })} />
        </Campo>
        <Campo label="Previsão">
          <Input disabled={!editavel} type="date" value={item.previsao} onChange={(event) => onChange({ ...item, previsao: event.target.value })} />
        </Campo>
        <Campo label="Criticidade">
          <Select disabled={!editavel} value={item.criticidade} onValueChange={(criticidade) => onChange({ ...item, criticidade })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {CRITICIDADES.map((criticidade) => (
                <SelectItem key={criticidade} value={criticidade}>{criticidade}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Campo>
        <Campo label="Status">
          <Select disabled={!editavel} value={item.status} onValueChange={(status) => onChange({ ...item, status })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {STATUS_PENDENCIA.map((status) => (
                <SelectItem key={status} value={status}>{status}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Campo>
      </div>
      {editavel && (
        <Button type="button" variant="ghost" className="w-fit" size="sm" onClick={onRemover}>Remover</Button>
      )}
    </div>
  );
}

function formularioDaVisita(visita: VisitaDetalhe): VisitaFormulario {
  return {
    clienteId: visita.clienteId,
    projeto: visita.projeto,
    data: visita.data,
    chegada: visita.chegada,
    saida: visita.saida,
    consultor: visita.consultor,
    participantes: visita.participantes,
    objetivo: visita.objetivo,
    deliberacoes: visita.deliberacoes,
    diagnostico: visita.diagnostico,
    pendencias: visita.pendencias,
    plano: visita.plano,
  };
}

function tentarDuracao(chegada: string, saida: string): string {
  try {
    return duracaoCalculada(chegada, saida);
  } catch {
    return "";
  }
}

function trocar<T>(lista: T[], indice: number, valor: T): T[] {
  return lista.map((item, itemIndice) => (itemIndice === indice ? valor : item));
}

async function baixarPdf(visitaId: string, nomeArquivo: string): Promise<void> {
  const sessao = await supabase?.auth.getSession();
  const token = sessao?.data.session?.access_token;
  if (!token) throw new Error("Entre de novo.");
  const resposta = await fetch(`/api/visitas/${visitaId}/pdf`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as { message?: string };
    throw new Error(corpo.message ?? "Não foi possível gerar o PDF.");
  }
  const blob = await resposta.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = nomeArquivo;
  link.click();
  URL.revokeObjectURL(url);
}
