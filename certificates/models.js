const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const { Schema } = mongoose;
const Id = Schema.Types.ObjectId;
const organizationId = { type: Id, required: true, index: true };
const defaults = ["Iqama","Passport","Work permit","Driving licence","Medical insurance",
  "Professional certification","Employment contract","Commercial Registration","VAT registration",
  "Municipal licence","Chamber of Commerce membership","Zakat certificate","Civil Defence licence",
  "Saudization certificate","ISO certification"];
const preferences = new Schema({
  organizationId: { ...organizationId, unique: true },
  types: { type: [String], default: defaults },
  requiredTypes: [String],
  intervals: { type: [Number], default: [90,60,30,15,7,1,0] },
  logo: String, whatsapp: String, email: Boolean,
  renewalEmail: Boolean, taskEmail: Boolean,
});
const version = {
  number: { type: String, required: true }, issued: String, expires: { type:String, required:true },
  fileId: Id, filename: String, authority: String,
};
const certificate = new Schema({
  organizationId, ...version,
  title: { type:String, required:true }, type: { type:String, required:true },
  employeeId: { type:Id, ref:"Employee" }, responsible: { type:Id, ref:"User" },
  notes: String, intervals: { type:[Number], default:undefined },
  verified: { type:Boolean, default:false }, verifiedBy: Id, verifiedAt: Date,
  reference: { type:String, default:randomUUID, unique:true },
  renewal: { type:new Schema({ ...version, submittedBy:Id, submittedAt:Date }), default:null },
  history: [{ ...version, verified:Boolean, verifiedBy:Id, verifiedAt:Date, archivedAt:Date }],
  archived: { type:Boolean, default:false }, createdBy:Id,
}, { timestamps:true, optimisticConcurrency:true });
certificate.index({organizationId:1,type:1,number:1},{unique:true,partialFilterExpression:{archived:false}});
const file = new Schema({ organizationId, data: Buffer, key: String, mime:String, filename:String });
const notification = new Schema({
  organizationId, certificateId:Id, title:String, expires:String, days:Number,
  kind: {type:String, enum:["reminder","announcement"], default:"reminder"},
  message: {type:String, maxlength:2000}, senderName:String,
  renewalKey:String, readBy:[Id], email:String, whatsapp:String,
}, {timestamps:true});
notification.index({renewalKey:1,days:1},{unique:true});
module.exports = {
  Certificate:mongoose.model("Certificate",certificate),
  Preferences:mongoose.model("CertificateSettings",preferences),
  File:mongoose.model("CertificateFile",file),
  Notice:mongoose.model("CertificateNotification",notification),
};
