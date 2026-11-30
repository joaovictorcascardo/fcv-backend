"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.detalharResgate = detalharResgate;
exports.atualizarDecisaoCondicional = atualizarDecisaoCondicional;
exports.validarResgateParaConveniado = validarResgateParaConveniado;
const tempo_1 = require("../utils/tempo");
const resgate_1 = require("../utils/resgate");
function detalharResgate(conexao) {
    return conexao("utilizacao")
        .leftJoin("beneficio", "beneficio.id", "utilizacao.beneficio_id")
        .leftJoin("beneficio_conveniado as oferta", "oferta.id", "utilizacao.beneficio_conveniado_id")
        .leftJoin("conveniado", "conveniado.id", "oferta.conveniado_id")
        .join("colaborador", "colaborador.id", "utilizacao.colaborador_id")
        .join("usuario", "usuario.id", "colaborador.usuario_id")
        .select("utilizacao.id", "utilizacao.status", "utilizacao.token_qrcode", "utilizacao.codigo_validacao", "utilizacao.data_solicitacao", "utilizacao.data_expiracao", "utilizacao.data_validacao", "utilizacao.valor_aplicado", "utilizacao.canal_validacao", "utilizacao.observacoes", "utilizacao.colaborador_id", "usuario.nome as colaborador_nome", "utilizacao.beneficio_id", "beneficio.nome as beneficio_nome", "beneficio.descricao as beneficio_descricao", "beneficio.tipo_beneficio", "beneficio.valor as beneficio_valor", "conveniado.id as conveniado_id", "conveniado.nome_fantasia as conveniado_nome");
}
function atualizarDecisaoCondicional(conexao, dados) {
    return conexao("utilizacao")
        .where({ id: dados.id, status: "PENDENTE" })
        .where("data_expiracao", ">", dados.momento)
        .where(function () {
        this.whereNull("beneficio_conveniado_id").orWhere("beneficio_conveniado_id", dados.ofertaId);
    })
        .update({
        status: dados.status,
        beneficio_conveniado_id: dados.ofertaId,
        data_validacao: dados.momento,
        canal_validacao: dados.canal,
        ...(dados.observacoes !== undefined ? { observacoes: dados.observacoes } : {}),
    });
}
async function validarResgateParaConveniado(conexao, usuarioConveniadoId, filtro, exigirAtivos) {
    const conveniado = await conexao("conveniado").where({ usuario_id: usuarioConveniadoId }).first();
    if (!conveniado)
        throw new resgate_1.ErroResgate(404, "Cadastro de conveniado não encontrado");
    if (conveniado.status !== "ATIVO") {
        throw new resgate_1.ErroResgate(403, conveniado.status === "EM_ANALISE" ? "Cadastro do estabelecimento em análise" : "Estabelecimento inativo");
    }
    const consulta = detalharResgate(conexao).select("utilizacao.beneficio_conveniado_id");
    if ("codigo" in filtro) {
        consulta.where(function () {
            this.where("utilizacao.token_qrcode", filtro.codigo).orWhere("utilizacao.codigo_validacao", filtro.codigo);
        });
    }
    else {
        consulta.where("utilizacao.id", filtro.id);
    }
    const registro = await consulta.first();
    const oferta = registro?.beneficio_id
        ? await conexao("beneficio_conveniado")
            .where({ beneficio_id: registro.beneficio_id, conveniado_id: conveniado.id, status: "ATIVO" })
            .first()
        : null;
    if (!registro || !oferta)
        throw new resgate_1.ErroResgate(404, resgate_1.NAO_ENCONTRADO);
    const { beneficio_conveniado_id: ofertaVinculadaId, ...resgate } = registro;
    if (resgate.status !== "PENDENTE") {
        throw new resgate_1.ErroResgate(409, resgate_1.MENSAGEM_ENCERRADO[resgate.status] ?? "Este resgate já foi encerrado", { status: resgate.status });
    }
    if (ofertaVinculadaId !== null && ofertaVinculadaId !== undefined && Number(ofertaVinculadaId) !== Number(oferta.id)) {
        throw new resgate_1.ErroResgate(404, resgate_1.NAO_ENCONTRADO);
    }
    const momento = (0, tempo_1.agora)();
    if (resgate.data_expiracao <= momento) {
        throw new resgate_1.ErroResgate(409, `Este resgate expirou em ${(0, resgate_1.formatarDataHora)(resgate.data_expiracao)}. Peça para o colaborador solicitar de novo`, {
            status: "EXPIRADA",
        });
    }
    if (exigirAtivos) {
        const beneficio = await conexao("beneficio").where({ id: resgate.beneficio_id }).first("status");
        if (beneficio?.status !== "ATIVO")
            throw new resgate_1.ErroResgate(409, "Este benefício não está mais ativo");
        const colaborador = await conexao("colaborador").where({ id: resgate.colaborador_id }).first("status");
        if (colaborador?.status !== "ATIVO")
            throw new resgate_1.ErroResgate(409, "O colaborador não está mais ativo");
    }
    return { resgate: (0, resgate_1.comTempo)(resgate, momento), oferta, conveniado, momento };
}
