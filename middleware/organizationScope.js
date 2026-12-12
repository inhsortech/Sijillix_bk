const Organization = require("../models/Organization");

async function organizationScope(req, res, next) {
  const id = req.user.role === "super_admin"
    ? req.query.organizationId
    : req.user.organizationId;

  if (typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id)) {
    return res.status(400).json({ message: "Select an organization" });
  }
  try {
    if (req.user.role === "super_admin" && !(await Organization.exists({ _id: id, active: true }))) {
      return res.status(403).json({ message: "Organization unavailable" });
    }
    req.organizationId = id;
    next();
  } catch (error) {
    next(error);
  }
}

module.exports = organizationScope;
