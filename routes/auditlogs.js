const router = require("express").Router();
const AuditLog = require("../models/AuditLog");
const { authorize } = require("../middleware/authorize");

router.get("/", require("../middleware/auth"), authorize("auditlogs:read"),
  require("../middleware/organizationScope"), async (req, res, next) => {
    try {
      const logs = await AuditLog.find({ organizationId: req.organizationId })
        .sort({ createdAt: -1 }).limit(100).select("action module description createdAt userId");
      res.json({ success: true, logs });
    } catch (error) { next(error); }
  });

module.exports = router;
