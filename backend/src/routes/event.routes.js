import { Router } from "express";
import {
    createEvent,
    getAllEvents,
    getEventById,
    updateEventStatus,
} from "../controllers/event.controller.js";
import { verifyJWT, authorizeRoles } from "../middlewares/auth.middleware.js";

const router = Router();

// Public event discovery & seat map
router.get("/", getAllEvents);
router.get("/:eventId", getEventById);

// Admin event management
router.post("/", verifyJWT, authorizeRoles("ADMIN"), createEvent);
router.patch("/:eventId/status", verifyJWT, authorizeRoles("ADMIN"), updateEventStatus);

export default router;
