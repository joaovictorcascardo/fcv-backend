import assert from "node:assert/strict";
import test from "node:test";
import type { Knex } from "knex";
import db from "../src/database/db";
import { encerrarCampanhas } from "../src/jobs/encerrarCampanhas";

test.after(() => db.destroy());

type Campanha = { id: number; status: string; data_fim: string };

function bancoFalso(campanhas: Campanha[], livre = 1) {
  const travas: string[] = [];
  const trx: any = (tabela: string) => {
    assert.equal(tabela, "campanha_evento");
    let filtradas = campanhas;
    const consulta = {
      whereIn(coluna: keyof Campanha, valores: string[]) {
        filtradas = filtradas.filter((c) => valores.includes(String(c[coluna])));
        return consulta;
      },
      where(coluna: keyof Campanha, operador: string, valor: string) {
        assert.equal(operador, "<");
        filtradas = filtradas.filter((c) => String(c[coluna]) < valor);
        return consulta;
      },
      async update(dados: Partial<Campanha>) {
        filtradas.forEach((c) => Object.assign(c, dados));
        return filtradas.length;
      },
    };
    return consulta;
  };
  trx.raw = async (sql: string, [nome]: string[]) => {
    travas.push(`${sql.split("(")[0].replace("SELECT ", "")}:${nome}`);
    return [[{ livre }]];
  };
  const conexao = { transaction: async (corpo: (t: unknown) => unknown) => corpo(trx) } as unknown as Knex;
  return { conexao, travas };
}

const momento = "2026-11-30 10:00:00";

test("rotina de campanhas: encerra so as vencidas e devolve quantas mudaram", async () => {
  const campanhas: Campanha[] = [
    { id: 1, status: "ATIVA", data_fim: "2026-10-31" },
    { id: 2, status: "PLANEJADA", data_fim: "2026-11-29" },
    { id: 3, status: "ATIVA", data_fim: "2026-11-30" },
    { id: 4, status: "CANCELADA", data_fim: "2026-10-31" },
    { id: 5, status: "PLANEJADA", data_fim: "2026-12-31" },
    { id: 6, status: "ENCERRADA", data_fim: "2026-09-30" },
  ];
  const { conexao, travas } = bancoFalso(campanhas);

  assert.equal(await encerrarCampanhas(conexao, momento), 2);
  assert.deepEqual(
    campanhas.map((c) => c.status),
    ["ENCERRADA", "ENCERRADA", "ATIVA", "CANCELADA", "PLANEJADA", "ENCERRADA"],
  );
  assert.deepEqual(travas, ["GET_LOCK:fcv_encerrar_campanhas", "RELEASE_LOCK:fcv_encerrar_campanhas"]);
  assert.equal(await encerrarCampanhas(conexao, momento), 0);
});

test("rotina de campanhas: campanha que termina hoje so encerra no dia seguinte", async () => {
  const campanhas: Campanha[] = [{ id: 1, status: "ATIVA", data_fim: "2026-11-30" }];
  const { conexao } = bancoFalso(campanhas);

  assert.equal(await encerrarCampanhas(conexao, "2026-11-30 23:59:59"), 0);
  assert.equal(campanhas[0].status, "ATIVA");
  assert.equal(await encerrarCampanhas(conexao, "2026-12-01 00:00:00"), 1);
  assert.equal(campanhas[0].status, "ENCERRADA");
});

test("rotina de campanhas: nao mexe em nada se outra instancia tem a trava", async () => {
  const campanhas: Campanha[] = [{ id: 1, status: "ATIVA", data_fim: "2026-10-31" }];
  const { conexao, travas } = bancoFalso(campanhas, 0);

  assert.equal(await encerrarCampanhas(conexao, momento), null);
  assert.equal(campanhas[0].status, "ATIVA");
  assert.deepEqual(travas, ["GET_LOCK:fcv_encerrar_campanhas"]);
});
