const router = require("express").Router();
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const Organization = require("../models/Organization");
const loginCode = require("./loginCode");
const auth = require("../middleware/auth");

async function identify(byPassword, req, res, next) {
  try {
    const { email, password, organizationCode } = req.body;
    const invalid = () => res.status(401).json({ message: "Invalid email, password or organization" });
    if (!email?.trim() || (byPassword && (!password || Buffer.byteLength(password) > 72))) return invalid();

    const filter = { email: email.trim().toLowerCase(), active: true };
    if (organizationCode?.trim()) {
      const org = await Organization.findOne({ code: organizationCode.trim().toUpperCase(), active: true });
      if (!org) return invalid();
      filter.organizationId = org._id;
    }
    const accounts = User.find(filter).limit(2);
    if (byPassword) accounts.select("+password");
    const users = await accounts;
    let user = users[0];
    if (users.length > 1) {
      // Platform accounts have no organization code.
      const platform = User.findOne({ ...filter, role: "super_admin" });
      if (byPassword) platform.select("+password");
      user = await platform;
    }
    if (!user || (byPassword && !(await bcrypt.compare(password, user.password)))) {
      if (users.length > 1) return res.status(409).json({ message: "Enter your organization code to select the correct account." });
      return invalid();
    }
    if (user.role !== "super_admin" &&
        (!user.organizationId || !(await Organization.exists({ _id: user.organizationId, active: true })))) {
      return res.status(403).json({ message: "Organization unavailable" });
    }
    if (!byPassword) return await loginCode.issue(user, res);
    req.loginUser = user;
    next();
  } catch (error) { next(error); }
}

router.post("/login", identify.bind(null, true), startSession);
router.post("/request-otp", identify.bind(null, false));
router.post("/resend-otp", loginCode.resend);
router.post("/verify-otp", loginCode.verify, startSession);

function startSession(req, res, next) {
  try {
    const user = req.loginUser;
    const { name, role, organizationId } = user;
    const token = jwt.sign({
      sub: user.id, role, organizationId, version: user.sessionVersion,
    }, process.env.JWT_SECRET, { expiresIn: "8h" });

    res.set("Cache-Control", "no-store").json({ success: true, token, user: { id: user.id, name, email: user.email, role, organizationId } });
  } catch (error) { next(error); }
}

async function profile(req, res, next) {
  try {
    const { sub, ...details } = req.user;
    const org = details.organizationId && await Organization.findById(details.organizationId).select("name code");
    res.json({ user: { ...details, id: sub, _id: sub, organizationName: org?.name, organizationCode: org?.code } });
  } catch (error) { next(error); }
}

router.get("/me", auth, profile);

router.patch("/me", auth, async (req, res, next) => {
  try {
    const { name } = req.body;
    if (!name || name.length > 100 || Object.keys(req.body).length !== 1) {
      return res.status(400).json({ message: "Provide only a name of up to 100 characters." });
    }
    const user = await User.findOneAndUpdate({ _id: req.user.sub, active: true },
      { $set: { name } }, { new: true, runValidators: true });
    if (!user) return res.status(401).json({ message: "Account unavailable" });
    req.user.name = user.name;
    next();
  } catch (error) { next(error); }
}, profile);

const passwordLimit = require("express-rate-limit")({
  windowMs: 15 * 60 * 1000, limit: 5, keyGenerator: req => req.user.sub,
  skipSuccessfulRequests: true, message: { message: "Try again in 15 minutes." },
});

router.patch("/me/password", auth, passwordLimit, async (req, res, next) => {
  try {
    const { password, newPassword } = req.body;
    if (!password || !newPassword || newPassword.trim().length < 8 || password === newPassword) {
      return res.status(400).json({ message: "Choose a different password with at least 8 characters." });
    }
    const user = await User.findById(req.user.sub).select("+password");
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(400).json({ message: "Current password is incorrect." });
    }
    const hash = await bcrypt.hash(newPassword, 12);
    const result = await User.updateOne({ _id: user._id, active: true, password: user.password },
      { $set: { password: hash }, $inc: { sessionVersion: 1 } });
    if (!result.modifiedCount) return res.status(409).json({ message: "Account changed. Sign in again." });
    await require("../config/activityMail").activity("password", user);
    res.json({ success: true });
  } catch (error) { next(error); }
});

module.exports = router;
