const router = require("express").Router();
const { Certificate, Notice, File } = require("../certificates/models");
const { check, settings, describe, intervals, daysLeft, details, version, upload, bytes, decode, ocr } = require("../certificates/core");
const { report, importRows } = require("../certificates/workbook");
const Employee = require("../models/Employee");
const User = require("../models/User");
const Organization = require("../models/Organization");
const Task = require("../models/Task");
const { authorize } = require("../middleware/authorize");
const { Types } = require("mongoose");
const { activity, configured } = require("../config/activityMail");
const notificationWindow = 200;
const newestFirst = { createdAt: -1, _id: -1 };

const handle = fn => (req,res,next) => Promise.resolve(fn(req,res)).catch(error => {
  if (error.publicStatus) return res.status(error.publicStatus).json({message:error.message});
  if (error.name==="VersionError") return res.status(409).json({message:"Record changed. Refresh before editing."});
  next(error);
});
const admin = authorize("documents:delete");
const edit = authorize("documents:update");

async function verify(req,res) {
  const row = await Certificate.findOne({reference:req.params.reference, archived:false}).lean();
  if (!row || !(await Organization.exists({_id:row.organizationId,active:true}))) {
    return res.status(404).send("Certificate unavailable");
  }
  // Only disclose the register result, dates and a masked identifier to QR holders.
  res.set("Cache-Control","no-store").type("text/plain").send([
    "Sijillix certificate register",row.type,"Number ending in " + row.number.slice(-Math.min(4,Math.max(1,row.number.length-2))),
    "Expiry " + row.expires,describe(row).status,
    row.verified ? "Verified by the organization" : "Awaiting verification",
  ].join("\n"));
}
router.get("/verify/:reference",handle(verify));

