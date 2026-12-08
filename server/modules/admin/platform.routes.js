const { Router } = require("express");
const { z } = require("zod");
const { validate } = require("../../middleware/validate");
const { authenticate, authorize } = require("../../middleware/authenticate");
const ApiError = require("../../utils/ApiError");
const svc = require("./platform.service");

/**
 * Platform admin panel API (users.role = "admin"; everyone else 403).
 * Mounted at /api/admin next to the group-admin routes (/api/admin/:chatId/…),
 * so the guard is on each route, not router-wide.
 */
const router = Router();
const adminOnly = [authenticate, authorize("admin")];

const wrap = (fn) => async (req, res, next) => {
  try { res.json({ status: "success", data: await fn(req) }); } catch (e) { next(e); }
};

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
});
const reason = z.string().trim().min(3).max(500);
const suspendSchema = z.object({ reason, duration: z.enum(["1d", "7d", "indefinite"]) });
const banSchema = z.object({ reason });
const unsuspendSchema = z.object({ reason: z.string().trim().max(500).optional() });
const planSchema = z.object({ plan: z.enum(["free", "active"]), reason: z.string().trim().max(500).optional() });
const userIdParam = z.object({ userId: z.string().uuid() });

router.get("/users", adminOnly, wrap((req) => {
  const parsed = listQuery.safeParse(req.query);
  if (!parsed.success) throw ApiError.badRequest("Validation failed").withCode("VALIDATION_FAILED");
  return svc.listUsers(parsed.data);
}));
router.post("/users/:userId/suspend", adminOnly, validate(userIdParam, "params"), validate(suspendSchema),
  wrap(async (req) => ({ user: await svc.suspend(req.userId, req.params.userId, req.body) })));
router.post("/users/:userId/unsuspend", adminOnly, validate(userIdParam, "params"), validate(unsuspendSchema),
  wrap(async (req) => ({ user: await svc.unsuspend(req.userId, req.params.userId, req.body) })));
router.post("/users/:userId/ban", adminOnly, validate(userIdParam, "params"), validate(banSchema),
  wrap(async (req) => ({ user: await svc.ban(req.userId, req.params.userId, req.body) })));
router.post("/users/:userId/plan", adminOnly, validate(userIdParam, "params"), validate(planSchema),
  wrap(async (req) => ({ user: await svc.setPlan(req.userId, req.params.userId, req.body) })));
router.get("/spend", adminOnly, wrap(() => svc.spend()));
router.get("/actions", adminOnly, wrap(async () => ({ actions: await svc.actions() })));

module.exports = router;
