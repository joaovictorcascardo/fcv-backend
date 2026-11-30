"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.autenticar = autenticar;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const acessoModel_1 = require("../models/acessoModel");
const validacoesCatalogo_1 = require("../utils/validacoesCatalogo");
async function autenticar(req, res, next) {
    const cabecalho = req.headers.authorization;
    if (!cabecalho || !cabecalho.startsWith("Bearer ")) {
        res.status(401).json({ erro: "Token não enviado" });
        return;
    }
    const segredo = process.env.JWT_SEGREDO?.trim();
    if (!segredo) {
        throw new Error("JWT_SEGREDO não configurado");
    }
    const token = cabecalho.slice(7);
    let dados;
    try {
        dados = jsonwebtoken_1.default.verify(token, segredo, { algorithms: ["HS256"] });
    }
    catch {
        res.status(401).json({ erro: "Token inválido ou expirado" });
        return;
    }
    const usuarioId = (0, validacoesCatalogo_1.validarId)(dados.id);
    if (!usuarioId) {
        res.status(401).json({ erro: "Token inválido ou expirado" });
        return;
    }
    const usuario = await acessoModel_1.acessoModel.buscarPorId(usuarioId);
    if (!usuario) {
        res.status(401).json({ erro: "Token inválido ou expirado" });
        return;
    }
    const bloqueio = (0, acessoModel_1.motivoBloqueio)(usuario);
    if (bloqueio) {
        res.status(403).json({ erro: bloqueio });
        return;
    }
    res.locals.usuario = {
        id: usuario.id,
        perfil_id: usuario.perfil_id,
        perfil: usuario.perfil,
        escopo: usuario.escopo,
    };
    next();
}
