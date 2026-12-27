# Parâmetros globais e cobrança do portal de consultas

Em **Portal de consultas** (`/parametros/portal-consultas`), administradores e o perfil financeiro configuram os serviços para todos os clientes finais: situação, fornecedor, custo, preço final, participação da Acesys e regras fiscais. A AHR fatura mensalmente somente a Acesys. A Acesys cobra os clientes finais e guarda os resultados e o consumo detalhado no Firebird.

## Preparação

1. Faça uma cópia de segurança do banco. No SQL Editor do projeto Supabase do ERP, execute inteiro `sql/portal-instalacao-completa.sql`. Esse arquivo reúne todas as etapas em uma única transação e pode ser usado em um banco sem o portal ou com migrações parciais. Ele ignora os pré-requisitos já aplicados.
   Para executar separadamente, aplique `sql/pessoas.sql`, `sql/titulos-grupo.sql`, `sql/boleto-cora.sql`, `sql/boleto-cora-vencimento.sql`, `sql/nfse-nacional.sql`, `sql/nfse-parcelas.sql`, `sql/portal-consultas.sql` e `sql/portal-cobranca.sql`, se ainda não estiverem aplicados.
2. Atualize o portal de consultas para aceitar o contrato 2.
3. Se estiver executando os scripts separadamente, execute `sql/portal-global.sql`. Depois, publique esta versão do ERP. A migração pode ser repetida. Ela arquiva as configurações anteriores por cliente e a tabela de preços, que passam a ser somente leitura. Cobranças e títulos anteriores são preservados.
4. Configure no ERP `PORTAL_CONSULTAS_URL` e `PORTAL_ERP_SECRET`. No portal, configure `PORTAL_ERP_URL` com o endereço do servidor do ERP. Opcionalmente, use `PORTAL_TO_ERP_SECRET` nos dois servidores para separar o segredo do sentido portal → ERP.
5. Em `/parametros/portal-consultas`, escolha o cadastro da Acesys como pagadora, informe os serviços e confirme com a contabilidade o regime tributário e as regras de cada vigência fiscal. O portal começa inativo, sem preços definidos.
6. Cadastre um centro de custo indireto ativo ou escolha o centro de custo nos parâmetros globais.
7. Depois de homologar, defina `PORTAL_COBRANCA_HABILITADA=true` para emitir Pix/boleto pela Cora e NFS-e pelo Emissor Nacional. Sem essa variável, o ERP registra as solicitações, mas não emite cobranças nem notas.
8. Para enviar as cobranças por e-mail ao contato de cobrança, defina `PORTAL_COBRANCA_EMAIL=true` e configure o envio de e-mail existente.

Se for necessário executar novamente um dos scripts anteriores, execute `sql/portal-global.sql` depois dele.

A configuração global fica no menu **Portal de consultas** (`/parametros/portal-consultas`), disponível para administradores e financeiro. Na aba **Acesys e faturamento**, escolha o cadastro da Acesys como pagadora.
Em **Pessoas**, abra um cliente e selecione **Portal de consultas**. Essa aba mostra os parâmetros globais vigentes em modo de leitura e as configurações anteriores do cliente. A Acesys também exibe suas cobranças. Os demais clientes exibem as cobranças anteriores pelo botão **Ver cobranças anteriores**.

## Funcionamento

- O fechamento mensal agregado cria uma única conta a receber da Acesys, pelo valor bruto da AHR, já descontada a participação da Acesys.
- A NFS-e registra o valor bruto. O Pix ou boleto cobra o valor líquido das retenções. O split payment é registrado com comprovante.
- A emissão é automática ou depende da aprovação do financeiro, conforme os parâmetros globais.
- O pagamento só é confirmado depois de consultar a fatura na Cora e conferir o valor. O servidor também verifica periodicamente as cobranças em aberto.
- Para registrar um pagamento manual de uma cobrança já emitida, cancele primeiro a cobrança bancária.
- O estorno registra uma devolução integral já realizada no banco. O ERP cria a despesa correspondente e informa o portal. Este ERP não executa devoluções pela API da Cora.
- A NFS-e pode ser manual, emitida após o pagamento ou emitida no fechamento. Todos os serviços da mesma nota mensal devem usar os mesmos códigos de serviço e a mesma classificação de CBS/IBS.
- A NFS-e aceita Lucro Presumido, Lucro Real, Simples Nacional e Simples Nacional híbrido, nos leiautes 1.01 e 1.02. As demais notas do ERP continuam no Simples Nacional, a menos que a opção **Aplicar estas regras fiscais às demais NFS-e do ERP** esteja marcada.
- As faturas dos fornecedores geram despesas e contas a pagar e registram os créditos e as retenções estimados.
- O servidor foi preparado para uma instância, como o restante do ERP AHR. As operações de cada cobrança usam bloqueio no banco.

