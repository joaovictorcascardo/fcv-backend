"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MENSAGEM_ENCERRADO = exports.NAO_ENCONTRADO = exports.ErroResgate = void 0;
exports.formatarDataHora = formatarDataHora;
exports.comTempo = comTempo;
exports.combinarObservacoes = combinarObservacoes;
const tempo_1 = require("./tempo");
class ErroResgate extends Error {
    status;
    extra;
    constructor(status, mensagem, extra = {}) {
        super(mensagem);
        this.status = status;
        this.extra = extra;
    }
}
exports.ErroResgate = ErroResgate;
exports.NAO_ENCONTRADO = "Resgate não encontrado neste estabelecimento. Confira o código e se o benefício é aceito aqui";
exports.MENSAGEM_ENCERRADO = {
    APROVADA: "Este resgate já foi aprovado",
    REPROVADA: "Este resgate já foi reprovado",
    ESTORNADA: "Este resgate foi estornado pela FCV",
    CANCELADA: "Este resgate foi cancelado",
    EXPIRADA: "Este resgate expirou. Peça para o colaborador solicitar de novo",
};
function formatarDataHora(texto) {
    const [data, hora] = texto.slice(0, 16).split(" ");
    const [ano, mes, dia] = data.split("-");
    return `${dia}/${mes}/${ano} às ${hora}`;
}
function comTempo(resgate, momento) {
    const vencido = resgate.status === "PENDENTE" && resgate.data_expiracao <= momento;
    const status = vencido ? "EXPIRADA" : resgate.status;
    const restante = status === "PENDENTE" ? Math.max(0, (0, tempo_1.segundosEntre)(momento, resgate.data_expiracao)) : 0;
    return { ...resgate, status, segundos_restantes: restante };
}
function combinarObservacoes(atual, motivo) {
    if (!motivo)
        return undefined;
    const anterior = typeof atual === "string" ? atual.trim() : "";
    return anterior ? `${anterior}\n${motivo}` : motivo;
}
