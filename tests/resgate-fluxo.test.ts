import assert from "node:assert/strict";
import test from "node:test";
import type { Knex } from "knex";
import db from "../src/database/db";
import { resgateController } from "../src/controllers/resgateController";
import { ErroResgate, resgateModel } from "../src/models/resgateModel";

test.after(() => db.destroy());

type EstadoBanco = {
  conveniados: Array<{ id: number; usuario_id: number; nome_fantasia: string; status: string }>;
  ofertas: Array<{ id: number; beneficio_id: number; conveniado_id: number; status: string }>;
  beneficios: Array<{ id: number; nome: string; descricao: string; tipo_beneficio: string; valor: number; status: string }>;
  colaboradores: Array<{ id: number; usuario_id: number; nome: string; status: string }>;
  utilizacoes: Array<{
    id: number;
    colaborador_id: number;
    beneficio_id: number;
    beneficio_conveniado_id: number | null;
    token_qrcode: string;
    codigo_validacao: string;
    data_solicitacao: string;
    data_expiracao: string;
    data_validacao: string | null;
    valor_aplicado: number;
    canal_validacao: string | null;
    observacoes: string | null;
    status: string;
  }>;
};

async function executar(
  acao: Function,
  { params = {}, body = {}, usuario = { id: 4, escopo: "CONVENIADO" } }: { params?: Record<string, any>; body?: unknown; usuario?: object } = {},
) {
  const resposta = { status: 200, corpo: undefined as any };
  const res = {
    locals: { usuario },
    status(codigo: number) {
      resposta.status = codigo;
      return this;
    },
    json(corpo: unknown) {
      resposta.corpo = corpo;
      return this;
    },
  };
  await acao({ params, body }, res);
  return resposta;
}

