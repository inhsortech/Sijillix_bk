const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server-core");
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const { runExpiryCheck } = require("../jobs/expiryJob");

test("API workflows with a disposable database", async t => {
  process.env.JWT_SECRET = require("node:crypto").randomBytes(32).toString("hex");
  const app = require("../server");
  const LoginCode = require("../models/LoginCode");
  const mailer = require("nodemailer");
  const transport = mailer.createTransport({ jsonTransport:true });
  Object.assign(process.env, { SMTP_HOST:"test.invalid", SMTP_USER:"test", SMTP_PASS:"test", SMTP_FROM:"sender@example.test" });
  let delivered;
  const inbox = [];
  t.mock.method(mailer, "createTransport", () => ({
    async sendMail(options) {
      const info = await transport.sendMail(options);
      delivered = JSON.parse(info.message);
      inbox.push(delivered);
    },
  }));
  const db = await MongoMemoryServer.create({ instance: { launchTimeout: 90000 } });
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await db.stop();
  });
  await mongoose.connect(db.getUri());
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  const password = "Test-only123";
  const email = "root@example.test";
  await User.create({ name:"Root", role:"super_admin", email, password:await bcrypt.hash(password, 4) });
  async function call(path, token, method="GET", body, status=200) {
    const response = await fetch(base + path, {
      method, headers: { "Content-Type":"application/json", Authorization:"Bearer " + token },
      body:JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, method + " " + path + " " + (data.message || ""));
    return data;
  }

  await call("/health");
  await call("/auth/login", null, "POST", { email, password:"incorrect" }, 401);
  await call("/auth/login",null,"POST",{email},401);
  const direct = await call("/auth/login",null,"POST",{email,password});
  assert.equal((await call("/auth/me",direct.token)).user.email,email);
  assert.equal(delivered, undefined);
  function received(address) {
    assert.equal(delivered.to[0].address, address);
    return delivered.text.match(/\b\d{6}\b/)[0];
  }
  const request = () => call("/auth/request-otp", null, "POST", { email });
  const verify = (challengeId, code, status) => call("/auth/verify-otp",null,"POST",{challengeId,code},status);
  const first = await request();
  assert.equal(first.token, undefined);
  const original = received(email);
  const wrong = original === "000000" ? "111111" : "000000";
  for (let n=0; n<5; n++) await verify(first.challengeId,wrong,400);
  await verify(first.challengeId,original,400);
  await call("/auth/resend-otp",null,"POST",{challengeId:first.challengeId},429);
  await LoginCode.updateOne({ challengeId:first.challengeId }, { resendAt:new Date(0) });
  const second = await call("/auth/resend-otp",null,"POST",{challengeId:first.challengeId});
  await verify(first.challengeId,original,400);
  const code = received(email);
  const root = (await verify(second.challengeId,code)).token;
  await verify(second.challengeId,code,400);
  const expired = await request();
  await LoginCode.updateOne({ challengeId:expired.challengeId },{ expiresAt:new Date(0) });
  await verify(expired.challengeId,received(email),400);
  assert.equal((await call("/auth/me", root)).user.role, "super_admin");
  const createOrg = async code => (await call("/organizations",root,"POST",{ name:code, code },201)).organization._id;
  const a = await createOrg("ALPHA");
  const b = await createOrg("BETA");
  await call("/organizations/" + a, root, "PATCH", { name:"Alpha team" });
  const account = async (role, organizationId) => (await call("/users",root,"POST",{
    name:role, role, organizationId, email:role+"@example.test", password,
  },201)).user;
  const viewer = await account("viewer", a);
  const admin = await account("admin", a);
  const other = await account("viewer", b);
  const login = (role, organizationCode, status) => call("/auth/request-otp",null,"POST",{
    email:role+"@example.test", organizationCode,
  },status);
  await login("viewer", undefined, 409);
  const read = (await verify((await login("viewer","ALPHA")).challengeId,received("viewer@example.test"))).token;
  const write = (await verify((await login("admin")).challengeId,received("admin@example.test"))).token;
  const updated = (await call("/auth/me",read,"PATCH",{name:"Updated viewer"})).user;
  assert.equal(updated.name,"Updated viewer");
  assert.equal(updated.organizationName,"Alpha team");
  assert.equal(updated.password,undefined);
  await call("/auth/me",read,"PATCH",{role:"admin",name:"Viewer"},400);
  await call("/auth/me/password",read,"PATCH",{password:"invalid",newPassword:"newPass-456"},400);
  await call("/employees", read, "POST", { name:"Test",employeeId:"01" },403);
  const employee = (await call("/employees", write,"POST",{ name:"A",employeeId:"01" },201)).employee;
  await call("/employees/"+employee._id, write,"PUT",{name:"Renamed"});
  await call("/employees/"+employee._id+"?organizationId="+b, root,"DELETE",undefined,404);
  await call("/employees",root,"GET",undefined,400);
  assert.equal((await call("/employees?organizationId="+b,read)).employees[0].name,"Renamed");
  const file = Buffer.from("%PDF-1.4 sample");
  const doc = (await call("/documents",write,"POST",{
    title:"Permit",employeeId:employee._id,expiryDate:"2030-01-05",
    attachmentName:"sample.pdf",attachment:file.toString("base64"),
  },201)).document;
  assert.equal(doc.attachment,undefined);
  const download = await fetch(base+"/documents/"+doc._id+"/file",{headers:{Authorization:"Bearer "+read}});
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),file);
  await call("/documents/"+doc._id+"/file?organizationId="+b,root,"GET",undefined,404);
  await call("/documents/"+doc._id,write,"PUT",{title:"Permit 2"});
  await runExpiryCheck(new Date("2030-01-01"));
  await runExpiryCheck(new Date("2030-01-01"));
  assert.equal((await call("/dashboard",read)).statistics.pendingTasks,1);
  process.env.CERT_EMAIL_ENABLED="true";
  await call("/certificates/settings",write,"PUT",{taskEmail:"yes",renewalEmail:"yes",emailEnabled:"yes"});
  await call("/tasks",write,"POST",{ title:"Review", assignedTo:other._id },400);
  const task = (await call("/tasks",write,"POST",{ title:"Review", assignedTo:viewer._id },201)).task;
  assert.equal(task.assignedTo._id,viewer._id);
  assert.match(delivered.subject,/task was assigned/);
  assert.equal(delivered.to[0].address,"viewer@example.test");
  const beforeEdit=inbox.length;
  await call("/tasks/"+task._id,write,"PATCH",{title:"Review again",assignedTo:viewer._id});
  assert.equal(inbox.length,beforeEdit);
  await call("/tasks/"+task._id,write,"PATCH",{assignedTo:admin._id});
  assert.equal(delivered.to[0].address,"admin@example.test");
  assert.equal((await call("/tasks/assignees",write)).users.length,2);
  await call("/tasks/"+task._id,write,"PATCH",{status:"completed",assignedTo:null});
  await call("/tasks/"+task._id,write,"DELETE");
  await t.test("certificate lifecycle, isolation, reports and reminders", async suite => {
    process.env.CERT_EMAIL_ENABLED="true";
    process.env.CERT_WHATSAPP_ENABLED="false";
    process.env.CERT_S3_BUCKET="";
    const {runReminders}=require("../certificates/reminders");
    const {status}=require("../certificates/core");
    assert.deepEqual([-1,0,7,8,30,31,60,61].map(status),
      ["Expired","Critical","Critical","Expiring soon","Expiring soon","Upcoming expiry","Upcoming expiry","Valid"]);
    const data={title:"Permit",type:"Iqama",number:"ABC-10000",issued:"2030-01-01",expires:"2035-01-31",
      employeeId:employee._id,responsible:admin._id,filename:"permit.pdf",attachment:file.toString("base64")};
    await call("/certificates",read,"POST",data,403);
    await call("/certificates/settings",write,"PUT",{types:"Iqama\nOther",requiredTypes:"Iqama",intervals:"30,7,1,0"});
    await call("/certificates?organizationId="+b,root,"POST",data,400);
    const cert=(await call("/certificates",write,"POST",data,201)).certificate;
    const path="/certificates/"+cert._id;
    await call(path+"/qr?organizationId="+b,root,"GET",undefined,404);
    await call(path+"/review",read,"PATCH",{decision:"verify"},403);
    await call(path+"/review",write,"PATCH",{decision:"verify"});
    assert.match(delivered.subject,/Certificate verified/);
    const qr=await call(path+"/qr",read);
    assert.ok(qr.qr.startsWith("data:image/png"));
    const verified=await fetch(base+"/certificates/verify/"+cert.reference);
    assert.match(await verified.text(),/Verified by/);
    const blob=await fetch(base+path+"/file/"+cert.fileId,{headers:{Authorization:"Bearer "+read}});
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()),file);
    await runReminders(new Date("2035-01-01"));
    await runReminders(new Date("2035-01-01"));
    const register=await call("/certificates",read);
    assert.equal(register.notices.length,1);
    assert.match(delivered.text,/expires in 30 days/);
    const unread = "/certificates/notifications/unread";
    assert.equal((await call(unread,read)).count,1);
    assert.equal((await call(unread+"?organizationId="+a,root)).count,1);
    assert.equal((await call(unread+"?organizationId="+b,root)).count,0);
    await call("/certificates/notifications/"+register.notices[0]._id,read,"PATCH");
    assert.equal((await call(unread,read)).count,0);
    assert.equal((await call(unread,write)).count,1);
    assert.equal((await call("/certificates",read)).notices[0].read,true);
    await runReminders(new Date("2035-01-31"));
    assert.match(delivered.subject,/expires today/);
    const beforeExpiry=inbox.length;
    await runReminders(new Date("2035-02-01"));
    await runReminders(new Date("2035-02-02"));
    assert.equal(inbox.length,beforeExpiry+1);
    assert.equal(delivered.subject,"Sijillix certificate expired");
    const firstSubmission=(await call(path+"/renew",write,"POST",{...data,expires:"2036-01-31"})).certificate;
    assert.match(delivered.subject,/needs your review/);
    await call(path+"/review",write,"PATCH",{decision:"reject",renewalId:firstSubmission.renewal._id});
    assert.match(delivered.subject,/renewal rejected/);
    const updated=(await call(path+"/renew",write,"POST",{...data,expires:"2036-01-31"})).certificate;
    assert.equal(updated.expires,data.expires);
    const approved=(await call(path+"/review",write,"PATCH",{decision:"approve",renewalId:updated.renewal._id})).certificate;
    assert.equal(approved.history[0].fileId,cert.fileId);
    assert.equal(approved.expires,"2036-01-31");
    assert.match(delivered.subject,/renewal approved/);
    const workbook=new (require("exceljs").Workbook)();
    const excel=await fetch(base+"/certificates/report",{headers:{Authorization:"Bearer "+read}});
    await workbook.xlsx.load(await excel.arrayBuffer());
    assert.equal(workbook.worksheets[0].getCell("C2").value,data.number);
    workbook.worksheets[0].getCell("C2").value="OTHER";
    workbook.worksheets[0].getCell("D2").value="";
    await call("/certificates/import",write,"POST",{workbook:Buffer.from(await workbook.xlsx.writeBuffer()).toString("base64")});
    assert.equal((await call("/certificates",write)).rows.length,2);
    await suite.test("external adapters use configured channels without live traffic",async adapters=>{
      Object.assign(process.env,{CERT_EMAIL_ENABLED:"true",CERT_WHATSAPP_ENABLED:"true",CERT_OCR_ENABLED:"true",
        CERT_S3_BUCKET:"test-bucket",AWS_REGION:"us-east-1",TWILIO_ACCOUNT_SID:"test",TWILIO_AUTH_TOKEN:"test",
        TWILIO_WHATSAPP_FROM:"+15550100000",TWILIO_CONTENT_SID:"mock"});
      const realFetch=globalThis.fetch;
      let messages=0,stored;
      adapters.mock.method(globalThis,"fetch",async(url,options)=>{
        if(String(url).startsWith(base)) return realFetch(url,options);
        assert.ok(String(url).startsWith("https://api.twilio.com/"));
        assert.equal(options.body.get("To"),"whatsapp:+15550100001");
        messages++;
        return {ok:true};
      });
      adapters.mock.method(require("@aws-sdk/client-s3").S3Client.prototype,"send",async command=>{
        assert.equal(command.input.Bucket,"test-bucket");
        if(command.input.Body){stored=command.input.Body;return {};}
        return {Body:{transformToByteArray:async()=>stored}};
      });
      adapters.mock.method(require("@aws-sdk/client-textract").TextractClient.prototype,"send",async()=>({
        Blocks:[{BlockType:"LINE",Text:"Number ABC12345 2036-01-01 2037-12-31"}],
      }));
      const result=await call("/certificates/ocr",write,"POST",data);
      assert.equal(result.expires,"2037-12-31");
      assert.equal(result.number,"ABC12345");
      await call("/certificates/settings",write,"PUT",{emailEnabled:"yes",whatsapp:"+15550100001"});
      const cloud=(await call("/certificates",write,"POST",{...data,employeeId:null,number:"Cloud1",expires:"2034-01-08"},201)).certificate;
      const download=await fetch(base+"/certificates/"+cloud._id+"/file/"+cloud.fileId,{headers:{Authorization:"Bearer "+write}});
      assert.deepEqual(Buffer.from(await download.arrayBuffer()),file);
      await runReminders(new Date("2034-01-01"));
      await runReminders(new Date("2034-01-01"));
      assert.equal(delivered.subject,"Sijillix certificate reminder");
      assert.equal(messages,1);
      Object.assign(process.env,{CERT_EMAIL_ENABLED:"false",CERT_WHATSAPP_ENABLED:"false",CERT_OCR_ENABLED:"false",CERT_S3_BUCKET:""});
    });
    await call(path,write,"DELETE");
  });
  await call("/employees/"+employee._id,write,"DELETE");
  assert.equal((await call("/documents",read)).documents[0].employeeId,null);
  await call("/documents/"+doc._id,write,"DELETE");
  await call("/auditlogs",read,"GET",undefined,403);
  assert.ok((await call("/auditlogs",write)).logs.some(log=>log.module==="employees"));
  await t.test("platform announcements are isolated by organization and safe to retry",async()=>{
    const endpoint="/certificates/notifications";
    const toA=endpoint+"?organizationId="+a;
    const body={title:"Scheduled maintenance",message:"Save your work by 5 pm."};
    await call(toA,write,"POST",body,403);
    await call(toA,read,"POST",body,403);
    await call(endpoint,root,"POST",body,400);
    await call(toA,root,"POST",{...body,message:"   "},400);
    const before=async token=>(await call(endpoint+"/unread",token)).count;
    const start=await before(read);
    const {recordId}=await call(toA,root,"POST",body,201);
    await call(toA,root,"POST",{...body,title:"Update"},201);
    const messages=(await call("/certificates",read)).notices.filter(n=>n.kind==="announcement");
    assert.equal(messages.length,2);
    assert.equal(messages.find(n=>n._id===recordId).message,body.message);
    assert.equal((await call("/certificates?organizationId="+b,root)).notices.some(n=>n._id===recordId),false);
    await call(endpoint+"/"+recordId+"?organizationId="+b,root,"PATCH",{},404);
    assert.equal(await before(read),start+2);
    await call(endpoint+"/"+recordId,read,"PATCH",{});
    assert.equal(await before(read),start+1);
    assert.equal((await call("/certificates",write)).notices.find(n=>n._id===recordId).read,false);
    assert.equal((await call("/certificates?organizationId="+a,root)).notices.find(n=>n._id===recordId).read,true);
    const batch={...body,batchId:"0123456789abcdef0123456789abcdef"};
    const toB=endpoint+"?organizationId="+b;
    const first=await call(toA,root,"POST",batch,201);
    const second=await call(toB,root,"POST",batch,201);
    assert.notEqual(first.recordId,second.recordId);
    assert.equal((await call(toA,root,"POST",batch)).recordId,first.recordId);
    await call(toB,root,"POST",{...batch,title:"Changed"},409);
    assert.equal(await before(read),start+2);
    const otherNotices=(await call("/certificates?organizationId="+b,root)).notices;
    assert.equal(otherNotices.filter(n=>n.kind==="announcement").length,1);
    assert.equal(otherNotices[0]._id,second.recordId);
  });
  await call("/users/"+viewer._id,write,"PATCH",{password:"changed123"});
  assert.equal(delivered.to[0].address,"viewer@example.test");
  assert.match(delivered.subject,/password changed/);
  await call("/auth/me",read,"GET",undefined,401);
  await call("/users/"+viewer._id,write,"DELETE");
  await call("/users/"+admin._id,write,"DELETE",undefined,400);
  await call("/auth/me/password",write,"PATCH",{password,newPassword:"newPass-456"});
  assert.equal(delivered.to[0].address,"admin@example.test");
  assert.match(delivered.subject,/password changed/);
  assert.ok(!delivered.text.includes("newPass-456"));
  await call("/auth/me",write,"GET",undefined,401);
  const relogin = await call("/auth/login",null,"POST",{email:"admin@example.test",password:"newPass-456"});
  await call("/organizations/"+a+"/status",root,"PATCH",{active:false});
  await call("/certificates/notifications?organizationId="+a,root,"POST",{title:"Update",message:"Test"},403);
  await call("/dashboard",relogin.token,"GET",undefined,401);
});
