const { Certificate } = require("./models");
const Employee = require("../models/Employee");
const { describe, details, check, settings } = require("./core");

const headers = ["Name","Type","Number","Employee ID","Authority","Issue date","Expiry date","Notes"];
async function report(req,res) {
  const Excel = require("exceljs");
  const workbook = new Excel.Workbook();
  const sheet = workbook.addWorksheet("Certificates",{views:[{state:"frozen",ySplit:1}]});
  const template = req.query.template === "1";
  const columns = template ? headers : [...headers,"Status","Verified","Renewal","Department"];
  sheet.columns = columns.map(header=>({header,width:24}));
  sheet.getRow(1).font = {bold:true,color:{argb:"FFFFFFFF"}};
  sheet.getRow(1).fill = {type:"pattern",pattern:"solid",fgColor:{argb:"FF087565"}};
  const {organizationId} = req;
  if (!template) {
    const records = await Certificate.find({organizationId,archived:false})
      .populate({path:"employeeId",select:"employeeId department",match:{organizationId}}).lean();
    for (const row of records) sheet.addRow([row.title,row.type,row.number,row.employeeId?.employeeId,
      row.authority,row.issued,row.expires,row.notes,describe(row).status,row.verified?"Yes":"No",
      row.renewal?"Under renewal":"",row.employeeId?.department]);
  }
  res.attachment(template ? "certificate-template.xlsx" : "certificates.xlsx");
  await workbook.xlsx.write(res);
  res.end();
}
async function importRows(req,res) {
  const Excel = require("exceljs");
  const workbook = new Excel.Workbook();
  const {organizationId} = req;
  const prefs = await settings(organizationId);
  const data = Buffer.from(req.body.workbook || "", "base64");
  check(data.length && data.length <= 1048576, "Select an Excel workbook up to 1 MB");
  try { await workbook.xlsx.load(data); }
  catch { check(false,"Invalid XLSX workbook"); }
  const sheet = workbook.worksheets[0];
  check(sheet && sheet.rowCount <= 501 && sheet.rowCount > 1 &&
    headers.every((h,i)=>sheet.getRow(1).getCell(i+1).value===h),"Use the template with 1 to 500 data rows");
  const employees = await Employee.find({organizationId}).select("employeeId").lean();
  const ids = new Map(employees.map(e=>[e.employeeId,String(e._id)]));
  const rows = [], seen = new Set();
  for (let i=2;i<=sheet.rowCount;i++) {
    const cells = headers.map((_,j)=>{
      const value=sheet.getRow(i).getCell(j+1).value;
      if (value instanceof Date) return value.toISOString().slice(0,10);
      check(!value || typeof value !== "object","Use plain values in row "+i);
      return String(value ?? "").trim();
    });
    if (!cells.some(Boolean)) continue;
    const [title,type,number,employee,authority,issued,expires,notes] = cells;
    check(!employee || ids.has(employee),"Unknown employee in row "+i);
    const key=JSON.stringify([type,number]);
    check(!seen.has(key),"Duplicate certificate in row "+i);
    seen.add(key);
    try {
      const values = await details({title,type,number,employeeId:ids.get(employee),authority,issued,expires,notes},organizationId,prefs);
      rows.push({...values,organizationId,createdBy:req.user.sub});
    } catch(error) {
      if (error.publicStatus) error.message = "Row "+i+" — "+error.message;
      throw error;
    }
  }
  check(rows.length,"No rows found");
  const existing = await Certificate.exists({organizationId,archived:false,$or:rows.map(({type,number})=>({type,number}))});
  check(!existing,"This workbook includes an existing certificate number and type");
  const inserted=await Certificate.insertMany(rows);
  res.json({success:true,count:inserted.length});
}
module.exports={report,importRows};
