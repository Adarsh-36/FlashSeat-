import { Router } from "express";
import {
    reserveSeats,
    initiateCheckout,
    releaseReservation,
    getOrderById,
    getUserOrders,
} from "../controllers/order.controller.js";
import { verifyJWT } from "../middlewares/auth.middleware.js";
import {
    idempotencyGuard,
    verifyIdempotency,
} from "../middlewares/idempotency.middleware.js";

const router = Router();

router.use(verifyJWT);

router.post("/reserve", idempotencyGuard({ required: false }), reserveSeats);
router.post("/:orderId/checkout", verifyIdempotency, initiateCheckout);
router.post("/:orderId/release", releaseReservation);

router.get("/", getUserOrders);
router.get("/:orderId", getOrderById);

export default router;
