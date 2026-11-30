import "dotenv/config";
import app from "./app";
import { iniciarRotinaCampanhas } from "./jobs/encerrarCampanhas";
import { iniciarRotinaExpiracao } from "./jobs/expirarResgates";

const porta = Number(process.env.PORTA) || 3333;

app.listen(porta, () => {
  console.log(`API rodando em http://localhost:${porta}`);
  iniciarRotinaExpiracao();
  iniciarRotinaCampanhas();
});
