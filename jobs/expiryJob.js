const cron = require("node-cron");
const Document = require("../models/Document");
const Task = require("../models/Task");
const Organization = require("../models/Organization");

async function runExpiryCheck(now = new Date()) {
  await require("../certificates/reminders").runReminders(now);
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  const end = new Date(today);
  end.setUTCDate(end.getUTCDate() + 31);
  const active = await Organization.distinct("_id", { active: true });
  const scope = { organizationId: { $in: active }, status: "active" };
  await Document.updateMany({ ...scope, expiryDate: { $lt: today } }, { $set: { status: "expired" } });
  const upcoming = Document.find({ ...scope, expiryDate: { $gte: today, $lt: end } }).cursor();
  for await (const doc of upcoming) {
    await Task.updateOne({ renewalKey: doc.id + ":" + doc.expiryDate.toISOString() }, {
      $setOnInsert: {
        organizationId: doc.organizationId, documentId: doc._id,
        title: "Renew document: " + doc.title, dueDate: doc.expiryDate,
        priority: "high", status: "pending",
      },
    }, { upsert: true, runValidators: true });
  }
}

function startExpiryJob() {
  return cron.schedule("0 8 * * *", () => runExpiryCheck()
    .catch(error => console.error("Expiry check failed", error.name)), { timezone: "Asia/Riyadh" });
}

module.exports = { runExpiryCheck, startExpiryJob };
