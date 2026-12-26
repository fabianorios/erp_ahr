import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { criarCobrancaPortal, validarEventoPortal, verificarAssinaturaPortal } from "../../server/portal-cobranca.ts";
import { assinarEventoPortal } from "../../server/portal-consultas.ts";
import { validarConfiguracaoPortal } from "../../src/services/erp/portal-consultas.ts";

const cliente = "0b8e6c1a-3f4d-4a2b-8c7d-9e0f1a2b3c4d";
const segredo = "segredo-ficticio-para-testes-com-32-caracteres";
process.env.PORTAL_ERP_SECRET = segredo;
delete process.env.PORTAL_TO_ERP_SECRET;

const recarga = () => ({
  evento_id: randomUUID(), tipo: "recarga.solicitada", erp_cliente_id: cliente,
  recarga_id: randomUUID(), valor_centavos: 2000, meio: "pix", versao_configuracao: 1,
});
const fechamento = () => ({
  evento_id: randomUUID(), tipo: "fechamento.criado", erp_cliente_id: cliente,
  fechamento_id: randomUUID(), periodo: "2026-11-30", modalidade: "pos_pago", meio: "boleto",
  vencimento: "2026-12-10",
  itens: [{ produto: "serasa", quantidade: 2, franquia: 1, valor_centavos: 1200 }],
  consumo_centavos: 1200, mensalidade_centavos: 1000, valor_centavos: 2200, versao_configuracao: 1,
});

after(() => {
  delete process.env.PORTAL_ERP_SECRET;
  delete process.env.PORTAL_TO_ERP_SECRET;
});

