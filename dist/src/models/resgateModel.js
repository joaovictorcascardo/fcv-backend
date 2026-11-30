"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resgateModel = exports.formatarDataHora = exports.combinarObservacoes = exports.atualizarDecisaoCondicional = exports.ErroResgate = void 0;
const crypto_1 = require("crypto");
const db_1 = __importDefault(require("../database/db"));
const ciclo_1 = require("../utils/ciclo");
const codigo_1 = require("../utils/codigo");
const tempo_1 = require("../utils/tempo");
const resgate_1 = require("../utils/resgate");
Object.defineProperty(exports, "ErroResgate", { enumerable: true, get: function () { return resgate_1.ErroResgate; } });
Object.defineProperty(exports, "combinarObservacoes", { enumerable: true, get: function () { return resgate_1.combinarObservacoes; } });
Object.defineProperty(exports, "formatarDataHora", { enumerable: true, get: function () { return resgate_1.formatarDataHora; } });
const validacao_1 = require("../queries/validacao");
Object.defineProperty(exports, "atualizarDecisaoCondicional", { enumerable: true, get: function () { return validacao_1.atualizarDecisaoCondicional; } });
async function contarNoCiclo(trx, colaboradorId, beneficioId, inicio, momento) {
    const linha = await trx("utilizacao")
        .where({ colaborador_id: colaboradorId, beneficio_id: beneficioId })
        .where("data_solicitacao", ">=", inicio)
        .where(function () {
        this.where("status", "APROVADA").orWhere(function () {
            this.where("status", "PENDENTE").where("data_expiracao", ">", momento);
        });
    })
        .count("id as total")
        .first();
    return Number(linha?.total ?? 0);
}
async function codigoLivre(trx) {
    let codigo = (0, codigo_1.gerarCodigoValidacao)();
    while (await trx("utilizacao").where({ codigo_validacao: codigo }).first())
        codigo = (0, codigo_1.gerarCodigoValidacao)();
    return codigo;
}
async function inserirResgate(trx, dados) {
    for (let tentativa = 0; tentativa < 3; tentativa++) {
        try {
            const [novoId] = await trx("utilizacao").insert({
                ...dados,
                token_qrcode: (0, crypto_1.randomUUID)(),
                codigo_validacao: await codigoLivre(trx),
                status: "PENDENTE",
            });
            return novoId;
        }
        catch (erro) {
            if (erro?.code === "ER_DUP_ENTRY" && tentativa < 2)
                continue;
            throw erro;
        }
    }
    throw new resgate_1.ErroResgate(409, "Não foi possível gerar um código de resgate agora. Tente de novo");
}
exports.resgateModel = {
    async solicitar(usuarioId, beneficioId) {
        const momento = (0, tempo_1.agora)();
        const id = await db_1.default.transaction(async (trx) => {
            const colaborador = await trx("colaborador").where({ usuario_id: usuarioId }).forUpdate().first();
            if (!colaborador)
                throw new resgate_1.ErroResgate(404, "Cadastro de colaborador não encontrado");
            if (colaborador.status !== "ATIVO")
                throw new resgate_1.ErroResgate(403, "Seu cadastro de colaborador não está ativo");
            const beneficio = await trx("beneficio").where({ id: beneficioId }).first();
            if (!beneficio)
                throw new resgate_1.ErroResgate(404, "Benefício não encontrado");
            if (beneficio.status !== "ATIVO")
                throw new resgate_1.ErroResgate(409, "Este benefício não está ativo");
            const local = await trx("beneficio_conveniado")
                .join("conveniado", "conveniado.id", "beneficio_conveniado.conveniado_id")
                .where({ "beneficio_conveniado.beneficio_id": beneficioId, "beneficio_conveniado.status": "ATIVO", "conveniado.status": "ATIVO" })
                .first("beneficio_conveniado.id");
            if (!local)
                throw new resgate_1.ErroResgate(409, "Este benefício ainda não tem nenhum estabelecimento disponível");
            const aberto = await trx("utilizacao")
                .where({ colaborador_id: colaborador.id, beneficio_id: beneficioId, status: "PENDENTE" })
                .where("data_expiracao", ">", momento)
                .first("id", "data_expiracao");
            if (aberto) {
                throw new resgate_1.ErroResgate(409, "Você já tem um resgate deste benefício aguardando validação", {
                    utilizacao_id: aberto.id,
                    data_expiracao: aberto.data_expiracao,
                });
            }
            const regra = beneficio;
            const ciclo = (0, ciclo_1.cicloAtual)(regra, momento, colaborador.data_admissao);
            const usados = await contarNoCiclo(trx, colaborador.id, beneficioId, ciclo.inicio, momento);
            if (usados >= beneficio.quantidade_maxima_utilizacoes) {
                const renova = ciclo.fim ? ` Ele renova em ${(0, resgate_1.formatarDataHora)(ciclo.fim)}` : "";
                throw new resgate_1.ErroResgate(409, `Você já usou ${usados} de ${beneficio.quantidade_maxima_utilizacoes} neste ciclo.${renova}`.trim(), {
                    usados,
                    limite: beneficio.quantidade_maxima_utilizacoes,
                    renova_em: ciclo.fim,
                });
            }
            return inserirResgate(trx, {
                colaborador_id: colaborador.id,
                beneficio_id: beneficioId,
                data_solicitacao: momento,
                data_expiracao: (0, ciclo_1.calcularExpiracao)(regra, momento),
                valor_aplicado: beneficio.valor,
            });
        });
        return this.buscarDoColaborador(usuarioId, id);
    },
    async buscarDoColaborador(usuarioId, id) {
        const resgate = await (0, validacao_1.detalharResgate)(db_1.default).where({ "utilizacao.id": id, "usuario.id": usuarioId }).first();
        return resgate ? (0, resgate_1.comTempo)(resgate, (0, tempo_1.agora)()) : null;
    },
    async cancelar(usuarioId, id) {
        const momento = (0, tempo_1.agora)();
        const resgate = await this.buscarDoColaborador(usuarioId, id);
        if (!resgate)
            throw new resgate_1.ErroResgate(404, "Resgate não encontrado");
        if (resgate.status !== "PENDENTE") {
            throw new resgate_1.ErroResgate(409, resgate_1.MENSAGEM_ENCERRADO[resgate.status] ?? "Este resgate já foi encerrado", { status: resgate.status });
        }
        const alterados = await (0, db_1.default)("utilizacao")
            .where({ id, status: "PENDENTE" })
            .where("data_expiracao", ">", momento)
            .update({ status: "CANCELADA" });
        if (!alterados)
            throw new resgate_1.ErroResgate(409, "Este resgate acabou de mudar de situação. Consulte de novo");
        return this.buscarDoColaborador(usuarioId, id);
    },
    async conferirParaValidar(usuarioConveniadoId, codigo) {
        return (0, validacao_1.validarResgateParaConveniado)(db_1.default, usuarioConveniadoId, { codigo }, true);
    },
    async decidir(usuarioConveniadoId, resgateId, aprovar, canal, motivo) {
        const resultado = await db_1.default.transaction(async (trx) => {
            // Lock exclusivo antes de qualquer leitura garante snapshot atualizado no InnoDB (REPEATABLE READ).
            await trx("utilizacao").where({ id: resgateId }).forUpdate().first("id");
            const { resgate, oferta } = await (0, validacao_1.validarResgateParaConveniado)(trx, usuarioConveniadoId, { id: resgateId }, aprovar);
            const momento = (0, tempo_1.agora)();
            const observacoes = (0, resgate_1.combinarObservacoes)(resgate.observacoes, motivo);
            const alterados = await (0, validacao_1.atualizarDecisaoCondicional)(trx, {
                id: resgate.id,
                ofertaId: oferta.id,
                status: aprovar ? "APROVADA" : "REPROVADA",
                momento,
                canal,
                observacoes,
            });
            if (!alterados)
                return null;
            const final = await (0, validacao_1.detalharResgate)(trx).where("utilizacao.id", resgate.id).first();
            return (0, resgate_1.comTempo)(final, momento);
        });
        if (!resultado) {
            const atual = await (0, db_1.default)("utilizacao").where({ id: resgateId }).first("status", "data_expiracao");
            if (!atual)
                throw new resgate_1.ErroResgate(404, resgate_1.NAO_ENCONTRADO);
            const status = (0, resgate_1.comTempo)(atual, (0, tempo_1.agora)()).status;
            throw new resgate_1.ErroResgate(409, resgate_1.MENSAGEM_ENCERRADO[status] ?? "Este resgate acabou de ser validado em outra leitura", { status });
        }
        return resultado;
    },
};
