import { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";
import { acessoModel, motivoBloqueio } from "../models/acessoModel";
import { validarId } from "../utils/validacoesCatalogo";

export async function autenticar(req: Request, res: Response, next: NextFunction) {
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
  let dados: JwtPayload;
  try {
    dados = jwt.verify(token, segredo, { algorithms: ["HS256"] }) as JwtPayload;
  } catch {
    res.status(401).json({ erro: "Token inválido ou expirado" });
    return;
  }
  const usuarioId = validarId(dados.id);
  if (!usuarioId) {
    res.status(401).json({ erro: "Token inválido ou expirado" });
    return;
  }
  const usuario = await acessoModel.buscarPorId(usuarioId);
  if (!usuario) {
    res.status(401).json({ erro: "Token inválido ou expirado" });
    return;
  }
  const bloqueio = motivoBloqueio(usuario);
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