## Contrato de integração

A configuração dos serviços é global e igual para todos os clientes finais. A Acesys cobra os clientes finais e guarda no Firebird os resultados e o consumo detalhado. O ERP AHR recebe somente totais mensais agregados e fatura mensalmente apenas a Acesys. Os valores abaixo são ilustrativos; nenhum preço comercial é definitivo.

### Endpoints

| Sentido | Endpoint | Eventos |
| --- | --- | --- |
| ERP → portal | `POST ${PORTAL_CONSULTAS_URL}/api/v1/interno/erp/eventos` | `global.configuracao_alterada`, `cobranca.emitida`, `pagamento.confirmado`, `cobranca.cancelada`, `pagamento.estornado`, `nfse.emitida`, `nfse.cancelada`, `conciliacao.consultar` |
| Portal → ERP | `POST ${PORTAL_ERP_URL}/api/integracoes/portal/eventos` | `configuracao.consultar`, `consumo.resumo` |

São os mesmos endpoints existentes. Todos usam `POST`, HTTPS (HTTP somente em localhost) e `Content-Type: application/json`. Limite do corpo recebido pelo ERP: 256.000 bytes.

### Autenticação

```http
Content-Type: application/json
X-Integracao-Timestamp: 2027-03-01T03:00:00.000Z
X-Integracao-Assinatura: <hex>
```

```js
createHmac("sha256", segredo).update(timestamp).update(".").update(corpoBruto).digest("hex");
```

- ERP → portal: `PORTAL_ERP_SECRET`.
- Portal → ERP: `PORTAL_TO_ERP_SECRET`, se definido; caso contrário, `PORTAL_ERP_SECRET`.
- Segredos com pelo menos 32 caracteres, somente nos servidores. O portal não recebe a chave do Supabase.
- Timestamp ISO 8601 com fuso; diferença máxima de 5 minutos. Cada reenvio usa novo timestamp e nova assinatura, mantendo o mesmo corpo e `evento_id`.
- Assinar os bytes exatos enviados. O ERP também aceita o prefixo `sha256=`.

### Convenções

- `*_centavos`: centavos inteiros, exceto custos de fornecedor, que aceitam até 4 casas decimais em centavos.
- `*_percentual`: número de 0 a 100; por exemplo, `15` significa 15%.
- Datas e horas ISO 8601. Mês `AAAA-MM` no fuso `America/Sao_Paulo`.
- `evento_id`: texto único de até 120 caracteres.
- `erp_cliente_id`: UUID do cadastro da **Acesys** em `public.clients`, isto é, o pagador. Não identifica o cliente final.
- Produtos existentes: `receita_cnpj_base`, `receita_cnpj`, `receita_cpf`, `sintegra`, `serasa`, `spc`, `boa_vista`, `quod`, `protestos`. O ERP pode criar outros códigos no formato `^[a-z][a-z0-9_]{0,49}$`.
- Fornecedores usam os identificadores do portal: `minhareceita`, `opencnpj`, `bigdatacorp`, `getbyte`, `directdata`, `apibrasil`, ou outro identificador configurado. Os identificadores de fornecedor seguem `^[a-z][a-z0-9_]{0,49}$`.

### ERP → portal: configuração global

