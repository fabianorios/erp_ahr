# ERP AHR

Fase 1 do ciclo da consultoria: centros de custo, clientes, despesas e contas a pagar, custo de pessoal com rateio, propostas, contratos, contas a receber, NFS-e e boleto lançados à mão, fluxo de caixa e margem.

O navegador fala com o projeto Supabase deste ERP pela URL e pela chave anon ou publishable. A service role fica só no servidor, em `POST /api/acesso`, para ler `public.user_roles` e conceder `admin` ao primeiro usuário autenticado. Os papéis seguintes são `consultor`, `editor` e `beta_tester`, os mesmos de `public.has_role`.

Não usa o banco do Gestão Consultoria.

## Variáveis

Ficam no `.env`, que não entra no git:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

## Banco

O schema deste projeto já está aplicado. O arquivo `sql/supabase-vazio-erp-fase1.sql` é a cópia do que foi executado. Não rode esse arquivo de novo.

Clientes ficam em `public.clients` (`name`, `document`, `email` e o endereço). O acesso ao financeiro passa por `public.user_roles`.

## Uso

```bash
npm install
npm test
npm run dev
```

## Portal de consultas

Em **Pessoas**, abra um cliente já cadastrado e use a aba **Portal de consultas** para definir consultas liberadas, preços, limites e faturamento pré-pago ou pós-pago. Essa configuração não depende de proposta comercial. Somente os papéis `admin` e `financeiro` podem consultar e alterar essa aba. O papel `financeiro` pode ser atribuído sozinho ou junto com outro papel em `public.user_roles`; sozinho, ele acessa apenas a lista de clientes e a configuração do portal.

Antes de usar:

1. Execute `sql/portal-consultas.sql` no banco do ERP.
2. Defina no servidor `PORTAL_CONSULTAS_URL`, com o endereço base do portal, e `PORTAL_ERP_SECRET`, com o mesmo segredo de pelo menos 32 caracteres usado pelo portal.
3. Vincule a empresa no portal ao `clients.id` mostrado na aba.

Cada gravação registra uma versão e seu autor. O servidor envia a configuração assinada para `POST /api/v1/interno/erp/eventos`. Se o envio falhar, a versão fica pendente e o servidor tenta novamente a cada minuto; a aba também permite reenviar manualmente.

A cobrança completa, incluindo recargas, fechamentos, pagamentos, estornos, NFS-e e margem, está descrita em [docs/portal-cobranca.md](docs/portal-cobranca.md).
