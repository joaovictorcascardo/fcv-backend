import { randomUUID } from "crypto";
import type { Knex } from "knex";
import db from "../database/db";
import { calcularExpiracao, cicloAtual, type RegraCiclo } from "../utils/ciclo";
import { gerarCodigoValidacao } from "../utils/codigo";
import { agora } from "../utils/tempo";
import {
  ErroResgate,
  MENSAGEM_ENCERRADO,
  NAO_ENCONTRADO,
  comTempo,
  combinarObservacoes,
  formatarDataHora,
} from "../utils/resgate";
import {
  atualizarDecisaoCondicional,
  detalharResgate,
  validarResgateParaConveniado,
} from "../queries/validacao";

export { ErroResgate, atualizarDecisaoCondicional, combinarObservacoes, formatarDataHora };

async function contarNoCiclo(trx: Knex.Transaction, colaboradorId: number, beneficioId: number, inicio: string, momento: string) {
  const linha = await trx("utilizacao")
    .where({ colaborador_id: colaboradorId, beneficio_id: beneficioId })
    .where("data_solicitacao", ">=", inicio)
    .where(function () {
      this.where("status", "APROVADA").orWhere(function () {
        this.where("status", "PENDENTE").where("data_expiracao", ">", momento);
      });
    })
    .count<{ total: number }>("id as total")
    .first();
  return Number(linha?.total ?? 0);
}

async function codigoLivre(trx: Knex.Transaction) {
  let codigo = gerarCodigoValidacao();
  while (await trx("utilizacao").where({ codigo_validacao: codigo }).first()) codigo = gerarCodigoValidacao();
  return codigo;
}

async function inserirResgate(
  trx: Knex.Transaction,
  dados: {
    colaborador_id: number;
    beneficio_id: number;
    data_solicitacao: string;
    data_expiracao: string;
    valor_aplicado: number;
  },
) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    try {
      const [novoId] = await trx("utilizacao").insert({
        ...dados,
        token_qrcode: randomUUID(),
        codigo_validacao: await codigoLivre(trx),
        status: "PENDENTE",
      });
      return novoId;
    } catch (erro: any) {
      if (erro?.code === "ER_DUP_ENTRY" && tentativa < 2) continue;
      throw erro;
    }
  }
  throw new ErroResgate(409, "Não foi possível gerar um código de resgate agora. Tente de novo");
}

