import assert from "node:assert/strict";
import test from "node:test";
import jwt from "jsonwebtoken";
import knex from "knex";
import db from "../src/database/db";
import { resgateController } from "../src/controllers/resgateController";
import { resgateModel } from "../src/models/resgateModel";
import { autenticar } from "../src/middlewares/autenticar";
import { acessoModel } from "../src/models/acessoModel";
import { atualizarDecisaoCondicional } from "../src/queries/validacao";
import { gerarCodigoValidacao, normalizarCodigo } from "../src/utils/codigo";
import { comTempo, combinarObservacoes } from "../src/utils/resgate";

test.after(() => db.destroy());

async function comModel(model: any, trocas: Record<string, Function>, corpo: () => Promise<void>) {
  const originais = Object.fromEntries(Object.keys(trocas).map((nome) => [nome, model[nome]]));
  Object.assign(model, trocas);
  try {
    await corpo();
  } finally {
    Object.assign(model, originais);
  }
}

async function executar(
  acao: Function,
  { params = {}, body = {}, usuario = { id: 10, escopo: "CONVENIADO" } }: { params?: Record<string, any>; body?: unknown; usuario?: object } = {},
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

test("código de validação: gera 6 caracteres válidos e normaliza UUID e código curto", () => {
  const gerado = gerarCodigoValidacao();
  assert.match(gerado, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  assert.equal(normalizarCodigo(" ab-23 45 "), "AB2345");
  assert.equal(
    normalizarCodigo("  550E8400-E29B-41D4-A716-446655440000 "),
    "550e8400-e29b-41d4-a716-446655440000",
  );
  assert.equal(normalizarCodigo(""), null);
  assert.equal(normalizarCodigo(123), null);
  assert.equal(normalizarCodigo("x".repeat(65)), null);
});

test("combinarObservacoes preserva texto anterior ao registrar motivo", () => {
  assert.equal(combinarObservacoes(null, undefined), undefined);
  assert.equal(combinarObservacoes(null, "Documento vencido"), "Documento vencido");
  assert.equal(combinarObservacoes("  Nota prévia  ", "Recusado no balcão"), "Nota prévia\nRecusado no balcão");
});

test("comTempo trata expiração no segundo exato como EXPIRADA e 1 segundo antes como PENDENTE", () => {
  const base = { id: 1, status: "PENDENTE", data_expiracao: "2026-11-30 12:00:00" };
  const antes = comTempo(base, "2026-11-30 11:59:59");
  assert.equal(antes.status, "PENDENTE");
  assert.equal(antes.segundos_restantes, 1);

  const limite = comTempo(base, "2026-11-30 12:00:00");
  assert.equal(limite.status, "EXPIRADA");
  assert.equal(limite.segundos_restantes, 0);
});

test("atualização condicional da decisão exige status PENDENTE, prazo vigente e oferta compatível", () => {
  const banco = knex({ client: "mysql2" });
  try {
    const sql = atualizarDecisaoCondicional(banco, {
      id: 42,
      ofertaId: 7,
      status: "APROVADA",
      momento: "2026-11-29 12:00:00",
      canal: "APP_CONVENIADO",
    }).toSQL();
    assert.ok(!Array.isArray(sql));
    assert.match(
      sql.sql,
      /^update `utilizacao` set .* where `id` = \? and `status` = \? and `data_expiracao` > \? and \(`beneficio_conveniado_id` is null or `beneficio_conveniado_id` = \?\)$/,
    );
    assert.deepEqual(sql.bindings.slice(-4), [42, "PENDENTE", "2026-11-29 12:00:00", 7]);
  } finally {
    void banco.destroy();
  }
});

test("POST /validacao/:id/aprovar e /reprovar exigem ID numérico positivo e rejeitam código no lugar do ID", async () => {
  await comModel(
    resgateModel,
    {
      decidir: async () => assert.fail("não deve decidir quando o ID é inválido"),
    },
    async () => {
      for (const acao of [resgateController.aprovar, resgateController.reprovar]) {
        for (const id of ["ABC123", "550e8400-e29b-41d4-a716-446655440000", "0", "-1", "1.5"]) {
          const resposta = await executar(acao, { params: { id } });
          assert.equal(resposta.status, 400, id);
          assert.equal(resposta.corpo.erro, "ID inválido. Informe um número inteiro positivo");
        }
      }
    },
  );
});

test("POST /validacao/:id/aprovar e /reprovar usam apenas o conveniado do JWT e validam canal e motivo", async () => {
  const chamadas: unknown[][] = [];
  await comModel(
    resgateModel,
    {
      decidir: async (...args: unknown[]) => {
        chamadas.push(args);
        return { id: args[1], status: args[2] ? "APROVADA" : "REPROVADA" };
      },
    },
    async () => {
      const aprovacao = await executar(resgateController.aprovar, {
        params: { id: "19" },
        body: { conveniado_id: 999, canal_validacao: "TERMINAL_IOT" },
        usuario: { id: 4, escopo: "CONVENIADO" },
      });
      assert.equal(aprovacao.status, 200);
      assert.deepEqual(chamadas[0], [4, 19, true, "TERMINAL_IOT", undefined]);

      const reprovacao = await executar(resgateController.reprovar, {
        params: { id: "19" },
        body: { conveniado_id: 999, motivo: "  Fora da regra  " },
        usuario: { id: 4, escopo: "CONVENIADO" },
      });
      assert.equal(reprovacao.status, 200);
      assert.deepEqual(chamadas[1], [4, 19, false, "APP_CONVENIADO", "Fora da regra"]);

      const canalInvalido = await executar(resgateController.aprovar, {
        params: { id: "19" },
        body: { canal_validacao: "WHATSAPP" },
      });
      assert.equal(canalInvalido.status, 400);

      const motivoLongo = await executar(resgateController.reprovar, {
        params: { id: "19" },
        body: { motivo: "a".repeat(501) },
      });
      assert.equal(motivoLongo.status, 400);
    },
  );
});

test("autenticar rejeita JWT com id inválido antes de consultar o banco", async () => {
  const segredoAnterior = process.env.JWT_SEGREDO;
  process.env.JWT_SEGREDO = "segredo-exclusivo-teste-resgate";
  try {
    const tokenInvalido = jwt.sign({ id: "nao-numerico", escopo: "CONVENIADO" }, process.env.JWT_SEGREDO, {
      algorithm: "HS256",
      expiresIn: "5m",
    });
    await comModel(
      acessoModel,
      {
        buscarPorId: async () => assert.fail("não deve consultar o banco com dados.id inválido"),
      },
      async () => {
        const resposta = { status: 200, corpo: undefined as any, chamouNext: false };
        const res = {
          locals: {},
          status(codigo: number) {
            resposta.status = codigo;
            return this;
          },
          json(corpo: unknown) {
            resposta.corpo = corpo;
            return this;
          },
        };
        await autenticar({ headers: { authorization: `Bearer ${tokenInvalido}` } } as any, res as any, () => {
          resposta.chamouNext = true;
        });
        assert.equal(resposta.status, 401);
        assert.equal(resposta.chamouNext, false);
      },
    );
  } finally {
    if (segredoAnterior === undefined) delete process.env.JWT_SEGREDO;
    else process.env.JWT_SEGREDO = segredoAnterior;
  }
});
