# Cobrança do portal de consultas

Em **Pessoas → Portal de consultas → Cobranças e consumo**, administradores e o perfil financeiro acompanham recargas, fechamentos, pagamentos, estornos, NFS-e, conciliação e margem.

## Preparação

1. Aplique `sql/titulos-grupo.sql`, `sql/boleto-cora.sql`, `sql/boleto-cora-vencimento.sql`, `sql/nfse-nacional.sql`, `sql/nfse-parcelas.sql` e `sql/portal-consultas.sql`, se ainda não estiverem aplicados.
2. Execute `sql/portal-cobranca.sql`.
3. Atualize o portal de consultas para a versão que aceita os novos campos e eventos.
4. Configure no ERP `PORTAL_CONSULTAS_URL` e `PORTAL_ERP_SECRET`. No portal, configure `PORTAL_ERP_URL` com o endereço do servidor do ERP. Opcionalmente, use `PORTAL_TO_ERP_SECRET` nos dois servidores para separar o segredo do sentido portal → ERP.
5. Cadastre um centro de custo indireto ativo ou defina o centro de custo de cada cliente.
6. Defina com a contabilidade o momento de emissão da NFS-e de cada cliente.
7. Depois de homologar, defina `PORTAL_COBRANCA_HABILITADA=true` para emitir Pix/boleto pela Cora e NFS-e pelo Emissor Nacional. Sem essa variável, o ERP registra as solicitações, mas não emite cobranças nem notas.
8. Para enviar as cobranças por e-mail ao contato de cobrança, defina `PORTAL_COBRANCA_EMAIL=true` e configure o envio de e-mail existente.

## Funcionamento

- Cada recarga ou fechamento cria uma conta a receber avulsa, sem proposta ou contrato.
- A emissão é automática ou depende da aprovação do financeiro, conforme o cadastro do cliente.
- O pagamento só é confirmado depois de consultar a fatura na Cora e conferir o valor. O servidor também verifica periodicamente as cobranças em aberto.
- Para registrar um pagamento manual de uma cobrança já emitida, cancele primeiro a cobrança bancária.
- O estorno registra uma devolução integral já realizada no banco. O ERP cria a despesa correspondente e informa o portal. Este ERP não executa devoluções pela API da Cora.
- A NFS-e pode ser manual, emitida após o pagamento ou emitida pelo consumo. No consumo pré-pago, o título auxiliar da nota é encerrado após a emissão, sem gerar outro recebimento.
- As faturas dos fornecedores geram despesas e contas a pagar e são distribuídas entre os clientes pelo custo das consultas.
- A tabela padrão de preços atualiza os clientes que a utilizam. Configurações agendadas não são alteradas automaticamente; a tela informa quais clientes precisam ser revistos.
- O servidor foi preparado para uma instância, como o restante do ERP AHR. As operações de cada cobrança usam bloqueio no banco.

## Contrato de integração

Todos os valores monetários são centavos inteiros. Datas/horas ISO 8601. Fuso de faturamento America/Sao_Paulo.
Autenticação nos dois sentidos: mesmos cabeçalhos existentes `X-Integracao-Timestamp` e `X-Integracao-Assinatura`, HMAC-SHA256 hexadecimal de `timestamp + "." + corpo bruto`.
Portal -> ERP usa `PORTAL_TO_ERP_SECRET` se definido; caso contrário usa `PORTAL_ERP_SECRET`. ERP -> portal continua usando `PORTAL_ERP_SECRET`.
O portal envia para `${PORTAL_ERP_URL}/api/integracoes/portal/eventos`.

### Configuração (ERP -> portal), evento existente `cliente.configuracao_alterada`

Mantém os campos existentes e adiciona campos opcionais de nível superior:

```json
{
  "permitir_nao_cadastrados": false,
  "mensalidade_centavos": 0,
  "franquias": { "receita_cnpj": 10 },
  "limite_diario_centavos": null,
  "alerta_saldo_centavos": 2000
}
```