async function comBancoEmMemoria(estado: EstadoBanco, corpo: (consultas: Knex.Sql[]) => Promise<void>) {
  const consultas: Knex.Sql[] = [];
  const client = db.client as any;
  const runnerOriginal = client.runner;
  const descTransactionOriginal = Object.getOwnPropertyDescriptor(db, "transaction")!;

  const detalharLinha = (u: EstadoBanco["utilizacoes"][number]) => {
    const beneficio = estado.beneficios.find((b) => b.id === u.beneficio_id);
    const oferta = estado.ofertas.find((o) => o.id === u.beneficio_conveniado_id);
    const conveniado = estado.conveniados.find((c) => c.id === oferta?.conveniado_id);
    const colaborador = estado.colaboradores.find((c) => c.id === u.colaborador_id);
    return {
      id: u.id,
      status: u.status,
      token_qrcode: u.token_qrcode,
      codigo_validacao: u.codigo_validacao,
      data_solicitacao: u.data_solicitacao,
      data_expiracao: u.data_expiracao,
      data_validacao: u.data_validacao,
      valor_aplicado: u.valor_aplicado,
      canal_validacao: u.canal_validacao,
      observacoes: u.observacoes,
      colaborador_id: u.colaborador_id,
      colaborador_nome: colaborador?.nome ?? "Colaborador",
      beneficio_id: u.beneficio_id,
      beneficio_nome: beneficio?.nome ?? "Benefício",
      beneficio_descricao: beneficio?.descricao ?? null,
      tipo_beneficio: beneficio?.tipo_beneficio ?? "VALOR_FIXO",
      beneficio_valor: beneficio?.valor ?? u.valor_aplicado,
      conveniado_id: conveniado?.id ?? null,
      conveniado_nome: conveniado?.nome_fantasia ?? null,
      beneficio_conveniado_id: u.beneficio_conveniado_id,
    };
  };

  client.runner = (builder: Knex.QueryBuilder) => ({
    async run() {
      const sql = builder.toSQL();
      assert.ok(!Array.isArray(sql));
      consultas.push(sql);

      // Força interleaving assíncrono real entre chamadas concorrentes.
      await Promise.resolve();

      if (sql.sql.startsWith("select * from `conveniado`")) {
        const [usuarioId] = sql.bindings;
        return estado.conveniados.find((c) => c.usuario_id === usuarioId);
      }
      if (sql.sql.startsWith("select * from `beneficio_conveniado`")) {
        const [beneficioId, conveniadoId, status] = sql.bindings;
        return estado.ofertas.find(
          (o) => o.beneficio_id === beneficioId && o.conveniado_id === conveniadoId && o.status === status,
        );
      }
      if (sql.sql.startsWith("select `status` from `beneficio`")) {
        const [id] = sql.bindings;
        const b = estado.beneficios.find((item) => item.id === id);
        return b ? { status: b.status } : undefined;
      }
      if (sql.sql.startsWith("select `status` from `colaborador`")) {
        const [id] = sql.bindings;
        const c = estado.colaboradores.find((item) => item.id === id);
        return c ? { status: c.status } : undefined;
      }
      if (sql.sql.startsWith("select `id` from `utilizacao`") && sql.sql.includes("for update")) {
        const [id] = sql.bindings;
        const u = estado.utilizacoes.find((item) => item.id === id);
        return u ? { id: u.id } : undefined;
      }
      if (sql.sql.startsWith("select `status`, `data_expiracao` from `utilizacao`")) {
        const [id] = sql.bindings;
        const u = estado.utilizacoes.find((item) => item.id === id);
        return u ? { status: u.status, data_expiracao: u.data_expiracao } : undefined;
      }
      if (sql.sql.startsWith("select `utilizacao`.`id`") && sql.sql.includes("from `utilizacao`")) {
        if (sql.sql.includes("`utilizacao`.`token_qrcode` = ?")) {
          const [codigo] = sql.bindings;
          const u = estado.utilizacoes.find((item) => item.token_qrcode === codigo || item.codigo_validacao === codigo);
          return u ? detalharLinha(u) : undefined;
        }
        const [id] = sql.bindings;
        const u = estado.utilizacoes.find((item) => item.id === id);
        return u ? detalharLinha(u) : undefined;
      }
      if (sql.sql.startsWith("update `utilizacao` set")) {
        const [id, statusEsperado, momento, ofertaId] = sql.bindings.slice(-4);
        const alvo = estado.utilizacoes.find(
          (u) =>
            u.id === id &&
            u.status === statusEsperado &&
            u.data_expiracao > String(momento) &&
            (u.beneficio_conveniado_id === null || u.beneficio_conveniado_id === ofertaId),
        );
        if (!alvo) return 0;

        const atribuicoes = sql.sql.slice("update `utilizacao` set ".length, sql.sql.indexOf(" where ")).split(", ");
        atribuicoes.forEach((parte, idx) => {
          const coluna = parte.split(" = ")[0].replace(/`/g, "") as keyof typeof alvo;
          (alvo as any)[coluna] = sql.bindings[idx];
        });
        return 1;
      }

      throw new Error(`Consulta não mapeada no stub em memória: ${sql.sql}`);
    },
  });

  Object.defineProperty(db, "transaction", {
    value: async (callback: (trx: Knex.Transaction) => Promise<unknown>) => callback(db as unknown as Knex.Transaction),
    configurable: true,
    writable: true,
  });

  try {
    await corpo(consultas);
  } finally {
    client.runner = runnerOriginal;
    Object.defineProperty(db, "transaction", descTransactionOriginal);
  }
}

function estadoBase(): EstadoBanco {
  return {
    conveniados: [
      { id: 1, usuario_id: 4, nome_fantasia: "Farmácia Central", status: "ATIVO" },
      { id: 2, usuario_id: 5, nome_fantasia: "Academia Foco", status: "ATIVO" },
    ],
    ofertas: [
      { id: 10, beneficio_id: 1, conveniado_id: 1, status: "ATIVO" },
      { id: 20, beneficio_id: 2, conveniado_id: 2, status: "ATIVO" },
    ],
    beneficios: [
      { id: 1, nome: "Desconto Farmácia", descricao: "10% em medicamentos", tipo_beneficio: "PERCENTUAL", valor: 10, status: "ATIVO" },
      { id: 2, nome: "Mensalidade Academia", descricao: "Valor fixo", tipo_beneficio: "VALOR_FIXO", valor: 50, status: "ATIVO" },
    ],
    colaboradores: [{ id: 2, usuario_id: 2, nome: "Bruno", status: "ATIVO" }],
    utilizacoes: [
      {
        id: 100,
        colaborador_id: 2,
        beneficio_id: 1,
        beneficio_conveniado_id: null,
        token_qrcode: "550e8400-e29b-41d4-a716-446655440000",
        codigo_validacao: "ABC234",
        data_solicitacao: "2026-11-29 10:00:00",
        data_expiracao: "2030-01-01 00:00:00",
        data_validacao: null,
        valor_aplicado: 10,
        canal_validacao: null,
        observacoes: null,
        status: "PENDENTE",
      },
    ],
  };
}

function criarBarreira(total: number) {
  let aguardando = 0;
  let liberar!: () => void;
  const porta = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  return async () => {
    aguardando++;
    if (aguardando === total) liberar();
    await porta;
  };
}

test("GET /validacao/:codigo retorna colaborador, benefício e id sem alterar o banco", async () => {
  const estado = estadoBase();
  await comBancoEmMemoria(estado, async (consultas) => {
    const resposta = await executar(resgateController.consultar, {
      params: { codigo: "ab-c234" },
      usuario: { id: 4, escopo: "CONVENIADO" },
    });
    assert.equal(resposta.status, 200);
    assert.equal(resposta.corpo.id, 100);
    assert.equal(resposta.corpo.colaborador_id, 2);
    assert.equal(resposta.corpo.colaborador_nome, "Bruno");
    assert.equal(resposta.corpo.beneficio_id, 1);
    assert.equal(resposta.corpo.beneficio_nome, "Desconto Farmácia");
    assert.equal(resposta.corpo.status, "PENDENTE");
    assert.equal(Object.hasOwn(resposta.corpo, "beneficio_conveniado_id"), false);

    const porUuidMaiusculo = await executar(resgateController.consultar, {
      params: { codigo: "550E8400-E29B-41D4-A716-446655440000" },
      usuario: { id: 4, escopo: "CONVENIADO" },
    });
    assert.equal(porUuidMaiusculo.status, 200);
    assert.equal(porUuidMaiusculo.corpo.id, 100);

    const codigoLongo = await executar(resgateController.consultar, {
      params: { codigo: "a".repeat(65) },
      usuario: { id: 4, escopo: "CONVENIADO" },
    });
    assert.equal(codigoLongo.status, 400);

    assert.equal(consultas.some((c) => c.sql.startsWith("update ")), false);
  });
});

test("cenário 1: validação rejeita código curto e UUID inexistentes e decisão rejeita ID inexistente com 404", async () => {
  const estado = estadoBase();
  const erro404 = (erro: unknown) => erro instanceof ErroResgate && erro.status === 404;

  await comBancoEmMemoria(estado, async (consultas) => {
    await assert.rejects(() => resgateModel.conferirParaValidar(4, "NAOEX1"), erro404);
    await assert.rejects(
      () => resgateModel.conferirParaValidar(4, "00000000-0000-4000-8000-000000000000"),
      erro404,
    );
    await assert.rejects(() => resgateModel.decidir(4, 999999, true, "APP_CONVENIADO"), erro404);
    await assert.rejects(() => resgateModel.decidir(4, 999999, false, "APP_CONVENIADO"), erro404);
    assert.equal(consultas.some((c) => c.sql.startsWith("update ")), false);
  });
});

test("cenário 2: resgate expirado é rejeitado na consulta sem UPDATE e impedido na aprovação e reprovação", async () => {
  const estado = estadoBase();
  estado.utilizacoes[0].data_expiracao = "2020-01-01 00:00:00";
  const erroExpirada = (erro: unknown) =>
    erro instanceof ErroResgate && erro.status === 409 && erro.extra.status === "EXPIRADA";

  await comBancoEmMemoria(estado, async (consultas) => {
    await assert.rejects(() => resgateModel.conferirParaValidar(4, "ABC234"), erroExpirada);
    assert.equal(consultas.some((c) => c.sql.startsWith("update ")), false);
    assert.equal(estado.utilizacoes[0].status, "PENDENTE");

    await assert.rejects(() => resgateModel.decidir(4, 100, true, "APP_CONVENIADO"), erroExpirada);
    await assert.rejects(() => resgateModel.decidir(4, 100, false, "APP_CONVENIADO"), erroExpirada);
    assert.equal(estado.utilizacoes[0].status, "PENDENTE");
    assert.equal(estado.utilizacoes[0].data_validacao, null);
  });
});

test("cenário 2b: prazo vencido entre a validação e a aprovação recusa a decisão sem alterar o banco", async () => {
  const estado = estadoBase();
  const erroExpirada = (erro: unknown) =>
    erro instanceof ErroResgate && erro.status === 409 && erro.extra.status === "EXPIRADA";

  await comBancoEmMemoria(estado, async (consultas) => {
    const validado = await resgateModel.conferirParaValidar(4, "550e8400-e29b-41d4-a716-446655440000");
    assert.equal(validado.resgate.id, 100);
    assert.equal(validado.resgate.status, "PENDENTE");

    estado.utilizacoes[0].data_expiracao = "2020-01-01 00:00:00";

    await assert.rejects(() => resgateModel.decidir(4, 100, true, "APP_CONVENIADO"), erroExpirada);
    await assert.rejects(() => resgateModel.decidir(4, 100, false, "APP_CONVENIADO"), erroExpirada);
    assert.equal(consultas.some((c) => c.sql.startsWith("update ")), false);
    assert.equal(estado.utilizacoes[0].status, "PENDENTE");
    assert.equal(estado.utilizacoes[0].beneficio_conveniado_id, null);
    assert.equal(estado.utilizacoes[0].data_validacao, null);
  });
});

test("cenário 3: benefício não vinculado ao conveniado e oferta pré-vinculada de outro conveniado são rejeitados", async () => {
  const estado = estadoBase();
  const erroNaoEncontrado = (erro: unknown) =>
    erro instanceof ErroResgate && erro.status === 404 && erro.message.includes("Resgate não encontrado neste estabelecimento");

  await comBancoEmMemoria(estado, async () => {
    await assert.rejects(() => resgateModel.conferirParaValidar(5, "ABC234"), erroNaoEncontrado);
    await assert.rejects(() => resgateModel.decidir(5, 100, true, "APP_CONVENIADO"), erroNaoEncontrado);
    await assert.rejects(() => resgateModel.decidir(5, 100, false, "APP_CONVENIADO"), erroNaoEncontrado);

    estado.ofertas.push({ id: 30, beneficio_id: 1, conveniado_id: 2, status: "ATIVO" });
    estado.utilizacoes[0].beneficio_conveniado_id = 10;
    await assert.rejects(() => resgateModel.conferirParaValidar(5, "ABC234"), erroNaoEncontrado);
    await assert.rejects(() => resgateModel.decidir(5, 100, true, "APP_CONVENIADO"), erroNaoEncontrado);
    await assert.rejects(() => resgateModel.decidir(5, 100, false, "APP_CONVENIADO"), erroNaoEncontrado);
    assert.equal(estado.utilizacoes[0].beneficio_conveniado_id, 10);
    assert.equal(estado.utilizacoes[0].status, "PENDENTE");
  });
});

test("cenário 4: resgate já aprovado impede nova validação, aprovação e reprovação sem alterar o registro", async () => {
  const estado = estadoBase();
  const erroAprovada = (erro: unknown) =>
    erro instanceof ErroResgate && erro.status === 409 && erro.extra.status === "APROVADA";

  await comBancoEmMemoria(estado, async () => {
    const aprovado = await resgateModel.decidir(4, 100, true, "APP_CONVENIADO");
    assert.equal(aprovado.status, "APROVADA");
    assert.equal(aprovado.conveniado_id, 1);
    const dataGravada = estado.utilizacoes[0].data_validacao;
    const ofertaGravada = estado.utilizacoes[0].beneficio_conveniado_id;

    await assert.rejects(() => resgateModel.conferirParaValidar(4, "ABC234"), erroAprovada);
    await assert.rejects(() => resgateModel.decidir(4, 100, true, "APP_CONVENIADO"), erroAprovada);
    await assert.rejects(() => resgateModel.decidir(4, 100, false, "APP_CONVENIADO", "Recusa tardia"), erroAprovada);
    assert.equal(estado.utilizacoes[0].status, "APROVADA");
    assert.equal(estado.utilizacoes[0].data_validacao, dataGravada);
    assert.equal(estado.utilizacoes[0].beneficio_conveniado_id, ofertaGravada);
  });
});

test("cenário 4b: resgate já reprovado impede nova validação, aprovação e reprovação sem alterar o registro", async () => {
  const estado = estadoBase();
  const erroReprovada = (erro: unknown) =>
    erro instanceof ErroResgate && erro.status === 409 && erro.extra.status === "REPROVADA";

  await comBancoEmMemoria(estado, async () => {
    const reprovado = await resgateModel.decidir(4, 100, false, "APP_CONVENIADO", "Recusado");
    assert.equal(reprovado.status, "REPROVADA");
    const dataGravada = estado.utilizacoes[0].data_validacao;
    const ofertaGravada = estado.utilizacoes[0].beneficio_conveniado_id;

    await assert.rejects(() => resgateModel.conferirParaValidar(4, "ABC234"), erroReprovada);
    await assert.rejects(() => resgateModel.decidir(4, 100, true, "APP_CONVENIADO"), erroReprovada);
    await assert.rejects(() => resgateModel.decidir(4, 100, false, "APP_CONVENIADO", "Segunda recusa"), erroReprovada);
    assert.equal(estado.utilizacoes[0].status, "REPROVADA");
    assert.equal(estado.utilizacoes[0].data_validacao, dataGravada);
    assert.equal(estado.utilizacoes[0].beneficio_conveniado_id, ofertaGravada);
    assert.equal(estado.utilizacoes[0].observacoes, "Recusado");
  });
});

test("cenário 5: duas aprovações simultâneas com barreira efetivam apenas uma aprovação pelo UPDATE condicional", async () => {
  const estado = estadoBase();
  estado.ofertas.push({ id: 30, beneficio_id: 1, conveniado_id: 2, status: "ATIVO" });

  await comBancoEmMemoria(estado, async () => {
    const largarJuntas = criarBarreira(2);
    const resultados = await Promise.allSettled([
      largarJuntas().then(() => resgateModel.decidir(4, 100, true, "APP_CONVENIADO")),
      largarJuntas().then(() => resgateModel.decidir(5, 100, true, "APP_CONVENIADO")),
    ]);

    const sucessos = resultados.filter((r): r is PromiseFulfilledResult<any> => r.status === "fulfilled");
    const falhas = resultados.filter((r): r is PromiseRejectedResult => r.status === "rejected");

    assert.equal(sucessos.length, 1);
    assert.equal(falhas.length, 1);
    assert.equal(sucessos[0].value.status, "APROVADA");
    assert.ok(falhas[0].reason instanceof ErroResgate);
    assert.equal(falhas[0].reason.status, 409);
    assert.equal(falhas[0].reason.extra.status, "APROVADA");
    assert.equal(estado.utilizacoes[0].status, "APROVADA");
    assert.equal(estado.utilizacoes[0].data_validacao, sucessos[0].value.data_validacao);
    assert.equal(estado.utilizacoes[0].beneficio_conveniado_id, sucessos[0].value.conveniado_id === 1 ? 10 : 30);
  });
});
