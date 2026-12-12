// These JSON routes accept flat form values. Reject structured values before querying MongoDB.
module.exports = function validateRequest(req, res, next) {
  const bad = message => res.status(400).json({ message });
  if (Object.values(req.query).some(value => typeof value !== "string")) return bad("Invalid query");
  if (["GET", "HEAD", "DELETE"].includes(req.method)) return next();
  if (!req.body || Array.isArray(req.body)) return bad("Expected a form object");
  for (const [key, value] of Object.entries(req.body)) {
    if (key === "active") {
      if (typeof value !== "boolean") return bad("Active must be true or false");
      continue;
    }
    if (value === null && (["dueDate","joinDate","expiryDate","assignedTo"].includes(key) ||
        (key === "employeeId" && (req.path.startsWith("/documents") || req.path.startsWith("/certificates"))))) continue;
    if (typeof value !== "string") return bad("Invalid field " + key);
    if (key === "password" || key === "newPassword") {
      if (Buffer.byteLength(value) > 72) return bad("Password exceeds 72 bytes");
      continue;
    }
    const text = value.trim();
    req.body[key] = text;
    if (["name","title","employeeId","code"].includes(key) && !text) return bad(key + " is required");
    if (key === "email" && text && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return bad("Invalid email");
    if (key === "fileUrl" && text && (!URL.canParse(text) || !/^https?:\/\//i.test(text))) return bad("Invalid file URL");
    if (["joinDate","expiryDate","dueDate"].includes(key) && text) {
      const date = new Date(text);
      if (isNaN(date) || !/^\d{4}-\d\d-\d\d/.test(text) ||
          (text.length === 10 && date.toISOString().slice(0,10) !== text)) return bad("Invalid date");
    }
  }
  next();
};
