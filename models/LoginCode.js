const mongoose = require("mongoose");

module.exports = mongoose.model("LoginCode", new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  challengeId: { type: String, unique: true },
  digest: String,
  email: String,
  version: Number,
  attempts: Number,
  resendAt: Date,
  expiresAt: { type: Date, expires: 0 },
}));