router.use(require("../middleware/auth"),require("../middleware/organizationScope"),authorize("documents:read"));
router.get("/branding",handle(async(req,res)=>{
  const {organizationId}=req;
  const [organization,prefs]=await Promise.all([
    Organization.findById(organizationId).select("name").lean(),
    settings(organizationId),
  ]);
  res.set("Cache-Control","private, no-store").json({name:organization.name,logo:prefs.logo || ""});
}));
router.get("/",handle(async(req,res)=>{
  const {organizationId} = req;
  const [rows,prefs,employees,users,notices,organization] = await Promise.all([
    Certificate.find({organizationId,archived:false}).sort({updatedAt:-1}).lean(),
    settings(organizationId),
    Employee.find({organizationId}).select("name employeeId department status").sort({name:1}),
    User.find({organizationId,active:true}).select("name").sort({name:1}),
    Notice.find({organizationId}).sort(newestFirst).limit(notificationWindow).lean(),
    Organization.findById(organizationId).select("name code"),
  ]);
  const config = prefs.toObject();
  if (!["admin","super_admin"].includes(req.user.role)) delete config.whatsapp;
  res.set("Cache-Control","no-store").json({
    rows:rows.map(describe), settings:config, employees, users, organization,
    notices:notices.map(({readBy,...n})=>({...n,read:readBy.some(id=>String(id)===req.user.sub)})),
    features:{ ocr:process.env.CERT_OCR_ENABLED==="true", email:process.env.CERT_EMAIL_ENABLED==="true", smtpReady:configured(),
      whatsapp:process.env.CERT_WHATSAPP_ENABLED==="true" },
  });
}));
router.get("/report",handle(report));
router.post("/import",admin,handle(importRows));
router.post("/ocr",edit,handle(async(req,res)=>res.json(await ocr(req.body))));
router.post("/notifications", authorize("announcements:send"), handle(async(req,res)=>{
  const {title,message,batchId}=req.body;
  check(title && title.length<=120, "Enter a subject of up to 120 characters.");
  check(message && message.length<=2000, "Enter a message of up to 2,000 characters.");
  if (batchId !== undefined) check(/^[a-f0-9]{32}$/.test(batchId), "Invalid announcement reference.");
  const notice = new Notice({
    organizationId:req.organizationId, kind:"announcement", title, message,
    senderName:req.user.name, readBy:[req.user.sub],
  });
  // A retry after a lost response must not deliver a second copy to this inbox.
  notice.renewalKey=batchId
    ? ["announcement",req.user.sub,notice.organizationId,batchId].join(":")
    : "announcement:"+notice.id;
  try {
    await notice.save();
  } catch (error) {
    if (!batchId || error.code !== 11000) throw error;
    const existing=await Notice.findOne({organizationId:req.organizationId,renewalKey:notice.renewalKey});
    if (!existing || existing.title!==title || existing.message!==message) {
      return res.status(409).json({message:"This announcement reference is already in use."});
    }
    return res.json({recordId:existing.id,alreadySent:true});
  }
  res.status(201).json({success:true,recordId:notice.id});
}));
router.get("/notifications/unread", handle(async (req, res) => {
  // Count exactly the notifications available in the user's inbox.
  const [result] = await Notice.aggregate([
    { $match: { organizationId: new Types.ObjectId(req.organizationId) } },
    { $sort: newestFirst },
    { $limit: notificationWindow },
    { $match: { readBy: { $ne: new Types.ObjectId(req.user.sub) } } },
    { $count: "count" },
  ]);
  res.set("Cache-Control", "no-store").json({ count: result?.count ?? 0 });
}));
router.patch("/notifications/:id",handle(async(req,res)=>{
  const updated = await Notice.updateOne({_id:req.params.id,organizationId:req.organizationId},
    {$addToSet:{readBy:req.user.sub}});
  if (!updated.matchedCount) return res.status(404).json({ message: "Notification not found" });
  res.json({read:true});
}));
router.put("/settings",admin,handle(async(req,res)=>{
  const {organizationId,body} = req;
  const prefs = await settings(organizationId);
  const list = s=>[...new Set(s.split("\n").map(t=>t.trim()).filter(Boolean))];
  if (body.types !== undefined) {
    const types = list(body.types);
    check(types.length && types.every(type=>type.length<=100),"Include at least one type of up to 100 characters");
    check(!(await Certificate.exists({organizationId,archived:false,type:{$nin:types}})),"A removed type is still in use");
    prefs.types=types;
    prefs.requiredTypes=list(body.requiredTypes || "");
    check(prefs.requiredTypes.every(t=>types.includes(t)),"Unknown required type");
  }
  if (body.intervals !== undefined) prefs.intervals=intervals(body.intervals);
  if (body.emailEnabled !== undefined) prefs.email=body.emailEnabled==="yes";
  if (body.renewalEmail !== undefined) prefs.renewalEmail=body.renewalEmail==="yes";
  if (body.taskEmail !== undefined) prefs.taskEmail=body.taskEmail==="yes";
  if (body.whatsapp !== undefined) {
    check(!body.whatsapp || /^\+[1-9]\d{7,14}$/.test(body.whatsapp),"Use an international phone number");
    prefs.whatsapp=body.whatsapp;
  }
  if (body.attachment) {
    const {mime,data}=decode(body);
    check(mime.startsWith("image/") && data.length<=131072,"Choose a PNG or JPEG logo up to 128 KB");
    prefs.logo="data:"+mime+";base64,"+data.toString("base64");
  } else if (body.removeLogo==="yes") prefs.logo="";
  await prefs.save();
  res.json({success:true,recordId:prefs.id});
}));

