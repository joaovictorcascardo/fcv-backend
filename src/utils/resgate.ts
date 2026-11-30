import { segundosEntre } from "./tempo";

export class ErroResgate extends Error {
  constructor(public status: number, mensagem: string, public extra: Record<string, unknown> = {}) {
    super(mensagem);
  }
}

export const NAO_ENCONTRADO = "Resgate não encontrado neste estabelecimento. Confira o código e se o benefício é aceito aqui";

export const MENSAGEM_ENCERRADO: Record<string, string> = {
  APROVADA: "Este resgate já foi aprovado",
  REPROVADA: "Este resgate já foi reprovado",
  ESTORNADA: "Este resgate foi estornado pela FCV",
  CANCELADA: "Este resgate foi cancelado",
  EXPIRADA: "Este resgate expirou. Peça para o colaborador solicitar de novo",
};

export type ResgateRegistro = Record<string, any>;

export function formatarDataHora(texto: string) {
  const [data, hora] = texto.slice(0, 16).split(" ");
  const [ano, mes, dia] = data.split("-");
  return `${dia}/${mes}/${ano} às ${hora}`;
}

export function comTempo(resgate: ResgateRegistro, momento: string): ResgateRegistro {
  const vencido = resgate.status === "PENDENTE" && resgate.data_expiracao <= momento;
  const status = vencido ? "EXPIRADA" : resgate.status;
  const restante = status === "PENDENTE" ? Math.max(0, segundosEntre(momento, resgate.data_expiracao)) : 0;
  return { ...resgate, status, segundos_restantes: restante };
}

export function combinarObservacoes(atual?: string | null, motivo?: string): string | undefined {
  if (!motivo) return undefined;
  const anterior = typeof atual === "string" ? atual.trim() : "";
  return anterior ? `${anterior}\n${motivo}` : motivo;
}