- `franquias`: quantidade mensal gratuita por produto, inteiro >= 0.
- Novos produtos: `spc`, `boa_vista`, `quod` (todos de crédito). Nunca substituir um birô por outro automaticamente.
- Novos campos opcionais em `faturamento`:
  - `nfse`: `"manual"` | `"pagamento"` | `"consumo"`. Padrão `manual`.
- `faturamento.emissao` continua `automatica` ou `aprovacao`.
- Tabela padrão de preços fica no ERP; o ERP envia os preços já resolvidos em `produtos`.

### Portal -> ERP: POST `/api/integracoes/portal/eventos`

Todos têm `evento_id`, `tipo`, `erp_cliente_id`. Resposta 200: `{ "ok": true, ... }`. Repetição do mesmo evento é idempotente; mesmo id com conteúdo diferente retorna 409.

### Recarga
```json
{
 "evento_id":"uuid", "tipo":"recarga.solicitada", "erp_cliente_id":"uuid",
 "recarga_id":"uuid", "valor_centavos":20000, "meio":"pix",
 "descricao":"Recarga do portal de consultas", "versao_configuracao":1
}
```
Mínimo R$ 5,00 (500). Somente pré-pago.

### Fechamento
```json
{
 "evento_id":"uuid", "tipo":"fechamento.criado", "erp_cliente_id":"uuid",
 "fechamento_id":"uuid",
 "periodo":"2026-12-31",
 "inicio":"2026-12-01T03:00:00.000Z",
 "fim":"2027-01-01T03:00:00.000Z",
 "modalidade":"pos_pago",
 "meio":"boleto",
 "vencimento":"2027-01-10",
 "centro_custo":null,
 "itens":[{"produto":"serasa","quantidade":2,"franquia":0,"valor_centavos":2400}],
 "consumo_centavos":2400,
 "mensalidade_centavos":1000,
 "valor_centavos":3400,
 "versao_configuracao":1
}
```
- Pós-pago: consumo do período + mensalidade.
- Pré-pago: fechamento mensal contém somente mensalidade (`consumo_centavos` 0), porque as consultas já foram debitadas do saldo. O pagamento dessa mensalidade não credita saldo.
- Não enviar fechamento com valor zero.
- `periodo` é a data final inclusiva do ciclo (YYYY-MM-DD). Único por cliente.

### Resumo mensal
```json
{
 "evento_id":"uuid","tipo":"consumo.resumo","erp_cliente_id":"uuid",
 "mes":"2026-12",
 "quantidade":3,
 "consumido_centavos":1200,
 "consumido_pre_pago_centavos":1200,
 "estornado_centavos":0,
 "custos":[{"fornecedor":"getByte","quantidade":1,"custo_centavos":790}],
 "carteira":{
   "saldo_pre_pago_centavos":1000,
   "reservado_centavos":0,
   "pospago_usado_centavos":0,
   "bloqueado":false
 }
}
```
ERP substitui o resumo do mesmo cliente e mês pelo mais recente. Custos podem ter frações de centavo. Enviar mensalmente o mês anterior e permitir envio manual/consulta.

### Consulta de conciliação / resumo
Portal -> ERP não é necessário para isso. ERP -> portal:
`POST /api/v1/interno/erp/eventos`
```json
{"evento_id":"uuid","tipo":"conciliacao.consultar","erp_cliente_id":"uuid","mes":"2026-12"}
```
Não precisa gravar esse evento de leitura na tabela de eventos. Resposta:
```json
{
 "status":"ok",
 "carteira":{"saldo_pre_pago_centavos":0,"reservado_centavos":0,"pospago_usado_centavos":0,"bloqueado":false},
 "cobrancas":[
   {"referencia":"id da recarga ou fechamento","tipo":"recarga|fechamento","valor_centavos":20000,
    "status":"solicitada|emitida|paga|cancelada|estornada","pago_centavos":0,"estornado_centavos":0}
 ],
 "resumo": { "...": "mesmo objeto de consumo.resumo sem evento_id e tipo" }
}
```
Retornar todas as cobranças criadas no mês informado (Brasília).

### ERP -> portal: POST `/api/v1/interno/erp/eventos`

