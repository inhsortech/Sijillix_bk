const nodemailer = require("nodemailer");

function smtp() {
  const { SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;
  const gmail = SMTP_HOST?.trim().toLowerCase() === "gmail";
  const SMTP_FROM = process.env.SMTP_FROM || (gmail && `Sijillix <${SMTP_USER}>`);
  const port = Number(process.env.SMTP_PORT || 587);
  const pass = gmail ? SMTP_PASS?.replace(/\s/g, "") : SMTP_PASS;
  if (!SMTP_HOST || !SMTP_USER || !pass || !SMTP_FROM) {
    throw new Error("Missing SMTP configuration");
  }
  const transport = nodemailer.createTransport({
    ...(gmail ? { service: "gmail" } : {
      host: SMTP_HOST, port, secure: port === 465, requireTLS: true,
    }),
    auth: { user: SMTP_USER, pass },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
  });
  return {transport, SMTP_FROM};
}

async function sendCode(email, code) {
  const {transport,SMTP_FROM}=smtp();
  await transport.sendMail({
    from: SMTP_FROM,
    to: { address: email, name: "" },
    subject: "Your Sijillix sign-in code",
    text: "Your Sijillix sign-in code is " + code +
      ". It expires in 5 minutes. Do not share this code. If you did not request it, contact your administrator.",
    html: '<div style="font-family:Arial;color:#103936;max-width:440px;margin:auto;padding:28px">' +
      '<h2>Sijillix</h2><p>Enter this code to finish signing in.</p>' +
      '<div style="padding:20px;background:#e5f5ee;font-size:30px;letter-spacing:7px;text-align:center">' +
      code + '</div><p>This code expires in 5 minutes. Do not share it.</p>' +
      '<p>If you did not request this code, contact your administrator.</p></div>',
  });
}

module.exports = { sendCode, smtp };