```json
{
  "evento_id": "0d6f6a3e-6f0e-4d8e-9a43-0f3d5f1b7a01",
  "tipo": "global.configuracao_alterada",
  "contrato": 2,
  "versao": 1,
  "vigente_desde": "2027-03-01T03:00:00.000Z",
  "ativo": true,
  "erp_cliente_id": "0b8e6c1a-3f4d-4a2b-8c7d-9e0f1a2b3c4d",
  "pagador": {
    "erp_cliente_id": "0b8e6c1a-3f4d-4a2b-8c7d-9e0f1a2b3c4d",
    "nome": "Acesys",
    "documento": "11222333000181",
    "email": "financeiro@acesys.example",
    "regime": "lucro_presumido",
    "tipo_pessoa": "pj_privada",
    "municipio_ibge": "3550308"
  },
  "permitir_nao_cadastrados": false,
  "limite_mensal_centavos": null,
  "limite_diario_centavos": null,
  "alerta_saldo_centavos": null,
  "produtos": [
    {
      "produto": "serasa",
      "nome": "Serasa",
      "ativo": true,
      "fornecedor": "getbyte",
      "fornecedor_alternativo": null,
      "custo_centavos": 790,
      "custo_alternativo_centavos": null,
      "preco_centavos": 1382,
      "participacao_acesys_percentual": 15,
      "valor_acesys_centavos": 207.3,
      "valor_ahr_centavos": 1174.7,
      "franquia_mensal": 0,
      "limite_mensal_centavos": null,
      "fiscal": {
        "classificacao": "credito",
        "codigo_tributacao_nacional": "170101",
        "codigo_nbs": null,
        "cbs_percentual": 10.4,
        "ibs_percentual": 0.1,
        "cbs_efetivo": true,
        "credito_acesys_estimado_centavos": 106.55,
        "credito_cliente_final_estimado_centavos": 125.35,
        "credito_estimado": true
      }
    },
    {
      "produto": "receita_cpf",
      "nome": "CPF — situação cadastral",
      "ativo": false,
      "fornecedor": null,
      "fornecedor_alternativo": null,
      "custo_centavos": null,
      "custo_alternativo_centavos": null,
      "preco_centavos": null,
      "participacao_acesys_percentual": 15,
      "valor_acesys_centavos": null,
      "valor_ahr_centavos": null,
      "franquia_mensal": 0,
      "limite_mensal_centavos": null,
      "fiscal": null
    }
  ],
  "faturamento": {
    "modalidade": "pos_pago",
    "periodicidade": "mensal",
    "meio": "pix",
    "dia_vencimento": 10,
    "mensalidade_centavos": 0
  }
}
```

- Uma configuração inicial inativa, ainda sem pagador, fica salva somente no ERP. O portal recebe `configuracao: null` enquanto não houver pagador. Depois de escolher a Acesys, o ERP mantém o mesmo pagador em todas as versões, inclusive quando o portal está inativo.
- Cada evento é um retrato completo. Produto ausente ou com `ativo: false` fica indisponível. `ativo: false` no nível superior suspende novas consultas para todos.
- O portal aplica a mesma configuração a todas as empresas, inclusive às novas, sem exigir vínculo individual com `clients.id`.
- `preco_centavos` é o preço final cobrado pela Acesys do cliente final, com tributos incluídos. A participação da Acesys incide sobre esse preço. Valores unitários de divisão podem ter frações de centavo; o arredondamento ocorre no fechamento.
- `custo_centavos` é o custo do fornecedor principal e prevalece sobre o custo padrão local do portal.
- Limites, alertas e franquias são padrões globais aplicados pelo portal a cada cliente final. `null` em limites significa sem limite. A Acesys continua administrando no portal o saldo e a cobrança dos clientes finais.
- Regimes: `lucro_presumido`, `lucro_real`, `simples_iii`, `simples_v`, `simples_iii_hibrido`, `simples_v_hibrido`. O regime pode ser `null` antes de ser definido.
- Os créditos são estimativas; o valor definitivo é o da nota fiscal.
- `custo_alternativo_centavos`: custo do `fornecedor_alternativo`, ou `null` quando não houver fornecedor alternativo.
- `fiscal.cbs_efetivo`: indica se CBS e IBS são efetivamente cobrados na data. Quando `false`, são informativos.
- O evento de configuração também contém `vigencias_fiscais`, uma lista ordenada com `inicio` (`AAAA-MM-DD`), `regime_ahr`, `regime_acesys`, `cbs_efetivo`, `cbs_percentual` e `ibs_percentual`. O portal usa a última vigência com `inicio` menor ou igual à data da consulta para atualizar os dados fiscais quando a tributação muda sem uma nova versão de preços. Os valores de `fiscal` de cada produto correspondem à data de início daquela versão da configuração.
- O ERP calcula os tributos do fechamento usando a vigência fiscal do último dia do mês, conforme a configuração global vigente no momento do fechamento. A vigência fiscal precisa estar confirmada.
- Os meses devem ser fechados em ordem cronológica quando houver resumos anteriores abertos. O ERP não fecha um mês anterior a outro mês já fechado.
- O portal guarda todas as versões. Para um instante, vale a versão com o maior `vigente_desde` menor ou igual a esse instante; em empate, a de maior `versao`. Uma versão imediata nova não cancela automaticamente uma versão agendada para depois.
- Cada orçamento e consulta guarda no Acesys a versão global usada. Mudanças não alteram consultas já confirmadas.
- Se o ERP estiver indisponível, o portal usa a última configuração válida.

