const AuditLog = require("../models/AuditLog");

// Record identifiers only. Never copy credentials or document contents into the log.
module.exports = function audit(req, res, next) {
  const resource = req.path.split("/")[1];
  if (resource === "auth" || !["POST","PUT","PATCH","DELETE"].includes(req.method)) return next();
  const json = res.json.bind(res);
  res.json = body => {
    if (body.success && req.user && res.statusCode < 300) {
      const record = body[resource.slice(0, -1)];
      const id = record?._id || body.recordId || req.params.id || (body.count + " records");
      const organizationId = resource === "organizations" ? id :
        req.organizationId || record?.organizationId || req.user.organizationId;
      AuditLog.create({
        organizationId, userId: req.user.sub, module: req.path === "/notifications" ? "announcements" : resource,
        action: (resource === "certificates" && req.path.endsWith("/review") && req.body.decision) || (req.path.endsWith("/renew") ? "Renewal submitted" : null) || ({ POST:"Created", PUT:"Updated", PATCH:"Updated", DELETE:"Deleted" })[req.method],
        description: String(id),
      }).catch(error => console.error("Audit write failed", error.name));
    }
    return json(body);
  };
  next();
};