async function find(req) {
  const row = await Certificate.findOne({_id:req.params.id,organizationId:req.organizationId,archived:false});
  if (!row) throw Object.assign(new Error("Certificate not found"),{publicStatus:404});
  return row;
}
router.get("/:id/qr",handle(async(req,res)=>{
  const row=await find(req);
  const url=new URL("/api/certificates/verify/"+row.reference,process.env.PUBLIC_APP_URL || "http://127.0.0.1:5000");
  res.json({url:String(url),qr:await require("qrcode").toDataURL(String(url),{width:300})});
}));
router.get("/:id/file/:fileId",handle(async(req,res)=>{
  const row=await find(req);
  if (![row,row.renewal,...row.history].some(v=>String(v?.fileId)===req.params.fileId)) return res.sendStatus(404);
  const file=await File.findOne({_id:req.params.fileId,organizationId:req.organizationId});
  if (!file) return res.sendStatus(404);
  res.set("Cache-Control","private, no-store").attachment(file.filename).type(file.mime).send(await bytes(file));
}));

router.post("/",edit,handle(async(req,res)=>{
  const {organizationId,body}=req;
  const values=await details(body,organizationId,await settings(organizationId));
  const certificate=await Certificate.create({...values,...await upload(body,organizationId),organizationId,createdBy:req.user.sub});
  res.status(201).json({success:true,certificate});
}));
function snapshot(row) {
  const {number,issued,expires,authority,fileId,filename,verified,verifiedBy,verifiedAt}=row;
  row.history.push({number,issued,expires,authority,fileId,filename,verified,verifiedBy,verifiedAt,archivedAt:new Date()});
}
async function closeTask(row,expires) {
  await Task.updateMany({organizationId:row.organizationId,renewalKey:"certificate:"+row.id+":"+expires},
    {$set:{status:"completed"}});
}
router.put("/:id",edit,handle(async(req,res)=>{
  const row=await find(req);
  check(!row.renewal,"Resolve the pending renewal first");
  const values=await details(req.body,req.organizationId,await settings(req.organizationId));
  const oldExpiry=row.expires;
  if (row.verified) check(values.expires===oldExpiry && !req.body.attachment,"Use renewal to replace a verified certificate");
  if (req.body.attachment || values.expires!==oldExpiry || values.number!==row.number) snapshot(row);
  Object.assign(row,values,await upload(req.body,req.organizationId),{verified:false,verifiedAt:null,verifiedBy:null});
  await row.save();
  if (oldExpiry!==row.expires) await closeTask(row,oldExpiry);
  res.json({success:true,certificate:row});
}));
router.post("/:id/renew",edit,handle(async(req,res)=>{
  const row=await find(req);
  const values=version(req.body);
  check(!row.renewal && values.expires>row.expires && daysLeft(values.expires)>=0,"Choose a later expiry date for a new renewal");
  check(req.body.attachment,"Attach the replacement certificate");
  row.renewal={...values,...await upload(req.body,req.organizationId),submittedBy:req.user.sub,submittedAt:new Date()};
  await row.save();
  await activity("submitted",row);
  res.json({success:true,certificate:row});
}));
router.patch("/:id/review",admin,handle(async(req,res)=>{
  const row=await find(req);
  const {decision,renewalId}=req.body;
  const contact = row.renewal?.submittedBy || row.createdBy;
  const alreadyVerified = row.verified;
  const oldExpiry=row.expires;
  if (decision==="verify") check(!row.renewal,"Review the renewal first");
  else {
    check(row.renewal && row.renewal.id===renewalId && ["approve","reject"].includes(decision),"Select a current renewal");
    if (decision==="approve") {
      snapshot(row);
      for (const field of ["number","issued","expires","authority","fileId","filename"]) row[field]=row.renewal[field];
    }
    row.renewal=null;
  }
  if (decision!=="reject") Object.assign(row,{verified:true,verifiedAt:new Date(),verifiedBy:req.user.sub});
  await row.save();
  if (decision==="approve") await closeTask(row,oldExpiry);
  if (decision!=="verify" || !alreadyVerified) await activity(decision,row,[contact,row.responsible]);
  res.json({success:true,certificate:row});
}));
router.delete("/:id",admin,handle(async(req,res)=>{
  const row=await find(req);
  row.archived=true;
  await row.save();
  await closeTask(row,row.expires);
  res.json({success:true,certificate:row});
}));
module.exports=router;