Resposta HTTP 2xx:

```json
{ "status": "aplicado", "versao": 1 }
```

Use `status: "agendado"` quando `vigente_desde` for futuro. Evento duplicado devolve a resposta original, podendo acrescentar `"duplicado": true`. O ERP reenvia a cada minuto enquanto não receber confirmação.

### Portal → ERP: consultar configuração

```json
{ "evento_id": "uuid-leitura-1", "tipo": "configuracao.consultar", "contrato": 2 }
```

Resposta 200:

```json
{
  "ok": true,
  "configuracao": { "tipo": "global.configuracao_alterada", "versao": 1 },
  "agendadas": []
}
```

`configuracao` é o evento completo vigente, ou `null` se ainda não houver configuração. `agendadas` contém os eventos completos futuros. Essa leitura não é gravada como evento de cobrança.

### Portal → ERP: consumo mensal agregado

Reutiliza `consumo.resumo`, identificado por `contrato: 2`.

```json
{
  "evento_id": "acesys-2027-03-r1",
  "tipo": "consumo.resumo",
  "contrato": 2,
  "erp_cliente_id": "0b8e6c1a-3f4d-4a2b-8c7d-9e0f1a2b3c4d",
  "mes": "2027-03",
  "revisao": 1,
  "fechado": true,
  "itens": [
    {
      "produto": "serasa",
      "versao_configuracao": 1,
      "fornecedor": "getbyte",
      "quantidade": 1000,
      "franquia": 0,
      "quantidade_estornada": 0,
      "custo_centavos": 790000
    }
  ]
}
```

- Um único resumo por mês para todos os clientes finais. Agregar por `produto`, `versao_configuracao` e `fornecedor`; não repetir essa combinação.
- `quantidade`: consultas pagas entregues no mês, incluindo "nada consta". Não incluir cache gratuito nem falhas.
- `franquia`: consultas entregues sem cobrança por franquia.
- `quantidade_estornada`: consultas pagas estornadas **neste mês** pela Acesys, informadas com a versão e o fornecedor originais. O ERP desconta esses valores no mês do estorno.
- `custo_centavos`: opcional; custo total efetivo do fornecedor no mês para esse grupo, incluindo tentativas com custo que falharam. Se omitido, o ERP usa o custo configurado multiplicado por `quantidade + franquia`.
- Quantidades são inteiros maiores ou iguais a zero. Máximo de 500 itens.
- Não enviar CPF, CNPJ de clientes finais, nomes, identificadores de clientes finais ou de consultas, resultados, carteiras ou listas individuais. O ERP rejeita campos desconhecidos com HTTP 400.
- `revisao`: inteiro a partir de 1. Uma revisão maior substitui o resumo anterior do mês antes da geração da cobrança. Revisão menor ou igual com outro `evento_id` retorna 409.
- `fechado: false`: resumo parcial, permitido durante o mês; não gera cobrança.
- `fechado: true`: somente depois do encerramento do mês. O ERP cria uma única cobrança mensal para a Acesys. Se o total for zero, registra o mês sem cobrança.
- O ERP calcula os valores pela versão global de cada item. Para cada combinação de produto e versão:
  - `vendas = (quantidade - quantidade_estornada) × preco_centavos`;
  - `participação = arredondamento de vendas × participação / 100`;
  - `valor AHR = vendas − participação`.
  - Vendas e estornos são calculados separadamente e depois subtraídos.
- A mensalidade global é cobrada uma vez por mês, conforme a configuração vigente no último instante do mês.
- Se os estornos superarem o valor do mês, o saldo credor é abatido do mês seguinte.
- Depois de fechado, o mês não aceita outro conteúdo. Estornos posteriores entram no mês em que ocorrerem.
- Se uma cobrança mensal for cancelada, o financeiro pode liberá-la no ERP para receber uma nova revisão.

Resposta 200:

```json
{
  "ok": true,
  "mes": "2027-03",
  "revisao": 1,
  "cobranca_id": "7d9c2b1e-5a6f-4c3d-9e8f-1a2b3c4d5e6f",
  "erp_titulo_id": "8d9c2b1e-5a6f-4c3d-9e8f-1a2b3c4d5e6f",
  "referencia": "global-2027-03",
  "vendas_centavos": 1382000,
  "participacao_acesys_centavos": 207300,
  "valor_bruto_centavos": 1174700,
  "retencoes_centavos": 29368,
  "valor_liquido_centavos": 1145332
}
```

