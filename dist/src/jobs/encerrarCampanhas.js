"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.encerrarCampanhas = encerrarCampanhas;
exports.iniciarRotinaCampanhas = iniciarRotinaCampanhas;
const db_1 = __importDefault(require("../database/db"));
const tempo_1 = require("../utils/tempo");
const TRAVA = "fcv_encerrar_campanhas";
async function encerrarCampanhas(conexao = db_1.default, momento = (0, tempo_1.agora)()) {
    const hoje = momento.slice(0, 10);
    return conexao.transaction(async (trx) => {
        const [linhas] = await trx.raw("SELECT GET_LOCK(?, 0) AS livre", [TRAVA]);
        if (Number(linhas[0]?.livre) !== 1)
            return null;
        try {
            return await trx("campanha_evento")
                .whereIn("status", ["ATIVA", "PLANEJADA"])
                .where("data_fim", "<", hoje)
                .update({ status: "ENCERRADA" });
        }
        finally {
            await trx.raw("SELECT RELEASE_LOCK(?)", [TRAVA]);
        }
    });
}
function iniciarRotinaCampanhas(minutos = Number(process.env.CAMPANHAS_MINUTOS) || 60) {
    const rodar = async () => {
        try {
            const total = await encerrarCampanhas();
            if (total)
                console.log(`Rotina de campanhas: ${total} campanha(s) marcadas como ENCERRADA`);
        }
        catch (erro) {
            console.error("Rotina de campanhas falhou:", erro instanceof Error ? erro.message : erro);
        }
    };
    void rodar();
    return setInterval(rodar, minutos * 60_000);
}
