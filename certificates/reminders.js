const { Certificate, Notice } = require("./models");
const { settings, daysLeft } = require("./core");
const Organization = require("../models/Organization");
const User = require("../models/User");
const Task = require("../models/Task");

async function whatsapp(to, row) {
  const env = process.env;
  const url = "https://api.twilio.com/2010-04-01/Accounts/"+encodeURIComponent(env.TWILIO_ACCOUNT_SID)+"/Messages.json";
  const auth = Buffer.from(env.TWILIO_ACCOUNT_SID+":"+env.TWILIO_AUTH_TOKEN).toString("base64");
  const response = await fetch(url, {method:"POST",signal:AbortSignal.timeout(12000),
    headers:{Authorization:"Basic "+auth}, body:new URLSearchParams({
      From:"whatsapp:"+env.TWILIO_WHATSAPP_FROM, To:"whatsapp:"+to,
      ContentSid:env.TWILIO_CONTENT_SID, ContentVariables:JSON.stringify({1:row.title,2:row.expires}),
    })});
  if (!response.ok) throw new Error("Message provider rejected request");
}
async function notify(row, prefs, days, renewalKey, owner) {
  const {organizationId, title, expires}=row;
  let notice;
  try {
    notice = await Notice.create({organizationId,certificateId:row._id,title,expires,days,renewalKey});
  } catch (error) {
    if (error.code===11000) return;
    throw error;
  }
  if (prefs.email && process.env.CERT_EMAIL_ENABLED==="true") {
    try {
      const {transport,SMTP_FROM}=require("../config/loginMail").smtp();
      const admins = !owner || days<0 ? await User.find({organizationId,role:"admin",active:true}).select("email") : [];
      const recipients = new Set([...admins.map(a=>a.email),owner?.email].filter(Boolean));
      if (!recipients.size) throw new Error("No recipients");
      for (const address of recipients) await transport.sendMail({from:SMTP_FROM,to:{address},
        subject:days<0 ? "Sijillix certificate expired" : "Sijillix certificate reminder",
        text:title+" — expiry date "+expires+". Open Sijillix to review this certificate."});
      notice.email="Sent";
    } catch { notice.email="Failed"; }
  }
  if (prefs.whatsapp && process.env.CERT_WHATSAPP_ENABLED==="true") {
    try { await whatsapp(prefs.whatsapp,row); notice.whatsapp="Submitted"; }
    catch { notice.whatsapp="Failed"; }
  }
  await notice.save();
}

async function runReminders(now=new Date()) {
  const orgs = await Organization.distinct("_id",{active:true});
  for (const organizationId of orgs) {
    const prefs=await settings(organizationId);
    for await (const row of Certificate.find({organizationId,archived:false}).cursor()) {
      const days=daysLeft(row.expires,now);
      const threshold=Math.max(-1,days);
      const due=threshold===-1 || (row.intervals?.length ? row.intervals : prefs.intervals).includes(days);
      if (!due && days>30) continue;
      const renewalKey="certificate:"+row.id+":"+row.expires;
      const owner=row.responsible && await User.findOne({_id:row.responsible,organizationId,active:true});
      if (days<=30) {
        await Task.updateOne({renewalKey},{$setOnInsert:{
          organizationId, title:"Renew certificate: "+row.title, assignedTo:owner?._id,
          priority:"high",dueDate:row.expires,status:"pending",
        }},{upsert:true});
      }
      if (due) await notify(row,prefs,threshold,renewalKey,owner);
    }
  }
}
module.exports={runReminders};
