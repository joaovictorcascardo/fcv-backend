import { Router } from "express";
import { resgateController } from "../controllers/resgateController";

const router = Router();

router.get("/:codigo", resgateController.consultar);
router.post("/:id/aprovar", resgateController.aprovar);
router.post("/:id/reprovar", resgateController.reprovar);

export default router;
