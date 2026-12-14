const { smtp } = require("./loginMail");
const { settings } = require("../certificates/core");
const User = require("../models/User");

function configured() {
  const { SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  return Boolean(SMTP_USER && SMTP_PASS?.trim() && SMTP_HOST &&
    (SMTP_FROM || SMTP_HOST.trim().toLowerCase() === "gmail"));
}

// Send separately so recipients never see other account addresses.
async function deliver(addresses, subject, text) {
  const recipients = [...new Set(addresses.filter(Boolean))];
  if (!recipients.length) throw new Error("No recipients");
  const { transport, SMTP_FROM } = smtp();
  let failed = 0;
  for (const address of recipients) {
    try {
      await transport.sendMail({ from: SMTP_FROM, to: { address }, subject, text });
    } catch { failed++; }
  }
  if (failed) throw new Error("Email delivery failed");
}

async function expiry(row, days, owner) {
  const admins = !owner || days < 0
    ? await User.find({ organizationId: row.organizationId, role: "admin", active: true }).select("email")
    : [];
  const subject = days < 0 ? "Sijillix certificate expired"
    : days === 0 ? "Sijillix certificate expires today" : "Sijillix certificate reminder";
  const when = days < 0 ? "has expired" : days === 0 ? "expires today"
    : "expires in " + days + (days === 1 ? " day" : " days");
  await deliver([owner?.email, ...admins.map(a => a.email)], subject,
    `${row.title} ${when}.\nExpiry date: ${row.expires}\n\nOpen Renewals in Sijillix to review the certificate.`);
}

// A delivery failure must never turn a completed account or record update into a failed request.
async function activity(kind, record, recipients = []) {
  try {
    if (!configured()) return;
    if (kind === "password") {
      await deliver([record.email], "Your Sijillix password changed",
        "Your account password was changed. If you did not expect this change, contact your administrator immediately.");
      return;
    }
    if (process.env.CERT_EMAIL_ENABLED !== "true") return;
    const { organizationId, title } = record;
    const prefs = await settings(organizationId);
    if (kind === "task" ? !prefs.taskEmail : !prefs.renewalEmail) return;
    const filter = kind === "submitted" ? { role: "admin" } : { _id: { $in: recipients.filter(Boolean) } };
    const users = await User.find({ organizationId, active: true, ...filter }).select("email");
    if (!users.length) return;
    const action = {
      task: "A task was assigned to you",
      submitted: "A renewal needs your review",
      approve: "Certificate renewal approved",
      reject: "Certificate renewal rejected",
      verify: "Certificate verified",
    }[kind];
    const detail = kind === "task"
      ? (record.dueDate ? "Due date: " + record.dueDate.toISOString().slice(0, 10) : "")
      : "Expiry date: " + (record.renewal?.expires || record.expires);
    const page = kind === "task" ? "Tasks" : kind === "submitted" ? "Renewals" : "Certificates";
    await deliver(users.map(u => u.email), "Sijillix — " + action,
      `${action}\n${title}\n${detail}\n\nOpen ${page} in Sijillix to view the details.`);
  } catch (error) {
    console.error("Activity email failed", kind, error.name);
  }
}

module.exports = { activity, expiry, configured };
