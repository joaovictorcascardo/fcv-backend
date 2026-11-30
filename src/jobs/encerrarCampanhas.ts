import type { Knex } from "knex";
import db from "../database/db";
import { agora } from "../utils/tempo";

const TRAVA = "fcv_encerrar_campanhas";

export async function encerrarCampanhas(conexao: Knex = db, momento: string = agora()): Promise<number | null> {
  const hoje = momento.slice(0, 10);
  return conexao.transaction(async (trx): Promise<number | null> => {
    const [linhas] = await trx.raw("SELECT GET_LOCK(?, 0) AS livre", [TRAVA]);
    if (Number(linhas[0]?.livre) !== 1) return null;
    try {
      return await trx("campanha_evento")
        .whereIn("status", ["ATIVA", "PLANEJADA"])
        .where("data_fim", "<", hoje)
        .update({ status: "ENCERRADA" });
    } finally {
      await trx.raw("SELECT RELEASE_LOCK(?)", [TRAVA]);
    }
  });
}

export function iniciarRotinaCampanhas(minutos = Number(process.env.CAMPANHAS_MINUTOS) || 60) {
  const rodar = async () => {
    try {
      const total = await encerrarCampanhas();
      if (total) console.log(`Rotina de campanhas: ${total} campanha(s) marcadas como ENCERRADA`);
    } catch (erro) {
      console.error("Rotina de campanhas falhou:", erro instanceof Error ? erro.message : erro);
    }
  };
  void rodar();
  return setInterval(rodar, minutos * 60_000);
}