Respostas de sucesso: `{ "status": "aplicado", ... }`; duplicados retornam a resposta original com `duplicado: true`.

### Cobrança emitida
```json
{"evento_id":"uuid","tipo":"cobranca.emitida","erp_cliente_id":"uuid",
 "referencia":"id da recarga ou fechamento","erp_titulo_id":"uuid",
 "meio":"pix","vencimento":"2027-01-01",
 "pix_emv":"... ou null","linha_digitavel":"... ou null","pdf_url":null}
```

### Pagamento confirmado
Manter evento existente e adicionar `referencia` opcional:
```json
{"evento_id":"uuid","tipo":"pagamento.confirmado","erp_cliente_id":"uuid",
 "pagamento_id":"id único","valor_pago_centavos":20000,"modalidade":"pre_pago",
 "referencia":"id da recarga ou fechamento"}
```
O portal deve conferir a referência, o valor e a modalidade. Pagamento de mensalidade pré-paga (fechamento com modalidade pre_pago) apenas marca o fechamento como pago, sem creditar saldo.

### Cancelamento
```json
{"evento_id":"uuid","tipo":"cobranca.cancelada","erp_cliente_id":"uuid",
 "referencia":"...","motivo":"..."}
```
Cancelar cobrança não paga. Se for fechamento pós-pago, manter a dívida do cliente no portal (cancelar a cobrança não perdoa o consumo), mas marcar a cobrança como cancelada.

### Estorno de pagamento
```json
{"evento_id":"uuid","tipo":"pagamento.estornado","erp_cliente_id":"uuid",
 "estorno_id":"uuid","pagamento_id":"...","referencia":"...",
 "valor_centavos":20000,"motivo":"..."}
```
Estorno integral. Pré-pago: retirar o crédito disponível; se já consumido, retirar o disponível e registrar a diferença como dívida, bloqueando novas consultas pagas até regularização. Pós-pago: restaurar a dívida. Mensalidade pré-paga: restaurar a dívida da mensalidade e bloquear.

### Regularização
Novos pagamentos podem quitar dívida de estorno. Para simplificar, o ERP pode enviar:
```json
{"evento_id":"uuid","tipo":"divida.regularizada","erp_cliente_id":"uuid",
 "regularizacao_id":"uuid","valor_centavos":1000,"motivo":"..."}
```
Reduz a dívida de estorno e desbloqueia quando zerar.

### Estorno de consulta
ERP -> portal, para devolver ao cliente o valor de uma consulta:
```json
{"evento_id":"uuid","tipo":"consulta.estornada","erp_cliente_id":"uuid",
 "consulta_id":"...","motivo":"..."}
```
O portal devolve o valor cobrado da consulta uma única vez. Se a consulta pós-paga ainda não entrou em fechamento, excluir do próximo fechamento. Se já entrou em fechamento pós-pago não pago, o portal registra crédito para o próximo fechamento. Se já foi paga, creditar saldo pré-pago.
O ERP pode obter a lista de consultas financeiras pelo campo adicional `consultas` na resposta de conciliação:
```json
"consultas":[{"consulta_id":"...","criado_em":"...","modalidade":"pre_pago","valor_centavos":100,"estornada":false}]
```
Sem dados pessoais.

### NFS-e emitida
```json
{"evento_id":"uuid","tipo":"nfse.emitida","erp_cliente_id":"uuid",
 "referencia":"... ou id do resumo","numero":"123","valor_centavos":1000}
```
Portal armazena e exibe a nota ao cliente.

`consumido_pre_pago_centavos` no resumo mensal é o consumo líquido pré-pago do mês (descontados estornos de consultas). Usado para NFS-e do consumo pré-pago.

### Complementos
- `carteira` deve incluir `divida_estorno_centavos` (dívida restante de estornos), 0 se não houver.
- ERP -> portal: `{"evento_id":"uuid","tipo":"nfse.cancelada","erp_cliente_id":"uuid","referencia":"...","numero":"123"}`. Marcar a nota como cancelada.
- `consumido_pre_pago_centavos` é obrigatório no resumo mensal e na conciliação.
