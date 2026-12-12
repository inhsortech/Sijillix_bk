const { Preferences, File } = require("./models");
const Employee = require("../models/Employee");
const User = require("../models/User");

function check(ok,message) {
  if (!ok) throw Object.assign(new Error(message), { publicStatus:400 });
}
function today(now = new Date()) {
  return new Date(now.getTime()+3*3600000).toISOString().slice(0,10);
}
const daysLeft = (expires, now) => (Date.parse(expires)-Date.parse(today(now)))/86400000;
function status(days) {
  return days < 0 ? "Expired" : days <= 7 ? "Critical" : days <= 30 ? "Expiring soon"
    : days <= 60 ? "Upcoming expiry" : "Valid";
}
function intervals(input) {
  const parts = String(input).split(",").map(s => s.trim());
  check(parts.length <= 30 && parts.every(s => /^\d{1,3}$/.test(s) && +s <= 365),
    "Enter up to 30 comma-separated reminder days from 0 to 365");
  return [...new Set(parts.map(Number))].sort((a,b) => b-a);
}
async function settings(organizationId) {
  return await Preferences.findOne({organizationId}) || new Preferences({organizationId});
}
function describe(row) {
  const days = daysLeft(row.expires);
  return {...row, days, status: status(days)};
}
function date(value) {
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0,10) === value;
}
function version(body) {
  const {number, issued, expires, authority} = body;
  check(number && number.length <= 150, "Certificate number required");
  check(date(expires) && (!issued || (date(issued) && issued <= expires)), "Check the issue and expiry dates");
  return { number, issued, expires, authority };
}
async function details(body, organizationId, prefs) {
  const {title, type, employeeId, responsible, notes} = body;
  check(title && title.length <= 200 && prefs.types.includes(type), "Enter a certificate name and configured type");
  if (employeeId) check(await Employee.exists({_id:employeeId,organizationId}), "Employee unavailable");
  if (responsible) check(await User.exists({_id:responsible,organizationId,active:true}), "Responsible user unavailable");
  return {...version(body), title, type, employeeId:employeeId || null, responsible:responsible || null,
    notes, intervals: body.intervals ? intervals(body.intervals) : undefined};
}
function decode(body) {
  const filename = body.filename;
  const data = Buffer.from(body.attachment || "", "base64");
  check(filename && filename.length < 180 && !/[\\/\x00-\x1f]/.test(filename) && data.length <= 1048576,
    "Select a PDF, PNG or JPEG up to 1 MB");
  const hex = data.subarray(0,8).toString("hex");
  const mime = hex.startsWith("255044462d") && /\.pdf$/i.test(filename) ? "application/pdf"
    : hex.startsWith("ffd8ff") && /\.jpe?g$/i.test(filename) ? "image/jpeg"
    : hex === "89504e470d0a1a0a" && /\.png$/i.test(filename) ? "image/png" : null;
  check(mime,"Invalid file or extension");
  return {data,filename,mime};
}
let s3Client;
async function storage(command, params) {
  const sdk = require("@aws-sdk/client-s3");
  s3Client ||= new sdk.S3Client({});
  return s3Client.send(new sdk[command]({ Bucket:process.env.CERT_S3_BUCKET, ...params }));
}
async function upload(body, organizationId) {
  if (!body.attachment) return {};
  const {data,filename,mime} = decode(body);
  const file = new File({organizationId,filename,mime});
  if (process.env.CERT_S3_BUCKET) {
    file.key = organizationId + "/" + file.id;
    await storage("PutObjectCommand",{Key:file.key,Body:data,ContentType:mime,ServerSideEncryption:"AES256"});
  } else file.data = data;
  await file.save();
  return {fileId:file._id,filename};
}
async function bytes(file) {
  if (!file.key) return file.data;
  const response = await storage("GetObjectCommand",{Key:file.key});
  return Buffer.from(await response.Body.transformToByteArray());
}
async function ocr(body) {
  check(process.env.CERT_OCR_ENABLED === "true","OCR is disabled");
  const {TextractClient, DetectDocumentTextCommand} = require("@aws-sdk/client-textract");
  const client = new TextractClient({});
  try {
    const result = await client.send(new DetectDocumentTextCommand({Document:{Bytes:decode(body).data}}));
    const text = result.Blocks.filter(b=>b.BlockType==="LINE").map(b=>b.Text).join("\n");
    const dates = text.match(/\b\d{4}-\d\d-\d\d\b/g)?.filter(date).sort() || [];
    return {text, number:text.match(/(?:number|no\.?|#)\s*:?\s*([A-Z0-9][\w/-]{3,})/i)?.[1],
      issued:dates.length>1 ? dates[0] : undefined,expires:dates.at(-1)};
  } finally { client.destroy(); }
}
module.exports = {check, today, daysLeft, status, intervals, settings, describe, details, version, decode, upload, bytes, ocr};