`vendas_centavos` corresponde às consultas dos clientes finais, descontados os estornos. A mensalidade entra em `valor_bruto_centavos`.

Sem cobrança, `cobranca_id`, `erp_titulo_id` e `referencia` são `null`. Repetir o mesmo `evento_id` com o mesmo corpo devolve a resposta original com `"duplicado": true`. Mesmo identificador com conteúdo diferente retorna 409.

### ERP → portal: cobrança, pagamento e NFS-e

Todos os eventos abaixo incluem `contrato: 2`, `evento_id`, `tipo`, `erp_cliente_id` (Acesys) e `mes`. A `referencia` é `global-AAAA-MM`; se uma cobrança cancelada for refeita, a nova referência recebe o sufixo `-2`, `-3` etc. Esses eventos dizem respeito somente à fatura da Acesys e **não alteram o saldo dos clientes finais**.

| `tipo` | Campos adicionais |
| --- | --- |
| `cobranca.emitida` | `referencia`, `erp_titulo_id`, `meio`, `vencimento`, `pix_emv`, `linha_digitavel`, `pdf_url`, `valor_bruto_centavos`, `retencoes`, `valor_liquido_centavos` |
| `pagamento.confirmado` | `pagamento_id`, `valor_pago_centavos`, `modalidade: "pos_pago"`, `referencia`, `valor_bruto_centavos`, `retencoes_centavos`, `split_payment_centavos` |
| `cobranca.cancelada` | `referencia`, `motivo` |
| `pagamento.estornado` | `estorno_id`, `pagamento_id`, `referencia`, `valor_centavos`, `motivo` |
| `nfse.emitida` | `referencia`, `numero`, `valor_centavos` (valor bruto) |
| `nfse.cancelada` | `referencia`, `numero` |

`retencoes` é um objeto com `irrf`, `csll`, `pis`, `cofins`, `iss` e `inss`, em centavos. O Pix ou boleto cobra o valor líquido. `valor_pago_centavos` é o dinheiro efetivamente recebido pela AHR. Resposta do portal: `{"status":"aplicado"}` ou `{"status":"aplicado","duplicado":true}`.

#### Conciliação

```json
{
  "evento_id": "uuid",
  "tipo": "conciliacao.consultar",
  "contrato": 2,
  "erp_cliente_id": "0b8e6c1a-3f4d-4a2b-8c7d-9e0f1a2b3c4d",
  "mes": "2027-03"
}
```

Resposta:

```json
{
  "status": "ok",
  "contrato": 2,
  "itens": [
    {
      "produto": "serasa",
      "versao_configuracao": 1,
      "fornecedor": "getbyte",
      "quantidade": 1000,
      "franquia": 0,
      "quantidade_estornada": 0,
      "custo_centavos": 790000
    }
  ],
  "cobrancas": [
    {
      "referencia": "global-2027-03",
      "valor_centavos": 1145332,
      "status": "emitida"
    }
  ]
}
```

`valor_centavos` da cobrança é o valor líquido. `status`: `solicitada`, `emitida`, `paga`, `cancelada` ou `estornada`. Não retornar a lista de consultas.

### Erros

O ERP responde com `{"message":"..."}`:

- 400: dados inválidos ou campo não permitido.
- 401: assinatura inválida ou expirada.
- 403: `erp_cliente_id` diferente da Acesys cadastrada como pagadora.
- 409: conflito de idempotência, revisão ou mês já fechado.
- 410: evento da integração anterior por cliente.
- 503: integração ou banco indisponível; tentar novamente.

### Transição

- O ERP deixa de enviar `cliente.configuracao_alterada`. Ao receber a primeira configuração global, o portal passa a usá-la para todas as empresas e ignora configurações antigas por cliente.
- Novos eventos `recarga.solicitada`, `fechamento.criado` e `consumo.resumo` sem `contrato: 2` recebem HTTP 410. Recargas e cobranças dos clientes finais passam a ser feitas pela própria Acesys.
- Cobranças antigas já existentes continuam preservadas no ERP. Eventos financeiros dessas cobranças antigas continuam no formato anterior, sem `contrato: 2`.
- Atualizar o portal para aceitar a versão 2 antes de ativar a configuração global no ERP.
