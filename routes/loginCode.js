const crypto = require("node:crypto");
const LoginCode = require("../models/LoginCode");
const User = require("../models/User");
const Organization = require("../models/Organization");
const mail = require("../config/loginMail");

function digest(challengeId, code) {
  return crypto.createHmac("sha256", process.env.JWT_SECRET)
    .update("login:" + challengeId + ":" + code).digest("hex");
}

function invalid(res) {
  return res.status(400).json({ message: "Invalid or expired code. Try again or request a new code." });
}

async function issue(user, res, previousId) {
  const challengeId = crypto.randomBytes(32).toString("hex");
  const code = crypto.randomInt(1000000).toString().padStart(6, "0");
  const now = Date.now();
  const filter = { _id: user._id, resendAt: { $lte: new Date(now) } };
  if (previousId) filter.challengeId = previousId;
  const values = {
    email: user.email, version: user.sessionVersion, challengeId,
    digest: digest(challengeId, code), attempts: 0,
    resendAt: new Date(now + 60000), expiresAt: new Date(now + 300000),
  };
  try {
    const result = await LoginCode.updateOne(filter, { $set: values }, { upsert: !previousId });
    if (!result.matchedCount && !result.upsertedCount) return invalid(res);
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(429).json({ message: "Wait one minute before requesting another code." });
  }
  try {
    await mail.sendCode(user.email, code);
  } catch (error) {
    // Never log the OTP, address, SMTP response or credentials.
    console.error("OTP delivery failed", error.code || error.name, error.responseCode || "");
    await LoginCode.deleteOne({ challengeId });
    return res.status(503).json({ message: "Could not send the email. Sign in again or contact your administrator." });
  }
  res.set("Cache-Control", "no-store").json({ challengeId, expiresIn: 300, resendAfter: 60 });
}

async function account(entry) {
  const user = await User.findOne({ _id: entry._id, active: true, email: entry.email });
  if (!user || user.sessionVersion !== entry.version) return null;
  if (user.role !== "super_admin" &&
      (!user.organizationId || !(await Organization.exists({ _id: user.organizationId, active: true })))) return null;
  return user;
}

async function resend(req, res, next) {
  try {
    const { challengeId } = req.body;
    if (!challengeId) return invalid(res);
    const entry = await LoginCode.findOne({ challengeId, expiresAt: { $gt: new Date() } });
    if (!entry) return invalid(res);
    if (entry.resendAt > new Date()) return res.status(429).json({ message: "Wait a minute before resending." });
    const user = await account(entry);
    if (!user) return invalid(res);
    await issue(user, res, challengeId);
  } catch (error) { next(error); }
}

async function verify(req, res, next) {
  try {
    const { challengeId, code } = req.body;
    if (!challengeId || !/^\d{6}$/.test(code)) return invalid(res);
    const filter = { challengeId, expiresAt: { $gt: new Date() }, attempts: { $lt: 5 } };
    const entry = await LoginCode.findOneAndDelete({ ...filter, digest: digest(challengeId, code) });
    if (!entry) {
      await LoginCode.updateOne(filter, { $inc: { attempts: 1 } });
      return invalid(res);
    }
    req.loginUser = await account(entry);
    if (!req.loginUser) return invalid(res);
    next();
  } catch (error) { next(error); }
}

module.exports = { issue, resend, verify };