export const resgateModel = {
  async solicitar(usuarioId: number, beneficioId: number) {
    const momento = agora();
    const id = await db.transaction(async (trx) => {
      const colaborador = await trx("colaborador").where({ usuario_id: usuarioId }).forUpdate().first();
      if (!colaborador) throw new ErroResgate(404, "Cadastro de colaborador não encontrado");
      if (colaborador.status !== "ATIVO") throw new ErroResgate(403, "Seu cadastro de colaborador não está ativo");

      const beneficio = await trx("beneficio").where({ id: beneficioId }).first();
      if (!beneficio) throw new ErroResgate(404, "Benefício não encontrado");
      if (beneficio.status !== "ATIVO") throw new ErroResgate(409, "Este benefício não está ativo");

      const local = await trx("beneficio_conveniado")
        .join("conveniado", "conveniado.id", "beneficio_conveniado.conveniado_id")
        .where({ "beneficio_conveniado.beneficio_id": beneficioId, "beneficio_conveniado.status": "ATIVO", "conveniado.status": "ATIVO" })
        .first("beneficio_conveniado.id");
      if (!local) throw new ErroResgate(409, "Este benefício ainda não tem nenhum estabelecimento disponível");

      const aberto = await trx("utilizacao")
        .where({ colaborador_id: colaborador.id, beneficio_id: beneficioId, status: "PENDENTE" })
        .where("data_expiracao", ">", momento)
        .first("id", "data_expiracao");
      if (aberto) {
        throw new ErroResgate(409, "Você já tem um resgate deste benefício aguardando validação", {
          utilizacao_id: aberto.id,
          data_expiracao: aberto.data_expiracao,
        });
      }

      const regra = beneficio as RegraCiclo;
      const ciclo = cicloAtual(regra, momento, colaborador.data_admissao);
      const usados = await contarNoCiclo(trx, colaborador.id, beneficioId, ciclo.inicio, momento);
      if (usados >= beneficio.quantidade_maxima_utilizacoes) {
        const renova = ciclo.fim ? ` Ele renova em ${formatarDataHora(ciclo.fim)}` : "";
        throw new ErroResgate(409, `Você já usou ${usados} de ${beneficio.quantidade_maxima_utilizacoes} neste ciclo.${renova}`.trim(), {
          usados,
          limite: beneficio.quantidade_maxima_utilizacoes,
          renova_em: ciclo.fim,
        });
      }

      return inserirResgate(trx, {
        colaborador_id: colaborador.id,
        beneficio_id: beneficioId,
        data_solicitacao: momento,
        data_expiracao: calcularExpiracao(regra, momento),
        valor_aplicado: beneficio.valor,
      });
    });
    return this.buscarDoColaborador(usuarioId, id);
  },

  async buscarDoColaborador(usuarioId: number, id: number) {
    const resgate = await detalharResgate(db).where({ "utilizacao.id": id, "usuario.id": usuarioId }).first();
    return resgate ? comTempo(resgate, agora()) : null;
  },

  async cancelar(usuarioId: number, id: number) {
    const momento = agora();
    const resgate = await this.buscarDoColaborador(usuarioId, id);
    if (!resgate) throw new ErroResgate(404, "Resgate não encontrado");
    if (resgate.status !== "PENDENTE") {
      throw new ErroResgate(409, MENSAGEM_ENCERRADO[resgate.status] ?? "Este resgate já foi encerrado", { status: resgate.status });
    }
    const alterados = await db("utilizacao")
      .where({ id, status: "PENDENTE" })
      .where("data_expiracao", ">", momento)
      .update({ status: "CANCELADA" });
    if (!alterados) throw new ErroResgate(409, "Este resgate acabou de mudar de situação. Consulte de novo");
    return this.buscarDoColaborador(usuarioId, id);
  },

  async conferirParaValidar(usuarioConveniadoId: number, codigo: string) {
    return validarResgateParaConveniado(db, usuarioConveniadoId, { codigo }, true);
  },

  async decidir(usuarioConveniadoId: number, resgateId: number, aprovar: boolean, canal: string, motivo?: string) {
    const resultado = await db.transaction(async (trx) => {
      // Lock exclusivo antes de qualquer leitura garante snapshot atualizado no InnoDB (REPEATABLE READ).
      await trx("utilizacao").where({ id: resgateId }).forUpdate().first("id");

      const { resgate, oferta } = await validarResgateParaConveniado(trx, usuarioConveniadoId, { id: resgateId }, aprovar);
      const momento = agora();
      const observacoes = combinarObservacoes(resgate.observacoes, motivo);
      const alterados = await atualizarDecisaoCondicional(trx, {
        id: resgate.id,
        ofertaId: oferta.id,
        status: aprovar ? "APROVADA" : "REPROVADA",
        momento,
        canal,
        observacoes,
      });

      if (!alterados) return null;
      const final = await detalharResgate(trx).where("utilizacao.id", resgate.id).first();
      return comTempo(final, momento);
    });

    if (!resultado) {
      const atual = await db("utilizacao").where({ id: resgateId }).first("status", "data_expiracao");
      if (!atual) throw new ErroResgate(404, NAO_ENCONTRADO);
      const status = comTempo(atual, agora()).status;
      throw new ErroResgate(409, MENSAGEM_ENCERRADO[status] ?? "Este resgate acabou de ser validado em outra leitura", { status });
    }
    return resultado;
  },
};