describe("cobrança do portal de consultas", () => {
  it("aceita somente mensagens assinadas e dentro do prazo", () => {
    const corpo = JSON.stringify(recarga());
    const agora = new Date().toISOString();
    const assinatura = assinarEventoPortal(segredo, agora, corpo);
    assert.equal(verificarAssinaturaPortal(corpo, agora, assinatura), true);
    assert.equal(verificarAssinaturaPortal(corpo + " ", agora, assinatura), false);
    assert.equal(verificarAssinaturaPortal(corpo, agora, undefined), false);
    const antigo = new Date(Date.now() - 6 * 60_000).toISOString();
    assert.equal(verificarAssinaturaPortal(corpo, antigo, assinarEventoPortal(segredo, antigo, corpo)), false);
    const outro = "outro-segredo-ficticio-com-mais-de-32-caracteres";
    process.env.PORTAL_TO_ERP_SECRET = outro;
    try {
      assert.equal(verificarAssinaturaPortal(corpo, agora, assinatura), false);
      assert.equal(verificarAssinaturaPortal(corpo, agora, assinarEventoPortal(outro, agora, corpo)), true);
    } finally {
      delete process.env.PORTAL_TO_ERP_SECRET;
    }
  });

  it("valida recargas e fechamentos", () => {
    assert.doesNotThrow(() => validarEventoPortal(recarga()));
    assert.doesNotThrow(() => validarEventoPortal(fechamento()));
    assert.throws(() => validarEventoPortal({ ...recarga(), valor_centavos: 499 }));
    assert.throws(() => validarEventoPortal({ ...recarga(), valor_centavos: 500.5 }));
    assert.throws(() => validarEventoPortal({ ...fechamento(), valor_centavos: 2100 }));
    assert.throws(() => validarEventoPortal({ ...fechamento(), periodo: "2026-02-30" }));
    assert.throws(() => validarEventoPortal({ ...fechamento(), modalidade: "pre_pago" }));
    assert.throws(() => validarEventoPortal({ ...recarga(), tipo: "desconhecido" }));
  });

  it("valida mensalidade, franquias, preços padrão e outros birôs", () => {
    const base = {
      vigente_desde: null, ativo: true,
      produtos: [
        { produto: "spc", preco_centavos: 500, usar_preco_padrao: true },
        { produto: "boa_vista", preco_centavos: 600 },
        { produto: "quod", preco_centavos: 300 },
      ],
      limite_mensal_centavos: null,
      permitir_nao_cadastrados: true,
      mensalidade_centavos: 1000,
      franquias: { spc: 5 },
      limite_diario_centavos: 2000,
      alerta_saldo_centavos: 1000,
      faturamento: { modalidade: "pre_pago", meio: "pix", nfse: "consumo" },
    };
    const c = validarConfiguracaoPortal(base);
    assert.equal(c.mensalidade_centavos, 1000);
    assert.equal(c.produtos[0].usar_preco_padrao, true);
    assert.deepEqual(c.franquias, { spc: 5 });
    assert.equal(c.faturamento.nfse, "consumo");
    assert.throws(() => validarConfiguracaoPortal({ ...base, franquias: { spc: -1 } }));
    assert.throws(() => validarConfiguracaoPortal({ ...base, franquias: { spc: 1.5 } }));
    assert.throws(() => validarConfiguracaoPortal({ ...base, faturamento: { ...base.faturamento, nfse: "outro" } }));
  });

  it("registra eventos repetidos e não emite cobranças externas quando desativado", async () => {
    delete process.env.PORTAL_COBRANCA_HABILITADA;
    const cobrancaId = randomUUID();
    const recebidos = new Map<string, string>();
    let chamadas = 0;
    const configuracao = { faturamento: { modalidade: "pre_pago", meio: "pix", emissao: "automatica" } };
    const db = {
      from(tabela: string) {
        const q: any = {
          select: () => q, eq: () => q, order: () => q, limit: () => q, update: () => q,
          maybeSingle: async () => {
            if (tabela === "erp_cliente_portal") return { data: { corpo: JSON.stringify(configuracao) }, error: null };
            if (tabela === "erp_portal_cobrancas") {
              return { data: { id: cobrancaId, cliente_id: cliente, tipo: "recarga", status: "aguardando_aprovacao", nfse_status: "pendente", configuracao }, error: null };
            }
            return { data: null, error: null };
          },
          then: (resolve: (v: unknown) => unknown) => Promise.resolve({
            data: tabela === "user_roles" ? [{ role: "consultor" }] : [], error: null,
          }).then(resolve),
        };
        return q;
      },
      async rpc(nome: string, args: any) {
        if (nome === "erp_portal_bloquear") return { data: true, error: null };
        assert.equal(nome, "erp_portal_receber");
        chamadas++;
        const id = args.p_evento.evento_id;
        if (recebidos.has(id)) {
          if (recebidos.get(id) !== args.p_hash) return { data: null, error: { message: "PORTAL_EVENTO_CONFLITANTE" } };
          return { data: { ok: true, duplicado: true, cobranca_id: cobrancaId }, error: null };
        }
        recebidos.set(id, args.p_hash);
        return { data: { ok: true, cobranca_id: cobrancaId }, error: null };
      },
    } as unknown as SupabaseClient;
    const publico = { auth: { getUser: async () => ({ data: { user: { id: "u", email: "c@erp.local" } }, error: null }) } } as unknown as SupabaseClient;
    const servico = criarCobrancaPortal(db);
    const enviar = (e: unknown, valida = true) => {
      const corpo = JSON.stringify(e);
      const ts = new Date().toISOString();
      return servico.receber(corpo, ts, valida ? assinarEventoPortal(segredo, ts, corpo) : "00");
    };
    const e = recarga();
    assert.equal((await enviar(e, false)).status, 401);
    assert.equal(chamadas, 0);
    assert.equal((await enviar(e)).status, 200);
    assert.equal((await enviar(e)).corpo.duplicado, true);
    assert.equal((await enviar({ ...e, valor_centavos: 3000 })).status, 409);
    const negado = await servico.tratar(publico, "token", "GET", cliente, new URL("http://localhost/"), async () => ({}));
    assert.equal(negado.status, 403);

    const admin = {
      ...(db as any),
      from(tabela: string) {
        if (tabela !== "user_roles") return (db as any).from(tabela);
        const q: any = { select: () => q, eq: async () => ({ data: [{ role: "financeiro" }], error: null }) };
        return q;
      },
    } as unknown as SupabaseClient;
    const desativado = await criarCobrancaPortal(admin).tratar(
      publico, "token", "POST", cliente, new URL("http://localhost/"),
      async () => ({ acao: "emitir", id: cobrancaId }),
    );
    assert.equal(desativado.status, 409);
    assert.match(desativado.corpo.message, /desativada/);
  });
});
